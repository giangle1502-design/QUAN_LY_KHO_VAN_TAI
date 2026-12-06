import { useMemo, useState } from 'react';
import CompanyBadge from '../../components/CompanyBadge';
import { Link } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useMyWarehouses, useOpCompany, useOpWarehouse, useStock, useStockMulti, useWaitingOut } from '../../lib/hooks';
import { locsOfWh, siblingsOf, whsForCo } from '../../lib/whGroups';
import { MV_FORM } from '../../catalogs';
import { estPallets, postMovement } from '../../lib/stock';
import { vnDate } from '../../lib/trips';
import { fmtDate, fmtNum, matchQ } from '../../lib/utils';
import { usePref } from '../../lib/prefs';
import { ColumnPicker, WithAdd } from '../../components/FormTools';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { useTableTools } from '../../components/TableTools';
import { CloseButton, ErrorBox, Field } from '../../components/ui';
import { CompanyPicker } from '../../components/TripBits';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import Select from '../../components/Select';
import { DIFF_ITEM_MSG, hasCapacity, otherItemsAt, withStockOccupancy } from '../../lib/capacity';
import { LocationSelect } from './MovementForm';

// ============================================================================
// Chuyển vị trí dạng bảng: hiện toàn bộ tồn của kho (pháp nhân, mã hàng, tên hàng, lot, vị trí, số lượng),
// tick nhiều dòng, chọn vị trí chuyển đến cho từng dòng (hoặc 1 vị trí cho mọi dòng đã tick) → lưu 1 phiếu CV.
// Kiểm tra như phiếu từng dòng: vị trí đến khác vị trí cũ, hỏi lại khi vị trí đang chứa mã khác,
// cảnh báo vượt sức chứa (pallet) của vị trí đến, phải tích xác nhận mới lưu.
// ============================================================================
const num = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const r3 = (x) => Math.round(x * 1000) / 1000;
const PAGE = 200;

// Số pallet / bao của phần chuyển: theo tỷ lệ kg so với dòng tồn
function part(r, kg) {
  const k = num(r.kg) > 0 ? Math.min(1, kg / num(r.kg)) : 1;
  return { kg: r3(kg), pallets: r3(num(r.pallets) * k), bags: r3(num(r.bags) * k) };
}

