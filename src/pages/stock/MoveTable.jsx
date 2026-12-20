import WhBadge from '../../components/WhBadge';
import { useMemo, useState } from 'react';
import CompanyBadge from '../../components/CompanyBadge';
import { Link } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useMyWarehouses, useOpCompany, useOpWarehouse, useStockMulti, useWaitingOut } from '../../lib/hooks';
import { allGroups, locWh, locsOfWh, partyOfLoc, siblingsOf, whLabel, whsForCo } from '../../lib/whGroups';
import MultiPick from '../../components/MultiPick';
import { MV_FORM } from '../../catalogs';
import { estPallets, postMovement } from '../../lib/stock';
import { splitPallets } from '../../lib/palletIds';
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
import NumInput from '../../components/NumInput';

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

// Pallet ID của dòng tồn (kho dùng mã pallet hàng hóa) và phần kg chưa có mã
const pidsOf = (r) => (Array.isArray(r?.pids) ? r.pids.filter((p) => p?.id && num(p.kg) > 0.001).sort((a, b) => String(a.id).localeCompare(String(b.id))) : []);
const looseKg = (r) => Math.max(0, r3(num(r.kg) - pidsOf(r).reduce((a, p) => a + num(p.kg), 0)));

// Mỗi pallet 1 dòng (LE 2026-12-20): dòng tồn có pallet ID → 1 dòng / pallet ID; phần kg chưa có mã
// (hoặc tồn chưa cấp mã) → chia theo quy cách pallet, mỗi pallet 1 dòng "Chưa có mã".
function flatRows(r, item) {
  const ps = pidsOf(r);
  const kg0 = num(r.kg);
  const bagsOf = (kg) => (num(r.bags) && kg0 ? r3(num(r.bags) * kg / kg0) : 0);
  const out = ps.map((p, i) => ({ ...r, _id: `${r._id}#${p.id}`, _src: r._id, _pid: p.id, _pidKg: num(p.kg), palletId: p.id,
    kg: num(p.kg), pallets: 1, bags: bagsOf(num(p.kg)), heldKg: i === 0 ? r.heldKg : 0 }));
  const lk = ps.length ? looseKg(r) : kg0;
  if (lk > 0.001) {
    const pal = ps.length ? Math.max(1, Math.ceil(num(r.pallets) - ps.length - 1e-9)) : num(r.pallets);
    const parts = splitPallets({ kg: lk, bags: bagsOf(lk), pallets: pal }, item);
    const one = parts.length <= 1;
    parts.forEach((pt, i) => out.push({ ...r, _id: `${r._id}#~${i}`, _src: r._id, _loose: true, palletId: '',
      kg: num(pt.kg), pallets: one ? (ps.length ? pal : num(r.pallets)) : 1, bags: bagsOf(num(pt.kg)), heldKg: !ps.length && i === 0 ? r.heldKg : 0 }));
  }
  return out;
}

