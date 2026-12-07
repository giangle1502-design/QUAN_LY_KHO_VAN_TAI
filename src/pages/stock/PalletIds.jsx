import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useMyWarehouses, useStockMulti } from '../../lib/hooks';
import { assignExistingPids, enablePalletIds, isPid, migrateSplit, palletIdsOn, sumKg, usesPalletIds } from '../../lib/palletIds';
import { whLabel } from '../../lib/whGroups';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtInt, fmtNum, matchQ } from '../../lib/utils';
import { usePref } from '../../lib/prefs';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { ColumnPicker } from '../../components/FormTools';
import { useTableTools } from '../../components/TableTools';
import { CloseButton, ErrorBox } from '../../components/ui';
import CompanyBadge from '../../components/CompanyBadge';
import MultiPick from '../../components/MultiPick';

// ============================================================================
// Mã pallet hàng hóa (Kho Đức Hòa): danh sách từng pallet đang có trong kho (mã PL…, vị trí, mã hàng, lot, kg),
// gõ / quét mã để tìm, in lại nhãn pallet có QR + mã vạch, và cấp mã cho tồn đang có (chưa có mã) theo số pallet ở vị trí.
// ============================================================================
const num = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const PAGE = 300;

// Mỗi tab 1 cấu hình cột / sắp xếp riêng (lưu theo người dùng): đổi tab thì dựng lại bảng
export default function PalletIds() {
  const [params] = useSearchParams();
  const tab = params.get('tab') || 'list';
  return <PalletIdsTab key={tab} />;
}

