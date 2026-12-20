import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { SUPER_ADMINS } from '../firebase';
import { roleLabel } from '../lib/roles';
import { useLeaves } from '../lib/pending';
import { addRecord, audit } from '../lib/data';
import * as XLSX from 'xlsx';
import { arrayUnion, doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { annualEntitlement, buildSteps, canAct, firstLog, leaveBalance, leaveDays, OPEN, overlaps, resubmit, stepWho, watchersOf } from '../lib/flow';
import { addDays, daysBetween, fmtDate, fmtNum, monthEnd, monthStart, norm, today, WD, weekday } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import Approval from '../components/Approval';
import { CustomInputs, customCols, SelectAdd, showValue, useFieldDefs } from '../components/Fields';

import { Empty, ErrorBox, Field, Modal, Stat, StatusBadge, Tabs } from '../components/ui';
import DataTable, { fieldColumns } from '../components/DataTable';
import NumInput from '../../../components/NumInput';

export default function Leave() {
  const { email, roles, can, me, config, empName, deptName, employees } = useApp();
  const { data, error } = useLeaves();
  const cfLeave = useFieldDefs('leave');
  const seeAll = can('viewAllLeave');
  const [tab, setTab] = useState('mine');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);

  const bal = leaveBalance({ ...me, email }, data, config);
  const todo = data.filter((d) => canAct(d, email, roles));
  const base = tab === 'mine' ? data.filter((d) => d.ownerEmail === email) : tab === 'todo' ? todo : data;
  const rows = base
    .filter((d) => !status || d.status === status)
    .filter((d) => !q || norm(`${d.ownerName} ${d.type} ${d.reason}`).includes(norm(q)))
    .sort((a, b) => String(b.from).localeCompare(String(a.from)));
  const viewing = view && data.find((d) => d.id === view);

  const cfL = cfLeave;
  const doExport = () => exportSheets(`NghiPhep_${today()}`, {
    'Đơn nghỉ phép': rows.map((d) => ({
      'Nhân viên': d.ownerName, 'Công ty': d.company, 'Phòng ban': deptName(d.departmentId), 'Loại nghỉ': d.type,
      'Từ ngày': fmtDate(d.from), 'Đến ngày': fmtDate(d.to), 'Nửa ngày': d.half || '', 'Số ngày': d.days, 'Lý do': d.reason,
      'Người nhận bàn giao': empName(d.handoverTo), 'Trạng thái': d.status, ...customCols(cfL, d, empName),
    })),
  });

  return (
    <>
      <div className="page-head">
        <h1>🏖️ Nghỉ phép</h1>
        <div className="actions">
          <button className="btn primary" onClick={() => setForm({})}>+ Xin nghỉ phép</button>
        </div>
      </div>
      <div className="stats">
        <Stat label={bal.opening ? `Số dư phép đầu kỳ (${fmtDate(bal.opening.date)})` : `Phép năm ${today().slice(0, 4)} được hưởng`} value={fmtNum(bal.total)}
          sub={[bal.opening ? 'Do Nhân sự nhập khi bắt đầu dùng app' : me?.carryOver ? `Gồm ${fmtNum(me.carryOver)} ngày chuyển từ năm trước` : 'ngày', bal.adjust ? `điều chỉnh ${bal.adjust > 0 ? '+' : ''}${fmtNum(bal.adjust)}` : ''].filter(Boolean).join(' · ')} />
        <Stat label="Đã nghỉ (đã duyệt)" value={fmtNum(bal.used)} tone="amber" />
        <Stat label="Đang chờ duyệt" value={fmtNum(bal.pending)} />
        <Stat label="Còn lại" value={fmtNum(bal.left)} tone={bal.left < 0 ? 'red' : 'green'} sub={bal.pending ? `Sau khi duyệt đơn chờ: ${fmtNum(bal.leftAfterPending)}` : ''} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[
        ['mine', 'Đơn của tôi'], ['todo', 'Chờ tôi duyệt', todo.length], ...(seeAll ? [['all', 'Tất cả đơn']] : []), ['cal', 'Lịch nghỉ'], ...(seeAll ? [['bal', 'Số dư phép']] : []),
      ]} />
      <ErrorBox error={error} />
      {tab === 'bal' ? <BalanceTab leaves={data} /> : tab === 'cal' ? <LeaveCalendar leaves={data} employees={employees} /> : <>
        <div className="filters">
          <input placeholder="Tìm tên, loại nghỉ, lý do…" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tất cả trạng thái</option>
            {['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung', 'Đã duyệt', 'Từ chối', 'Đã hủy'].map((s) => <option key={s}>{s}</option>)}
          </Select>
        </div>
        <DataTable id="leave" rows={rows} exportName={`NghiPhep_${today()}`} empty={tab === 'todo' ? 'Không có đơn nào chờ bạn duyệt' : 'Chưa có đơn nghỉ'}
          columns={[
            { key: 'name', label: 'Nhân viên', value: (d) => d.ownerName, render: (d) => <>{d.ownerName}<div className="small">{d.company}{d.departmentId && ` · ${deptName(d.departmentId)}`}</div></> },
            { key: 'company', label: 'Công ty', hidden: true, value: (d) => d.company || '' },
            { key: 'dept', label: 'Phòng ban', hidden: true, value: (d) => deptName(d.departmentId) },
            { key: 'type', label: 'Loại nghỉ', value: (d) => d.type },
            { key: 'from', label: 'Từ ngày', nowrap: true, value: (d) => fmtDate(d.from), sort: (d) => d.from, render: (d) => <>{fmtDate(d.from)}{d.half && <div className="small">Buổi {d.half}</div>}</> },
            { key: 'to', label: 'Đến ngày', nowrap: true, value: (d) => fmtDate(d.to), sort: (d) => d.to },
            { key: 'days', label: 'Số ngày', num: true, value: (d) => d.days, render: (d) => fmtNum(d.days) },
            { key: 'reason', label: 'Lý do', value: (d) => d.reason || '' },
            { key: 'handover', label: 'Người nhận bàn giao', hidden: true, value: (d) => empName(d.handoverTo) },
            { key: 'step', label: 'Đang ở bước', value: (d) => { const st = d.steps?.[d.currentStep]; return OPEN.includes(d.status) && st ? `${st.label} · ${stepWho(st, empName)}` : ''; }, render: (d) => { const st = d.steps?.[d.currentStep]; return <span className="small">{OPEN.includes(d.status) && st ? `${st.label} · ${stepWho(st, empName)}` : ''}</span>; } },
            { key: 'status', label: 'Trạng thái', value: (d) => d.status, render: (d) => <StatusBadge s={d.status} /> },
            ...fieldColumns(cfLeave, empName),
          ]}
          actions={(d) => <>
            {canAct(d, email, roles) ? <button className="btn sm primary" onClick={() => setView(d.id)}>Duyệt</button> : <button className="btn sm" onClick={() => setView(d.id)}>Xem</button>}
            {d.ownerEmail === email && d.status === 'Chờ bổ sung' && <>{' '}<button className="btn sm primary" onClick={() => setForm(d)}>Bổ sung & gửi lại</button></>}
          </>} />
      </>}
      {form && <LeaveForm initial={form} leaves={data} onClose={() => setForm(null)} />}
      {viewing && (
        <Modal title={`Đơn nghỉ · ${viewing.ownerName}`} onClose={() => setView(null)}>
          <LeaveDetail d={viewing} />
          <Approval coll="leaveRequests" d={viewing} onDone={() => setView(null)} />
        </Modal>
      )}
    </>
  );
}

