import { useEffect, useState } from 'react';
import { collection, getDocs, writeBatch } from 'firebase/firestore';
import { db, SUPER_ADMINS } from '../firebase';
import { useApp } from '../context/AppContext';
import { audit } from '../lib/data';

// Xóa dữ liệu thử nghiệm của app Nhân sự (không đụng dữ liệu app Sale). Chỉ quản trị gốc.
const GROUPS = [
  ['leaveRequests', 'Đơn nghỉ phép', true],
  ['vehicleBookings', 'Đề nghị công tác', true],
  ['paymentRequests', 'Đề nghị thanh toán', true],
  ['attendance', 'Chấm công', true],
  ['attendanceLocks', 'Khóa sổ công', true],
  ['attRequests', 'Bổ sung / giải trình công', true],
  ['workTasks', 'Kế hoạch công việc', true],
  ['assignments', 'Giao việc', true],
  ['payrollPeriods', 'Kỳ lương', true],
  ['hrVehicles', 'Danh sách xe', false],
  ['payrollProfiles', 'Hồ sơ lương', false],
  ['hrEmployees', 'Nhân viên (giữ lại tài khoản của bạn)', false],
  ['hrDepartments', 'Phòng ban', false],
  ['hrOptions', 'Lựa chọn đã thêm bằng nút ＋', false],
  ['hrFields', 'Trường dữ liệu tùy chỉnh', false],
];

export default function ResetData() {
  const { email, profile } = useApp();
  const [counts, setCounts] = useState({});
  const [pick, setPick] = useState(() => new Set(GROUPS.filter((g) => g[2]).map((g) => g[0])));
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const load = async () => {
    const c = {};
    for (const [k] of GROUPS) { try { c[k] = (await getDocs(collection(db, k))).size; } catch { c[k] = '?'; } }
    setCounts(c);
  };
  useEffect(() => { if (SUPER_ADMINS.includes(email)) load(); }, [email]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!SUPER_ADMINS.includes(email)) return null;

  const run = async () => {
    setBusy(true); setMsg('');
    const done = [];
    try {
      for (const [k, label] of GROUPS) {
        if (!pick.has(k)) continue;
        const snap = await getDocs(collection(db, k));
        const docs = snap.docs.filter((d) => !(k === 'hrEmployees' && SUPER_ADMINS.includes(d.id)));
        for (let i = 0; i < docs.length; i += 400) {
          const b = writeBatch(db);
          docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
          await b.commit();
        }
        done.push(`${label}: ${docs.length}`);
      }
      await audit('Xóa dữ liệu thử nghiệm', 'app Nhân sự', done.join('; '), profile);
      setMsg('Đã xóa — ' + done.join(' · '));
      setConfirm('');
      load();
    } catch (e) { setMsg(`Lỗi: ${e.message}. Đã xóa: ${done.join(' · ') || 'chưa có'}`); }
    setBusy(false);
  };

  return (
    <div className="card settings-card danger-card">
      <h3>🗑️ Xóa dữ liệu thử nghiệm</h3>
      <p className="small">Chỉ quản trị gốc thấy mục này. Chỉ xóa dữ liệu của app Nhân sự — <b>không</b> ảnh hưởng dữ liệu app Sale (khách hàng, đơn hàng, công nợ…). Cài đặt chung và nhật ký kiểm toán được giữ lại. <b>Không khôi phục được.</b></p>
      <div className="reset-list">
        {GROUPS.map(([k, label]) => (
          <label key={k}><input type="checkbox" checked={pick.has(k)} onChange={() => setPick((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; })} /> {label} <span className="small">({counts[k] ?? '…'})</span></label>
        ))}
      </div>
      <div className="inline-add">
        <input placeholder='Gõ XOA để xác nhận' value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button className="btn danger" disabled={busy || confirm.trim().toUpperCase() !== 'XOA' || !pick.size} onClick={run}>{busy ? 'Đang xóa…' : 'Xóa dữ liệu đã chọn'}</button>
      </div>
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginTop: 8 }}>{msg}</div>}
    </div>
  );
}
