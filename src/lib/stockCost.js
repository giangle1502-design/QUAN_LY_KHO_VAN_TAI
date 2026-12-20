// Giá mua của hàng trong kho (VNĐ / kg), lấy từ giá trên dòng PO.
// Giá KHÔNG ghi vào phiếu kho hay dòng tồn (ai cũng đọc được) mà tính lúc xem, từ trường giá riêng tư của PO
// (orderSecrets) — chỉ người được xem trường giá mua mới tính ra được.
// - Dòng phiếu nhập theo PO: giá của đúng dòng PO (đơn USD đã × tỷ giá).
// - Dòng tồn: giá theo lot (bình quân các phiếu nhập PO của mã hàng + lot đó, dù hàng đã chuyển STO / chuyển pháp nhân),
//   không có lot khớp thì bình quân gia quyền theo mã hàng + pháp nhân, rồi theo mã hàng.
import { useMemo } from 'react';
import { collection, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useShared } from './live';
import { useOrders } from './hooks';
import { useOrderMoney } from './orderMoney';
import { useOrderSecrets, viewOrder } from './orderSecrets';
import { isPrivate, isViewer } from './fields';

const num = (v) => Number(v) || 0;
const lotKey = (item, lot) => `${item}|${String(lot || '').trim().toUpperCase()}`;

export const COST_SRC = { po: 'Theo dòng PO', lot: 'Theo lot nhập từ PO', avg: 'Bình quân mã hàng theo pháp nhân', item: 'Bình quân mã hàng' };

export function useStockCost() {
  const { isAdmin, email, role, salesOnly, planner } = useApp();
  const money = useOrderMoney('PO');
  // Chỉ người xem được trường giá / thành tiền của PO (sale chỉ được xem giá đơn mình phụ trách thì không tính)
  const canSee = useMemo(() => {
    const me = { isAdmin, email, role, saleAdmin: role === 'kinh_doanh' && !salesOnly, planner };
    const fs = [money.priceKey, money.amountKey].filter(Boolean).map((k) => money.lineSeen.find((f) => f.key === k)).filter(Boolean);
    return fs.length > 0 && fs.every((f) => !isPrivate(f) || isViewer(f, me));
  }, [isAdmin, email, role, salesOnly, money.priceKey, money.amountKey, money.lineSeen]);

  const { rows: pos } = useOrders(canSee ? 'PO' : '__none__');
  const sec = useOrderSecrets(canSee ? 'PO' : '__none__');
  const mv = useShared(canSee ? 'mv|in|posted' : '', () => query(collection(db, 'movements'), where('type', '==', 'in'), where('status', '==', 'posted')));

  // Giá VNĐ/kg từng dòng PO: số đơn → { dòng: giá }
  const poPrice = useMemo(() => {
    const m = new Map();
    if (!canSee) return m;
    for (const o of pos) {
      const v = viewOrder(o, sec, money.headSeen, money.lineSeen);
      const byLine = {};
      for (const l of v.lines || []) {
        const p = money.lineMoney(l, v).price / money.perUnit;
        if (p > 0) byLine[l.no] = p;
      }
      m.set(o.id, byLine);
    }
    return m;
  }, [canSee, pos, sec, money]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bình quân gia quyền theo kg đã nhập từ PO
  const avg = useMemo(() => {
    const acc = { lot: new Map(), co: new Map(), item: new Map() };
    const add = (map, k, kg, p) => { const x = map.get(k) || { kg: 0, amt: 0 }; x.kg += kg; x.amt += kg * p; map.set(k, x); };
    for (const d of mv.snap?.docs || []) {
      const m = d.data();
      if (m.orderType !== 'PO' || !m.orderId) continue;
      const byLine = poPrice.get(m.orderId);
      if (!byLine) continue;
      for (const l of m.lines || []) {
        const p = byLine[l.orderLine];
        const kg = Math.abs(num(l.kg));
        if (!p || !kg) continue;
        if (String(l.lot || '').trim()) add(acc.lot, lotKey(l.item, l.lot), kg, p);
        add(acc.co, `${l.company ?? m.company ?? ''}|${l.item}`, kg, p);
        add(acc.item, l.item, kg, p);
      }
    }
    const fin = (map) => new Map([...map].map(([k, x]) => [k, x.kg ? x.amt / x.kg : 0]));
    return { lot: fin(acc.lot), co: fin(acc.co), item: fin(acc.item) };
  }, [mv.snap, poPrice]);

  return useMemo(() => {
    // Giá dòng tồn (hoặc bất kỳ dòng có item, lot, company): { price, src } | null
    const costOf = (r) => {
      if (!canSee || !r?.item) return null;
      const lp = String(r.lot || '').trim() ? avg.lot.get(lotKey(r.item, r.lot)) : 0;
      if (lp) return { price: lp, src: 'lot' };
      const cp = avg.co.get(`${r.company || ''}|${r.item}`);
      if (cp) return { price: cp, src: 'avg' };
      const ip = avg.item.get(r.item);
      return ip ? { price: ip, src: 'item' } : null;
    };
    // Giá dòng phiếu nhập: theo đúng dòng PO; phiếu khác (STO, trả về…) theo lot / bình quân
    const moveLineCost = (m, l) => {
      if (!canSee) return null;
      if (m.orderType === 'PO' && m.orderId) {
        const p = poPrice.get(m.orderId)?.[l.orderLine];
        if (p) return { price: p, src: 'po' };
      }
      return costOf({ ...l, company: l.company ?? m.company ?? '' });
    };
    return { canSee, costOf, moveLineCost, loading: canSee && mv.loading, unitLabel: 'đ/kg' };
  }, [canSee, avg, poPrice, mv.loading]);
}

// Cộng giá trị cho nhóm dòng tồn: { buyValue, buyPrice (đ/kg bình quân phần có giá), buyKg }
export function sumCost(rows, costOf) {
  let value = 0; let kgC = 0;
  for (const r of rows) {
    const c = costOf(r);
    const kg = num(r.kg);
    if (c && kg) { value += c.price * kg; kgC += kg; }
  }
  return { buyValue: kgC ? Math.round(value) : '', buyPrice: kgC ? Math.round(value / kgC) : '', buyKg: kgC };
}
// Gắn giá vào 1 dòng tồn
export function withCost(r, costOf) {
  const c = costOf(r);
  return c ? { ...r, buyPrice: Math.round(c.price), buyValue: Math.round(c.price * num(r.kg)), buySrc: COST_SRC[c.src] } : { ...r, buyPrice: '', buyValue: '', buySrc: '' };
}
// Cột báo cáo (ReportTable) — chỉ thêm khi người dùng được xem giá mua
export function costCols(sc, { src = false } = {}) {
  if (!sc.canSee) return [];
  return [
    { key: 'buyPrice', label: 'Giá mua (đ/kg)', num: true, int: true },
    { key: 'buyValue', label: 'Giá trị tồn (VNĐ)', num: true, int: true, sum: true },
    ...(src ? [{ key: 'buySrc', label: 'Cách tính giá', hideDefault: true }] : []),
  ];
}
