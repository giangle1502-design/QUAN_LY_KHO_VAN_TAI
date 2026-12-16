import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import { collection, doc, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { useBookings, useLeaves } from '../lib/pending';
import { audit } from '../lib/data';
import { addDays, daysBetween, fmtDate, fmtNum, monthEnd, monthStart, nowLocal, today, WD, weekday } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import { attMethod, attMethodLabel, dayPlan, shiftLabel } from '../lib/shifts';
import LateReport from './LateReport';
import { DayModal, useAttFixes } from './AttFix';
import FaceImport, { useFaceLogs, faceMark } from './FaceImport';
import MitaSyncPanel from './MitaSync';
import { Empty, ErrorBox, Stat, Tabs } from '../components/ui';

export const MODES = ['Tại văn phòng', 'Công tác bên ngoài', 'Làm từ xa'];
// Ký hiệu công do cấp trên xác nhận
const MARKS = [['X', 'Đủ công', 1], ['½', 'Nửa công', 0.5], ['CT', 'Công tác', 1]];
const markValue = (m) => MARKS.find((x) => x[0] === m)?.[2] ?? 0;
// Ký hiệu đơn nghỉ đã duyệt theo loại nghỉ
const LEAVE_SYM = { 'Phép năm': 'P', 'Nghỉ không lương': 'KL', 'Ốm đau': 'Ô', 'Thai sản': 'TS', 'Cưới hỏi': 'R', 'Tang lễ': 'R', 'Nghỉ bù': 'NB', 'Công tác': 'CT' };
const leaveSym = (t) => LEAVE_SYM[t] || 'P';

// Tính bảng công tháng cho danh sách nhân viên (dùng cho Bảng công và Bảng lương)
// cong = ngày công cấp trên đã xác nhận; P = phép năm; paidOther = R, NB (có lương); KL; L = lễ; other = Ô, TS, R, NB
// Đề nghị công tác đã duyệt: người đề nghị, người đi cùng, tài xế được ghi CT những ngày đi công tác
const onTrip = (trips, em, d) => (trips || []).find((t) => ['Đã duyệt', 'Hoàn tất'].includes(t.status)
  && [t.forDirector ? t.directorEmail : t.ownerEmail, ...(t.travelers || []), t.driverEmail].includes(em)
  && String(t.start).slice(0, 10) <= d && String(t.actualEnd || t.end).slice(0, 10) >= d);

export function computeMonth(people, att, leaves, config, month, trips = [], face = [], fixes = []) {
  const days = daysBetween(`${month}-01`, monthEnd(`${month}-01`));
  const hol = new Set(config.holidays || []);
  return people.map((e) => {
    let cong = 0; let P = 0; let KL = 0; let L = 0; let other = 0; let paidOther = 0; let pend = 0;
    const cells = days.map((d) => {
      const wd = weekday(d);
      const r = att.find((a) => a.ownerEmail === e.email && a.date === d);
      const lv = leaves.find((l) => l.ownerEmail === e.email && l.status === 'Đã duyệt' && l.from <= d && l.to >= d);
      const plan = dayPlan(e, d, config);
      const off = plan.off;
      const dv = plan.value || 1; // công tối đa của ngày theo ca
      const fl = (face || []).find((x) => x.ownerEmail === e.email && x.date === d);
      const ft = fl ? ` · Máy: ${fl.in || '?'}–${fl.out || '?'}` : '';
      if (hol.has(d)) { const p0 = dayPlan({ ...e }, d, { ...config, holidays: [] }); if (!p0.off) L += p0.value; return { s: 'L', cls: 'hol' }; }
      if (lv && lv.type !== 'Công tác' && !off) {
        const sym = leaveSym(lv.type);
        const w = lv.half ? 0.5 : dv;
        if (sym === 'KL') KL += w; else if (sym === 'P') P += w; else { other += w; if (sym === 'R' || sym === 'NB') paidOther += w; }
        if (lv.half && r?.status === 'Đã xác nhận') cong += Math.min(0.5, markValue(r.mark));
        return { s: lv.half ? `½${sym}` : sym, cls: sym === 'KL' ? 'kl' : 'lv' };
      }
      const fx = r?.status !== 'Đã xác nhận' && (fixes || []).find((x) => x.ownerEmail === e.email && x.date === d && x.status === 'Đã duyệt');
      if (fx) { cong += markValue(fx.mark) * (off ? 1 : dv); return { s: fx.mark, cls: 'ok', t: `Bổ sung công (${fx.kind}): ${fx.in || ''}–${fx.out || ''} · ${fx.reason}` }; }
      if (r?.status === 'Đã xác nhận') { cong += markValue(r.mark) * (off ? 1 : dv); return { s: r.mark, cls: 'ok', t: `${r.checkIn || r.note || 'chấm thay'} · ${r.mode || ''}${ft}` }; }
      if (lv && !off) { cong += dv; return { s: 'CT', cls: 'ok' }; }
      const tr = !off && onTrip(trips, e.email, d);
      if (tr) { cong += dv; return { s: 'CT', cls: 'ok', t: `Công tác: ${tr.toPlace}` }; }
      // Sale: tự động đủ công những ngày làm việc đã qua (ngày nghỉ thì Sale tự tạo đơn phép)
      if (attMethod(e, config) === 'auto' && !off && d <= today()) { cong += dv; return { s: dv < 1 ? '½' : 'X', cls: 'ok', t: 'Tự động đủ công (Sale)' }; }
      if (r?.status === 'Chờ xác nhận') { pend++; return { s: '?', cls: 'wait', t: `Bấm ${r.checkIn}, chờ cấp trên xác nhận${ft}` }; }
      if (fl && !r) { pend++; return { s: '•', cls: 'wait', t: `Có dữ liệu máy chấm công ${fl.in || '?'}–${fl.out || '?'}, chưa xác nhận` }; }
      if (r?.status === 'Từ chối') return { s: '✕', cls: 'kl', t: r.reason };
      if (off) return { s: '', cls: 'off' };
      return { s: '', cls: d < today() ? 'miss' : '' };
    });
    return { e, cells, cong, P, KL, L, other, paidOther, pend };
  });
}

export function useMyCheckin() {
  const { email } = useApp();
  return useQuery(() => query(collection(db, 'attendance'), where('ownerEmail', '==', email), where('date', '==', today())), [email]);
}

// Bấm xác nhận trước giờ quy định (mặc định 10:00) → đề xuất đủ công X; sau giờ đó → nửa công ½ (cấp trên quyết định)
export const fullBeforeOf = (emp, ymd, config) => dayPlan(emp, ymd, config).shift?.fullBefore || config.fullDayBefore || '10:00';
export const suggestMark = (time, mode, config, emp, ymd = today()) => (mode === 'Công tác bên ngoài' ? 'CT' : !time || time <= fullBeforeOf(emp, ymd, config) ? 'X' : '½');

export async function checkIn(profile, me, mode, note, config) {
  const d = today();
  const t = nowLocal().slice(11);
  await setDoc(doc(db, 'attendance', `${d}_${profile.email}`), {
    ownerEmail: profile.email, ownerName: profile.name, company: me?.company || '', departmentId: me?.departmentId || '',
    date: d, month: d.slice(0, 7), checkIn: t, mode, note: note || '', status: 'Chờ xác nhận', mark: '', suggested: suggestMark(t, mode, config, { ...me, email: profile.email }, d),
    managerEmail: me?.managerEmail || '', watchers: [...new Set([profile.email, me?.managerEmail].filter(Boolean))],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
}

// Khối "Xác nhận đi làm" dùng ở Tổng quan và trang Chấm công
export function CheckInCard() {
  const { profile, me, config } = useApp();
  const { data } = useMyCheckin();
  const [mode, setMode] = useState(MODES[0]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rec = data[0];
  const method = attMethod(me, config);
  const [outside, setOutside] = useState(false);
  const plan = dayPlan({ ...me, email: profile.email }, today(), config);
  const fb = plan.shift?.fullBefore || config.fullDayBefore || '10:00';
  const go = async () => {
    setBusy(true); setErr('');
    try { await checkIn(profile, me, mode, '', config); } catch (e) { setErr(/permission/i.test(e.message) ? 'Tháng này đã khóa sổ công hoặc chưa có quyền.' : e.message); }
    setBusy(false);
  };
  return (
    <div className="card checkin">
      <div><b>🕘 Chấm công hôm nay · {WD[weekday(today())]} {fmtDate(today())}</b> <span className="small">· {plan.off ? 'Hôm nay là ngày nghỉ theo lịch' : `Ca ${shiftLabel(plan.shift)}`}</span></div>
      {rec ? (
        <div className="checkin-done">
          <span className="big">✓</span>
          <div>Đã xác nhận đi làm lúc <b>{rec.checkIn}</b> · {rec.mode}{rec.suggested === '½' && rec.status === 'Chờ xác nhận' && <span className="small"> (sau {fb})</span>}
            <div className="small">{rec.status === 'Đã xác nhận' ? <span className="badge green">Cấp trên đã xác nhận · {rec.mark}</span>
              : rec.status === 'Từ chối' ? <span className="badge red">Cấp trên không xác nhận{rec.reason ? `: ${rec.reason}` : ''}</span>
              : <span className="badge amber">Chờ cấp trên xác nhận</span>}</div>
          </div>
        </div>
      ) : method === 'auto' ? (
        <div className="small">✅ Bạn được <b>tự động tính đủ công</b> — không cần chấm. Ngày nào không làm việc, hãy tạo <a href="/nhan-su/nghi-phep">đơn nghỉ phép</a>. Đi công tác chỉ cần đặt ở mục <a href="/nhan-su/dat-xe">Đề nghị công tác · đặt xe</a>.</div>
      ) : method === 'machine' && !outside ? (
        <div className="small">Bạn chấm công bằng <b>máy chấm công khuôn mặt</b> tại văn phòng — Nhân sự nhập dữ liệu máy vào app. <button className="btn sm ghost" onClick={() => { setOutside(true); setMode('Công tác bên ngoài'); }}>Hôm nay tôi làm bên ngoài →</button></div>
      ) : (
        <div className="checkin-go">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map((m) => <option key={m}>{m}</option>)}</Select>
          <button className="btn primary big-btn" disabled={busy} onClick={go}>Xác nhận đi làm</button>
        </div>
      )}
      {!rec && method !== 'auto' && (method !== 'machine' || outside) && <div className="small">Xác nhận trước {fb} được tính đủ ngày công; sau giờ này cấp trên quyết định đủ hay nửa ngày.</div>}
      {!me?.managerEmail && <div className="small">Bạn chưa có cấp trên trực tiếp — Nhân sự sẽ xác nhận công.</div>}
      {err && <div className="error-box">{err}</div>}
    </div>
  );
}

export default function Attendance() {
  const { can, email, employees } = useApp();
  const seeAll = can('attendanceAll');
  const isManager = seeAll || employees.some((e) => e.managerEmail === email);
  const [tab, setTab] = useState(isManager ? 'confirm' : 'me');
  return (
    <>
      <div className="page-head"><h1>🕘 Chấm công</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={[
        ['me', 'Của tôi'], ...(isManager ? [['confirm', 'Xác nhận công']] : []), ['sheet', 'Bảng công tháng'], ...(isManager ? [['late', 'Đi trễ / Về sớm']] : []), ...(seeAll ? [['face', 'Máy chấm công (Excel)']] : []),
      ]} />
      {tab === 'me' && <><CheckInCard /><Sheet onlyMe /><h3 className="section-title" style={{ marginTop: 18 }}>⏱ Đi trễ / về sớm của tôi</h3><LateReport onlyMe /></>}
      {tab === 'confirm' && <Confirm />}
      {tab === 'sheet' && <Sheet />}
      {tab === 'face' && <><MitaSyncPanel /><FaceImport onReport={() => setTab('late')} /></>}
      {tab === 'late' && <LateReport />}
    </>
  );
}

function useMonthAttendance(month) {
  const { email, can } = useApp();
  return useQuery(() => (can('attendanceAll')
    ? query(collection(db, 'attendance'), where('month', '==', month))
    : query(collection(db, 'attendance'), where('watchers', 'array-contains', email))), [email, can('attendanceAll') ? month : 'x']);
}
function useLock(month) {
  const { data } = useQuery(() => query(collection(db, 'attendanceLocks'), where('month', '==', month)), [month]);
  return data[0]?.locked ? data[0] : null;
}

// Cấp trên xác nhận công hằng ngày cho nhân viên dưới quyền (HR/Giám đốc: mọi người)
function Confirm() {
  const { email, can, employees, profile, empName, config } = useApp();
  const [date, setDate] = useState(today());
  const [msg, setMsg] = useState('');
  const seeAll = can('attendanceAll');
  const month = date.slice(0, 7);
  const { data: att, error } = useMonthAttendance(month);
  const { data: leaves } = useLeaves();
  const lock = useLock(month);
  // Sale tự động đủ công → không cần cấp trên xác nhận hằng ngày
  const team = employees.filter((e) => e.status !== 'Đã nghỉ việc' && e.email !== email && attMethod(e, config) !== 'auto' && (e.managerEmail === email || (seeAll && !e.managerEmail) || seeAll))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const recOf = (e) => att.find((a) => a.ownerEmail === e.email && a.date === date);
  const leaveOf = (e) => leaves.find((l) => l.ownerEmail === e.email && l.status === 'Đã duyệt' && l.from <= date && l.to >= date);
  const { data: trips } = useBookings();
  const tripOf = (e) => onTrip(trips, e.email, date);
  const pending = team.filter((e) => recOf(e)?.status === 'Chờ xác nhận');
  const { data: face } = useFaceLogs(month);
  const faceOf = (e) => face.find((x) => x.ownerEmail === e.email && x.date === date);
  const byFace = team.filter((e) => attMethod(e, config) !== 'app' && faceOf(e)?.in && recOf(e)?.status !== 'Đã xác nhận' && !(leaveOf(e) && !leaveOf(e).half));
  const confirmFace = () => run(async () => {
    for (const e of byFace) await mark(e, faceMark(faceOf(e), dayPlan(e, date, config), config), '', faceOf(e));
    setMsg(`Đã xác nhận ${byFace.length} người theo máy chấm công.`);
  });

  const mark = async (e, m, reason, fl) => {
    const id = `${date}_${e.email}`;
    const rec = recOf(e);
    const base = { status: m ? 'Đã xác nhận' : 'Từ chối', mark: m || '', reason: reason || '', ...(fl ? { checkOut: fl.out || '', source: 'face' } : {}), confirmedBy: email, confirmedByName: profile.name, confirmedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email };
    if (rec) await updateDoc(doc(db, 'attendance', id), base);
    else {
      // nhân viên quên bấm → cấp trên chấm thay
      await setDoc(doc(db, 'attendance', id), {
        ownerEmail: e.email, ownerName: e.name, company: e.company || '', departmentId: e.departmentId || '', date, month,
        checkIn: fl?.in || '', mode: m === 'CT' ? 'Công tác bên ngoài' : 'Tại văn phòng', note: fl ? 'Theo máy chấm công' : 'Cấp trên chấm thay', managerEmail: e.managerEmail || '',
        watchers: [...new Set([e.email, e.managerEmail, email].filter(Boolean))], createdAt: serverTimestamp(), ...base,
      });
    }
  };
  const run = async (fn) => { setMsg(''); try { await fn(); } catch (e2) { setMsg('Lỗi: ' + (/permission/i.test(e2.message) ? 'Không có quyền hoặc tháng đã khóa sổ.' : e2.message)); } };
  const confirmAll = () => run(async () => {
    const b = writeBatch(db);
    pending.forEach((e) => b.update(doc(db, 'attendance', `${date}_${e.email}`), { status: 'Đã xác nhận', mark: recOf(e).suggested || 'X', confirmedBy: email, confirmedByName: profile.name, confirmedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email }));
    await b.commit();
    setMsg(`Đã xác nhận ${pending.length} người.`);
  });

  return <>
    <div className="filters">
      <button className="btn sm" onClick={() => setDate(addDays(date, -1))}>‹</button>
      <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
      <button className="btn sm" disabled={date >= today()} onClick={() => setDate(addDays(date, 1))}>›</button>
      <b>{WD[weekday(date)]} {fmtDate(date)}</b>
      {pending.length > 0 && !lock && <button className="btn primary sm" onClick={confirmAll} title="Theo đề xuất: trước giờ quy định = X, sau = ½">✓ Xác nhận tất cả theo đề xuất ({pending.length})</button>}
      {byFace.length > 0 && !lock && <button className="btn sm" onClick={confirmFace} title="Vào trước giờ đủ công của ca = X, sau = ½">✓ Xác nhận theo máy chấm công ({byFace.length})</button>}
      {lock && <span className="badge red">Tháng {month.slice(5)}/{month.slice(0, 4)} đã khóa sổ</span>}
    </div>
    <ErrorBox error={error} />
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}
    <div className="table-wrap">
      {team.length === 0 ? <Empty text="Bạn chưa có nhân viên dưới quyền. Nhân sự gán cấp trên trực tiếp ở mục Nhân viên." /> : (
        <table>
          <thead><tr><th>Nhân viên</th><th>Ca · chấm công</th><th>Giờ bấm trên app</th><th>Máy chấm công</th><th>Hình thức</th><th>Trạng thái</th><th>Xác nhận công</th></tr></thead>
          <tbody>{team.map((e) => {
            const r = recOf(e); const lv = leaveOf(e); const fl = faceOf(e); const plan = dayPlan(e, date, config);
            const fb = plan.shift?.fullBefore || config.fullDayBefore || '10:00';
            const mismatch = fl?.in && r?.checkIn && r.source !== 'face' && ((r.checkIn <= fb) !== (fl.in <= fb));
            return (
              <tr key={e.email}>
                <td><b>{e.name}</b><div className="small">{e.company}</div></td>
                <td className="small nowrap">{plan.off ? 'Nghỉ' : shiftLabel(plan.shift)}<div>{attMethodLabel(attMethod(e, config))}</div></td>
                <td>{r?.checkIn ? <>{r.checkIn}{r.status === 'Chờ xác nhận' && r.suggested && <span className={'badge ' + (r.suggested === '½' ? 'amber' : 'green')} style={{ marginLeft: 6 }}>Đề xuất {r.suggested}</span>}</> : (lv ? <span className="badge blue">Nghỉ {lv.type}{lv.half ? ` (buổi ${lv.half})` : ''}</span> : tripOf(e) ? <span className="badge blue">🧳 Công tác {tripOf(e).toPlace} – tự tính CT</span> : <span className="small">Chưa bấm</span>)}</td>
                <td className="nowrap">{fl ? <>{fl.in || '?'} – {fl.out || '?'}{fl.in && <span className={'badge ' + (faceMark(fl, plan, config) === 'X' ? 'green' : 'amber')} style={{ marginLeft: 6 }}>{faceMark(fl, plan, config)}</span>}{mismatch && <div><span className="badge red">Lệch với app</span></div>}</> : <span className="small">—</span>}</td>
                <td>{r?.mode}{r?.note && <div className="small">{r.note}</div>}</td>
                <td>{!r ? '' : r.status === 'Đã xác nhận' ? <span className="badge green">{r.mark} · {empName(r.confirmedBy)}</span> : r.status === 'Từ chối' ? <span className="badge red">Không xác nhận</span> : <span className="badge amber">Chờ xác nhận</span>}</td>
                <td className="nowrap">
                  {!lock && (lv && !lv.half ? <span className="small">Tự ghi theo đơn nghỉ</span> : <>
                    {MARKS.map(([m, label]) => <button key={m} className={'btn sm' + (r?.mark === m ? ' primary' : '')} title={label} onClick={() => run(() => mark(e, m))}>{m}</button>)}{' '}
                    {r && <button className="btn sm danger" onClick={() => { const why = window.prompt('Lý do không xác nhận công:', ''); if (why !== null) run(() => mark(e, '', why)); }}>✕</button>}
                  </>)}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
    </div>
    <p className="small" style={{ marginTop: 8 }}>Bấm đi làm (hoặc máy chấm công ghi giờ vào) trước giờ "đủ công" của ca đề xuất X, sau giờ đó đề xuất ½. Cột "Máy chấm công" có dữ liệu sau khi Nhân sự nhập Excel ở tab Máy chấm công; "Lệch với app" = giờ trên app và máy cho kết quả khác nhau. X = đủ công · ½ = nửa công · CT = công tác. Nhân viên quên bấm thì bấm thẳng ký hiệu để chấm thay. Chỉ công đã xác nhận mới vào bảng công tháng.</p>
  </>;
}

// Bảng công tháng: hàng = nhân viên, cột = ngày
function Sheet({ onlyMe }) {
  const { email, can, employees, config, profile, deptName } = useApp();
  const [month, setMonth] = useState(monthStart().slice(0, 7));
  const [company, setCompany] = useState('');
  const { data: att, error } = useMonthAttendance(month);
  const { data: leaves } = useLeaves();
  const lock = useLock(month);
  const canLock = can('lockAttendance');
  const days = daysBetween(`${month}-01`, monthEnd(`${month}-01`));
  const hol = new Set(config.holidays || []);
  const seeAll = can('attendanceAll');
  const people = employees.filter((e) => (onlyMe ? e.email === email : (seeAll || e.email === email || e.managerEmail === email))
    && e.status !== 'Đã nghỉ việc' && (!company || e.company === company)).sort((a, b) => `${a.company} ${a.name}`.localeCompare(`${b.company} ${b.name}`));

  const { data: trips } = useBookings();
  const { data: face } = useFaceLogs(month);
  const { data: fixes } = useAttFixes(month);
  const grid = useMemo(() => computeMonth(people, att, leaves, config, month, trips, face, fixes), [people, att, leaves, month, config, trips, face, fixes]);
  const [pick, setPick] = useState(null);
  // Ngày đang có đề nghị chờ duyệt (nghỉ / công tác / bổ sung công) của tôi
  const pendingOn = (d) => onlyMe && (leaves.some((l) => l.ownerEmail === email && ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung'].includes(l.status) && l.from <= d && l.to >= d)
    || trips.some((t) => t.ownerEmail === email && ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung'].includes(t.status) && String(t.start).slice(0, 10) <= d && String(t.end).slice(0, 10) >= d)
    || fixes.some((x) => x.ownerEmail === email && x.date === d && ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung'].includes(x.status)));

  const shift = (n) => { const [y, m] = month.split('-').map(Number); setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)); };
  const toggleLock = async () => {
    const locking = !lock;
    if (!window.confirm(locking ? `Khóa sổ công tháng ${month.slice(5)}/${month.slice(0, 4)}? Sau khi khóa không ai chấm/sửa công tháng này được.` : 'Mở lại sổ công tháng này?')) return;
    await setDoc(doc(db, 'attendanceLocks', month), { month, locked: locking, by: email, byName: profile.name, at: serverTimestamp() });
    audit(locking ? 'Khóa sổ công' : 'Mở sổ công', month, '', profile);
  };
  const doExport = () => exportSheets(`BangCong_${month}`, {
    'Bảng công': grid.map(({ e, cells, cong, P, KL, L, other }) => ({
      'Mã NV': e.code || '', 'Họ tên': e.name, 'Công ty': e.company, 'Phòng ban': deptName(e.departmentId),
      ...Object.fromEntries(days.map((d, i) => [`${d.slice(8)}`, cells[i].s])),
      'Ngày công': cong, 'Phép (P)': P, 'Không lương (KL)': KL, 'Lễ (L)': L, 'Nghỉ khác': other,
    })),
    'Ký hiệu': [
      { 'Ký hiệu': 'X', 'Ý nghĩa': 'Đủ công (cấp trên xác nhận)' }, { 'Ký hiệu': '½', 'Ý nghĩa': 'Nửa công' }, { 'Ký hiệu': 'CT', 'Ý nghĩa': 'Công tác' },
      { 'Ký hiệu': 'P', 'Ý nghĩa': 'Nghỉ phép năm' }, { 'Ký hiệu': 'KL', 'Ý nghĩa': 'Nghỉ không lương' }, { 'Ký hiệu': 'Ô', 'Ý nghĩa': 'Nghỉ ốm' },
      { 'Ký hiệu': 'TS', 'Ý nghĩa': 'Thai sản' }, { 'Ký hiệu': 'R', 'Ý nghĩa': 'Nghỉ việc riêng có lương (cưới, tang)' }, { 'Ký hiệu': 'NB', 'Ý nghĩa': 'Nghỉ bù' },
      { 'Ký hiệu': 'L', 'Ý nghĩa': 'Nghỉ lễ' }, { 'Ký hiệu': '?', 'Ý nghĩa': 'Đã bấm đi làm, chờ cấp trên xác nhận (chưa tính công)' }, { 'Ký hiệu': '•', 'Ý nghĩa': 'Có dữ liệu máy chấm công, chưa xác nhận (chưa tính công)' },
    ],
  });
  const totalPend = grid.reduce((s, r) => s + r.pend, 0);

  return <>
    <div className="filters" style={onlyMe ? { marginTop: 14 } : undefined}>
      <button className="btn sm" onClick={() => shift(-1)}>‹</button>
      <b>Tháng {month.slice(5)}/{month.slice(0, 4)}</b>
      <button className="btn sm" onClick={() => shift(1)}>›</button>
      {!onlyMe && <Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>}
      {lock ? <span className="badge red">🔒 Đã khóa sổ</span> : <span className="badge green">Đang mở</span>}
      {canLock && !onlyMe && <button className="btn sm" onClick={toggleLock}>{lock ? '🔓 Mở lại sổ' : '🔒 Khóa sổ công'}</button>}
      <button className="btn sm" onClick={doExport}>⬇ Excel</button>
    </div>
    <ErrorBox error={error} />
    {!onlyMe && totalPend > 0 && <div className="warn-box" style={{ marginBottom: 10 }}>Còn {totalPend} ngày công đang chờ cấp trên xác nhận (ký hiệu ?), chưa được tính vào ngày công.</div>}
    {onlyMe && grid[0] && (
      <div className="stats">
        <Stat label="Ngày công đã xác nhận" value={fmtNum(grid[0].cong)} tone="green" />
        <Stat label="Nghỉ phép (P)" value={fmtNum(grid[0].P)} />
        <Stat label="Không lương (KL)" value={fmtNum(grid[0].KL)} tone={grid[0].KL ? 'red' : ''} />
        <Stat label="Chờ xác nhận" value={grid[0].pend} tone={grid[0].pend ? 'amber' : ''} />
      </div>
    )}
    <div className="table-wrap">
      {grid.length === 0 ? <Empty /> : (
        <table className="cal att">
          <thead><tr><th>Nhân viên</th>{days.map((d) => <th key={d} className={hol.has(d) ? 'off' : ''}>{d.slice(8)}<div>{WD[weekday(d)]}</div></th>)}
            <th className="num">Công</th><th className="num">P</th><th className="num">KL</th><th className="num">L</th></tr></thead>
          <tbody>{grid.map(({ e, cells, cong, P, KL, L }) => (
            <tr key={e.email}>
              <td className="nowrap">{e.name}<div className="small">{e.company}</div></td>
              {cells.map((c, i) => { const pd = !c.s && pendingOn(days[i]); return <td key={i} className={'a-' + (pd ? 'wait' : c.cls) + (onlyMe ? ' clickable' : '')} title={pd ? 'Đang có đề nghị chờ duyệt' : c.t || (onlyMe ? 'Bấm để bổ sung công / xin nghỉ / công tác' : '')} onClick={onlyMe ? () => setPick({ d: days[i], c }) : undefined}>{pd ? '⏳' : c.s}</td>; })}
              <td className="num"><b>{fmtNum(cong)}</b></td><td className="num">{fmtNum(P)}</td><td className="num">{fmtNum(KL)}</td><td className="num">{L}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
    {onlyMe && <p className="small" style={{ marginTop: 8 }}>👉 <b>Bấm vào một ngày</b> để xin nghỉ phép, nghỉ không lương, đi công tác hoặc bổ sung / giải trình công (quên chấm, máy lỗi, làm bên ngoài). ⏳ = đang chờ duyệt.</p>}
    {pick && <DayModal date={pick.d} cell={pick.c} fixes={fixes} onClose={() => setPick(null)} />}
    <p className="small" style={{ marginTop: 8 }}>X đủ công · ½ nửa công · CT công tác (gồm ngày đi theo Đề nghị công tác đã duyệt) · P phép · KL không lương · Ô ốm · TS thai sản · R việc riêng · NB nghỉ bù · L lễ · ? chờ xác nhận · • có dữ liệu máy chấm công, chưa xác nhận. Công mỗi ngày tính theo ca làm việc của từng người (ca nửa ngày = 0.5).</p>
  </>;
}
