import { useEffect, useState } from 'react';
import { gateKey, useQr, usePlateQr } from '../lib/qr';
import { gateLookup } from '../lib/gate';
import { normPlate } from '../lib/utils';

// ============================================================================
// QR chung dán ở cổng bảo vệ, dùng cho MỌI tài xế (có app hay tài xế 3PL không dùng app):
// tài xế quét QR dán ở cổng → mở trang này (không cần tài khoản) → gõ số xe → hiện mã QR theo số xe
// (tự đổi 30 giây, ảnh chụp cũ không dùng được) → bảo vệ quét để đăng ký xe vào kho.
// Chỉ hiện mã QR khi số xe đã được vận tải nhập vào chuyến (danh bạ gatePlates, chỉ đọc đúng số xe đã gõ,
// không có tên / CCCD / SĐT). Chưa có chuyến: báo tài xế gọi điều phối / đơn vị vận tải nhập số xe.
// ============================================================================
const KEY = 'gate-plate';
const big = { width: '100%', padding: 14, fontSize: 18 };

export default function GatePage() {
  const [plate, setPlate] = useState(() => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } });
  const [shown, setShown] = useState('');
  const [trips, setTrips] = useState([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const { url, left } = usePlateQr(shown);
  useEffect(() => { document.title = 'Đăng ký xe vào kho'; }, []);
  const ok = gateKey(plate).length >= 5;
  const show = async () => {
    if (!ok || busy) return;
    try { localStorage.setItem(KEY, plate.trim()); } catch { /* bỏ qua */ }
    setMsg(''); setBusy(true);
    try {
      const list = await gateLookup(plate);
      if (!list.length) { setMsg(`Xe ${plate.trim()} chưa có chuyến. Đơn vị vận tải / điều phối phải nhập số xe vào chuyến trước, rồi bấm lại.`); return; }
      setTrips(list); setShown(plate.trim());
    } catch (e) { setMsg(e.message); } finally { setBusy(false); }
  };
  const where = (t) => (t.dest ? `Giao vào ${t.destName || t.dest}` : t.purpose === 'import' ? `Giao vào ${t.whName || t.wh}` : `Lấy hàng tại ${t.whName || t.wh}`);

  return (
    <div className="gate-page">
      <h1>🚚 Đăng ký xe vào kho</h1>
      {!shown ? (
        <>
          <p>Nhập <b>số xe</b> của bạn rồi bấm <b>Hiện mã QR</b>. Đưa mã cho bảo vệ quét.</p>
          <input className="gate-input" autoFocus placeholder="Số xe, vd 51C12345" value={plate}
            onChange={(e) => setPlate(normPlate(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && show()} />
          <button className="btn primary" style={big} disabled={!ok || busy} onClick={show}>{busy ? 'Đang tìm chuyến…' : '🔳 Tìm chuyến và hiện mã QR'}</button>
          {msg && <div className="gate-note" style={{ marginTop: 10 }}>❌ {msg}</div>}
        </>
      ) : (
        <div className="gate-qr">
          <div className="trip-qr-plate">{shown}</div>
          {trips.map((t) => <div key={t.id} className="small">🚚 Chuyến <b>{t.id}</b> · {where(t)}</div>)}
          {url ? <img src={url} alt="Mã QR xe" /> : <div style={{ padding: 60 }}>Đang tạo mã…</div>}
          <div>Mã đổi sau {left}s</div>
          <div className="small">Đưa màn hình cho <b>bảo vệ</b> quét. Tăng độ sáng màn hình nếu khó quét.</div>
          <div className="gate-note">Bảo vệ báo <b>không có chuyến</b> ở kho này? Gọi điều phối của đơn vị vận tải.</div>
          <button className="btn" style={{ ...big, marginTop: 10 }} onClick={() => { setShown(''); setTrips([]); }}>✏ Sửa số xe</button>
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
      <p className="small no-print">In tờ này (A4) dán ở cổng bảo vệ. Mọi tài xế, kể cả tài xế 3PL không dùng app, quét mã → gõ số xe → thấy chuyến của xe (vận tải đã nhập số xe) → đưa mã QR hiện ra cho bảo vệ quét để xác nhận xe đến. Mã trên tờ này dùng chung, không đổi.</p>
      <div className="gate-poster">
        <div className="gate-poster-title">TÀI XẾ ĐĂNG KÝ XE VÀO KHO</div>
        <div className="gate-poster-steps"><div>① Quét mã QR này bằng điện thoại</div><div>② Nhập số xe</div><div>③ Đưa mã QR hiện ra cho bảo vệ quét</div></div>
        {url && <img src={url} alt={link} />}
        <div className="gate-poster-link">{link}</div>
      </div>
    </div>
  );
}
