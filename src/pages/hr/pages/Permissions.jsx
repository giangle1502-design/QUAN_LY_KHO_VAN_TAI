import Select from '../../../components/Select';
import { useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, SUPER_ADMINS } from '../firebase';
import { useApp } from '../context/AppContext';
import { audit } from '../lib/data';
import { buildSteps, stepWho } from '../lib/flow';
import { DEFAULT_FLOWS, FLOW_NAMES, PERM_GROUPS, permDefault } from '../lib/perms';
import { allRoles, BUILTIN_ROLES, roleLabel } from '../lib/roles';
import { Field, Tabs } from '../components/ui';
import NumInput from '../../../components/NumInput';

const save = (patch, profile) => setDoc(doc(db, 'hrSettings', 'permissions'), { ...patch, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });
const uid = () => 's' + Math.random().toString(36).slice(2, 8);

export default function Permissions() {
  const [tab, setTab] = useState('flows');
  return (
    <>
      <div className="page-head"><h1>🔐 Phân quyền & luồng duyệt</h1></div>
      <p className="small">Mọi thay đổi ở đây có hiệu lực ngay cho cả giao diện và quyền dữ liệu, không cần sửa code. Đơn đã gửi trước đó giữ nguyên luồng cũ; đơn mới dùng luồng mới.</p>
      <Tabs value={tab} onChange={setTab} tabs={[['flows', 'Luồng duyệt'], ['perms', 'Phân quyền chức năng'], ['roles', 'Vai trò']]} />
      {tab === 'flows' && <Flows />}
      {tab === 'perms' && <Matrix />}
      {tab === 'roles' && <Roles />}
    </>
  );
}

function Chips({ options, value, onChange }) {
  return (
    <div className="role-picks">
      {options.map(([k, l]) => <label key={k} className={'chip' + (value.includes(k) ? ' on' : '')}><input type="checkbox" hidden checked={value.includes(k)} onChange={() => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k])} />{l}</label>)}
    </div>
  );
}