function PalletIdsTab() {
  const { isAdmin, email, name } = useApp();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'list';
  const warehouses = useMyWarehouses();
  const pidWhs = useMemo(() => warehouses.filter((w) => usesPalletIds(w.code)), [warehouses]);
  const [whSel, setWhSel] = usePref('pallet-ids:whs', []);
  const whs = (whSel.length ? whSel.filter((c) => pidWhs.some((w) => w.code === c)) : []).length ? whSel : pidWhs.map((w) => w.code);
  const { rows: stock, loading } = useStockMulti(whs);
  const items = useCollection('items').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const [on, setOn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [prog, setProg] = useState(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => { palletIdsOn().then(setOn); }, []);

  // Mỗi pallet 1 dòng
  const pallets = useMemo(() => stock.flatMap((r) => (Array.isArray(r.pids) ? r.pids : []).map((p) => ({
    _id: p.id, id: p.id, kg: num(p.kg), stockId: r._id, warehouse: r.warehouse, company: r.company || '', location: r.location, item: r.item,
    itemName: r.itemName || itemMap.get(r.item)?.name || '', lot: r.lot || '', goodsStatus: r.goodsStatus || '', pledgee: r.pledgee || '', inDate: r.inDate || '',
    from: p.from || '',
  }))), [stock, itemMap]);
  // Dòng tồn còn kg chưa có mã
  const missing = useMemo(() => stock.map((r) => {
    const left = num(r.kg) - sumKg(r.pids);
    if (left <= 0.001) return null;
    return { ...r, left, plan: migrateSplit(r, itemMap.get(r.item)) };
  }).filter(Boolean), [stock, itemMap]);
  const missPallets = missing.reduce((a, r) => a + r.plan.length, 0);

  const cols = tab === 'list' ? [
    { key: 'id', label: 'Mã pallet', cls: 'mono nowrap', render: (r) => <b>{r.id}</b> },
    { key: 'warehouse', label: 'Kho', cls: 'nowrap', render: (r) => r.warehouse },
    { key: 'company', label: 'Pháp nhân', render: (r) => <CompanyBadge code={r.company} />, excel: (r) => r.company },
    { key: 'location', label: 'Vị trí', cls: 'mono nowrap', render: (r) => r.location },
    { key: 'item', label: 'Mã hàng', cls: 'mono nowrap', render: (r) => r.item },
    { key: 'itemName', label: 'Tên hàng', render: (r) => r.itemName },
    { key: 'lot', label: 'Lot', cls: 'mono', render: (r) => r.lot },
    { key: 'goodsStatus', label: 'TTHH', render: (r) => `${r.goodsStatus}${r.pledgee ? ` (${r.pledgee})` : ''}` },
    { key: 'kg', label: 'Số lượng (kg)', num: true, sortVal: (r) => r.kg, render: (r) => fmtNum(r.kg, 2) },
    { key: 'inDate', label: 'Ngày nhập', date: true, sortVal: (r) => r.inDate, render: (r) => fmtDate(r.inDate) },
    { key: 'from', label: 'Tách từ pallet', hideDefault: true, cls: 'mono', render: (r) => r.from },
  ] : [
    { key: 'warehouse', label: 'Kho', cls: 'nowrap', render: (r) => r.warehouse },
    { key: 'company', label: 'Pháp nhân', render: (r) => <CompanyBadge code={r.company} />, excel: (r) => r.company },
    { key: 'location', label: 'Vị trí', cls: 'mono nowrap', render: (r) => r.location },
    { key: 'item', label: 'Mã hàng', cls: 'mono nowrap', render: (r) => r.item },
    { key: 'itemName', label: 'Tên hàng', render: (r) => r.itemName || itemMap.get(r.item)?.name || '' },
    { key: 'lot', label: 'Lot', cls: 'mono', render: (r) => r.lot || '' },
    { key: 'goodsStatus', label: 'TTHH', render: (r) => `${r.goodsStatus || ''}${r.pledgee ? ` (${r.pledgee})` : ''}` },
    { key: 'left', label: 'Kg chưa có mã', num: true, sortVal: (r) => r.left, render: (r) => fmtNum(r.left, 2) },
    { key: 'pallets', label: 'Pallet đang ghi', num: true, sortVal: (r) => num(r.pallets), render: (r) => fmtNum(num(r.pallets), 2) },
    { key: 'plan', label: 'Sẽ cấp (mã)', num: true, sortVal: (r) => r.plan.length, render: (r) => <span title={r.plan.map((k) => fmtNum(k)).join(' + ')}>{fmtInt(r.plan.length)}</span> },
  ];
  const pid = `pallet-ids-${tab}`;
  const [hidden, setHidden] = usePref(`${pid}:hidden`, cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref(`${pid}:cols`, []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => !hidden.includes(c.key));

  // Ô tìm: gõ / quét đúng 1 mã pallet thì chỉ hiện pallet đó
  const scan = q.trim().toUpperCase();
  const src = tab === 'list' ? pallets : missing;
  const base = useMemo(() => (tab === 'list' && isPid(scan) ? pallets.filter((r) => r.id === scan)
    : src.filter((r) => matchQ(q, r.id, r.warehouse, r.company, r.location, r.item, r.itemName, itemMap.get(r.item)?.name, r.lot, r.goodsStatus))), [src, q, scan, tab, pallets, itemMap]);
  const tools = useTableTools(pid, cols, base, { defaultSort: tab === 'list' ? [{ key: 'location', dir: 'asc' }, { key: 'id', dir: 'asc' }] : [{ key: 'location', dir: 'asc' }] });
  const view = tools.rows;

  const switchTab = (k) => { setParams({ tab: k }); setSel(new Set()); setLimit(PAGE); setQ(''); };
  const toggle = (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageRows = view.slice(0, limit);
  const allOn = pageRows.length > 0 && pageRows.every((r) => sel.has(r._id));
  const toggleAll = () => setSel((s) => { const n = new Set(s); pageRows.forEach((r) => (allOn ? n.delete(r._id) : n.add(r._id))); return n; });

  const excel = () => exportSheets(tab === 'list' ? 'Ma_pallet_hang_hoa' : 'Ton_chua_co_ma_pallet', {
    [tab === 'list' ? 'Mã pallet' : 'Chưa có mã']: view.map((r) => Object.fromEntries(shown.map((c) => [c.label, c.excel ? c.excel(r) : c.num ? (c.sortVal ? c.sortVal(r) : num(r[c.key])) : c.key === 'goodsStatus' ? `${r.goodsStatus || ''}${r.pledgee ? ` (${r.pledgee})` : ''}` : c.key === 'inDate' ? r.inDate : c.key === 'itemName' ? (r.itemName || itemMap.get(r.item)?.name || '') : r[c.key] ?? '']))),
  });

  const turnOn = async () => {
    setErr(''); setBusy(true);
    try { await enablePalletIds({ email }); setOn(true); setMsg('Đã bật mã pallet hàng hóa. Từ giờ phiếu nhập ở kho in nhãn được cấp mã cho từng pallet. Bấm tab "Tồn chưa có mã" để cấp mã cho tồn đang có.'); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const assign = async () => {
    const rows = (sel.size ? view.filter((r) => sel.has(r._id)) : view).filter((r) => r.plan.length);
    if (!rows.length) return setErr('Không có dòng tồn nào cần cấp mã.');
    const n = rows.reduce((a, r) => a + r.plan.length, 0);
    if (!window.confirm(`Cấp ${fmtInt(n)} mã pallet cho ${fmtInt(rows.length)} dòng tồn${sel.size ? ' đã tick' : ' đang hiện'}?\n\nSố pallet theo số pallet đang ghi ở từng vị trí (không có thì theo quy cách mã hàng).`)) return;
    setErr(''); setMsg(''); setBusy(true); setProg({ done: 0, total: rows.length });
    try {
      const r = await assignExistingPids(rows.map((x) => x._id), itemMap, { email, name }, setProg);
      setMsg(`Đã cấp ${fmtInt(r.pallets)} mã pallet cho ${fmtInt(r.rows)} dòng tồn.`);
      setSel(new Set());
    } catch (e) { setErr(e.message); }
    setBusy(false); setProg(null);
  };
  const printIds = [...sel].filter((id) => tab === 'list' && pallets.some((p) => p.id === id));

  return (
    <div>
      <div className="page-head">
        <h1>🔖 Mã pallet hàng hóa</h1>
        <div className="actions">
          <div className="seg">
            <button type="button" className={tab === 'list' ? 'on' : ''} onClick={() => switchTab('list')}>Danh sách mã pallet ({fmtInt(pallets.length)})</button>
            <button type="button" className={tab === 'missing' ? 'on' : ''} onClick={() => switchTab('missing')}>Tồn chưa có mã ({fmtInt(missing.length)} dòng · {fmtInt(missPallets)} pallet)</button>
          </div>
          <CloseButton to="/kho/ton" />
        </div>
      </div>
      <p className="hint">
        Mỗi pallet nhập vào kho có in nhãn ({pidWhs.map((w) => w.code).join(', ') || 'chưa có kho nào'}) được cấp 1 mã tăng dần (PL0000001…), in trên nhãn kèm QR và mã vạch.
        Khi xuất, chuyển vị trí, đổi tình trạng, hệ thống tự chỉ định pallet (pallet nhỏ trước); xuất lẻ thì pallet giữ mã, chỉ trừ kg; chuyển một phần thì phần chuyển đi được cấp mã mới.
        Hiện mã pallet chỉ ghi trên hệ thống, chưa cần khớp pallet thực tế. Kho cảng, 3PL, kho khách vẫn quản lý theo kg / lot như cũ.
      </p>
      {on === false && (
        <div className="warn-box" style={{ marginBottom: 10 }}>
          <b>Chưa bật mã pallet hàng hóa.</b> Quản trị dán quy tắc Firestore mới (firestore.rules) rồi bấm <b>Bật mã pallet</b>. Chưa bật thì mọi phiếu chạy như cũ.
          {isAdmin && <> <button type="button" className="btn primary sm" disabled={busy} onClick={turnOn}>🔖 Bật mã pallet</button></>}
        </div>
      )}
      <ErrorBox error={err} />
      {msg && <div className="ok-box" style={{ marginBottom: 10 }}>{msg}</div>}
      {prog && <div className="hint" style={{ marginBottom: 10 }}>Đang cấp mã: {fmtInt(prog.done)}/{fmtInt(prog.total)} dòng tồn…</div>}

      <div className="card">
        <div className="filters" style={{ padding: '8px 12px', flexWrap: 'wrap' }}>
          <MultiPick value={whSel.filter((c) => pidWhs.some((w) => w.code === c))} onChange={setWhSel} allLabel="Mọi kho in nhãn" unit="kho"
            opts={pidWhs.map((w) => ({ value: w.code, label: whLabel(w.code), short: w.code }))} />
          <input type="search" autoFocus placeholder={tab === 'list' ? 'Gõ hoặc quét mã pallet (PL…), mã hàng, lot, vị trí…' : 'Tìm mã hàng, lot, vị trí (VD dãy A)…'}
            value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} style={{ flex: 1, minWidth: 240 }} />
          <div className="actions" style={{ marginLeft: 'auto' }}>
            {tab === 'list' && <Link className={'btn' + (printIds.length ? ' primary' : ' disabled')} to={printIds.length ? `/kho/ma-pallet/in?ids=${printIds.join(',')}` : '#'} target={printIds.length ? '_blank' : undefined}
              onClick={(e) => { if (!printIds.length) { e.preventDefault(); setErr('Tick các pallet cần in nhãn.'); } }}>🏷️ In nhãn ({printIds.length})</Link>}
            {tab === 'missing' && isAdmin && <button type="button" className="btn primary" disabled={busy || !on || !view.length} onClick={assign}>🔖 Cấp mã {sel.size ? `${sel.size} dòng đã tick` : `${fmtInt(view.length)} dòng đang hiện`}</button>}
            <button type="button" className="btn" disabled={!view.length} onClick={excel}>⬇ Excel</button>
            {tools.toolbar}
            <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
          </div>
        </div>
        {tools.advPanel}
        {tools.popup}
        <div className="table-wrap" style={{ maxHeight: '64vh', overflow: 'auto' }}>
          <table className="picker">
            <thead><tr>
              <th style={{ width: 34 }}><input type="checkbox" checked={allOn} onChange={toggleAll} title="Tích / bỏ tích mọi dòng đang hiện" /></th>
              {shown.map((c) => <th key={c.key} className={c.num ? 'num' : undefined} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={shown.length + 1} className="small">Đang tải tồn…</td></tr>}
              {!loading && !view.length && <tr><td colSpan={shown.length + 1} className="small">{tab === 'list' ? (isPid(scan) ? `Không tìm thấy pallet ${scan} trong kho đang chọn (có thể đã xuất).` : 'Chưa có pallet nào có mã.') : 'Mọi dòng tồn đã có mã pallet.'}</td></tr>}
              {pageRows.map((r) => (
                <tr key={r._id} className={sel.has(r._id) ? 'picked' : ''}>
                  <td><input type="checkbox" checked={sel.has(r._id)} onChange={() => toggle(r._id)} /></td>
                  {shown.map((c) => <td key={c.key} className={c.cls || (c.num ? 'num' : undefined)}>{c.render(r)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {view.length > limit && <div style={{ padding: '6px 12px' }}><button type="button" className="btn sm" onClick={() => setLimit((k) => k + PAGE)}>Hiện thêm (đang hiện {fmtInt(limit)}/{fmtInt(view.length)})</button></div>}
        <div className="small" style={{ padding: '6px 12px' }}>
          {tab === 'list' ? `${fmtInt(view.length)} pallet · ${fmtNum(view.reduce((a, r) => a + r.kg, 0), 2)} kg` : `${fmtInt(view.length)} dòng tồn · ${fmtNum(view.reduce((a, r) => a + r.left, 0), 2)} kg · sẽ cấp ${fmtInt(view.reduce((a, r) => a + r.plan.length, 0))} mã`}
        </div>
      </div>
    </div>
  );
}
