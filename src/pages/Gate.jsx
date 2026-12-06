import { useEffect, useState } from 'react';
import { gateKey, useQr, usePlateQr } from '../lib/qr';

// ============================================================================
// QR chung dán ở cổng bảo vệ, dùng cho MỌI tài xế (có app hay tài xế 3PL không dùng app):
// tài xế quét QR dán ở cổng → mở trang này (không cần tài khoản) → gõ số xe → hiện mã QR theo số xe
// (tự đổi 30 giây, ảnh chụp cũ không dùng được) → bảo vệ quét để đăng ký xe vào kho.
// Trang này không đọc dữ liệu chuyến; bảo vệ quét mới tìm chuyến của xe. Không có chuyến thì bảo vệ đăng ký tay.
// ============================================================================
const KEY = 'gate-plate';
const big = { width: '100%', padding: 14, fontSize: 18 };

export default function GatePage() {
  const [plate, setPlate] = useState(() => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } });
  const [shown, setShown] = useState('');
  const { url, left } = usePlateQr(shown);
  useEffect(() => { document.title = 'Đăng ký xe vào kho'; }, []);
  const ok = gateKey(plate).length >= 5;
  const show = () => {
    if (!ok) return;
    try { localStorage.setItem(KEY, plate.trim()); } catch { /* bỏ qua */ }
    setShown(plate.trim());
  };

  return (
    <div className="gate-page">
      <h1>🚚 Đăng ký xe vào kho</h1>
      {!shown ? (
        <>
          <p>Nhập <b>số xe</b> của bạn rồi bấm <b>Hiện mã QR</b>. Đưa mã cho bảo vệ quét.</p>
          <input className="gate-input" autoFocus placeholder="Số xe, vd 51C-123.45" value={plate}
            onChange={(e) => setPlate(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && show()} />
          <button className="btn primary" style={big} disabled={!ok} onClick={show}>🔳 Hiện mã QR</button>
        </>
      ) : (
        <div className="gate-qr">
          <div className="trip-qr-plate">{shown}</div>
          {url ? <img src={url} alt="Mã QR xe" /> : <div style={{ padding: 60 }}>Đang tạo mã…</div>}
          <div>Mã đổi sau {left}s</div>
          <div className="small">Đưa màn hình cho <b>bảo vệ</b> quét. Tăng độ sáng màn hình nếu khó quét.</div>
          <div className="gate-note">Bảo vệ báo <b>không có chuyến</b>? Đưa giấy tờ để bảo vệ đăng ký tay, hoặc gọi điều phối của đơn vị vận tải.</div>
          <button className="btn" style={{ ...big, marginTop: 10 }} onClick={() => setShown('')}>✏ Sửa số xe</button>
        </div>
      )}
    </div>
  );
}

// Tờ QR in ra dán ở cổng bảo vệ (A4). Quản trị / bảo vệ mở từ trang Bảo vệ cổng → 🖨 In QR dán cổng
export function GatePoster() {
  const link = `${window.location.origin}/cong`;
  const url = useQr(link);
  return (
    <div>
      <div className="page-head no-print">
        <h1>🖨 QR dán ở cổng bảo vệ</h1>
        <button className="btn primary" onClick={() => window.print()}>🖨 In</button>
      </div>
      <p className="small no-print">In tờ này (A4) dán ở cổng bảo vệ. Mọi tài xế, kể cả tài xế 3PL không dùng app, quét mã → gõ số xe → đưa mã QR hiện ra cho bảo vệ quét để đăng ký. Mã trên tờ này dùng chung, không đổi.</p>
      <div className="gate-poster">
        <div className="gate-poster-title">TÀI XẾ ĐĂNG KÝ XE VÀO KHO</div>
        <div className="gate-poster-steps"><div>① Quét mã QR này bằng điện thoại</div><div>② Nhập số xe</div><div>③ Đưa mã QR hiện ra cho bảo vệ quét</div></div>
        {url && <img src={url} alt={link} />}
        <div className="gate-poster-link">{link}</div>
      </div>
    </div>
  );
}
