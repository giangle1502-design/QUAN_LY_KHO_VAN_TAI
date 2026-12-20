import Select from '../../../components/Select';
import { useState } from 'react';
import { deleteDoc, doc } from 'firebase/firestore';
import { db } from '../firebase';
import { DT24, T24 } from '../components/Time24';
import { useApp } from '../context/AppContext';
import { SUPER_ADMINS } from '../firebase';
import { roleLabel } from '../lib/roles';
import { useBookings, useFleetConfig, useLeaves, useVehicles } from '../lib/pending';
import { addRecord, patchRecord } from '../lib/data';
import { arrayUnion } from 'firebase/firestore';
import { autoSteps, logItem, BOOKING_HOLD, buildSteps, canAct, directorTripSteps, firstLog, OPEN, overlaps, resubmit, rider, stepWho, vehicleConflicts, watchersOf } from '../lib/flow';
import { fmtDate, fmtDT, fmtInt, norm, num, nowLocal, today } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import Approval from '../components/Approval';
import { CustomInputs, customCols, SelectAdd, showValue, useFieldDefs } from '../components/Fields';
import { Empty, ErrorBox, Field, Modal, StatusBadge, Tabs } from '../components/ui';
import DataTable, { fieldColumns } from '../components/DataTable';
import { CostLines, createPayment, itemsTotal } from './Payments';
import { moneyToWords } from '../lib/money';
import { notify } from '../lib/notify';
import NumInput from '../../../components/NumInput';

// ===== Đề nghị công tác (gồm yêu cầu xe công ty và tài xế) =====
// Dữ liệu vẫn lưu ở collection vehicleBookings để giữ lịch xe & dữ liệu cũ.
export const TRANSPORTS = ['Xe công ty', 'Thuê xe ngoài', 'Xe cá nhân', 'Taxi / Grab', 'Xe khách', 'Máy bay', 'Tàu hỏa'];
const usesCar = (d) => !!d.vehicleId || d.transport === 'Xe công ty' || (!d.transport && !!d.plate);
export const travelersOf = (d) => [...new Set([d.forDirector ? d.directorEmail : d.ownerEmail, ...(d.travelers || []), d.driverEmail].filter(Boolean))];
const tripEnd = (d) => d.actualEnd || d.end;

// Tài xế bận: đã được phân cho chuyến khác trùng giờ
export function driverConflicts(trips, driverEmail, start, end, exceptId) {
  if (!driverEmail) return [];
  return trips.filter((b) => b.id !== exceptId && BOOKING_HOLD.includes(b.status) && b.driverEmail === driverEmail && overlaps(start, end, b.start, b.end));
}

