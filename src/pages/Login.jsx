import { useState } from 'react';
import {
  createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase';

const MSG = {
  'auth/invalid-credential': 'Sai email hoặc mật khẩu.',
  'auth/email-already-in-use': 'Email đã được đăng ký, hãy đăng nhập.',
  'auth/weak-password': 'Mật khẩu tối thiểu 6 ký tự.',
  'auth/invalid-email': 'Email không hợp lệ.',
  'auth/unauthorized-domain': 'Tên miền này chưa được phép đăng nhập Google. Báo quản trị thêm vào Firebase → Authentication → Authorized domains.',
  'auth/popup-closed-by-user': 'Bạn đã đóng cửa sổ đăng nhập Google trước khi xong.',
  'auth/cancelled-popup-request': 'Đang mở cửa sổ đăng nhập, hãy thử lại.',
  'auth/network-request-failed': 'Mất kết nối mạng, hãy thử lại.',
  'auth/web-storage-unsupported': 'Trình duyệt đang chặn lưu dữ liệu. Hãy mở bằng Safari hoặc Chrome.',
};

// Trình duyệt bên trong Zalo, Facebook, Messenger, Instagram, TikTok, Line…: Google không cho đăng nhập ở đây
const UA = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
export const inAppBrowser = /Zalo|FBAN|FBAV|FB_IAB|FBIOS|Messenger|Instagram|Line\/|TikTok|musical_ly|BytedanceWebview|MicroMessenger|; wv\)/i.test(UA);
const isAndroid = /Android/i.test(UA);

function OpenOutside() {
  const [copied, setCopied] = useState(false);
  const url = window.location.href;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); } catch {
      const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch { /* bỏ qua */ }
      t.remove();
    }
    setCopied(true);
  };
  // Android: mở thẳng bằng Chrome
  const chrome = `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
  return (
    <div className="error-box" style={{ textAlign: 'left' }}>
      <b>Đang mở trong Zalo/Facebook: Google không cho đăng nhập ở đây.</b><br />
      Bấm nút <b>⋯</b> góc trên bên phải → <b>Mở bằng trình duyệt</b> (Safari/Chrome), hoặc chép link rồi dán vào Safari/Chrome.
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={copy}>{copied ? '✓ Đã chép link' : '📋 Chép link'}</button>
        {isAndroid && <a className="btn" href={chrome}>Mở bằng Chrome</a>}
      </div>
    </div>
  );
}

async function googleSignIn() {
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (e) {
    // Trình duyệt chặn cửa sổ bật lên → chuyển sang đăng nhập bằng chuyển trang
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, googleProvider);
      return;
    }
    throw e;
  }
}

export default function Login() {
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  // Mở từ link tài xế (/tai-xe): trang đăng nhập riêng, to, dễ bấm trên điện thoại
  const driver = window.location.pathname.startsWith('/tai-xe');

  const run = async (fn) => {
    setErr(''); setInfo(''); setBusy(true);
    try { await fn(); } catch (e) { setErr(MSG[e.code] || e.message); }
    setBusy(false);
  };
  const submit = (e) => {
    e.preventDefault();
    run(() => mode === 'login'
      ? signInWithEmailAndPassword(auth, email.trim(), pw)
      : createUserWithEmailAndPassword(auth, email.trim(), pw).then((c) => sendEmailVerification(c.user)));
  };

  return (
    <div className="center login">
      <form className="card narrow" onSubmit={submit}>
        <h2>{driver ? '🧑‍✈️ Đăng nhập tài xế' : 'Hệ thống kho & vận tải'}</h2>
        <p className="muted">{mode === 'login' ? (driver ? 'Dùng email điều phối đã khai cho bạn. Đăng nhập xong nhập số xe để nhận chuyến.' : 'Đăng nhập để tiếp tục')
          : 'Tạo mật khẩu cho email đã được quản lý cấp quyền'}</p>
        {driver && mode === 'login' && <p className="small" style={{ marginTop: 0 }}>Lần đầu dùng: bấm <b>Lần đầu sử dụng? Đăng ký</b> ở dưới, nhập email đó và tự đặt mật khẩu, rồi mở email để xác nhận.</p>}
        {inAppBrowser && <OpenOutside />}
        <button type="button" className="btn google" disabled={busy} onClick={() => run(googleSignIn)}>
          Đăng nhập bằng Google
        </button>
        <div className="or">hoặc</div>
        <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input type="password" placeholder="Mật khẩu" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={6} />
        {err && <div className="error-box">{err}</div>}
        {info && <div className="ok-box">{info}</div>}
        <button className="btn primary" disabled={busy}>{mode === 'login' ? 'Đăng nhập' : 'Đăng ký'}</button>
        <div className="row-between">
          <a onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'Lần đầu sử dụng? Đăng ký' : 'Đã có tài khoản? Đăng nhập'}
          </a>
          {mode === 'login' && (
            <a onClick={() => email ? run(async () => { await sendPasswordResetEmail(auth, email.trim()); setInfo('Đã gửi email đặt lại mật khẩu.'); }) : setErr('Nhập email trước.')}>
              Quên mật khẩu?
            </a>
          )}
        </div>
      </form>
    </div>
  );
}
