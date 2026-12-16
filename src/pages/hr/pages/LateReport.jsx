import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import { collection, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { useBookings, useLeaves } from '../lib/pending';
import { attMethod, attMethodLabel, dayPlan, shiftLabel } from '../lib/shifts';
import { addDays, daysBetween, fmtDate, fmtNum, monthEnd, monthStart, today, WD, weekday } from '../lib/utils';
import DataTable from '../components/DataTable';
import { Stat } from '../components/ui';

// ===== Báo cáo đi trễ / về sớm =====
// So giờ vào – ra (máy chấm công khuôn mặt; người tự chấm trên app thì lấy giờ bấm xác nhận) với ca làm việc của từng người.
const toMin = (t) => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; };
const hm = (mins) => (mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}` : `${mins}'`);

// Phân tích 1 người 1 ngày
export function analyzeDay(e, d, { config, face, att, leaves, trips, fixes = [] }) {
  const plan = dayPlan(e, d, config);
  const fl = face.find((x) => x.ownerEmail === e.email && x.date === d);
  const ar = att.find((x) => x.ownerEmail === e.email && x.date === d);
  const lv = leaves.find((l) => l.ownerEmail === e.email && l.status === 'Đã duyệt' && l.from <= d && l.to >= d);
  const tr = trips.find((t) => ['Đã duyệt', 'Hoàn tất'].includes(t.status) && [t.forDirector ? t.directorEmail : t.ownerEmail, ...(t.travelers || []), t.driverEmail].includes(e.email)
    && String(t.start).slice(0, 10) <= d && String(t.actualEnd || t.end).slice(0, 10) >= d);
  const method = attMethod(e, config);
  const fx = fixes.find((x) => x.ownerEmail === e.email && x.date === d && x.status === 'Đã duyệt');
  const tin = fl?.in || (method !== 'machine' ? ar?.checkIn : '') || '';
  const tout = fl?.out || ar?.checkOut || '';
  const src = fl?.in ? 'Máy' : tin ? 'App' : '';
  const row = { e, d, plan, tin, tout, src, late: 0, early: 0, issues: [], note: '' };
  if (plan.off) { if (tin) row.note = plan.holiday ? 'Đi làm ngày lễ' : 'Đi làm ngày nghỉ'; row.skip = !tin; return row; }
  if (lv && !lv.half) { row.note = `Nghỉ ${lv.type}`; row.skip = true; return row; }
  if (tr) { row.note = `Công tác ${tr.toPlace}`; row.skip = !tin; return row; }
  if (fx && !fl?.in) { row.tin = fx.in || ''; row.tout = fx.out || ''; row.src = 'Bổ sung'; row.note = `Bổ sung công đã duyệt: ${fx.kind}`; return row; }
  if (!tin) {
    if (d < today()) { row.issues.push('Không có dữ liệu chấm công'); row.absent = true; }
    else row.skip = true;
    return row;
  }
  const graceIn = Number(config.lateGraceMin ?? 5);
  const graceOut = Number(config.earlyGraceMin ?? 0);
  const start = toMin(plan.shift.start); const end = toMin(plan.shift.end);
  const lateMin = toMin(tin) - start;
  if (!(lv?.half === 'sáng') && lateMin > graceIn) { row.late = lateMin; row.issues.push(`Trễ ${hm(lateMin)}`); }
  if (src === 'Máy' || tout) {
    if (!tout || tout === tin) { if (d < today()) { row.issues.push('Thiếu giờ ra'); row.noOut = true; } }
    else {
      const earlyMin = end - toMin(tout);
      if (!(lv?.half === 'chiều') && earlyMin > graceOut) { row.early = earlyMin; row.issues.push(`Về sớm ${hm(earlyMin)}`); }
    }
  }
  if (lv?.half) row.note = `Nghỉ buổi ${lv.half}`;
  if (method === 'app' && !fl) row.note = [row.note, 'Tự chấm trên app (không có giờ ra)'].filter(Boolean).join(' · ');
  return row;
}

