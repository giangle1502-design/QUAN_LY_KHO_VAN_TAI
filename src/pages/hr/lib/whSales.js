import { useEffect, useState } from 'react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';

// Sản lượng kg đã xuất của từng sale trong tháng (cho Lương doanh số), lấy từ phiếu xuất của app kho
// (thay cho "Hàng đã xuất" của app Sale cũ). Phiếu xuất = movements type 'out' theo ngày phiếu; sale = người phụ trách SO.
// Không tính SO chuyển pháp nhân (CPN) và SO trả hàng mượn (TMK) — giống báo cáo Phân tích bán hàng.
export function useSaleKgByMonth(month, enabled = true) {
  const [st, setSt] = useState({ kgBy: {}, error: null });
  useEffect(() => {
    if (!enabled || !month) return undefined;
    let dead = false;
    (async () => {
      try {
        const from = `${month}-01`; const to = `${month}-31`;
        const snap = await getDocs(query(collection(db, 'movements'), where('date', '>=', from), where('date', '<=', to)));
        const outs = snap.docs.map((d) => d.data()).filter((m) => m.type === 'out' && !['cancelled', 'draft'].includes(m.status));
        const ids = new Set();
        outs.forEach((m) => (m.lines || []).forEach((l) => { const o = l.orderId || m.orderId; if (o) ids.add(o); }));
        const orders = new Map();
        await Promise.all([...ids].map(async (id) => { try { const s = await getDoc(doc(db, 'orders', id)); if (s.exists()) orders.set(id, s.data()); } catch { /* không có quyền đọc đơn */ } }));
        const kgBy = {};
        outs.forEach((m) => (m.lines || []).forEach((l) => {
          const o = orders.get(l.orderId || m.orderId);
          if (!o || o.type !== 'SO' || ['CPN', 'TMK'].includes(o.orderKind) || !o.sales) return;
          const e = String(o.sales).toLowerCase();
          kgBy[e] = (kgBy[e] || 0) + (Number(l.kg) || 0);
        }));
        if (!dead) setSt({ kgBy, error: null });
      } catch (e) { if (!dead) setSt({ kgBy: {}, error: e.message }); }
    })();
    return () => { dead = true; };
  }, [month, enabled]);
  return st;
}