export default function Bookings() {
  const { email, roles, can, empName, canFleet } = useApp();
  const { data, error } = useBookings();
  const { data: vehicles } = useVehicles();
  const cf = useFieldDefs('bookings');
  const [tab, setTab] = useState('mine');
  const [q, setQ] = useState('');
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);
  const [finish, setFinish] = useState(null);
  const todo = data.filter((d) => canAct(d, email, roles));
  const mine = data.filter((d) => d.ownerEmail === email || travelersOf(d).includes(email));
  const driving = data.filter((d) => d.driverEmail === email && d.status !== 'Đã hủy');
  const base = tab === 'mine' ? mine : tab === 'todo' ? todo : tab === 'drive' ? driving : data;
  const rows = base.filter((d) => !q || norm(`${d.ownerName} ${d.directorName || ''} ${(d.travelerNames || []).join(' ')} ${d.plate} ${d.driverName} ${d.fromPlace} ${d.toPlace} ${d.purpose} ${d.customer}`).includes(norm(q)))
    .sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const viewing = view && data.find((d) => d.id === view);
  // Có tài xế: chỉ tài xế xác nhận trả xe (giờ trả dùng tính tăng ca). Tự lái / phương tiện khác: người đề nghị hoặc Hành chính.
  const canFinish = (d) => d.status === 'Đã duyệt' && (d.driverEmail ? d.driverEmail === email : (d.ownerEmail === email || canFleet));
  const isAdmin = roles.has('admin') || SUPER_ADMINS.includes(email);
  const del = async (d) => { if (!window.confirm(`Xóa hẳn đề nghị công tác ${fmtDT(d.start)} → ${d.toPlace}? (dùng để xóa dữ liệu thử, không khôi phục được)`)) return; try { await deleteDoc(doc(db, 'vehicleBookings', d.id)); } catch (e) { window.alert(e.message); } };

  const doExport = () => exportSheets(`DeNghiCongTac_${today()}`, {
    'Đề nghị công tác': rows.map((d) => ({
      'Người đề nghị': rider(d), 'Người đi cùng': (d.travelerNames || []).join(', '), 'Công ty': d.company, 'Đi từ': fmtDT(d.start), 'Về dự kiến': fmtDT(d.end),
      'Nơi đi': d.fromPlace, 'Nơi công tác': d.toPlace, 'Khách hàng / đối tác': d.customer || '', 'Mục đích': d.purpose,
      'Phương tiện': d.transport || (d.plate ? 'Xe công ty' : ''), Xe: d.plate || '', 'Tài xế': d.driverName || (d.needDriver ? 'Chờ phân công' : usesCar(d) ? 'Tự lái' : ''),
      'Chi phí dự kiến': d.estCost || '', 'Đề nghị tạm ứng': d.advance || '',
      'Về thực tế': fmtDT(d.actualEnd), 'Km': d.kmEnd ? d.kmEnd - d.kmStart : '', 'Trạng thái': d.status, ...customCols(cf, d, empName),
    })),
  });

  return (
    <>
      <div className="page-head">
        <h1>🧳 Đề nghị công tác</h1>
        <div className="actions">
          <button className="btn primary" onClick={() => setForm({})}>+ Đề nghị công tác</button>
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['mine', 'Của tôi'], ['todo', 'Chờ tôi duyệt', todo.length], ...(driving.length || roles.has('tai_xe') ? [['drive', 'Chuyến tôi lái', driving.filter((d) => d.status === 'Đã duyệt').length]] : []), ['all', 'Tất cả']]} />
      <ErrorBox error={error} />
      <div className="filters"><input placeholder="Tìm người đi, nơi công tác, biển số, tài xế…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <DataTable id="trips" rows={rows} exportName={`DeNghiCongTac_${today()}`} empty={tab === 'todo' ? 'Không có đề nghị nào chờ bạn duyệt' : 'Chưa có đề nghị công tác'}
        columns={[
          { key: 'who', label: 'Người đi', value: (d) => rider(d), render: (d) => <>{d.forDirector ? <b>🚩 {rider(d)}</b> : <b>{d.ownerName}</b>}{(d.travelerNames || []).length > 0 && <div className="small">+ {d.travelerNames.join(', ')}</div>}<div className="small">{d.forDirector ? `Tài xế ${d.ownerName} đặt` : d.company}</div></> },
          { key: 'with', label: 'Người đi cùng', hidden: true, value: (d) => (d.travelerNames || []).join(', ') },
          { key: 'start', label: 'Đi', nowrap: true, value: (d) => fmtDT(d.start), sort: (d) => d.start, render: (d) => <>{fmtDT(d.start)}<div className="small">→ {fmtDT(tripEnd(d))}</div></> },
          { key: 'end', label: 'Về', nowrap: true, hidden: true, value: (d) => fmtDT(tripEnd(d)), sort: (d) => tripEnd(d) },
          { key: 'to', label: 'Nơi công tác', value: (d) => d.toPlace, render: (d) => <>{d.fromPlace} → <b>{d.toPlace}</b>{d.customer && <div className="small">KH: {d.customer}</div>}</> },
          { key: 'customer', label: 'Khách hàng / đối tác', hidden: true, value: (d) => d.customer || '' },
          { key: 'purpose', label: 'Mục đích', value: (d) => d.purpose || '', render: (d) => <span className="small">{d.purpose}</span> },
          { key: 'transport', label: 'Phương tiện', nowrap: true, value: (d) => (d.transport === 'Thuê xe ngoài' ? `Thuê xe ngoài ${d.rentalVendor || ''}` : usesCar(d) ? `Xe ${d.plate}` : d.transport || ''),
            render: (d) => (d.transport === 'Thuê xe ngoài' ? <><b>🚐 Thuê xe ngoài</b><div className="small">{d.rentalVendor}</div></> : usesCar(d) ? <><b>🚗 {d.plate}</b><div className="small">{d.driverName ? `Tài xế: ${d.driverName}` : d.needDriver ? <span className="badge amber">Chờ phân tài xế</span> : 'Tự lái'}</div></> : (d.transport || '—')) },
          { key: 'driver', label: 'Tài xế', hidden: true, value: (d) => d.driverName || (d.needDriver ? 'Chờ phân công' : '') },
          { key: 'est', label: 'Chi phí dự kiến', num: true, hidden: true, value: (d) => d.estCost || 0, render: (d) => (d.estCost ? fmtInt(d.estCost) : '') },
          { key: 'adv', label: 'Tạm ứng', num: true, hidden: true, value: (d) => d.advance || 0, render: (d) => (d.advance ? fmtInt(d.advance) : '') },
          { key: 'cost', label: 'Chi phí thực tế', num: true, hidden: true, value: (d) => d.actualCost || 0, render: (d) => (d.actualCost ? fmtInt(d.actualCost) : '') },
          { key: 'km', label: 'Km', num: true, hidden: true, value: (d) => (d.kmEnd ? d.kmEnd - d.kmStart : ''), render: (d) => (d.kmEnd ? fmtInt(d.kmEnd - d.kmStart) : '') },
          { key: 'status', label: 'Trạng thái', value: (d) => d.status, render: (d) => <><StatusBadge s={d.status} />{OPEN.includes(d.status) && <div className="small">{stepWho(d.steps?.[d.currentStep], empName)}</div>}{d.late && <div><span className="badge red">về trễ</span></div>}{d.paymentCode && <div className="small">💳 {d.paymentCode}</div>}</> },
          ...fieldColumns(cf, empName),
        ]}
        actions={(d) => <>
          {canAct(d, email, roles) ? <button className="btn sm primary" onClick={() => setView(d.id)}>Duyệt</button> : <button className="btn sm" onClick={() => setView(d.id)}>Xem</button>}
          {d.ownerEmail === email && d.status === 'Chờ bổ sung' && <>{' '}<button className="btn sm primary" onClick={() => setForm(d)}>Sửa & gửi lại</button></>}
          {d.ownerEmail === email && ['Chờ duyệt', 'Đang duyệt', 'Đã duyệt'].includes(d.status) && <>{' '}<button className="btn sm" title="Sửa xe, giờ, nơi đến… nếu chọn sai — đặt xe công ty vẫn giữ trạng thái Đã duyệt" onClick={() => setForm(d)}>✏️ Sửa</button></>}
          {canFinish(d) && <>{' '}<button className={'btn sm' + (String(d.end) < nowLocal() ? ' primary' : '')} onClick={() => setFinish(d)}>{usesCar(d) ? 'Về – trả xe' : 'Hoàn thành'}</button></>}
          {d.status === 'Đã duyệt' && d.driverEmail && d.driverEmail !== email && String(d.end) < nowLocal() && (d.ownerEmail === email || canFleet) && <div className="small">⏳ chờ tài xế {d.driverName} xác nhận trả xe</div>}
          {isAdmin && <>{' '}<button className="btn sm danger" title="Xóa hẳn (dữ liệu thử)" onClick={() => del(d)}>🗑</button></>}
        </>} />
      {form && <BookingForm initial={form} bookings={data} vehicles={vehicles} onClose={() => setForm(null)} />}
      {finish && <FinishModal d={finish} onClose={() => setFinish(null)} />}
      {viewing && <TripDetail d={viewing} trips={data} cf={cf} onClose={() => setView(null)} />}
    </>
  );
}

