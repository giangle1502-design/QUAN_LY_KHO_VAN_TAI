import { notifyOrder } from './chat';
import { collection, doc, runTransaction, updateDoc, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { createOrder, leftKg, lineShip, lineWh, summarizeLines } from './orders';
import { createPlan, planLeft, plannedByLine } from './shipPlans';
import { norm, today } from './utils';

// ============================================================================
// Kế hoạch phân bổ hàng mua: chia từng dòng PO (theo cont hoặc theo kg) cho nơi đến.
// Điểm giao = khách → gom thành đơn bán (SO); = kho của mình → gom thành lệnh chuyển kho (STO)
// từ nơi nhận hàng (kho cảng / KNQ, = kho nhập của dòng PO) tới kho đó.
// Mỗi dòng kế hoạch nhớ đơn + dòng đơn đã sinh ra (orderId, orderLine) để theo dõi giao hàng.
// ============================================================================

export const DEST_TYPES = {
  customer: 'Giao khách',
  warehouse: 'Về kho mình',
  keep: 'Để tồn tại kho nhận',
  pending: 'Chưa chốt',
};

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const EPS = 0.001;
const nowISO = () => new Date().toISOString();

// Trạng thái hiển thị của dòng kế hoạch (dòng đã tạo đơn: theo tiến độ dòng đơn)
export const ALLOC_STATUS = {
  draft: { label: 'Nháp', tone: '' },
  ordered: { label: 'Đã tạo đơn', tone: 'blue' },
  partial: { label: 'Đang giao', tone: 'amber' },
  done: { label: 'Đã giao', tone: 'green' },
  orderGone: { label: 'Đơn đã hủy / đóng', tone: 'red' },
  cancelled: { label: 'Đã hủy dòng', tone: 'red' },
  kept: { label: 'Để tồn kho nhận', tone: 'green' },
};
export function allocStatus(a, orders) {
  if (a.status === 'cancelled') return 'cancelled';
  if (!a.orderId) return a.destType === 'keep' ? 'kept' : 'draft';
  const o = orders.get(a.orderId);
  if (!o) return 'ordered';
  const l = (o.lines || []).find((x) => x.no === a.orderLine);
  // STO: tính là đã giao khi kho đến đã nhận
  const done = l ? n(o.type === 'STO' ? l.receivedKg : l.doneKg) : 0;
  if (done >= n(l?.qtyKg) - EPS && done > 0) return 'done';
  if (['cancelled', 'closed'].includes(o.status)) return 'orderGone';
  return done > EPS ? 'partial' : 'ordered';
}

// Tổng kg đã phân bổ theo dòng PO (bỏ dòng đã hủy): Map `PO__no` → kg
export const poKey = (poId, no) => `${poId}__${no}`;
export function allocatedByPoLine(allocs, exceptId) {
  const m = new Map();
  for (const a of allocs) {
    if (a.status === 'cancelled' || a._id === exceptId) continue;
    const k = poKey(a.poId, a.poLine);
    m.set(k, (m.get(k) || 0) + n(a.qtyKg));
  }
  return m;
}

// Dòng kế hoạch còn thiếu gì để tạo đơn ('' = đủ)
export function missingForOrder(a) {
  if (a.orderId) return 'đã có đơn';
  if (a.status === 'cancelled') return 'dòng đã hủy';
  if (!(n(a.qtyKg) > 0)) return 'chưa có số lượng';
  if (!a.fromWarehouse) return 'chưa có nơi nhận (kho lấy hàng)';
  if (a.destType === 'keep') return 'để tồn tại kho nhận, không cần đơn';
  if (a.destType === 'customer') return a.partyCode ? '' : 'chưa chọn khách hàng';
  if (a.destType === 'warehouse') {
    if (!a.toWarehouse) return 'chưa chọn kho đến';
    if (a.toWarehouse === a.fromWarehouse) return 'kho đến trùng nơi nhận';
    return '';
  }
  return 'điểm giao chưa chốt';
}

// Trường điểm giao dùng chung cho cả cont (sửa ở dòng cont thì áp cho mọi mã hàng trong cont)
export const CONT_KEYS = ['date', 'contNo', 'fromWarehouse', 'fromLocation', 'destType', 'partyCode', 'partyName', 'shipCode', 'toWarehouse', 'toLocation', 'carrier'];

// Kho có ghi vị trí trong kế hoạch phân bổ không: mặc định có (kho cảng, kho mua nội địa…),
// trừ kho tích "Kế hoạch phân bổ chỉ cần kho" hoặc kho tên Đức Hòa (nhiều vị trí nhỏ)
export function planNeedsLocation(wh) {
  if (!wh) return false;
  if (wh.planNoLocation === true) return false;
  return !norm(`${wh.code} ${wh.name}`).replace(/\s/g, '').includes('duchoa');
}

// Thêm dòng kế hoạch: mỗi phần tử { po, line, qtyKg, contNo?, date?, ...trường điểm giao chung của cont }
export async function addRows(parts, user) {
  const at = nowISO();
  const b = writeBatch(db);
  for (const { po, line, ...p } of parts) {
    const ref = doc(collection(db, 'allocations'));
    b.set(ref, {
      id: ref.id, poId: po.id, poLine: line.no, company: po.company || '', supplier: po.partyCode || '', supplierName: po.partyName || '',
      bct: po.refNo || '', item: line.item, itemName: line.itemName || '', qtyKg: p.qtyKg, date: p.date || line.dueDate || po.dueDate || '',
      contNo: p.contNo || '', fromWarehouse: p.fromWarehouse || line.warehouse || po.warehouse || '', fromLocation: p.fromLocation || '', toLocation: p.toLocation || '', destType: p.destType || 'pending',
      partyCode: p.partyCode || '', partyName: p.partyName || '', shipCode: p.shipCode || '', toWarehouse: p.toWarehouse || '', carrier: p.carrier || '', note: '',
      orderId: '', orderType: '', orderLine: null, status: 'draft', ...(p.extra || {}),
      createdAt: at, createdBy: user.email, updatedAt: at, updatedBy: user.email,
    });
  }
  await b.commit();
}
// N dòng cho 1 dòng PO (chia đều theo cont)
export const addAllocations = (po, line, parts, user) => addRows(parts.map((p) => ({ po, line, ...p })), user);

// Sửa cùng lúc nhiều dòng (các mã hàng của 1 cont)
export async function updateRows(rows, patch, user) {
  const b = writeBatch(db);
  const at = nowISO();
  rows.forEach((a) => b.update(doc(db, 'allocations', a._id), { ...patch, updatedAt: at, updatedBy: user.email }));
  await b.commit();
}

export const updateAllocation = (id, patch, user) =>
  updateDoc(doc(db, 'allocations', id), { ...patch, updatedAt: nowISO(), updatedBy: user.email });

// Gom các dòng kế hoạch đã chọn thành đơn: SO theo công ty + khách, STO theo công ty
// mode 'merge': gộp theo công ty (+ khách); 'cont': mỗi cont 1 đơn (cont về khác ngày → phiếu nhập / xuất riêng)
// typeOf(mã hàng) = loại hạt nhựa: mỗi SO chỉ một loại (Nguyên sinh / Tái sinh) → tách SO theo loại
export function groupForOrders(allocs, mode = 'merge', typeOf = () => '') {
  const groups = new Map();
  for (const a of allocs) {
    const so = a.destType === 'customer';
    const cont = mode === 'cont' ? `|${a.contNo || `#${a._id}`}` : '';
    const pt = so ? typeOf(a.item) || '' : '';
    const k = (so ? `SO|${a.company}|${a.partyCode}|${pt}` : `STO|${a.company}`) + cont;
    if (!groups.has(k)) groups.set(k, { key: k, type: so ? 'SO' : 'STO', company: a.company, partyCode: so ? a.partyCode : '', partyName: so ? a.partyName : '', plasticType: pt, contNo: mode === 'cont' ? a.contNo || '' : '', rows: [] });
    groups.get(k).rows.push(a);
  }
  return [...groups.values()].map((g) => ({ ...g, rows: g.rows.sort((x, y) => String(x.date).localeCompare(String(y.date))) }));
}

// Tạo 1 đơn từ 1 nhóm, ghi số đơn + dòng đơn vào các dòng kế hoạch trong cùng giao dịch
export async function createOrderFromGroup(g, { sales, whName }, user) {
  const sto = g.type === 'STO';
  const lines = g.rows.map((a) => ({
    item: a.item, itemName: a.itemName, qtyKg: n(a.qtyKg), dueDate: a.date || '', goodsStatus: '',
    note: [a.contNo ? `Cont ${a.contNo}` : '', `${a.poId}${a.bct ? ` / BCT ${a.bct}` : ''}`, a.note].filter(Boolean).join(' · '),
    ...(sto ? { fromWarehouse: a.fromWarehouse, toWarehouse: a.toWarehouse, ...(a.toLocation ? { toLocation: a.toLocation } : {}) } : { warehouse: a.fromWarehouse, shipCode: a.shipCode || '' }),
    ...(a.carrier ? { carrier: a.carrier } : {}),
    allocId: a._id, poId: a.poId, poLine: a.poLine, contNo: a.contNo || '',
  }));
  const sum = summarizeLines(lines, sto);
  const data = {
    type: g.type, company: g.company, date: today(),
    ...(sto ? { partyCode: sum.toWarehouses.join(', '), partyName: `Chuyển đến kho ${sum.toWarehouses.map(whName).join(', ')}` }
      : { partyCode: g.partyCode, partyName: g.partyName, sales: sales || '' }),
    refNo: '', tolerancePct: 0, note: `Lập từ kế hoạch phân bổ hàng mua${g.contNo ? ` · cont ${g.contNo}` : ''}`, fromAllocation: true, ...(g.contNo ? { contNo: g.contNo } : {}),
    carriers: [...new Set(lines.map((l) => l.carrier).filter(Boolean))], lines, ...sum,
  };
  const refs = g.rows.map((a) => doc(db, 'allocations', a._id));
  const created = createOrder(data, user, {}, {
    // Dòng kế hoạch có thể vừa được người khác tạo đơn: kiểm tra lại trước khi ghi
    read: async (tx) => {
      const snaps = [];
      for (const r of refs) snaps.push(await tx.get(r));
      const bad = snaps.find((s) => !s.exists() || s.data().orderId || s.data().status === 'cancelled');
      if (bad) throw new Error(`Dòng kế hoạch ${bad.id} đã có đơn hoặc đã hủy, tải lại trang rồi chọn lại.`);
      return null;
    },
    write: (tx, id, created) => {
      const at = nowISO();
      refs.forEach((r, i) => tx.update(r, { orderId: id, orderType: g.type, orderLine: created[i].no, status: 'ordered', updatedAt: at, updatedBy: user.email }));
    },
  });
  const id = await created;
  notifyOrder(id, data, user);
  return id;
}

// Gắn dòng kế hoạch vào dòng SO có sẵn (sale đã lên đơn trước)
// Nhà vận chuyển đã chọn trong kế hoạch ghi luôn vào dòng SO (nếu dòng đơn chưa có), để phiếu xuất kho tự lấy
export async function attachToOrder(a, o, l, user, ctx = null) {
  await updateAllocation(a._id, {
    orderId: o.id, orderType: o.type, orderLine: l.no, status: 'ordered', destType: 'customer', attached: true,
    partyCode: o.partyCode || '', partyName: o.partyName || '', shipCode: l.shipCode || o.shipCode || a.shipCode || '',
  }, user);
  if (a.carrier && !l.carrier) await setCarrier([{ ...a, orderId: o.id, orderLine: l.no }], a.carrier, user);
  // 17/12/2026 (LE): gắn cont vào SO → mỗi cont 1 DO riêng
  return ctx && o.type === 'SO' ? makeContDO({ ...a, orderId: o.id, orderLine: l.no }, o, l, ctx, user) : '';
}

// ----------------------------------------------------------------------------
// 17/12/2026 (LE): "2 cont khác nhau gắn vào SO thì mỗi cont phải là 1 DO".
// Mỗi dòng phân bổ (= 1 cont) đã gắn SO sinh 1 DO riêng ghi số cont (DO.contNo, dòng DO allocId),
// dòng phân bổ nhớ doId. Cont nhiều mã hàng (nhiều dòng phân bổ cùng số cont, cùng SO): chung 1 DO, mỗi mã 1 dòng.
// DO chỉ lấy phần dòng SO còn chưa nằm trong DO khác (không lập trùng).
// ctx = { allocs, plans }: danh sách phân bổ + DO đang có (để tìm DO cùng cont, tính phần còn lập được)
// ----------------------------------------------------------------------------
export const contKey = (c) => String(c || '').replace(/\s+/g, '').toUpperCase();
export async function makeContDO(a, o, l, { allocs = [], plans = [] } = {}, user) {
  const cont = contKey(a.contNo);
  const tol = 1 + n(o.tolerancePct) / 100;
  const inDo = n(plannedByLine(plans)[o.id]?.[l.no]);
  const free = Math.max(0, leftKg(l) * tol - inDo);
  const qtyKg = Math.round(Math.min(n(a.qtyKg), free));
  if (qtyKg <= 0.5) return `Dòng ${l.no} của ${o.id} đã nằm hết trong DO khác: không lập thêm DO cho cont ${cont || a.poId}.`;
  const line = {
    orderLine: l.no, item: l.item, itemName: l.itemName || '', qtyKg, shipCode: lineShip(o, l) || a.shipCode || '', shipAddress: '',
    packing: l.packing || '', warehouse: a.fromWarehouse || lineWh(o, l, 'out') || '', contNo: cont, allocId: a._id,
    ...(a.fromLocation ? { location: a.fromLocation } : {}),
  };
  // Cont nhiều mã hàng: đã có DO cùng cont + cùng SO, chưa xuất → thêm dòng vào DO đó
  const sib = cont && allocs.find((x) => x._id !== a._id && x.doId && x.orderId === o.id && contKey(x.contNo) === cont && x.status !== 'cancelled');
  const same = sib && plans.find((p) => p.id === sib.doId && p.status === 'open' && !(p.lines || []).some((x) => n(x.doneKg) > 0));
  let doId;
  if (same) {
    doId = same.id;
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'shipPlans', doId);
      const s = await tx.get(ref);
      const p = s.data();
      if (!s.exists() || p.status !== 'open') throw new Error(`DO ${doId} không còn mở.`);
      tx.update(ref, { lines: [...(p.lines || []), { ...line, doneKg: 0 }], allocIds: [...new Set([...(p.allocIds || []), a._id])], updatedAt: nowISO(), updatedBy: user.email,
        history: [...(p.history || []), { at: nowISO(), by: user.email, byName: user.name || '', action: `Thêm ${l.item} ${qtyKg} kg (cont ${cont}, phân bổ ${a.poId})` }] });
    });
  } else {
    doId = await createPlan({
      orderId: o.id, orderRef: o.refNo || '', company: o.company || '', partyCode: o.partyCode || '', partyName: o.partyName || '',
      sales: o.sales || '', salesName: o.salesName || '', date: a.date && a.date > today() ? a.date : today(),
      note: `${cont ? `Cont ${cont}` : 'Hàng'} · phân bổ ${a.poId}`, carrier: a.carrier || l.carrier || '', kind: 'do',
      contNo: cont, allocIds: [a._id], fromAlloc: true, lines: [line],
    }, user);
  }
  await updateAllocation(a._id, { doId }, user);
  return `Đã lập DO ${doId}${cont ? ` cho cont ${cont}` : ''} (${o.id}, ${qtyKg.toLocaleString('vi-VN')} kg).`;
}

