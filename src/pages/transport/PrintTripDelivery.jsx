import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import PrintMovement from '../stock/PrintMovement';
import { tripDeliveryNote } from '../../lib/tripDelivery';

// Đơn vị vận tải in phiếu giao hàng của 1 Shipment (LE 16/12/2026: đã tạo đơn là vận tải in được).
// Kho đã lập phiếu xuất cho Shipment → in đúng phiếu giao hàng của kho (cùng mẫu, 3 liên, số thực xuất).
// Chưa có phiếu xuất → in theo số lượng DO trên Shipment (ghi rõ là dự kiến).
export default function PrintTripDelivery() {
  const { id } = useParams();
  const [st, setSt] = useState(undefined);
  useEffect(() => {
    (async () => {
      const s = await getDoc(doc(db, 'trips', id)).catch(() => null);
      if (!s?.exists()) return setSt(null);
      const trip = { ...s.data(), id: s.id };
      const ms = await getDocs(query(collection(db, 'movements'), where('tripId', '==', id))).then((q) => q.docs.map((d) => ({ ...d.data(), id: d.id }))).catch(() => []);
      // Phiếu xuất gắn với Shipment: theo chuyến trên phiếu, hoặc dòng Shipment lập từ phiếu xuất
      const lineIds = [...new Set((trip.lines || []).map((l) => l.movementId).filter((x) => x && !ms.some((m) => m.id === x)))];
      const more = await Promise.all(lineIds.map((x) => getDoc(doc(db, 'movements', x)).then((d) => (d.exists() ? { ...d.data(), id: d.id } : null)).catch(() => null)));
      const pxs = [...ms, ...more.filter(Boolean)].filter((m) => m.type === 'out' && m.status !== 'cancelled' && !m.toCompany);
      // Phiếu gộp 1 xe nhiều SO (groupId) in chung: mỗi nhóm 1 phiếu giao
      const seen = new Set();
      const slips = pxs.sort((a, b) => String(a.id).localeCompare(String(b.id))).filter((m) => { const k = m.groupId || m.id; if (seen.has(k)) return false; seen.add(k); return true; });
      setSt({ trip, slips });
    })();
  }, [id]);
  if (st === undefined) return <div className="center">Đang tải…</div>;
  if (!st) return <div className="center">Không tìm thấy Shipment {id}.</div>;
  const { trip, slips } = st;
  if (trip.status === 'cancelled') return <div className="center">Shipment {id} đã hủy, không in phiếu giao hàng.</div>;
  if (slips.length === 1) return <Navigate replace to={`/kho/phieu/${slips[0].id}/in?vt=${encodeURIComponent(id)}`} />;
  if (slips.length > 1) {
    return (
      <div className="center">
        <div className="card narrow">
          <h3>Shipment {id} có {slips.length} phiếu xuất</h3>
          <p className="small">Mỗi phiếu xuất in 1 phiếu giao hàng (3 liên).</p>
          {slips.map((m) => (
            <div key={m.id} style={{ margin: '6px 0' }}>
              <Link className="btn" to={`/kho/phieu/${m.id}/in?vt=${encodeURIComponent(id)}`}>🖨 {m.groupId || m.id}</Link>{' '}
              <span className="small">{m.orderId} · {m.partyName || m.partyCode}</span>
            </div>
          ))}
          <Link className="btn ghost" to="/van-tai?tab=chuyen">← Shipment</Link>
        </div>
      </div>
    );
  }
  return <PrintMovement key={id} preset={tripDeliveryNote(trip)} presetTrip={trip} />;
}
