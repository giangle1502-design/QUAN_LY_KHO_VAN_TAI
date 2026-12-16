import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import { DT24, T24 } from '../components/Time24';
import { arrayUnion, collection, deleteDoc, doc, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { fmtDate, fmtNum, fmtTs, norm, today } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import { CustomInputs, customCols, SelectAdd, useFieldDefs } from '../components/Fields';
import { confirmDelete, Empty, ErrorBox, Field, Modal, Stat, Tabs } from '../components/ui';
import DataTable, { fieldColumns } from '../components/DataTable';

// ===== Giao việc =====
// assignments/{id}: người giao → người nhận (1 hoặc nhiều), người theo dõi; hạn; ưu tiên; checklist; trao đổi; báo cáo kết quả; người giao nghiệm thu.
export const A_STATUS = ['Mới giao', 'Đang làm', 'Chờ nghiệm thu', 'Làm lại', 'Hoàn thành', 'Hủy'];
const OPEN_A = ['Mới giao', 'Đang làm', 'Chờ nghiệm thu', 'Làm lại'];
const PRIOS = ['Thấp', 'Bình thường', 'Cao', 'Gấp'];
const TONE = { 'Mới giao': 'blue', 'Đang làm': 'blue', 'Chờ nghiệm thu': 'amber', 'Làm lại': 'red', 'Hoàn thành': 'green', 'Hủy': '' };
const dueKey = (a) => `${a.dueDate || '9999-12-31'}T${a.dueTime || '23:59'}`;
export const isOverdueA = (a) => OPEN_A.includes(a.status) && a.status !== 'Chờ nghiệm thu' && a.dueDate && dueKey(a) < `${today()}T${new Date().toTimeString().slice(0, 5)}`;
const lateDone = (a) => a.status === 'Hoàn thành' && a.dueDate && String(a.doneAt || '').slice(0, 10) > a.dueDate;
const log = (profile, action, note) => ({ by: profile.email, byName: profile.name, action, note: note || '', at: new Date().toISOString() });

export function useAssignments() {
  const { email, can } = useApp();
  const all = can('viewAllAssign');
  return useQuery(() => (all ? collection(db, 'assignments') : query(collection(db, 'assignments'), where('watchers', 'array-contains', email))), [email, all]);
}
// Việc cần tôi xử lý: được giao mà chưa nhận / làm lại + việc tôi giao đang chờ nghiệm thu
export const myTodo = (list, email) => ({
  doIt: list.filter((a) => (a.assignees || []).includes(email) && ['Mới giao', 'Làm lại'].includes(a.status)),
  review: list.filter((a) => a.assignerEmail === email && a.status === 'Chờ nghiệm thu'),
});

// Ai được giao việc cho ai
function useAssignable() {
  const { email, can, employees } = useApp();
  const active = employees.filter((e) => e.status !== 'Đã nghỉ việc');
  if (can('assignAll')) return active;
  if (can('assignTeam')) return active.filter((e) => e.email === email || e.managerEmail === email);
  return active.filter((e) => e.email === email);
}

function People({ value, onChange, options, placeholder }) {
  const { employees } = useApp();
  return (
    <div>
      <Select value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
        <option value="">{placeholder}</option>
        {options.filter((e) => !value.includes(e.email)).map((e) => <option key={e.email} value={e.email}>{e.name}{e.company ? ` (${e.company})` : ''}{e.title ? ` – ${e.title}` : ''}</option>)}
      </Select>
      {value.length > 0 && <div className="tags" style={{ marginTop: 6 }}>{value.map((em) => <span key={em} className="tag">{employees.find((x) => x.email === em)?.name || em}<button type="button" onClick={() => onChange(value.filter((x) => x !== em))}>✕</button></span>)}</div>}
    </div>
  );
}

export default function Assign() {
  const { email, can, empName, config } = useApp();
  const { data, error } = useAssignments();
  const cf = useFieldDefs('assign');
  const assignable = useAssignable();
  const canGive = assignable.some((e) => e.email !== email);
  const [tab, setTab] = useState('mine');
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);
  const { doIt, review } = myTodo(data, email);

  const base = tab === 'mine' ? data.filter((a) => (a.assignees || []).includes(email))
    : tab === 'given' ? data.filter((a) => a.assignerEmail === email)
    : tab === 'follow' ? data.filter((a) => (a.followers || []).includes(email))
    : data;
  const rows = base
    .filter((a) => status === '' || (status === 'open' ? OPEN_A.includes(a.status) : status === 'overdue' ? isOverdueA(a) : a.status === status))
    .filter((a) => !who || (a.assignees || []).includes(who))
    .filter((a) => !q || norm(`${a.title} ${a.description} ${a.assignerName} ${(a.assigneeNames || []).join(' ')} ${a.group || ''}`).includes(norm(q)))
    .sort((a, b) => (OPEN_A.includes(b.status) - OPEN_A.includes(a.status)) || PRIOS.indexOf(b.priority) - PRIOS.indexOf(a.priority) || dueKey(a).localeCompare(dueKey(b)));
  const viewing = view && data.find((a) => a.id === view);
  const doExport = () => exportSheets(`GiaoViec_${today()}`, {
    'Giao việc': rows.map((a) => ({
      'Công việc': a.title, 'Nhóm': a.group || '', 'Người giao': a.assignerName, 'Người thực hiện': (a.assigneeNames || []).join(', '), 'Người theo dõi': (a.followers || []).map(empName).join(', '),
      'Ưu tiên': a.priority, 'Ngày giao': fmtDate(a.startDate), Hạn: `${fmtDate(a.dueDate)} ${a.dueTime || ''}`.trim(), 'Tiến độ %': a.progress || 0, 'Trạng thái': isOverdueA(a) ? `${a.status} (quá hạn)` : a.status,
      'Hoàn thành ngày': fmtDate(String(a.doneAt || '').slice(0, 10)), 'Kết quả': a.result || '', 'Mô tả': a.description || '', ...customCols(cf, a, empName),
    })),
  });

  return (
    <>
      <div className="page-head">
        <h1>📌 Giao việc</h1>
        <div className="actions"><button className="btn primary" onClick={() => setForm({})}>{canGive ? '+ Giao việc' : '+ Tạo việc cho tôi'}</button></div>
      </div>
      <div className="stats">
        <Stat label="Việc mới / làm lại chờ tôi nhận" value={doIt.length} tone={doIt.length ? 'amber' : ''} onClick={() => { setTab('mine'); setStatus('open'); }} />
        <Stat label="Tôi đang làm" value={data.filter((a) => (a.assignees || []).includes(email) && a.status === 'Đang làm').length} onClick={() => { setTab('mine'); setStatus('Đang làm'); }} />
        <Stat label="Quá hạn (của tôi)" value={data.filter((a) => (a.assignees || []).includes(email) && isOverdueA(a)).length} tone="red" onClick={() => { setTab('mine'); setStatus('overdue'); }} />
        <Stat label="Việc tôi giao chờ nghiệm thu" value={review.length} tone={review.length ? 'amber' : ''} onClick={() => { setTab('given'); setStatus('Chờ nghiệm thu'); }} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[
        ['mine', 'Việc của tôi', doIt.length], ['given', 'Việc tôi giao', review.length], ['follow', 'Tôi theo dõi'],
        ...(can('viewAllAssign') ? [['all', 'Tất cả']] : []), ['report', 'Báo cáo'],
      ]} />
      <ErrorBox error={error} />
      {tab === 'report' ? <Report list={data} /> : <>
        <div className="filters">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Đang mở</option><option value="overdue">Quá hạn</option><option value="">Tất cả trạng thái</option>
            {A_STATUS.map((s) => <option key={s}>{s}</option>)}
          </Select>
          {tab !== 'mine' && <Select value={who} onChange={(e) => setWho(e.target.value)}><option value="">Mọi người thực hiện</option>{[...new Set(data.flatMap((a) => a.assignees || []))].map((e) => <option key={e} value={e}>{empName(e)}</option>)}</Select>}
          <input placeholder="Tìm việc, người…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <DataTable id="assign" rows={rows} exportName={`GiaoViec_${today()}`} empty={tab === 'mine' ? 'Bạn không có việc nào ở trạng thái này' : 'Chưa có việc'} rowClass={(a) => (a.status === 'Hủy' ? 'muted' : '')}
          columns={[
            { key: 'title', label: 'Công việc', value: (a) => a.title, render: (a) => { const ck = a.checklist || []; return <><b>{a.title}</b>{['Cao', 'Gấp'].includes(a.priority) && <span className={'badge ' + (a.priority === 'Gấp' ? 'red' : 'amber')} style={{ marginLeft: 6 }}>{a.priority}</span>}<div className="small">{[a.group, a.company].filter(Boolean).join(' · ')}{(a.comments || []).length ? ` · 💬 ${a.comments.length}` : ''}{ck.length ? ` · ☑ ${ck.filter((c) => c.done).length}/${ck.length}` : ''}</div></>; } },
            { key: 'giver', label: 'Người giao', value: (a) => a.assignerName },
            { key: 'doers', label: 'Người thực hiện', value: (a) => (a.assigneeNames || []).join(', '), render: (a) => <b>{(a.assigneeNames || []).join(', ')}</b> },
            { key: 'followers', label: 'Người theo dõi', hidden: true, value: (a) => (a.followers || []).map(empName).join(', ') },
            { key: 'group', label: 'Nhóm việc', hidden: true, value: (a) => a.group || '' },
            { key: 'prio', label: 'Ưu tiên', hidden: true, value: (a) => a.priority, sort: (a) => PRIOS.indexOf(a.priority) },
            { key: 'start', label: 'Ngày giao', hidden: true, nowrap: true, value: (a) => fmtDate(a.startDate), sort: (a) => a.startDate || '' },
            { key: 'due', label: 'Hạn', nowrap: true, value: (a) => `${fmtDate(a.dueDate)} ${a.dueTime || ''}`.trim(), sort: dueKey, render: (a) => { const od = isOverdueA(a); return <span style={od ? { color: 'var(--red)', fontWeight: 600 } : undefined}>{fmtDate(a.dueDate)}{a.dueTime && ` ${a.dueTime}`}{od && <div className="small">quá hạn</div>}</span>; } },
            { key: 'progress', label: 'Tiến độ', value: (a) => (a.status === 'Hoàn thành' ? 100 : a.progress || 0), render: (a) => <div className="gift-bar" style={{ minWidth: 110 }}><div className="progress"><div style={{ width: `${a.status === 'Hoàn thành' ? 100 : a.progress || 0}%` }} /></div><span>{a.status === 'Hoàn thành' ? 100 : a.progress || 0}%</span></div> },
            { key: 'status', label: 'Trạng thái', value: (a) => (isOverdueA(a) ? `${a.status} (quá hạn)` : a.status), render: (a) => <><span className={'badge ' + TONE[a.status]}>{a.status}</span>{lateDone(a) && <div className="small">xong trễ</div>}</> },
            { key: 'result', label: 'Kết quả', hidden: true, value: (a) => a.result || '' },
            { key: 'desc', label: 'Mô tả', hidden: true, value: (a) => a.description || '' },
            ...fieldColumns(cf, empName),
          ]}
          actions={(a) => <button className={'btn sm' + ((((a.assignees || []).includes(email) && ['Mới giao', 'Làm lại'].includes(a.status)) || (a.assignerEmail === email && a.status === 'Chờ nghiệm thu')) ? ' primary' : '')} onClick={() => setView(a.id)}>Mở</button>} />
        <p className="small" style={{ marginTop: 8 }}>Việc lặp lại theo ngày/tuần/tháng/quý (kê khai thuế, đối chiếu công nợ…) nên tạo ở <b>Kế hoạch công việc</b>; Giao việc dùng cho việc phát sinh, có người giao – người nhận – nghiệm thu.</p>
      </>}
      {form && <AssignForm initial={form} assignable={assignable} cf={cf} onClose={() => setForm(null)} />}
      {viewing && <AssignView a={viewing} cf={cf} onEdit={() => { setForm(viewing); setView(null); }} onClose={() => setView(null)} />}
    </>
  );
}

