import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useCollection, useCompanies, useOrders } from '../../lib/hooks';
import { groupOf, locOfWh, sendsRequest, whsForCo, whsOfLocWh } from '../../lib/whGroups';
import { today } from '../../lib/utils';
import { addDays, weekStart } from '../sale/debt/shim';
import { CloseButton, ErrorBox } from '../../components/ui';
import Select from '../../components/Select';
import FitBox from '../../components/FitBox';
import MultiPick from '../../components/MultiPick';
import { CopyImageButton } from '../sale/debt/PeriodReport';
import { InRequestSheet, packText } from './PrintRequest';

// ============================================================================
// 📨 Gửi kế hoạch nhập kho cho kho ngoài (Sotrans, Linh Phát) – LE 20/12/2026.
// Pháp nhân → Kho (1 / nhiều) → Vị trí (Sotrans Cũ / Mới…) → Ngày (hôm nay, ngày mai, tuần này, tuần sau, nhiều ngày) → Lọc
// → mỗi kho + ngày 1 phiếu "Đề nghị nhập kho" đúng mẫu đã duyệt (dấu mộc pháp nhân), Copy hình gửi Zalo.
// Nguồn: Kế hoạch phân bổ hàng mua (/phan-bo) – cont đi kho đó có ngày giao; cont chưa có ngày không đưa vào (LE 20/12/2026).
// ============================================================================

const n = (v) => Number(v) || 0;
const dmy = (s) => (s ? s.split('-').reverse().join('/') : '');
const contKey = (c) => String(c || '').trim().toUpperCase();
// Kho pháp nhân → mã Kho chung chứa nó (kho lẻ: chính nó)
const target = (wh) => groupOf(wh)?.code || wh || '';

