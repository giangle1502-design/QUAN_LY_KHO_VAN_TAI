import { useMemo, useRef, useState } from 'react';
import { Link, useParams, Navigate, useSearchParams } from 'react-router-dom';
import {
  collection, deleteDoc, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, where, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useCollection } from '../lib/hooks';
import { saleSeesCustomer } from '../lib/plasticSales';
import { CATALOGS, catalogByKey, NUMERIC_TYPES } from '../catalogs';
import { applyComputed, cleanValue, defaultsOf, docIdOf, keyFieldsOf } from '../lib/fields';
import { exportSheets, exportTemplate, readFirstSheet, toNumber, toYmd } from '../lib/excel';
import { fieldNote, matchOption, optionLabel, TRUE_WORDS } from '../lib/templateNotes';
import { norm, today } from '../lib/utils';
import FieldInput, { displayValue } from '../components/FieldInput';
import { AddFieldButton } from '../components/FormTools';
import { Empty, ErrorBox, Field, Modal, RowOpen } from '../components/ui';
import { deleteOrRequest } from '../lib/deletes';
import { usePref } from '../lib/prefs';
import DynamicFilterPanel, { AdvButton, activeConds, applyFilter, EMPTY_FILTER } from '../components/DynamicFilterPanel';
import { matchType, readPartnerSales, SALE_COLS, syncFromCatalog, syncPartnersToRoles } from '../lib/partners';
import { PriceQuoteButtons } from '../components/PriceQuote';
import { ItemDriveButton } from '../components/ItemDrive';
import { ColumnPicker } from '../components/FormTools';
import { ViewPresets, useTableTools } from '../components/TableTools';
import { dragHeadProps, orderCols } from '../lib/colOrder';
import { RenameUserButton } from './admin/RenameUser';
import { RenameCodeButton } from './admin/RenameCode';
import { mergeIntoGroup } from '../lib/mergeGroup';
import { applyGuardToTrips } from '../lib/gate';
import { downloadDriverListTemplate, exportDriverList, importDriverList } from '../lib/driverList';
import { fixStoredPlates } from '../lib/plateFix';
import { AddRoleButton, PartnerFixedFilters, PartnerForm, PartnerNotices, usePartnerRows } from './Partners';

// Bố cục thẻ tìm kiếm gợi ý cho Đối tác (giống MISA); người dùng tự chỉnh lại được
const BP_TABS = [
  { name: 'Mặc định', keys: ['code', 'name', 'representativeName', 'businessType', 'businessLine', 'phone', 'fax', 'keywords', 'mobile', 'billingAddress', 'email', 'partnerGroup'] },
  { name: 'Thông tin KH/NCC', keys: ['taxCode', 'isCustomer', 'isVendor', 'status', 'note'] },
  { name: 'Hạn mức tín dụng', keys: ['creditLimit'] },
];

export default function CatalogPage() {
  const { key } = useParams();
  const { can3PL } = useApp();
  const cat = catalogByKey(key);
  if (!cat || (cat.only3PL && !can3PL)) return <Navigate to="/" />;
  return <Catalog key={key} cat={cat} />;
}