function AssignForm({ initial, assignable, cf, onClose }) {
  const { email, profile, employees, config, empName } = useApp();
  const isEdit = !!initial.id;
  const [f, setF] = useState({ title: '', description: '', group: '', company: '', assignees: assignable.length === 1 ? [email] : [], followers: [], priority: 'Bình thường', startDate: today(), dueDate: '', dueTime: '', requireReview: true, separate: false, checklist: [], link: '', custom: {}, ...initial });
  const [item, setItem] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    if (!f.assignees.length) return setErr('Chọn người thực hiện.');
    if (!f.dueDate) return setErr('Chọn hạn hoàn thành.');
    if (f.dueDate < f.startDate) return setErr('Hạn phải sau ngày giao.');
    setBusy(true); setErr('');
    const managers = (list) => list.map((em) => employees.find((x) => x.email === em)?.managerEmail).filter(Boolean);
    const common = {
      title: f.title.trim(), description: f.description.trim(), group: f.group || '', company: f.company || '', priority: f.priority, startDate: f.startDate, dueDate: f.dueDate, dueTime: f.dueTime || '',
      requireReview: !!f.requireReview, link: (f.link || '').trim(), custom: f.custom || {}, followers: f.followers,
      checklist: f.checklist,
    };
    try {
      if (isEdit) {
        await updateDoc(doc(db, 'assignments', f.id), {
          ...common, assignees: f.assignees, assigneeNames: f.assignees.map(empName),
          watchers: [...new Set([f.assignerEmail, ...f.assignees, ...f.followers, ...managers(f.assignees)])],
          history: arrayUnion(log(profile, 'Sửa nội dung việc')), updatedAt: serverTimestamp(), updatedBy: email,
        });
      } else {
        const groups = f.separate && f.assignees.length > 1 ? f.assignees.map((x) => [x]) : [f.assignees];
        const b = writeBatch(db);
        groups.forEach((as) => b.set(doc(collection(db, 'assignments')), {
          ...common, assignees: as, assigneeNames: as.map(empName), assignerEmail: email, assignerName: profile.name,
          watchers: [...new Set([email, ...as, ...f.followers, ...managers(as)])],
          status: as.length === 1 && as[0] === email ? 'Đang làm' : 'Mới giao', progress: 0, comments: [], history: [log(profile, 'Giao việc')],
          createdAt: serverTimestamp(), createdBy: email, updatedAt: serverTimestamp(), updatedBy: email,
        }));
        await b.commit();
      }
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={isEdit ? 'Sửa việc' : 'Giao việc'} onClose={onClose} wide>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Tên công việc" required full><input value={f.title} onChange={set('title')} required placeholder="VD: Gửi báo giá cho khách ABC, Đối chiếu công nợ NCC X…" /></Field>
          <Field label="Người thực hiện" required full><People value={f.assignees} onChange={(v) => setF({ ...f, assignees: v })} options={assignable} placeholder="+ Chọn người thực hiện…" /></Field>
          {!isEdit && f.assignees.length > 1 && <label className="full small"><input type="checkbox" checked={f.separate} onChange={(e) => setF({ ...f, separate: e.target.checked })} /> Giao <b>riêng cho từng người</b> (mỗi người 1 việc, tự báo cáo) — bỏ tích nếu cả nhóm làm chung 1 việc</label>}
          <Field label="Người theo dõi (được xem & trao đổi)" full><People value={f.followers} onChange={(v) => setF({ ...f, followers: v })} options={employees.filter((x) => x.status !== 'Đã nghỉ việc' && !f.assignees.includes(x.email))} placeholder="+ Thêm người theo dõi…" /></Field>
          <Field label="Ngày giao"><input type="date" value={f.startDate} onChange={set('startDate')} /></Field>
          <Field label="Hạn hoàn thành" required><input type="date" value={f.dueDate} min={f.startDate} onChange={set('dueDate')} required /></Field>
          <Field label="Giờ hạn (không bắt buộc)"><T24 allowEmpty value={f.dueTime} onChange={(x) => setF({ ...f, dueTime: x })} /></Field>
          <Field label="Ưu tiên"><Select value={f.priority} onChange={set('priority')}>{PRIOS.map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Nhóm việc"><SelectAdd listKey="assignGroups" defaults={['Kinh doanh', 'Kế toán', 'Kho vận', 'Hành chính', 'Nhân sự', 'Khác']} value={f.group} onChange={(v) => setF({ ...f, group: v })} /></Field>
          <Field label="Công ty"><Select value={f.company} onChange={set('company')}><option value="">-- Chung --</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          <Field label="Mô tả / yêu cầu kết quả" full><textarea rows={3} value={f.description} onChange={set('description')} /></Field>
          <Field label="Link tài liệu (Google Drive…)" full><input value={f.link} onChange={set('link')} placeholder="https://" /></Field>
          <Field label="Các bước cần làm (checklist)" full>
            <div>
              {f.checklist.map((c, i) => <div key={i} className="ck-row"><span>☐ {c.text}</span><button type="button" className="btn sm ghost" onClick={() => setF({ ...f, checklist: f.checklist.filter((_, j) => j !== i) })}>✕</button></div>)}
              <div className="inline-add"><input value={item} onChange={(e) => setItem(e.target.value)} placeholder="Thêm bước…" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (item.trim()) { setF({ ...f, checklist: [...f.checklist, { text: item.trim(), done: false }] }); setItem(''); } } }} />
                <button type="button" className="btn sm" onClick={() => { if (item.trim()) { setF({ ...f, checklist: [...f.checklist, { text: item.trim(), done: false }] }); setItem(''); } }}>+ Thêm</button></div>
            </div>
          </Field>
          <CustomInputs entity="assign" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
          <label className="full small"><input type="checkbox" checked={f.requireReview} onChange={(e) => setF({ ...f, requireReview: e.target.checked })} /> Người giao <b>nghiệm thu</b> kết quả trước khi đóng việc (bỏ tích: người thực hiện báo xong là hoàn thành)</label>
        </div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>{isEdit ? 'Lưu' : f.separate && f.assignees.length > 1 ? `Giao ${f.assignees.length} việc` : 'Giao việc'}</button></div>
      </form>
    </Modal>
  );
}