function Flows() {
  const { perms, profile, employees, config, empName } = useApp();
  const [key, setKey] = useState('leave');
  const [steps, setSteps] = useState([]);
  const [msg, setMsg] = useState('');
  const [sample, setSample] = useState('');
  const [sampleDays, setSampleDays] = useState(1);
  useEffect(() => { setSteps(JSON.parse(JSON.stringify(perms.flows[key] || DEFAULT_FLOWS[key] || []))); setMsg(''); setSampleDays(key === 'payment' ? 2000000 : 1); }, [key, perms.flows]);
  const set = (i, p) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const move = (i, d) => { const n = [...steps]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setSteps(n); };
  const doSave = async () => {
    if (steps.some((s) => s.type === 'roles' && !(s.roles || []).length)) return setMsg('Lỗi: bước "theo vai trò" phải chọn ít nhất 1 vai trò.');
    if (steps.some((s) => s.type === 'people' && !(s.people || []).length)) return setMsg('Lỗi: bước "người cụ thể" phải chọn ít nhất 1 người.');
    try { await save({ flows: { ...perms.flows, [key]: steps } }, profile); audit('Sửa luồng duyệt', key, steps.map((s) => s.label).join(' → '), profile); setMsg('Đã lưu luồng duyệt.'); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const emp = employees.find((e) => e.email === sample) || employees[0];
  const preview = emp ? buildSteps(steps, emp, { days: Number(sampleDays) || 0, employees, superAdmins: SUPER_ADMINS, roleLabel }) : [];
  const people = employees.filter((e) => e.status !== 'Đã nghỉ việc').map((e) => [e.email, e.name]);

  return <>
    <div className="filters">
      <Tabs value={key} onChange={setKey} tabs={FLOW_NAMES} />
      <button className="btn sm" onClick={() => setSteps(JSON.parse(JSON.stringify(DEFAULT_FLOWS[key])))}>Khôi phục mặc định</button>
    </div>
    {key === 'booking' && <BookingMode />}
    <div className="flow-editor" style={key === 'booking' && perms.bookingMode === 'auto' ? { opacity: 0.45, pointerEvents: 'none' } : undefined}>
      {steps.map((s, i) => (
        <div key={s.id} className="card flow-step">
          <div className="row-between">
            <b>Bước {i + 1}</b>
            <span><button className="btn sm" disabled={i === 0} onClick={() => move(i, -1)}>↑</button> <button className="btn sm" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>↓</button> <button className="btn sm danger" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Xóa bước</button></span>
          </div>
          <div className="form-grid">
            <Field label="Tên bước"><input value={s.label} onChange={(e) => set(i, { label: e.target.value })} /></Field>
            <Field label="Người duyệt là">
              <Select value={s.type} onChange={(e) => set(i, { type: e.target.value })}>
                <option value="manager">Cấp trên trực tiếp của người gửi</option>
                <option value="roles">Người có vai trò…</option>
                <option value="people">Người cụ thể…</option>
              </Select>
            </Field>
            {key === 'leave' && <Field label="Chỉ áp dụng khi nghỉ trên (ngày)" hint="0 = luôn áp dụng"><NumInput min="0" step="0.5" value={s.minDays || 0} onChange={(e) => set(i, { minDays: Number(e.target.value) })} /></Field>}
            {key === 'payment' && <Field label="Chỉ áp dụng khi số tiền trên (VND)" hint="0 = luôn áp dụng"><input inputMode="numeric" value={s.minDays ? Number(s.minDays).toLocaleString('en-US') : 0} onChange={(e) => set(i, { minDays: Number(e.target.value.replace(/[^\d]/g, '')) || 0 })} /></Field>}
          </div>
          {s.type === 'roles' && <Field label="Vai trò (một người có vai trò này duyệt là đủ)" full><Chips options={allRoles()} value={s.roles || []} onChange={(v) => set(i, { roles: v })} /></Field>}
          {s.type === 'people' && <Field label="Chọn người (một người duyệt là đủ)" full><Chips options={people} value={s.people || []} onChange={(v) => set(i, { people: v })} /></Field>}
          <Field label="Chỉ áp dụng cho công ty (để trống = mọi công ty)" full><Chips options={config.companies.map((c) => [c, c])} value={s.companies || []} onChange={(v) => set(i, { companies: v })} /></Field>
        </div>
      ))}
      <button className="btn" onClick={() => setSteps([...steps, { id: uid(), label: 'Bước duyệt mới', type: 'roles', roles: ['giam_doc'], people: [], minDays: 0, companies: [] }])}>+ Thêm bước</button>
    </div>
    <div className="card help-card" style={{ marginTop: 12 }}>
      <b>Quy tắc tự động</b>
      <ul>
        <li>Bước nào <b>không tìm được người duyệt</b> (VD công ty không có ai mang vai trò Nhân sự, hoặc người gửi chưa có cấp trên) thì <b>tự bỏ qua</b>.</li>
        <li>Người gửi không tự duyệt đơn của mình — nếu chỉ có mỗi người đó thì bước được bỏ qua.</li>
        <li>Nếu tất cả các bước bị bỏ qua, đơn chuyển cho <b>Giám đốc</b>.</li>
      </ul>
      <div className="inline-add">
        <span className="small">Xem thử luồng cho</span>
        <Select value={sample} onChange={(e) => setSample(e.target.value)}>{employees.map((e) => <option key={e.email} value={e.email}>{e.name}{e.company ? ` (${e.company})` : ''}</option>)}</Select>
        {key === 'payment' && <><span className="small">số tiền</span><NumInput min="0" value={sampleDays} onChange={(e) => setSampleDays(e.target.value)} style={{ width: 120 }} /></>}
        {key === 'leave' && <><span className="small">nghỉ</span><NumInput min="0.5" step="0.5" value={sampleDays} onChange={(e) => setSampleDays(e.target.value)} style={{ width: 70 }} /><span className="small">ngày</span></>}
      </div>
      <div className="flow-preview">{preview.map((p, i) => <span key={i}><b>{p.label}</b>: {stepWho(p, empName) || '—'}{i < preview.length - 1 && ' → '}</span>)}</div>
    </div>
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginTop: 10 }}>{msg}</div>}
    <div className="form-actions"><button className="btn primary" onClick={doSave}>Lưu luồng duyệt</button></div>
  </>;
}

