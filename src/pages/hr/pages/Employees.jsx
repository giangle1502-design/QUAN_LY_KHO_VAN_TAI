import Select from '../../../components/Select';
import { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { audit } from '../lib/data';
import { allRoles, CONTRACT_TYPES, EMP_STATUSES, roleLabel } from '../lib/roles';
import { fmtDate, norm, today } from '../lib/utils';
import { exportSheets, sampleTemplate } from '../lib/excel';
import { confirmDelete, Empty, Field, Modal } from '../components/ui';
import { CustomInputs, customCols, SelectAdd, showValue, useFieldDefs } from '../components/Fields';
import { addRecord } from '../lib/data';
import DataTable, { fieldColumns } from '../components/DataTable';
import { shiftsOf, WEEKDAYS, weekSummary, defaultShift, ATT_METHODS, attMethod, attMethodLabel } from '../lib/shifts';
import { changeEmployeeEmail } from '../lib/changeEmail';
import NumInput from '../../../components/NumInput';

const COLS = [
  ['code', 'Mã NV'], ['faceId', 'Mã máy chấm công'], ['attMethod', 'Hình thức chấm công'], ['name', 'Họ tên'], ['email', 'Email'], ['phone', 'SĐT'], ['company', 'Công ty'], ['department', 'Phòng ban'],
  ['title', 'Chức danh'], ['managerEmail', 'Email cấp trên'], ['roles', 'Vai trò'], ['startDate', 'Ngày vào làm'],
  ['contractType', 'Loại hợp đồng'], ['status', 'Trạng thái'], ['annualLeaveDays', 'Phép năm/năm'], ['carryOver', 'Phép chuyển năm trước'],
];

// Excel: ngày có thể là số serial hoặc dd/mm/yyyy
function toYmd(v) {
  if (!v) return '';
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; }
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}
const roleKey = (label) => { const n = norm(label); return allRoles().find(([k, l]) => norm(l) === n || k === label.trim())?.[0]; };