export default function MoveTable() {
  const { email, name } = useApp();
  const warehouses = useMyWarehouses();
  const [whMem, setWhMem] = useOpWarehouse();
  const [opCo, setOpCo] = useOpCompany();
  const [co, setCo] = useState(opCo);
  // Chọn được nhiều kho (VD cả kho Đức Hòa của VAP, PLA, DAM): mỗi kho lưu 1 phiếu chuyển vị trí riêng
  const [whList, setWhList] = usePref('move-table:whs', []);
  const myCodes = useMemo(() => new Set(warehouses.map((w) => w.code)), [warehouses]);
  const picked0 = (whList || []).filter((c) => myCodes.has(c));
  const whs = picked0.length ? picked0 : myCodes.has(whMem) ? [whMem] : warehouses.length === 1 ? [warehouses[0].code] : [];
  const whCode = whs[0] || '';
  const items = useCollection('items').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const { rows: stockAll, loading } = useStockMulti(whs);
  // Hàng đang giữ cho phiếu xuất chờ giải chấp: chỉ chuyển phần còn lại
  const waitOut = useWaitingOut();
  const stock = useMemo(() => (!waitOut.byStock?.size ? stockAll : stockAll.map((r) => {
    const h = waitOut.byStock.get(r._id);
    return h ? { ...r, kg: r3(num(r.kg) - h.kg), bags: r3(num(r.bags) - h.bags), pallets: r3(num(r.pallets) - h.pallets), heldKg: h.kg } : r;
  }).filter((r) => num(r.kg) > 0.001)), [stockAll, waitOut]);
  // Vị trí + chỗ trống theo từng kho vật lý (kho chung): tính tồn của mọi kho pháp nhân dùng chung vị trí
  const allLocs = useCollection('locations').rows;
  const sib = useStockMulti([...new Set(whs.flatMap(siblingsOf))]);
  const occStock = sib.rows.length || !stockAll.length ? sib.rows : stockAll;
  const locSets = useMemo(() => {
    const m = new Map();
    for (const w of whs) {
      const k = locWh(w);
      if (m.has(k)) continue;
      const list = withStockOccupancy(locsOfWh(allLocs, w), occStock, itemMap);
      m.set(k, { wh: w, list, by: new Map(list.map((l) => [l.code, l])) });
    }
    return m;
  }, [whs.join(','), allLocs, occStock, itemMap]); // eslint-disable-line react-hooks/exhaustive-deps
  const EMPTY = { wh: '', list: [], by: new Map() };
  const locsOf = (w) => locSets.get(locWh(w)) || EMPTY;
  const locAt = (w, code) => locsOf(w).by.get(code);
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

  const changeWhs = (v) => { setWhList(v); if (v.length === 1) setWhMem(v[0]); setSel({}); setDone(''); setErr(''); };
  const changeCo = (v) => { setCo(v); setOpCo(v); setSel({}); };

  const cols = [
    { key: 'warehouse', label: 'Kho', cls: 'nowrap', sortVal: (r) => r.warehouse, excel: (r) => r.warehouse, render: (r) => <WhBadge code={r.warehouse} name={false} /> },
    { key: 'company', label: 'Pháp nhân', render: (r) => <CompanyBadge code={r.company} /> },
    { key: 'item', label: 'Mã hàng', cls: 'mono nowrap', render: (r) => r.item },
    { key: 'itemName', label: 'Tên hàng', render: (r) => r.itemName || itemMap.get(r.item)?.name || '' },
    { key: 'lot', label: 'Lot', cls: 'mono', render: (r) => r.lot || '' },
    { key: 'palletId', label: 'Mã pallet', cls: 'mono nowrap', sortVal: (r) => r.palletId || '~', excel: (r) => r.palletId || '', render: (r) => (r.palletId ? <b>{r.palletId}</b> : <span className="small">Chưa có mã</span>) },
    { key: 'location', label: 'Vị trí', cls: 'mono nowrap', render: (r) => <>{r.location}{locAt(r.warehouse, r.location)?.blockStock ? ' 🚫' : ''}</> },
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

  const srcById = useMemo(() => new Map(stock.map((r) => [r._id, r])), [stock]);
  const flat = useMemo(() => stock.flatMap((r) => flatRows(r, itemMap.get(r.item))), [stock, itemMap]);
  const base = useMemo(() => flat.filter((r) => (!co || (r.company || '') === co) && (!fLoc || r.location === fLoc)
    && matchQ(q, r.warehouse, r.company, r.item, r.itemName, itemMap.get(r.item)?.name, r.lot, r.location, r.goodsStatus, r.pledgee, r.palletId)), [flat, co, fLoc, q, itemMap]);
  const tools = useTableTools(pid, cols.filter((c) => !['qty', 'to'].includes(c.key)), base, { defaultSort: [{ key: 'location', dir: 'asc' }] });
  const view = tools.rows;
  const byId = useMemo(() => new Map(flat.map((r) => [r._id, r])), [flat]);
  const picked = Object.keys(sel).map((id) => byId.get(id)).filter(Boolean);

  // Mỗi dòng = 1 pallet: tick dòng, chọn vị trí đến; dòng có mã pallet mặc định chuyển cả pallet (ô SL để trống),
  // chỉ nhập số kg khi chuyển lẻ.
  const initSel = (r) => {
    const to = bulkTo && bulkTo !== r.location ? bulkTo : '';
    return { kg: r._pid ? '' : String(r3(num(r.kg))), to };
  };
  const toggle = (r) => setSel((s) => {
    const n = { ...s };
    if (n[r._id]) delete n[r._id];
    else n[r._id] = initSel(r);
    return n;
  });
  const setRow = (id, patch) => setSel((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
  const allOn = view.length > 0 && view.slice(0, limit).every((r) => sel[r._id]);
  const toggleAll = () => {
    if (allOn) return setSel((s) => { const n = { ...s }; view.slice(0, limit).forEach((r) => delete n[r._id]); return n; });
    return setSel((s) => {
      const n = { ...s };
      view.slice(0, limit).forEach((r) => { if (!n[r._id]) n[r._id] = initSel(r); });
      return n;
    });
  };
  // 1 vị trí đến cho mọi dòng đã tick (bỏ qua dòng đang ở chính vị trí đó)
  // Nhiều kho vật lý: chỉ áp cho dòng thuộc kho có vị trí đó
  const bulkWh = picked[0]?.warehouse || whCode;
  const applyBulk = (v) => {
    setBulkTo(v);
    if (!v || !picked.length) return;
    const fit = picked.filter((r) => r.location !== v && locAt(r.warehouse, v));
    const tgt = locAt(bulkWh, v);
    const diff = [...new Set(fit.map((r) => r.item))].filter((it) => otherItemsAt(tgt, it));
    if (diff.length && !window.confirm(`${DIFF_ITEM_MSG}?\n\nVị trí ${v} đang chứa: ${tgt.items.join(', ')}\nMã hàng chuyển đến: ${diff.join(', ')}`)) return;
    const ok = new Set(fit.map((r) => r._id));
    setSel((s) => Object.fromEntries(Object.entries(s).map(([id, x]) => [id, ok.has(id) ? { ...x, to: v } : x])));
  };

  // Phần sẽ chuyển của 1 dòng (1 pallet) đã tick: { kg, to, pid?, whole? }
  const partOf = (r, x) => {
    if (!x) return null;
    if (r._pid) {
      const lk = num(x.kg);
      const whole = !(lk > 0) || lk >= r._pidKg - 0.001;
      return { kg: whole ? r._pidKg : lk, to: x.to, pid: r._pid, whole };
    }
    return { kg: Math.min(num(x.kg), num(r.kg)), to: x.to, loose: true };
  };

  // Sức chứa vị trí đến: pallet chuyển vào so với chỗ trống (cộng phần các dòng tick đang chuyển ra khỏi chính vị trí đó)
  const capInfo = useMemo(() => {
    const inc = new Map(); const outP = new Map();
    for (const r of picked) {
      const pt = partOf(r, sel[r._id]);
      if (pt) {
        const p = pt.pid ? (pt.whole ? 1 : 0) : estPallets(itemMap.get(r.item), part(srcById.get(r._src) || r, pt.kg));
        const g = locWh(r.warehouse);
        outP.set(`${g}|${r.location}`, (outP.get(`${g}|${r.location}`) || 0) + (pt.pid ? (pt.whole ? 1 : 0) : p));
        if (pt.to) inc.set(`${g}|${pt.to}`, (inc.get(`${g}|${pt.to}`) || 0) + (pt.pid ? 1 : p));
      }
    }
    const res = new Map();
    for (const [k, need] of inc) {
      const [g, code] = k.split('|');
      const loc = locSets.get(g)?.by.get(code);
      if (!hasCapacity(loc)) continue;
      const free = Math.max(0, r3(num(loc.capacity) - num(loc.currentPallets) + (outP.get(k) || 0)));
      res.set(k, { code: locSets.size > 1 ? `${g} ${code}` : code, need: r3(need), free, capacity: num(loc.capacity), over: need > free + 1e-6 });
    }
    return res;
  }, [picked, sel, itemMap, locSets, srcById]); // eslint-disable-line react-hooks/exhaustive-deps
  const overs = [...capInfo.values()].filter((c) => c.over);

  const save = async () => {
    setErr(''); setDone('');
    if (!whs.length) return setErr('Chọn kho.');
    if (!picked.length) return setErr('Tick ít nhất 1 dòng tồn cần chuyển.');
    if (ex.missing()) return setErr(`Vui lòng nhập: ${ex.missing()}`);
    const lines = [];
    const sumBySrc = new Map();
    for (const r of picked) {
      const src = srcById.get(r._src) || r;
      const pt = partOf(r, sel[r._id]);
      const tag = `${r.item} · lot ${r.lot || '-'} · ${r.location}${pt.pid ? ` · pallet ${pt.pid}` : ' · pallet chưa có mã'}: `;
      const kg = r3(pt.kg);
      if (!(kg > 0)) return setErr(tag + 'nhập số kg chuyển.');
      if (!pt.to) return setErr(tag + 'chọn vị trí chuyển đến.');
      if (pt.to === r.location) return setErr(tag + 'vị trí chuyển đến phải khác vị trí cũ.');
      if (locAt(r.warehouse, pt.to)?.locked) return setErr(tag + `vị trí ${pt.to} đang khóa.`);
      sumBySrc.set(src._id, (sumBySrc.get(src._id) || 0) + kg);
      if (sumBySrc.get(src._id) > num(src.kg) + 0.001) return setErr(`${r.item} · lot ${r.lot || '-'} · ${r.location}: chỉ còn ${fmtNum(num(src.kg), 2)} kg chuyển được${src.heldKg ? ` (đang giữ ${fmtNum(src.heldKg, 2)} kg cho phiếu xuất chờ giải chấp)` : ''}.`);
      const q2 = part(src, kg);
      lines.push({ item: r.item, itemName: r.itemName || itemMap.get(r.item)?.name || '', lot: r.lot || '', mfgDate: r.mfgDate || '', expDate: r.expDate || '', inDate: r.inDate || '',
        location: r.location, goodsStatus: r.goodsStatus, pledgee: r.pledgee || '', company: r.company || '',
        bags: q2.bags, pallets: pt.pid ? (pt.whole ? 1 : 0) : Math.min(q2.pallets, num(r.pallets)), kg: q2.kg, toLocation: pt.to, ...(pt.pid ? { pidPick: pt.pid } : {}), _wh: r.warehouse });
    }
    if (overs.length && !overOk) return setErr(`Vượt sức chứa vị trí ${overs.map((c) => c.code).join(', ')}: chọn vị trí khác hoặc tích "Xác nhận chuyển vượt giới hạn".`);
    // Mỗi kho 1 phiếu chuyển vị trí
    const byWh = new Map();
    for (const { _wh, ...l } of lines) byWh.set(_wh, [...(byWh.get(_wh) || []), l]);
    const whTxt = [...byWh.keys()].join(', ');
    if (!window.confirm(`Lập ${byWh.size > 1 ? `${byWh.size} phiếu chuyển vị trí (mỗi kho 1 phiếu)` : '1 phiếu chuyển vị trí'}: ${lines.length} dòng (${fmtNum(lines.reduce((a, l) => a + l.kg, 0), 2)} kg) ở kho ${whTxt}?`)) return;
    setBusy(true);
    const ok = [];
    try {
      for (const [w, ls] of byWh) {
        const cos = [...new Set(ls.map((l) => l.company))];
        const res = await postMovement({ type: 'move', warehouse: w, company: cos.length === 1 ? cos[0] : '', date, tripId: '', partyCode: '', partyName: '', shipCode: '',
          reason: '', note: note.trim(), ...ex.values(), lines: ls }, { email, name });
        ok.push(typeof res === 'string' ? res : res.id);
      }
      setDone(ok.join(', '));
      setSel({}); setNote(''); setOverOk(false); ex.reset?.();
    } catch (e) {
      setErr(ok.length ? `Đã lập ${ok.join(', ')}; kho tiếp theo bị lỗi: ${e.message}` : e.message);
      if (ok.length) { setDone(ok.join(', ')); setSel({}); }
    }
    setBusy(false);
  };

  const locOpts = [...new Set(stock.map((r) => r.location))].sort();
  const total = picked.reduce((a, r) => a + (partOf(r, sel[r._id])?.kg || 0), 0);
  return (
    <div>
      <div className="card mv-head" style={{ marginBottom: 10 }}>
        <div className="form-grid">
          <Field label="Kho" required help="Chọn được nhiều kho (bấm nút Kho chung để chọn cả nhóm); mỗi kho lưu 1 phiếu">
            <WithAdd cat="warehouses" preset={co ? { company: co } : undefined} onAdded={(id) => changeWhs([...whs, id])}>
              <MultiPick value={whs} onChange={changeWhs} allLabel="-- Chọn kho --" unit="kho"
                quick={allGroups().map((g) => ({ label: g.name || g.code, values: g.members.filter((m) => myCodes.has(m)) })).filter((g) => g.values.length > 1)}
                opts={whsForCo(warehouses, co, whs).map((w) => ({ value: w.code, label: whLabel(w.code), short: w.code }))} />
            </WithAdd>
          </Field>
          <Field label="Pháp nhân" help="Chỉ hiện tồn của pháp nhân này; bỏ trống = mọi pháp nhân"><CompanyPicker value={co} onChange={changeCo} /></Field>
          <Field label="Ngày chứng từ" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Ghi chú" size={{ width: 480 }}><textarea rows={1} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <ExtraFields ex={ex} title="Thông tin bổ sung của chuyển vị trí" />
      </div>
      {done && <div className="ok-box" style={{ marginBottom: 10 }}>✅ Đã lập phiếu chuyển vị trí <b className="mono">{done}</b>, tồn kho đã cập nhật. {done.split(', ').map((d) => <Link key={d} className="btn sm" to={`/kho/phieu/${d}/in`} target="_blank">🖨 In phiếu {d}</Link>)}</div>}

      <div className="card">
        <div className="filters" style={{ padding: '8px 12px', flexWrap: 'wrap' }}>
          <input type="search" placeholder="Tìm mã hàng, tên hàng, lot, vị trí, pháp nhân…" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} style={{ flex: 1, minWidth: 220 }} />
          <Select value={fLoc} onChange={(e) => { setFLoc(e.target.value); setLimit(PAGE); }}>
            <option value="">Vị trí: tất cả</option>
            {locOpts.map((l) => <option key={l} value={l}>{l}</option>)}
          </Select>
          <span className="small" style={{ whiteSpace: 'nowrap' }}>Chuyển các dòng đã tick đến:</span>
          <div style={{ minWidth: 220 }}><LocationSelect value={bulkTo} onChange={applyBulk} locations={locsOf(bulkWh).list} wh={bulkWh} /></div>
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
              {!whs.length && <tr><td colSpan={shown.length + 1} className="small">Chọn kho để hiện tồn.</td></tr>}
              {whCode && loading && <tr><td colSpan={shown.length + 1} className="small">Đang tải tồn…</td></tr>}
              {whCode && !loading && !view.length && <tr><td colSpan={shown.length + 1} className="small">Không có tồn phù hợp.</td></tr>}
              {view.slice(0, limit).map((r) => {
                const x = sel[r._id];
                const cap = x?.to ? capInfo.get(`${locWh(r.warehouse)}|${x.to}`) : null;
                const other = x?.to ? otherItemsAt(locAt(r.warehouse, x.to), r.item) : null;
                return (
                  <tr key={r._id} className={x ? 'picked' : ''}>
                    <td><input type="checkbox" checked={!!x} onChange={() => toggle(r)} /></td>
                    {shown.map((c) => {
                      if (c.key === 'qty') return <td key={c.key} className="num">{x ? <NumInput step="any" min="0" value={x.kg} placeholder={r._pid ? 'cả pallet' : undefined} title={r._pid ? 'Để trống = chuyển cả pallet; nhập số kg khi chuyển lẻ' : undefined} style={{ width: 100 }} onChange={(e) => setRow(r._id, { kg: e.target.value })} /> : ''}</td>;
                      if (c.key === 'to') return <td key={c.key} style={{ minWidth: 220 }}>{x ? <>
                        <LocationSelect value={x.to} onChange={(v) => setRow(r._id, { to: v })} locations={locsOf(r.warehouse).list} exclude={r.location} wh={r.warehouse} item={r.item} party={partyOfLoc(r.warehouse, locAt(r.warehouse, r.location))} />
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
        <span className="small" style={{ marginRight: 'auto' }}>{picked.length ? `Đã tick ${picked.length} pallet · ${fmtNum(total, 2)} kg (${fmtNum(total / 1000, 3)} tấn)` : 'Tick các dòng cần chuyển, chọn vị trí đến ở từng dòng hoặc ở ô "Chuyển các dòng đã tick đến".'}</span>
        {picked.length > 0 && <button type="button" className="btn ghost" onClick={() => setSel({})}>Bỏ tick hết</button>}
        <button type="button" className="btn primary" disabled={busy || !picked.length} onClick={save}>{busy ? 'Đang lưu…' : `💾 Lưu phiếu chuyển (${picked.length} pallet)`}</button>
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
