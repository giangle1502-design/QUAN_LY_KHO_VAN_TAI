import { useEffect, useMemo, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';

// Đơn đã xong / đóng không nằm trong danh sách "đơn đang mở" nhưng chuyến / phiếu xuất của nó còn chạy
// (vd. STO đã xuất hết ở cảng, xe đang chở về Đức Hòa): đọc riêng từng đơn để lấy Số cont (LE 17/12/2026).
// Trả về danh sách đơn đang mở + các đơn được nhắc tới còn thiếu (đọc 1 lần / đơn).
const cache = new Map();
export function useOrdersWithRefs(orders, ids, enabled = true) {
  const [extra, setExtra] = useState([]);
  const key = useMemo(() => {
    const have = new Set(orders.map((o) => o.id));
    return [...new Set(ids.filter((id) => id && !have.has(id)))].sort().join('|');
  }, [orders, ids]);
  useEffect(() => {
    if (!enabled || !key) { setExtra([]); return undefined; }
    let live = true;
    Promise.all(key.split('|').map((id) => {
      if (!cache.has(id)) cache.set(id, getDoc(doc(db, 'orders', id)).then((s) => (s.exists() ? { ...s.data(), id: s.data().id || s.id } : null)).catch(() => null));
      return cache.get(id);
    })).then((rows) => { if (live) setExtra(rows.filter(Boolean)); });
    return () => { live = false; };
  }, [key, enabled]);
  return useMemo(() => (extra.length ? [...orders, ...extra.filter((o) => !orders.some((x) => x.id === o.id))] : orders), [orders, extra]);
}
