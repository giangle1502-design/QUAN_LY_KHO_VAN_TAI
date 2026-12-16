import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { OPEN_STATUSES } from './orders';
import { OPEN_PLAN, planLeft } from './shipPlans';

// Đổi mã hàng khi lập phiếu xuất từ DO (LE 15/12/2026): kho của DO hết tồn mã đặt, khách đồng ý lấy mã thay thế.
// Trong 1 giao dịch:
// - SO: dòng mã cũ giảm đúng số kg đổi, thêm 1 dòng mới mã thay thế (cùng kho, mã giao, TTHH, quy cách… của dòng cũ);
//   giá bán của dòng mới để trống (không tự điền giá: Sale / kế toán bổ sung)
// - DO: dòng mã cũ giảm số kg đó, thêm dòng DO mới gắn dòng SO mới
// - Ghi lịch sử ở SO (history) và DO (itemSwaps)
const n = (v) => Number(v) || 0;
const r3 = (x) => Math.round(x * 1000) / 1000;
const EPS = 0.001;
// Trường của dòng SO chép sang dòng mã mới (không chép số lượng, đã giao, giá / tiền)
const COPY_KEYS = ['dueDate', 'warehouse', 'fromWarehouse', 'toWarehouse', 'shipCode', 'shipAddress', 'packing', 'goodsStatus', 'carrier'];

export async function swapDoItem({ planId, orderId, oldNo, ship, newItem, newItemName, kg, reason }, user) {
  kg = r3(n(kg));
  if (!(kg > EPS)) throw new Error('Nhập số kg đổi sang mã mới.');
  if (!newItem) throw new Error('Chọn mã hàng thay thế.');
  const oRef = doc(db, 'orders', orderId);
  const pRef = doc(db, 'shipPlans', planId);
  return runTransaction(db, async (tx) => {
    const [os, ps] = [await tx.get(oRef), await tx.get(pRef)];
    if (!os.exists()) throw new Error(`Không tìm thấy đơn ${orderId}.`);
    if (!ps.exists()) throw new Error(`Không tìm thấy DO ${planId}.`);
    const o = os.data();
    const p = ps.data();
    if (o.type !== 'SO') throw new Error('Chỉ đổi mã được cho DO của đơn bán (SO).');
    if (!OPEN_STATUSES.includes(o.status)) throw new Error(`Đơn ${orderId} không còn mở, không đổi mã được.`);
    if (!OPEN_PLAN.includes(p.status)) throw new Error(`DO ${planId} đã xuất xong / đã hủy.`);
    const ol = (o.lines || []).find((l) => l.no === oldNo);
    if (!ol) throw new Error(`Không tìm thấy dòng ${oldNo} của ${orderId}.`);
    if (ol.item === newItem) throw new Error('Mã thay thế trùng mã đang xuất.');
    const soLeft = n(ol.qtyKg) - n(ol.doneKg);
    if (kg > soLeft + EPS) throw new Error(`Dòng ${ol.item} của ${orderId} chỉ còn ${r3(soLeft)} kg chưa giao.`);
    // Dòng DO của dòng SO đó (đúng mã giao nếu lập theo mã giao), còn nhiều nhất trước
    const idx = (p.lines || []).map((l, i) => ({ l, i }))
      .filter(({ l }) => l.orderLine === oldNo && (ship == null || ship === '' || (l.shipCode || '') === ship))
      .sort((a, b) => planLeft(b.l) - planLeft(a.l))[0]?.i;
    if (idx == null) throw new Error(`DO ${planId} không có dòng ${ol.item}.`);
    const pl = p.lines[idx];
    if (kg > planLeft(pl) + EPS) throw new Error(`DO ${planId} chỉ còn ${r3(planLeft(pl))} kg ${ol.item} chưa xuất.`);
    const newNo = Math.max(n(o.nextLineNo), ...(o.lines || []).map((l) => n(l.no) + 1), 1);
    const at = new Date().toISOString();
    const why = String(reason || '').trim();
    // Đổi hết dòng chưa giao gì: bỏ hẳn dòng mã cũ (để SO không còn dòng 0 kg, sửa đơn sau không bị chặn)
    const gone = (l) => r3(n(l.qtyKg) - kg) <= EPS && n(l.doneKg) <= EPS;
    const lines = [...o.lines.flatMap((l) => (l.no !== oldNo ? [l] : gone(l) ? [] : [{ ...l, qtyKg: r3(n(l.qtyKg) - kg) }])),
      { ...Object.fromEntries(COPY_KEYS.filter((k) => ol[k] != null).map((k) => [k, ol[k]])),
        no: newNo, item: newItem, itemName: newItemName || '', qtyKg: kg, doneKg: 0,
        swapFrom: { no: oldNo, item: ol.item, planId, at, by: user.email } }];
    const change = `Dòng ${oldNo} ${ol.item}: ${r3(n(ol.qtyKg))} → ${r3(n(ol.qtyKg) - kg)} kg${gone(ol) ? ' (bỏ dòng)' : ''}; thêm dòng ${newNo} ${newItem} ${kg} kg (giá bán chưa có, Sale / kế toán bổ sung)`;
    tx.update(oRef, {
      lines, nextLineNo: newNo + 1, updatedAt: at, updatedBy: user.email,
      history: [...(o.history || []), { at, by: user.email, byName: user.name || '', action: `Đổi mã hàng khi xuất theo DO ${planId}: ${ol.item} → ${newItem} ${kg} kg${why ? ` (${why})` : ''}`, changes: [change] }],
    });
    const { doneKg: _d, byMove: _b, cutKg: _c, cutBy: _cb, ...base } = pl;
    const pLines = [...p.lines.flatMap((l, i) => (i !== idx ? [l] : gone(l) ? [] : [{ ...l, qtyKg: r3(n(l.qtyKg) - kg) }])),
      { ...base, orderLine: newNo, item: newItem, itemName: newItemName || '', qtyKg: kg, doneKg: 0, swapFrom: { orderLine: oldNo, item: ol.item } }];
    const swap = { at, by: user.email, byName: user.name || '', from: ol.item, fromLine: oldNo, to: newItem, toLine: newNo, kg, reason: why };
    tx.update(pRef, { lines: pLines, itemSwaps: [...(p.itemSwaps || []), swap], updatedAt: at, updatedBy: user.email });
    return { newNo, planLines: pLines, swap };
  });
}
