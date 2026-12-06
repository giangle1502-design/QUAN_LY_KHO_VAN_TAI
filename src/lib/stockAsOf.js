import { createContext, useContext, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { useStock } from './hooks';
import { orderTypeOf, useMovesRange } from './slips';
import { effectsOf, stockId } from './stock';
import { vnDate } from './trips';

// ============================================================================
// Tồn kho tại 1 ngày ("Tồn đến ngày"): tồn hiện tại trừ ngược các phiếu đã ghi tồn có ngày phiếu SAU ngày đó.
// Vd. phiếu xuất ngày mai đã trừ tồn ngay khi lập → xem tồn hôm nay vẫn còn hàng đó.
// Chỉ đọc thêm phiếu kho từ ngày hôm sau trở đi (thường rất ít), dùng chung kết nối với các báo cáo khác.
// Phiếu chờ nhận / chờ giải chấp chưa vào tồn và phiếu đã hủy không tính.
// ============================================================================

const n = (v) => Number(v) || 0;
const EPS = 0.0005;
export const addDays = (ymd, d) => { const x = new Date(`${ymd}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

// Chọn nhanh ngày xem tồn
export function asOfPresets(today = vnDate()) {
  const d = new Date(`${today}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // thứ Hai = 0
  const monthEnd = (k) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 0)).toISOString().slice(0, 10);
  return [
    ['today', 'Hôm nay', today],
    ['tomorrow', 'Ngày mai', addDays(today, 1)],
    ['lastWeek', 'Cuối tuần trước', addDays(today, -dow - 1)],
    ['lastMonth', 'Cuối tháng trước', monthEnd(0)],
    ['month', 'Cuối tháng này', monthEnd(1)],
  ];
}

// asOf: 'YYYY-MM-DD' (rỗng = hôm nay). Trả về { rows, future, loading, error }
//  - rows: dòng tồn như useStock nhưng tại cuối ngày asOf
//  - future: biến động của phiếu sau ngày asOf đã bị trừ ngược (để báo cáo Sale cộng lại vào "chưa giao" / "sắp về")
export function useStockAsOf(wh, asOf) {
  const { inMyWarehouses } = useApp();
  const day = asOf || vnDate();
  const cur = useStock(wh);
  const mv = useMovesRange(addDays(day, 1), '9999');
  return useMemo(() => {
    const future = [];
    for (const m of mv.rows) {
      if (m.status !== 'posted' || !m.date || m.date <= day) continue;
      const ot = orderTypeOf(m);
      for (const e of effectsOf(m)) {
        if (wh && wh !== '__none__' && e.warehouse !== wh) continue;
        if (!inMyWarehouses(e.warehouse)) continue;
        future.push({ ...e, mvId: m.id, mvType: m.type, mvDate: m.date, orderType: ot, orderId: m.orderId || '' });
      }
    }
    if (!future.length) return { rows: cur.rows, future, loading: cur.loading || mv.loading, error: cur.error || mv.error };
    const by = new Map(cur.rows.map((r) => [r._id || stockId(r), { ...r }]));
    for (const e of future) {
      const id = stockId(e);
      let r = by.get(id);
      if (!r) {
        r = { _id: id, warehouse: e.warehouse, location: e.location, item: e.item, itemName: e.itemName, lot: e.lot, mfgDate: e.mfgDate, expDate: e.expDate,
          inDate: e.inDate, goodsStatus: e.goodsStatus, pledgee: e.pledgee, company: e.company, bags: 0, pallets: 0, kg: 0 };
        by.set(id, r);
      }
      r.bags = n(r.bags) - n(e.dBags);
      r.pallets = n(r.pallets) - n(e.dPallets);
      r.kg = n(r.kg) - n(e.dKg);
      r.asOfAdj = true;
    }
    const rows = [...by.values()].filter((r) => n(r.bags) > EPS || n(r.pallets) > EPS || n(r.kg) > 0.001);
    return { rows, future, loading: cur.loading || mv.loading, error: cur.error || mv.error };
  }, [cur, mv, day, wh, inMyWarehouses]);
}

// Số phiếu sau ngày xem (để hiện ghi chú)
export const futureSlipIds = (future) => [...new Set(future.map((e) => e.mvId))];

// Ngày xem tồn của trang báo cáo (rỗng = hôm nay), các báo cáo tồn đọc qua useAsOf()
export const AsOfContext = createContext('');
export const useAsOf = () => useContext(AsOfContext);

// Phiếu sau ngày xem đã trừ ngược: xuất bán (SO) → cộng lại vào "chưa giao", nhập mua (PO) → cộng lại vào "sắp về"
export function futureOrderQty(future, inScope = () => true) {
  const so = new Map(); const po = new Map();
  for (const e of future) {
    if (!inScope(e)) continue;
    if (e.mvType === 'out' && e.orderType === 'SO' && n(e.dKg) < 0) so.set(e.item, n(so.get(e.item)) - n(e.dKg));
    if (e.mvType === 'in' && e.orderType === 'PO' && n(e.dKg) > 0) po.set(e.item, n(po.get(e.item)) + n(e.dKg));
  }
  return { so, po };
}