export default function PlanRequest() {
  const companies = useCompanies();
  const whRows = useCollection('warehouses').rows;
  const locRows = useCollection('locations').rows;
  const items = useCollection('items').rows;
  const gsRows = useCollection('goodsStatus').rows;
  const pos = useOrders('PO').rows;
  const [co, setCo] = useState('');
  const [whs, setWhs] = useState([]);
  const [locs, setLocs] = useState([]);
  const t0 = today();
  const [days, setDays] = useState([t0]);
  const [pick, setPick] = useState('');
  const [applied, setApplied] = useState(null);
  const [raw, setRaw] = useState([]);
  const [err, setErr] = useState(null);

  useEffect(() => { if (!co && companies.length) setCo(companies[0].code); }, [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  // Kho = Kho chung (VD "KHO SOTRANS CHỢ ĐỆM", "KHO LINH PHÁT"), không phải kho pháp nhân (LE 20/12/2026)
  const whOpts = useMemo(() => {
    const m = new Map();
    for (const w of whsForCo(whRows.filter((x) => x.active !== false && sendsRequest(x.code || x._id)), co)) {
      const code = w.code || w._id;
      const t = target(code);
      if (!m.has(t)) m.set(t, { value: t, label: groupOf(code)?.name || w.name || code });
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [whRows, co]);
  useEffect(() => { setWhs((s) => { const ok = s.filter((x) => whOpts.some((o) => o.value === x)); return ok.length ? ok : whOpts.map((o) => o.value); }); }, [whOpts]);
  const locOpts = useMemo(() => locRows.filter((l) => l.active !== false && whs.some((t) => whsOfLocWh(t).some((w) => locOfWh(l, w)) || l.warehouse === t))
    .map((l) => ({ value: `${l.warehouse}|${l.code}`, code: l.code, label: `${l.code}${l.name && l.name !== l.code ? ` – ${l.name}` : ''}`, group: l.warehouse })), [locRows, whs]);

  // Chọn nhanh ngày
  const range = (a, b) => { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) out.push(d); return out; };
  const quick = [
    ['Hôm nay', [t0]], ['Ngày mai', [addDays(t0, 1)]],
    ['Tuần này', range(weekStart(t0), addDays(weekStart(t0), 6))], ['Tuần sau', range(addDays(weekStart(t0), 7), addDays(weekStart(t0), 13))],
  ];
  const sameDays = (a) => a.length === days.length && a.every((d) => days.includes(d));

  // Đọc dòng kế hoạch phân bổ theo khoảng ngày đã lọc
  const from = applied ? [...applied.days].sort()[0] : '';
  const to = applied ? [...applied.days].sort().slice(-1)[0] : '';
  useEffect(() => {
    if (!from) return undefined;
    return onSnapshot(query(collection(db, 'allocations'), where('date', '>=', from), where('date', '<=', to)),
      (s) => { setRaw(s.docs.map((d) => ({ ...d.data(), _id: d.id }))); setErr(null); }, setErr);
  }, [from, to]);

  // Hình thức vận chuyển = Kiện / Xá chọn trên phiếu xuất STO chuyển về kho ngoài (LE 20/12/2026); chưa có PX STO → theo dòng PO
  const [stoPack, setStoPack] = useState({});
  const stoIds = useMemo(() => [...new Set(raw.map((a) => String(a.orderId || '')).filter((x) => x.startsWith('STO')))].sort().join(','), [raw]);
  useEffect(() => {
    const ids = stoIds ? stoIds.split(',') : [];
    if (!ids.length) { setStoPack({}); return; }
    const chunks = []; for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
    Promise.all(chunks.map((c) => getDocs(query(collection(db, 'movements'), where('orderId', 'in', c))).catch(() => null))).then((snaps) => {
      const m = {};
      for (const sn of snaps) for (const d of sn?.docs || []) { const x = d.data(); if (x.type === 'out' && x.status !== 'cancelled' && x.palletMode) m[x.orderId] = x.palletMode; }
      setStoPack(m);
    });
  }, [stoIds]);

  const poMap = useMemo(() => new Map(pos.map((o) => [o.id, o])), [pos]);
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code || i._id, i])), [items]);
  const gsName = useMemo(() => Object.fromEntries(gsRows.map((g) => [g.code || g._id, g.name || g.code])), [gsRows]);
  const locName = (wh, code) => { const l = locRows.find((x) => locOfWh(x, wh) && x.code === code); return l?.name || code || ''; };
  const whName = (code) => { const g = groupOf(code); if (g) return g.name || g.code; const w = whRows.find((x) => (x.code || x._id) === code); return w?.name || code; };

  const pages = useMemo(() => {
    if (!applied) return [];
    const daySet = new Set(applied.days);
    const locSel = new Set(applied.locs);
    const by = new Map();
    for (const a of raw) {
      if (a.status === 'cancelled' || !a.date || !daySet.has(a.date)) continue;
      if ((a.company || '') !== applied.co || !applied.whs.includes(target(a.toWarehouse))) continue;
      if (locSel.size && !locSel.has(`${a.toWarehouse}|${a.toLocation || ''}`) && ![...locSel].some((k) => k.endsWith(`|${a.toLocation || ''}`))) continue;
      const k = `${target(a.toWarehouse)}|${a.date}`;
      if (!by.has(k)) by.set(k, { wh: target(a.toWarehouse), whName: whName(a.toWarehouse), date: a.date, rows: new Map() });
      const g = by.get(k);
      const rk = `${contKey(a.contNo) || a._id}|${a.item}`;
      const po = poMap.get(a.poId);
      const pl = (po?.lines || []).find((x) => x.no === a.poLine) || {};
      const r = g.rows.get(rk) || { item: a.item, itemName: a.itemName || pl.itemName || '', kg: 0, contNo: contKey(a.contNo), location: locName(a.toWarehouse, a.toLocation) || whName(a.toWarehouse),
        carrier: a.carrier || '', status: gsName[pl.goodsStatus] || pl.goodsStatus || '', pack: packText(stoPack[a.orderId] || pl.packing) };
      r.kg += n(a.qtyKg);
      g.rows.set(rk, r);
    }
    return [...by.values()].sort((a, b) => a.wh.localeCompare(b.wh) || a.date.localeCompare(b.date)).map((g) => ({
      ...g, rows: [...g.rows.values()].sort((a, b) => a.contNo.localeCompare(b.contNo)).map((r) => {
        const bw = n(itemMap.get(r.item)?.bagWeight);
        return { ...r, bags: bw ? Math.round(r.kg / bw) : '' };
      }),
    }));
  }, [applied, raw, poMap, itemMap, gsName, locRows, whRows, stoPack]); // eslint-disable-line react-hooks/exhaustive-deps

  const coRec = companies.find((c) => c.code === (applied?.co || co));
  return (
    <div className="page">
      <div className="page-head no-print">
        <h2>📨 Gửi kế hoạch nhập kho (kho ngoài)</h2>
        <div className="row gap">{pages.length > 0 && <button type="button" className="btn" onClick={() => window.print()}>🖨 In / Lưu PDF</button>}<CloseButton /></div>
      </div>
      <p className="muted small no-print">Kho thuê ngoài không dùng app (Sotrans, Linh Phát): gửi 1 lần nhiều cont theo mẫu Đề nghị nhập kho có dấu mộc pháp nhân.
        Lấy từ Kế hoạch phân bổ hàng mua: cont đi kho đã chọn có ngày giao trong ngày đã chọn (cont chưa có ngày không đưa vào). Mỗi kho, mỗi ngày 1 phiếu.</p>
      <div className="filters row gap wrap no-print" style={{ alignItems: 'flex-end' }}>
        <label className="field sm"><span>1. Pháp nhân</span>
          <Select value={co} onChange={(e) => setCo(e.target.value)}>{companies.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select></label>
        <label className="field sm"><span>2. Kho</span><MultiPick value={whs} onChange={setWhs} opts={whOpts} unit="kho" /></label>
        <label className="field sm"><span>3. Vị trí</span>
          {locOpts.length > 1 ? <MultiPick value={locs} onChange={setLocs} opts={locOpts} unit="vị trí" allLabel="Tất cả vị trí" /> : <span className="small">{locOpts[0]?.label || 'Kho chỉ 1 vị trí'}</span>}</label>
        <div className="field sm"><span>4. Ngày</span>
          <div className="row gap wrap">
            {quick.map(([l, ds]) => <button key={l} type="button" className={`btn sm ${sameDays(ds) ? 'primary' : ''}`} onClick={() => setDays(ds)}>{l}</button>)}
            <input type="date" value={pick} onChange={(e) => setPick(e.target.value)} />
            <button type="button" className="btn sm" disabled={!pick} onClick={() => { setDays((s) => (s.includes(pick) ? s : [...s, pick].sort())); setPick(''); }}>+ Thêm ngày</button>
          </div>
          <div className="small">{days.map((d) => <span key={d} className="badge" style={{ marginRight: 4 }}>{dmy(d)} <a href="#x" onClick={(e) => { e.preventDefault(); setDays((s) => s.filter((x) => x !== d)); }}>✕</a></span>)}</div>
        </div>
        <button type="button" className="btn primary" disabled={!co || !whs.length || !days.length} onClick={() => setApplied({ co, whs, locs, days })}>🔍 Lọc</button>
      </div>
      <ErrorBox error={err} />
      {applied && !pages.length && <p className="muted">Không có cont nào đi các kho đã chọn trong ngày đã chọn.</p>}
      {pages.map((p) => <PlanPage key={`${p.wh}|${p.date}`} p={p} co={coRec} whName={p.whName} />)}
    </div>
  );
}

function PlanPage({ p, co, whName }) {
  const ref = useRef(null);
  return (
    <div style={{ margin: '16px auto', maxWidth: 1300 }}>
      <style>{'@page { size: A4 landscape; margin: 10mm; }'}</style>
      <FitBox width={1120}>
        <div ref={ref} className="print-page req-page" style={{ minHeight: 0, pageBreakAfter: 'always', background: '#fff', maxWidth: 'none' }}>
          <InRequestSheet co={co} whName={whName} date={p.date} rows={p.rows} />
        </div>
      </FitBox>
      <div className="no-print" style={{ textAlign: 'center', marginTop: 6 }}><CopyImageButton target={ref} fileName={`De_nghi_nhap_${co?.code || ''}_${p.wh}_${p.date}`} /></div>
    </div>
  );
}
