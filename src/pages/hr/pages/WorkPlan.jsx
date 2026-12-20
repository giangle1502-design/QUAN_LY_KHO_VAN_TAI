import Select from '../../../components/Select';
import { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { collection, deleteDoc, doc, FieldPath, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { addRecord, patchRecord } from '../lib/data';
import { DEFAULT_GROUPS, dueRule, FREQS, occurrences, periodLabel, PRIORITIES, TASK_STATUSES } from '../lib/tasks';
import { addDays, fmtDate, fmtNum, monthEnd, monthStart, norm, today, weekStart } from '../lib/utils';
import { exportSheets, sampleTemplate } from '../lib/excel';
import DataTable from '../components/DataTable';
import { confirmDelete, Empty, ErrorBox, Field, Modal, Stat, Tabs } from '../components/ui';
import { CustomInputs, customCols, SelectAdd, useFieldDefs, useOptions } from '../components/Fields';
import NumInput from '../../../components/NumInput';


const qStart = (d = today()) => `${d.slice(0, 4)}-${String(Math.floor((Number(d.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
const RANGES = [
  ['Hôm nay', () => [today(), today()]],
  ['Tuần này', () => [weekStart(), addDays(weekStart(), 6)]],
  ['Tháng này', () => [monthStart(), monthEnd()]],
  ['Quý này', () => { const s = qStart(); const [y, m] = s.split('-').map(Number); return [s, monthEnd(`${y}-${String(m + 2).padStart(2, '0')}-01`)]; }],
];
const pct = (a, b) => (b ? fmtNum((a / b) * 100) + '%' : '–');

function useTasks() {
  const { email, can } = useApp();
  return useQuery(() => (can('tasksAll') ? collection(db, 'workTasks') : query(collection(db, 'workTasks'), where('watchers', 'array-contains', email))), [email, can('tasksAll')]);
}

// Người mà tôi được giao việc: lãnh đạo/KTT/admin → tất cả; trưởng phòng → nhân viên dưới quyền; còn lại → chính mình
function useAssignable() {
  const { email, can, employees } = useApp();
  const active = employees.filter((e) => e.status !== 'Đã nghỉ việc');
  if (can('tasksAll')) return active;
  if (can('tasksAssignTeam')) return active.filter((e) => e.email === email || e.managerEmail === email);
  return active.filter((e) => e.email === email);
}

export default function WorkPlan() {
  const { email, can, config, empName } = useApp();
  const { data: tasks, error } = useTasks();
  const assignable = useAssignable();
  const seeOthers = (can('tasksAll') || can('tasksAssignTeam'));
  const [tab, setTab] = useState('todo');
  const [range, setRange] = useState(() => { const [f, t] = RANGES[1][1](); return { from: f, to: t }; });
  const [who, setWho] = useState(seeOthers ? '' : email);
  const [group, setGroup] = useState('');
  const [show, setShow] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const [noteFor, setNoteFor] = useState(null);
  const [showHelp, setShowHelp] = useState(false);

  const groups = useOptions('taskGroups', config.taskGroups?.length ? config.taskGroups : DEFAULT_GROUPS);
  const scoped = tasks.filter((t) => (!who || t.ownerEmail === who) && (!group || t.group === group)
    && (!q || norm(`${t.title} ${t.description} ${t.ownerName}`).includes(norm(q))));
  const occ = useMemo(() => occurrences(scoped, range.from, range.to, config)
    .sort((a, b) => (a.done - b.done) || String(a.due).localeCompare(String(b.due)) || a.task.title.localeCompare(b.task.title)), [scoped, range, config]);
  const total = occ.length;
  const done = occ.filter((o) => o.done).length;
  const late = occ.filter((o) => o.late).length;
  const overdue = occ.filter((o) => o.overdue).length;
  const list = occ.filter((o) => !show || (show === 'done' ? o.done : show === 'overdue' ? o.overdue : show === 'late' ? o.late : !o.done));

  return (
    <>
      <div className="page-head">
        <h1>📋 Kế hoạch công việc</h1>
        <div className="actions">
          <button className="btn" onClick={() => setShowHelp(!showHelp)}>❔ Hướng dẫn</button>
          <button className="btn primary" onClick={() => setEdit({})}>+ Thêm việc</button>
        </div>
      </div>
      {showHelp && <Help onClose={() => setShowHelp(false)} />}
      <Tabs value={tab} onChange={setTab} tabs={[['todo', 'Việc cần làm', overdue], ['list', 'Danh sách việc'], ['report', 'Báo cáo']]} />
      <div className="filters">
        {tab !== 'list' && <>
          <div className="presets">{RANGES.map(([l, fn]) => { const [f, t] = fn(); return <button key={l} className={'chip' + (range.from === f && range.to === t ? ' on' : '')} onClick={() => setRange({ from: f, to: t })}>{l}</button>; })}</div>
          <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <span>→</span>
          <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </>}
        {seeOthers && (
          <Select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Tất cả người thực hiện</option>
            {[...new Set(tasks.map((t) => t.ownerEmail))].map((e) => <option key={e} value={e}>{empName(e)}</option>)}
          </Select>
        )}
        <Select value={group} onChange={(e) => setGroup(e.target.value)}><option value="">Tất cả nhóm việc</option>{groups.map((g) => <option key={g}>{g}</option>)}</Select>
        <input placeholder="Tìm việc…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ErrorBox error={error} />

      {tab === 'todo' && <>
        <div className="stats">
          <Stat label="Tổng việc trong kỳ" value={total} onClick={() => setShow('')} active={!show} />
          <Stat label="Đã hoàn thành" value={done} sub={`${pct(done, total)} · trễ hạn ${late}`} tone="green" onClick={() => setShow('done')} active={show === 'done'} />
          <Stat label="Chưa làm" value={total - done} tone="amber" onClick={() => setShow('open')} active={show === 'open'} />
          <Stat label="Quá hạn chưa làm" value={overdue} tone="red" onClick={() => setShow('overdue')} active={show === 'overdue'} />
        </div>
        {total > 0 && <div className="progress" style={{ height: 8, marginBottom: 14 }}><div style={{ width: pct(done, total) }} /></div>}
        <div className="table-wrap">
          {list.length === 0 ? <Empty text={tasks.length ? 'Không có việc nào trong kỳ này' : 'Chưa có việc. Bấm "+ Thêm việc" hoặc nhập Excel ở tab Danh sách việc.'} /> : (
            <table>
              <thead><tr><th style={{ width: 36 }}>Xong</th><th>Công việc</th>{seeOthers && <th>Người làm</th>}<th>Kỳ</th><th>Hạn</th><th>Trạng thái</th><th></th></tr></thead>
              <tbody>
                {list.map((o) => (
                  <tr key={o.task.id + o.key} className={o.done ? 'row-done' : ''}>
                    <td><Tick o={o} /></td>
                    <td><b>{o.task.title}</b>{o.task.priority === 'Gấp' || o.task.priority === 'Cao' ? <span className={'badge ' + (o.task.priority === 'Gấp' ? 'red' : 'amber')} style={{ marginLeft: 6 }}>{o.task.priority}</span> : null}
                      <div className="small">{[o.task.group, o.task.company, o.task.description].filter(Boolean).join(' · ')}</div>
                      {o.note && <div className="small">📝 {o.note}</div>}</td>
                    {seeOthers && <td>{o.task.ownerName}{o.task.createdBy !== o.task.ownerEmail && <div className="small">Giao bởi {empName(o.task.createdBy)}</div>}</td>}
                    <td className="nowrap small">{periodLabel(o.task, o.key)}</td>
                    <td className="nowrap">{fmtDate(o.due)}</td>
                    <td>{o.done ? <span className={'badge ' + (o.late ? 'amber' : 'green')}>{o.late ? 'Xong trễ' : 'Xong'} {fmtDate(o.doneDate)}</span>
                      : o.overdue ? <span className="badge red">Quá hạn</span> : o.key === 'once' && o.task.status === 'Đang làm' ? <span className="badge blue">Đang làm {o.progress ? `${o.progress}%` : ''}</span> : <span className="badge">Chưa làm</span>}</td>
                    <td className="nowrap"><button className="btn sm" onClick={() => setNoteFor(o)}>Cập nhật</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </>}

      {tab === 'list' && <TaskList tasks={scoped} onEdit={setEdit} assignable={assignable} groups={groups} />}
      {tab === 'report' && <Report occ={occ} range={range} />}

      {edit && <TaskForm initial={edit} assignable={assignable} groups={groups} onClose={() => setEdit(null)} />}
      {noteFor && <UpdateModal o={noteFor} onClose={() => setNoteFor(null)} />}
    </>
  );
}

async function setCompletion(t, key, value, profile) {
  if (key === 'once') {
    await patchRecord('workTasks', t.id, value ? { status: 'Hoàn thành', progress: 100, completedDate: value.date, doneNote: value.note || t.doneNote || '' } : { status: 'Đang làm', completedDate: '', progress: 0 }, profile);
    return;
  }
  await updateDoc(doc(db, 'workTasks', t.id), new FieldPath('completions', key),
    value ? { done: true, date: value.date, note: value.note || '', by: profile.email, byName: profile.name } : { done: false },
    'updatedAt', serverTimestamp(), 'updatedBy', profile.email);
}

function Tick({ o }) {
  const { profile, email, can } = useApp();
  const allowed = o.task.ownerEmail === email || o.task.createdBy === email || can('tasksAll');
  const toggle = async () => {
    if (o.done && !window.confirm('Bỏ đánh dấu hoàn thành?')) return;
    await setCompletion(o.task, o.key, o.done ? null : { date: today(), note: o.note }, profile);
  };
  return <input type="checkbox" className="tick" disabled={!allowed} checked={o.done} onChange={toggle} title={o.done ? 'Bỏ hoàn thành' : 'Đánh dấu hoàn thành hôm nay'} />;
}

function UpdateModal({ o, onClose }) {
  const { profile } = useApp();
  const once = o.key === 'once';
  const [f, setF] = useState({ done: o.done, date: o.doneDate || today(), note: o.note || '', status: o.task.status || 'Mới', progress: o.task.progress || 0 });
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      if (once && !f.done) await patchRecord('workTasks', o.task.id, { status: f.status, progress: Number(f.progress) || 0, doneNote: f.note }, profile);
      else await setCompletion(o.task, o.key, f.done ? { date: f.date, note: f.note } : null, profile);
      onClose();
    } catch (e2) { setErr(e2.message); }
  };
  return (
    <Modal title={`${o.task.title} · ${periodLabel(o.task, o.key)}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="small">Hạn: {fmtDate(o.due)} · {dueRule(o.task)}</p>
        <div className="form-grid">
          <Field label="Hoàn thành"><label><input type="checkbox" checked={f.done} onChange={(e) => setF({ ...f, done: e.target.checked })} /> Đã xong</label></Field>
          {f.done && <Field label="Ngày hoàn thành"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>}
          {once && !f.done && <>
            <Field label="Trạng thái"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{TASK_STATUSES.filter((s) => s !== 'Hoàn thành').map((s) => <option key={s}>{s}</option>)}</Select></Field>
            <Field label="Tiến độ (%)"><NumInput min="0" max="100" value={f.progress} onChange={(e) => setF({ ...f, progress: e.target.value })} /></Field>
          </>}
          <Field label="Ghi chú / kết quả" full><textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="VD: Đã nộp tờ khai, mã giao dịch…; vướng chờ chứng từ NCC…" /></Field>
        </div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary">Lưu</button></div>
      </form>
    </Modal>
  );
}