export default function LateReport({ onlyMe }) {
  const { email, can, employees, config, deptName } = useApp();
  const seeAll = can('attendanceAll');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today() < monthEnd() ? today() : monthEnd());
  const [company, setCompany] = useState('');
  const [method, setMethod] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(true);
  const { data: face } = useQuery(() => (seeAll ? query(collection(db, 'faceLogs'), where('date', '>=', from), where('date', '<=', to)) : query(collection(db, 'faceLogs'), where('watchers', 'array-contains', email))), [from, to, seeAll, email]);
  const { data: att } = useQuery(() => (seeAll ? query(collection(db, 'attendance'), where('date', '>=', from), where('date', '<=', to)) : query(collection(db, 'attendance'), where('watchers', 'array-contains', email))), [from, to, seeAll, email]);
  const { data: leaves } = useLeaves();
  const { data: trips } = useBookings();

  const { data: fixes } = useQuery(() => (seeAll && !onlyMe ? query(collection(db, 'attRequests'), where('date', '>=', from), where('date', '<=', to)) : query(collection(db, 'attRequests'), where('watchers', 'array-contains', email))), [from, to, seeAll, email, onlyMe]);
  const people = employees.filter((e) => e.status !== 'Đã nghỉ việc' && (onlyMe ? e.email === email : (seeAll || e.managerEmail === email || e.email === email))
    && (!company || e.company === company) && (!method || attMethod(e, config) === method));
  const days = from && to && to >= from ? daysBetween(from, to) : [];

  const { detail, summary, totals } = useMemo(() => {
    const ctx = { config, face, att, leaves, trips, fixes };
    const det = []; const sum = [];
    people.forEach((e) => {
      const s = { e, work: 0, lateN: 0, lateM: 0, earlyN: 0, earlyM: 0, noOut: 0, absent: 0 };
      days.forEach((d) => {
        const r = analyzeDay(e, d, ctx);
        if (r.skip) return;
        if (r.tin) s.work++;
        if (r.late) { s.lateN++; s.lateM += r.late; }
        if (r.early) { s.earlyN++; s.earlyM += r.early; }
        if (r.noOut) s.noOut++;
        if (r.absent) s.absent++;
        det.push(r);
      });
      sum.push(s);
    });
    const t = sum.reduce((a, s) => ({ lateN: a.lateN + s.lateN, lateM: a.lateM + s.lateM, earlyN: a.earlyN + s.earlyN, earlyM: a.earlyM + s.earlyM, noOut: a.noOut + s.noOut, absent: a.absent + s.absent }), { lateN: 0, lateM: 0, earlyN: 0, earlyM: 0, noOut: 0, absent: 0 });
    return { detail: det, summary: sum, totals: t };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people.length, days.length, from, to, face, att, leaves, trips, fixes, config, company, method]);

  const shownDetail = onlyIssues ? detail.filter((r) => r.issues.length) : detail;
  const shownSummary = onlyIssues ? summary.filter((s) => s.lateN || s.earlyN || s.noOut || s.absent) : summary;

  return <>
    <div className="filters">
      <span className="small">Từ</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <span className="small">đến</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      <button className="btn sm" onClick={() => { setFrom(monthStart()); setTo(today()); }}>Tháng này</button>
      <button className="btn sm" onClick={() => { const p = addDays(monthStart(), -1); setFrom(monthStart(p)); setTo(monthEnd(p)); }}>Tháng trước</button>
      {!onlyMe && <><Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>
      <Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="">Mọi hình thức chấm công</option><option value="machine">Máy chấm công</option><option value="app">Tự chấm trên app</option><option value="both">Cả hai</option></Select></>}
      <label className="small"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Chỉ hiện người / ngày có vi phạm</label>
    </div>
    <div className="stats">
      <Stat label="Lượt đi trễ" value={totals.lateN} sub={`Tổng ${hm(totals.lateM)}`} tone={totals.lateN ? 'red' : 'green'} />
      <Stat label="Lượt về sớm" value={totals.earlyN} sub={`Tổng ${hm(totals.earlyM)}`} tone={totals.earlyN ? 'amber' : 'green'} />
      <Stat label="Thiếu giờ ra" value={totals.noOut} sub="Chỉ chấm 1 lần trong ngày" tone={totals.noOut ? 'amber' : ''} />
      <Stat label="Ngày làm việc không có dữ liệu" value={totals.absent} sub="Không chấm, không có đơn nghỉ / công tác" tone={totals.absent ? 'red' : ''} />
    </div>
    <p className="small">Theo ca làm việc của từng người. Trễ khi vào sau giờ bắt đầu ca quá <b>{config.lateGraceMin ?? 5} phút</b>; về sớm khi ra trước giờ kết thúc ca quá <b>{config.earlyGraceMin ?? 0} phút</b> (đổi ở Cài đặt → Ca làm việc). Bỏ qua ngày nghỉ theo lịch, ngày lễ, ngày có đơn nghỉ cả ngày đã duyệt, ngày đi công tác; nghỉ buổi sáng không tính trễ, nghỉ buổi chiều không tính về sớm.</p>

    {!onlyMe && <h4 className="section-title">Tổng hợp theo nhân viên</h4>}
    {!onlyMe && <DataTable id="late_summary" rows={shownSummary} rowKey={(s) => s.e.email} exportName={`DiTreVeSom_TongHop_${from}_${to}`} empty="Không có vi phạm trong khoảng này 🎉"
      columns={[
        { key: 'code', label: 'Mã NV', hidden: true, value: (s) => s.e.code || '' },
        { key: 'name', label: 'Nhân viên', value: (s) => s.e.name, render: (s) => <><b>{s.e.name}</b><div className="small">{s.e.company}{s.e.departmentId ? ` · ${deptName(s.e.departmentId)}` : ''}</div></> },
        { key: 'dept', label: 'Phòng ban', hidden: true, value: (s) => deptName(s.e.departmentId) },
        { key: 'method', label: 'Chấm công', value: (s) => attMethodLabel(attMethod(s.e, config)), render: (s) => <span className="small">{attMethodLabel(attMethod(s.e, config))}</span> },
        { key: 'work', label: 'Ngày có chấm', num: true, value: (s) => s.work },
        { key: 'lateN', label: 'Số lần trễ', num: true, value: (s) => s.lateN, render: (s) => <b style={{ color: s.lateN ? 'var(--red)' : undefined }}>{s.lateN}</b> },
        { key: 'lateM', label: 'Tổng phút trễ', num: true, value: (s) => s.lateM, render: (s) => (s.lateM ? hm(s.lateM) : '') },
        { key: 'lateAvg', label: 'Trễ TB / lần (phút)', num: true, hidden: true, value: (s) => (s.lateN ? Math.round(s.lateM / s.lateN) : 0) },
        { key: 'earlyN', label: 'Số lần về sớm', num: true, value: (s) => s.earlyN, render: (s) => <b style={{ color: s.earlyN ? 'var(--amber)' : undefined }}>{s.earlyN}</b> },
        { key: 'earlyM', label: 'Tổng phút về sớm', num: true, value: (s) => s.earlyM, render: (s) => (s.earlyM ? hm(s.earlyM) : '') },
        { key: 'noOut', label: 'Thiếu giờ ra', num: true, value: (s) => s.noOut },
        { key: 'absent', label: 'Ngày không dữ liệu', num: true, value: (s) => s.absent, render: (s) => <span style={{ color: s.absent ? 'var(--red)' : undefined }}>{s.absent}</span> },
        { key: 'rate', label: 'Tỷ lệ đúng giờ', value: (s) => (s.work ? `${fmtNum(((s.work - s.lateN) / s.work) * 100)}%` : ''), sort: (s) => (s.work ? (s.work - s.lateN) / s.work : 0) },
      ]} />}

    <h4 className="section-title">Chi tiết từng ngày</h4>
    <DataTable id={onlyMe ? 'late_detail_me' : 'late_detail'} rows={shownDetail} rowKey={(r) => r.d + r.e.email} exportName={`DiTreVeSom_ChiTiet_${from}_${to}`} empty="Không có dữ liệu"
      columns={[
        { key: 'date', label: 'Ngày', nowrap: true, value: (r) => `${WD[weekday(r.d)]} ${fmtDate(r.d)}`, sort: (r) => r.d },
        { key: 'name', label: 'Nhân viên', value: (r) => r.e.name },
        { key: 'company', label: 'Công ty', hidden: true, value: (r) => r.e.company || '' },
        { key: 'shift', label: 'Ca', nowrap: true, value: (r) => (r.plan.off ? 'Nghỉ' : shiftLabel(r.plan.shift)) },
        { key: 'in', label: 'Giờ vào', value: (r) => r.tin, render: (r) => <span style={{ color: r.late ? 'var(--red)' : undefined, fontWeight: r.late ? 600 : undefined }}>{r.tin}</span> },
        { key: 'out', label: 'Giờ ra', value: (r) => r.tout, render: (r) => <span style={{ color: r.early ? 'var(--amber)' : undefined, fontWeight: r.early ? 600 : undefined }}>{r.tout}</span> },
        { key: 'src', label: 'Nguồn', hidden: true, value: (r) => r.src },
        { key: 'late', label: 'Trễ (phút)', num: true, value: (r) => r.late || 0, render: (r) => (r.late ? <b style={{ color: 'var(--red)' }}>{r.late}</b> : '') },
        { key: 'early', label: 'Về sớm (phút)', num: true, value: (r) => r.early || 0, render: (r) => (r.early ? <b style={{ color: 'var(--amber)' }}>{r.early}</b> : '') },
        { key: 'issues', label: 'Vi phạm', value: (r) => r.issues.join('; '), render: (r) => r.issues.map((x) => <span key={x} className={'badge ' + (/Trễ|không có/i.test(x) ? 'red' : 'amber')} style={{ marginRight: 4 }}>{x}</span>) },
        { key: 'note', label: 'Ghi chú', value: (r) => r.note, render: (r) => <span className="small">{r.note}</span> },
      ]} />
  </>;
}