function LeaveDetail({ d }) {
  const { empName, deptName } = useApp();
  const cf = useFieldDefs('leave');
  return (
    <div className="detail-grid">
      <div><span>Loại nghỉ</span>{d.type}</div>
      <div><span>Thời gian</span>{fmtDate(d.from)}{d.to !== d.from && ` → ${fmtDate(d.to)}`}{d.half && ` (buổi ${d.half})`}</div>
      <div><span>Số ngày</span>{fmtNum(d.days)}</div>
      <div><span>Công ty / Phòng ban</span>{d.company} {d.departmentId && `· ${deptName(d.departmentId)}`}</div>
      <div><span>Người nhận bàn giao</span>{empName(d.handoverTo) || '—'}</div>
      <div><span>Số dư phép lúc gửi</span>{d.balanceAtSubmit != null ? fmtNum(d.balanceAtSubmit) : '—'}</div>
      <div className="full"><span>Lý do</span>{d.reason || '—'}</div>
      {d.handoverNote && <div className="full"><span>Nội dung bàn giao</span>{d.handoverNote}</div>}
      {cf.map((f) => <div key={f.key}><span>{f.label}</span>{showValue(f, d.custom?.[f.key], empName) || '—'}</div>)}
    </div>
  );
}

export function LeaveForm({ initial, leaves, onClose }) {
  const { email, me, profile, config, employees, perms, empName } = useApp();
  const isResubmit = !!initial.id;
  const cf = useFieldDefs('leave');
  const [f, setF] = useState({ type: 'Phép năm', from: today(), to: today(), half: '', reason: '', handoverTo: '', handoverNote: '', custom: {}, ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const type = config.leaveTypes.find((t) => t.name === f.type) || {};
  const days = leaveDays(f.from, f.to, f.half, config, { ...me, email });
  const flowSteps = buildSteps(perms.flows.leave, { ...me, email }, { days, employees, superAdmins: SUPER_ADMINS, roleLabel });
  const bal = leaveBalance({ ...me, email }, leaves.filter((l) => l.id !== initial.id), config, (f.from || today()).slice(0, 4));

  // Cảnh báo trùng lịch trong phòng ban
  const deptPeople = employees.filter((e) => e.departmentId && e.departmentId === me?.departmentId && e.status !== 'Đã nghỉ việc');
  const overlapping = leaves.filter((l) => l.ownerEmail !== email && l.departmentId && l.departmentId === me?.departmentId
    && ['Đã duyệt', 'Chờ duyệt', 'Đang duyệt'].includes(l.status) && overlaps(f.from, addDays(f.to, 1), l.from, addDays(l.to, 1)));
  const overPct = deptPeople.length ? ((new Set(overlapping.map((l) => l.ownerEmail)).size + 1) / deptPeople.length) * 100 : 0;

  const warnings = [];
  if (type.deduct && days > bal.leftAfterPending) warnings.push(`Vượt số dư phép: còn ${fmtNum(bal.leftAfterPending)} ngày (đã trừ đơn đang chờ), đơn này ${fmtNum(days)} ngày.`);
  if (type.max && days > type.max) warnings.push(`Loại "${type.name}" tối đa ${type.max} ngày.`);
  if (overlapping.length && overPct > (config.deptOverlapPct || 30)) warnings.push(`Phòng ban sẽ nghỉ cùng lúc ${fmtNum(overPct, 0)}% nhân sự: ${[...new Set(overlapping.map((l) => l.ownerName))].join(', ')}.`);
  else if (overlapping.length) warnings.push(`Cùng thời gian, trong phòng còn ${[...new Set(overlapping.map((l) => l.ownerName))].join(', ')} nghỉ.`);
  if (type.doc) warnings.push(`Loại "${type.name}" cần giấy tờ kèm theo — nộp bản giấy cho Nhân sự (tải tệp lên sẽ có khi bật Firebase Storage).`);

  const submit = async (e) => {
    e.preventDefault();
    if (f.to < f.from) return setErr('Đến ngày phải sau hoặc bằng Từ ngày.');
    if (days <= 0) return setErr('Khoảng thời gian này không có ngày làm việc nào.');
    setBusy(true); setErr('');
    const payload = {
      type: f.type, from: f.from, to: f.to, half: f.from === f.to ? f.half : '', days, reason: f.reason.trim(),
      handoverTo: f.handoverTo, handoverNote: f.handoverNote.trim(), custom: f.custom || {}, balanceAtSubmit: type.deduct ? bal.left : null,
    };
    try {
      if (isResubmit) await resubmit('leaveRequests', initial, payload, 'Đã bổ sung', profile);
      else {
        const steps = flowSteps;
        await addRecord('leaveRequests', {
          ...payload, ownerEmail: email, ownerName: profile.name, company: me?.company || '', departmentId: me?.departmentId || '',
          steps, currentStep: 0, status: 'Chờ duyệt', round: 1, watchers: watchersOf(email, steps), history: firstLog(profile),
        }, profile);
      }
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };

  return (
    <Modal title={isResubmit ? 'Bổ sung & gửi lại đơn nghỉ' : 'Xin nghỉ phép'} onClose={onClose}>
      <form onSubmit={submit}>
        {isResubmit && initial.returnNote && <div className="warn-box">Người duyệt yêu cầu: {initial.returnNote}</div>}
        <div className="balance-line">Phép năm còn lại: <b>{fmtNum(bal.left)}</b> ngày {bal.pending > 0 && <span className="small">(đang chờ duyệt {fmtNum(bal.pending)})</span>}</div>
        <div className="form-grid">
          <Field label="Loại nghỉ" required>
            <Select value={f.type} onChange={set('type')}>{config.leaveTypes.map((t) => <option key={t.name}>{t.name}</option>)}</Select>
          </Field>
          <Field label="Từ ngày" required><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} required /></Field>
          <Field label="Đến ngày" required><input type="date" value={f.to} min={f.from} onChange={set('to')} required /></Field>
          {f.from === f.to && (
            <Field label="Nghỉ nửa ngày">
              <Select value={f.half} onChange={set('half')}><option value="">Cả ngày</option><option value="sáng">Buổi sáng</option><option value="chiều">Buổi chiều</option></Select>
            </Field>
          )}
          <Field label="Số ngày (tự tính)" hint="Đã trừ Chủ nhật, ngày lễ; thứ Bảy theo cài đặt công ty"><input value={fmtNum(days)} readOnly /></Field>
          <Field label="Người nhận bàn giao">
            <Select value={f.handoverTo} onChange={set('handoverTo')}>
              <option value="">-- Chọn --</option>
              {employees.filter((x) => x.email !== email && x.status !== 'Đã nghỉ việc').map((x) => <option key={x.email} value={x.email}>{x.name}{x.company ? ` (${x.company})` : ''}</option>)}
            </Select>
          </Field>
          <Field label="Lý do" full required><textarea rows={2} value={f.reason} onChange={set('reason')} required /></Field>
          <Field label="Nội dung bàn giao công việc" full><textarea rows={2} value={f.handoverNote} onChange={set('handoverNote')} placeholder="Các việc cần người nhận xử lý thay, khách hàng cần theo dõi…" /></Field>
          <CustomInputs entity="leave" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
        </div>
        {warnings.map((w) => <div key={w} className="warn-box">⚠ {w}</div>)}
        {!isResubmit && <div className="small" style={{ marginTop: 8 }}>Luồng duyệt: {flowSteps.map((s) => `${s.label} (${stepWho(s, empName)})`).join(' → ')}</div>}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button className="btn primary" disabled={busy}>{isResubmit ? 'Gửi lại' : 'Gửi duyệt'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Lịch nghỉ phép theo tháng: hàng = nhân viên có nghỉ, cột = ngày
function LeaveCalendar({ leaves }) {
  const { departments, config } = useApp();
  const [month, setMonth] = useState(monthStart());
  const [dept, setDept] = useState('');
  const [company, setCompany] = useState('');
  const days = daysBetween(month, monthEnd(month));
  const hol = new Set(config.holidays || []);
  const list = leaves.filter((l) => ['Đã duyệt', 'Chờ duyệt', 'Đang duyệt'].includes(l.status) && l.from <= days[days.length - 1] && l.to >= days[0]
    && (!dept || l.departmentId === dept) && (!company || l.company === company));
  const people = useMemo(() => {
    const m = new Map();
    list.forEach((l) => { if (!m.has(l.ownerEmail)) m.set(l.ownerEmail, { name: l.ownerName, items: [] }); m.get(l.ownerEmail).items.push(l); });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [list]);
  const shift = (n) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); setMonth(d.toISOString().slice(0, 10)); };
  return <>
    <div className="filters">
      <button className="btn sm" onClick={() => shift(-1)}>‹</button>
      <b>Tháng {month.slice(5, 7)}/{month.slice(0, 4)}</b>
      <button className="btn sm" onClick={() => shift(1)}>›</button>
      <Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>
      <Select value={dept} onChange={(e) => setDept(e.target.value)}><option value="">Tất cả phòng ban</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.company} · {d.name}</option>)}</Select>
      <span className="small"><span className="cal-dot ok" /> Đã duyệt <span className="cal-dot wait" /> Chờ duyệt</span>
    </div>
    <div className="table-wrap">
      {people.length === 0 ? <Empty text="Không có ai nghỉ trong tháng này" /> : (
        <table className="cal">
          <thead><tr><th>Nhân viên</th>{days.map((d) => <th key={d} className={weekday(d) === 0 || hol.has(d) ? 'off' : ''}>{d.slice(8)}<div>{WD[weekday(d)]}</div></th>)}</tr></thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.name}>
                <td className="nowrap">{p.name}</td>
                {days.map((d) => {
                  const l = p.items.find((x) => x.from <= d && x.to >= d);
                  return <td key={d} className={(weekday(d) === 0 || hol.has(d) ? 'off ' : '') + (l ? (l.status === 'Đã duyệt' ? 'cal-ok' : 'cal-wait') : '')} title={l ? `${l.type}${l.half ? ' (buổi ' + l.half + ')' : ''} · ${l.status}` : ''}>{l ? (l.half ? '½' : 'P') : ''}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  </>;
}


// ===== Số dư phép: HR nhập số dư đầu kỳ khi bắt đầu dùng app, điều chỉnh cộng/trừ, xuất/nhập Excel =====
function toYmd(v) {
  if (!v) return '';
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; }
  const m = String(v).trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : String(v).trim();
}

function BalanceTab({ leaves }) {
  const { employees, config, profile, can, deptName } = useApp();
  const canHR = can('editLeaveBalance');
  const [year, setYear] = useState(today().slice(0, 4));
  const [q, setQ] = useState('');
  const [company, setCompany] = useState('');
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState('');
  const rows = employees.filter((e) => e.status !== 'Đã nghỉ việc' && (!company || e.company === company) && (!q || norm(`${e.name} ${e.code}`).includes(norm(q))))
    .map((e) => ({ e, b: leaveBalance(e, leaves, config, year) }));
  const missing = rows.filter((r) => !r.b.opening && year === today().slice(0, 4) && r.e.startDate && r.e.startDate < `${year}-01-01`).length;

  const doExport = () => exportSheets(`SoDuPhep_${year}`, {
    'Số dư phép': rows.map(({ e, b }) => ({
      'Mã NV': e.code || '', 'Họ tên': e.name, Email: e.email, 'Công ty': e.company, 'Phòng ban': deptName(e.departmentId), 'Ngày vào làm': fmtDate(e.startDate),
      'Số phép còn lại': '', 'Tính đến ngày': '',
      'Hiện tại – Đầu kỳ/Được hưởng': b.base, 'Điều chỉnh': b.adjust, 'Đã nghỉ (app)': b.used, 'Chờ duyệt': b.pending, 'Còn lại': b.left,
    })),
    'Hướng dẫn': [
      { 'Bước': 1, 'Nội dung': 'Điền cột "Số phép còn lại" = số ngày phép năm mỗi người CÒN LẠI theo sổ sách cũ (Excel, sổ tay…).' },
      { 'Bước': 2, 'Nội dung': 'Điền cột "Tính đến ngày" (dd/mm/yyyy) = ngày bắt đầu dùng app, VD 01/11/2026. Đơn nghỉ từ ngày này trở đi sẽ trừ vào số dư.' },
      { 'Bước': 3, 'Nội dung': 'Lưu file → app Nhân sự → Nghỉ phép → Số dư phép → Nhập Excel số dư đầu kỳ. Dòng để trống "Số phép còn lại" sẽ được bỏ qua.' },
    ],
  });
  const importFile = async (file) => {
    setMsg('');
    try {
      const wb = XLSX.read(await file.arrayBuffer());
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      const pick = (r, label) => { const k = Object.keys(r).find((h) => norm(h) === norm(label)); return k ? r[k] : ''; };
      const b = writeBatch(db); let n = 0; const bad = [];
      raw.forEach((r, i) => {
        const em = String(pick(r, 'Email')).trim().toLowerCase();
        const left = pick(r, 'Số phép còn lại');
        if (left === '' || left == null) return;
        const date = toYmd(pick(r, 'Tính đến ngày')) || today();
        if (!employees.some((e) => e.email === em)) { bad.push(`dòng ${i + 2}`); return; }
        b.update(doc(db, 'hrEmployees', em), { leaveOpenYear: date.slice(0, 4), leaveOpenDate: date, leaveOpenLeft: num(left), updatedAt: serverTimestamp(), updatedBy: profile.email });
        n++;
      });
      if (n) await b.commit();
      audit('Nhập số dư phép đầu kỳ', `${n} người`, '', profile);
      setMsg(`Đã cập nhật số dư đầu kỳ cho ${n} người.${bad.length ? ` Bỏ qua ${bad.join(', ')} vì email không có trong danh mục.` : ''}`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };

  return <>
    <div className="card help-card">
      <b>Cách đưa số phép cũ vào app (làm 1 lần khi bắt đầu)</b>
      <ol>
        <li>Bấm <b>⬇ Tải danh sách</b> → điền cột <b>Số phép còn lại</b> của từng người theo sổ cũ và <b>Tính đến ngày</b> (ngày bắt đầu dùng app).</li>
        <li>Bấm <b>⬆ Nhập Excel số dư đầu kỳ</b>. Hoặc bấm <b>Sửa</b> ở từng dòng để nhập tay.</li>
        <li>Từ đó app tự trừ các đơn nghỉ được duyệt <b>từ ngày đó trở đi</b>. Sang năm sau, app tự tính lại theo phép năm tiêu chuẩn + thâm niên + phép chuyển năm trước.</li>
        <li>Cần cộng/trừ phép (thưởng phép, trừ phép nghỉ không đơn, phép tồn được chuyển…) thì dùng <b>Điều chỉnh</b> — có ghi lý do và người làm.</li>
      </ol>
    </div>
    <div className="filters">
      <Select value={year} onChange={(e) => setYear(e.target.value)}>{[Number(today().slice(0, 4)) - 1, Number(today().slice(0, 4)), Number(today().slice(0, 4)) + 1].map((y) => <option key={y}>{y}</option>)}</Select>
      <Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>
      <input placeholder="Tìm nhân viên…" value={q} onChange={(e) => setQ(e.target.value)} />
      <button className="btn sm" onClick={doExport}>⬇ Tải danh sách (Excel)</button>
      {canHR && <label className="btn sm">⬆ Nhập Excel số dư đầu kỳ<input type="file" hidden accept=".xlsx,.xls" onChange={(e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; }} /></label>}
    </div>
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}
    {missing > 0 && <div className="warn-box" style={{ marginBottom: 10 }}>{missing} nhân viên vào làm trước năm {year} chưa có số dư đầu kỳ — số phép đang tính theo cả năm, chưa trừ phép đã nghỉ trước khi dùng app.</div>}
    <DataTable id="leave_balance" rows={rows} rowKey={(r) => r.e.email} exportName={`SoDuPhep_${year}_hienthi`}
      columns={[
        { key: 'name', label: 'Nhân viên', value: (r) => r.e.name, render: ({ e }) => <><b>{e.name}</b><div className="small">{e.company}{e.startDate && ` · vào ${fmtDate(e.startDate)}`}</div></> },
        { key: 'company', label: 'Công ty', hidden: true, value: (r) => r.e.company || '' },
        { key: 'dept', label: 'Phòng ban', hidden: true, value: (r) => deptName(r.e.departmentId) },
        { key: 'start', label: 'Ngày vào làm', hidden: true, value: (r) => fmtDate(r.e.startDate), sort: (r) => r.e.startDate || '' },
        { key: 'how', label: 'Cách tính', value: (r) => (r.b.opening ? `Số dư đầu kỳ đến ${fmtDate(r.b.opening.date)}` : 'Tiêu chuẩn + thâm niên'), render: ({ b }) => <span className="small">{b.opening ? <span className="badge blue">Số dư đầu kỳ đến {fmtDate(b.opening.date)}</span> : 'Tiêu chuẩn + thâm niên'}</span> },
        { key: 'base', label: 'Đầu kỳ / Được hưởng', num: true, value: (r) => r.b.base, render: (r) => fmtNum(r.b.base) },
        { key: 'adjust', label: 'Điều chỉnh', num: true, value: (r) => r.b.adjust, render: (r) => (r.b.adjust ? (r.b.adjust > 0 ? '+' : '') + fmtNum(r.b.adjust) : '') },
        { key: 'used', label: 'Đã nghỉ', num: true, value: (r) => r.b.used, render: (r) => fmtNum(r.b.used) },
        { key: 'pending', label: 'Chờ duyệt', num: true, value: (r) => r.b.pending, render: (r) => (r.b.pending ? fmtNum(r.b.pending) : '') },
        { key: 'left', label: 'Còn lại', num: true, value: (r) => r.b.left, render: (r) => <b style={{ color: r.b.left < 0 ? 'var(--red)' : undefined }}>{fmtNum(r.b.left)}</b> },
      ]}
      actions={canHR ? ({ e }) => <button className="btn sm" onClick={() => setEdit(e)}>Sửa / Điều chỉnh</button> : null} />
    {edit && <BalanceEdit e={employees.find((x) => x.email === edit.email) || edit} year={year} leaves={leaves} onClose={() => setEdit(null)} />}
  </>;
}

function BalanceEdit({ e, year, leaves, onClose }) {
  const { profile, config } = useApp();
  const b = leaveBalance(e, leaves, config, year);
  const [open, setOpen] = useState({ on: !!b.opening, date: e.leaveOpenDate || today(), left: e.leaveOpenLeft ?? '' });
  const [adj, setAdj] = useState({ date: today(), days: '', reason: '' });
  const [err, setErr] = useState('');
  const saveOpen = async () => {
    try {
      await updateDoc(doc(db, 'hrEmployees', e.email), open.on
        ? { leaveOpenYear: open.date.slice(0, 4), leaveOpenDate: open.date, leaveOpenLeft: num(open.left), updatedAt: serverTimestamp(), updatedBy: profile.email }
        : { leaveOpenYear: '', leaveOpenDate: '', leaveOpenLeft: 0, updatedAt: serverTimestamp(), updatedBy: profile.email });
      audit('Sửa số dư phép đầu kỳ', e.email, open.on ? `${open.left} ngày đến ${open.date}` : 'Bỏ số dư đầu kỳ', profile);
      onClose();
    } catch (x) { setErr(x.message); }
  };
  const addAdj = async () => {
    if (!num(adj.days) || !adj.reason.trim()) return setErr('Nhập số ngày (+ cộng, − trừ) và lý do.');
    try {
      await updateDoc(doc(db, 'hrEmployees', e.email), { leaveAdjust: arrayUnion({ date: adj.date, days: num(adj.days), reason: adj.reason.trim(), by: profile.email, byName: profile.name, at: new Date().toISOString() }), updatedAt: serverTimestamp(), updatedBy: profile.email });
      audit('Điều chỉnh phép', e.email, `${adj.days} ngày: ${adj.reason}`, profile);
      setAdj({ date: today(), days: '', reason: '' });
    } catch (x) { setErr(x.message); }
  };
  const adjs = (e.leaveAdjust || []).filter((a) => String(a.date).startsWith(year));
  return (
    <Modal title={`Số dư phép ${year} · ${e.name}`} onClose={onClose}>
      <div className="balance-line">Hiện còn lại: <b>{fmtNum(b.left)}</b> ngày (đầu kỳ/được hưởng {fmtNum(b.base)}{b.adjust ? `, điều chỉnh ${fmtNum(b.adjust)}` : ''}, đã nghỉ {fmtNum(b.used)})</div>
      <h4 className="section-title">1. Số dư đầu kỳ (khi bắt đầu dùng app)</h4>
      <label><input type="checkbox" checked={open.on} onChange={(x) => setOpen({ ...open, on: x.target.checked })} /> Dùng số dư đầu kỳ thay cho cách tính tiêu chuẩn của năm {open.date.slice(0, 4)}</label>
      {open.on && <div className="form-grid" style={{ marginTop: 8 }}>
        <Field label="Số phép còn lại theo sổ cũ (ngày)" required><NumInput step="0.5" value={open.left} onChange={(x) => setOpen({ ...open, left: x.target.value })} /></Field>
        <Field label="Tính đến ngày" hint="Đơn nghỉ từ ngày này trở đi mới trừ vào số dư"><input type="date" value={open.date} onChange={(x) => setOpen({ ...open, date: x.target.value })} /></Field>
      </div>}
      {!open.on && <p className="small">Đang tính: {fmtNum(annualEntitlement(e, config, Number(year)))} ngày (tiêu chuẩn {e.annualLeaveDays || config.annualLeaveDays} + thâm niên + chuyển năm trước {fmtNum(e.carryOver || 0)}).</p>}
      <div className="actions" style={{ marginTop: 8 }}><button className="btn primary sm" onClick={saveOpen}>Lưu số dư đầu kỳ</button></div>

      <h4 className="section-title">2. Điều chỉnh cộng / trừ phép</h4>
      <div className="form-grid">
        <Field label="Ngày"><input type="date" value={adj.date} onChange={(x) => setAdj({ ...adj, date: x.target.value })} /></Field>
        <Field label="Số ngày (+ cộng / − trừ)"><NumInput step="0.5" value={adj.days} onChange={(x) => setAdj({ ...adj, days: x.target.value })} placeholder="VD 1 hoặc -0.5" /></Field>
        <Field label="Lý do" full><input value={adj.reason} onChange={(x) => setAdj({ ...adj, reason: x.target.value })} placeholder="VD: Thưởng phép, trừ phép nghỉ không xin phép ngày…" /></Field>
      </div>
      <div className="actions" style={{ marginTop: 8 }}><button className="btn sm" onClick={addAdj}>+ Thêm điều chỉnh</button></div>
      {adjs.length > 0 && <div style={{ marginTop: 8 }}>{adjs.map((a, i) => <div key={i} className="small">{fmtDate(a.date)} · <b>{a.days > 0 ? '+' : ''}{fmtNum(a.days)}</b> · {a.reason} · {a.byName}</div>)}</div>}
      {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}
      <div className="form-actions"><button className="btn" onClick={onClose}>Đóng</button></div>
    </Modal>
  );
}