function AssignView({ a, cf, onEdit, onClose }) {
  const { email, profile, empName, isAdmin } = useApp();
  const [msg, setMsg] = useState('');
  const [result, setResult] = useState(a.result || '');
  const [progress, setProgress] = useState(a.progress || 0);
  const [err, setErr] = useState('');
  const mineDo = (a.assignees || []).includes(email);
  const giver = a.assignerEmail === email || isAdmin;
  const open = OPEN_A.includes(a.status);
  const upd = async (patch, action, note) => {
    setErr('');
    try { await updateDoc(doc(db, 'assignments', a.id), { ...patch, ...(action ? { history: arrayUnion(log(profile, action, note)) } : {}), updatedAt: serverTimestamp(), updatedBy: email }); } catch (e) { setErr(e.message); }
  };
  const toggleCk = (i) => upd({ checklist: a.checklist.map((c, j) => (j === i ? { ...c, done: !c.done, by: profile.name } : c)) });
  const send = async () => { if (!msg.trim()) return; await upd({ comments: arrayUnion({ by: email, byName: profile.name, text: msg.trim(), at: new Date().toISOString() }) }); setMsg(''); };
  const report = () => upd(a.requireReview ? { status: 'Chờ nghiệm thu', progress: 100, result: result.trim(), reportedAt: new Date().toISOString() } : { status: 'Hoàn thành', progress: 100, result: result.trim(), doneAt: new Date().toISOString() }, 'Báo cáo hoàn thành', result.trim());
  return (
    <Modal title={a.title} onClose={onClose} wide>
      <div className="detail-grid">
        <div><span>Người giao</span>{a.assignerName}</div>
        <div><span>Người thực hiện</span><b>{(a.assigneeNames || []).join(', ')}</b></div>
        {(a.followers || []).length > 0 && <div><span>Người theo dõi</span>{a.followers.map(empName).join(', ')}</div>}
        <div><span>Hạn</span><b style={isOverdueA(a) ? { color: 'var(--red)' } : undefined}>{fmtDate(a.dueDate)}{a.dueTime && ` ${a.dueTime}`}{isOverdueA(a) && ' (quá hạn)'}</b></div>
        <div><span>Ưu tiên · Trạng thái</span>{a.priority} · <span className={'badge ' + TONE[a.status]}>{a.status}</span></div>
        {a.group && <div><span>Nhóm việc</span>{a.group}{a.company && ` · ${a.company}`}</div>}
        {a.description && <div className="full"><span>Mô tả / yêu cầu</span><div style={{ whiteSpace: 'pre-wrap' }}>{a.description}</div></div>}
        {a.link && <div className="full"><span>Tài liệu</span><a href={a.link} target="_blank" rel="noreferrer">{a.link}</a></div>}
        {cf.map((fd) => <div key={fd.key}><span>{fd.label}</span>{String(a.custom?.[fd.key] ?? '') || '—'}</div>)}
        {a.result && <div className="full"><span>Kết quả báo cáo</span><div style={{ whiteSpace: 'pre-wrap' }}>{a.result}</div></div>}
        {a.reworkNote && a.status === 'Làm lại' && <div className="full"><span>Yêu cầu làm lại</span><b style={{ color: 'var(--red)' }}>{a.reworkNote}</b></div>}
      </div>

      {(a.checklist || []).length > 0 && <>
        <h4 className="section-title">Các bước ({a.checklist.filter((c) => c.done).length}/{a.checklist.length})</h4>
        {a.checklist.map((c, i) => <label key={i} className="ck-row"><span><input type="checkbox" checked={!!c.done} disabled={!(mineDo && open)} onChange={() => toggleCk(i)} /> {c.done ? <s>{c.text}</s> : c.text}</span>{c.done && c.by && <small className="small">{c.by}</small>}</label>)}
      </>}

      {mineDo && open && (
        <div className="approve-box" style={{ marginTop: 12 }}>
          {['Mới giao', 'Làm lại'].includes(a.status) && <div className="actions"><button className="btn primary" onClick={() => upd({ status: 'Đang làm', acceptedAt: a.acceptedAt || new Date().toISOString() }, a.status === 'Làm lại' ? 'Nhận làm lại' : 'Nhận việc')}>✓ Nhận việc / bắt đầu làm</button></div>}
          {a.status !== 'Chờ nghiệm thu' && <>
            <div className="inline-add"><span className="small">Tiến độ</span><input type="range" min="0" max="100" step="10" value={progress} onChange={(e) => setProgress(Number(e.target.value))} style={{ flex: 1 }} /><b>{progress}%</b>
              <button className="btn sm" onClick={() => upd({ progress, ...(a.status !== 'Đang làm' ? { status: 'Đang làm' } : {}) }, `Cập nhật tiến độ ${progress}%`)}>Lưu tiến độ</button></div>
            <textarea rows={2} value={result} onChange={(e) => setResult(e.target.value)} placeholder="Kết quả / sản phẩm bàn giao (bắt buộc khi báo hoàn thành)" />
            <div className="actions"><button className="btn primary" disabled={!result.trim()} onClick={report}>📤 Báo cáo hoàn thành</button></div>
          </>}
          {a.status === 'Chờ nghiệm thu' && <span className="small">Đã báo cáo, đang chờ {a.assignerName} nghiệm thu.</span>}
        </div>
      )}
      {giver && a.status === 'Chờ nghiệm thu' && (
        <div className="approve-box" style={{ marginTop: 12 }}>
          <b>Nghiệm thu kết quả</b>
          <div className="actions">
            <button className="btn primary" onClick={() => upd({ status: 'Hoàn thành', doneAt: new Date().toISOString() }, 'Nghiệm thu đạt')}>✓ Đạt – hoàn thành</button>
            <button className="btn danger" onClick={() => { const n = window.prompt('Cần làm lại / bổ sung gì?', ''); if (n) upd({ status: 'Làm lại', reworkNote: n, progress: Math.min(a.progress || 0, 80) }, 'Yêu cầu làm lại', n); }}>↩ Yêu cầu làm lại</button>
          </div>
        </div>
      )}

      <h4 className="section-title">💬 Trao đổi ({(a.comments || []).length})</h4>
      <div className="comments">
        {(a.comments || []).map((c, i) => <div key={i} className={'cmt' + (c.by === email ? ' me' : '')}><b>{c.byName}</b> <span className="small">{fmtTs(c.at)}</span><div>{c.text}</div></div>)}
      </div>
      <div className="inline-add"><input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Nhập trao đổi, vướng mắc…" onKeyDown={(e) => e.key === 'Enter' && send()} /><button className="btn" onClick={send}>Gửi</button></div>
      {err && <div className="error-box">{err}</div>}

      {giver && (
        <div className="form-actions">
          {open && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={() => { const n = window.prompt('Lý do hủy việc:', ''); if (n !== null) upd({ status: 'Hủy' }, 'Hủy việc', n); }}>Hủy việc</button>}
          {!open && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={async () => { if (confirmDelete('Xóa hẳn việc này?')) { await deleteDoc(doc(db, 'assignments', a.id)); onClose(); } }}>Xóa</button>}
          {a.status === 'Hoàn thành' && <button className="btn" onClick={() => upd({ status: 'Đang làm' }, 'Mở lại việc')}>Mở lại</button>}
          {open && <button className="btn" onClick={onEdit}>Sửa</button>}
        </div>
      )}
      {a.history?.length > 0 && <details className="history"><summary>Lịch sử ({a.history.length})</summary>{[...a.history].reverse().map((h, i) => <div key={i} className="small">{fmtTs(h.at)} · <b>{h.byName}</b>: {h.action}{h.note && ` — “${h.note}”`}</div>)}</details>}
    </Modal>
  );
}