// Bỏ gắn: bỏ luôn phần của cont này trong DO tự lập (DO chưa xuất). DO đã lập phiếu xuất thì không bỏ gắn được.
async function releaseContDO(a, user) {
  if (!a.doId) return;
  const ref = doc(db, 'shipPlans', a.doId);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const p = s.data();
    if (p.status === 'cancelled') return;
    const mine = (p.lines || []).filter((x) => x.allocId === a._id);
    if (mine.some((x) => n(x.doneKg) > 0)) throw new Error(`DO ${a.doId} của cont này đã lập phiếu xuất: hủy phiếu xuất trước khi bỏ gắn.`);
    const lines = (p.lines || []).filter((x) => x.allocId !== a._id);
    const at = nowISO();
    const left = lines.some((x) => planLeft(x) > 0.001 || n(x.doneKg) > 0);
    tx.update(ref, { lines, allocIds: (p.allocIds || []).filter((x) => x !== a._id), ...(left ? {} : { status: 'cancelled' }), updatedAt: at, updatedBy: user.email,
      history: [...(p.history || []), { at, by: user.email, byName: user.name || '', action: `Bỏ gắn cont ${a.contNo || ''} (phân bổ ${a.poId})${left ? '' : ': hủy DO'}` }] });
  });
}

// Đổi nhà vận chuyển cho dòng kế hoạch đã có đơn: ghi cả vào dòng đơn (SO / STO) trong cùng giao dịch
export async function setCarrier(rows, carrier, user) {
  const byOrder = new Map();
  for (const a of rows) if (a.orderId) byOrder.set(a.orderId, [...(byOrder.get(a.orderId) || []), a]);
  return runTransaction(db, async (tx) => {
    const snaps = [];
    for (const id of byOrder.keys()) snaps.push(await tx.get(doc(db, 'orders', id)));
    // DO lập theo cont (doId): đổi vận tải cho cả DO
    const doSnaps = [];
    for (const id of new Set(rows.map((a) => a.doId).filter(Boolean))) doSnaps.push(await tx.get(doc(db, 'shipPlans', id)));
    const at = nowISO();
    for (const s of doSnaps) if (s.exists() && ['open', 'partial'].includes(s.data().status)) tx.update(s.ref, { carrier, updatedAt: at, updatedBy: user.email });
    for (const s of snaps) {
      if (!s.exists()) continue;
      const o = s.data();
      const nos = new Set(byOrder.get(s.id).map((a) => a.orderLine));
      const lines = o.lines.map((l) => (nos.has(l.no) ? { ...l, carrier } : l));
      tx.update(s.ref, {
        lines, carriers: [...new Set(lines.map((l) => l.carrier).filter(Boolean))], updatedAt: at, updatedBy: user.email,
        history: [...(o.history || []), { at, by: user.email, byName: user.name, action: `Giao vận tải (kế hoạch phân bổ): ${carrier || 'bỏ'} cho dòng ${[...nos].join(', ')}` }],
      });
    }
    rows.forEach((a) => tx.update(doc(db, 'allocations', a._id), { carrier, updatedAt: at, updatedBy: user.email }));
  });
}
// Bỏ gắn (chỉ với đơn có sẵn được gắn vào, không phải đơn lập từ kế hoạch)
export async function detachFromOrder(a, user) {
  await releaseContDO(a, user);
  return updateAllocation(a._id, { orderId: '', orderType: '', orderLine: null, status: 'draft', attached: false, doId: '' }, user);
}

