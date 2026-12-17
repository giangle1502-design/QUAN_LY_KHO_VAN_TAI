import DatePresets from '../../components/DatePresets';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, doc, getDocs, onSnapshot, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { usePref } from '../../lib/prefs';
import { OPEN_STATUSES } from '../../lib/orders';
import { useOrdersWithRefs } from '../../lib/orderRefs';
import PickupSelect from '../../components/PickupSelect';
import { enrichLine, tripConts, pickupFrom, navUrl, placeOf, whOf, whText, isGHA, isInternal, isAdminDone, canProxySteps, kindText, usesVehicleList } from '../../lib/dispatch';
import Dispatch from './Dispatch';
import Statements from './Statements';
import TripReport from './Report';
import { STATUS_META, destPhase, fmtTime, inYard, noYard, nowISO, waitingIn, yardWh } from '../../lib/trips';
import { guardArrive, guardExit, useTripAction } from './Ops';
import { gateBackfill, gateSync } from '../../lib/gate';
import { STEPS, canUnassign, costTotal, createPlannedTrips, finishTrip, nextStep, plateKey, splitLoads, stepBlocked, suggestFreight, tripKg, unassignVehicle } from '../../lib/transport';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtNum, normPlate, today } from '../../lib/utils';
import { Empty, ErrorBox, Modal } from '../../components/ui';
import { DriverLinkBox, PhotoModal, StepModal } from '../../components/TripSteps';
import { ColumnPicker, WithAdd } from '../../components/FormTools';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { BASE_COST_FIELDS, COST_GROUPS, TRIP_VARS, calcCosts, checkCostFormula, chihoInvLines, costFieldsWith, freightTotalOf, groupTotalOf, invWord, useCostConfig, useCostFields } from '../../lib/tripCosts';
import { tripItems, tripLocations, tripRoute } from '../../lib/invoiceInfo';
import Select from '../../components/Select';
import { emptyReturnOptions } from '../../components/emptyReturnOptions';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import { JobCostModal, JobModal } from './JobBits';
import RedirectModal from './RedirectModal';
import ExternalTrip from './ExternalTrip';
import { canRedirect } from '../../lib/redirect';
import { leaveJob } from '../../lib/jobs';
import { carrierCodeOf } from '../../lib/carrierCode';
import { byAllocMap, customsOfConts, customsOfTrip } from '../../lib/customs';
import { CustomsFeeModal, CustomsInfo, LaneBadge } from '../../components/CustomsBits';
import { printTone } from '../../components/PrintBtn';

// Vận chuyển theo chuyến: đơn cần chia xe → chuyến xe (tài xế xác nhận từng bước) → chi phí & cước
const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const t3 = (kg) => fmtNum(n(kg) / 1000, 3);
const vnd = (v) => (v == null || v === '' ? '' : fmtNum(n(v)));
const COST = { '': ['Chưa nhập chi phí', ''], entered: ['Đã nhập · chờ kế toán chốt', 'amber'], approved: ['Kế toán đã chốt', 'green'] };
const COST3 = { '': ['Chưa nhập cước', ''], entered: ['3PL đã nhập · chờ GHA chốt', 'amber'], approved: ['GHA đã chốt', 'green'] };
const monthStart = () => today().slice(0, 8) + '01';
// Điều phối hoàn thành thay tài xế được (không cần ảnh): xe đã có số, ở cảng / kho không bảo vệ, hoặc đã ra cổng Đức Hòa đang đi giao.
// Không gồm chuyến giao VÀO kho có bảo vệ (thủ kho nhập xong là hoàn thành) và xe đang trong bãi kho có bảo vệ.
export const finishable = (t) => {
  const st = nextStep(t);
  return !!t.plate && t.source === 'plan' && !!st && st !== 'reg' && !t.destGuard && !inYard(t)
    && (t.status === 'waiting_delivery' || (noYard(t) && ['planned', 'waiting_gate'].includes(t.status)));
};

