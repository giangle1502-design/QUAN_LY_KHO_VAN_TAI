import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import PrintMovement from '../stock/PrintMovement';

// ============================================================================
// 🖨 Phiếu giao hàng của "Phiếu xuất kho mới" (Danh sách hàng hóa cần xử lý, LE 20/12/2026).
// Dùng đúng phiếu giao hàng đang dùng của phiếu xuất (mẫu GHA có logo / mẫu in tự thiết kế theo công ty, khách),
// dựng từ phiếu chứng từ reissueSlips (không trừ tồn, không ghi lần in lên phiếu kho). /hang-can-xu-ly/phieu/:id/in
// ============================================================================

export function reissueNote(p) {
  const whs = [...new Set((p.lines || []).flatMap((l) => String(l.warehouse || '').split(',').map((x) => x.trim())).filter(Boolean))];
  const pxs = [...new Set((p.lines || []).flatMap((l) => l.fromPx || []))];
  return {
    id: p.id, reissue: true, type: 'out', status: p.status === 'cancelled' ? 'cancelled' : 'posted', cancelReason: p.cancelReason || '',
    date: p.date || '', company: p.company || '', warehouse: whs[0] || '',
    partyCode: p.partyCode || '', partyName: p.partyName || '', shipCode: p.shipCode || '', orderId: '', palletMode: '', createdByName: p.createdByName || '',
    note: [p.note, pxs.length ? `Theo phiếu xuất ${pxs.join(', ')}` : ''].filter(Boolean).join(' · '),
    lines: (p.lines || []).map((l) => ({ item: l.item, itemName: l.itemName || '', kg: Number(l.kg) || 0, bags: 0, lot: l.lot || '', company: p.company || '' })),
  };
}

export default function PrintReissue() {
  const { id } = useParams();
  const [p, setP] = useState(undefined);
  useEffect(() => { getDoc(doc(db, 'reissueSlips', id)).then((s) => setP(s.exists() ? { ...s.data(), id: s.id } : null)).catch(() => setP(null)); }, [id]);
  if (p === undefined) return <div className="center">Đang tải…</div>;
  if (!p) return <div className="center">Không tìm thấy phiếu {id} (hoặc bạn không có quyền xem).</div>;
  return <PrintMovement key={id} preset={reissueNote(p)} />;
}