function Catalog({ cat }) {
  const app = useApp();
  const { isAdmin, canDesign, canEdit, inMyWarehouses, fieldsOf, email } = app;
  // Giá bán trên mã hàng (priceOnly): chỉ kinh doanh, kế toán, quản trị thấy
  const fields = fieldsOf(cat.key).filter((f) => !f.priceOnly || app.hasRole('kinh_doanh', 'ke_toan'));
  const shown = fields.filter((f) => !f.hidden);
  // Đối tác (BP): hồ sơ partners gộp với Soldto + NCC theo mã
  const isBP = cat.key === 'partners';
  const plain = useCollection(isBP ? '' : cat.key);
  const bp = usePartnerRows(isBP);
  const { rows, loading, error } = isBP ? bp : plain;
  const [params] = useSearchParams();
  // Sale chỉ thấy khách hàng (và địa chỉ giao) mình được gán phụ trách
  const custScope = app.salesOnly && ['soldto', 'shipto'].includes(cat.key);
  const custRows = useCollection(custScope && cat.key === 'shipto' ? 'soldto' : '').rows;
  const [q, setQ] = useState(params.get('q') || '');
  // Tìm nâng cao: nhiều điều kiện tự thêm (nhớ theo từng danh mục trên trình duyệt)
  const [adv, setAdv] = usePref(`filter:${cat.key}`, EMPTY_FILTER);
  const [advOpen, setAdvOpen] = usePref(`filter-open:${cat.key}`, false);
  const [pf, setPf] = useState({ type: { kh: 'anyCustomer', ncc: 'anyVendor' }[params.get('nhom')] || '', status: '' });
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [editing, setEditing] = useState(null); // {} = thêm mới
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const fileRef = useRef();

  // Người không phải quản trị chỉ thấy dữ liệu của kho được giao
  const mine = useMemo(
    () => (cat.warehouseField && !isAdmin ? rows.filter((r) => inMyWarehouses(r[cat.warehouseField]))
      // Đơn vị vận tải chỉ thấy xe, tài xế của đơn vị mình
      : cat.carrierField && app.myCarrier ? rows.filter((r) => r[cat.carrierField] === app.myCarrier)
      // Tài khoản 3PL chỉ GHA và quản trị gốc thấy
      // Hồ sơ email cũ đã đổi sang email mới: ẩn
      : cat.key === 'users' ? rows.filter((r) => !r.renamedTo && (app.can3PL || r.role !== 'tpl'))
      : custScope ? (cat.key === 'soldto' ? rows.filter((r) => saleSeesCustomer(r, email))
        : rows.filter((r) => { const c = custRows.find((x) => x.code === r.customerCode); return !c || saleSeesCustomer(c, email); }))
      : rows),
    [rows, cat, isAdmin, inMyWarehouses, app.myCarrier, app.can3PL, custScope, custRows, email]
  );
  // Dòng còn thiếu trường bắt buộc (vd. nhập Excel chưa đủ, bổ sung sau)
  const reqFields = fields.filter((f) => f.required && !f.computed && !f.system && !f.hidden);
  const missingOf = (r) => reqFields.filter((f) => r[f.key] === '' || r[f.key] == null);
  const missingCount = mine.filter((r) => missingOf(r).length).length;
  const visible = useMemo(() => {
    let list = mine;
    if (onlyMissing) list = list.filter((r) => missingOf(r).length);
    const nq = norm(q);
    if (nq) list = list.filter((r) => shown.some((f) => norm(displayValue(f, r[f.key])).includes(nq)) || (isBP && norm(r.keywords).includes(nq)));
    if (isBP) list = list.filter((r) => matchType(r, pf.type) && (!pf.status || (r.status || 'active') === pf.status));
    list = applyFilter(list, fields, adv);
    return [...list].sort((a, b) => String(a._id).localeCompare(String(b._id), 'vi', { numeric: true }));
  }, [mine, q, shown, onlyMissing, adv, pf, isBP]); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = canEdit(cat);
  // Cột hiển thị, thứ tự cột, sắp xếp nhiều cấp, lọc từng cột: riêng từng người, từng danh mục (lưu theo tài khoản)
  const [hiddenCols, setHiddenCols] = usePref(`catCols:${cat.key}:hidden`, []);
  const [colOrder, setColOrder] = usePref(`catCols:${cat.key}:order`, []);
  const tableCols = useMemo(() => shown.map((f) => ({ key: f.key, label: f.label, f, num: NUMERIC_TYPES.includes(f.type), date: f.type === 'date' || f.type === 'datetime',
    sortVal: ['select', 'checkbox', 'multiref'].includes(f.type) ? (r) => displayValue(f, r[f.key]) : undefined })), [shown]);
  const orderedCols = orderCols(tableCols, colOrder);
  const colKeys = orderedCols.map((c) => c.key);
  const viewCols = orderedCols.filter((c) => !hiddenCols.includes(c.key));
  const tools = useTableTools(`cat:${cat.key}`, tableCols, visible);
  const list = tools.rows;

  const exportExcel = () => {
    const data = list.map((r, i) => {
      const o = { STT: i + 1 };
      viewCols.forEach(({ f }) => { o[f.label] = displayValue(f, r[f.key], true); });
      return o;
    });
    exportSheets(`${cat.short}_${today()}`, { [cat.short]: data.length ? data : [{ STT: '' }] });
  };

  // Cột nhập được (giống File mẫu): Xuất đầy đủ dùng đúng các cột này để sửa trong Excel rồi Nhập lại
  const tplFields = shown.filter((f) => !f.computed && !f.system && f.type !== 'formula' && f.type !== 'image');
  // Khách hàng / NCC: thêm 2 cột Sale phụ trách hạt nhựa nguyên sinh / tái sinh (lưu ở Soldto cùng mã)
  const saleCols = isBP ? SALE_COLS : [];
  const tplHeads = [...tplFields.map((f) => f.label), ...saleCols.map((c) => c.label)];
  const tplNotes = [...tplFields.map((f) => fieldNote(cat, f)), ...saleCols.map((c) => c.note)];
  const downloadTemplate = () => exportTemplate(`Mau_${cat.short}`, tplHeads, tplNotes);
  const exportFull = () => exportTemplate(`${cat.short}_day_du_${today()}`, tplHeads, tplNotes,
    list.map((r) => [...tplFields.map((f) => { const v = displayValue(f, r[f.key], true); return v == null ? '' : v; }),
      ...saleCols.map((c) => r._soldto?.[c.key] || '')]));

  const seed = async (list = cat.seed) => {
    const batch = writeBatch(db);
    list.forEach((s) => {
      const row = applyComputed(fields, { ...defaultsOf(fields), ...s });
      batch.set(doc(db, cat.key, docIdOf(cat, row)), { ...row, createdAt: serverTimestamp(), createdBy: email });
    });
    await batch.commit();
    setMsg(`Đã tạo ${list.length} dòng mặc định.`);
  };

  const importExcel = async (file) => {
    setErr(''); setMsg('');
    try {
      const res = await importRows(cat, fields, file, app);
      // Đối tác ↔ Soldto / NCC cùng mã (kèm Sale phụ trách nguyên sinh / tái sinh nếu file có 2 cột đó)
      if (isBP) {
        const sheet = await readFirstSheet(file);
        let sales = { byCode: new Map(), notes: [] };
        if (SALE_COLS.some((c) => (sheet[0] || []).some((h) => norm(h) === norm(c.label)))) {
          const users = (await getDocs(collection(db, 'users'))).docs.map((d) => ({ _id: d.id, ...d.data() }));
          sales = readPartnerSales(sheet, fields.find((f) => f.key === 'code')?.label || 'Mã đối tác', users);
          res.written.forEach(({ id, data }) => {
            const prev = rows.find((r) => r.code === id);
            if (sales.byCode.has(id) && !(data.isCustomer ?? prev?.isCustomer)) {
              sales.notes.push(`Mã ${id}: chưa tích Là khách hàng nên chưa gán Sale phụ trách`);
              sales.byCode.delete(id);
            }
          });
        }
        await syncPartnersToRoles(res.written, rows, { email, name: app.name }, sales.byCode);
        res.saleNotes = sales.notes;
        res.saleCount = sales.byCode.size;
      } else await syncFromCatalog(cat.key, res.written, { email });
      setMsg(`Nhập Excel: ${res.added} dòng mới, ${res.updated} dòng cập nhật.`
        + (res.saleCount ? ` Đã gán Sale phụ trách cho ${res.saleCount} khách hàng.` : '')
        + (res.incomplete.length ? ` ${res.incomplete.length} dòng còn thiếu thông tin, đã nhập và đánh dấu ⚠ để bổ sung sau.` : '')
        + (res.skipped.length ? ` Bỏ qua ${res.skipped.length} dòng.` : ''));
      const notes = [...res.skipped, ...res.incomplete, ...(res.saleNotes || [])];
      if (notes.length) setErr(notes.slice(0, 15).join('\n') + (notes.length > 15 ? `\n… và ${notes.length - 15} dòng khác` : ''));
      if (res.incomplete.length) setOnlyMissing(true);
    } catch (e) {
      setErr(e.message);
    }
    fileRef.current.value = '';
  };

  return (
    <div>
      <div className="page-head">
        <h1>{cat.icon} {cat.title}</h1>
        <div className="actions">
          {editable && <button className="btn primary" onClick={() => setEditing(cat.carrierField && app.myCarrier ? { [cat.carrierField]: app.myCarrier } : {})}>+ Thêm</button>}
          <button className="btn" onClick={exportExcel} title="Tải về Excel các cột đang hiển thị, theo bộ lọc hiện tại">⬇ Xuất Excel</button>
          <button className="btn" onClick={exportFull} title="Tải về tất cả các cột nhập được (giống File mẫu, có ghi chú từng cột), theo bộ lọc hiện tại: sửa trong Excel rồi bấm Nhập Excel để cập nhật lại">⬇ Xuất đầy đủ</button>
          {canDesign && <Link className="btn" to={`/hang-muc?dm=${cat.key}`} title="Đổi tên, ẩn, thêm trường cho danh mục này">🧩 Quản lý trường</Link>}
          {editable && (
            <>
              <button className="btn" onClick={() => fileRef.current.click()}>⬆ Nhập Excel</button>
              <button className="btn ghost" onClick={downloadTemplate} title="File Excel trống, mỗi cột có ghi chú hướng dẫn (kiểu dữ liệu, bắt buộc, ví dụ) và sheet Huong dan">📄 Tải file mẫu</button>
              {['drivers', 'vehicles'].includes(cat.key) && <DriverListButtons app={app} onMsg={(t, e) => { setMsg(t); setErr(e || ''); }} />}
              {cat.key === 'items' && <PriceQuoteButtons items={rows} onMsg={(t, e) => { setMsg(t); setErr(e || ''); }} />}
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => e.target.files[0] && importExcel(e.target.files[0])} />
            </>
          )}
        </div>
      </div>
      {cat.help && <p className="hint">{cat.help}</p>}
      {editable && (
        <p className="hint">
          Nhập Excel: dòng đầu là tiêu đề cột, đặt đúng tên trường như File mẫu (hoặc dùng file Xuất đầy đủ, sửa rồi nhập lại). Dòng trùng {keyFieldsOf(cat).map((k) => fields.find((f) => f.key === k)?.label).join(' + ')} sẽ được cập nhật.
        </p>
      )}
      <div className="toolbar">
        <input type="search" placeholder={isBP ? 'Tìm nhanh: mã, tên, MST, điện thoại…' : 'Tìm kiếm…'} value={q} onChange={(e) => setQ(e.target.value)} />
        <AdvButton open={advOpen} n={activeConds(adv)} onClick={() => setAdvOpen(!advOpen)} />
        {!advOpen && activeConds(adv) > 0 && <button type="button" className="btn sm ghost" onClick={() => setAdv(EMPTY_FILTER)}>✕ Bỏ lọc nâng cao</button>}
        <span className="small">{list.length} / {mine.length} dòng</span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
          {tools.toolbar}
          <ColumnPicker cols={tableCols.map((c) => ({ key: c.key, label: c.label, locked: c.key === cat.idField }))} hidden={hiddenCols} setHidden={setHiddenCols} order={colOrder} setOrder={setColOrder} />
          <ViewPresets pid={`cat:${cat.key}`} snapshot={() => ({ ...tools.snapshot(), hiddenCols, colOrder })} restore={(v) => { tools.restore(v); setHiddenCols(v?.hiddenCols || []); setColOrder(v?.colOrder || []); }} />
        </span>
        {(missingCount > 0 || onlyMissing) && (
          <label className="small" style={{ color: 'var(--amber)' }}>
            <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Chỉ dòng còn thiếu thông tin ({missingCount})
          </label>
        )}
      </div>
      {advOpen && <DynamicFilterPanel scope={cat.key} fields={fields} value={adv} rows={mine} onApply={setAdv} defaultTabs={isBP ? BP_TABS : undefined}
        extra={isBP ? <PartnerFixedFilters value={pf} onChange={setPf} /> : null} onReset={() => { setQ(''); setPf({ type: '', status: '' }); }} />}
      {isBP && !advOpen && <div className="toolbar"><PartnerFixedFilters value={pf} onChange={setPf} /></div>}
      {isBP && <PartnerNotices rows={rows} partnerError={bp.partnerError} onMsg={(t, e) => { setMsg(t); setErr(e || ''); }} />}
      {tools.advPanel}
      {tools.popup}
      <ErrorBox error={error} />
      {msg && <div className="ok-box" style={{ marginBottom: 10 }}>{msg}</div>}
      {err && <div className="error-box" style={{ whiteSpace: 'pre-line' }}>{err}</div>}
      {isAdmin && cat.seed && !loading && rows.length > 0 && cat.seed.some((x) => !rows.some((r) => r._id === docIdOf(cat, x))) && (
        <div className="card" style={{ marginBottom: 12 }}>
          Danh mục chưa có dòng mặc định mới: {cat.seed.filter((x) => !rows.some((r) => r._id === docIdOf(cat, x))).map((x) => `${x.code} ${x.name || ''}`).join(', ')}.{' '}
          <button className="btn sm primary" onClick={() => seed(cat.seed.filter((x) => !rows.some((r) => r._id === docIdOf(cat, x))))}>Thêm</button>
        </div>
      )}
      {isAdmin && cat.seed && !loading && rows.length === 0 && (
        <div className="card" style={{ marginBottom: 12 }}>
          Danh mục đang trống. <button className="btn sm primary" onClick={() => seed()}>Tạo dữ liệu mặc định ({cat.seed.map((s) => s.code).join(', ')})</button>
        </div>
      )}
      <div className="table-wrap">
        {loading ? <Empty text="Đang tải…" /> : visible.length === 0 ? <Empty /> : (
          <table>
            <thead>
              <tr>
                <th className="stt">STT</th>
                <th className="row-act"></th>
                {viewCols.map((c) => <th key={c.key} className={(c.num ? 'num ' : '') + 'col-drag'} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}
              </tr>
            </thead>
            <tbody>
              {!list.length && <tr><td colSpan={viewCols.length + 2}><Empty text="Không có dòng nào khớp điều kiện lọc." /></td></tr>}
              {list.map((r, i) => (
                <tr key={r._id}>
                  <td className="stt" title={missingOf(r).length ? 'Còn thiếu: ' + missingOf(r).map((f) => f.label).join(', ') : undefined}>
                    {i + 1}{missingOf(r).length ? <span style={{ color: 'var(--amber)' }}> ⚠</span> : null}
                  </td>
                  <td className="row-act"><RowOpen edit={app.canEdit(cat, r)} onClick={() => setEditing(r)} />{cat.key === 'items' && <> <ItemDriveButton item={r} canEdit={app.canEdit(cat, r)} /></>}</td>
                  {viewCols.map(({ f }) => <td key={f.key} className={NUMERIC_TYPES.includes(f.type) ? 'num' : f.type === 'textarea' ? '' : 'nowrap'}><Cell f={f} r={r} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing && (isBP ? (
        <PartnerForm row={editing} existing={rows} onClose={() => setEditing(null)} onSaved={(t) => { setEditing(null); setMsg(t); setErr(''); }} />
      ) : (
        <EditForm cat={cat} fields={fields} row={editing} existing={rows} onClose={() => setEditing(null)}
          onSaved={(t, _id, _f, e2) => { setEditing(null); setMsg(t); setErr(e2 || ''); }} />
      ))}
    </div>
  );
}

// Danh sách tài xế & xe thường chạy (đơn vị vận tải gửi): 1 file ghi cả danh mục Tài xế và Xe vận tải
function DriverListButtons({ app, onMsg }) {
  const ref = useRef();
  const [busy, setBusy] = useState(false);
  const run = async (file) => {
    setBusy(true);
    try {
      const r = await importDriverList(file, { email: app.email, isAdmin: app.isAdmin, myCarrier: app.myCarrier || '' });
      const notes = [...r.skipped, ...r.notes];
      onMsg(`Nhập danh sách tài xế & xe: tài xế ${r.drvNew} mới, ${r.drvUpd} cập nhật; xe ${r.vehNew} mới, ${r.vehUpd} cập nhật.${r.skipped.length ? ` Bỏ qua ${r.skipped.length} dòng / xe.` : ''}`,
        notes.slice(0, 15).join('\n') + (notes.length > 15 ? `\n… và ${notes.length - 15} dòng khác` : ''));
    } catch (e) { onMsg('', e.message); }
    setBusy(false);
    ref.current.value = '';
  };
  const exportNow = async () => {
    try {
      const [d, v] = await Promise.all(['drivers', 'vehicles'].map((c) => getDocs(collection(db, c)).then((s) => s.docs.map((x) => x.data()))));
      exportDriverList(d, v, app.myCarrier || '');
    } catch (e) { onMsg('', e.message); }
  };
  return (
    <span className="btn-group" style={{ display: 'inline-flex', gap: 4, padding: '0 4px', borderLeft: '1px solid #ccc' }}>
      <button className="btn" disabled={busy} onClick={() => ref.current.click()} title="1 file Excel đơn vị vận tải gửi: mỗi dòng 1 tài xế (Họ tên, CCCD, SĐT, GPLX) + các số xe thường chạy. Ghi cả danh mục Tài xế và Xe vận tải. Xe 3PL / xe thuê không cần có trong danh sách">⬆ Nhập DS tài xế & xe</button>
      <button className="btn ghost" onClick={exportNow} title="Tải danh sách tài xế & xe hiện có theo đúng mẫu (sửa rồi nhập lại được)">⬇ Xuất DS tài xế & xe</button>
      <button className="btn ghost" onClick={downloadDriverListTemplate} title="File mẫu danh sách tài xế & xe, mỗi cột có ghi chú hướng dẫn và sheet Huong dan">📄 Mẫu DS tài xế & xe</button>
      {app.isSuper && <button className="btn ghost" disabled={busy} title="Số xe đã lưu có khoảng trắng / gạch / chấm (51C-123.45) → viết liền 51C12345: danh mục Xe, chuyến xe, phiếu kho, đơn, DO, Job. Chạy lại được." onClick={async () => {
        if (!window.confirm('Chuẩn hóa mọi số xe đã lưu thành viết liền (VD 50E-205.96 → 50E20596)?')) return;
        setBusy(true);
        try {
          const r = await fixStoredPlates({ onProgress: (t) => onMsg(`Đang chuẩn hóa số xe… ${t}`) });
          const docs = Object.entries(r.docs).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(', ');
          onMsg(`Đã chuẩn hóa số xe: danh mục Xe ${r.vehicles}${docs ? `; ${docs}` : ''}.`, r.errors.join('\n'));
        } catch (e) { onMsg('', e.message); }
        setBusy(false);
      }}>🧹 Chuẩn hóa số xe cũ</button>}
      <input ref={ref} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => e.target.files[0] && run(e.target.files[0])} />
    </span>
  );
}

function Cell({ f, r }) {
  const v = r[f.key];
  if (f.key === 'usedPct' && v != null) {
    const cls = v >= 100 ? 'full' : v >= 85 ? 'warn' : '';
    return (
      <span className="meter"><span className="bar"><div className={cls} style={{ width: `${Math.min(100, v)}%` }} /></span>{displayValue(f, v)}%</span>
    );
  }
  if (f.type === 'image') return v ? <img src={v} alt="" style={{ maxHeight: 22, maxWidth: 80, verticalAlign: 'middle' }} /> : '';
  const text = displayValue(f, v);
  if (f.type === 'url' && text) return <a href={/^https?:\/\//i.test(text) ? text : `https://${text}`} target="_blank" rel="noreferrer">{String(text).replace(/^https?:\/\//i, '').slice(0, 40)}</a>;
  if (f.type === 'textarea') return <span className="small" title={text}>{String(text).slice(0, 60)}{String(text).length > 60 ? '…' : ''}</span>;
  return text;
}

// Xóa 1 bản ghi danh mục (quản trị gốc xóa hẳn, người khác gửi đề nghị xóa). Trả về thông báo, '' khi người dùng bấm hủy
export async function removeRecord(cat, row, { isSuper, email, name }) {
  const used = await findUsage(cat, row._id);
  if (used) throw new Error(`Không xóa được: đang được dùng ở ${used}.`);
  let reason = '';
  if (isSuper) { if (!window.confirm(`Xóa ${cat.short} ${row.code || row.name || row._id}? Không khôi phục được.`)) return ''; }
  else { reason = window.prompt('Lý do xóa (quản trị gốc sẽ duyệt trước khi xóa hẳn):', ''); if (reason === null) return ''; }
  const { _id, ...data } = row;
  const r = await deleteOrRequest({ coll: cat.key, id: _id, label: data.name || data.code || _id, data, reason }, { email, name }, isSuper);
  return r === 'deleted' ? 'Đã xóa.' : 'Đã gửi yêu cầu xóa, chờ quản trị gốc duyệt.';
}

// ---------------------------------------------------------------------------
// Form thêm / sửa 1 bản ghi
// ---------------------------------------------------------------------------
export function EditForm({ cat, fields, row, existing = [], onClose, onSaved }) {
  const { canEdit, isAdmin, isSuper, email, name } = useApp();
  const isNew = !row._id;
  const editable = canEdit(cat, isNew ? null : row);
  const keys = keyFieldsOf(cat);
  // Vị trí / cửa xuất-nhập: quản trị đổi được Kho (VD DAMC → Kho chung CANG), bản ghi chuyển sang mã mới
  const movable = !isNew && isAdmin && ['locations', 'docks'].includes(cat.key);
  const [form, setForm] = useState(() => (isNew ? { ...defaultsOf(fields), ...row } : { ...row }));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const shownFields = fields.filter((f) => !f.hidden);
  const data = applyComputed(fields, form);

  const set = (k, v) => setForm((p) => ({ ...p, [k]: v }));
  const onPickRef = (f, refRow) => {
    // Trường tự thêm có "Liên kết với" ô chọn này: tự điền theo bản ghi vừa chọn
    const linked = fields.filter((x) => x.link?.via === f.key);
    if (!f.fill && !linked.length) return;
    setForm((p) => {
      const n = { ...p };
      Object.entries(f.fill || {}).forEach(([to, from]) => { n[to] = refRow[from] ?? ''; });
      linked.forEach((x) => { n[x.key] = refRow[x.link.field] ?? ''; });
      return n;
    });
  };

  const save = async (e) => {
    e.preventDefault();
    setErr('');
    const missing = fields.filter((f) => f.required && !f.computed && !f.system && (form[f.key] === '' || form[f.key] == null));
    // Thiếu mã/khóa thì không lưu được; thiếu trường khác vẫn cho lưu và đánh dấu ⚠ để bổ sung sau
    const missKey = missing.filter((f) => keys.includes(f.key));
    if (missKey.length) return setErr('Vui lòng nhập: ' + missKey.map((f) => f.label).join(', '));
    if (missing.length && !window.confirm(`Còn thiếu: ${missing.map((f) => f.label).join(', ')}.\nVẫn lưu và bổ sung sau?`)) return;
    if (!canEdit(cat, form)) return setErr('Bạn không có quyền lưu bản ghi cho kho này.');
    const out = {};
    fields.forEach((f) => {
      if (f.system) out[f.key] = isNew ? (form[f.key] ?? f.default ?? null) : row[f.key] ?? null;
      else out[f.key] = cleanValue(f, form[f.key]);
    });
    const final = applyComputed(fields, out);
    const newId = movable ? docIdOf(cat, final) : '';
    const moved = movable && newId && newId !== row._id;
    const id = isNew ? docIdOf(cat, final) : moved ? newId : row._id;
    if (!id) return setErr('Thiếu mã bản ghi.');
    setBusy(true);
    try {
      if (moved) {
        if ((await getDoc(doc(db, cat.key, id))).exists()) throw new Error(`${cat.short} ${final.code} đã có ở ${final.warehouse}. Xóa bản này hoặc chọn kho khác.`);
        const { _id, ...old } = row;
        await setDoc(doc(db, cat.key, id), { ...old, ...final, movedFrom: row._id, updatedAt: serverTimestamp(), updatedBy: email });
        try { await deleteDoc(doc(db, cat.key, row._id)); } catch { /* quản trị thường không xóa được: bản cũ để quản trị gốc xóa */ }
        onSaved(`Đã chuyển ${cat.short} ${final.code} sang ${final.warehouse}.`, id, final);
        setBusy(false);
        return;
      }
      if (isNew) {
        if (existing.some((r) => r._id === id) || (await getDoc(doc(db, cat.key, id))).exists())
          throw new Error('Mã này đã tồn tại trong danh mục.');
        await setDoc(doc(db, cat.key, id), { ...final, createdAt: serverTimestamp(), createdBy: email, updatedAt: serverTimestamp(), updatedBy: email });
      } else {
        await setDoc(doc(db, cat.key, id), { ...final, updatedAt: serverTimestamp(), updatedBy: email }, { merge: true });
      }
      // Khách hàng / NCC: cập nhật hồ sơ đối tác cùng mã (không chặn nếu lỗi)
      await syncFromCatalog(cat.key, [{ id, data: final }], { email });
      // Kho chung: tự gộp vị trí / cửa của các kho thành viên về Kho chung
      let extra = '';
      if (cat.key === 'warehouseGroups' && final.active !== false) {
        try {
          const r = await mergeIntoGroup({ ...final, code: id }, { email, canDelete: isSuper });
          if (r.locs || r.docks) extra = ` Đã gộp ${r.locs} vị trí${r.docks ? ` và ${r.docks} cửa xuất/nhập` : ''} của ${(final.members || []).join(', ')} vào ${id}: các kho thành viên dùng chung.`;
        } catch (e3) { extra = ` Chưa gộp được vị trí (${e3.code || e3.message}): vào Tồn kho & vận hành → Kho chung & vị trí dùng chung → Gộp.`; }
        // Bảo vệ / thủ kho: áp cho cả chuyến đang chạy chưa tới bước đó (không chỉ chuyến tạo sau)
        // (bấm Lưu lại Kho chung là áp lại cho chuyến đang chạy)
        if (final.hasGuard || row?.hasGuard) {
          try {
            const k = await applyGuardToTrips({ ...final, code: id }, { email, name });
            if (k) extra += ` Đã áp cài đặt bảo vệ cho ${k} chuyến đang chạy.`;
          } catch (e4) { extra += ` Chưa áp được cài đặt bảo vệ cho chuyến đang chạy (${e4.code || e4.message}).`; }
        }
      }
      onSaved((isNew ? 'Đã thêm.' : 'Đã lưu.') + extra, id, final);
    } catch (e2) {
      setErr(e2.code === 'permission-denied'
        ? `Không có quyền ghi ${cat.short}. Nếu đây là danh mục mới (VD Kho chung): quản trị gốc dán lại quy tắc Firestore mới (Firebase → Firestore Database → Rules → Publish). Nếu không: kiểm tra phân quyền.`
        : e2.message);
    }
    setBusy(false);
  };

  const remove = async () => {
    setErr('');
    try {
      const m = await removeRecord(cat, row, { isSuper, email, name });
      if (m) onSaved(m);
    } catch (e) {
      setErr(e.message);
    }
  };

  return (
    <Modal title={(isNew ? 'Thêm ' : editable ? 'Sửa ' : 'Xem ') + cat.short} onClose={onClose}>
      <form onSubmit={save}>
        {editable && (
          <div className="form-tools-bar" style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 6 }}>
            <AddFieldButton formKey={cat.key} vias={fields.filter((f) => f.type === 'ref' && catalogByKey(f.ref)).map((f) => ({ key: f.key, label: f.label, ref: f.ref }))} />
          </div>
        )}
        <div className="form-grid">
          {shownFields.map((f) => {
            const ro = !editable || f.computed || f.system || (!isNew && keys.includes(f.key) && !(movable && f.key === 'warehouse'));
            return (
              <Field key={f.key} label={f.label} required={f.required && !ro} help={f.help} full={f.type === 'multiref' || (f.type === 'textarea' && !f.width)} size={f}>
                {ro && (f.computed || f.system) ? (
                  <div className="readonly-val">{String(displayValue(f, data[f.key]) || '—')}{f.key === 'usedPct' && data[f.key] != null ? '%' : ''}</div>
                ) : (
                  <FieldInput field={f} value={form[f.key]} onChange={(v) => set(f.key, v)} disabled={ro} onPickRef={onPickRef} />
                )}
                {f.key === cat.idField && !isNew && (
                  <div style={{ marginTop: 4 }}><RenameCodeButton cat={cat} row={row} onDone={(t, id) => onSaved(t, id)} /></div>
                )}
                {cat.key === 'users' && f.key === 'email' && !isNew && isAdmin && (
                  <div style={{ marginTop: 4 }}><RenameUserButton row={row} existing={existing} onDone={(t) => onSaved(t, row._id)} /></div>
                )}
              </Field>
            );
          })}
        </div>
        {!isNew && row.updatedBy && <p className="small">Sửa lần cuối bởi {row.updatedBy}</p>}
        <ErrorBox error={err} />
        <div className="form-actions">
          {!isNew && (isSuper || editable) && <button type="button" className="btn danger" onClick={remove} style={{ marginRight: 'auto' }}>{isSuper ? 'Xóa' : 'Đề nghị xóa'}</button>}
          {!isNew && ['soldto', 'suppliers'].includes(cat.key) && <AddRoleButton catKey={cat.key} row={row} onDone={(t, e2) => onSaved(t, row._id, null, e2)} />}
          <button type="button" className="btn" onClick={onClose}>Đóng</button>
          {editable && <button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button>}
        </div>
      </form>
    </Modal>
  );
}

// Tìm danh mục khác đang tham chiếu tới bản ghi (để chặn xóa)
async function findUsage(cat, id) {
  for (const c of CATALOGS) {
    for (const f of c.fields) {
      if (f.ref !== cat.key) continue;
      const cond = f.type === 'multiref' ? where(f.key, 'array-contains', id) : where(f.key, '==', id);
      const s = await getDocs(query(collection(db, c.key), cond, limit(1)));
      if (!s.empty) return `${c.short} (${s.docs[0].id})`;
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Nhập Excel: khớp tiêu đề cột với tên trường (không phân biệt dấu/hoa thường)
// ---------------------------------------------------------------------------

async function importRows(cat, fields, file, app) {
  const sheet = await readFirstSheet(file);
  if (sheet.length < 2) throw new Error('File không có dữ liệu (dòng 1 là tiêu đề, dữ liệu từ dòng 2).');
  const header = sheet[0].map(norm);
  // Trường hình (logo) không nhập bằng Excel: giữ nguyên hình đã tải lên
  const inputFields = fields.filter((f) => !f.computed && !f.system && f.type !== 'image');
  const colOf = {};
  inputFields.forEach((f) => {
    const i = header.findIndex((h) => h && (h === norm(f.label) || h === norm(f.key)));
    if (i >= 0) colOf[f.key] = i;
  });
  const missingKeys = keyFieldsOf(cat).filter((k) => colOf[k] === undefined);
  if (missingKeys.length)
    throw new Error('Thiếu cột bắt buộc: ' + missingKeys.map((k) => fields.find((f) => f.key === k)?.label).join(', ') + '. Hãy dùng File mẫu.');

  // Dữ liệu tham chiếu để kiểm tra mã và tự điền
  const refData = {};
  for (const f of inputFields.filter((x) => x.type === 'ref' && colOf[x.key] !== undefined)) {
    if (refData[f.ref]) continue;
    const s = await getDocs(collection(db, f.ref));
    refData[f.ref] = new Map(s.docs.map((d) => [d.id, d.data()]));
    // refAlso (VD Kho chung): mã ở danh mục thứ 2 cũng hợp lệ
    if (f.refAlso) (await getDocs(collection(db, f.refAlso))).docs.forEach((d) => { if (!refData[f.ref].has(d.id)) refData[f.ref].set(d.id, d.data()); });
  }

  // Đọc lại dữ liệu hiện có từ máy chủ (không phụ thuộc bảng đang hiển thị)
  const snap = await getDocs(collection(db, cat.key));
  const current = snap.docs.map((d) => ({ _id: d.id, ...d.data() }));
  const existingIds = new Set(current.map((r) => r._id));
  const existingMap = new Map(current.map((r) => [r._id, r]));
  const skipped = [];
  const incomplete = [];
  const writes = [];
  sheet.slice(1).forEach((cells, idx) => {
    const line = idx + 2;
    if (cells.every((c) => String(c ?? '').trim() === '')) return;
    const r = {};
    // Thiếu thông tin hoặc mã tham chiếu chưa có: vẫn nhập, ghi chú lại để bổ sung sau (chỉ bỏ qua khi thiếu mã/khóa)
    const notes = [];
    for (const f of inputFields) {
      if (colOf[f.key] === undefined) continue;
      const raw = cells[colOf[f.key]];
      if (NUMERIC_TYPES.includes(f.type)) r[f.key] = toNumber(raw);
      else if (f.type === 'date') r[f.key] = toYmd(raw);
      // Ô trống: không ghi (dòng mới lấy mặc định, dòng đã có giữ nguyên)
      else if (f.type === 'checkbox') { if (String(raw ?? '').trim() !== '') r[f.key] = TRUE_WORDS.includes(norm(raw)); }
      else if (f.type === 'select' && f.options?.length) {
        // Nhận cả mã (active) lẫn tên hiển thị (Sử dụng / Ngừng sử dụng), không phân biệt dấu
        const v = matchOption(f, raw);
        if (v) r[f.key] = v; // ô trống: dòng mới lấy mặc định, dòng đã có giữ nguyên
        else if (v === '') continue;
        else if (f.fixedChoices) { notes.push(`${f.label} "${String(raw).trim()}" không hợp lệ (chọn: ${f.options.filter((o) => o !== '').map((o) => optionLabel(f, o)).join(' | ')})`); }
        else r[f.key] = String(raw ?? '').trim();
      }
      else r[f.key] = cleanValue(f, raw instanceof Date ? toYmd(raw) : String(raw ?? ''));
    }
    for (const f of inputFields.filter((x) => x.type === 'ref' && r[x.key])) {
      const ref = refData[f.ref]?.get(r[f.key]);
      if (!ref) { notes.push(`${f.label} "${r[f.key]}" chưa có trong danh mục`); continue; }
      if (f.fill) Object.entries(f.fill).forEach(([to, from]) => { if (!r[to]) r[to] = ref[from] ?? ''; });
    }
    // Tài khoản đơn vị vận tải nhập xe / tài xế: luôn ghi đơn vị của mình
    if (cat.carrierField && app.myCarrier) r[cat.carrierField] = app.myCarrier;
    if (cat.warehouseField && !app.canEdit(cat, r)) return skipped.push(`Dòng ${line}: không có quyền với kho ${r[cat.warehouseField]}`);
    const keyMissing = keyFieldsOf(cat).filter((k) => r[k] === '' || r[k] == null);
    const id = keyMissing.length ? '' : docIdOf(cat, r);
    if (!id) return skipped.push(`Dòng ${line}: thiếu ${keyMissing.map((k) => fields.find((f) => f.key === k)?.label).join(', ') || 'mã'} (bắt buộc để nhận diện dòng)`);
    const isNew = !existingIds.has(id);
    // Cập nhật dòng đã có: ô trống trong file không xóa dữ liệu cũ
    if (!isNew) Object.keys(r).forEach((k) => { if (r[k] === '' || r[k] == null) delete r[k]; });
    const after = { ...(isNew ? {} : existingMap.get(id)), ...r };
    const missing = inputFields.filter((f) => f.required && !f.hidden && (after[f.key] === '' || after[f.key] == null));
    if (missing.length) notes.unshift(`thiếu ${missing.map((f) => f.label).join(', ')}`);
    if (notes.length) incomplete.push(`Dòng ${line}: ${notes.join('; ')}`);
    writes.push({ id, r, isNew });
  });

  // Bản ghi trùng mã trong cùng file: dòng sau ghi đè dòng trước
  const byId = new Map(writes.map((w) => [w.id, w]));
  const list = [...byId.values()];
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach(({ id, r, isNew }) => {
      const base = isNew ? defaultsOf(fields) : existingMap.get(id);
      const merged = applyComputed(fields, { ...base, ...r });
      const payload = {};
      fields.forEach((f) => { if (merged[f.key] !== undefined) payload[f.key] = merged[f.key]; });
      delete payload._id;
      Object.assign(payload, { updatedAt: serverTimestamp(), updatedBy: app.email });
      if (isNew) Object.assign(payload, { createdAt: serverTimestamp(), createdBy: app.email });
      batch.set(doc(db, cat.key, id), payload, { merge: true });
    });
    await batch.commit();
  }
  const written = list.map(({ id, r, isNew }) => ({ id, data: { ...(isNew ? defaultsOf(fields) : existingMap.get(id)), ...r } }));
  return { added: list.filter((w) => w.isNew).length, updated: list.filter((w) => !w.isNew).length, skipped, incomplete, written };
}