function Report({ list }) {
  const [from, setFrom] = useState(today().slice(0, 8) + '01');
  const [to, setTo] = useState(today());
  const rows = useMemo(() => {
    const m = new Map();
    list.filter((a) => a.status !== 'Hủy' && (a.dueDate || '') >= from && (a.dueDate || '') <= to).forEach((a) => {
      (a.assignees || []).forEach((em, i) => {
        const name = a.assigneeNames?.[i] || em;
        if (!m.has(em)) m.set(em, { name, total: 0, onTime: 0, late: 0, overdue: 0, doing: 0, review: 0 });
        const r = m.get(em); r.total++;
        if (a.status === 'Hoàn thành') { if (lateDone(a)) r.late++; else r.onTime++; } else if (isOverdueA(a)) r.overdue++; else if (a.status === 'Chờ nghiệm thu') r.review++; else r.doing++;
      });
    });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [list, from, to]);
  const pct = (a, b) => (b ? fmtNum((a / b) * 100) + '%' : '–');
  const doExport = () => exportSheets(`BaoCaoGiaoViec_${from}_${to}`, { 'Theo người': rows.map((r) => ({ 'Người thực hiện': r.name, 'Tổng việc': r.total, 'Xong đúng hạn': r.onTime, 'Xong trễ': r.late, 'Chờ nghiệm thu': r.review, 'Đang làm': r.doing, 'Quá hạn': r.overdue, 'Tỷ lệ đúng hạn': pct(r.onTime, r.onTime + r.late + r.overdue) })) });
  return <>
    <div className="filters"><span className="small">Việc có hạn từ</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><span>→</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <DataTable id="assign_report" rows={rows} rowKey={(r) => r.name} exportName={`BaoCaoGiaoViec_${from}_${to}`} empty="Không có việc nào có hạn trong khoảng này"
      columns={[
        { key: 'name', label: 'Người thực hiện', value: (r) => r.name, render: (r) => <b>{r.name}</b> },
        { key: 'total', label: 'Tổng việc', num: true, value: (r) => r.total },
        { key: 'onTime', label: 'Xong đúng hạn', num: true, value: (r) => r.onTime, render: (r) => <span style={{ color: 'var(--green)' }}>{r.onTime}</span> },
        { key: 'late', label: 'Xong trễ', num: true, value: (r) => r.late, render: (r) => <span style={{ color: 'var(--amber)' }}>{r.late}</span> },
        { key: 'review', label: 'Chờ nghiệm thu', num: true, value: (r) => r.review },
        { key: 'doing', label: 'Đang làm', num: true, value: (r) => r.doing },
        { key: 'overdue', label: 'Quá hạn', num: true, value: (r) => r.overdue, render: (r) => <span style={{ color: r.overdue ? 'var(--red)' : undefined }}>{r.overdue}</span> },
        { key: 'pct', label: 'Tỷ lệ đúng hạn', value: (r) => pct(r.onTime, r.onTime + r.late + r.overdue), sort: (r) => (r.onTime + r.late + r.overdue ? r.onTime / (r.onTime + r.late + r.overdue) : 0), render: (r) => <div className="gift-bar"><div className="progress"><div style={{ width: pct(r.onTime, r.onTime + r.late + r.overdue) }} /></div><span>{pct(r.onTime, r.onTime + r.late + r.overdue)}</span></div> },
      ]} />
  </>;
}
