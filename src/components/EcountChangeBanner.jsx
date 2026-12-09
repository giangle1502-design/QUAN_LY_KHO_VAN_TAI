import { useState } from 'react';
import { useApp } from '../context/AppContext';
import { resolveEcountChange } from '../lib/ecountSales';
import { fmtDateTime } from '../lib/utils';

// Dải đỏ: Ecount sửa phiếu bán sau khi kho đã lập phiếu xuất / in phiếu soạn. Quản trị bấm "Đã xử lý" khi đã sửa tay.
// order: SO (đọc ecountChange của đơn) · slip: phiếu xuất (ecountChange ghi kèm orderId)
export function EcountChangeBanner({ order, slip }) {
  const { isAdmin, email, name } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ch = (order || slip)?.ecountChange;
  if (!ch || ch.resolvedAt) return null;
  const orderId = order?.id || ch.orderId || '';
  const done = async () => {
    setBusy(true); setErr('');
    try { await resolveEcountChange(orderId, ch, { email, name }); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <div className="no-print" role="alert" style={{ flexBasis: '100%', background: '#fde2e1', border: '2px solid #c00', color: '#900', borderRadius: 6, padding: '8px 12px', margin: '6px 0' }}>
      <b>⚠️ Ecount đã sửa phiếu {ch.key}{orderId ? ` (đơn ${orderId})` : ''}</b> · {fmtDateTime(ch.at)}
      <div>Thay đổi: {ch.text}</div>
      {ch.why && <div>{ch.why}</div>}
      <div className="small">Không tự sửa vì kho đã lập phiếu xuất / in phiếu soạn. Kiểm tra lại số lượng, mã hàng trước khi soạn / xuất; sửa SO, phiếu xuất cho khớp Ecount rồi bấm Đã xử lý.</div>
      {isAdmin && <button type="button" className="btn sm" disabled={busy} onClick={done} style={{ marginTop: 4 }}>✔ Đã xử lý</button>}
      {err && <div className="req">{err}</div>}
    </div>
  );
}