function BookingMode() {
  const { perms, profile } = useApp();
  const [msg, setMsg] = useState('');
  const pick = async (mode) => {
    try { await save({ bookingMode: mode }, profile); audit('Đổi cách duyệt đặt xe', mode, '', profile); setMsg(''); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  return (
    <div className="card settings-card">
      <h3>Cách xác nhận đề nghị công tác</h3>
      <p className="small"><b>Đặt xe công ty luôn không cần duyệt</b> — ai đặt trước được xe. Người đặt sau muốn lấy xe phải trao đổi với người đặt trước; nếu được đồng ý thì tích "đồng ý nhường xe" khi lưu: chuyến cũ bị hủy và người đặt trước nhận thông báo. Lựa chọn bên dưới áp dụng cho đề nghị công tác <b>không dùng xe công ty</b>.</p>
      <label className="mode-opt"><input type="radio" checked={perms.bookingMode !== 'auto'} onChange={() => pick('approval')} />
        <span><b>Cần phê duyệt</b> — đề nghị đi qua các bước duyệt bên dưới; xe và tài xế được giữ chỗ ngay từ lúc gửi để người khác không đặt trùng.</span></label>
      <label className="mode-opt"><input type="radio" checked={perms.bookingMode === 'auto'} onChange={() => pick('auto')} />
        <span><b>Không cần phê duyệt — ai đặt trước được xe</b>: lưu là xác nhận ngay. Người đặt sau chọn giờ trùng sẽ được báo xe / tài xế đã có người đặt. Khi về, bấm <b>Về – trả xe</b> thì xe và tài xế trống lại từ giờ về thực tế.</span></label>
      {msg && <div className="error-box">{msg}</div>}
    </div>
  );
}

function Matrix() {
  const { perms, profile } = useApp();
  const roles = [['*', 'Mọi người'], ...allRoles()];
  const [map, setMap] = useState({});
  const [msg, setMsg] = useState('');
  useEffect(() => { setMap({ ...perms.map }); }, [perms.map]);
  const cur = (k) => map[k] ?? permDefault(k);
  const toggle = (k, r) => { const v = cur(k); setMap({ ...map, [k]: v.includes(r) ? v.filter((x) => x !== r) : [...v, r] }); };
  const doSave = async () => {
    try { await save({ map }, profile); audit('Sửa phân quyền', 'permissions', '', profile); setMsg('Đã lưu phân quyền.'); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  return <>
    <p className="small">Tích ô để cho vai trò đó dùng chức năng. Một người có nhiều vai trò thì được cộng dồn quyền. Quản trị gốc (tài khoản của anh) luôn có mọi quyền.</p>
    <div className="table-wrap">
      <table className="perm">
        <thead><tr><th>Chức năng</th>{roles.map(([k, l]) => <th key={k} className="rot"><span>{l}</span></th>)}<th></th></tr></thead>
        <tbody>
          {PERM_GROUPS.map(([g, list]) => [
            <tr key={g} className="perm-group"><td colSpan={roles.length + 2}>{g}</td></tr>,
            ...list.map(([k, label]) => (
              <tr key={k}>
                <td>{label}</td>
                {roles.map(([r]) => <td key={r} className="c"><input type="checkbox" checked={cur(k).includes(r)} disabled={r !== '*' && cur(k).includes('*')} onChange={() => toggle(k, r)} /></td>)}
                <td>{map[k] && <button className="btn sm ghost" title="Về mặc định" onClick={() => { const n = { ...map }; delete n[k]; setMap(n); }}>↺</button>}</td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginTop: 10 }}>{msg}</div>}
    <div className="form-actions"><button className="btn primary" onClick={doSave}>Lưu phân quyền</button></div>
  </>;
}

function Roles() {
  const { perms, profile, employees } = useApp();
  const [label, setLabel] = useState('');
  const [msg, setMsg] = useState('');
  const custom = perms.customRoles || [];
  const add = async () => {
    const l = label.trim();
    if (!l) return;
    const key = 'r_' + l.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) + '_' + Math.random().toString(36).slice(2, 4);
    try { await save({ customRoles: [...custom, { key, label: l }] }, profile); setLabel(''); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const remove = async (r) => {
    const n = employees.filter((e) => (e.roles || []).includes(r.key)).length;
    if (!window.confirm(n ? `${n} nhân viên đang có vai trò "${r.label}". Vẫn xóa vai trò này?` : `Xóa vai trò "${r.label}"?`)) return;
    await save({ customRoles: custom.filter((x) => x.key !== r.key) }, profile);
  };
  const count = (k) => employees.filter((e) => (e.roles || []).includes(k)).length;
  return <>
    <div className="card settings-card">
      <h3>Vai trò có sẵn</h3>
      <div className="tags">{BUILTIN_ROLES.map(([k, l]) => <span key={k} className="tag">{l} <small>({count(k)})</small></span>)}</div>
      <h3 style={{ marginTop: 14 }}>Vai trò tự thêm</h3>
      <div className="tags">{custom.map((r) => <span key={r.key} className="tag">{r.label} <small>({count(r.key)})</small><button onClick={() => remove(r)}>✕</button></span>)}{!custom.length && <span className="small">Chưa có.</span>}</div>
      <div className="inline-add"><input placeholder="Tên vai trò mới (VD: Trưởng kho, Thủ quỹ)" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><button className="btn primary" disabled={!label.trim()} onClick={add}>+ Thêm vai trò</button></div>
      <p className="small">Gán vai trò cho nhân viên ở Danh mục → Nhân viên. Sau đó dùng vai trò trong Luồng duyệt và Phân quyền chức năng.</p>
      {msg && <div className="error-box">{msg}</div>}
    </div>
  </>;
}
