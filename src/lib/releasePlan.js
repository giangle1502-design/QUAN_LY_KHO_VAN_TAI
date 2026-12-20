// ============================================================================
// Dự kiến hàng giải chấp theo DO (LE 20/12/2026) – thay tab "Hàng thiếu cho đơn bán" (tính theo SO).
// Mỗi dòng DO còn phải xuất (đã xác nhận DO, chưa lập đủ phiếu xuất) so với tồn KTC + DGC dùng được:
//  - DO đã chỉ định kho: tính chính xác phần thiếu (cấp tồn dùng được theo ngày giao sớm trước), phần thiếu lấy hàng HTC
//    theo FIFO ngày nhập, gom theo ngân hàng → Đề nghị giải chấp như đang làm.
//  - DO chưa chỉ định kho: cột Ghi chú liệt kê tồn mã hàng ở từng kho theo TTHH (VD "Sotrans HTC 25 tấn · Cảng VICT HTC 99 tấn ·
//    Đức Hòa KTC 5 tấn") để người dùng chọn kho; kho chọn được ghi luôn thành kho xuất của dòng DO.
// Ngày = Ngày giao trên DO để admin dự trù số lượng cần giải chấp sắp tới.
// ============================================================================
import { useMemo } from 'react';
import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { useCollection, useCompanies, useStock, useWaitingOut } from './hooks';
import { OPEN_PLAN, isSalePlan, planLeft, usePlans } from './shipPlans';
import { usePendingRelease } from './shortfall';
import { groupCodes } from './legalTransfer';
import { blockLocSet, inBlockLoc } from '../catalogs';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
const key = (co, wh, item) => `${co}|${wh}|${item}`;