export default function Hauling() {
  const { role, isAdmin, hasRole, myCarrier, myThreepl, can3PL, isSuper } = useApp();
  const isCarrier = role === 'van_tai';
  const isTpl = role === 'tpl';
  // Giao vận tải (DO / STO chờ vận tải): quản trị và kế toán (LE 09/12/2026)
  const canDispatch = hasRole('ke_toan');
  const tabs = [...(canDispatch ? [['cho-giao', '📦 DO / STO chờ vận tải']] : []), ['chuyen', isTpl ? 'Shipment 3PL của tôi' : '🚛 Shipment (chuyến xe)'],
    ['cho-hoan-thanh', '✔ Chờ điều phối hoàn thành'], ...(isTpl ? [] : [['chi-phi', 'Chi phí & cước']]),
    ['tinh-trang', 'Tình trạng xe'], ['bang-ke', 'Bảng kê'], ...(isAdmin || isCarrier ? [['tai-xe', isAdmin || can3PL ? 'Link tài xế & tài khoản' : 'Link tài xế']] : [])];
  const [sp, setSp] = useSearchParams();
  const tab = tabs.some(([k]) => k === sp.get('tab')) ? sp.get('tab') : tabs[0][0];
  const [orders, setOrders] = useState([]);
  const [allTrips, setTrips] = useState([]);
  const [priv, setPriv] = useState({});
  const [error, setError] = useState('');
  const [split, setSplit] = useState(null);
  // Tạo đơn và giao vận tải ngoài hệ thống (chuyển mẫu…): quản trị, kế toán (LE 17/12/2026)
  const [extOpen, setExtOpen] = useState(false);
  const [extMsg, setExtMsg] = useState('');
  // Đơn đang mở: chỉ quản trị cần (Chờ giao vận tải). Đơn vị vận tải chỉ thấy chuyến đã được giao
  useEffect(() => (canDispatch ? onSnapshot(query(collection(db, 'orders'), where('status', 'in', OPEN_STATUSES)),
    (s) => { setOrders(s.docs.map((d) => d.data())); }, (e) => setError(e.message)) : undefined), [canDispatch]);
  useEffect(() => onSnapshot(isCarrier || isTpl ? query(collection(db, 'trips'), where('carrier', '==', myCarrier || '-')) : query(collection(db, 'trips'), where('source', '==', 'plan')),
    (s) => { setTrips(s.docs.map((d) => ({ ...d.data(), id: d.id })).filter((x) => x.source === 'plan').sort((a, b) => String(b.plannedDate + b.id).localeCompare(String(a.plannedDate + a.id)))); },
    (e) => setError(e.message)), [isCarrier, isTpl, myCarrier]);
  // 3PL lưu riêng: GHA và quản trị gốc đọc tất cả của GHA, 3PL chỉ đọc chuyến của mình
  useEffect(() => {
    if (!can3PL && !isTpl) { setPriv({}); return undefined; }
    const q = isSuper ? collection(db, 'tripPrivate') : isTpl ? query(collection(db, 'tripPrivate'), where('threepl', '==', myThreepl || '-')) : query(collection(db, 'tripPrivate'), where('carrier', '==', myCarrier));
    return onSnapshot(q, (s) => setPriv(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))), () => setPriv({}));
  }, [can3PL, isTpl, isSuper, myCarrier, myThreepl]);
  const trips = isTpl ? allTrips.filter((t) => priv[t.id]?.threepl === myThreepl) : allTrips;
  // Đơn đã xong nhưng Shipment còn chạy (STO xuất hết ở cảng, xe đang về kho): đọc thêm để có Số cont
  const runIds = useMemo(() => allTrips.filter((t) => !['completed', 'cancelled'].includes(t.status) && !t.contNo).flatMap((t) => t.orderIds || []), [allTrips]);
  const tripOrders = useOrdersWithRefs(orders, runIds, canDispatch);
  // Danh bạ số xe cho QR chung ở cổng: chuyến đang chạy có số xe + xóa chuyến vừa xong / hủy (2 ngày gần đây)
  useEffect(() => {
    const since = new Date(Date.now() - 2 * 864e5).toISOString();
    gateBackfill(allTrips.filter((t) => !['completed', 'cancelled'].includes(t.status) || String(t.updatedAt || '') >= since));
  }, [allTrips]);

  return (
    <div>
      <div className="page-head"><h1>🚛 Vận chuyển</h1>
        <div className="actions">{canDispatch && <button className="btn primary" title="Chuyển mẫu, chứng từ… không qua SO / PO / STO / tồn kho" onClick={() => { setExtMsg(''); setExtOpen(true); }}>🧾 Tạo đơn và giao vận tải ngoài hệ thống</button>}{' '}
          {(isAdmin || hasRole('ke_toan')) && <Link className="btn" to="/dm/freightRates">💰 Bảng giá cước</Link>}</div></div>
      {extMsg && <div className="ok-box" style={{ marginBottom: 10 }}>{extMsg}</div>}
      {extOpen && <ExternalTrip onClose={(msg) => { setExtOpen(false); if (msg) { setExtMsg(msg); setSp({ tab: 'chuyen' }); } }} />}
      {(isCarrier || isTpl) && !myCarrier && <div className="error-box">Tài khoản chưa gắn đơn vị vận tải. Báo quản trị vào Phân quyền chọn "Thuộc đơn vị vận tải".</div>}
      {isTpl && !myThreepl && <div className="error-box">Tài khoản 3PL chưa gắn mã 3PL. Báo GHA vào Tài khoản tài xế / 3PL để chọn.</div>}
      <div className="seg" style={{ marginBottom: 12 }}>
        {tabs.map(([k, l]) => <button key={k} type="button" className={'btn sm' + (tab === k ? ' primary' : '')} onClick={() => setSp({ tab: k })}>{l}</button>)}
      </div>
      <ErrorBox error={error} />
      {tab === 'cho-giao' && <Dispatch orders={orders} trips={allTrips} onSplit={setSplit} />}
      {tab === 'chuyen' && <TripList trips={trips} priv={priv} orders={tripOrders} />}
      {tab === 'cho-hoan-thanh' && <FinishQueue trips={trips} />}
      {tab === 'chi-phi' && <Costs trips={trips} priv={priv} />}
      {tab === 'tinh-trang' && <TripReport trips={trips} priv={priv} />}
      {tab === 'bang-ke' && <Statements trips={trips} priv={priv} />}
      {tab === 'tai-xe' && <DriverAccounts />}
      {split && <SplitModal {...split} onClose={(ok) => { setSplit(null); if (ok) split.done?.(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chia xe dạng bảng: mỗi chuyến (dòng) × mỗi mã hàng / dòng đơn (cột) nhập số tấn; tổng chuyến không vượt tải trọng xe
function SplitModal({ rows, carrier, onClose, action = 'Chia xe' }) {
  const { email, name, can3PL } = useApp();
  // Danh mục xe chỉ dùng cho xe nội bộ / xe nhà GHA; xe thuê ngoài gõ tự do
  const vehicles = useCollection(usesVehicleList(carrier) ? 'vehicles' : '').rows.filter((v) => v.carrier === carrier.code);
  // Họ tên, CCCD tài xế chỉ cho xe nội bộ nhóm và xe nhà GHA
  const drvCols = usesVehicleList(carrier);
  const drivers = useCollection(drvCols ? 'drivers' : '').rows.filter((d) => d.carrier === carrier.code);
  const warehouses = useCollection('warehouses').rows;
  // Admin giao vận tải không chọn 3PL: GHA chọn ở màn hình đăng ký xe
  const threepl = useCollection(can3PL && isGHA(carrier) && !['Giao vận tải', 'Gửi vận tải'].includes(action) ? 'threepl' : '').rows;
  const [need, setNeed] = useState(() => Object.fromEntries(rows.map((r) => [r.key, r.rest])));
  const total = rows.reduce((s, r) => s + n(need[r.key]), 0);
  const [cap, setCap] = useState(30);
  const [date, setDate] = useState(() => (rows[0].due && rows[0].due > today() ? rows[0].due : today()));
  const blank = (c) => ({ cap: n(c), plate: '', vehicleType: '', idCard: '', driverName: '', driverPhone: '', threepl: '', q: {} });
  // Xếp lần lượt: lấp đầy từng xe theo thứ tự các mã (ít ghép mã trên 1 xe)
  const seq = (ls) => { const al = splitLoads(rows.map((r) => ({ ...r, kg: n(need[r.key]) })), ls.map((l) => n(l.cap) * 1000)); return ls.map((l, i) => ({ ...l, q: Object.fromEntries((al[i] || []).map((a) => [a.key, a.kg])) })); };
  // Chia đều theo tỷ lệ: xe nào cũng chở mọi mã theo tỷ lệ tải trọng
  const prop = (ls) => {
    const caps = ls.map((l) => n(l.cap) * 1000); const sumCap = caps.reduce((a, b) => a + b, 0) || 1;
    const out = ls.map((l) => ({ ...l, q: {} }));
    for (const r of rows) {
      let left = n(need[r.key]);
      out.forEach((l, i) => { const k = i === out.length - 1 ? left : Math.min(left, Math.round(n(need[r.key]) * Math.min(1, caps[i] / Math.max(sumCap, total)))); if (k > 0) l.q[r.key] = k; left -= k; });
    }
    return out;
  };
  const make = (c, how = 'seq') => { const k = Math.max(1, Math.ceil(total / (n(c) * 1000 || 1) - 1e-9)); const ls = Array.from({ length: k }, () => blank(c)); return how === 'prop' ? prop(ls) : seq(ls); };
  const [loads, setLoads] = useState(() => make(30));
  useEffect(() => { const p = n(vehicles[0]?.payload); if (p && cap === 30) { setCap(p); setLoads(make(p)); } }, [vehicles.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ex = useExtraFields('tripPlan');
  const setLoad = (i, p) => setLoads((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const setQ = (i, key, tons) => setLoads((ls) => ls.map((l, j) => (j === i ? { ...l, q: { ...l.q, [key]: Math.round(n(tons) * 1000) } } : l)));
  const pickPlate = (i, v) => { const veh = vehicles.find((x) => normPlate(x.plate) === normPlate(v)); setLoad(i, { plate: normPlate(v), ...(veh ? { vehicleType: veh.vehicleType || '', cap: n(veh.payload) || loads[i].cap } : {}) }); };
  const pickDriver = (i, v) => { const d = drivers.find((x) => x.idCard === v); setLoad(i, { idCard: v, ...(d ? { driverName: d.name || '', driverPhone: d.phone || '' } : {}) }); };
  const rowKg = (l) => rows.reduce((s, r) => s + n(l.q[r.key]), 0);
  const colKg = (r) => loads.reduce((s, l) => s + n(l.q[r.key]), 0);
  const sumLoads = loads.reduce((s, l) => s + rowKg(l), 0);
  const save = async () => {
    setErr('');
    const bad = rows.find((r) => n(need[r.key]) > r.rest + 1);
    if (bad) return setErr(`${bad.orderId} ${bad.item}: chia nhiều hơn số còn phải chia (${t3(bad.rest)} tấn).`);
    const off = rows.find((r) => Math.abs(colKg(r) - n(need[r.key])) > 1);
    if (off) return setErr(`${off.orderId} ${off.item}: các chuyến đang xếp ${t3(colKg(off))} tấn, cần ${t3(need[off.key])} tấn.`);
    const over = loads.findIndex((l) => n(l.cap) && rowKg(l) > n(l.cap) * 1000 + 1);
    if (over >= 0) return setErr(`Chuyến ${over + 1}: ${t3(rowKg(loads[over]))} tấn vượt tải trọng ${loads[over].cap} tấn.`);
    const used = loads.filter((l) => rowKg(l) > 0);
    if (!used.length) return setErr('Chưa xếp hàng cho chuyến nào.');
    if (ex.missing()) return setErr(`Vui lòng nhập: ${ex.missing()}`);
    setBusy(true);
    try {
      const wh = warehouses.find((w) => w.code === rows[0].warehouse) || { code: rows[0].warehouse };
      await createPlannedTrips({ wh, carrier, trips: used.map((l) => ({ ...l, date, company: rows[0].company || '', lines: rows.filter((r) => n(l.q[r.key]) > 0).map((r) => ({ ...r, kg: n(l.q[r.key]) })),
        threeplName: threepl.find((x) => x.code === l.threepl)?.name || '', extra: ex.values() })) }, { email, name }, action);
      onClose(true);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền tạo chuyến (kiểm tra phân quyền / firestore.rules).' : e.message); }
    setBusy(false);
  };
  const nTrips = Math.max(1, Math.ceil(total / (n(cap) * 1000 || 1) - 1e-9));
  return (
    <Modal title={`Chia xe · ${carrier.name || carrier.code} · kho ${rows[0].warehouse}`} onClose={() => onClose(false)} wide>
      <div className="filters">
        <label>Ngày đi <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Tải trọng xe (tấn) <input type="number" step="0.5" style={{ width: 80 }} value={cap} onChange={(e) => setCap(e.target.value)} /></label>
        <button type="button" className="btn" onClick={() => setLoads(make(cap, 'seq'))} title="Lấp đầy từng xe theo thứ tự các mã, ít ghép mã">⟳ Xếp lần lượt từng mã ({nTrips} chuyến)</button>
        <button type="button" className="btn" onClick={() => setLoads(make(cap, 'prop'))} title="Xe nào cũng chở đủ các mã theo tỷ lệ">⟳ Chia đều các mã cho mọi xe</button>
        <button type="button" className="btn ghost" onClick={() => setLoads((ls) => [...ls, blank(cap)])}>+ Thêm chuyến</button>
        <span className={Math.abs(sumLoads - total) > 1 ? 'badge red' : 'badge green'}>Đã xếp {t3(sumLoads)} / {t3(total)} tấn</span>
      </div>
      <p className="small">Mỗi cột là một mã hàng / dòng đơn, mỗi dòng là một chuyến xe. Sửa trực tiếp số tấn từng ô; tổng chuyến phải ≤ tải trọng, tổng cột phải bằng số cần chia.</p>
      <div className="table-wrap" style={{ maxHeight: '55vh', overflow: 'auto' }}><table className="so-lines split">
        <thead>
          <tr><th>#</th><th title="Xe nhà: chọn trong danh sách. Xe thuê ngoài: gõ thẳng số xe, không cần thêm vào danh mục">Số xe (xe ngoài gõ tự do, bổ sung sau được)</th><th>Tải trọng</th>
            {rows.map((r) => <th key={r.key} className="num" title={`${r.orderId} dòng ${r.no}`}>{r.item}<div className="small" style={{ fontWeight: 400 }}>{r.orderId}{r.shipCode ? ` · ${r.shipCode}` : ''}</div></th>)}
            <th className="num">Tổng chuyến</th>{drvCols && <><th>CCCD (không bắt buộc)</th><th>Họ tên tài xế</th></>}<th>ĐT tài xế</th>{threepl.length > 0 && <th>3PL</th>}<th></th></tr>
          <tr className="need"><td colSpan={3} className="small"><b>Cần chia (tấn)</b> · còn lại tối đa</td>
            {rows.map((r) => <td key={r.key}><input type="number" step="0.001" value={n(need[r.key]) / 1000} onChange={(e) => setNeed((m) => ({ ...m, [r.key]: Math.round(n(e.target.value) * 1000) }))} /><div className="small num">/ {t3(r.rest)}</div></td>)}
            <td className="num"><b>{t3(total)}</b></td><td colSpan={(drvCols ? 2 : 0) + 2 + (threepl.length > 0 ? 1 : 0)} /></tr>
        </thead>
        <tbody>{loads.map((l, i) => {
          const tot = rowKg(l); const overCap = n(l.cap) && tot > n(l.cap) * 1000 + 1;
          return (
            <tr key={i}><td>{i + 1}</td>
              <td><WithAdd cat="vehicles" preset={{ plate: l.plate }} onAdded={(id, r) => pickPlate(i, r?.plate || id)}><input list="dl-sp-plate" value={l.plate} onChange={(e) => pickPlate(i, e.target.value)} /></WithAdd>{l.vehicleType ? <div className="small">{l.vehicleType}</div> : null}</td>
              <td><input type="number" step="0.5" value={l.cap} onChange={(e) => setLoad(i, { cap: e.target.value })} style={{ width: 70 }} /></td>
              {rows.map((r) => <td key={r.key}><input type="number" step="0.001" value={n(l.q[r.key]) ? n(l.q[r.key]) / 1000 : ''} placeholder="0" onChange={(e) => setQ(i, r.key, e.target.value)} /></td>)}
              <td className="num"><b style={{ color: overCap ? 'var(--red)' : undefined }}>{t3(tot)}</b>{overCap ? <div className="small" style={{ color: 'var(--red)' }}>vượt tải</div> : null}</td>
              {drvCols && <><td><WithAdd cat="drivers" preset={{ idCard: l.idCard, name: l.driverName }} onAdded={(id, r) => { pickDriver(i, r?.idCard || id); if (r?.name) setLoad(i, { driverName: r.name }); }}><input list="dl-sp-driver" value={l.idCard} onChange={(e) => pickDriver(i, e.target.value)} /></WithAdd></td>
              <td><input value={l.driverName} onChange={(e) => setLoad(i, { driverName: e.target.value })} /></td></>}
              <td><input value={l.driverPhone} onChange={(e) => setLoad(i, { driverPhone: e.target.value })} style={{ width: 110 }} /></td>
              {threepl.length > 0 && <td><WithAdd cat="threepl" onAdded={(id) => setLoad(i, { threepl: id })}><Select value={l.threepl} onChange={(e) => setLoad(i, { threepl: e.target.value })}><option value="">-- Xe GHA --</option>{threepl.map((x) => <option key={x.code} value={x.code}>{x.code} – {x.name}</option>)}</Select></WithAdd></td>}
              <td><button type="button" className="btn ghost sm" disabled={loads.length === 1} onClick={() => setLoads((ls) => ls.filter((_, j) => j !== i))}>✕</button></td></tr>
          );
        })}</tbody>
        <tfoot><tr><td colSpan={3} className="small"><b>Đã xếp</b></td>
          {rows.map((r) => { const d = colKg(r) - n(need[r.key]); return <td key={r.key} className="num"><b>{t3(colKg(r))}</b>{Math.abs(d) > 1 ? <div className="small" style={{ color: 'var(--red)' }}>{d > 0 ? 'thừa' : 'thiếu'} {t3(Math.abs(d))}</div> : <div className="small" style={{ color: 'var(--green)' }}>✓</div>}</td>; })}
          <td className="num"><b>{t3(sumLoads)}</b></td><td colSpan={(drvCols ? 2 : 0) + 2 + (threepl.length > 0 ? 1 : 0)} /></tr></tfoot>
      </table></div>
      <datalist id="dl-sp-plate">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.vehicleType} {v.payload ? `${v.payload} tấn` : ''}</option>)}</datalist>
      <datalist id="dl-sp-driver">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
      <ExtraFields ex={ex} title="Thông tin bổ sung (áp cho mọi chuyến tạo ra)" />
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose(false)}>Thôi</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang tạo…' : `Tạo ${loads.filter((l) => rowKg(l) > 0).length} chuyến`}</button></div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Danh sách chuyến: tiến độ tài xế, làm thay bước, ảnh phiếu, chi phí
function TripList({ trips, priv, orders = [] }) {
  const { isAdmin, role, hasRole, can3PL, email, name } = useApp();
  const isCarrier = role === 'van_tai';
  const isTpl = role === 'tpl';
  const carriers = useCollection('carriers').rows;
  const [f, setF] = useState({ from: monthStart(), to: '', status: 'active', carrier: '', q: '' });
  const [step, setStep] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [cost, setCost] = useState(null);
  const [cost3, setCost3] = useState(null);
  const [cut, setCut] = useState(null);
  // 🔁 Giao thẳng khách: Shipment STO về kho mình đổi sang giao thẳng khách theo SO (LE 17/12/2026)
  const [redir, setRedir] = useState(null);
  const canRedir = isAdmin || hasRole('ke_toan');
  const [err, setErr] = useState('');
  // Ghép Job: tick nhiều Shipment chưa chạy của cùng 1 đơn vị vận tải
  // Kế toán làm thay điều phối khi vận tải thiếu người
  const canJob = isAdmin || isCarrier || hasRole('ke_toan');
  const [pick, setPick] = useState({});
  const [jobM, setJobM] = useState(null);
  const [jobC, setJobC] = useState(null);
  const [okMsg, setOkMsg] = useState('');
  const carOf = (t) => carriers.find((c) => c.code === t.carrier) || { code: t.carrier, kind: t.carrierKind };
  // Số cont của chuyến (LE 15/12/2026): chuyến cũ chưa ghi cont thì lấy từ đơn, quản trị ghi bổ sung vào chuyến
  // để đơn vị vận tải / tài xế (không đọc được đơn) cũng thấy
  const oMap = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);
  const contsOf = (t) => tripConts(t, oMap);
  const contFilled = useRef(new Set());
  useEffect(() => {
    // Quản trị / kế toán ghi bổ sung (kế toán được ghi Số cont vào Shipment)
    if (!(isAdmin || hasRole('ke_toan')) || !orders.length) return;
    for (const t of trips) {
      if (['completed', 'cancelled'].includes(t.status) || contFilled.current.has(t.id) || tripConts(t).length) continue;
      const cs = tripConts(t, oMap);
      if (!cs.length) continue;
      contFilled.current.add(t.id);
      updateDoc(doc(db, 'trips', t.id), { contNo: cs.join(', ') }).catch(() => {});
    }
  }, [isAdmin, hasRole, trips, orders, oMap]);
  // Khai Hải Quan (kho Cảng): Mã EIR, lệnh hạ rỗng + nút Copy thông tin cont gửi tài xế
  const customsAll = useCollection('customsConts').rows;
  const hqByAlloc = useMemo(() => byAllocMap(customsAll), [customsAll]);
  // Theo dòng kế hoạch của chuyến, thêm theo số cont (chuyến STO / không gắn kế hoạch – LE 16/12/2026)
  const hqOf = (t) => {
    const m = new Map(customsOfTrip(t, hqByAlloc).map((c) => [c.id, c]));
    for (const c of customsOfConts(contsOf(t), customsAll, t.plannedDate || t.createdAt)) if (!m.has(c.id) && c.status === 'done') m.set(c.id, c);
    return [...m.values()];
  };
  const contLine = (t) => {
    const cs = contsOf(t);
    const hq = hqOf(t);
    return cs.length || hq.length ? <div>{cs.length ? <div>Số cont: <b className="mono cont-no">{cs.join(', ')}</b></div> : null}<CustomsInfo list={hq} plate={t.plate} carrier={carrierCodeOf(t)} /></div> : null;
  };
  const list = trips.filter((t) => (!f.from || (t.plannedDate || '') >= f.from || ['planned'].includes(t.status)) && (!f.to || (t.plannedDate || '') <= f.to)
    && (f.status === '' || (f.status === 'active' ? !['completed', 'cancelled'].includes(t.status) : t.status === f.status))
    && (!f.carrier || t.carrier === f.carrier)
    && (!f.q || [t.id, t.plate, t.driverName, t.idCard, t.warehouse, t.external ? `ngoài hệ thống ngoai he thong ${t.externalRef || ''} ${t.pickupName || ''}` : '', priv[t.id]?.threeplName, ...contsOf(t), ...hqOf(t).map((c) => c.eir), ...(t.lines || []).flatMap((l) => [l.orderId, l.partyName, l.item, l.shipCode])].join(' ').toLowerCase().includes(f.q.toLowerCase())));
  const setFF = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const picked = trips.filter((t) => pick[t.id]);
  const openJob = () => {
    setErr(''); setOkMsg('');
    if (picked.length < 2) return setErr('Tick ít nhất 2 Shipment để ghép Job.');
    if (picked.some((t) => t.carrier !== picked[0].carrier)) return setErr('Job chỉ ghép Shipment của cùng 1 đơn vị vận tải.');
    if (picked.some((t) => t.status !== 'planned' || t.jobId)) return setErr('Chỉ ghép Shipment chưa chạy và chưa thuộc Job nào.');
    return setJobM({ trips: picked, carrier: carOf(picked[0]) });
  };
  const jobOf = (t) => trips.filter((x) => x.jobId && x.jobId === t.jobId).sort((a, b) => n(a.jobSeq) - n(b.jobSeq));
  const jobBadge = (t) => (t.jobId ? <div className="small"><span className="badge purple" title="1 xe chạy nhiều Shipment">🔗 {t.jobId} · điểm {t.jobSeq}/{(t.jobTrips || []).length}</span></div> : null);
  const [gAct, gErr] = useTripAction();
  const sameCar = (t, ok) => trips.filter((x) => x.id === t.id || (ok(x) && yardWh(x) === yardWh(t) && plateKey(x.plate) && plateKey(x.plate) === plateKey(t.plate)));
  const cancel = async (t) => {
    const reason = window.prompt(`Hủy chuyến ${t.id}? Lý do:`, ''); if (!reason) return;
    try { await updateDoc(doc(db, 'trips', t.id), { status: 'cancelled', cancelReason: reason, cancelTime: nowISO(), updatedAt: nowISO(), updatedBy: email,
      history: [...(t.history || []), { at: nowISO(), by: email, byName: name, action: `Hủy chuyến: ${reason}`, status: 'cancelled' }] }); await gateSync({ ...t, status: 'cancelled' }); } catch (e) { setErr(e.message); }
  };

  // Điều phối / quản trị / kế toán hoàn thành chuyến thay tài xế: không cần ảnh, không cần lý do (LE 15/12/2026)
  const finish = async (t) => {
    if (!window.confirm(`Hoàn thành chuyến ${t.id} (xe ${t.plate})?\nKhông cần ảnh: ảnh biên bản tài xế gửi qua Zalo.`)) return;
    setErr('');
    try { await finishTrip(t, { email, name }); } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền hoàn thành chuyến này (dán lại firestore.rules mới).' : e.message); }
  };
  // Hủy chỉ định xe (LE 15/12/2026): điều phối / quản trị đổi xe khi tài xế đã nhận; tài xế cũ không còn thấy chuyến.
  // Job: cả xe chạy nhiều Shipment nên bỏ xe khỏi mọi Shipment của Job đang dùng xe đó
  const canSwap = isAdmin || isCarrier;
  const unassign = async (t) => {
    const group = trips.filter((x) => x.id === t.id || (t.jobId && x.jobId === t.jobId && plateKey(x.plate) === plateKey(t.plate) && canUnassign(x)));
    const reason = window.prompt(`Hủy chỉ định xe ${t.plate}${t.driverName ? ` (tài xế ${t.driverName})` : ''} khỏi ${group.map((x) => x.id).join(', ')}?\n`
      + 'Tài xế đang giữ chuyến sẽ không còn thấy chuyến. Chỉ định xe mới thì tài xế mới phải bấm Xác nhận nhận chuyến.\nLý do (không bắt buộc):', '');
    if (reason === null) return;
    setErr(''); setOkMsg('');
    try {
      for (const x of group) await unassignVehicle(x, { email, name }, reason);
      setOkMsg(`Đã hủy chỉ định xe ${t.plate} khỏi ${group.map((x) => x.id).join(', ')}. Bấm 🚚 Chỉ định xe để giao xe khác.`);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền hủy chỉ định xe (dán lại firestore.rules mới).' : e.message); }
  };
  const confirmBadge = (t) => (t.needDriverConfirm && !['completed', 'cancelled'].includes(t.status)
    ? <span className="badge amber" style={{ marginLeft: 4 }} title="Xe được chỉ định lại: tài xế mở link bấm Xác nhận nhận chuyến">{t.plate ? '⏳ chờ tài xế xác nhận' : '🚫 chưa có xe'}</span> : null);
  const redirBadge = (t) => (t.redirect && !['cancelled'].includes(t.status)
    ? <span className="badge teal" style={{ marginLeft: 4 }} title={`Đổi lúc ${fmtTime(t.redirect.at)} bởi ${t.redirect.byName || t.redirect.by}${t.redirect.reason ? `: ${t.redirect.reason}` : ''}`}>🔁 giao thẳng khách (thay {t.redirect.fromSto})</span> : null);
  const statusText = (t) => (t.selfPickup && t.status === 'completed' ? 'Khách đã lấy xong' : STATUS_META[t.status]?.label);
  // Đơn vị vận tải / 3PL làm trên điện thoại: mặc định xem dạng thẻ; quản trị mặc định dạng bảng
  const [view, setView] = usePref('trips-view', isCarrier || isTpl ? 'card' : 'table');
  const companies = useCollection('companies').rows;
  const warehouses = useCollection('warehouses').rows;
  const shiptoRows = useCollection(isAdmin || isCarrier ? 'shipto' : '').rows;
  // Chuyến cũ chưa có địa chỉ / người nhận / định vị điểm giao: bổ sung từ danh mục để tài xế mở link thấy được
  const filled = useRef(new Set());
  useEffect(() => {
    if (!(isAdmin || isCarrier) || !shiptoRows.length || !warehouses.length) return;
    trips.filter((t) => !['completed', 'cancelled'].includes(t.status) && !filled.current.has(t.id)).forEach((t) => {
      filled.current.add(t.id);
      const lines = t.lines.map((l) => enrichLine(l, shiptoRows, warehouses));
      const w = warehouses.find((x) => x.code === t.warehouse) || {};
      const upd = {
        ...(JSON.stringify(lines) !== JSON.stringify(t.lines) ? { lines } : {}),
        ...(isAdmin && !t.warehouseAddress && (w.address || w.mapLink) ? { warehouseAddress: w.address || '', warehouseMap: w.mapLink || '' } : {}),
      };
      if (Object.keys(upd).length) updateDoc(doc(db, 'trips', t.id), upd).catch(() => {});
    });
  }, [trips, shiptoRows, warehouses, isAdmin, isCarrier]);
  const companyName = (code) => { const x = companies.find((c) => c.code === code); return x ? `${code} – ${x.name}` : code; };
  // Nút thao tác của 1 chuyến (dùng chung cho bảng và thẻ)
  const info = (t) => {
    const st = nextStep(t); const blocked = st && stepBlocked(t, st);
    const c = carOf(t); const p3 = priv[t.id];
    // Điều phối làm thay tài xế: mọi đơn vị trừ nhóm xe nội bộ (tài xế nội bộ tự xác nhận trên link)
    // Kế toán làm thay điều phối khi vận tải thiếu người (LE 15/12/2026)
    const canStep = (isAdmin || (isCarrier && t.carrier) || isTpl || hasRole('ke_toan')) && canProxySteps(c);
    const open = !['completed', 'cancelled'].includes(t.status);
    // Điều phối hoàn thành thay luôn (không cần ảnh, không phải bấm từng bước): chuyến ở cảng / kho không bảo vệ,
    // hoặc xe đã ra cổng Đức Hòa đang đi giao. Chuyến giao VÀO Đức Hòa do thủ kho nhập xong là hoàn thành.
    const canFinish = canStep && open && st !== 'delivered' && finishable(t);
    return { st, blocked, c, p3, canStep, open, canFinish };
  };
  const actions = (t, big) => {
    const { st, blocked, c, p3, canStep, canFinish } = info(t);
    const sz = big ? '' : ' sm';
    return <>
      {canFinish && <button className={'btn primary' + sz} title="Điều phối hoàn thành thay tài xế, không cần ảnh (ảnh biên bản tài xế gửi qua Zalo)" onClick={() => finish(t)}>✔ Hoàn thành chuyến</button>}{' '}
      {!canStep && st && !blocked && isInternal(c) && (isAdmin || isCarrier) && <span className="small" title="Xe nội bộ: tài xế tự xác nhận các bước trên link tài xế, điều phối không làm thay">🚚 chờ tài xế nội bộ: {STEPS[st].toLowerCase()}</span>}{' '}
      {!canStep && canSwap && st === 'reg' && !t.plate && <button className={'btn primary' + sz} onClick={() => setStep({ t, st: 'reg' })}>🚚 Chỉ định xe</button>}{' '}
      {canStep && st && !blocked && <button className={'btn primary' + sz} style={big ? { width: '100%', padding: 10, fontSize: 15 } : undefined} onClick={() => setStep({ t, st })}>{st === 'reg' && can3PL && isGHA(c) && !p3?.threepl ? 'Đăng ký xe / chọn 3PL' : STEPS[st]}</button>}{big ? null : ' '}
      {/* Đơn vị vận tải in phiếu giao hàng ngay khi có Shipment (LE 16/12/2026): kho đã lập phiếu xuất thì in phiếu của kho, chưa có thì in theo DO */}
      {(isAdmin || isCarrier || isTpl || hasRole('ke_toan')) && t.status !== 'cancelled' && (t.lines || []).length > 0 && (
        <Link className={`btn ${printTone(Number(t.deliveryPrintCount) || 0)}${sz}`} to={`/van-tai/chuyen/${t.id}/giao`} target="_blank"
          title={`${t.deliveryPrintCount ? `Đã in phiếu giao ${t.deliveryPrintCount} lần${t.deliveryLastPrintedAt ? `, gần nhất ${fmtTime(t.deliveryLastPrintedAt)}` : ''}` : 'Chưa in phiếu giao hàng'}. Kho đã lập phiếu xuất: in phiếu giao của kho (số thực xuất); chưa có: in theo số lượng DO`}>
          🖨 Phiếu giao hàng{Number(t.deliveryPrintCount) > 1 ? <span className="print-n"> ×{t.deliveryPrintCount}</span> : null}</Link>)}{' '}
      {/* Quản trị làm thay bảo vệ khi bảo vệ chưa dùng app; thủ kho làm ở trang Thủ kho điều phối */}
      {isAdmin && waitingIn(t) && <button className={'btn' + sz} onClick={() => window.confirm(`Xe ${t.plate} đã đến ${destPhase(t) ? t.destWarehouseName || t.destWarehouse : 'kho'}?`) && guardArrive(gAct, sameCar(t, waitingIn))}>🛡 Xe đã đến kho (thay bảo vệ)</button>}{' '}
      {isAdmin && inYard(t) && t.status === 'waiting_exit' && <button className={'btn' + sz} onClick={() => guardExit(gAct, sameCar(t, (x) => inYard(x) && x.status === 'waiting_exit'))}>🛡 Xe ra cổng (thay bảo vệ)</button>}{' '}
      {isAdmin && inYard(t) && ['waiting_gate', 'processing'].includes(t.status) && <Link className={'btn ghost' + sz} to="/xe/thu-kho">🏭 Làm thay thủ kho</Link>}{' '}
      <span className={big ? 'trip-card-more' : ''}>
        {canStep && st && st !== 'reg' && t.status === 'planned' && <button className="btn sm" onClick={() => setStep({ t, st: 'reg' })}>Sửa xe</button>}{' '}
        {canRedir && canRedirect(t, oMap) && <button className="btn sm" title="Cont đang chỉ định về kho mình (STO) đổi sang giao thẳng cho khách: giữ xe, tài xế; app tự lập DO cho SO, giảm STO, đổi điểm giao trên link tài xế" onClick={() => setRedir(t)}>🔁 Giao thẳng khách</button>}{' '}
        {canSwap && canUnassign(t) && <button className="btn sm" title="Đổi xe: bỏ xe / tài xế đang nhận chuyến (tài xế cũ không còn thấy chuyến), rồi chỉ định xe khác" onClick={() => unassign(t)}>🔄 Hủy chỉ định xe</button>}{' '}
        {(isAdmin || isCarrier) && t.status === 'planned' && t.lines.length > 0 && <button className="btn sm" title="Hàng nhiều hơn 1 xe: tách bớt sang chuyến mới" onClick={() => setCut(t)}>✂ Tách</button>}{' '}
        {(t.photoCount > 0 || t.status === 'completed') && <button className="btn sm" onClick={() => setPhoto(t)}>📷 Ảnh</button>}{' '}
        {!isTpl && (isAdmin || isCarrier || hasRole('ke_toan')) && t.status === 'completed' && <button className="btn sm" onClick={() => setCost(t)}>💰 Chi phí</button>}{' '}
        {(isTpl || can3PL) && p3?.threepl && t.status === 'completed' && <button className="btn sm" onClick={() => setCost3(t)}>💰 Cước 3PL</button>}{' '}
        {t.jobId && <a className="btn sm" href={`/van-tai/job/${t.jobId}/giao`} target="_blank" rel="noreferrer" title="Phiếu giao hàng gộp các Shipment cùng khách">🖨 Phiếu giao gộp</a>}{' '}
        {t.jobId && !isTpl && (isAdmin || isCarrier || hasRole('ke_toan')) && <button className="btn sm" onClick={() => setJobC(t.jobId)}>💰 Cước Job</button>}{' '}
        {t.jobId && canJob && t.status === 'planned' && <button className="btn ghost sm" onClick={() => leaveJob(t, { email, name }).catch((e) => setErr(e.message))}>Tách khỏi Job</button>}{' '}
        {(isAdmin || isCarrier) && t.status === 'planned' && <button className="btn ghost sm" onClick={() => cancel(t)}>Hủy</button>}
      </span>
    </>;
  };
  const mapUrl = (a) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;
  // Thẻ chuyến (đơn vị vận tải, 3PL làm trên điện thoại)
  const card = (t) => {
    const { st, blocked, c, p3, open } = info(t);
    const dests = [...new Map(t.lines.map((l) => [`${l.partyCode}|${l.shipCode}`, l])).values()];
    return (
      <div key={t.id} className="card trip-card" style={{ opacity: t.status === 'cancelled' ? 0.5 : 1 }}>
        <div className="trip-card-head"><b className="mono">{t.id}</b><span>{fmtDate(t.plannedDate)}</span></div>{jobBadge(t)}
        <div><span className={'badge ' + (STATUS_META[t.status]?.tone || '')}>{statusText(t)}</span>{t.selfPickup ? <span className="badge" style={{ marginLeft: 4 }}>khách tự lấy</span> : null}{isAdminDone(t) ? <span className="badge" style={{ marginLeft: 4 }}>admin tự hoàn thành</span> : null}{t.external ? <span className="badge amber" style={{ marginLeft: 4 }}>🧾 ngoài hệ thống</span> : null}{confirmBadge(t)}{redirBadge(t)}</div>
        {t.external ? <div>Đơn ngoài hệ thống{t.externalRef ? <>: <b>{t.externalRef}</b></> : null}</div> : <div>Đơn hàng: <b>{(t.orderIds || []).join(', ')}</b></div>}
        {(t.pickupContact || t.pickupPhone) && <div className="small">Liên hệ lấy hàng: {t.pickupContact}{t.pickupPhone ? <> · <a href={`tel:${t.pickupPhone}`}>📞 {t.pickupPhone}</a></> : null}</div>}
        {contLine(t)}
        {t.company && <div>Công ty xuất hàng: <b>{companyName(t.company)}</b></div>}
        {t.pickup && <div>Điểm nhận hàng: <b>{t.pickupName || t.pickup}</b>{t.pickupAddress ? <div className="small">{t.pickupAddress}</div> : null}</div>}
        <div>{t.pickup ? 'Kho' : 'Điểm nhận hàng'}: <b>{whText(t.warehouse, warehouses) || t.warehouseName}</b>
          {whOf(t.warehouse, warehouses)?.address && <div className="small">{whOf(t.warehouse, warehouses).address} · <a href={mapUrl(whOf(t.warehouse, warehouses).address)} target="_blank" rel="noreferrer">📍 Bản đồ</a></div>}</div>
        {t.pickupLocation && <div>Vị trí lấy hàng: <b>{t.pickupLocation}</b>{t.pickupLocAddress ? <div className="small">{t.pickupLocAddress}</div> : null}</div>}
        {dests.map((l) => { const pl = placeOf(l, warehouses); return <div key={`${l.partyCode}${l.shipCode}`}>
          <div>{pl.sto ? 'Chuyển kho, giao đến' : 'Khách hàng (nơi giao)'}: <b>{pl.name}</b></div>
          {l.shipCode && <div className="small">Mã giao hàng: <b>{l.shipCode}</b></div>}
          {l.toLocation && <div className="small">Vị trí nhận hàng: <b>{l.toLocation}</b></div>}
          {pl.address && <div>Địa chỉ giao hàng: {pl.address}</div>}
          {(l.contact || l.contactPhone) && <div className="small">Người nhận: {l.contact}{l.contactPhone ? <> · <a href={`tel:${l.contactPhone}`}>📞 {l.contactPhone}</a></> : null}</div>}
          {navUrl({ mapLink: l.mapLink, address: pl.address }) && <div><a href={navUrl({ mapLink: l.mapLink, address: pl.address })} target="_blank" rel="noreferrer">📍 Chỉ đường đến điểm giao{l.mapLink ? ' (đã ghim)' : ''}</a></div>}
        </div>; })}
        <ul className="trip-card-items">{t.lines.map((l) => <li key={l.id}>{l.item}{l.itemName ? ` ${l.itemName}` : ''} — <b>{fmtNum(n(l.plannedKg))} kg</b></li>)}</ul>
        <div>Xe: {t.plate ? <b>{t.plate}</b> : <span className="small">{isInternal(c) ? 'chờ tài xế nhóm nhận' : 'chưa có xe'}</span>}{t.driverName ? ` · ${t.driverName}` : ''}{t.driverPhone ? <> · <a href={`tel:${t.driverPhone}`}>{t.driverPhone}</a></> : null}</div>
        {can3PL && isGHA(c) && <div>Xe: <b>{p3?.threepl ? `3PL ${p3.threeplName || p3.threepl}` : 'Xe nhà GHA'}</b></div>}
        {[['driverArrivedAt', 'Đến điểm nhận'], ['driverLoadedAt', 'Lấy hàng xong'], ['driverAtDestAt', 'Đến điểm giao'], ['driverDeliveredAt', 'Hoàn thành']].some(([k]) => t[k]) &&
          <div className="small">{[['driverArrivedAt', 'Đến điểm nhận'], ['driverLoadedAt', 'Lấy hàng xong'], ['driverAtDestAt', 'Đến điểm giao'], ['driverDeliveredAt', 'Hoàn thành']].filter(([k]) => t[k]).map(([k, l]) => `${l} ${fmtTime(t[k])}`).join(' · ')}</div>}
        {st && blocked && <div className="small">⏳ {blocked}</div>}
        <div className="trip-card-acts">{actions(t, true)}</div>
      </div>
    );
  };
  return (
    <div>
      <div className="filters">
        <label>Từ <input type="date" value={f.from} onChange={(e) => setFF('from', e.target.value)} /></label>
        <label>Đến <input type="date" value={f.to} onChange={(e) => setFF('to', e.target.value)} /></label>
        <DatePresets from={f.from} to={f.to} onPick={(r) => { setFF('from', r.from); setFF('to', r.to); }} />
        <Select value={f.status} onChange={(e) => setFF('status', e.target.value)}><option value="active">Đang chạy</option><option value="">Tất cả</option>
          {Object.entries(STATUS_META).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}</Select>
        {!isCarrier && !isTpl && <Select value={f.carrier} onChange={(e) => setFF('carrier', e.target.value)}><option value="">Mọi đơn vị vận tải</option>{carriers.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select>}
        <input type="search" placeholder="Tìm chuyến, cont, xe, tài xế, đơn, khách…" value={f.q} onChange={(e) => setFF('q', e.target.value)} />
        <span className="seg"><button type="button" className={'btn sm' + (view === 'card' ? ' primary' : '')} onClick={() => setView('card')}>▦ Thẻ</button><button type="button" className={'btn sm' + (view === 'table' ? ' primary' : '')} onClick={() => setView('table')}>☰ Bảng</button></span>
        {(isAdmin || isCarrier || isTpl) && <DriverLinkBox compact />}
        {canJob && <button className="btn" disabled={picked.length < 2} onClick={openJob} title="1 xe chạy nhiều Shipment: nhiều điểm lấy (Đức Hòa, Sotrans, Linh Phát…) / nhiều điểm giao">🔗 Ghép Job{picked.length ? ` (${picked.length})` : ''}</button>}
      </div>
      {okMsg && <div className="ok-box" style={{ marginBottom: 10 }}>{okMsg}</div>}
      {isTpl && <p className="hint">Chuyến GHA đã chỉ định cho bạn: bấm <b>Nhập số xe</b> để ghi xe, tài xế; tài xế (hoặc bạn) bấm lần lượt Đến điểm nhận hàng → Nhận / lấy hàng xong → Đến điểm giao hàng → Hoàn thành; xong thì <b>💰 Cước 3PL</b> nhập cước với GHA.</p>}
      <ErrorBox error={err || gErr} />
      {!list.length ? <Empty text="Không có chuyến nào." /> : view === 'card' ? <div className="trip-cards">{list.map(card)}</div> : (
      <div className="table-wrap">
          <table>
            <thead><tr>{canJob && <th title="Tick để ghép Job"></th>}<th>Shipment</th><th>Số cont</th><th>Ngày đi</th><th>Kho</th><th>Xe · tài xế</th>{!isCarrier && !isTpl && <th>Vận tải</th>}{can3PL && <th>3PL</th>}<th>Giao đến · hàng</th><th className="num">Tấn</th><th>Tiến độ</th>{!isTpl && <th>Chi phí</th>}{(can3PL || isTpl) && <th>Cước 3PL</th>}<th></th></tr></thead>
            <tbody>{list.map((t) => {
              const { st, blocked, c, p3, open } = info(t);
              return (
                <tr key={t.id} style={{ opacity: t.status === 'cancelled' ? 0.5 : 1 }}>
                  {canJob && <td>{t.status === 'planned' && !t.jobId ? <input type="checkbox" checked={!!pick[t.id]} onChange={() => setPick((m) => ({ ...m, [t.id]: !m[t.id] }))} /> : null}</td>}
                  <td className="mono">{t.id}{t.selfPickup ? <div className="small">khách tự lấy</div> : null}{isAdminDone(t) ? <div className="small">admin tự hoàn thành</div> : null}{t.external ? <div className="small" title={t.externalRef || ''}>🧾 ngoài hệ thống</div> : null}{jobBadge(t)}</td><td><div className="mono cont-no">{contsOf(t).map((c) => <div key={c}>{c}</div>)}</div><CustomsInfo list={hqOf(t)} plate={t.plate} carrier={carrierCodeOf(t)} /></td><td className="nowrap">{fmtDate(t.plannedDate)}</td><td>{t.warehouse}{t.pickup ? <div className="small">⚓ {t.pickupName || t.pickup}</div> : null}</td>
                  <td>{t.plate ? <b>{t.plate}</b> : <span className="small">{isInternal(c) ? 'chờ tài xế nhóm nhận' : 'chưa có xe'}</span>}{t.driverName ? <div className="small">{t.driverName}{t.driverPhone ? ` · ${t.driverPhone}` : ''}</div> : null}</td>
                  {!isCarrier && !isTpl && <td title={t.carrierName || ''}>{carrierCodeOf(t)}<div className="small">{kindText(c)}</div></td>}
                  {can3PL && <td>{isGHA(c) ? (p3?.threeplName || p3?.threepl || 'Xe nhà GHA') : ''}</td>}
                  <td className="small">{[...new Set(t.lines.map((l) => { const pl = placeOf(l, warehouses); return pl.sto ? pl.name : pl.short; }))].join(', ')}<div>{t.lines.map((l) => `${l.orderId ? `${l.orderId} ` : ''}${l.item}`).join('; ')}</div></td>
                  <td className="num">{t3(tripKg(t))}</td>
                  <td><span className={'badge ' + (STATUS_META[t.status]?.tone || '')}>{statusText(t)}</span>{confirmBadge(t)}{redirBadge(t)}
                    <div className="small">{[['driverArrivedAt', 'đến kho'], ['driverLoadedAt', 'lấy xong'], ['driverAtDestAt', 'đến điểm giao'], ['driverDeliveredAt', 'giao xong']].filter(([k]) => t[k]).map(([k, l]) => `${l} ${fmtTime(t[k])}`).join(' · ')}</div>
                    {st && <div className="small">Tiếp: <b>{STEPS[st]}</b>{blocked ? ` (${blocked})` : ''}</div>}</td>
                  {!isTpl && <td>{t.costs ? <><b>{vnd(costTotal(t.costs))}</b><div className="small">{COST[t.costStatus || '']?.[0]}</div></> : <span className="small">{t.status === 'completed' ? 'chưa nhập' : ''}</span>}</td>}
                  {(can3PL || isTpl) && <td>{p3?.threepl ? (p3.cost3pl ? <><b>{vnd(costTotal(p3.cost3pl))}</b><div className="small">{COST3[p3.cost3plStatus || '']?.[0]}</div></> : <span className="small">{t.status === 'completed' ? 'chưa nhập' : ''}</span>) : ''}</td>}
                  <td className="nowrap">{actions(t, false)}</td>
                </tr>
              );
            })}</tbody>
          </table>
      </div>
      )}
      {step && <StepModal t={step.t} step={step.st} threepl={priv[step.t.id]?.threepl || ''} onClose={() => setStep(null)} />}
      {photo && <PhotoModal t={photo} onClose={() => setPhoto(null)} />}
      {cost && <CostModal t={trips.find((x) => x.id === cost.id) || cost} onClose={() => setCost(null)} />}
      {cost3 && <Cost3plModal t={cost3} p={priv[cost3.id] || {}} onClose={() => setCost3(null)} />}
      {redir && <RedirectModal t={trips.find((x) => x.id === redir.id) || redir} orders={orders.filter((o) => OPEN_STATUSES.includes(o.status))} onClose={() => setRedir(null)} />}
      {cut && <CutModal t={cut} p3={priv[cut.id]} onClose={() => setCut(null)} />}
      {jobM && <JobModal trips={jobM.trips} carrier={jobM.carrier} onClose={(m) => { setJobM(null); if (m) { setOkMsg(m); setPick({}); } }} />}
      {jobC && <JobCostModal jobId={jobC} trips={jobOf({ jobId: jobC })} carrier={carOf(jobOf({ jobId: jobC })[0] || {})} onClose={(m) => { setJobC(null); if (m) setOkMsg(m); }} />}
    </div>
  );
}

// Tách bớt hàng của 1 chuyến sang chuyến mới (hàng nhiều hơn 1 xe)
function CutModal({ t, p3, onClose }) {
  const { email, name, can3PL } = useApp();
  const [q, setQ] = useState(() => Object.fromEntries(t.lines.map((l) => [l.id, ''])));
  const [plate, setPlate] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setErr('');
    const moved = t.lines.map((l) => ({ l, kg: Math.round(n(q[l.id]) * 1000) })).filter((x) => x.kg > 0);
    if (!moved.length) return setErr('Nhập số tấn chuyển sang chuyến mới.');
    const over = moved.find((x) => x.kg > n(x.l.plannedKg) + 1);
    if (over) return setErr(`${over.l.item}: chuyến chỉ có ${t3(over.l.plannedKg)} tấn.`);
    setBusy(true);
    try {
      const [id] = await createPlannedTrips({ wh: { code: t.warehouse, name: t.warehouseName, hasGuard: t.hasGuard }, carrier: { code: t.carrier, name: t.carrierName, kind: t.carrierKind || '' },
        trips: [{ date: t.plannedDate, plate, company: t.company || '', note: t.note || '', pickup: t.pickup ? { code: t.pickup, name: t.pickupName, address: t.pickupAddress, mapLink: t.pickupMap } : null, lines: moved.map(({ l, kg }) => ({ ...l, no: l.orderLine, kg })) }] }, { email, name }, `Tách từ chuyến ${t.id}`);
      const left = t.lines.map((l) => { const m = moved.find((x) => x.l.id === l.id); const kg = n(l.plannedKg) - (m?.kg || 0); return { ...l, plannedKg: kg, payload: Math.round(kg) / 1000 }; }).filter((l) => l.plannedKg > 0.5);
      await updateDoc(doc(db, 'trips', t.id), { lines: left, updatedAt: nowISO(), updatedBy: email,
        history: [...(t.history || []), { at: nowISO(), by: email, byName: name, action: `Tách ${t3(moved.reduce((s, x) => s + x.kg, 0))} tấn sang chuyến ${id}` }] });
      if (can3PL && p3?.threepl) await setDoc(doc(db, 'tripPrivate', id), { tripId: id, carrier: t.carrier, threepl: p3.threepl, threeplName: p3.threeplName || '', by: email, at: nowISO() });
      onClose();
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền tách chuyến.' : e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`✂ Tách chuyến ${t.id}`} onClose={onClose}>
      <p className="small">Nhập số tấn chuyển sang 1 chuyến mới (cùng kho, cùng ngày). Chuyến {t.id} giữ phần còn lại.</p>
      <table><thead><tr><th>Hàng</th><th className="num">Trên chuyến (tấn)</th><th className="num">Chuyển sang chuyến mới (tấn)</th></tr></thead>
        <tbody>{t.lines.map((l) => <tr key={l.id}><td>{l.orderId} · {l.item}<div className="small">{l.partyName}</div></td><td className="num">{t3(l.plannedKg)}</td>
          <td className="num"><input type="number" step="0.001" value={q[l.id]} onChange={(e) => setQ((m) => ({ ...m, [l.id]: e.target.value }))} style={{ width: 100 }} /></td></tr>)}</tbody></table>
      <label className="field" style={{ marginTop: 8 }}><span>Số xe chuyến mới (nếu biết)</span><input value={plate} onChange={(e) => setPlate(normPlate(e.target.value))} /></label>
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={onClose}>Thôi</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang tách…' : 'Tách chuyến'}</button></div>
    </Modal>
  );
}

// Cước 3PL ↔ GHA (lưu riêng trong tripPrivate): 3PL nhập, GHA sửa / chốt
function Cost3plModal({ t, p, onClose }) {
  const { email, name, can3PL, role } = useApp();
  const c = p.cost3pl || {};
  const [f, setF] = useState({ freight: c.freight ?? '', chiHo: c.chiHo ?? '', bocXep: c.bocXep ?? '', other: c.other ?? '', note: c.note || '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const approved = p.cost3plStatus === 'approved';
  const canEdit = !approved && (can3PL || role === 'tpl');
  const costs = { freight: n(f.freight), chiHo: n(f.chiHo), bocXep: n(f.bocXep), other: n(f.other), note: f.note.trim() };
  const write = async (upd) => {
    setErr(''); setBusy(true);
    try { await updateDoc(doc(db, 'tripPrivate', t.id), { ...upd, updatedAt: nowISO(), updatedBy: email, updatedByName: name }); onClose(); }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền.' : e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`Cước 3PL · chuyến ${t.id}`} onClose={onClose}>
      <p className="small">{p.threeplName || p.threepl} · {t.plate} · {t3(tripKg(t))} tấn · {COST3[p.cost3plStatus || '']?.[0]}. Cước này chỉ GHA và 3PL thấy.</p>
      <div className="form-grid">
        {[['freight', 'Cước vận chuyển (đ)'], ['chiHo', 'Phí chi hộ (đ)'], ['bocXep', 'Phí bốc xếp (đ)'], ['other', 'Phí khác (đ)']].map(([k, l]) => (
          <label key={k} className="field"><span>{l}</span><input type="number" value={f[k]} disabled={!canEdit} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} /></label>))}
        <label className="field full"><span>Ghi chú</span><input value={f.note} disabled={!canEdit} onChange={(e) => setF((x) => ({ ...x, note: e.target.value }))} /></label>
      </div>
      <p>Tổng: <b>{vnd(costTotal(costs))} đ</b></p>
      <ErrorBox error={err} />
      <div className="form-actions">
        <button className="btn" onClick={onClose}>Đóng</button>
        {canEdit && <button className="btn primary" disabled={busy} onClick={() => write({ cost3pl: costs, cost3plStatus: 'entered', cost3plBy: email, cost3plAt: nowISO() })}>Lưu cước 3PL</button>}
        {can3PL && p.cost3pl && !approved && <button className="btn primary" disabled={busy} onClick={() => write({ cost3plStatus: 'approved', cost3plApprovedBy: email, cost3plApprovedAt: nowISO() })}>✓ GHA chốt</button>}
      </div>
    </Modal>
  );
}

// Điều phối nhập cước, % hỗ trợ dầu, phụ thu, các phí, số HĐ; kế toán chốt. Chọn đúng điểm nhận (cảng…) để ra đúng giá
const pickupOf = (t) => t.pickupName || t.warehouseName || t.warehouse || '';
const destOf = (t, whs) => [...new Set((t.lines || []).map((l) => { const pl = placeOf(l, whs); return pl.sto ? pl.name : `${l.shipCode ? `${l.shipCode} · ` : ''}${l.partyName || l.partyCode}`; }))].join('; ');
function CostModal({ t, onClose }) {
  const { email, name, role, hasRole, isAdmin, myCarrier } = useApp();
  const rates = useCollection('freightRates').rows;
  const points = useCollection('pickupPoints').rows;
  const shipto = useCollection('shipto').rows;
  const warehouses = useCollection('warehouses').rows;
  const fields = useCostFields();
  const c = t.costs || {};
  const [pickup, setPickup] = useState(t.pickup || '');
  const sug = suggestFreight({ ...t, pickup }, rates);
  const [f, setF] = useState(() => ({ ...Object.fromEntries(BASE_COST_FIELDS.map((x) => [x.key, c[x.key] ?? ''])), freight: c.freight ?? sug?.amount ?? '',
    invoiceNo: c.invoiceNo || '', invoiceDate: c.invoiceDate || '', note: c.note || '', otherReason: c.otherReason || '', emptyReturn: c.emptyReturn || '', chihoInv: { ...(c.chihoInv || {}) } }));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [cfg, setCfg] = useState(false);
  const approved = t.costStatus === 'approved';
  // Điều phối vận tải hoặc kế toán nhập cước (xe nội bộ: người tính cước cập nhật sau)
  const canEdit = !approved && (isAdmin || role === 'van_tai' || hasRole('ke_toan'));
  const canApprove = hasRole('ke_toan') && t.costs && !approved;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setInv = (k, v) => setF((x) => ({ ...x, chihoInv: { ...x.chihoInv, [k]: v } }));
  // Điểm hạ rỗng lấy từ đơn vị khai HQ / vận tải (Quang Lộc, GHA, Lê Phát…) đã ghi khi nhập EIR của cont; trống thì vận tải chọn
  const conts = tripConts(t);
  const [eirEmpty, setEirEmpty] = useState(null);
  // Tờ khai của cont (LE 17/12/2026): luồng khai Xanh / Vàng / Đỏ + phí tờ khai hiện ngay ở form nhập cước
  const [hq, setHq] = useState([]);
  const [allocLoc, setAllocLoc] = useState('');
  const [feeOf, setFeeOf] = useState(null);
  const loadHq = () => {
    if (!conts.length) return;
    getDocs(query(collection(db, 'customsConts'), where('contNo', 'in', conts.slice(0, 30)))).then((snap) => {
      const list = snap.docs.map((x) => ({ id: x.id, ...x.data() })).filter((x) => x.status !== 'recalled');
      setHq(list);
      // Phí tờ khai đơn vị khai HQ đã nhập ở 🛃 Khai Hải Quan: điền sẵn vào ô Phí tờ khai nếu chuyến chưa nhập
      const fee = list.filter((x) => seesFee(x) && Number(x.customsFee) > 0).reduce((a, x) => a + Number(x.customsFee), 0);
      if (fee && (c.customsFee == null || c.customsFee === '')) setF((x) => (x.customsFee === '' || x.customsFee == null ? { ...x, customsFee: fee } : x));
      const d = list.find((x) => x.status === 'done' && String(x.emptyReturn || '').trim());
      if (!d) return;
      const text = String(d.emptyReturn).trim();
      setEirEmpty({ text, cont: d.contNo, agent: d.agent });
      // Chưa chọn điểm hạ rỗng: điền theo EIR (khớp danh mục điểm nhận thì lấy mã)
      if (!c.emptyReturn) setF((x) => (x.emptyReturn ? x : { ...x, emptyReturn: 'EIR' }));
    }).catch(() => {});
  };
  useEffect(() => {
    loadHq();
    // Vị trí lấy cont ở kho Cảng (Cát Lái, SP-ITC, VICT…) theo dòng kế hoạch phân bổ của cont, khi chuyến chưa ghi vị trí
    if (conts.length && !tripLocations(t).length) {
      getDocs(query(collection(db, 'allocations'), where('contNo', 'in', conts.slice(0, 30)))).then((snap) => {
        const locs = [...new Set(snap.docs.map((x) => x.data()).filter((x) => x.status !== 'cancelled')
          .map((x) => String(x.fromLocation || '').trim()).filter(Boolean))];
        if (locs.length) setAllocLoc(locs.join(', '));
      }).catch(() => {});
    }
  }, [conts.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phí tờ khai: chỉ đơn vị khai HQ của cont + kế toán / quản trị thấy và sửa; đơn vị vận tải khác chỉ thấy luồng
  const office = isAdmin || hasRole('ke_toan');
  const seesFee = (h) => office || (role === 'van_tai' && myCarrier && h.agent === myCarrier);
  const hqLoc = [...new Set(hq.map((h) => String(h.fromLocation || '').trim()).filter(Boolean))].join(', ');
  const pickupLoc = tripLocations(t).length ? '' : hqLoc || allocLoc || c.pickupLoc || '';
  // Bảng giá tải xong sau khi mở / đổi điểm nhận: điền cước gợi ý nếu chưa nhập
  useEffect(() => { if (sug && c.freight == null) setF((x) => ({ ...x, freight: sug.amount })); }, [sug?.amount]); // eslint-disable-line react-hooks/exhaustive-deps
  const write = async (upd, action) => {
    setErr(''); setBusy(true);
    try { await updateDoc(doc(db, 'trips', t.id), { ...upd, updatedAt: nowISO(), updatedBy: email, history: [...(t.history || []), { at: nowISO(), by: email, byName: name, action }] }); onClose(); }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (dán lại firestore.rules mới).' : e.message); }
    setBusy(false);
  };
  // Trường mới thêm (chưa có trong f) lấy số đã lưu của chuyến
  const raw = (k) => (f[k] !== undefined ? f[k] : c[k] ?? '');
  // Phí chi hộ cũ (1 ô chung) chỉ hiện với chuyến cũ đã nhập
  const shown = fields.filter((x) => !x.legacy || n(c[x.key]) || n(f[x.key]));
  const vals = Object.fromEntries(fields.filter((x) => !x.formula).map((x) => [x.key, n(raw(x.key))]));
  const sumc = calcCosts(vals, fields, { kg: tripKg(t) });
  const eirPoint = eirEmpty ? points.find((x) => String(x.name || '').trim().toLowerCase() === eirEmpty.text.toLowerCase() || x.code === eirEmpty.text.toUpperCase()) : null;
  const erCode = f.emptyReturn === 'EIR' && eirPoint ? eirPoint.code : f.emptyReturn;
  const er = points.find((x) => x.code === erCode);
  const chihoInv = Object.fromEntries(Object.entries(f.chihoInv).map(([k, v]) => [k, String(v || '').trim()]).filter(([, v]) => v));
  const costs = { ...vals, ...sumc, invoiceNo: f.invoiceNo.trim(), invoiceDate: f.invoiceDate, note: f.note.trim(), rate: sug?.rate || '',
    otherReason: f.otherReason.trim(), chihoInv, emptyReturn: erCode, ...(pickupLoc ? { pickupLoc } : {}),
    emptyReturnName: er?.name || (erCode === 'EIR' ? eirEmpty?.text || c.emptyReturnName || '' : erCode ? c.emptyReturnName || erCode : '') };
  const pt = pickupFrom(pickup, points, shipto);
  const pickUpd = pickup !== (t.pickup || '') ? { pickup, pickupName: pt?.name || '', pickupAddress: pt?.address || '', pickupMap: pt?.mapLink || '' } : {};
  const route = tripRoute({ ...t, ...pickUpd, costs }, { warehouses });
  const items = tripItems(t);
  const input = (x) => (
    <label key={x.key} className="field"><span>{x.label}{x.group === 'pct' ? ' (%)' : ' (đ)'}{x.formula ? ' ƒ' : ''}</span>
      {x.formula ? <input value={vnd(sumc[x.key])} disabled title={`Công thức: ${x.formula}`} />
        : <input type="number" value={raw(x.key)} disabled={!canEdit} onChange={(e) => set(x.key, e.target.value)} placeholder={x.group === 'pct' ? 'VD 5 = cộng 5% đơn giá' : ''} />}</label>);
  const grp = (g) => shown.filter((x) => x.group === g);
  const box = (no, title, body, total) => (
    <section className="cost-box"><h4><span className="no">{no}</span>{title}{total != null && <span className="sum">{vnd(total)} đ</span>}</h4>{body}</section>);
  return (
    <Modal title={`Chi phí chuyến ${t.id}`} onClose={onClose} wide>
      <p className="small">{t.company ? `${t.company} · ` : ''}{fmtDate(t.plannedDate)} · {t.carrierName} · {t.plate} · {COST[t.costStatus || '']?.[0]}
        {isAdmin && <button type="button" className="btn sm" style={{ marginLeft: 8 }} onClick={() => setCfg(true)}>⚙ Cấu hình khoản phí / công thức</button>}</p>
      <div className="cost-route">
        <div><span className="small">Tuyến đường</span><b>{route.text || '–'}</b></div>
        <div><span className="small">Số lượng</span><b>{items.text}</b></div>
      </div>
      <div className="cost-grid">
        <label className="field"><span>Điểm nhận hàng</span>
          <PickupSelect value={pickup} disabled={!canEdit} onChange={setPickup} whLabel={t.warehouseName || t.warehouse} points={points} shipto={shipto} curLabel={pickup === t.pickup ? t.pickupName : ''} /></label>
        <div className="field"><span>Điểm giao</span><b>{route.to || destOf(t, warehouses)}</b></div>
        <label className="field"><span>Điểm hạ rỗng (chưa có thì bấm +){eirEmpty ? <span className="small"> · theo EIR: {eirEmpty.text}</span> : null}</span>
          <WithAdd cat="pickupPoints" preset={{ kind: 'ICD / depot' }} onAdded={(id) => set('emptyReturn', id)}>
            <Select searchable value={erCode} disabled={!canEdit} onChange={(e) => set('emptyReturn', e.target.value)}>
              <option value="">— Không hạ rỗng —</option>
              {eirEmpty && !eirPoint && <option value="EIR">🛃 {eirEmpty.text} (theo EIR cont {eirEmpty.cont}{eirEmpty.agent ? ` · ${eirEmpty.agent}` : ''})</option>}
              {f.emptyReturn && f.emptyReturn !== 'EIR' && !er && <option value={f.emptyReturn}>{c.emptyReturnName || f.emptyReturn}</option>}
              {f.emptyReturn === 'EIR' && !eirEmpty && <option value="EIR">{c.emptyReturnName || 'Theo EIR'}</option>}
              {emptyReturnOptions(points, f.emptyReturn, 'code')}
            </Select>
          </WithAdd></label>
      </div>
      <p className="small" style={{ margin: '6px 0 10px' }}>{sug ? <>Bảng giá <b>{sug.rate}</b>: {sug.basis === 'Theo chuyến' ? 'theo chuyến' : `${vnd(sug.price)} đ/tấn`} = <b>{vnd(sug.amount)} đ</b></> : 'Chưa có giá khớp trong bảng giá cước (thêm giá theo điểm nhận → điểm giao ở Bảng giá cước).'}</p>
      <div className="cost-boxes">
        {box(1, 'Cước', <>
          <div className="cost-fields">{shown.filter((x) => ['base', 'pct', 'surcharge'].includes(x.group)).map(input)}</div>
          <p className="cost-formula">Cước vận chuyển = {vnd(vals.freight)} × (1 + {n(vals.fuelPct)}%) + phụ thu {vnd(sumc.surcharge)} = <b>{vnd(sumc.freightTotal)} đ</b></p>
        </>, sumc.freightTotal)}
        {box(2, 'Chi hộ', <>
          <div className="cost-chiho">{grp('chiho').map((x) => <Fragment key={x.key}>{input(x)}
            <label className="field"><span>Số hóa đơn {invWord(x)}</span><input value={f.chihoInv[x.key] || ''} disabled={!canEdit} onChange={(e) => setInv(x.key, e.target.value)} /></label></Fragment>)}</div>
          <p className="cost-formula">Tổng phí chi hộ = <b>{vnd(sumc.chiho)} đ</b></p>
        </>, sumc.chiho)}
        {box(3, 'Phí bốc xếp', <div className="cost-fields">{grp('boc').map(input)}</div>, sumc.boc)}
        {box(4, 'Phí khác', <div className="cost-fields">{grp('fee').map(input)}
          <label className="field wide"><span>Lý do phí khác</span><input value={f.otherReason} disabled={!canEdit} onChange={(e) => set('otherReason', e.target.value)} placeholder="VD: chờ hàng quá giờ, phí qua cân…" /></label></div>, sumc.fees)}
        {hq.length > 0 && box('🛃', 'Tờ khai Hải Quan (luồng khai; phí tờ khai điền sẵn vào ô Phí tờ khai ở khung Phí khác)', <div className="table-wrap"><table>
          <thead><tr><th>Cont</th><th>Số tờ khai</th><th>Luồng khai</th><th>Phí tờ khai (đ)</th><th>Ghi chú phí</th><th>Đơn vị khai</th><th></th></tr></thead>
          <tbody>{hq.map((h) => <tr key={h.id}>
            <td className="mono cont-no">{h.contNo || '–'}</td><td className="mono">{(h.customsNos || []).join(', ') || '–'}</td>
            <td>{h.customsLane ? <LaneBadge lane={h.customsLane} /> : <span className="small">chưa nhập</span>}</td>
            <td className="num">{seesFee(h) ? (h.customsFee != null && h.customsFee !== '' ? vnd(h.customsFee) : <span className="small">chưa nhập</span>) : <span className="small">–</span>}</td>
            <td className="small">{seesFee(h) ? h.customsFeeNote || '' : ''}</td><td className="small">{h.agent}</td>
            <td>{seesFee(h) && <button type="button" className="btn sm" onClick={() => setFeeOf(h)}>💵 {h.customsLane || h.customsFee ? 'Sửa' : 'Nhập'} luồng / phí</button>}</td>
          </tr>)}</tbody></table></div>)}
        {box('✎', 'Hóa đơn cước & ghi chú', <div className="cost-fields">
          <label className="field"><span>Số hóa đơn cước</span><input value={f.invoiceNo} disabled={!canEdit} onChange={(e) => set('invoiceNo', e.target.value)} /></label>
          <label className="field"><span>Ngày hóa đơn</span><input type="date" value={f.invoiceDate} disabled={!canEdit} onChange={(e) => set('invoiceDate', e.target.value)} /></label>
          <label className="field wide"><span>Ghi chú</span><input value={f.note} disabled={!canEdit} onChange={(e) => set('note', e.target.value)} /></label></div>)}
      </div>
      <p className="cost-total">Tổng chi phí = cước vận chuyển {vnd(sumc.freightTotal)} + chi hộ {vnd(sumc.chiho)} + bốc xếp {vnd(sumc.boc)} + phí khác {vnd(sumc.fees)} = <b>{vnd(sumc.total)} đ</b></p>
      <ErrorBox error={err} />
      <div className="form-actions">
        <button className="btn" onClick={onClose}>Đóng</button>
        {canEdit && <button className="btn primary" disabled={busy} onClick={() => write({ costs, costStatus: 'entered', costBy: email, costAt: nowISO(), ...pickUpd }, `Nhập chi phí ${vnd(sumc.total)} đ`)}>Lưu chi phí</button>}
        {canApprove && <button className="btn primary" disabled={busy} onClick={() => write({ costStatus: 'approved', costApprovedBy: email, costApprovedAt: nowISO() }, `Kế toán chốt chi phí ${vnd(costTotal(t.costs))} đ`)}>✓ Chốt chi phí</button>}
      </div>
      {cfg && <CostFieldsModal onClose={() => setCfg(false)} />}
      {feeOf && <CustomsFeeModal c={feeOf} onClose={(ok) => { setFeeOf(null); if (ok) loadHq(); }} />}
    </Modal>
  );
}

// Quản trị cấu hình toàn bộ khoản chi phí chuyến (kể cả khoản có sẵn): thêm, đổi tên, đổi nhóm, đặt công thức, ẩn, sắp xếp.
// Nhóm Phụ thu cộng vào tổng cước; Phí khác cộng ngoài; Chi hộ tách riêng (có cột tổng riêng)
function CostFieldsModal({ onClose }) {
  const { email } = useApp();
  const cfgNow = useCostConfig();
  const all = costFieldsWith(cfgNow);
  const live = all.filter((x) => !x.hidden);
  const EMPTY = { label: '', group: 'fee', formula: '', hidden: false };
  const [f, setF] = useState(EMPTY);
  const [editing, setEditing] = useState(null); // trường đang sửa (gốc hoặc tự thêm)
  const [err, setErr] = useState('');
  const save = async (upd) => {
    setErr('');
    try { await setDoc(doc(db, 'settings', 'tripCostFields'), { extra: cfgNow.extra, groups: cfgNow.groups, over: cfgNow.over, order: cfgNow.order, ...upd, updatedAt: nowISO(), updatedBy: email }); return true; } catch (e) { setErr(e.message); return false; }
  };
  const submit = async () => {
    const label = f.label.trim();
    if (!label) return setErr('Nhập tên trường.');
    const key = editing?.key;
    if (all.some((x) => x.label.toLowerCase() === label.toLowerCase() && x.key !== key)) return setErr(`Đã có trường "${label}".`);
    const formula = f.formula.trim().replace(/^=/, '');
    if (formula) { const bad = checkCostFormula(formula, [...live.filter((x) => x.key !== key), { key: key || '_new', label }], key || '_new'); if (bad) return setErr(bad); }
    let ok;
    if (editing?.base) {
      const o = { label, formula, hidden: !!f.hidden };
      ok = await save({ over: { ...cfgNow.over, [key]: o } });
    } else {
      const rec = { label, group: f.group, ...(formula ? { formula } : {}), ...(f.hidden ? { hidden: true } : {}) };
      ok = await save({ extra: key ? cfgNow.extra.map((x) => (x.key === key ? { key, ...rec } : x)) : [...cfgNow.extra, { key: `x${Date.now().toString(36)}`, ...rec }] });
    }
    if (ok) { setF(EMPTY); setEditing(null); }
  };
  const edit = (x) => { setEditing(x); setErr(''); setF({ label: x.label, group: x.group, formula: x.formula || '', hidden: !!x.hidden }); };
  // Đổi thứ tự trong cùng nhóm (form, báo cáo, bảng kê theo thứ tự này)
  const move = (x, d) => {
    const keys = all.map((y) => y.key);
    const same = all.filter((y) => y.group === x.group).map((y) => y.key);
    const j = same.indexOf(x.key) + d;
    if (j < 0 || j >= same.length) return;
    const a = keys.indexOf(x.key); const b = keys.indexOf(same[j]);
    [keys[a], keys[b]] = [keys[b], keys[a]];
    save({ order: keys });
  };
  const toggleHide = (x) => (x.base ? save({ over: { ...cfgNow.over, [x.key]: { ...(cfgNow.over[x.key] || {}), hidden: !x.hidden } } })
    : save({ extra: cfgNow.extra.map((y) => (y.key === x.key ? { ...y, hidden: !x.hidden } : y)) }));
  const groupName = (g) => (g === 'base' || g === 'pct' ? 'Cước' : COST_GROUPS[g]);
  return (
    <Modal title="Cấu hình khoản chi phí chuyến xe" onClose={onClose} wide>
      <p className="small">Mọi khoản (kể cả khoản có sẵn) đều đổi tên, đổi nhóm, đặt công thức, ẩn hoặc sắp xếp được. Mỗi khoản là 1 cột riêng trong báo cáo, bảng kê, Excel.
        Công thức dùng tên khoản trong ngoặc vuông, VD <code>[Số lượng (tấn)] * 30000</code>, <code>[Cước vận chuyển] * 2 / 100</code>; khoản có công thức tự tính.
        Cước vận chuyển = Đơn giá × (1 + % hỗ trợ dầu) + các phụ thu (khung Cước); Tổng chi phí = Cước vận chuyển + Chi hộ + Phí bốc xếp + Phí khác.
        Khoản có sẵn giữ đúng khung (Cước / Chi hộ / Bốc xếp / Phí khác); khoản tự thêm chọn khung. Khoản thuộc Chi hộ có ô số hóa đơn riêng.</p>
      <div className="section-head">{editing ? `Sửa khoản "${editing.label}"` : 'Thêm khoản mới'}</div>
      <div className="form-grid">
        <label className="field"><span>Tên khoản *</span><input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="VD Phí cầu đường" /></label>
        <label className="field"><span>Khung</span>{editing?.base ? <input value={groupName(editing.group)} disabled />
          : <Select value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })}>{Object.entries(COST_GROUPS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</label>
        {editing?.group !== 'pct' && <label className="field full"><span>Công thức (để trống = nhập tay)</span><input value={f.formula} onChange={(e) => setF({ ...f, formula: e.target.value })} placeholder="VD [Số lượng (tấn)] * 30000" /></label>}
        {editing && <label className="field"><span>Ẩn khoản này</span><input type="checkbox" checked={f.hidden} onChange={(e) => setF({ ...f, hidden: e.target.checked })} /></label>}
      </div>
      {editing?.group !== 'pct' && <p className="small">Bấm để chèn vào công thức: {[...live, ...TRIP_VARS].filter((x) => x.key !== editing?.key).map((x) => (
        <button key={x.key} type="button" className="btn ghost sm" onClick={() => setF((y) => ({ ...y, formula: `${y.formula}[${x.label}]` }))}>[{x.label}]</button>))}</p>}
      <ErrorBox error={err} />
      <div className="form-actions">{editing && <button type="button" className="btn" onClick={() => { setEditing(null); setF(EMPTY); setErr(''); }}>Thôi sửa</button>}
        <button type="button" className="btn primary" onClick={submit}>{editing ? 'Lưu khoản' : '+ Thêm khoản'}</button></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Thứ tự</th><th>Khoản</th><th>Khung</th><th>Công thức</th><th>Hiện</th><th></th></tr></thead>
        <tbody>{all.map((x) => <tr key={x.key} style={x.hidden ? { opacity: 0.5 } : undefined}>
          <td className="nowrap"><button type="button" className="btn ghost sm" onClick={() => move(x, -1)} title="Lên">▲</button><button type="button" className="btn ghost sm" onClick={() => move(x, 1)} title="Xuống">▼</button></td>
          <td>{x.label}{x.base && x.label !== BASE_COST_FIELDS.find((b) => b.key === x.key)?.label ? <div className="small">gốc: {BASE_COST_FIELDS.find((b) => b.key === x.key)?.label}</div> : null}</td>
          <td className="small">{groupName(x.group)}</td>
          <td className="small mono">{x.formula || ''}</td>
          <td><input type="checkbox" checked={!x.hidden} onChange={() => toggleHide(x)} title="Bỏ tích để ẩn khỏi form và báo cáo" /></td>
          <td className="nowrap"><button type="button" className="btn sm" onClick={() => edit(x)}>Sửa</button>
            {!x.base && <button type="button" className="btn ghost sm" onClick={() => window.confirm(`Xóa khoản "${x.label}"? Số đã nhập vẫn giữ trong chuyến.`) && save({ extra: cfgNow.extra.filter((y) => y.key !== x.key) })}>✕</button>}</td>
        </tr>)}</tbody>
      </table></div>
      <div className="form-actions"><button className="btn" onClick={onClose}>Đóng</button></div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Chi phí & cước: tổng theo đơn vị vận tải + bảng chi tiết từng chuyến (mỗi khoản 1 cột; chọn, kéo thứ tự cột; Excel)
function Costs({ trips, priv }) {
  const { role, can3PL, isAdmin } = useApp();
  const isCarrier = role === 'van_tai';
  const rates = useCollection('freightRates').rows;
  const warehouses = useCollection('warehouses').rows;
  const companies = useCollection('companies').rows;
  const fields = useCostFields();
  const [f, setF] = useState({ from: monthStart(), to: '', company: '', carrier: '', status: '' });
  const [cost, setCost] = useState(null);
  const [cfg, setCfg] = useState(false);
  const done = trips.filter((t) => t.status === 'completed' && (!f.from || (t.plannedDate || '') >= f.from) && (!f.to || (t.plannedDate || '') <= f.to)
    && (!f.company || t.company === f.company) && (!f.carrier || t.carrier === f.carrier)
    && (!f.status || (f.status === 'missing' ? !t.costs : (t.costStatus || '') === f.status)));
  const hasChiho = fields.some((x) => x.group === 'chiho');
  const g = new Map();
  for (const t of done) {
    const k = t.carrier || '';
    const x = g.get(k) || { carrier: k, name: t.carrierName || '', trips: 0, kg: 0, freightTotal: 0, fees: 0, chiho: 0, total: 0, missing: 0, approved: 0 };
    const c = t.costs || {};
    const ch = groupTotalOf(c, fields, 'chiho');
    x.trips += 1; x.kg += tripKg(t); x.freightTotal += freightTotalOf(c); x.total += costTotal(c); x.chiho += ch; x.fees += costTotal(c) - freightTotalOf(c) - ch;
    if (!t.costs) x.missing += 1; if (t.costStatus === 'approved') x.approved += 1;
    g.set(k, x);
  }
  const sum = [...g.values()];
  const pre = fields.filter((x) => ['pct', 'base', 'surcharge'].includes(x.group)).sort((a, b) => (a.group === 'pct' ? -1 : b.group === 'pct' ? 1 : 0));
  const money = (key, label, get) => ({ key, label, num: true, get });
  const cv = (x) => money(`f:${x.key}`, x.label, (t) => n(t.costs?.[x.key]));
  const cols = [
    { key: 'company', label: 'Công ty', get: (t) => t.company || '' },
    { key: 'date', label: 'Ngày vận chuyển', get: (t) => t.plannedDate || '' },
    { key: 'trip', label: 'Shipment', get: (t) => t.id },
    { key: 'pickup', label: 'Điểm nhận', get: (t) => pickupOf(t) },
    { key: 'dest', label: 'Điểm giao', cls: 'small', get: (t) => destOf(t, warehouses) },
    { key: 'route', label: 'Tuyến đường', cls: 'small', get: (t) => tripRoute(t, { warehouses }).text },
    { key: 'emptyReturn', label: 'Điểm hạ rỗng', get: (t) => t.costs?.emptyReturnName || '' },
    { key: 'carrier', label: 'Đơn vị vận tải', get: (t) => carrierCodeOf(t) },
    ...(can3PL ? [{ key: '3pl', label: '3PL', get: (t) => priv[t.id]?.threeplName || '' }] : []),
    { key: 'plate', label: 'Số xe', get: (t) => t.plate || '' },
    { key: 'tons', label: 'Số lượng (tấn)', num: true, tons: true, get: (t) => +(tripKg(t) / 1000).toFixed(3) },
    { key: 'itemsQty', label: 'Số lượng theo mã hàng', cls: 'small', get: (t) => tripItems(t).items },
    ...pre.map((x) => ({ ...cv(x), pct: x.group === 'pct' })),
    money('freightTotal', 'Cước vận chuyển', (t) => freightTotalOf(t.costs)),
    ...fields.filter((x) => x.group === 'chiho').map(cv),
    ...(hasChiho ? [money('chihoTotal', 'Tổng chi hộ', (t) => groupTotalOf(t.costs, fields, 'chiho'))] : []),
    { key: 'chihoInv', label: 'Hóa đơn chi hộ', cls: 'small', get: (t) => chihoInvLines(t.costs, fields).join('; ') },
    ...fields.filter((x) => x.group === 'boc').map(cv),
    ...fields.filter((x) => x.group === 'fee').map(cv),
    { key: 'otherReason', label: 'Lý do phí khác', cls: 'small', get: (t) => t.costs?.otherReason || '' },
    money('feeTotal', 'Tổng phí khác', (t) => groupTotalOf(t.costs, fields, 'fee')),
    money('total', 'Tổng chi phí', (t) => costTotal(t.costs)),
    money('rate', 'Cước theo bảng giá', (t) => suggestFreight(t, rates)?.amount ?? 0),
    { key: 'invoiceNo', label: 'Số HĐ cước', get: (t) => t.costs?.invoiceNo || '' },
    { key: 'invoiceDate', label: 'Ngày HĐ', get: (t) => t.costs?.invoiceDate || '' },
    { key: 'note', label: 'Ghi chú', get: (t) => t.costs?.note || '' },
    { key: 'status', label: 'Trạng thái', get: (t) => (t.costs ? COST[t.costStatus || '']?.[0] : 'Chưa nhập') },
  ];
  // Mỗi người tự chọn cột, kéo thứ tự (kéo tiêu đề hoặc ⚙ Cột hiển thị)
  const [hidden, setHidden] = usePref('costs:hidden', ['rate', 'feeTotal', 'emptyReturn', 'itemsQty']);
  const [order, setOrder] = usePref('costs:cols', []);
  const ordered = orderCols(cols, order);
  const keys = ordered.map((x) => x.key);
  const shown = ordered.filter((x) => !hidden.includes(x.key));
  const cell = (x, t) => { const v = x.get(t); return x.num ? (x.tons ? t3(v * 1000) : v ? (x.pct ? v : vnd(v)) : '') : v; };
  const excel = () => exportSheets(`Chi_phi_van_chuyen_${f.from}_${f.to}`, {
    'Chi tiết chuyến': done.map((t) => Object.fromEntries(shown.map((x) => [x.label, x.get(t)]))),
    'Tổng theo đơn vị': sum.map((x) => ({ 'Đơn vị vận tải': x.carrier, 'Số chuyến': x.trips, 'Số tấn': +(x.kg / 1000).toFixed(3), 'Cước vận chuyển': x.freightTotal, 'Bốc xếp + phí khác': x.fees, ...(hasChiho ? { 'Chi hộ': x.chiho } : {}), 'Tổng chi phí': x.total, 'Chuyến chưa nhập chi phí': x.missing, 'Chuyến kế toán đã chốt': x.approved })),
  });
  const carriers = [...new Map(trips.map((t) => [t.carrier, t.carrierName])).entries()];
  return (
    <div>
      <div className="filters">
        <label>Từ <input type="date" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} /></label>
        <label>Đến <input type="date" value={f.to} onChange={(e) => setF((x) => ({ ...x, to: e.target.value }))} /></label>
        <Select value={f.company} onChange={(e) => setF((x) => ({ ...x, company: e.target.value }))}><option value="">Mọi công ty</option>{companies.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</Select>
        {!isCarrier && <Select value={f.carrier} onChange={(e) => setF((x) => ({ ...x, carrier: e.target.value }))}><option value="">Mọi đơn vị vận tải</option>{carriers.map(([k, v]) => <option key={k} value={k}>{k} – {v}</option>)}</Select>}
        <Select value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}><option value="">Mọi trạng thái</option><option value="missing">Chưa nhập</option><option value="entered">Đã nhập, chờ chốt</option><option value="approved">Kế toán đã chốt</option></Select>
        <ColumnPicker cols={cols.map((x) => ({ key: x.key, label: x.label }))} hidden={hidden} setHidden={setHidden} order={order} setOrder={setOrder} />
        <button className="btn" onClick={excel} disabled={!done.length}>⬇ Excel</button>
        {isAdmin && <button className="btn" onClick={() => setCfg(true)}>⚙ Cấu hình khoản chi phí</button>}
      </div>
      <p className="small">Chỉ tính chuyến đã giao xong. Cước vận chuyển = Đơn giá × (1 + % hỗ trợ dầu) + Phụ thu vé + Phụ thu hạ rỗng xa và BOT + Neo xe. Tổng chi phí = Cước vận chuyển + chi hộ + bốc xếp + phí khác. Bấm 💰 để nhập. Kéo tiêu đề cột để đổi thứ tự.</p>
      <div className="table-wrap" style={{ marginBottom: 12 }}>
        {!sum.length ? <Empty text="Chưa có chuyến giao xong trong khoảng này." /> : (
          <table>
            <thead><tr>{!isCarrier && <th>Đơn vị vận tải</th>}<th className="num">Chuyến</th><th className="num">Tấn</th><th className="num">Cước vận chuyển</th><th className="num">Bốc xếp + phí khác</th>{hasChiho && <th className="num">Chi hộ</th>}<th className="num">Tổng chi phí (đ)</th><th className="num">Chưa nhập</th><th className="num">Đã chốt</th></tr></thead>
            <tbody>{sum.map((x) => (
              <tr key={x.carrier}>{!isCarrier && <td title={x.name || ''}><b>{x.carrier}</b></td>}<td className="num">{x.trips}</td><td className="num">{t3(x.kg)}</td><td className="num">{vnd(x.freightTotal)}</td><td className="num">{vnd(x.fees)}</td>{hasChiho && <td className="num">{vnd(x.chiho)}</td>}
                <td className="num"><b>{vnd(x.total)}</b></td><td className="num">{x.missing || ''}</td><td className="num">{x.approved}</td></tr>))}</tbody>
          </table>
        )}
      </div>
      {done.length > 0 && <div className="table-wrap"><table className="cost-detail">
        <thead><tr><th></th>{shown.map((x) => <th key={x.key} className={x.num ? 'num' : ''} {...dragHeadProps(x.key, keys, setOrder)}>{x.label}</th>)}</tr></thead>
        <tbody>{done.map((t) => <tr key={t.id}><td><button className="btn sm" onClick={() => setCost(t)}>💰</button></td>
          {shown.map((x) => <td key={x.key} className={x.num ? 'num' : x.cls || ''}>{cell(x, t)}</td>)}</tr>)}</tbody>
      </table></div>}
      {cost && <CostModal t={trips.find((x) => x.id === cost.id) || cost} onClose={() => setCost(null)} />}
      {cfg && <CostFieldsModal onClose={() => setCfg(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Điều phối tạo tài khoản cho tài xế của đơn vị mình (tài xế đăng nhập bằng email này)
function DriverAccounts() {
  const { isAdmin, myCarrier, email, can3PL } = useApp();
  const carriers = useCollection('carriers').rows;
  const threepl = useCollection(can3PL ? 'threepl' : '').rows;
  const [rows, setRows] = useState([]);
  const [f, setF] = useState({ email: '', name: '', idCard: '', phone: '', carrier: myCarrier, role: isAdmin ? 'van_tai' : 'tai_xe', threepl: '' });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  // Quản trị: tạo cả tài khoản điều phối của đơn vị vận tải (VD GHA); điều phối tạo tài xế / 3PL của đơn vị mình
  const roles = [...(isAdmin ? [['van_tai', 'Điều phối vận tải (VD GHA)']] : []), ['tai_xe', 'Tài xế'], ...(can3PL ? [['tpl', '3PL (thầu phụ GHA)']] : [])];
  useEffect(() => onSnapshot(query(collection(db, 'users'), where('role', 'in', roles.map((x) => x[0]))),
    (s) => setRows(s.docs.map((d) => d.data()).filter((u) => isAdmin || u.carrier === myCarrier)), (e) => setErr(e.message)), [isAdmin, myCarrier, can3PL]); // eslint-disable-line react-hooks/exhaustive-deps
  const tpl = f.role === 'tpl';
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const save = async (e) => {
    e.preventDefault(); setErr(''); setMsg('');
    const em = f.email.trim().toLowerCase();
    if (!em.includes('@') || !f.name.trim() || !f.carrier) return setErr('Nhập email, họ tên và đơn vị vận tải.');
    if (tpl && !f.threepl) return setErr('Chọn 3PL cho tài khoản 3PL.');
    const at = nowISO();
    try {
      await setDoc(doc(db, 'users', em), { email: em, name: f.name.trim(), role: f.role, ...(tpl ? { threepl: f.threepl } : {}), carrier: f.carrier, idCard: f.idCard.trim(), phone: f.phone.trim(), warehouses: [], active: true, updatedAt: at, updatedBy: email }, { merge: true });
      if (f.role === 'tai_xe' && f.idCard.trim()) await setDoc(doc(db, 'drivers', f.idCard.trim()), { idCard: f.idCard.trim(), name: f.name.trim(), phone: f.phone.trim(), carrier: f.carrier, loginEmail: em, updatedAt: at, updatedBy: email }, { merge: true });
      setMsg(`Đã tạo tài khoản ${em}. Người này mở app, đăng nhập bằng Google hoặc tạo mật khẩu với email này.`);
      setF({ email: '', name: '', idCard: '', phone: '', carrier: myCarrier, role: f.role, threepl: '' });
    } catch (e2) { setErr(e2.code === 'permission-denied' ? 'Không có quyền tạo tài khoản (email này có thể đang là tài khoản vai trò khác).' : e2.message); }
  };
  const toggle = async (u) => {
    try { await updateDoc(doc(db, 'users', u.email), { active: u.active === false, updatedAt: nowISO(), updatedBy: email }); } catch (e) { setErr(e.message); }
  };
  return (
    <div>
      <DriverLinkBox />
      <form className="card" onSubmit={save} style={{ marginBottom: 12 }}>
        <div className="section-head">Tạo tài khoản đăng nhập: {roles.map((x) => x[1]).join(', ')} (tài xế không bắt buộc: dùng link ở trên)</div>
        <div className="form-grid">
          {roles.length > 1 && <label className="field"><span>Loại tài khoản</span><Select value={f.role} onChange={(e) => set('role', e.target.value)}>{roles.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></label>}
          {tpl && <label className="field"><span>3PL *</span><WithAdd cat="threepl" onAdded={(id) => set('threepl', id)}><Select value={f.threepl} onChange={(e) => set('threepl', e.target.value)}><option value="">--</option>{threepl.map((x) => <option key={x.code} value={x.code}>{x.code} – {x.name}</option>)}</Select></WithAdd></label>}
          <label className="field"><span>Email đăng nhập *</span><input value={f.email} onChange={(e) => set('email', e.target.value)} /></label>
          <label className="field"><span>Họ tên *</span><input value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label className="field"><span>CCCD (không bắt buộc)</span><input value={f.idCard} onChange={(e) => set('idCard', e.target.value)} /></label>
          <label className="field"><span>Điện thoại</span><input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></label>
          {isAdmin && <label className="field"><span>Đơn vị vận tải *</span><WithAdd cat="carriers" onAdded={(id) => set('carrier', id)}><Select value={f.carrier} onChange={(e) => set('carrier', e.target.value)}><option value="">--</option>{carriers.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select></WithAdd></label>}
        </div>
        {msg && <div className="ok-box">{msg}</div>}
        <ErrorBox error={err} />
        <div className="form-actions"><button className="btn primary">Lưu tài khoản</button></div>
      </form>
      <div className="table-wrap">
        {!rows.length ? <Empty text="Chưa có tài khoản nào." /> : (
          <table><thead><tr><th>Email</th><th>Họ tên</th><th>CCCD</th><th>Điện thoại</th>{isAdmin && <th>Đơn vị</th>}<th>Trạng thái</th><th></th></tr></thead>
            <tbody>{rows.map((u) => <tr key={u.email}><td>{u.email}{u.role === 'tpl' ? <div className="small">3PL {u.threepl}</div> : u.role === 'van_tai' ? <div className="small">Điều phối vận tải</div> : null}</td><td>{u.name}</td><td>{u.idCard}</td><td>{u.phone}</td>{isAdmin && <td>{u.carrier}</td>}
              <td>{u.active === false ? <span className="badge red">Đã khóa</span> : <span className="badge green">Hoạt động</span>}</td>
              <td><button className="btn sm" onClick={() => toggle(u)}>{u.active === false ? 'Mở khóa' : 'Khóa'}</button></td></tr>)}</tbody></table>
        )}
      </div>
    </div>
  );
}

// ✔ Chờ điều phối hoàn thành (LE 17/12/2026): tài xế không dùng app (GHA dùng app riêng, đơn vị khác không dùng app).
// Điều phối tick nhiều chuyến rồi hoàn thành một lần, không cần ảnh. Xe nội bộ vẫn phải để tài xế làm từng bước.
// Đức Hòa: xe xuất ra cổng xong mới vào danh sách; xe nhập về Đức Hòa do thủ kho Nhập xong là hoàn thành (không có ở đây).
function FinishQueue({ trips }) {
  const { role, isAdmin, hasRole, email, name } = useApp();
  const isCarrier = role === 'van_tai';
  const isTpl = role === 'tpl';
  const carriers = useCollection('carriers').rows;
  const carOf = (t) => carriers.find((c) => c.code === t.carrier) || { code: t.carrier, kind: t.carrierKind };
  const canDo = (t) => (isAdmin || (isCarrier && t.carrier) || isTpl || hasRole('ke_toan')) && canProxySteps(carOf(t));
  const [q, setQ] = useState('');
  const [carrier, setCarrier] = useState('');
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const all = trips.filter((t) => !['completed', 'cancelled'].includes(t.status) && finishable(t) && canDo(t));
  const list = all.filter((t) => (!carrier || t.carrier === carrier)
    && (!q || [t.id, t.plate, t.driverName, t.warehouse, t.contNo, ...(t.orderIds || []), ...(t.lines || []).flatMap((l) => [l.orderId, l.partyName, l.item, l.shipCode])]
      .join(' ').toLowerCase().includes(q.toLowerCase())));
  const picked = list.filter((t) => pick[t.id]);
  const allOn = list.length > 0 && picked.length === list.length;
  const doneNote = (t) => (t.status === 'waiting_delivery' ? (t.gateExitTime ? `ra cổng ${fmtTime(t.gateExitTime)}` : 'đang giao hàng') : t.pickup ? `lấy ở ${t.pickupName || t.pickup}` : 'kho không bảo vệ');
  const run = async () => {
    if (!picked.length) return;
    if (!window.confirm(`Hoàn thành ${picked.length} chuyến?\n${picked.map((t) => `${t.id} (xe ${t.plate})`).join('\n')}\n\nKhông cần ảnh: ảnh biên bản tài xế gửi qua Zalo.`)) return;
    setBusy(true); setErr(''); setOk('');
    const done = []; const fail = [];
    for (const t of picked) {
      try { await finishTrip(t, { email, name }); done.push(t.id); } catch (e) { fail.push(`${t.id}: ${e.code === 'permission-denied' ? 'không có quyền' : e.message}`); }
    }
    setPick({}); setBusy(false);
    if (done.length) setOk(`Đã hoàn thành ${done.length} chuyến: ${done.join(', ')}.`);
    if (fail.length) setErr(`Chưa hoàn thành được: ${fail.join('; ')}`);
  };
  const shown = carriers.filter((c) => all.some((t) => t.carrier === c.code));
  return (
    <div>
      <p className="hint">Chuyến tài xế không bấm trên app: xe đã ra cổng Đức Hòa đang đi giao, hoặc lấy ở cảng / kho không bảo vệ. Tick các chuyến đã giao xong rồi bấm <b>✔ Hoàn thành</b> (không cần ảnh). Xe nội bộ vẫn do tài xế bấm từng bước; xe nhập về Đức Hòa do thủ kho bấm Nhập xong.</p>
      <div className="filters">
        <input type="search" placeholder="Tìm chuyến, xe, tài xế, đơn, khách, cont…" value={q} onChange={(e) => setQ(e.target.value)} />
        {!isCarrier && !isTpl && <Select value={carrier} onChange={(e) => setCarrier(e.target.value)}><option value="">Mọi đơn vị vận tải</option>{shown.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select>}
        <button className="btn primary" disabled={!picked.length || busy} onClick={run}>{busy ? 'Đang hoàn thành…' : `✔ Hoàn thành${picked.length ? ` (${picked.length})` : ''}`}</button>
      </div>
      {ok && <div className="ok-box" style={{ marginBottom: 10 }}>{ok}</div>}
      <ErrorBox error={err} />
      {!list.length ? <Empty text="Không có chuyến nào chờ hoàn thành." /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th><input type="checkbox" checked={allOn} onChange={() => setPick(allOn ? {} : Object.fromEntries(list.map((t) => [t.id, true])))} title="Chọn tất cả" /></th>
              <th>Shipment</th><th>Ngày đi</th><th>Xe · tài xế</th>{!isCarrier && !isTpl && <th>Vận tải</th>}<th>Kho / điểm nhận</th><th>Giao đến · hàng</th><th className="num">Tấn</th><th>Tình trạng</th></tr></thead>
            <tbody>{list.map((t) => (
              <tr key={t.id}>
                <td><input type="checkbox" checked={!!pick[t.id]} onChange={() => setPick((m) => ({ ...m, [t.id]: !m[t.id] }))} /></td>
                <td className="mono">{t.id}{t.contNo ? <div className="small mono cont-no">{t.contNo}</div> : null}</td>
                <td className="nowrap">{fmtDate(t.plannedDate)}</td>
                <td><b>{t.plate}</b>{t.driverName ? <div className="small">{t.driverName}{t.driverPhone ? ` · ${t.driverPhone}` : ''}</div> : null}</td>
                {!isCarrier && !isTpl && <td title={t.carrierName || ''}>{carrierCodeOf(t)}</td>}
                <td>{t.warehouse}{t.pickup ? <div className="small">⚓ {t.pickupName || t.pickup}</div> : null}</td>
                <td className="small">{[...new Set((t.lines || []).map((l) => l.partyName || l.shipCode || ''))].filter(Boolean).join(', ')}<div>{(t.lines || []).map((l) => `${l.orderId ? `${l.orderId} ` : ''}${l.item}`).join('; ')}</div></td>
                <td className="num">{t3(tripKg(t))}</td>
                <td><span className={'badge ' + (STATUS_META[t.status]?.tone || '')}>{STATUS_META[t.status]?.label}</span><div className="small">{doneNote(t)}</div></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
