import Select from '../../../components/Select';
import { useState } from 'react';
import { DT24, T24 } from '../components/Time24';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useFleetConfig } from '../lib/pending';
import { audit } from '../lib/data';
import { fmtDate } from '../lib/utils';
import { Field } from '../components/ui';
import { DEFAULT_GROUPS } from '../lib/tasks';
import FieldManager from './FieldManager';
import { ATT_METHODS, shiftsOf } from '../lib/shifts';
import ResetData from './ResetData';

export default function Settings() {
  const { config, profile, employees, can, empName } = useApp();
  const fleet = useFleetConfig();
  const [f, setF] = useState(() => JSON.parse(JSON.stringify(config)));
  const [msg, setMsg] = useState('');
  const [holiday, setHoliday] = useState('');
  const [newType, setNewType] = useState('');
  const [comp, setComp] = useState('');
  const [approver, setApprover] = useState('');
  const [grp, setGrp] = useState('');
  const taskGroups = f.taskGroups?.length ? f.taskGroups : DEFAULT_GROUPS;
  const isBoss = can('managePerms');

  const shifts = shiftsOf(f);
  const setShift = (i, p) => setF({ ...f, shifts: shifts.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const save = async () => {
    try {
      const { vehicleApproverRoles, ...rest } = f;
      await setDoc(doc(db, 'hrSettings', 'config'), { ...rest, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });
      audit('Sửa cài đặt', 'hrSettings/config', '', profile);
      setMsg('Đã lưu cài đặt.');
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const saveFleet = async (list) => {
    try {
      await setDoc(doc(db, 'hrSettings', 'fleet'), { approverEmails: list, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });
      audit('Phân quyền duyệt đặt xe', 'hrSettings/fleet', list.join(', '), profile);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const setType = (i, k, v) => setF({ ...f, leaveTypes: f.leaveTypes.map((t, j) => (j === i ? { ...t, [k]: v } : t)) });

  return (
    <>
      <div className="page-head"><h1>⚙️ Cài đặt</h1><button className="btn primary" onClick={save}>Lưu cài đặt</button></div>
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}

      <div className="card settings-card">
        <h3>🚗 Người được duyệt đặt xe thay Giám đốc</h3>
        <p className="small">Những người này được thêm vào bước duyệt đầu tiên của luồng Đặt xe. Muốn đổi cả luồng, vào Phân quyền & luồng duyệt.</p>
        <div className="tags">{(fleet.approverEmails || []).map((e) => (
          <span key={e} className="tag">{empName(e)}{isBoss && <button onClick={() => saveFleet(fleet.approverEmails.filter((x) => x !== e))}>✕</button>}</span>
        ))}{!(fleet.approverEmails || []).length && <span className="small">Chưa phân quyền ai — chỉ Giám đốc duyệt.</span>}</div>
        {isBoss ? (
          <div className="inline-add">
            <Select value={approver} onChange={(e) => setApprover(e.target.value)}><option value="">-- Chọn người được duyệt đặt xe --</option>{employees.filter((x) => !(fleet.approverEmails || []).includes(x.email)).map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}</Select>
            <button className="btn" disabled={!approver} onClick={() => { saveFleet([...(fleet.approverEmails || []), approver]); setApprover(''); }}>+ Phân quyền</button>
          </div>
        ) : <p className="small">Chỉ Giám đốc thay đổi được danh sách này.</p>}
      </div>

      <div className="card settings-card">
        <h3>🏢 Công ty</h3>
        {f.companies.map((c) => (
          <div key={c} className="inline-add">
            <b style={{ minWidth: 60 }}>{c}</b>
            <input value={f.companyNames[c] || ''} placeholder="Tên đầy đủ" onChange={(e) => setF({ ...f, companyNames: { ...f.companyNames, [c]: e.target.value } })} />
            <button className="btn sm danger" onClick={() => setF({ ...f, companies: f.companies.filter((x) => x !== c) })}>Bỏ</button>
          </div>
        ))}
        <div className="inline-add"><input placeholder="Mã công ty mới (VD: GHA)" value={comp} onChange={(e) => setComp(e.target.value.toUpperCase())} /><button className="btn" disabled={!comp || f.companies.includes(comp)} onClick={() => { setF({ ...f, companies: [...f.companies, comp] }); setComp(''); }}>+ Thêm</button></div>
      </div>

      <div className="card settings-card">
        <h3>🏖️ Nghỉ phép</h3>
        <div className="form-grid">
          <Field label="Phép năm tiêu chuẩn (ngày)"><input type="number" step="0.5" value={f.annualLeaveDays} onChange={(e) => setF({ ...f, annualLeaveDays: Number(e.target.value) })} /></Field>
          <Field label="Thứ Bảy">
            <Select value={f.saturday} onChange={(e) => setF({ ...f, saturday: e.target.value })}><option value="off">Nghỉ (không tính)</option><option value="half">Làm buổi sáng (tính 0.5 ngày)</option><option value="full">Làm cả ngày</option></Select>
          </Field>
          <Field label="Đơn trên bao nhiêu ngày cần Giám đốc duyệt"><input type="number" value={f.directorStepDays} onChange={(e) => setF({ ...f, directorStepDays: Number(e.target.value) })} /></Field>
          <Field label="Cảnh báo khi phòng ban nghỉ cùng lúc vượt (%)"><input type="number" value={f.deptOverlapPct} onChange={(e) => setF({ ...f, deptOverlapPct: Number(e.target.value) })} /></Field>
        </div>
        <p className="small">Thâm niên: cứ đủ 5 năm làm việc được cộng thêm 1 ngày phép. Năm đầu vào làm tính theo số tháng.</p>
        <div className="table-wrap" style={{ marginTop: 8 }}>
          <table>
            <thead><tr><th>Loại nghỉ</th><th>Hưởng lương</th><th>Trừ phép năm</th><th>Tối đa (ngày, 0 = không giới hạn)</th><th>Cần giấy tờ</th><th></th></tr></thead>
            <tbody>{f.leaveTypes.map((t, i) => (
              <tr key={i}>
                <td><input value={t.name} onChange={(e) => setType(i, 'name', e.target.value)} /></td>
                <td><input type="checkbox" checked={!!t.paid} onChange={(e) => setType(i, 'paid', e.target.checked)} /></td>
                <td><input type="checkbox" checked={!!t.deduct} onChange={(e) => setType(i, 'deduct', e.target.checked)} /></td>
                <td><input type="number" value={t.max || 0} onChange={(e) => setType(i, 'max', Number(e.target.value))} style={{ width: 90 }} /></td>
                <td><input type="checkbox" checked={!!t.doc} onChange={(e) => setType(i, 'doc', e.target.checked)} /></td>
                <td><button className="btn sm danger" onClick={() => setF({ ...f, leaveTypes: f.leaveTypes.filter((_, j) => j !== i) })}>Xóa</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="inline-add"><input placeholder="Loại nghỉ mới" value={newType} onChange={(e) => setNewType(e.target.value)} /><button className="btn" disabled={!newType.trim()} onClick={() => { setF({ ...f, leaveTypes: [...f.leaveTypes, { name: newType.trim(), paid: true, deduct: false, max: 0, doc: false }] }); setNewType(''); }}>+ Thêm</button></div>
      </div>

      <div className="card settings-card">
        <h3>📋 Nhóm việc (Kế hoạch công việc)</h3>
        <div className="tags">{taskGroups.map((g) => <span key={g} className="tag">{g}<button onClick={() => setF({ ...f, taskGroups: taskGroups.filter((x) => x !== g) })}>✕</button></span>)}</div>
        <div className="inline-add"><input placeholder="Nhóm việc mới" value={grp} onChange={(e) => setGrp(e.target.value)} /><button className="btn" disabled={!grp.trim() || taskGroups.includes(grp.trim())} onClick={() => { setF({ ...f, taskGroups: [...taskGroups, grp.trim()] }); setGrp(''); }}>+ Thêm</button></div>
      </div>

      <div className="card settings-card">
        <h3>📆 Ngày lễ (không tính vào ngày nghỉ phép)</h3>
        <div className="tags">{[...f.holidays].sort().map((d) => <span key={d} className="tag">{fmtDate(d)}<button onClick={() => setF({ ...f, holidays: f.holidays.filter((x) => x !== d) })}>✕</button></span>)}</div>
        <div className="inline-add"><input type="date" value={holiday} onChange={(e) => setHoliday(e.target.value)} /><button className="btn" disabled={!holiday || f.holidays.includes(holiday)} onClick={() => { setF({ ...f, holidays: [...f.holidays, holiday] }); setHoliday(''); }}>+ Thêm ngày lễ</button></div>
      </div>

      <div className="card settings-card">
        <h3>🕘 Ca làm việc</h3>
        <p className="small">Gán ca cho từng nhân viên (cả tuần hoặc từng thứ) ở Danh mục → Nhân viên → Lịch làm việc. Ca mặc định áp dụng cho người chưa được gán.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Mặc định</th><th>Tên ca</th><th>Bắt đầu</th><th>Kết thúc</th><th>Đủ công nếu vào / xác nhận trước</th><th>Công / ngày</th><th></th></tr></thead>
            <tbody>{shifts.map((s, i) => (
              <tr key={s.id}>
                <td><input type="radio" checked={(f.defaultShiftId || shifts[0].id) === s.id} onChange={() => setF({ ...f, defaultShiftId: s.id, shifts })} /></td>
                <td><input value={s.name} onChange={(e) => setShift(i, { name: e.target.value })} /></td>
                <td><T24 value={s.start} onChange={(x) => setShift(i, { start: x })} /></td>
                <td><T24 value={s.end} onChange={(x) => setShift(i, { end: x })} /></td>
                <td><T24 value={s.fullBefore} onChange={(x) => setShift(i, { fullBefore: x })} /></td>
                <td><Select value={s.value} onChange={(e) => setShift(i, { value: Number(e.target.value) })}><option value={1}>1 công</option><option value={0.5}>0.5 công</option></Select></td>
                <td><button className="btn sm danger" disabled={shifts.length < 2} onClick={() => setF({ ...f, shifts: shifts.filter((_, j) => j !== i) })}>Xóa</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="inline-add"><button className="btn" onClick={() => setF({ ...f, shifts: [...shifts, { id: 'ca' + Math.random().toString(36).slice(2, 6), name: 'Ca mới', start: '08:00', end: '17:00', value: 1, fullBefore: '10:00' }] })}>+ Thêm ca</button></div>
        <h4 className="section-title">Khác</h4>
        <div className="form-grid">
          <Field label="Đi trễ: cho phép vào muộn (phút)" hint="Vào sau giờ bắt đầu ca quá số phút này mới tính trễ"><input type="number" min="0" value={f.lateGraceMin ?? 5} onChange={(e) => setF({ ...f, lateGraceMin: Number(e.target.value) })} /></Field>
          <Field label="Về sớm: cho phép ra sớm (phút)"><input type="number" min="0" value={f.earlyGraceMin ?? 0} onChange={(e) => setF({ ...f, earlyGraceMin: Number(e.target.value) })} /></Field>
          <Field label="Hình thức chấm công mặc định" hint="Từng người đổi được ở hồ sơ nhân viên"><Select value={f.attMethodDefault || 'machine'} onChange={(e) => setF({ ...f, attMethodDefault: e.target.value })}>{ATT_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Giờ bắt đầu (tính tỷ lệ dùng xe)"><T24 value={f.workStart} onChange={(x) => setF({ ...f, workStart: x })} /></Field>
          <Field label="Giờ kết thúc"><T24 value={f.workEnd} onChange={(x) => setF({ ...f, workEnd: x })} /></Field>
          <Field label="Tài xế: giờ bắt đầu làm" hint="Đi trước giờ này tính tăng ca"><T24 value={f.driverStart || '09:00'} onChange={(x) => setF({ ...f, driverStart: x })} /></Field>
          <Field label="Tài xế: giờ kết thúc" hint="Trả xe sau giờ này tính tăng ca"><T24 value={f.driverEnd || '18:00'} onChange={(x) => setF({ ...f, driverEnd: x })} /></Field>
        </div>
      </div>
      <div className="form-actions"><button className="btn primary" onClick={save}>Lưu cài đặt</button></div>
      <FieldManager />
      <ResetData />
    </>
  );
}