export function computeReleasePlan({ plans, stock, locked, pending = new Map(), waiting = new Map(), group = new Set(), whName = (x) => x }) {
  const held = (r) => waiting.byStock?.get(r._id)?.kg || 0;
  // Tồn theo công ty + kho + mã: dùng được (KTC/DGC) và lô HTC còn trống (trừ phần đã nằm trong đề nghị chờ duyệt)
  const usable = new Map();
  const lots = new Map();
  const byItem = new Map(); // mã hàng → dòng tồn (cho Ghi chú)
  for (const r of stock) {
    const kg = n(r.kg) - held(r);
    if (kg <= 0.001) continue;
    const k = key(r.company || '', r.warehouse, r.item);
    if (locked.has(r.goodsStatus)) {
      if (r.goodsStatus === 'HTC') { const free = r3(kg - (pending.get(r._id) || 0)); if (free > 0.001) lots.set(k, [...(lots.get(k) || []), { ...r, free }]); }
    } else usable.set(k, (usable.get(k) || 0) + kg);
    byItem.set(r.item, [...(byItem.get(r.item) || []), { ...r, kg }]);
  }
  for (const l of lots.values()) l.sort((a, b) => String(a.inDate || '').localeCompare(String(b.inDate || '')));
  // Dòng DO còn phải xuất (trừ phần đã có phiếu xuất chờ giải chấp), ngày giao sớm trước
  const lines = [];
  const wl = new Map(); // bản sao số đã có phiếu chờ giải chấp theo SO (không sửa dữ liệu của hook)
  for (const p of plans) {
    if (!OPEN_PLAN.includes(p.status) || isSalePlan(p)) continue;
    if (!wl.has(p.orderId)) wl.set(p.orderId, { ...(waiting.get(p.orderId)?.byLine || {}) });
    const w = wl.get(p.orderId);
    (p.lines || []).forEach((l, idx) => {
      let left = planLeft(l);
      const used = Math.min(left, w[l.orderLine] || 0);
      if (used) w[l.orderLine] = (w[l.orderLine] || 0) - used; // không trừ 2 lần cho 2 DO cùng dòng SO
      left = r3(left - used);
      if (left <= 0.001) return;
      lines.push({ key: `${p.id}#${idx}`, planId: p.id, idx, date: p.date || '', orderId: p.orderId, partyCode: p.partyCode || '', partyName: p.partyName || '',
        company: l.company || p.company || '', item: l.item, itemName: l.itemName || '', shipCode: l.shipCode || '', warehouse: l.warehouse || '', left });
    });
  }
  lines.sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')) || a.planId.localeCompare(b.planId) || a.idx - b.idx);
  const useLeft = new Map(usable);
  const lotLeft = new Map(); // stockId → kg còn trống sau khi đã gợi ý cho dòng trước
  return lines.map((x) => {
    // Ghi chú: tồn mã hàng ở các kho (công ty của DO + công ty cùng chủ), theo kho + TTHH
    const cos = new Set([x.company, ...(group.has(x.company) ? group : [])]);
    const agg = new Map();
    for (const r of byItem.get(x.item) || []) {
      if (!cos.has(r.company || '')) continue;
      const k = `${r.warehouse}|${r.company || ''}|${r.goodsStatus || ''}`;
      const a = agg.get(k) || { warehouse: r.warehouse, company: r.company || '', status: r.goodsStatus || '', kg: 0 };
      a.kg += r.kg; agg.set(k, a);
    }
    const stockByWh = [...agg.values()].sort((a, b) => b.kg - a.kg);
    const note = stockByWh.map((a) => `${whName(a.warehouse)}${a.company && a.company !== x.company ? ` (${a.company})` : ''} ${a.status}: ${r3(a.kg / 1000)} tấn`).join(' · ');
    const whOpts = [...new Set(stockByWh.filter((a) => a.company === x.company).map((a) => a.warehouse))];
    if (!x.warehouse) return { ...x, note, whOpts, stockByWh, exact: false, usable: 0, short: 0, plan: [], uncovered: 0 };
    const k = key(x.company, x.warehouse, x.item);
    const u = useLeft.get(k) || 0;
    const take = Math.min(u, x.left);
    useLeft.set(k, u - take);
    const short = r3(x.left - take);
    let rest = short;
    const plan = [];
    for (const lot of lots.get(k) || []) {
      if (rest <= 0.001) break;
      const free = lotLeft.has(lot._id) ? lotLeft.get(lot._id) : lot.free;
      if (free <= 0.001) continue;
      const kg = r3(Math.min(rest, free));
      plan.push({ stockId: lot._id, pledgee: lot.pledgee || '', kg });
      lotLeft.set(lot._id, r3(free - kg));
      rest = r3(rest - kg);
    }
    return { ...x, note, whOpts, stockByWh, exact: true, usable: r3(take), short, plan, uncovered: r3(Math.max(0, rest)) };
  });
}

export function useReleasePlan(whName) {
  const { rows: stock, loading } = useStock('');
  const { rows: plans } = usePlans();
  const statuses = useCollection('goodsStatus').rows;
  const locations = useCollection('locations').rows;
  const companies = useCompanies();
  const pending = usePendingRelease();
  const waiting = useWaitingOut();
  const rows = useMemo(() => {
    const locked = new Set(statuses.filter((s) => s.allowOutbound === false).map((s) => s.code));
    if (!statuses.length) locked.add('HTC');
    const bl = blockLocSet(locations);
    return computeReleasePlan({ plans, stock: stock.filter((r) => !inBlockLoc(r, bl)), locked, pending, waiting, group: groupCodes(companies), whName });
  }, [plans, stock, statuses, locations, companies, pending, waiting, whName]);
  return { rows, loading };
}

// Chọn kho ở Dự kiến giải chấp = ghi kho xuất cho dòng DO (LE 20/12/2026: "Nên chọn là kho xuất")
export async function setPlanLineWh(planId, idx, warehouse, user) {
  const ref = doc(db, 'shipPlans', planId);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error(`Không tìm thấy DO ${planId}.`);
    const p = s.data();
    const lines = (p.lines || []).map((l, i) => (i === idx ? { ...l, warehouse } : l));
    const at = new Date().toISOString();
    tx.update(ref, { lines, updatedAt: at, updatedBy: user.email,
      history: [...(p.history || []), { at, by: user.email, byName: user.name || '', action: `Dự kiến giải chấp: chọn kho xuất ${warehouse} cho ${lines[idx]?.item || ''}` }] });
  });
}
