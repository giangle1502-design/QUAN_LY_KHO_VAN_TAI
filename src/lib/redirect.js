import { collection, doc, getDoc, getDocs, query, runTransaction, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { cancelMovement } from './stock';
import { leftKg, lineShip, lineWh, splitConts, statusOf } from './orders';
import { plannedByLine } from './shipPlans';
import { notifyPlan } from './chat';
import { enrichLine } from './dispatch';
import { gateSync } from './gate';
import { locWh } from './whGroups';
import { today } from './utils';

// ============================================================================
// 17/12/2026 (LE): Shipment STO đã chỉ định xe về kho mình (tài xế đã nhận) nhưng cont đổi sang GIAO THẲNG KHÁCH.
// Không hủy STO, không hủy chuyến, không lập DO tay: 1 nút "🔁 Giao thẳng khách" trên Shipment:
//  1. (nếu kho cảng đã lập phiếu xuất STO cho chuyến này) hủy phiếu xuất STO đó → hàng về lại tồn kho cảng
//  2. lập DO cho SO đã chọn (cùng cont, cùng kho cảng / vị trí, cùng đơn vị vận tải), dòng phân bổ của cont chuyển sang SO
//  3. giảm số lượng dòng STO đúng phần chuyển đi (hết thì STO tự đóng / hủy)
//  4. đổi Shipment: giữ nguyên xe, tài xế, trạng thái; đổi điểm giao sang khách (mã giao), bỏ bước bảo vệ / thủ kho kho nhận,
//     ghi trip.redirect để link tài xế hiện cảnh báo "Đổi điểm giao"
// ============================================================================

const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const EPS = 0.5;
const nowISO = () => new Date().toISOString();
const r3 = (x) => Math.round(x * 1000) / 1000;
const contKey = (c) => String(c || '').replace(/\s+/g, '').toUpperCase();

export const isStoTrip = (t, oMap) => (t.lines || []).length > 0 && (t.lines || []).every((l) => oMap.get(l.orderId)?.type === 'STO');
// Đổi được khi chuyến còn chạy và xe chưa tới / chưa vào kho nhận
export const canRedirect = (t, oMap) => t.source === 'plan' && !['completed', 'cancelled'].includes(t.status) && t.yard !== 'dest' && !t.driverAtDestAt && !t.driverDeliveredAt
  && !t.cancelPending && isStoTrip(t, oMap);

// Các phiếu xuất STO (chưa hủy) đã lập cho chuyến này ở kho xuất
export async function stoMovesOfTrip(t) {
  const ids = [...new Set((t.lines || []).map((l) => l.orderId))];
  const out = [];
  for (const id of ids) {
    const s = await getDocs(query(collection(db, 'movements'), where('orderId', '==', id)));
    for (const d of s.docs) {
      const m = { ...d.data(), id: d.id };
      if (m.type !== 'out' || m.status === 'cancelled') continue;
      if (m.tripId === t.id || (t.lines || []).some((l) => l.movementId === m.id)) out.push(m);
    }
  }
  return out;
}

// Dòng SO nhận được hàng của 1 dòng chuyến: cùng mã hàng, còn phần chưa nằm trong DO khác
export function soLineChoices(so, item, plans) {
  const tol = 1 + n(so.tolerancePct) / 100;
  const inDo = plannedByLine(plans)[so.id] || {};
  return (so.lines || []).filter((l) => l.item === item).map((l) => ({ l, free: Math.max(0, leftKg(l) * tol - n(inDo[l.no])) }));
}

export const plansOf = async (orderId) => (await getDocs(query(collection(db, 'shipPlans'), where('orderId', '==', orderId)))).docs.map((d) => ({ ...d.data(), id: d.id }));
const allocsOf = async (orderId) => (await getDocs(query(collection(db, 'allocations'), where('orderId', '==', orderId)))).docs.map((d) => ({ ...d.data(), _id: d.id }));

// map: [{ idx (dòng chuyến), soLine (số dòng SO) }]; shipCode: mã giao của khách
export async function redirectTripToSO({ trip: t, so, map, shipCode, reason = '', cancelPx = [], shipto = [], whs = [] }, user) {
  if (!map.length || map.length !== (t.lines || []).length) throw new Error('Chọn dòng SO cho mọi mã hàng của chuyến.');
  if (map.some((m) => m.soLine == null)) throw new Error('Chưa chọn dòng SO cho mọi mã hàng của chuyến.');
  const msgs = [];
  // 1. Hủy phiếu xuất STO của chuyến (hàng về lại tồn kho xuất)
  for (const m of cancelPx) {
    await cancelMovement(m, `Đổi giao thẳng khách ${so.partyName || so.partyCode} theo ${so.id} (Shipment ${t.id})`, user);
    msgs.push(`Đã hủy phiếu xuất STO ${m.id}`);
  }
  // Đọc lại STO sau khi hủy phiếu: phần chưa xuất của dòng STO phải đủ cho chuyến
  const stoIds = [...new Set(t.lines.map((l) => l.orderId))];
  const stoSnaps = await Promise.all(stoIds.map((id) => getDoc(doc(db, 'orders', id))));
  const stos = new Map(stoSnaps.filter((s) => s.exists()).map((d) => [d.id, { ...d.data(), id: d.id }]));
  const need = {};
  for (const l of t.lines) need[`${l.orderId}#${l.orderLine}`] = (need[`${l.orderId}#${l.orderLine}`] || 0) + n(l.plannedKg);
  for (const [k, kg] of Object.entries(need)) {
    const [id, no] = k.split('#');
    const o = stos.get(id); const l = o?.lines?.find((x) => String(x.no) === no);
    if (!o || !l) throw new Error(`Không tìm thấy dòng ${no} của ${id}.`);
    if (n(l.qtyKg) - n(l.doneKg) < kg - EPS)
      throw new Error(`Dòng ${l.item} của ${id} đã xuất ${n(l.doneKg).toLocaleString('vi-VN')} kg bằng phiếu xuất khác chuyến ${t.id}: quản trị hủy / sửa phiếu xuất đó trước.`);
  }
  // 2. SO: kiểm tra phần còn lập DO được, kho xuất của dòng SO
  const plans = await plansOf(so.id);
  const soLines = so.lines.map((l) => ({ ...l }));
  let soChanged = false;
  const want = {};
  map.forEach((m) => { want[m.soLine] = (want[m.soLine] || 0) + n(t.lines[m.idx].plannedKg); });
  for (const [no, kg] of Object.entries(want)) {
    const c = soLineChoices(so, soLines.find((l) => String(l.no) === no)?.item, plans).find((x) => String(x.l.no) === no);
    if (!c) throw new Error(`Không tìm thấy dòng ${no} của ${so.id}.`);
    if (c.free < kg - EPS) throw new Error(`Dòng ${no} (${c.l.item}) của ${so.id} chỉ còn ${Math.round(c.free).toLocaleString('vi-VN')} kg chưa có DO, chuyến chở ${Math.round(kg).toLocaleString('vi-VN')} kg: sửa số lượng SO trước.`);
    // Dòng SO ghi kho xuất khác kho cảng: chưa xuất gì thì đổi kho xuất sang kho của chuyến (phiếu xuất theo DO mới lập được)
    const l = soLines.find((x) => String(x.no) === no);
    const lw = lineWh(so, l, 'out');
    if (lw && lw !== t.warehouse && locWh(lw) !== locWh(t.warehouse)) {
      if (n(l.doneKg) > 0.001) throw new Error(`Dòng ${no} của ${so.id} đã xuất từ kho ${lw}: chọn dòng SO khác hoặc lập dòng mới cho kho ${t.warehouse}.`);
      l.warehouse = t.warehouse; l.whFromRedirect = lw; soChanged = true;
    }
  }
  const at = nowISO();
  // Dòng phân bổ của cont (STO lập từ phân bổ): chuyển sang SO
  const allocs = (await Promise.all(stoIds.map(allocsOf))).flat().filter((a) => a.status !== 'cancelled');
  const allocOf = (l) => allocs.find((a) => a._id === l.allocId)
    || allocs.find((a) => a.orderId === l.orderId && a.orderLine === l.orderLine && l.contNo && splitConts([a.contNo]).some((c) => contKey(c) === contKey(l.contNo)));
  const ship = shipCode || '';
  const sc = shipto.find((x) => x.shipCode === ship);
  const cont = splitConts([t.contNo, ...t.lines.map((l) => l.contNo)]).join(', ');
  const doLines = map.map((m) => {
    const tl = t.lines[m.idx]; const sl = soLines.find((x) => x.no === m.soLine); const a = allocOf(tl);
    return { orderLine: sl.no, item: sl.item, itemName: sl.itemName || tl.itemName || '', qtyKg: Math.round(n(tl.plannedKg)), doneKg: 0, shipCode: ship || lineShip(so, sl) || '', shipAddress: sc?.address || '',
      packing: sl.packing || '', warehouse: t.warehouse, ...(tl.contNo ? { contNo: contKey(tl.contNo) } : {}), ...(a ? { allocId: a._id } : {}), ...(tl.location ? { location: tl.location } : {}) };
  });
  const doId = `DK${Date.now().toString(36).toUpperCase()}`;
  const allocIds = [...new Set(doLines.map((l) => l.allocId).filter(Boolean))];
  const plan = {
    orderId: so.id, orderRef: so.refNo || '', company: so.company || '', partyCode: so.partyCode || '', partyName: so.partyName || '',
    sales: so.sales || '', salesName: so.salesName || '', date: t.plannedDate && t.plannedDate > today() ? t.plannedDate : today(),
    note: `${cont ? `Cont ${cont} · ` : ''}giao thẳng từ Shipment ${t.id} (đổi từ ${stoIds.join(', ')})${reason ? ` · ${reason}` : ''}`,
    carrier: t.carrier || '', kind: 'do', ...(cont ? { contNo: cont } : {}), fromTrip: t.id, fromSto: stoIds.join(', '),
    ...(allocIds.length ? { allocIds, fromAlloc: true } : {}), lines: doLines,
  };
  // Shipment mới: giữ xe, tài xế, trạng thái; đổi nơi giao sang khách
  const drop = ['partyCode', 'partyName', 'shipCode', 'address', 'contact', 'contactPhone', 'mapLink', 'toLocation', 'movementId', 'planId'];
  const lines = t.lines.map((l, i) => {
    const m = map.find((x) => x.idx === i); const sl = soLines.find((x) => x.no === m.soLine);
    const base = Object.fromEntries(Object.entries(l).filter(([k]) => !drop.includes(k)));
    return enrichLine({ ...base, orderId: so.id, orderLine: sl.no, partyCode: so.partyCode || '', partyName: so.partyName || '', shipCode: ship || lineShip(so, sl) || '', address: sc?.address || '',
      planId: doId, fromSto: l.orderId, fromStoLine: l.orderLine }, shipto, whs, []);
  });
  const redirect = { at, by: user.email, byName: user.name || '', fromSto: stoIds.join(', '), fromWh: t.destWarehouse || [...new Set(t.lines.map((l) => l.partyCode))].join(', '),
    fromWhName: t.destWarehouseName || '', soId: so.id, doId, partyCode: so.partyCode || '', partyName: so.partyName || '', shipCode: ship, reason: String(reason || '').trim() };
  const upd = { lines, orderIds: [so.id], destGuard: false, destWarehouse: '', destWarehouseName: '', redirect, redirectLog: [...(t.redirectLog || []), redirect] };
  const hist = (o, action) => [...(o.history || []), { at, by: user.email, byName: user.name || '', action }];

  // 2–5 trong 1 giao dịch: lỗi ở bước nào thì không ghi gì (không để DO / STO / chuyến lệch nhau)
  await runTransaction(db, async (tx) => {
    const tripRef = doc(db, 'trips', t.id);
    const soRef = doc(db, 'orders', so.id);
    const [tSnap, soSnap, ...stoSnaps2] = await Promise.all([tx.get(tripRef), tx.get(soRef), ...stoIds.map((id) => tx.get(doc(db, 'orders', id)))]);
    const curT = tSnap.data();
    if (!curT || ['completed', 'cancelled'].includes(curT.status) || curT.driverAtDestAt || curT.yard === 'dest') throw new Error(`Shipment ${t.id} đã đến kho nhận / đã xong: không đổi được nữa.`);
    if (curT.redirect?.at && curT.redirect.at !== t.redirect?.at) throw new Error(`Shipment ${t.id} vừa được người khác đổi: tải lại trang.`);
    // DO mới
    tx.set(doc(db, 'shipPlans', doId), { ...plan, id: doId, status: 'open', movementIds: [], createdAt: at, createdBy: user.email, createdByName: user.name || '', updatedAt: at, updatedBy: user.email,
      history: [{ at, by: user.email, byName: user.name || '', action: `Lập DO giao thẳng từ Shipment ${t.id} (thay ${stoIds.join(', ')})` }] });
    // SO: dòng ghi kho xuất khác kho cảng (chưa xuất) → kho của chuyến
    if (soChanged) {
      const cur = soSnap.data();
      const sl2 = cur.lines.map((l) => { const x = soLines.find((y) => y.no === l.no); return x?.whFromRedirect && n(l.doneKg) <= 0.001 ? { ...l, warehouse: x.warehouse } : l; });
      tx.update(soRef, { lines: sl2, updatedAt: at, updatedBy: user.email,
        history: hist(cur, `Giao thẳng từ Shipment ${t.id}: đổi kho xuất dòng ${soLines.filter((l) => l.whFromRedirect).map((l) => `${l.no} (${l.whFromRedirect} → ${t.warehouse})`).join(', ')}`) });
    }
    // Phân bổ của cont → SO
    for (const a of allocIds) {
      const dl = doLines.find((l) => l.allocId === a);
      tx.update(doc(db, 'allocations', a), { orderId: so.id, orderType: 'SO', orderLine: dl.orderLine, status: 'ordered', destType: 'customer', attached: true,
        partyCode: so.partyCode || '', partyName: so.partyName || '', shipCode: dl.shipCode || '', toWarehouse: '', toLocation: '', doId,
        redirectedFrom: t.lines.find((l) => allocOf(l)?._id === a)?.orderId || '', updatedAt: at, updatedBy: user.email });
    }
    // STO: giảm đúng phần chuyển đi; hết hàng thì hủy STO
    stoIds.forEach((id, k) => {
      const cur = stoSnaps2[k].data();
      const cut = [];
      const ls = cur.lines.map((l) => {
        const kg = need[`${id}#${l.no}`];
        if (!kg) return l;
        if (n(l.qtyKg) - n(l.doneKg) < kg - EPS) throw new Error(`Dòng ${l.item} của ${id} vừa có phiếu xuất khác: tải lại trang.`);
        const q = Math.max(n(l.doneKg), r3(n(l.qtyKg) - kg));
        cut.push(`${l.item} −${Math.round(n(l.qtyKg) - q).toLocaleString('vi-VN')} kg`);
        return { ...l, qtyKg: q, redirected: [...(l.redirected || []), { kg: r3(n(l.qtyKg) - q), soId: so.id, doId, tripId: t.id, at }] };
      });
      const empty = ls.every((l) => n(l.qtyKg) <= 0.001);
      tx.update(doc(db, 'orders', id), { lines: ls, status: empty ? 'cancelled' : statusOf({ ...cur, id }, ls), ...(empty ? { cancelReason: `Chuyển giao thẳng khách theo ${so.id} (Shipment ${t.id})` } : {}),
        updatedAt: at, updatedBy: user.email,
        history: hist(cur, `Giao thẳng khách ${so.partyName || so.partyCode} theo ${so.id} / DO ${doId} (Shipment ${t.id}): ${cut.join('; ')}${empty ? ' → hủy STO (hết hàng)' : ''}${reason ? ` · ${reason}` : ''}`) });
    });
    // Shipment
    tx.update(tripRef, { ...upd, updatedAt: at, updatedBy: user.email,
      history: [...(curT.history || []), { at, by: user.email, byName: user.name || user.email, action: `🔁 Đổi giao thẳng khách ${so.partyName || so.partyCode}${ship ? ` (mã giao ${ship})` : ''} theo ${so.id} / DO ${doId}, không về ${redirect.fromWhName || `kho ${redirect.fromWh}`}${reason ? `: ${reason}` : ''}` }] });
  });
  notifyPlan(doId, plan, user);
  msgs.push(`Đã lập DO ${doId} cho ${so.id}`, `Đã giảm ${stoIds.join(', ')} (${Object.values(need).reduce((x, y) => x + y, 0).toLocaleString('vi-VN')} kg)`);
  if (t.plate) await gateSync({ ...t, ...upd }, t.plate);
  msgs.push(`Shipment ${t.id} giữ xe ${t.plate || '(chưa có xe)'}, giao đến ${so.partyName || so.partyCode}`);
  return { doId, msgs };
}
