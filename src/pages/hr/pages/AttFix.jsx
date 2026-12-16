import Select from '../../../components/Select';
import { useState } from 'react';
import { DT24, T24 } from '../components/Time24';
import { collection, query, where } from 'firebase/firestore';
import { db, SUPER_ADMINS } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { addRecord } from '../lib/data';
import { buildSteps, firstLog, stepWho, watchersOf } from '../lib/flow';
import { roleLabel } from '../lib/roles';
import { dayPlan, shiftLabel } from '../lib/shifts';
import { fmtDate, today, WD, weekday } from '../lib/utils';
import { SelectAdd } from '../components/Fields';
import { Field, Modal, StatusBadge } from '../components/ui';
import { useBookings, useLeaves, useVehicles } from '../lib/pending';
import { LeaveForm } from './Leave';
import { BookingForm } from './Bookings';

// ===== Bổ sung / giải trình công =====
// attRequests/{id}: { ownerEmail, date, month, kind, mark (X/½), in, out, reason, steps… } — duyệt xong tự tính vào bảng công
export const FIX_KINDS = ['Quên chấm công', 'Máy chấm công lỗi / không nhận', 'Làm việc bên ngoài', 'Khác'];

export function useAttFixes(month) {
  const { email, can } = useApp();
  const all = can('attendanceAll');
  return useQuery(() => (all ? query(collection(db, 'attRequests'), where('month', '==', month)) : query(collection(db, 'attRequests'), where('watchers', 'array-contains', email))), [email, all, month]);
}
export function useAllAttFixes() {
  const { email } = useApp();
  return useQuery(() => query(collection(db, 'attRequests'), where('watchers', 'array-contains', email)), [email]);
}