function TripDetail({ d, trips, cf, onClose }) {
  const { empName, canFleet, employees, profile } = useApp();
  const [drv, setDrv] = useState('');
  const [err, setErr] = useState('');
  const drivers = employees.filter((e) => (e.roles || []).includes('tai_xe') && e.status !== 'Đã nghỉ việc');
  const assign = async () => {
    const c = driverConflicts(trips, drv, d.start, d.end, d.id);
    if (c.length) return setErr(`Tài xế đã có chuyến: ${c.map((b) => `${rider(b)} ${fmtDT(b.start)} → ${fmtDT(b.end)}`).join('; ')}`);
    try { await patchRecord('vehicleBookings', d.id, { driverEmail: drv, driverName: empName(drv), driverMode: 'Có tài xế' }, profile); setDrv(''); } catch (e) { setErr(e.message); }
  };
  return (
    <Modal title={`Đề nghị công tác · ${rider(d)}`} onClose={onClose}>
      <div className="detail-grid">
        <div><span>Người đi</span>{rider(d)}{(d.travelerNames || []).length > 0 && `, ${d.travelerNames.join(', ')}`}</div>
        <div><span>Thời gian</span>{fmtDT(d.start)} → {fmtDT(d.end)}</div>
        <div><span>Nơi đi → Nơi công tác</span>{d.fromPlace} → {d.toPlace}</div>
        {d.customer && <div><span>Khách hàng / đối tác</span>{d.customer}</div>}
        <div><span>Phương tiện</span>{usesCar(d) ? `Xe công ty ${d.plate}${d.vehicleName ? ` (${d.vehicleName})` : ''}` : d.transport || '—'}</div>
        {usesCar(d) && <div><span>Tài xế</span>{d.driverName || (d.needDriver ? 'Chờ phân công' : 'Tự lái')}</div>}
        {(d.estCost || d.advance) ? <div><span>Chi phí dự kiến · Tạm ứng</span>{fmtInt(d.estCost)} · {fmtInt(d.advance)}</div> : null}
        <div className="full"><span>Mục đích</span>{d.purpose}</div>
        {cf.map((f) => <div key={f.key}><span>{f.label}</span>{showValue(f, d.custom?.[f.key], empName) || '—'}</div>)}
        {d.transport === 'Thuê xe ngoài' && <div><span>Thuê xe ngoài</span>{d.rentalVendor || '—'}</div>}
        {d.actualCost ? <div><span>Chi phí thực tế</span>{fmtInt(d.actualCost)}{d.paymentCode ? ` · Đề nghị thanh toán ${d.paymentCode}` : ''}</div> : null}
        {d.actualEnd && <div className="full"><span>Kết thúc</span>Về lúc {fmtDT(d.actualEnd)}{d.kmEnd ? ` · km ${fmtInt(d.kmStart)} → ${fmtInt(d.kmEnd)} (${fmtInt(d.kmEnd - d.kmStart)} km)` : ''}{d.tripNote && ` · ${d.tripNote}`}</div>}
      </div>
      {canFleet && usesCar(d) && d.needDriver && !d.driverEmail && BOOKING_HOLD.includes(d.status) && (
        <div className="inline-add" style={{ marginBottom: 12 }}>
          <Select value={drv} onChange={(e) => setDrv(e.target.value)}><option value="">-- Phân công tài xế --</option>
            {drivers.map((x) => { const c = driverConflicts(trips, x.email, d.start, d.end, d.id); return <option key={x.email} value={x.email} disabled={!!c.length}>{x.name}{c.length ? ' (bận)' : ''}</option>; })}</Select>
          <button className="btn primary sm" disabled={!drv} onClick={assign}>Phân công</button>
        </div>
      )}
      {err && <div className="error-box">{err}</div>}
      <Approval coll="vehicleBookings" d={d} onDone={onClose} />
    </Modal>
  );
}