// Kiểm tra lại dòng kế hoạch trong giao dịch trước khi hủy
export async function cancelAllocation(a, user) {
  const ref = doc(db, 'allocations', a._id);
  return runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (s.data()?.orderId) throw new Error('Dòng đã có đơn: hủy / sửa dòng đơn trước.');
    tx.update(ref, { status: 'cancelled', updatedAt: nowISO(), updatedBy: user.email });
  });
}

// ============================================================================
// Cont quá hạn / sắp hết hạn lưu bãi – lưu cont (LE 20/12/2026): để admin sắp xếp lấy cont về kho hoặc giao thẳng khách.
// Cont còn ở cảng = dòng kế hoạch chưa hủy, chưa xuất khỏi kho lấy cont (chưa có đơn, hoặc dòng đơn SO / STO chưa xuất đủ).
// Hạn = ngày sớm nhất trong Hạn lưu bãi / Hạn lưu cont. late: đã quá hạn; soon: hết hạn trong 0–3 ngày tới (tính cả hôm nay).
// ============================================================================
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const CONT_DUE = { late: 'Cont quá hạn lưu bãi / lưu cont', soon: 'Cont hết hạn lưu bãi / lưu cont trong 1–3 ngày' };
export function contDeadlines(allocs, orders, today) {
  const m = new Map();
  for (const a of allocs) {
    if (a.status === 'cancelled' || a.destType === 'keep') continue;
    if (a.orderId) {
      const o = orders.get(a.orderId);
      if (o && ['cancelled', 'closed'].includes(o.status)) continue;
      const l = o && (o.lines || []).find((x) => x.no === a.orderLine);
      if (l && n(l.doneKg) >= n(l.qtyKg) - EPS && n(l.doneKg) > 0) continue; // đã xuất khỏi kho lấy cont
    }
    const due = [a.demurrageDate, a.detentionDate].filter(Boolean).sort()[0];
    if (!due) continue;
    const k = a.contNo ? `${a.company}|${a.contNo}` : `_${a._id}`;
    const g = m.get(k) || { key: k, contNo: a.contNo || '', company: a.company || '', due, kg: 0, ids: [] };
    if (due < g.due) g.due = due;
    g.kg += n(a.qtyKg);
    g.ids.push(a._id);
    m.set(k, g);
  }
  const out = { late: [], soon: [] };
  for (const g of m.values()) {
    const d = dayDiff(today, g.due);
    g.days = d;
    if (d < 0) out.late.push(g); else if (d <= 3) out.soon.push(g);
  }
  out.late.sort((x, y) => x.due.localeCompare(y.due));
  out.soon.sort((x, y) => x.due.localeCompare(y.due));
  return out;
}
