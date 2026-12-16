import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useBookings, useLeaves, useVehicles } from '../lib/pending';
import { BOOKING_HOLD, canAct, dueTone, leaveBalance, overlaps, rider } from '../lib/flow';
import { addDays, fmtDate, fmtDT, fmtNum, nowLocal, today } from '../lib/utils';
import { Stat } from '../components/ui';
import { CheckInCard } from './Attendance';
import MoneySummary from '../components/MoneySummary';
import { isOverdueA, myTodo, useAssignments } from './Assign';

export default function Home() {
  const nav = useNavigate();
  const { email, me, roles, config, profile, canFleet, can } = useApp();
  const { data: leaves } = useLeaves();
  const { data: bookings } = useBookings();
  const { data: vehicles } = useVehicles();
  const { data: assigns } = useAssignments();
  const myA = assigns.filter((a) => (a.assignees || []).includes(email) && ['Mới giao', 'Đang làm', 'Làm lại'].includes(a.status));
  const myOver = myA.filter(isOverdueA).length;
  const bal = leaveBalance({ ...me, email }, leaves, config);
  const todoLeave = leaves.filter((d) => canAct(d, email, roles)).length;
  const todoBook = bookings.filter((d) => canAct(d, email, roles)).length;
  const t = today();
  const now = nowLocal();
  const dayEnd = `${addDays(t, 1)}T00:00`;
  const active = vehicles.filter((v) => (v.status || 'Hoạt động') === 'Hoạt động');
  const busyNow = (v) => bookings.find((b) => b.vehicleId === v.id && BOOKING_HOLD.includes(b.status) && b.start <= now && b.end > now);
  const laterToday = (v) => bookings.filter((b) => b.vehicleId === v.id && BOOKING_HOLD.includes(b.status) && overlaps(now, dayEnd, b.start, b.end) && b.start > now);
  const offToday = leaves.filter((l) => l.status === 'Đã duyệt' && l.from <= t && l.to >= t);
  const myNext = bookings.filter((b) => b.ownerEmail === email && ['Đã duyệt', 'Chờ duyệt'].includes(b.status) && b.end >= now).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 3);
  const dues = canFleet ? vehicles.flatMap((v) => [['Đăng kiểm', v.nextInspection], ['Bảo hiểm', v.insuranceExpiry], ['Bảo dưỡng', v.nextMaintenance]]
    .filter(([, d]) => ['red', 'amber'].includes(dueTone(d).tone)).map(([k, d]) => ({ v, k, d, tone: dueTone(d).tone }))) : [];

  return (
    <>
      <div className="page-head"><h1>Xin chào, {profile.name}</h1><span className="small">{fmtDate(t)}</span></div>
      <CheckInCard />
      <div className="stats">
        <Stat label="Phép năm còn lại" value={fmtNum(bal.left)} sub={`Được hưởng ${fmtNum(bal.total)} · đã nghỉ ${fmtNum(bal.used)}`} tone={bal.left < 0 ? 'red' : 'green'} onClick={() => nav('/nhan-su/nghi-phep')} />
        <Stat label="Đơn nghỉ chờ tôi duyệt" value={todoLeave} tone={todoLeave ? 'amber' : ''} onClick={() => nav('/nhan-su/nghi-phep')} />
        <Stat label="Đề nghị công tác chờ tôi duyệt" value={todoBook} tone={todoBook ? 'amber' : ''} onClick={() => nav('/nhan-su/dat-xe')} />
        <Stat label="Việc được giao đang mở" value={myA.length} tone={myOver ? 'red' : myA.length ? 'amber' : ''} sub={myOver ? `${myOver} việc quá hạn` : `${myTodo(assigns, email).doIt.length} việc mới chưa nhận`} onClick={() => nav('/nhan-su/giao-viec')} />
        <Stat label="Xe trống lúc này" value={`${active.filter((v) => !busyNow(v)).length}/${active.length}`} onClick={() => nav('/nhan-su/lich-xe')} />
      </div>
      {can('m_payments') && <MoneySummary />}
      <div className="grid2">
        <div className="card">
          <div className="row-between"><b>🚗 Xe hôm nay</b><button className="btn sm primary" onClick={() => nav('/nhan-su/dat-xe')}>+ Đề nghị công tác</button></div>
          {active.length === 0 ? <p className="small">Chưa có xe.</p> : active.map((v) => {
            const b = busyNow(v); const later = laterToday(v);
            return (
              <div key={v.id} className="veh-row">
                <b>{v.plate}</b> <span className="small">{[v.brand, v.model].filter(Boolean).join(' ')}</span>
                {b ? <span className="badge red">Bận đến {fmtDT(b.end).slice(-5)} · {rider(b)}</span> : <span className="badge green">Trống</span>}
                {later.length > 0 && <span className="small"> · sau đó: {later.map((x) => `${fmtDT(x.start).slice(-5)} ${rider(x)}`).join(', ')}</span>}
              </div>
            );
          })}
          {myNext.length > 0 && <>
            <div className="section-title">Chuyến của tôi</div>
            {myNext.map((b) => <div key={b.id} className="small">{b.plate} · {fmtDT(b.start)} → {fmtDT(b.end)} · {b.toPlace} ({b.status})</div>)}
          </>}
        </div>
        <div className="card">
          <b>🏖️ Nghỉ hôm nay ({offToday.length})</b>
          {offToday.length === 0 ? <p className="small">Không ai nghỉ.</p> : offToday.map((l) => <div key={l.id} className="small">{l.ownerName} · {l.type}{l.half && ` (buổi ${l.half})`} · đến {fmtDate(l.to)}</div>)}
          {dues.length > 0 && <>
            <div className="section-title">⚠ Hạn xe cần chú ý</div>
            {dues.map((x, i) => <div key={i} className="small"><span className={'badge ' + x.tone}>{x.tone === 'red' ? 'Quá hạn' : 'Sắp đến hạn'}</span> {x.v.plate} · {x.k} {fmtDate(x.d)}</div>)}
          </>}
        </div>
      </div>
    </>
  );
}