function PeoplePicker({ value, onChange, exclude }) {
  const { employees } = useApp();
  const opts = employees.filter((e) => e.status !== 'Đã nghỉ việc' && !exclude.includes(e.email) && !value.includes(e.email));
  return (
    <div>
      <Select value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
        <option value="">+ Thêm người đi cùng…</option>
        {opts.map((e) => <option key={e.email} value={e.email}>{e.name}{e.company ? ` (${e.company})` : ''}</option>)}
      </Select>
      {value.length > 0 && <div className="tags" style={{ marginTop: 6 }}>{value.map((em) => <span key={em} className="tag">{employees.find((x) => x.email === em)?.name || em}<button type="button" onClick={() => onChange(value.filter((x) => x !== em))}>✕</button></span>)}</div>}
    </div>
  );
}

const moneyProps = (val, onChange) => ({ inputMode: 'numeric', value: val ? fmtInt(val) : '', placeholder: '0', onChange: (e) => onChange(num(e.target.value.replace(/[^\d,]/g, ''))) });

export function BookingForm({ initial, bookings, vehicles, onClose }) {
  const { email, me, profile, can, employees, perms, empName, roles, config } = useApp();
  const fleet = useFleetConfig();
  const { data: leaves } = useLeaves();
  const directors = employees.filter((x) => ((x.roles || []).includes('giam_doc') || SUPER_ADMINS.includes(x.email)) && x.status !== 'Đã nghỉ việc');
  const drivers = employees.filter((x) => (x.roles || []).includes('tai_xe') && x.status !== 'Đã nghỉ việc');
  const iAmBoss = can('noApprovalBooking');
  const canBookForBoss = can('bookForDirector') && !iAmBoss;
  const cf = useFieldDefs('bookings');
  // Sửa đề nghị đang chờ / đã duyệt (chọn sai xe, giờ…) — khác với "Sửa & gửi lại" khi bị trả về
  const isEdit = !!initial.id && initial.status !== 'Chờ bổ sung';
  const isDriverMe = roles.has('tai_xe');
  const isResubmit = !!initial.id && !isEdit;
  const [f, setF] = useState({
    start: `${today()}T08:00`, end: `${today()}T17:00`, fromPlace: 'Văn phòng công ty', toPlace: '', customer: '', purpose: '',
    travelers: [], transport: 'Xe công ty', vehicleId: '', needDriver: false, driverEmail: '', rentalVendor: '', estCost: 0, advance: 0, custom: {}, directorEmail: '',
    ...initial,
    ...(!initial.transport && (initial.vehicleId || initial.plate) ? { transport: 'Xe công ty', needDriver: initial.driverMode === 'Cần tài xế' || !!initial.driverEmail } : {}),
  });
  const forDirector = canBookForBoss && !!f.directorEmail;
  // Đặt xe công ty: không cần duyệt — ai đặt trước được xe. Phương tiện khác theo cài đặt ở Phân quyền.
  const autoMode = perms.bookingMode === 'auto' || f.transport === 'Xe công ty';
  const noApproval = !isResubmit && (autoMode || iAmBoss || forDirector);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const car = f.transport === 'Xe công ty';
  const usable = vehicles.filter((v) => (v.status || 'Hoạt động') === 'Hoạt động').sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
  const validTime = f.start && f.end && f.end > f.start;
  const busyOf = (v) => (validTime ? vehicleConflicts(bookings, v.id, f.start, f.end, initial.id) : []);
  const conflicts = car && f.vehicleId ? busyOf({ id: f.vehicleId }) : [];
  const freeCount = usable.filter((v) => !busyOf(v).length).length;
  const drvBusy = (em) => (validTime ? driverConflicts(bookings, em, f.start, f.end, initial.id) : []);
  const drvOnLeave = (em) => leaves.find((l) => l.ownerEmail === em && l.status === 'Đã duyệt' && l.from <= f.end.slice(0, 10) && l.to >= f.start.slice(0, 10));
  const leader = forDirector ? f.directorEmail : email;

  const submit = async (e) => {
    e.preventDefault();
    if (!validTime) return setErr('Thời gian về phải sau thời gian đi.');
    if (car && !f.vehicleId) return setErr('Chọn xe công ty, hoặc đổi phương tiện.');
    // Xe đã có người đặt trước: chỉ lấy được khi người đó đồng ý nhường (đã trao đổi trực tiếp)
    if (conflicts.length && !agreed) return setErr(`Xe ${vehicles.find((x) => x.id === f.vehicleId)?.plate || ''} đã được ${conflicts.map((b) => `${rider(b)} đặt ${fmtDT(b.start)} → ${fmtDT(b.end)}`).join('; ')}. Trao đổi với người đặt trước; nếu được đồng ý, tích ô "đồng ý nhường xe" rồi lưu. Hoặc chọn xe khác / đổi giờ.`);
    if (conflicts.some((b) => b.forDirector) && !iAmBoss) return setErr('Xe đang phục vụ chuyến của Giám đốc — không lấy được.');
    if (car && f.needDriver && f.driverEmail && drvBusy(f.driverEmail).length) return setErr(`Tài xế ${empName(f.driverEmail)} đã có chuyến trùng giờ. Chọn tài xế khác hoặc để Hành chính sắp xếp.`);
    const v = car ? vehicles.find((x) => x.id === f.vehicleId) : null;
    setBusy(true); setErr('');
    const travelers = f.travelers.filter((x) => x !== leader);
    const payload = {
      start: f.start, end: f.end, fromPlace: f.fromPlace.trim(), toPlace: f.toPlace.trim(), customer: (f.customer || '').trim(), purpose: f.purpose.trim(),
      travelers, travelerNames: travelers.map(empName), passengers: 1 + travelers.length + (car && f.needDriver ? 1 : 0),
      transport: f.transport,
      vehicleId: car ? f.vehicleId : '', plate: v?.plate || '', vehicleName: v ? [v.brand, v.model].filter(Boolean).join(' ') : '',
      driverStart: car && f.driverStart && f.driverStart < f.start ? f.driverStart : '',
      needDriver: car && !!f.needDriver, driverEmail: car && f.needDriver ? f.driverEmail : '', driverName: car && f.needDriver && f.driverEmail ? empName(f.driverEmail) : '',
      driverMode: !car ? '' : f.needDriver ? 'Có tài xế' : 'Tự lái',
      rentalVendor: f.transport === 'Thuê xe ngoài' ? (f.rentalVendor || '').trim() : '',
      estCost: num(f.estCost), advance: num(f.advance), custom: f.custom || {},
      forDirector, directorEmail: forDirector ? f.directorEmail : '', directorName: forDirector ? (directors.find((x) => x.email === f.directorEmail)?.name || '') : '',
    };
    if (forDirector && !payload.driverEmail && car) { payload.needDriver = true; payload.driverEmail = email; payload.driverName = profile.name; payload.driverMode = 'Có tài xế'; }
    try {
      const plate = v?.plate || '';
      if (conflicts.length && agreed) {
        for (const b of conflicts) {
          await patchRecord('vehicleBookings', b.id, { status: 'Đã hủy', cancelReason: `Nhường xe ${plate} cho ${profile.name} (đã thỏa thuận)`, yieldTo: email, yieldToName: profile.name, yieldAt: new Date().toISOString() }, profile);
          await notify([b.ownerEmail, b.driverEmail, ...(b.travelers || [])], { title: `Xe ${plate} đã chuyển cho ${profile.name}`,
            body: `Chuyến ${fmtDT(b.start)} → ${fmtDT(b.end)} (${b.toPlace || ''}) đã hủy theo thỏa thuận nhường xe. Cần đi thì đặt lại xe khác.`, link: '/nhan-su/dat-xe' }, profile);
        }
      }
      if (isEdit) {
        // Đặt xe công ty / không cần duyệt → vẫn "Đã duyệt"; đổi sang phương tiện cần duyệt → gửi duyệt lại
        const keepOk = autoMode || iAmBoss || forDirector;
        const upd = keepOk
          ? { status: 'Đã duyệt', ...(initial.status !== 'Đã duyệt' ? { steps: autoMode && !forDirector && !iAmBoss ? autoSteps(profile) : directorTripSteps(profile), currentStep: 0 } : {}) }
          : initial.status === 'Đã duyệt'
            ? (() => { const steps = buildSteps(perms.flows.booking, { ...me, email }, { employees, superAdmins: SUPER_ADMINS, roleLabel }); return { status: 'Chờ duyệt', steps, currentStep: 0, watchers: watchersOf(email, steps) }; })()
            : {};
        const what = [initial.plate !== payload.plate && `xe ${initial.plate || '—'} → ${payload.plate || '—'}`, (initial.start !== payload.start || initial.end !== payload.end) && `giờ ${fmtDT(payload.start)} → ${fmtDT(payload.end)}`,
          initial.toPlace !== payload.toPlace && `nơi đến ${payload.toPlace}`, initial.transport !== payload.transport && `phương tiện ${payload.transport}`, initial.driverEmail !== payload.driverEmail && `tài xế ${payload.driverName || 'tự lái'}`].filter(Boolean).join(', ');
        await patchRecord('vehicleBookings', initial.id, { ...payload, ...upd, history: arrayUnion(logItem(profile, 'Sửa đề nghị', what || 'Sửa thông tin')) }, profile);
        if (what) await notify([initial.driverEmail, payload.driverEmail, ...(initial.travelers || []), ...travelers], { title: `${profile.name} sửa chuyến công tác ${fmtDT(payload.start)}`, body: what, link: '/nhan-su/dat-xe' }, profile).catch(() => {});
      } else if (isResubmit) await resubmit('vehicleBookings', initial, payload, 'Đã sửa', profile);
      else {
        let steps = noApproval ? (autoMode && !forDirector && !iAmBoss ? autoSteps(profile) : directorTripSteps(profile)) : buildSteps(perms.flows.booking, { ...me, email }, { employees, superAdmins: SUPER_ADMINS, roleLabel });
        if (!noApproval && fleet.approverEmails?.length) steps = steps.map((st, i) => (i === 0 ? { ...st, approvers: [...new Set([...st.approvers, ...fleet.approverEmails.filter((x) => x !== email)])] } : st));
        await addRecord('vehicleBookings', {
          ...payload, ownerEmail: email, ownerName: profile.name, company: me?.company || '',
          steps, currentStep: 0, status: noApproval ? 'Đã duyệt' : 'Chờ duyệt', round: 1, watchers: watchersOf(email, steps), history: firstLog(profile),
        }, profile);
      }
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };

  return (
    <Modal title={isEdit ? `Sửa đề nghị công tác${initial.status === 'Đã duyệt' ? ' (đã duyệt)' : ''}` : isResubmit ? 'Sửa & gửi lại đề nghị công tác' : 'Đề nghị công tác'} onClose={onClose} wide>
        {isEdit && <div className="ok-box" style={{ marginBottom: 10 }}>Sửa lại nếu chọn sai xe, giờ, nơi đến… Đặt xe công ty sau khi sửa vẫn <b>Đã duyệt</b> (không cần duyệt lại); tài xế và người đi cùng nhận thông báo thay đổi.</div>}
      <form onSubmit={submit}>
        {isResubmit && initial.returnNote && <div className="warn-box">Người duyệt yêu cầu: {initial.returnNote}</div>}
        {canBookForBoss && !isResubmit && (
          <div className="boss-trip">
            <label><input type="checkbox" checked={!!f.directorEmail} onChange={(e) => setF({ ...f, directorEmail: e.target.checked ? (directors[0]?.email || '') : '', transport: 'Xe công ty', needDriver: e.target.checked, driverEmail: e.target.checked ? email : '' })} /> <b>🚩 Chuyến công tác của Giám đốc</b> — tôi lái, không cần duyệt</label>
            {!directors.length && <span className="small">Chưa có ai mang vai trò Giám đốc trong danh mục Nhân viên.</span>}
            {f.directorEmail && directors.length > 1 && <Select value={f.directorEmail} onChange={(e) => setF({ ...f, directorEmail: e.target.value })}>{directors.map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}</Select>}
          </div>
        )}
        {noApproval && <div className="ok-box" style={{ marginBottom: 10 }}>{autoMode && !forDirector && !iAmBoss ? 'Không cần phê duyệt: lưu là xác nhận ngay, xe/tài xế được giữ. Nhớ bấm "Về – trả xe" khi về để xe trống lại.' : iAmBoss ? 'Giám đốc: được xác nhận ngay, không cần duyệt.' : 'Chuyến của Giám đốc: xe được giữ ngay sau khi lưu, không cần duyệt.'}</div>}

        <h4 className="section-title">1. Thông tin chuyến công tác</h4>
        <div className="form-grid">
          <Field label="Thời gian đi" required><DT24 value={f.start} onChange={(x) => setF({ ...f, start: x })} /></Field>
          <Field label="Thời gian về (dự kiến)" required><DT24 value={f.end} min={f.start} onChange={(x) => setF({ ...f, end: x })} /></Field>
          <Field label="Nơi đi" required><input value={f.fromPlace} onChange={set('fromPlace')} required /></Field>
          <Field label="Nơi công tác" required><input value={f.toPlace} onChange={set('toPlace')} required placeholder="VD: KCN VSIP 1, Bình Dương" /></Field>
          <Field label="Khách hàng / đối tác"><input value={f.customer} onChange={set('customer')} /></Field>
          <Field label="Người đi cùng" full><PeoplePicker value={f.travelers || []} onChange={(v) => setF({ ...f, travelers: v })} exclude={[leader, f.driverEmail].filter(Boolean)} /></Field>
          <Field label="Mục đích công tác" full required><textarea rows={2} value={f.purpose} onChange={set('purpose')} required placeholder="VD: Gặp khách hàng ABC, giao mẫu, khảo sát kho…" /></Field>
        </div>

        <h4 className="section-title">2. Phương tiện</h4>
        <div className="form-grid">
          <Field label="Phương tiện" required><SelectAdd listKey="tripTransport" defaults={TRANSPORTS} value={f.transport} onChange={(v) => setF({ ...f, transport: v, ...(v !== 'Xe công ty' ? { vehicleId: '', needDriver: false, driverEmail: '' } : {}) })} required /></Field>
          {car && <Field label="Tài xế">
            <Select value={f.needDriver ? 'yes' : 'no'} disabled={forDirector} onChange={(e) => setF({ ...f, needDriver: e.target.value === 'yes', driverEmail: '' })}>
              <option value="no">Tự lái (không cần tài xế)</option><option value="yes">Cần tài xế</option>
            </Select>
          </Field>}
          {car && (forDirector || (f.needDriver && f.driverEmail === email) || isDriverMe) && <Field label="Giờ tài xế bắt đầu làm (nếu đi sớm hơn giờ đi)" hint={`Để trống = giờ đi. Tính tăng ca sáng từ giờ này đến ${config.driverStart || '09:00'}`}>
            <DT24 value={f.driverStart || ''} onChange={(x) => setF({ ...f, driverStart: x })} /></Field>}
          {car && f.needDriver && !forDirector && <Field label="Chọn tài xế" hint={drivers.length ? '' : 'Chưa có nhân viên nào mang vai trò Tài xế'}>
            <Select value={f.driverEmail} onChange={set('driverEmail')}>
              <option value="">-- Để Hành chính sắp xếp --</option>
              {drivers.map((x) => { const b = drvBusy(x.email); const lv = drvOnLeave(x.email); return <option key={x.email} value={x.email} disabled={!!b.length || !!lv}>{x.name}{b.length ? ` – bận (${rider(b[0])})` : lv ? ' – nghỉ phép' : ' – trống'}</option>; })}
            </Select>
          </Field>}
        </div>
        {car && validTime && usable.length > 0 && freeCount === 0 && (
          <div className="warn-box" style={{ marginBottom: 8 }}>⚠ Hết xe công ty trong khung giờ này.{' '}
            <button type="button" className="btn sm primary" onClick={() => setF({ ...f, transport: 'Thuê xe ngoài', vehicleId: '', needDriver: false, driverEmail: '' })}>Chuyển sang thuê xe ngoài</button></div>
        )}
        {f.transport === 'Thuê xe ngoài' && (
          <div className="form-grid">
            <Field label="Nhà xe / đơn vị cho thuê"><SelectAdd listKey="rentalVendors" defaults={[]} value={f.rentalVendor} onChange={(v) => setF({ ...f, rentalVendor: v })} placeholder="-- Chọn hoặc bấm ＋ để thêm --" /></Field>
            <Field label="Chi phí thuê dự kiến (VND)" hint="Tính vào chi phí dự kiến"><input {...moneyProps(f.estCost, (v) => setF({ ...f, estCost: v }))} /></Field>
            <p className="small full">Thuê xe xong, khi về bấm <b>Hoàn thành</b> để nhập chi phí thực tế và tạo Đề nghị thanh toán.</p>
          </div>
        )}
        {car && (
          <Field label={`Xe công ty (${validTime ? `${freeCount}/${usable.length} xe trống` : 'chọn giờ trước'})`} required full>
            <div className="veh-pick">
              {usable.length === 0 && <span className="small">Chưa có xe nào ở trạng thái Hoạt động.</span>}
              {usable.map((v) => {
                const c = busyOf(v);
                return (
                  <button type="button" key={v.id} className={'veh' + (f.vehicleId === v.id ? ' on' : '') + (c.length ? ' busy' : '')}
                    onClick={() => { setF({ ...f, vehicleId: v.id }); setAgreed(false); }} title={c.length ? c.map((b) => `${rider(b)}: ${fmtDT(b.start)} → ${fmtDT(b.end)}`).join('\n') : 'Trống'}>
                    <b>{v.plate}</b><small>{[v.brand, v.model].filter(Boolean).join(' ')}{v.seats ? ` · ${v.seats} chỗ` : ''}</small>
                    <small>{c.length ? `Bận: ${rider(c[0])} đến ${fmtDT(c[0].end).slice(-5)}` : '✓ Trống'}</small>
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        <h4 className="section-title">3. Chi phí (không bắt buộc)</h4>
        <div className="form-grid">
          <Field label="Chi phí dự kiến (VND)" hint="Ăn ở, cầu đường, vé…"><input {...moneyProps(f.estCost, (v) => setF({ ...f, estCost: v }))} /></Field>
          <Field label="Đề nghị tạm ứng (VND)"><input {...moneyProps(f.advance, (v) => setF({ ...f, advance: v }))} /></Field>
          <CustomInputs entity="bookings" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
        </div>
        {conflicts.length > 0 && (
          <div className="warn-box">
            <div>🚗 Xe này đã có người đặt trước — đặt trước được xe, không cần duyệt:</div>
            <ul style={{ margin: '6px 0' }}>{conflicts.map((b) => { const o = employees.find((x) => x.email === b.ownerEmail);
              return <li key={b.id}><b>{rider(b)}</b> · {fmtDT(b.start)} → {fmtDT(b.end)} · {b.toPlace}{o?.phone ? <> · ☎ <a href={`tel:${o.phone}`}>{o.phone}</a></> : ''}</li>; })}</ul>
            <div className="small">Muốn dùng xe này: hãy trao đổi với người đặt trước. Nếu được đồng ý, tích ô bên dưới rồi lưu — chuyến của người đó sẽ bị hủy, xe chuyển cho bạn và họ nhận được thông báo.</div>
            {!conflicts.some((b) => b.forDirector) && <label style={{ display: 'block', marginTop: 6 }}><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> <b>Tôi đã trao đổi và {conflicts.map(rider).join(', ')} đồng ý nhường xe</b></label>}
          </div>
        )}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button className="btn primary" disabled={busy}>{isEdit ? 'Lưu thay đổi' : isResubmit ? 'Gửi lại' : noApproval ? 'Lưu & xác nhận' : 'Gửi duyệt'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Kết thúc chuyến: giờ về thực tế (+ km nếu xe công ty) → xe & tài xế trống lại.
// Nhập chi phí thực tế (thuê xe ngoài, xăng, cầu đường…) → tạo Đề nghị thanh toán cho người kết thúc chuyến.
function FinishModal({ d, onClose }) {
  const { profile, email, me, employees, perms } = useApp();
  const car = usesCar(d);
  const rental = d.transport === 'Thuê xe ngoài';
  // Xác nhận trễ sang ngày khác: không lấy giờ hiện tại, để tài xế nhập đúng giờ trả thực tế
  const lateDay = today() > String(d.end).slice(0, 10);
  const [f, setF] = useState({ actualEnd: lateDay ? d.end : nowLocal(), kmStart: d.kmStart || '', kmEnd: '', tripNote: '' });
  const [items, setItems] = useState(rental ? [{ type: 'Thuê xe ngoài', content: d.rentalVendor || '', invoice: '', amount: 0 }] : []);
  const [makePay, setMakePay] = useState(true);
  const [advance, setAdvance] = useState(d.ownerEmail === email ? num(d.advance) : 0);
  const [bank, setBank] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const total = itemsTotal(items);
  const submit = async (e) => {
    e.preventDefault();
    if (f.actualEnd < d.start) return setErr('Giờ về phải sau giờ đi.');
    if (f.actualEnd > nowLocal()) return setErr('Giờ trả xe không được sau thời điểm hiện tại.');
    if (!window.confirm(`Xác nhận trả xe lúc ${fmtDT(f.actualEnd)}?\nGiờ này dùng tính tăng ca tài xế — hãy chắc chắn là chính xác.`)) return;
    if (f.kmStart && f.kmEnd && Number(f.kmEnd) < Number(f.kmStart)) return setErr('Km cuối phải lớn hơn km đầu.');
    setBusy(true); setErr('');
    try {
      let pay = {};
      if (total > 0 && makePay) {
        const { id, code } = await createPayment({ items, reason: `Chi phí công tác ${d.toPlace} ${fmtDate(d.start)}`, advance, method: 'Chuyển khoản', bank, trip: d, profile, me, email, employees, perms });
        pay = { paymentId: id, paymentCode: code };
      }
      await patchRecord('vehicleBookings', d.id, {
        status: 'Hoàn tất', actualEnd: f.actualEnd, end: f.actualEnd < d.end ? f.actualEnd : d.end,
        kmStart: Number(f.kmStart) || 0, kmEnd: Number(f.kmEnd) || 0, tripNote: f.tripNote.trim(), late: f.actualEnd > d.end,
        costs: items.filter((it) => num(it.amount) > 0), actualCost: total, ...pay,
      }, profile);
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={car ? `Về – trả xe ${d.plate}` : 'Hoàn thành công tác'} onClose={onClose} wide>
      <form onSubmit={submit}>
        <div className="form-grid">
          <div className="full">
            <div className="warn-box">⚠ Hãy xác nhận <b>đúng giờ trả xe thực tế</b> — giờ này dùng để tính tăng ca cho tài xế, cần chính xác.</div>
            {lateDay && <div className="error-box">Chuyến về dự kiến <b>{fmtDT(d.end)}</b> nhưng hôm nay mới xác nhận trả xe. Đừng lấy giờ hiện tại — hãy nhập lại đúng ngày giờ đã trả xe.</div>}
          </div>
          <Field label="Giờ trả xe thực tế (24 giờ)" required hint={`Dự kiến: ${fmtDT(d.end)}`}><DT24 value={f.actualEnd} min={d.start} onChange={(x) => setF({ ...f, actualEnd: x })} /></Field>
          {car && <><Field label="Km đầu"><NumInput value={f.kmStart} onChange={set('kmStart')} /></Field>
            <Field label="Km cuối"><NumInput value={f.kmEnd} onChange={set('kmEnd')} /></Field></>}
          <Field label={car ? 'Ghi chú (nhiên liệu, tình trạng xe…)' : 'Kết quả công tác / ghi chú'} full><input value={f.tripNote} onChange={set('tripNote')} /></Field>
        </div>
        {car && <p className="small">Sau khi xác nhận, xe {d.plate}{d.driverName ? ` và tài xế ${d.driverName}` : ''} trống lại từ giờ về thực tế.</p>}

        <h4 className="section-title">Chi phí thực tế {rental ? '(thuê xe ngoài, xăng, cầu đường…)' : '(nếu có)'}</h4>
        <CostLines items={items} onChange={setItems} />
        <div className="small" style={{ margin: '4px 0 8px' }}>📷 Đính kèm ảnh / PDF hóa đơn ở từng dòng chi phí (nút "Ảnh/PDF") — chưa có thì bổ sung sau trong Đề nghị thanh toán.</div>
        {total > 0 && (
          <div className="approve-box" style={{ marginTop: 10 }}>
            <label><input type="checkbox" checked={makePay} onChange={(e) => setMakePay(e.target.checked)} /> <b>Tạo Đề nghị thanh toán</b> cho tôi ({profile.name}) và gửi duyệt</label>
            {makePay && <div className="form-grid">
              <Field label="Đã tạm ứng cho chuyến này (VND)"><input inputMode="numeric" value={advance ? fmtInt(advance) : ''} placeholder="0" onChange={(e) => setAdvance(num(e.target.value.replace(/[^\d,]/g, '')))} /></Field>
              <Field label={total - advance < 0 ? 'Hoàn lại tạm ứng' : 'Còn đề nghị thanh toán'}><input readOnly value={fmtInt(Math.abs(total - advance))} /></Field>
              <Field label="Tài khoản nhận tiền" full><input value={bank} onChange={(e) => setBank(e.target.value)} placeholder="Ngân hàng – số tài khoản – tên (để trống nếu nhận tiền mặt)" /></Field>
            </div>}
            {makePay && <span className="small">Bằng chữ: <i>{moneyToWords(Math.abs(total - advance))}</i></span>}
          </div>
        )}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>{total > 0 && makePay ? 'Xác nhận & gửi đề nghị thanh toán' : 'Xác nhận'}</button></div>
      </form>
    </Modal>
  );
}

export { BOOKING_HOLD };