export default function MoveTable() {
  const { email, name } = useApp();
  const warehouses = useMyWarehouses();
  const [whMem, setWhMem] = useOpWarehouse();
  const [opCo, setOpCo] = useOpCompany();
  const [co, setCo] = useState(opCo);
  const wh = warehouses.find((w) => w.code === whMem) || (warehouses.length === 1 ? warehouses[0] : null);
  const whCode = wh?.code || '';
  const items = useCollection('items').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const { rows: stockAll, loading } = useStock(whCode || '__none__');
  // Hàng đang giữ cho phiếu xuất chờ giải chấp: chỉ chuyển phần còn lại
  const waitOut = useWaitingOut();
  const stock = useMemo(() => (!waitOut.byStock?.size ? stockAll : stockAll.map((r) => {
    const h = waitOut.byStock.get(r._id);
    return h ? { ...r, kg: r3(num(r.kg) - h.kg), bags: r3(num(r.bags) - h.bags), pallets: r3(num(r.pallets) - h.pallets), heldKg: h.kg } : r;
  }).filter((r) => num(r.kg) > 0.001)), [stockAll, waitOut]);
  // Vị trí + chỗ trống: kho thuộc kho chung tính tồn của mọi kho pháp nhân dùng chung vị trí
  const whLocations = locsOfWh(useCollection('locations').rows, whCode);
  const sib = useStockMulti(whCode ? siblingsOf(whCode) : []);
  const occStock = sib.rows.length || !stockAll.length ? sib.rows : stockAll;
  const locations = useMemo(() => withStockOccupancy(whLocations, occStock, itemMap), [whLocations, occStock, itemMap]);
  const locBy = useMemo(() => new Map(locations.map((l) => [l.code, l])), [locations]);
  const ex = useExtraFields(MV_FORM.move);

  const [sel, setSel] = useState({}); // stockId → { kg: chuỗi, to }
  const [q, setQ] = useState('');
  const [fLoc, setFLoc] = useState('');
  const [bulkTo, setBulkTo] = useState('');
  const [date, setDate] = useState(vnDate());
  const [note, setNote] = useState('');
  const [overOk, setOverOk] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  const changeWh = (v) => { setWhMem(v); setSel({}); setDone(''); setErr(''); };
  const changeCo = (v) => { setCo(v); setOpCo(v); setSel({}); };

  const cols = [
    { key: 'company', label: 'Pháp nhân', render: (r) => <CompanyBadge code={r.company} /> },
    { key: 'item', label: 'Mã hàng', cls: 'mono nowrap', render: (r) => r.item },
    { key: 'itemName', label: 'Tên hàng', render: (r) => r.itemName || itemMap.get(r.item)?.name || '' },
    { key: 'lot', label: 'Lot', cls: 'mono', render: (r) => r.lot || '' },
    { key: 'location', label: 'Vị trí', cls: 'mono nowrap', render: (r) => <>{r.location}{locBy.get(r.location)?.blockStock ? ' 🚫' : ''}</> },
    { key: 'goodsStatus', label: 'TTHH', render: (r) => `${r.goodsStatus || ''}${r.pledgee ? ` (${r.pledgee})` : ''}` },
    { key: 'inDate', label: 'Ngày nhập', hideDefault: true, date: true, sortVal: (r) => r.inDate || '', render: (r) => fmtDate(r.inDate) },
    { key: 'kg', label: 'Số lượng (kg)', num: true, sortVal: (r) => num(r.kg), render: (r) => <>{fmtNum(num(r.kg), 2)}{r.heldKg ? <div className="small" title="Đang giữ cho phiếu xuất chờ giải chấp">giữ {fmtNum(r.heldKg, 2)}</div> : null}</> },
    { key: 'pallets', label: 'Pallet', num: true, sortVal: (r) => num(r.pallets), render: (r) => fmtNum(num(r.pallets), 2) },
    { key: 'bags', label: 'Số bao', num: true, hideDefault: true, sortVal: (r) => num(r.bags), render: (r) => fmtNum(num(r.bags)) },
    { key: 'qty', label: 'SL chuyển (kg)', num: true, noFilter: true, noSort: true, locked: true, render: () => '' },
    { key: 'to', label: 'Vị trí chuyển đến', noFilter: true, noSort: true, locked: true, render: () => '' },
  ];
  const pid = 'move-table';
  const [hidden, setHidden] = usePref(`${pid}:hidden`, cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref(`${pid}:cols`, []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hidden.includes(c.key));

  const base = useMemo(() => stock.filter((r) => (!co || (r.company || '') === co) && (!fLoc || r.location === fLoc)
    && matchQ(q, r.company, r.item, r.itemName, itemMap.get(r.item)?.name, r.lot, r.location, r.goodsStatus, r.pledgee)), [stock, co, fLoc, q, itemMap]);
  const tools = useTableTools(pid, cols.filter((c) => !['qty', 'to'].includes(c.key)), base, { defaultSort: [{ key: 'location', dir: 'asc' }] });
  const view = tools.rows;
  const byId = useMemo(() => new Map(stock.map((r) => [r._id, r])), [stock]);
  const picked = Object.keys(sel).map((id) => byId.get(id)).filter(Boolean);

  const toggle = (r) => setSel((s) => {
    const n = { ...s };
    if (n[r._id]) delete n[r._id];
    else n[r._id] = { kg: String(r3(num(r.kg))), to: bulkTo && bulkTo !== r.location ? bulkTo : '' };
    return n;
  });
  const setRow = (id, patch) => setSel((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
  const allOn = view.length > 0 && view.slice(0, limit).every((r) => sel[r._id]);
  const toggleAll = () => {
    if (allOn) return setSel((s) => { const n = { ...s }; view.slice(0, limit).forEach((r) => delete n[r._id]); return n; });
    return setSel((s) => {
      const n = { ...s };
      view.slice(0, limit).forEach((r) => { if (!n[r._id]) n[r._id] = { kg: String(r3(num(r.kg))), to: bulkTo && bulkTo !== r.location ? bulkTo : '' }; });
      return n;
    });
  };
  // 1 vị trí đến cho mọi dòng đã tick (bỏ qua dòng đang ở chính vị trí đó)
  const applyBulk = (v) => {
    setBulkTo(v);
    if (!v || !picked.length) return;
    const diff = [...new Set(picked.filter((r) => r.location !== v).map((r) => r.item))].filter((it) => otherItemsAt(locBy.get(v), it));
    if (diff.length && !window.confirm(`${DIFF_ITEM_MSG}?\n\nVị trí ${v} đang chứa: ${locBy.get(v).items.join(', ')}\nMã hàng chuyển đến: ${diff.join(', ')}`)) return;
    setSel((s) => Object.fromEntries(Object.entries(s).map(([id, x]) => [id, { ...x, to: byId.get(id)?.location === v ? x.to : v }])));
  };

  // Sức chứa vị trí đến: pallet chuyển vào so với chỗ trống (cộng phần các dòng tick đang chuyển ra khỏi chính vị trí đó)
  const capInfo = useMemo(() => {
    const inc = new Map(); const outP = new Map();
    for (const r of picked) {
      const x = sel[r._id];
      const p = estPallets(itemMap.get(r.item), part(r, Math.min(num(x.kg), num(r.kg))));
      outP.set(r.location, (outP.get(r.location) || 0) + p);
      if (x.to) inc.set(x.to, (inc.get(x.to) || 0) + p);
    }
    const res = new Map();
    for (const [code, need] of inc) {
      const loc = locBy.get(code);
      if (!hasCapacity(loc)) continue;
      const free = Math.max(0, r3(num(loc.capacity) - num(loc.currentPallets) + (outP.get(code) || 0)));
      res.set(code, { code, need: r3(need), free, capacity: num(loc.capacity), over: need > free + 1e-6 });
    }
    return res;
  }, [picked, sel, itemMap, locBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const overs = [...capInfo.values()].filter((c) => c.over);

  const save = async () => {
    setErr(''); setDone('');
    if (!whCode) return setErr('Chọn kho.');
    if (!picked.length) return setErr('Tick ít nhất 1 dòng tồn cần chuyển.');
    if (ex.missing()) return setErr(`Vui lòng nhập: ${ex.missing()}`);
    const lines = [];
    for (const r of picked) {
      const x = sel[r._id];
      const tag = `${r.item} · lot ${r.lot || '-'} · ${r.location}: `;
      const kg = r3(num(x.kg));
      if (!(kg > 0)) return setErr(tag + 'nhập số kg chuyển.');
      if (kg > num(r.kg) + 0.001) return setErr(tag + `chỉ còn ${fmtNum(num(r.kg), 2)} kg.`);
      if (!x.to) return setErr(tag + 'chọn vị trí chuyển đến.');
      if (x.to === r.location) return setErr(tag + 'vị trí chuyển đến phải khác vị trí cũ.');
      if (locBy.get(x.to)?.locked) return setErr(tag + `vị trí ${x.to} đang khóa.`);
      const q2 = part(r, kg);
      lines.push({ item: r.item, itemName: r.itemName || itemMap.get(r.item)?.name || '', lot: r.lot || '', mfgDate: r.mfgDate || '', expDate: r.expDate || '', inDate: r.inDate || '',
        location: r.location, goodsStatus: r.goodsStatus, pledgee: r.pledgee || '', company: r.company || '',
        bags: q2.bags, pallets: q2.pallets, kg: q2.kg, toLocation: x.to });
    }
    if (overs.length && !overOk) return setErr(`Vượt sức chứa vị trí ${overs.map((c) => c.code).join(', ')}: chọn vị trí khác hoặc tích "Xác nhận chuyển vượt giới hạn".`);
    const cos = [...new Set(lines.map((l) => l.company))];
    if (!window.confirm(`Lập 1 phiếu chuyển vị trí ${lines.length} dòng (${fmtNum(lines.reduce((a, l) => a + l.kg, 0), 2)} kg) ở kho ${whCode}?`)) return;
    setBusy(true);
    try {
      const res = await postMovement({ type: 'move', warehouse: whCode, company: cos.length === 1 ? cos[0] : '', date, tripId: '', partyCode: '', partyName: '', shipCode: '',
        reason: '', note: note.trim(), ...ex.values(), lines }, { email, name });
      setDone(typeof res === 'string' ? res : res.id);
      setSel({}); setNote(''); setOverOk(false); ex.reset?.();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const locOpts = [...new Set(stock.map((r) => r.location))].sort();
  const total = picked.reduce((a, r) => a + Math.min(num(sel[r._id]?.kg), num(r.kg)), 0);
  return (
    <div>
      <div className="card mv-head" style={{ marginBottom: 10 }}>
        <div className="form-grid">
          <Field label="Kho" required>
            <WithAdd cat="warehouses" preset={co ? { company: co } : undefined} onAdded={(id) => changeWh(id)}>
              <Select value={whCode} onChange={(e) => changeWh(e.target.value)}>
                <option value="">-- Chọn kho --</option>
                {whsForCo(warehouses, co, whCode).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
              </Select>
            </WithAdd>
          </Field>
          <Field label="Pháp nhân" help="Chỉ hiện tồn của pháp nhân này; bỏ trống = mọi pháp nhân"><CompanyPicker value={co} onChange={changeCo} /></Field>
          <Field label="Ngày chứng từ" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Ghi chú" size={{ width: 480 }}><textarea rows={1} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <ExtraFields ex={ex} title="Thông tin bổ sung của chuyển vị trí" />
      </div>
      {done && <div className="ok-box" style={{ marginBottom: 10 }}>✅ Đã lập phiếu chuyển vị trí <b className="mono">{done}</b>, tồn kho đã cập nhật. <Link className="btn sm" to={`/kho/phieu/${done}/in`} target="_blank">🖨 In phiếu</Link></div>}

      <div className="card">
        <div className="filters" style={{ padding: '8px 12px', flexWrap: 'wrap' }}>
          <input type="search" placeholder="Tìm mã hàng, tên hàng, lot, vị trí, pháp nhân…" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} style={{ flex: 1, minWidth: 220 }} />
          <Select value={fLoc} onChange={(e) => { setFLoc(e.target.value); setLimit(PAGE); }}>
            <option value="">Vị trí: tất cả</option>
            {locOpts.map((l) => <option key={l} value={l}>{l}</option>)}
          </Select>
          <span className="small" style={{ whiteSpace: 'nowrap' }}>Chuyển các dòng đã tick đến:</span>
          <div style={{ minWidth: 220 }}><LocationSelect value={bulkTo} onChange={applyBulk} locations={locations} wh={whCode} /></div>
          <div className="actions" style={{ marginLeft: 'auto' }}>
            {tools.toolbar}
            <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
          </div>
        </div>
        {tools.advPanel}
        {tools.popup}
        <div className="table-wrap" style={{ maxHeight: '62vh', overflow: 'auto' }}>
          <table className="picker">
            <thead><tr>
              <th style={{ width: 34 }}><input type="checkbox" title="Tích / bỏ tích mọi dòng đang hiện" checked={allOn} onChange={toggleAll} /></th>
              {shown.map((c) => <th key={c.key} className={c.num ? 'num' : undefined} {...dragHeadProps(c.key, colKeys, setColOrder)} {...(['qty', 'to'].includes(c.key) ? {} : tools.headProps(c))}>{c.label}{['qty', 'to'].includes(c.key) ? null : tools.headMark(c)}</th>)}
            </tr></thead>
            <tbody>
              {!whCode && <tr><td colSpan={shown.length + 1} className="small">Chọn kho để hiện tồn.</td></tr>}
              {whCode && loading && <tr><td colSpan={shown.length + 1} className="small">Đang tải tồn…</td></tr>}
              {whCode && !loading && !view.length && <tr><td colSpan={shown.length + 1} className="small">Không có tồn phù hợp.</td></tr>}
              {view.slice(0, limit).map((r) => {
                const x = sel[r._id];
                const cap = x?.to ? capInfo.get(x.to) : null;
                const other = x?.to ? otherItemsAt(locBy.get(x.to), r.item) : null;
                return (
                  <tr key={r._id} className={x ? 'picked' : ''}>
                    <td><input type="checkbox" checked={!!x} onChange={() => toggle(r)} /></td>
                    {shown.map((c) => {
                      if (c.key === 'qty') return <td key={c.key} className="num">{x ? <input type="number" step="any" min="0" value={x.kg} style={{ width: 100 }} onChange={(e) => setRow(r._id, { kg: e.target.value })} /> : ''}</td>;
                      if (c.key === 'to') return <td key={c.key} style={{ minWidth: 220 }}>{x ? <>
                        <LocationSelect value={x.to} onChange={(v) => setRow(r._id, { to: v })} locations={locations} exclude={r.location} wh={whCode} item={r.item} />
                        {other && <small className="small" style={{ color: 'var(--amber)', display: 'block' }}>⚠ {x.to} đang chứa mã khác: {other.join(', ')}</small>}
                        {cap?.over && <small className="small" style={{ color: 'var(--red)', display: 'block' }}>⚠ Vượt sức chứa: {x.to} còn {fmtNum(cap.free, 2)}/{fmtNum(cap.capacity)} pallet, chuyển vào {fmtNum(cap.need, 2)}</small>}
                      </> : <span className="small">tick để chọn</span>}</td>;
                      return <td key={c.key} className={c.cls || (c.num ? 'num' : undefined)}>{c.render(r)}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {view.length > limit && <div style={{ padding: '6px 12px' }}><button type="button" className="btn sm" onClick={() => setLimit((k) => k + PAGE)}>Hiện thêm {Math.min(PAGE, view.length - limit)} dòng (đang hiện {limit}/{view.length})</button> <span className="small">hoặc gõ tìm / lọc để thu hẹp.</span></div>}
      </div>

      {overs.length > 0 && (
        <label className="warn-box" style={{ display: 'block', marginTop: 8 }}>
          <input type="checkbox" checked={overOk} onChange={(e) => setOverOk(e.target.checked)} /> <b>Xác nhận chuyển vượt giới hạn</b>: {overs.map((c) => `${c.code} còn ${fmtNum(c.free, 2)}/${fmtNum(c.capacity)} pallet, chuyển vào ${fmtNum(c.need, 2)}`).join('; ')}
        </label>
      )}
      <ErrorBox error={err} />
      <div className="form-actions">
        <span className="small" style={{ marginRight: 'auto' }}>{picked.length ? `Đã tick ${picked.length} dòng · ${fmtNum(total, 2)} kg (${fmtNum(total / 1000, 3)} tấn)` : 'Tick các dòng cần chuyển, chọn vị trí đến ở từng dòng hoặc ở ô "Chuyển các dòng đã tick đến".'}</span>
        {picked.length > 0 && <button type="button" className="btn ghost" onClick={() => setSel({})}>Bỏ tick hết</button>}
        <button type="button" className="btn primary" disabled={busy || !picked.length} onClick={save}>{busy ? 'Đang lưu…' : `💾 Lưu phiếu chuyển (${picked.length} dòng)`}</button>
      </div>
    </div>
  );
}

// Trang Chuyển vị trí: 2 cách làm — dạng bảng (nhiều vị trí 1 lần, mặc định) hoặc phiếu từng dòng như cũ
export function MoveViews({ form }) {
  const [view, setView] = usePref('move-view', 'table');
  return (
    <div>
      {view === 'table' && (
        <div className="page-head">
          <h1>🔀 Chuyển vị trí</h1>
          <div className="actions">
            <div className="seg">
              <button type="button" className="on">📋 Dạng bảng (nhiều vị trí)</button>
              <button type="button" onClick={() => setView('form')}>📝 Từng dòng</button>
            </div>
            <Link className="btn" to="/kho/phieu">Danh sách phiếu</Link>
            <CloseButton to="/kho/phieu" />
          </div>
        </div>
      )}
      {view === 'table' ? <MoveTable /> : <>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
          <div className="seg">
            <button type="button" onClick={() => setView('table')}>📋 Dạng bảng (nhiều vị trí)</button>
            <button type="button" className="on">📝 Từng dòng</button>
          </div>
        </div>
        {form}
      </>}
    </div>
  );
}