export default function Employees() {
  const { employees, departments, canHR, isAdmin, config, deptName, empName, profile } = useApp();
  const [q, setQ] = useState('');
  const [company, setCompany] = useState('');
  const [status, setStatus] = useState('active');
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState('');
  const fileRef = useRef(null);
  const cf = useFieldDefs('employees');

  const rows = employees
    .filter((e) => !company || e.company === company)
    .filter((e) => status === '' || (status === 'active' ? e.status !== 'Đã nghỉ việc' : e.status === status))
    .filter((e) => !q || norm(`${e.code} ${e.name} ${e.email} ${e.phone} ${e.title}`).includes(norm(q)));

  // File mẫu: ghi chú trên từng cột (kiểu dữ liệu, bắt buộc hay không, ví dụ)
  const NOTES = {
    'Mã NV': 'Chữ/số, không bắt buộc. VD NV001.',
    'Mã máy chấm công': 'Chữ/số, không bắt buộc. Mã MNV trên máy chấm công khuôn mặt, VD 00004.',
    'Hình thức chấm công': 'Chọn 1: Máy chấm công / Tự chấm trên app / Cả hai. Để trống = mặc định công ty.',
    'Họ tên': 'Chữ, BẮT BUỘC. VD Nguyễn Văn A.',
    'Email': 'Email, BẮT BUỘC, không trùng. Nhân viên đăng nhập app bằng email này (Google hoặc email + mật khẩu). VD a@gmail.com.',
    'SĐT': 'Chữ/số, không bắt buộc. VD 0901234567.',
    'Công ty': `Chọn 1, không bắt buộc: ${config.companies.join(' / ')}.`,
    'Phòng ban': 'Chữ, không bắt buộc. Gõ tên phòng ban; chưa có thì app tự tạo theo công ty. VD Kinh doanh.',
    'Chức danh': 'Chữ, không bắt buộc. VD Nhân viên kinh doanh.',
    'Email cấp trên': 'Email, không bắt buộc. Phải có trong danh sách nhân viên (người duyệt bước Cấp trên trực tiếp).',
    'Vai trò': `Danh sách, không bắt buộc (mặc định Nhân viên). Nhiều vai trò cách nhau dấu phẩy: ${allRoles().map((r) => r[1]).join(', ')}.`,
    'Ngày vào làm': 'Ngày dd/mm/yyyy, không bắt buộc. Dùng tính phép năm và thâm niên. VD 01/03/2024.',
    'Loại hợp đồng': `Chọn 1, không bắt buộc: ${CONTRACT_TYPES.join(' / ')}.`,
    'Trạng thái': `Chọn 1, không bắt buộc (mặc định Đang làm việc): ${EMP_STATUSES.join(' / ')}.`,
    'Phép năm/năm': 'Số ngày, không bắt buộc. VD 12.',
    'Phép chuyển năm trước': 'Số ngày, không bắt buộc. VD 0.',
  };
  const template = () => sampleTemplate('MauNhanVien', [Object.fromEntries(COLS.map(([k, l]) => [l, {
    code: 'NV001', faceId: '00004', attMethod: '', name: 'Nguyễn Văn A', email: 'a@gmail.com', phone: '0901234567', company: config.companies[0], department: 'Kinh doanh',
    title: 'Nhân viên kinh doanh', managerEmail: '', roles: 'Nhân viên', startDate: '01/03/2024', contractType: 'Không xác định thời hạn', status: 'Đang làm việc', annualLeaveDays: 12, carryOver: 0,
  }[k]]))], NOTES);

  const doExport = () => exportSheets(`NhanVien_${today()}`, {
    'Nhân viên': rows.map((e) => ({ ...Object.fromEntries(COLS.map(([k, l]) => [l,
      k === 'department' ? deptName(e.departmentId) : k === 'attMethod' ? attMethodLabel(attMethod(e, config)) : k === 'roles' ? (e.roles || []).map(roleLabel).join(', ') : k === 'startDate' ? fmtDate(e.startDate) : e[k] ?? ''])), ...customCols(cf, e, empName) })),
  });

  const importFile = async (file) => {
    setMsg('');
    try {
      const wb = XLSX.read(await file.arrayBuffer());
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      const label = Object.fromEntries(COLS.map(([k, l]) => [norm(l), k]));
      const items = raw.map((r) => Object.fromEntries(Object.entries(r).map(([h, v]) => [label[norm(h)], v]).filter(([k]) => k)))
        .filter((r) => String(r.email || '').includes('@'));
      if (!items.length) return setMsg('Không tìm thấy dòng nào có Email. Dùng file mẫu để nhập.');
      const deptMap = new Map(departments.map((d) => [`${d.company}|${norm(d.name)}`, d.id]));
      const b = writeBatch(db);
      items.forEach((r) => {
        const comp = String(r.company || '').trim();
        let depId = '';
        if (r.department) {
          const key = `${comp}|${norm(r.department)}`;
          depId = deptMap.get(key);
          if (!depId) { const ref = doc(collection(db, 'hrDepartments')); depId = ref.id; deptMap.set(key, depId); b.set(ref, { name: String(r.department).trim(), company: comp, createdAt: serverTimestamp() }); }
        }
        const email = String(r.email).trim().toLowerCase();
        b.set(doc(db, 'hrEmployees', email), {
          code: String(r.code || '').trim(), faceId: String(r.faceId || '').trim(), ...(r.attMethod ? { attMethod: (ATT_METHODS.find(([k, l]) => norm(l).startsWith(norm(r.attMethod)) || norm(attMethodLabel(k)) === norm(r.attMethod) || k === r.attMethod) || [''])[0] } : {}), name: String(r.name || '').trim() || email, phone: String(r.phone || '').trim(), company: comp,
          departmentId: depId, title: String(r.title || '').trim(), managerEmail: String(r.managerEmail || '').trim().toLowerCase(),
          roles: String(r.roles || 'Nhân viên').split(/[,;]/).map((x) => roleKey(x)).filter(Boolean),
          startDate: toYmd(r.startDate), contractType: String(r.contractType || '').trim(), status: String(r.status || '').trim() || 'Đang làm việc',
          annualLeaveDays: Number(r.annualLeaveDays) || config.annualLeaveDays, carryOver: Number(r.carryOver) || 0,
          updatedAt: serverTimestamp(), updatedBy: profile.email,
        }, { merge: true });
      });
      await b.commit();
      audit('Nhập Excel nhân viên', `${items.length} dòng`, '', profile);
      setMsg(`Đã nhập/cập nhật ${items.length} nhân viên.`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };

  // Lấy người dùng đang có ở Phân quyền app kho (tài khoản users, trừ tài xế / vận tải / 3PL bên ngoài)
  const fromSale = async () => {
    try {
      const s = await getDocs(collection(db, 'users'));
      const have = new Set(employees.map((e) => e.email));
      const add = s.docs.filter((d) => !have.has(d.id) && d.data().active !== false && !['tai_xe', 'van_tai', 'tpl'].includes(d.data().role));
      if (!add.length) return setMsg('Tài khoản app kho đều đã có trong danh sách nhân viên.');
      if (!window.confirm(`Thêm ${add.length} nhân viên từ tài khoản app kho: ${add.map((d) => d.data().name || d.id).join(', ')}?`)) return;
      const b = writeBatch(db);
      add.forEach((d) => b.set(doc(db, 'hrEmployees', d.id), {
        name: d.data().name || d.id, phone: d.data().phone || '', company: '', departmentId: '', title: d.data().role === 'kinh_doanh' ? 'Nhân viên kinh doanh' : '',
        roles: ['nhan_vien'], status: 'Đang làm việc', annualLeaveDays: config.annualLeaveDays, carryOver: 0, updatedAt: serverTimestamp(), updatedBy: profile.email,
      }));
      await b.commit();
      setMsg(`Đã thêm ${add.length} nhân viên từ tài khoản app kho. Bổ sung công ty, phòng ban, cấp trên cho họ.`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };

  return (
    <>
      <div className="page-head">
        <h1>👥 Nhân viên</h1>
        <div className="actions">
          {canHR && <>
            <button className="btn" onClick={template}>📄 File mẫu</button>
            <button className="btn" onClick={() => fileRef.current.click()}>⬆ Nhập Excel</button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; }} />
            {isAdmin && <button className="btn" onClick={fromSale}>⇄ Lấy từ tài khoản app kho</button>}
            <button className="btn primary" onClick={() => setEdit({})}>+ Thêm nhân viên</button>
          </>}
        </div>
      </div>
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}
      <div className="filters">
        <input placeholder="Tìm mã, tên, email, SĐT…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Đang làm việc</option><option value="">Tất cả</option>{EMP_STATUSES.map((s) => <option key={s}>{s}</option>)}</Select>
        <span className="small">{rows.length} người</span>
      </div>
      <DataTable id="employees" rows={rows} rowKey={(e) => e.email} exportName={`NhanVien_${today()}`}
        columns={[
          { key: 'code', label: 'Mã NV', nowrap: true, value: (e) => e.code || '' },
          { key: 'faceId', label: 'Mã máy chấm công', hidden: true, value: (e) => e.faceId || '' },
          { key: 'attMethod', label: 'Chấm công', value: (e) => attMethodLabel(attMethod(e, config)), render: (e) => <span className={'badge ' + (attMethod(e, config) === 'app' ? 'blue' : attMethod(e, config) === 'both' ? 'amber' : '')}>{attMethodLabel(attMethod(e, config))}</span> },
          { key: 'name', label: 'Họ tên', value: (e) => e.name, render: (e) => <b>{e.name}</b> },
          { key: 'company', label: 'Công ty', value: (e) => e.company || '' },
          { key: 'dept', label: 'Phòng ban', value: (e) => deptName(e.departmentId) },
          { key: 'title', label: 'Chức danh', value: (e) => e.title || '' },
          { key: 'shift', label: 'Ca làm việc', value: (e) => weekSummary(e, config) || `Mặc định (${defaultShift(config).start}–${defaultShift(config).end})`, render: (e) => <span className="small">{weekSummary(e, config) || `Mặc định (${defaultShift(config).start}–${defaultShift(config).end})`}</span> },
          { key: 'manager', label: 'Cấp trên', value: (e) => (e.managerEmail ? empName(e.managerEmail) : '') },
          { key: 'email', label: 'Email', value: (e) => e.email, render: (e) => <span className="small">{e.email}</span> },
          { key: 'phone', label: 'SĐT', value: (e) => e.phone || '' },
          ...fieldColumns(cf, empName),
          ...(canHR ? [
            { key: 'roles', label: 'Vai trò', value: (e) => (e.roles || []).map(roleLabel).join(', '), render: (e) => <span className="small">{(e.roles || []).map(roleLabel).join(', ')}</span> },
            { key: 'start', label: 'Ngày vào', nowrap: true, value: (e) => fmtDate(e.startDate), sort: (e) => e.startDate || '' },
            { key: 'contract', label: 'Loại hợp đồng', hidden: true, value: (e) => e.contractType || '' },
            { key: 'status', label: 'Trạng thái', value: (e) => e.status || 'Đang làm việc', render: (e) => <span className={'badge ' + (e.status === 'Đã nghỉ việc' ? 'red' : e.status === 'Thử việc' ? 'amber' : 'green')}>{e.status || 'Đang làm việc'}</span> },
          ] : []),
        ]}
        actions={canHR ? (e) => <button className="btn sm" onClick={() => setEdit(e)}>Sửa</button> : null} />
      {edit && <EmployeeForm initial={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function EmployeeForm({ initial, onClose }) {
  const { employees, departments, config, profile, isAdmin } = useApp();
  const cf = useFieldDefs('employees');
  const addDept = async () => {
    const n = window.prompt(`Tên phòng ban mới của ${f.company}:`, '');
    if (!n || !n.trim()) return;
    const id = await addRecord('hrDepartments', { name: n.trim(), company: f.company, headEmail: '' }, profile);
    setF((x) => ({ ...x, departmentId: id }));
  };
  const isNew = !initial.email;
  const [f, setF] = useState({ code: '', name: '', email: '', phone: '', company: config.companies[0] || '', departmentId: '', title: '', managerEmail: '', roles: ['nhan_vien'], startDate: '', contractType: '', status: 'Đang làm việc', annualLeaveDays: config.annualLeaveDays, carryOver: 0, note: '', custom: {}, faceId: '', shiftId: '', schedule: {}, ...initial });
  const shifts = shiftsOf(config);
  const setDay = (wd, v) => { const sc = { ...(f.schedule || {}) }; if (v) sc[wd] = v; else delete sc[wd]; setF({ ...f, schedule: sc }); };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggleRole = (r) => setF({ ...f, roles: f.roles.includes(r) ? f.roles.filter((x) => x !== r) : [...f.roles, r] });
  const depts = departments.filter((d) => !f.company || d.company === f.company);

  const submit = async (e) => {
    e.preventDefault();
    const email = f.email.trim().toLowerCase();
    if (!email.includes('@')) return setErr('Email không hợp lệ.');
    const renamed = !isNew && email !== initial.email;
    if ((isNew || renamed) && employees.some((x) => x.email === email)) return setErr('Email này đã có trong danh sách.');
    if (renamed && !window.confirm(`Đổi email đăng nhập ${initial.email} → ${email}?\n\nNhân viên sẽ đăng nhập bằng email mới. Đơn nghỉ, đặt xe, chấm công, kế hoạch công việc cũ được chuyển theo.`)) return;
    if (f.managerEmail === email) return setErr('Cấp trên không thể là chính nhân viên này.');
    if (!isAdmin && f.roles.includes('admin') !== (initial.roles || []).includes('admin')) return setErr('Chỉ Quản trị hệ thống mới cấp/bỏ vai trò Quản trị.');
    setBusy(true); setErr('');
    const { id, email: _e, createdAt, ...rest } = f;
    const data = {
      ...rest, name: rest.name.trim(), annualLeaveDays: Number(rest.annualLeaveDays) || 0, carryOver: Number(rest.carryOver) || 0,
      updatedAt: serverTimestamp(), updatedBy: profile.email, ...(isNew ? { createdAt: serverTimestamp() } : renamed && initial.createdAt ? { createdAt: initial.createdAt } : {}),
    };
    try {
      if (renamed) {
        const n = await changeEmployeeEmail(initial.email, email, data);
        audit('Đổi email nhân viên', `${initial.email} → ${email}`, `${n} thao tác`, profile);
      } else await setDoc(doc(db, 'hrEmployees', email), data, { merge: true });
      audit(isNew ? 'Thêm nhân viên' : 'Sửa nhân viên', email, `Vai trò: ${f.roles.join(',')}; Trạng thái: ${f.status}`, profile);
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  const remove = async () => {
    if (!confirmDelete(`Xóa hẳn ${f.name}? Nên đổi trạng thái "Đã nghỉ việc" để giữ lịch sử.`)) return;
    await deleteDoc(doc(db, 'hrEmployees', f.email));
    audit('Xóa nhân viên', f.email, '', profile);
    onClose();
  };

  return (
    <Modal title={isNew ? 'Thêm nhân viên' : `Sửa · ${f.name}`} onClose={onClose} wide>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Mã NV"><input value={f.code} onChange={set('code')} /></Field>
          <Field label="Hình thức chấm công" hint="Nhân viên thị trường / làm bên ngoài: chọn Tự chấm trên app"><Select value={f.attMethod || ''} onChange={set('attMethod')}><option value="">Theo mặc định công ty ({attMethodLabel(config.attMethodDefault || 'machine')})</option>{ATT_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Mã máy chấm công" hint="Mã MNV trên máy chấm công khuôn mặt (VD 00004)"><input value={f.faceId || ''} onChange={set('faceId')} /></Field>
          <Field label="Họ tên" required><input value={f.name} onChange={set('name')} required /></Field>
          <Field label="Email đăng nhập" required hint={isNew ? '' : isAdmin ? 'Sửa email sẽ chuyển toàn bộ dữ liệu của nhân viên sang email mới' : 'Chỉ Quản trị hệ thống được đổi email'}><input type="email" value={f.email} onChange={set('email')} required readOnly={!isNew && !isAdmin} /></Field>
          <Field label="Số điện thoại"><input value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Công ty" required><Select value={f.company} onChange={(e) => setF({ ...f, company: e.target.value, departmentId: '' })}>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          <Field label="Phòng ban"><div className="select-add"><Select value={f.departmentId} onChange={set('departmentId')}><option value="">-- Chọn --</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select><button type="button" className="btn sm plus" title="Thêm phòng ban mới" onClick={addDept}>＋</button></div></Field>
          <Field label="Chức danh"><SelectAdd listKey="titles" defaults={[...new Set(employees.map((x) => x.title).filter(Boolean))]} value={f.title} onChange={(v) => setF({ ...f, title: v })} /></Field>
          <Field label="Cấp trên trực tiếp" hint="Người duyệt bước 1 đơn nghỉ phép">
            <Select value={f.managerEmail} onChange={set('managerEmail')}><option value="">-- Không có --</option>{employees.filter((x) => x.email !== f.email).map((x) => <option key={x.email} value={x.email}>{x.name}{x.company ? ` (${x.company})` : ''}</option>)}</Select>
          </Field>
          <Field label="Lịch làm việc" full>
            <div className="sched">
              <div className="sched-row"><b>Ca thường ngày</b>
                <Select value={f.shiftId || ''} onChange={set('shiftId')}><option value="">Theo mặc định công ty ({defaultShift(config).start}–{defaultShift(config).end})</option>{shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start}–{s.end})</option>)}</Select>
              </div>
              {WEEKDAYS.map(([wd, l]) => (
                <div key={wd} className="sched-row"><span>{l}</span>
                  <Select value={f.schedule?.[wd] || ''} onChange={(e) => setDay(wd, e.target.value)}>
                    <option value="">{wd === 0 ? 'Nghỉ (mặc định)' : wd === 6 ? `Theo cài đặt thứ Bảy (${config.saturday === 'off' ? 'nghỉ' : config.saturday === 'half' ? 'nửa ngày' : 'cả ngày'})` : 'Như ca thường ngày'}</option>
                    {shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start}–{s.end})</option>)}
                    <option value="off">Nghỉ</option>
                  </Select>
                </div>
              ))}
              <span className="small">VD: cả tuần 7:30–16:30 → chọn ở "Ca thường ngày". Riêng thứ Sáu 7:30–16:30 → chỉ chọn ở dòng Thứ Sáu. Thêm ca mới ở Cài đặt → Ca làm việc.</span>
            </div>
          </Field>
          <Field label="Ngày vào làm" hint="Dùng tính phép năm và thâm niên"><input type="date" value={f.startDate} onChange={set('startDate')} /></Field>
          <Field label="Loại hợp đồng"><SelectAdd listKey="contractTypes" defaults={CONTRACT_TYPES} value={f.contractType} onChange={(v) => setF({ ...f, contractType: v })} /></Field>
          <Field label="Trạng thái"><Select value={f.status} onChange={set('status')}>{EMP_STATUSES.map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Phép năm tiêu chuẩn (ngày/năm)"><NumInput step="0.5" value={f.annualLeaveDays} onChange={set('annualLeaveDays')} /></Field>
          <Field label="Phép chuyển từ năm trước"><NumInput step="0.5" value={f.carryOver} onChange={set('carryOver')} /></Field>
          <Field label="Vai trò" full>
            <div className="role-picks">
              {allRoles().map(([k, l]) => <label key={k} className={'chip' + (f.roles.includes(k) ? ' on' : '')}><input type="checkbox" hidden checked={f.roles.includes(k)} onChange={() => toggleRole(k)} />{l}</label>)}
            </div>
          </Field>
          <CustomInputs entity="employees" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
          <Field label="Ghi chú" full><textarea rows={2} value={f.note} onChange={set('note')} /></Field>
        </div>
        <div className="small" style={{ marginTop: 8 }}>Tài khoản ngân hàng, MST cá nhân nằm ở Hồ sơ lương (chỉ Giám đốc xem). Cần thêm trường khác (CCCD, số sổ BHXH…) thì vào Cài đặt → Trường dữ liệu tùy chỉnh.</div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          {!isNew && isAdmin && <button type="button" className="btn danger" onClick={remove} style={{ marginRight: 'auto' }}>Xóa</button>}
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button className="btn primary" disabled={busy}>Lưu</button>
        </div>
      </form>
    </Modal>
  );
}
