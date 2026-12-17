import { useState } from 'react';
import { deleteApp, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import { collection, doc, getDocs, getFirestore, writeBatch, setDoc } from 'firebase/firestore';
import { db, SUPER_ADMINS } from '../firebase';
import { useApp } from '../context/AppContext';
import { audit } from '../lib/data';

// Chuyển dữ liệu 1 lần từ app Nhân sự cũ (Firebase salecontrol-4d533) sang Firebase app kho.
// Đăng nhập app cũ bằng tài khoản quản trị gốc của app cũ, đọc từng bảng rồi ghi đè vào app kho (giữ nguyên mã bản ghi → chạy lại không nhân đôi).
const OLD_CONFIG = {
  apiKey: 'AIzaSyAGFu6hfy65etIE24aWcW30zxQT6BDyuJ4',
  authDomain: 'salecontrol-4d533.firebaseapp.com',
  projectId: 'salecontrol-4d533',
  storageBucket: 'salecontrol-4d533.firebasestorage.app',
  messagingSenderId: '261412749898',
  appId: '1:261412749898:web:31c7bcdb0127329fe7dcb3',
};
// [bảng app cũ, bảng app kho, tên]
const TABLES = [
  ['hrEmployees', 'hrEmployees', 'Nhân viên'],
  ['hrDepartments', 'hrDepartments', 'Phòng ban'],
  ['hrSettings', 'hrSettings', 'Cài đặt, phân quyền, luồng duyệt'],
  ['hrFields', 'hrFields', 'Trường tự thêm'],
  ['hrOptions', 'hrOptions', 'Lựa chọn đã thêm (nút ＋)'],
  ['leaveRequests', 'leaveRequests', 'Đơn nghỉ phép'],
  ['attendance', 'attendance', 'Chấm công'],
  ['attendanceLocks', 'attendanceLocks', 'Khóa sổ công'],
  ['attRequests', 'attRequests', 'Bổ sung / giải trình công'],
  ['faceLogs', 'faceLogs', 'Dữ liệu máy chấm công'],
  ['attSync', 'attSync', 'Trạng thái đồng bộ máy chấm công'],
  ['assignments', 'assignments', 'Giao việc'],
  ['workTasks', 'workTasks', 'Kế hoạch công việc'],
  ['paymentRequests', 'paymentRequests', 'Đề nghị thanh toán'],
  ['vehicleBookings', 'vehicleBookings', 'Đề nghị công tác'],
  ['vehicles', 'hrVehicles', 'Xe công ty'],
  ['payrollProfiles', 'payrollProfiles', 'Hồ sơ lương'],
  ['payrollSettings', 'payrollSettings', 'Cài đặt lương'],
  ['payrollPeriods', 'payrollPeriods', 'Kỳ lương'],
  ['auditLogs', 'hrAuditLogs', 'Nhật ký thay đổi'],
  ['giftCampaigns', 'giftCampaigns', 'Dịp tặng quà & gói quà'],
  ['gifts', 'gifts', 'Danh sách tặng quà khách hàng (từ app Sale)'],
  ['hrFiles', 'hrFiles', 'Tệp đính kèm (kèm các phần dữ liệu)'],
];

export default function MigrateHr() {
  const { email, profile } = useApp();
  const [pick, setPick] = useState(() => new Set(TABLES.map((t) => t[0])));
  const [oldUser, setOldUser] = useState(null);
  const [old, setOld] = useState(null); // { app, auth, db }
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState({ email: '', password: '' });
  const say = (t) => setLog((l) => [...l, t]);
  if (!SUPER_ADMINS.includes(email)) return <div className="card">Chỉ quản trị gốc chạy được việc chuyển dữ liệu.</div>;

  const connect = async (how) => {
    setLog([]);
    try {
      const app = old?.app || initializeApp(OLD_CONFIG, 'hr-old');
      const auth = getAuth(app);
      const cred = how === 'pw' ? await signInWithEmailAndPassword(auth, pw.email, pw.password) : await signInWithPopup(auth, new GoogleAuthProvider());
      setOld({ app, auth, db: old?.db || getFirestore(app) });
      setOldUser(cred.user.email);
    } catch (e) {
      say(e.code === 'auth/unauthorized-domain'
        ? `Lỗi: tên miền ${location.hostname} chưa được phép đăng nhập Google ở app cũ. Vào Firebase Console project salecontrol-4d533 → Authentication → Settings → Authorized domains → Add domain "${location.hostname}", rồi bấm lại. Hoặc đăng nhập bằng email + mật khẩu bên dưới.`
        : 'Lỗi: ' + e.message);
    }
  };
  const disconnect = async () => { if (old) { await signOut(old.auth).catch(() => {}); await deleteApp(old.app).catch(() => {}); } setOld(null); setOldUser(null); };

  const run = async () => {
    if (!old) return;
    if (!window.confirm('Chép dữ liệu đã chọn từ app Nhân sự cũ sang app kho? Bản ghi cùng mã sẽ bị ghi đè bằng dữ liệu app cũ.')) return;
    setBusy(true); setLog([]);
    let total = 0;
    for (const [from, to, label] of TABLES) {
      if (!pick.has(from)) continue;
      try {
        const snap = await getDocs(collection(old.db, from));
        const docs = snap.docs;
        if (from === 'hrFiles') {
          // Tệp lớn chia phần ~700 KB: ghi từng phần riêng
          for (const d of docs) {
            await setDoc(doc(db, to, d.id), d.data());
            const parts = await getDocs(collection(old.db, from, d.id, 'parts'));
            for (const p of parts.docs) await setDoc(doc(db, to, d.id, 'parts', p.id), p.data());
          }
        } else {
          for (let i = 0; i < docs.length; i += 300) {
            const b = writeBatch(db);
            docs.slice(i, i + 300).forEach((d) => b.set(doc(db, to, d.id), d.data()));
            await b.commit();
          }
        }
        total += docs.length;
        say(`✓ ${label}: ${docs.length} bản ghi${from !== to ? ` (${from} → ${to})` : ''}`);
      } catch (e) {
        say(`✗ ${label}: ${/permission/i.test(e.message) ? 'không có quyền đọc ở app cũ hoặc ghi ở app kho (đã dán quyền Firestore mới chưa?)' : e.message}`);
      }
    }
    say(`Xong: ${total} bản ghi. Mã kết nối máy chấm công Mita không chuyển: vào Chấm công → Đồng bộ máy chấm công, tạo mã mới và cài lại file trên máy tính nối máy chấm công.`);
    audit('Chuyển dữ liệu từ app Nhân sự cũ', `${total} bản ghi`, '', profile);
    setBusy(false);
  };

  return (
    <>
      <div className="page-head"><h1>📦 Chuyển dữ liệu từ app Nhân sự cũ</h1></div>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <p className="small">Chạy 1 lần khi bắt đầu dùng phần Nhân sự trong app kho. Đọc dữ liệu ở app Nhân sự cũ (Firebase <b>salecontrol-4d533</b>) và ghi vào app kho, giữ nguyên mã bản ghi nên chạy lại chỉ ghi đè, không nhân đôi. Không xóa gì ở app cũ.</p>
        <div><b>Bước 1.</b> Đăng nhập app cũ bằng tài khoản quản trị của app cũ (giangle1502@gmail.com).</div>
        {oldUser ? (
          <div className="ok-box">Đã đăng nhập app cũ: <b>{oldUser}</b> <button className="btn sm" onClick={disconnect}>Đổi tài khoản</button></div>
        ) : (
          <div className="actions">
            <button className="btn primary" onClick={() => connect('google')}>Đăng nhập Google (app cũ)</button>
            <input placeholder="Email" value={pw.email} onChange={(e) => setPw({ ...pw, email: e.target.value })} />
            <input placeholder="Mật khẩu" type="password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} />
            <button className="btn" onClick={() => connect('pw')} disabled={!pw.email || !pw.password}>Đăng nhập email</button>
          </div>
        )}
        <div><b>Bước 2.</b> Chọn dữ liệu cần chuyển.</div>
        <div className="dt-cols">
          {TABLES.map(([k, , label]) => (
            <label key={k} className={'dt-col' + (pick.has(k) ? ' on' : '')}>
              <input type="checkbox" checked={pick.has(k)} onChange={() => { const s = new Set(pick); s.has(k) ? s.delete(k) : s.add(k); setPick(s); }} />{label}
            </label>
          ))}
        </div>
        <div><b>Bước 3.</b> <button className="btn primary" disabled={!old || busy || !pick.size} onClick={run}>{busy ? 'Đang chép…' : '⇨ Chép dữ liệu sang app kho'}</button></div>
        {log.length > 0 && <div className={log.some((l) => l.startsWith('Lỗi') || l.startsWith('✗')) ? 'warn-box' : 'ok-box'}>{log.map((l, i) => <div key={i}>{l}</div>)}</div>}
        <p className="small">Không chuyển: cách hiển thị cột riêng từng người, thông báo đã đọc, mã kết nối máy chấm công, Tình hình mua hàng (app kho đã có PO), Quà tặng khách hàng (dữ liệu app Sale).</p>
      </div>
    </>
  );
}