function FixForm({ date, onClose }) {
  const { email, me, profile, employees, perms, config, empName } = useApp();
  const plan = dayPlan({ ...me, email }, date, config);
  const [f, setF] = useState({ kind: FIX_KINDS[0], mark: 'X', in: plan.shift?.start || '', out: plan.shift?.end || '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const steps = buildSteps(perms.flows.attfix, { ...me, email }, { employees, superAdmins: SUPER_ADMINS, roleLabel });
  const submit = async (e) => {
    e.preventDefault();
    if (!f.reason.trim()) return setErr('Nhập lý do.');
    setBusy(true); setErr('');
    try {
      await addRecord('attRequests', {
        ownerEmail: email, ownerName: profile.name, company: me?.company || '', departmentId: me?.departmentId || '',
        date, month: date.slice(0, 7), kind: f.kind, mark: f.mark, in: f.in, out: f.out, reason: f.reason.trim(),
        steps, currentStep: 0, status: 'Chờ duyệt', round: 1, watchers: watchersOf(email, steps), history: firstLog(profile),
      }, profile);
      onClose(true);
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <form onSubmit={submit}>
      <div className="form-grid">
        <Field label="Lý do bổ sung"><SelectAdd listKey="fixKinds" defaults={FIX_KINDS} value={f.kind} onChange={(v) => setF({ ...f, kind: v })} /></Field>
        <Field label="Công đề nghị"><Select value={f.mark} onChange={(e) => setF({ ...f, mark: e.target.value })}><option value="X">X – Đủ công</option><option value="½">½ – Nửa công</option></Select></Field>
        <Field label="Giờ vào thực tế"><T24 allowEmpty value={f.in} onChange={(x) => setF({ ...f, in: x })} /></Field>
        <Field label="Giờ ra thực tế"><T24 allowEmpty value={f.out} onChange={(x) => setF({ ...f, out: x })} /></Field>
        <Field label="Giải trình chi tiết" full required><textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="VD: Sáng đi gặp khách hàng ABC ở Bình Dương rồi về công ty, quên quét mặt…" required /></Field>
      </div>
      <div className="small" style={{ marginTop: 6 }}>Người duyệt: {steps.map((s) => `${s.label} (${stepWho(s, empName)})`).join(' → ')}</div>
      {err && <div className="error-box">{err}</div>}
      <div className="form-actions"><button type="button" className="btn" onClick={() => onClose(false)}>Quay lại</button><button className="btn primary" disabled={busy}>Gửi duyệt</button></div>
    </form>
  );
}

// Bấm vào 1 ngày trong bảng công của tôi → xem tình trạng & gửi đề nghị
export function DayModal({ date, cell, fixes, onClose }) {
  const { email, me, config } = useApp();
  const { data: leaves } = useLeaves();
  const { data: trips } = useBookings();
  const { data: vehicles } = useVehicles();
  const [mode, setMode] = useState('');
  const plan = dayPlan({ ...me, email }, date, config);
  const myLeaves = leaves.filter((l) => l.ownerEmail === email && l.from <= date && l.to >= date && l.status !== 'Đã hủy');
  const myTrips = trips.filter((t) => [t.ownerEmail, ...(t.travelers || []), t.driverEmail].includes(email) && String(t.start).slice(0, 10) <= date && String(t.actualEnd || t.end).slice(0, 10) >= date && t.status !== 'Đã hủy');
  const myFix = fixes.filter((x) => x.ownerEmail === email && x.date === date && x.status !== 'Đã hủy');
  const leaveType = (t) => setMode('leave:' + t);

  if (mode.startsWith('leave:')) return <LeaveForm initial={{ from: date, to: date, type: mode.slice(6) }} leaves={leaves} onClose={onClose} />;
  if (mode === 'trip') return <BookingForm initial={{ start: `${date}T${plan.shift?.start || '08:00'}`, end: `${date}T${plan.shift?.end || '17:00'}` }} bookings={trips} vehicles={vehicles} onClose={onClose} />;

  return (
    <Modal title={`${WD[weekday(date)]} ${fmtDate(date)} · ${plan.off ? 'Ngày nghỉ theo lịch' : `Ca ${shiftLabel(plan.shift)}`}`} onClose={onClose}>
      {mode === 'fix' ? <FixForm date={date} onClose={(ok) => (ok ? onClose() : setMode(''))} /> : <>
        <div className="day-status">
          <span>Bảng công: </span>{cell?.s ? <b className={'a-' + cell.cls} style={{ padding: '2px 8px', borderRadius: 6 }}>{cell.s}</b> : <span className="small">chưa có công</span>}
          {cell?.t && <span className="small"> · {cell.t}</span>}
        </div>
        {[...myLeaves.map((l) => ({ k: 'l' + l.id, t: `🏖️ ${l.type}${l.half ? ` (buổi ${l.half})` : ''} ${fmtDate(l.from)}${l.to !== l.from ? ` → ${fmtDate(l.to)}` : ''}`, s: l.status })),
          ...myTrips.map((t) => ({ k: 't' + t.id, t: `🧳 Công tác ${t.toPlace}`, s: t.status })),
          ...myFix.map((x) => ({ k: 'f' + x.id, t: `📝 Bổ sung công ${x.mark} – ${x.kind}`, s: x.status }))].map((x) => (
          <div key={x.k} className="day-req">{x.t} <StatusBadge s={x.s} /></div>
        ))}
        <h4 className="section-title">Bổ sung cho ngày này</h4>
        <div className="day-actions">
          <button className="btn" onClick={() => leaveType('Phép năm')}>🏖️ Nghỉ phép</button>
          <button className="btn" onClick={() => leaveType('Nghỉ không lương')}>💸 Nghỉ không lương</button>
          <button className="btn" onClick={() => leaveType(config.leaveTypes.find((t) => !['Phép năm', 'Nghỉ không lương'].includes(t.name))?.name || 'Ốm đau')}>📄 Loại nghỉ khác</button>
          <button className="btn" onClick={() => setMode('trip')}>🧳 Đi công tác</button>
          <button className="btn primary" onClick={() => setMode('fix')} disabled={date > today()}>📝 Bổ sung / giải trình công</button>
        </div>
        <p className="small">Gửi xong chờ cấp trên duyệt; duyệt xong bảng công tự cập nhật (P, KL, CT hoặc X/½).</p>
      </>}
    </Modal>
  );
}