function TaskForm({ initial, assignable, groups, onClose }) {
  const { email, profile, config, employees, can } = useApp();
  const cf = useFieldDefs('tasks');
  const [f, setF] = useState({ title: '', description: '', group: groups[0], company: '', ownerEmail: email, frequency: 'Hằng tháng', startDate: today(), endDate: '', dueDate: '', dueDay: 28, dueMonth: 3, priority: 'Bình thường', status: 'Mới', custom: {}, ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const canEdit = !initial.id || initial.createdBy === email || can('tasksAll');
  const owners = assignable.some((x) => x.email === f.ownerEmail) ? assignable : [...assignable, employees.find((x) => x.email === f.ownerEmail)].filter(Boolean);

  const submit = async (e) => {
    e.preventDefault();
    if (f.frequency === 'Một lần' && !f.dueDate) return setErr('Việc một lần cần có hạn hoàn thành.');
    setBusy(true); setErr('');
    const owner = employees.find((x) => x.email === f.ownerEmail);
    const { id, createdAt, createdBy, updatedAt, updatedBy, completions, ...rest } = f;
    const payload = {
      ...rest, title: rest.title.trim(), ownerName: owner?.name || f.ownerEmail, dueDay: Number(rest.dueDay) || 0, dueMonth: Number(rest.dueMonth) || 0,
      watchers: [...new Set([f.ownerEmail, initial.createdBy || email, owner?.managerEmail].filter(Boolean))],
    };
    try {
      if (id) await patchRecord('workTasks', id, payload, profile);
      else await addRecord('workTasks', { ...payload, completions: {}, progress: 0 }, profile);
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  const remove = async () => { if (confirmDelete(`Xóa việc "${f.title}" và toàn bộ lịch sử tick?`)) { await deleteDoc(doc(db, 'workTasks', f.id)); onClose(); } };
  const once = f.frequency === 'Một lần';

  return (
    <Modal title={f.id ? 'Sửa việc' : 'Thêm việc'} onClose={onClose}>
      <form onSubmit={submit}>
        <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="form-grid">
            <Field label="Tên công việc" required full><input value={f.title} onChange={set('title')} required placeholder="VD: Kê khai thuế GTGT, Đối chiếu công nợ NCC…" /></Field>
            <Field label="Nhóm việc"><SelectAdd listKey="taskGroups" defaults={groups} value={f.group} onChange={(v) => setF({ ...f, group: v })} /></Field>
            <Field label="Công ty"><Select value={f.company} onChange={set('company')}><option value="">-- Chung --</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field label="Người thực hiện" required hint={owners.length === 1 ? 'Chỉ lãnh đạo, kế toán trưởng hoặc trưởng phòng mới giao việc cho người khác' : ''}>
              <Select value={f.ownerEmail} onChange={set('ownerEmail')}>{owners.map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}</Select>
            </Field>
            <Field label="Ưu tiên"><Select value={f.priority} onChange={set('priority')}>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}</Select></Field>
            <Field label="Tần suất" required><Select value={f.frequency} onChange={set('frequency')}>{FREQS.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            {once ? (
              <Field label="Hạn hoàn thành" required><input type="date" value={f.dueDate} onChange={set('dueDate')} required /></Field>
            ) : <>
              {f.frequency === 'Hằng tuần' && <Field label="Hạn vào thứ"><Select value={f.dueDay} onChange={set('dueDay')}>{[[1, 'Thứ Hai'], [2, 'Thứ Ba'], [3, 'Thứ Tư'], [4, 'Thứ Năm'], [5, 'Thứ Sáu'], [6, 'Thứ Bảy']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>}
              {f.frequency === 'Hằng quý' && <Field label="Tháng thứ mấy của quý"><Select value={f.dueMonth} onChange={set('dueMonth')}><option value={1}>Tháng 1 của quý</option><option value={2}>Tháng 2 của quý</option><option value={3}>Tháng 3 của quý</option></Select></Field>}
              {f.frequency === 'Hằng năm' && <Field label="Tháng hạn"><NumInput min="1" max="12" value={f.dueMonth} onChange={set('dueMonth')} /></Field>}
              {['Hằng tháng', 'Hằng quý', 'Hằng năm'].includes(f.frequency) && <Field label="Ngày hạn trong tháng" hint="Tháng ít ngày hơn thì lấy ngày cuối tháng"><NumInput min="1" max="31" value={f.dueDay} onChange={set('dueDay')} /></Field>}
              <Field label="Bắt đầu áp dụng từ"><input type="date" value={f.startDate} onChange={set('startDate')} /></Field>
              <Field label="Kết thúc (để trống = không hạn)"><input type="date" value={f.endDate} onChange={set('endDate')} /></Field>
            </>}
            <CustomInputs entity="tasks" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
            <Field label="Mô tả / hướng dẫn thực hiện" full><textarea rows={3} value={f.description} onChange={set('description')} /></Field>
          </div>
          {!once && <p className="small">{dueRule({ ...f })}</p>}
        </fieldset>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          {f.id && canEdit && <button type="button" className="btn danger" onClick={remove} style={{ marginRight: 'auto' }}>Xóa</button>}
          <button type="button" className="btn" onClick={onClose}>Đóng</button>
          {canEdit && <button className="btn primary" disabled={busy}>Lưu</button>}
        </div>
      </form>
    </Modal>
  );
}

const XCOLS = [['title', 'Công việc'], ['group', 'Nhóm việc'], ['company', 'Công ty'], ['ownerEmail', 'Email người thực hiện'], ['frequency', 'Tần suất'],
  ['dueDate', 'Hạn (việc một lần)'], ['dueDay', 'Ngày/thứ hạn trong kỳ'], ['dueMonth', 'Tháng hạn (quý/năm)'], ['startDate', 'Bắt đầu từ'], ['priority', 'Ưu tiên'], ['description', 'Mô tả']];
function toYmd(v) {
  if (!v) return '';
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; }
  const m = String(v).trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : String(v).trim();
}

function TaskList({ tasks, onEdit, assignable, groups }) {
  const { email, profile, employees, config, empName } = useApp();
  const cf = useFieldDefs('tasks');
  const [msg, setMsg] = useState('');
  const ref = useRef(null);
  const rows = [...tasks].sort((a, b) => `${a.ownerName} ${a.group} ${a.title}`.localeCompare(`${b.ownerName} ${b.group} ${b.title}`));
  const template = () => sampleTemplate('MauKeHoachCongViec', [
      { 'Công việc': 'Kê khai thuế GTGT', 'Nhóm việc': 'Thuế', 'Công ty': 'VAP', 'Email người thực hiện': email, 'Tần suất': 'Hằng tháng', 'Hạn (việc một lần)': '', 'Ngày/thứ hạn trong kỳ': 20, 'Tháng hạn (quý/năm)': '', 'Bắt đầu từ': '01/11/2026', 'Ưu tiên': 'Cao', 'Mô tả': '' },
      { 'Công việc': 'Đối chiếu số dư ngân hàng', 'Nhóm việc': 'Ngân hàng', 'Công ty': 'PLA', 'Email người thực hiện': email, 'Tần suất': 'Hằng tuần', 'Hạn (việc một lần)': '', 'Ngày/thứ hạn trong kỳ': 5, 'Tháng hạn (quý/năm)': '', 'Bắt đầu từ': '01/11/2026', 'Ưu tiên': 'Bình thường', 'Mô tả': '' },
      { 'Công việc': 'Báo cáo tài chính quý', 'Nhóm việc': 'Báo cáo', 'Công ty': 'DAM', 'Email người thực hiện': email, 'Tần suất': 'Hằng quý', 'Hạn (việc một lần)': '', 'Ngày/thứ hạn trong kỳ': 30, 'Tháng hạn (quý/năm)': 1, 'Bắt đầu từ': '01/10/2026', 'Ưu tiên': 'Cao', 'Mô tả': 'Hạn ngày 30 tháng đầu quý sau' },
      { 'Công việc': 'Quyết toán thuế TNCN', 'Nhóm việc': 'Thuế', 'Công ty': 'VAP', 'Email người thực hiện': email, 'Tần suất': 'Một lần', 'Hạn (việc một lần)': '31/03/2027', 'Ngày/thứ hạn trong kỳ': '', 'Tháng hạn (quý/năm)': '', 'Bắt đầu từ': '', 'Ưu tiên': 'Cao', 'Mô tả': '' },
  ], {
    'Công việc': 'Chữ, BẮT BUỘC. VD Kê khai thuế GTGT.',
    'Nhóm việc': `Chữ, không bắt buộc. Nên dùng: ${groups.join(' / ')}.`,
    'Công ty': 'Mã công ty, không bắt buộc. VD VAP.',
    'Email người thực hiện': 'Email, BẮT BUỘC. Phải có trong danh mục Nhân viên; bạn chỉ giao được cho người mình có quyền giao.',
    'Tần suất': `Chọn 1, BẮT BUỘC: ${FREQS.join(' / ')}.`,
    'Hạn (việc một lần)': 'Ngày dd/mm/yyyy, bắt buộc khi Tần suất = Một lần. VD 31/03/2027.',
    'Ngày/thứ hạn trong kỳ': 'Số. Hằng tuần: 1=Thứ Hai … 6=Thứ Bảy. Hằng tháng/quý/năm: ngày trong tháng (1–31).',
    'Tháng hạn (quý/năm)': 'Số. Hằng quý: 1, 2 hoặc 3 (tháng thứ mấy của quý). Hằng năm: 1–12.',
    'Bắt đầu từ': 'Ngày dd/mm/yyyy, không bắt buộc. Việc định kỳ sinh từ ngày này.',
    'Ưu tiên': `Chọn 1, không bắt buộc: ${PRIORITIES.join(' / ')}.`,
    'Mô tả': 'Chữ, không bắt buộc.',
  });
  const importFile = async (file) => {
    setMsg('');
    try {
      const wb = XLSX.read(await file.arrayBuffer());
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      const map = Object.fromEntries(XCOLS.map(([k, l]) => [norm(l), k]));
      const allowed = new Set(assignable.map((x) => x.email));
      const bad = [];
      const items = raw.map((r) => Object.fromEntries(Object.entries(r).map(([h, v]) => [map[norm(h)], v]).filter(([k]) => k))).filter((r) => String(r.title || '').trim());
      const b = writeBatch(db);
      let n = 0;
      items.forEach((r, i) => {
        const owner = String(r.ownerEmail || email).trim().toLowerCase();
        const emp = employees.find((x) => x.email === owner);
        const freq = FREQS.find((x) => norm(x) === norm(r.frequency)) || 'Một lần';
        if (!emp || !allowed.has(owner)) { bad.push(`dòng ${i + 2} (${owner})`); return; }
        b.set(doc(collection(db, 'workTasks')), {
          title: String(r.title).trim(), group: String(r.group || 'Khác').trim(), company: String(r.company || '').trim(), ownerEmail: owner, ownerName: emp.name,
          frequency: freq, dueDate: toYmd(r.dueDate), dueDay: Number(r.dueDay) || (freq === 'Hằng tuần' ? 5 : 28), dueMonth: Number(r.dueMonth) || (freq === 'Hằng quý' ? 3 : 12),
          startDate: toYmd(r.startDate) || today(), endDate: '', priority: PRIORITIES.find((p) => norm(p) === norm(r.priority)) || 'Bình thường',
          description: String(r.description || '').trim(), status: 'Mới', progress: 0, completions: {},
          watchers: [...new Set([owner, email, emp.managerEmail].filter(Boolean))],
          createdBy: email, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email,
        });
        n++;
      });
      if (n) await b.commit();
      setMsg(`Đã nhập ${n} việc.${bad.length ? ` Bỏ qua ${bad.length} dòng vì người thực hiện không có trong danh mục hoặc bạn không có quyền giao: ${bad.slice(0, 5).join(', ')}` : ''}`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const doExport = () => exportSheets(`KeHoachCongViec_${today()}`, {
    'Kế hoạch': rows.map((t) => ({ 'Công việc': t.title, 'Nhóm việc': t.group, 'Công ty': t.company, 'Người thực hiện': t.ownerName, 'Tần suất': t.frequency, 'Hạn': dueRule(t), 'Bắt đầu từ': fmtDate(t.startDate), 'Ưu tiên': t.priority, 'Trạng thái': t.frequency === 'Một lần' ? t.status : 'Định kỳ', 'Mô tả': t.description, ...customCols(cf, t, empName) })),
  });
  return <>
    <div className="actions" style={{ marginBottom: 10 }}>
      <button className="btn" onClick={template}>📄 File mẫu Excel</button>
      <button className="btn" onClick={() => ref.current.click()}>⬆ Nhập Excel</button>
      <input ref={ref} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; }} />
      <button className="btn" onClick={doExport}>⬇ Xuất Excel</button>
    </div>
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}
    <div className="table-wrap">
      {rows.length === 0 ? <Empty /> : (
        <table>
          <thead><tr><th>Công việc</th><th>Nhóm</th><th>Công ty</th><th>Người thực hiện</th><th>Tần suất · hạn</th><th>Ưu tiên</th><th></th></tr></thead>
          <tbody>{rows.map((t) => (
            <tr key={t.id} className={t.status === 'Hủy' ? 'muted' : ''}>
              <td><b>{t.title}</b>{t.description && <div className="small">{t.description}</div>}</td>
              <td>{t.group}</td><td>{t.company}</td><td>{t.ownerName}</td>
              <td><span className="badge blue">{t.frequency}</span><div className="small">{dueRule(t)}</div></td>
              <td>{t.priority}</td>
              <td><button className="btn sm" onClick={() => onEdit(t)}>Sửa</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
    <p className="small" style={{ marginTop: 8 }}>Muốn thêm nhóm việc: Cài đặt → Nhóm việc.</p>
  </>;
}

function Report({ occ, range }) {
  const by = (keyFn) => {
    const m = new Map();
    occ.forEach((o) => {
      const k = keyFn(o);
      if (!m.has(k)) m.set(k, { k, total: 0, done: 0, onTime: 0, late: 0, overdue: 0, open: 0 });
      const s = m.get(k);
      s.total++;
      if (o.done) { s.done++; if (o.late) s.late++; else s.onTime++; } else if (o.overdue) s.overdue++; else s.open++;
    });
    return [...m.values()].sort((a, b) => String(a.k).localeCompare(String(b.k)));
  };
  const people = by((o) => o.task.ownerName || o.task.ownerEmail);
  const groups = by((o) => o.task.group || 'Khác');
  const overdueList = occ.filter((o) => o.overdue).sort((a, b) => a.due.localeCompare(b.due));
  const Table = ({ title, rows, label, id }) => (
    <>
      <h4 className="section-title">{title}</h4>
      <DataTable id={id} rows={rows} rowKey={(r) => r.k} exportName={`BaoCao_${id}_${range.from}_${range.to}`}
        columns={[
          { key: 'k', label, value: (r) => r.k, render: (r) => <b>{r.k}</b> },
          { key: 'total', label: 'Tổng việc', num: true, value: (r) => r.total },
          { key: 'onTime', label: 'Xong đúng hạn', num: true, value: (r) => r.onTime, render: (r) => <span style={{ color: 'var(--green)' }}>{r.onTime}</span> },
          { key: 'late', label: 'Xong trễ', num: true, value: (r) => r.late, render: (r) => <span style={{ color: 'var(--amber)' }}>{r.late}</span> },
          { key: 'overdue', label: 'Quá hạn chưa làm', num: true, value: (r) => r.overdue, render: (r) => <span style={{ color: r.overdue ? 'var(--red)' : undefined }}>{r.overdue}</span> },
          { key: 'open', label: 'Chưa đến hạn', num: true, value: (r) => r.open },
          { key: 'pct', label: 'Hoàn thành', value: (r) => pct(r.done, r.total), sort: (r) => (r.total ? r.done / r.total : 0), render: (r) => <div className="gift-bar"><div className="progress"><div style={{ width: pct(r.done, r.total) }} /></div><span>{pct(r.done, r.total)}</span></div> },
          { key: 'pctOnTime', label: 'Tỷ lệ đúng hạn', hidden: true, value: (r) => pct(r.onTime, r.onTime + r.late + r.overdue), sort: (r) => (r.onTime + r.late + r.overdue ? r.onTime / (r.onTime + r.late + r.overdue) : 0) },
        ]} />
    </>
  );
  const exportIt = () => exportSheets(`BaoCaoCongViec_${range.from}_${range.to}`, {
    'Theo người': people.map((s) => ({ 'Người thực hiện': s.k, 'Tổng việc': s.total, 'Xong đúng hạn': s.onTime, 'Xong trễ': s.late, 'Quá hạn chưa làm': s.overdue, 'Chưa đến hạn': s.open, 'Hoàn thành': pct(s.done, s.total) })),
    'Theo nhóm việc': groups.map((s) => ({ 'Nhóm việc': s.k, 'Tổng việc': s.total, 'Xong đúng hạn': s.onTime, 'Xong trễ': s.late, 'Quá hạn chưa làm': s.overdue, 'Chưa đến hạn': s.open, 'Hoàn thành': pct(s.done, s.total) })),
    'Chi tiết': occ.map((o) => ({ 'Công việc': o.task.title, 'Người thực hiện': o.task.ownerName, Nhóm: o.task.group, 'Công ty': o.task.company, Kỳ: periodLabel(o.task, o.key), Hạn: fmtDate(o.due), 'Ngày xong': fmtDate(o.doneDate), 'Tình trạng': o.done ? (o.late ? 'Xong trễ' : 'Xong đúng hạn') : o.overdue ? 'Quá hạn' : 'Chưa đến hạn', 'Ghi chú': o.note })),
  });
  if (!occ.length) return <div className="table-wrap"><Empty text="Không có việc nào trong kỳ" /></div>;
  return <>
    <div className="actions"><button className="btn" onClick={exportIt}>⬇ Xuất báo cáo Excel</button></div>
    <Table id="wp_people" title={`Theo người thực hiện (${fmtDate(range.from)} – ${fmtDate(range.to)})`} rows={people} label="Người thực hiện" />
    <Table id="wp_groups" title="Theo nhóm việc" rows={groups} label="Nhóm việc" />
    {overdueList.length > 0 && <>
      <h4 className="section-title" style={{ color: 'var(--red)' }}>Việc quá hạn chưa làm ({overdueList.length})</h4>
      <div className="table-wrap"><table><thead><tr><th>Công việc</th><th>Người làm</th><th>Kỳ</th><th>Hạn</th><th className="num">Trễ (ngày)</th></tr></thead>
        <tbody>{overdueList.map((o) => {
          const lateDays = Math.round((Date.parse(today()) - Date.parse(o.due)) / 86400000);
          return <tr key={o.task.id + o.key}><td>{o.task.title}</td><td>{o.task.ownerName}</td><td className="small">{periodLabel(o.task, o.key)}</td><td>{fmtDate(o.due)}</td><td className="num">{lateDays}</td></tr>;
        })}</tbody></table></div>
    </>}
  </>;
}

function Help({ onClose }) {
  return (
    <div className="card help-card">
      <div className="row-between"><b>📘 Hướng dẫn sử dụng Kế hoạch công việc</b><button className="btn ghost sm" onClick={onClose}>✕</button></div>
      <ol>
        <li><b>Lập danh sách việc:</b> bấm <b>+ Thêm việc</b>, hoặc vào tab <b>Danh sách việc</b> → tải <b>File mẫu Excel</b>, điền rồi <b>Nhập Excel</b>.</li>
        <li><b>Việc định kỳ</b> (hằng ngày / tuần / tháng / quý / năm) chỉ cần tạo 1 lần; app tự sinh việc cho từng kỳ với hạn tương ứng. <b>Việc một lần</b> cần có hạn hoàn thành.</li>
        <li><b>Tick hoàn thành:</b> tab <b>Việc cần làm</b>, chọn kỳ (Hôm nay / Tuần này / Tháng này / Quý này), tick ô <b>Xong</b>. Bấm <b>Cập nhật</b> để ghi chú kết quả, đổi ngày hoàn thành, hoặc cập nhật tiến độ việc một lần.</li>
        <li><b>Giao việc:</b> Giám đốc, Phó GĐ, Kế toán trưởng giao được cho mọi người; Trưởng phòng giao cho nhân viên dưới quyền. Người được giao thấy việc trong danh sách của mình.</li>
        <li><b>Báo cáo:</b> tab <b>Báo cáo</b> thống kê theo người và theo nhóm việc: xong đúng hạn, xong trễ, quá hạn chưa làm, % hoàn thành; xuất Excel.</li>
      </ol>
    </div>
  );
}
