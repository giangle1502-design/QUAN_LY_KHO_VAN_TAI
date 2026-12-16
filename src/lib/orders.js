import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { catalogByKey } from '../catalogs';
import { writeSecrets } from './orderSecrets';
import { locWh } from './whGroups';

// ============================================================================
// Đơn bán (SO) và đơn mua (PO). Mỗi dòng đơn: số dòng cố định (no), mã hàng,
// số lượng đặt (kg), đã giao/nhận (kg). Dòng phiếu kho trỏ tới dòng đơn qua `orderLine` = no.
// Phiếu xuất gắn SO, phiếu nhập gắn PO: khi ghi phiếu, "đã giao/nhận" của dòng đơn
// được cộng trong cùng giao dịch (hủy phiếu thì trừ lại). Còn lại = đặt − đã giao/nhận.
// ============================================================================

export const ORDER_TYPES = {
  SO: { label: 'Đơn bán (SO)', short: 'SO', party: 'soldto', partyLabel: 'Khách hàng', moveType: 'out', done: 'Đã giao', left: 'Còn phải giao', due: 'Hạn giao' },
  PO: { label: 'Đơn mua (PO)', short: 'PO', party: 'suppliers', partyLabel: 'Nhà cung cấp', moveType: 'in', done: 'Đã nhận', left: 'Còn chưa về', due: 'Ngày hàng về (ETA)' },
  // Lệnh chuyển kho: kho đi lập phiếu xuất kho, kho đến lập phiếu nhập kho. Đã xuất − đã nhận = hàng đang đi đường
  STO: { label: 'Lệnh chuyển kho (STO)', short: 'STO', party: null, partyLabel: 'Kho đi → kho đến', moveType: 'both', done: 'Đã xuất', left: 'Còn phải xuất', due: 'Ngày chuyển', received: 'Đã nhận', transit: 'Đang đi đường' },
  // SO trả hàng: khách trả lại 1 phần / toàn bộ hàng của 1 SO đã giao. Lập từ SO gốc (originalSoId), là 1 IB (chờ nhập):
  // phiếu nhập kho theo DRT (MVT 651) cộng "đã nhận về" của DRT và "khách trả về" của dòng SO gốc (soLine) trong cùng giao dịch
  DRT: { label: 'SO trả hàng (DRT)', short: 'DRT', party: 'soldto', partyLabel: 'Khách hàng', moveType: 'in', done: 'Đã nhận về', left: 'Còn chờ nhận về', due: 'Ngày trả' },
  // PO trả hàng nhà cung cấp (Return to vendor): trả lại NCC 1 phần / toàn bộ hàng đã nhận của 1 PO. Lập từ PO gốc (originalPoId),
  // kho lập phiếu xuất kho theo RTV (MVT 122): tồn giảm, "đã xuất trả" của RTV và "đã trả NCC" (returnedKg) của dòng PO gốc (poLine) cùng cập nhật.
  // Không phải SO: không doanh thu, không vào báo cáo bán hàng
  RTV: { label: 'PO trả hàng NCC (RTV)', short: 'RTV', party: 'suppliers', partyLabel: 'Nhà cung cấp', moveType: 'out', done: 'Đã xuất trả', left: 'Còn chờ xuất trả', due: 'Ngày trả' },
};
// SO chuyển pháp nhân (loại CPN, LE 15/12/2026): công ty xuất (VD PLA) bán cho công ty mua cùng chủ (VD VAP), partyCode = mã công ty mua.
// Lập SO → DO → phiếu xuất ngay; phiếu xuất không đưa hàng ra khỏi kho: trừ tồn công ty xuất, cộng tồn công ty mua tại đúng kho / vị trí / lot
export const isLegalSO = (o) => o?.type === 'SO' && o?.orderKind === 'CPN';
// Lý do trả hàng & tình trạng hàng trả về (DRT)
export const RETURN_CONDITIONS = ['Bình thường', 'Hư hỏng / cần kiểm tra'];
// Đơn nào được chọn trên phiếu xuất / phiếu nhập. Phiếu nhập theo SO = hàng khách trả về
export const ORDER_FOR_MOVE = { out: ['SO', 'STO', 'RTV'], in: ['PO', 'STO', 'SO', 'DRT'] };
// Lý do trả hàng NCC (RTV)
export const RTV_REASONS = ['Hàng không đạt chất lượng', 'Giao sai quy cách / sai mã', 'Giao dư so với đơn', 'Hàng hư hỏng khi nhận', 'Khác'];
// Nguồn nhập kho: trực tiếp (tạo PO kèm phiếu nhập) hoặc từ chứng từ có sẵn
export const IN_SOURCES = {
  direct: { label: 'Nhập trực tiếp (tạo PO và nhập kho luôn)', short: 'Nhập trực tiếp' },
  PO: { label: 'Theo đơn mua (PO) đã có', short: 'Theo PO' },
  STO: { label: 'Theo lệnh chuyển kho (STO)', short: 'Nhận hàng chuyển kho' },
  SO: { label: 'Hàng trả về theo đơn bán (SO)', short: 'Hàng trả về (SO)' },
  DRT: { label: 'Theo SO trả hàng (DRT) đã lập', short: 'SO trả hàng (DRT)' },
};
// Phiếu nhập theo DRT: dòng phiếu (orderLine = dòng DRT) đổi sang dòng SO gốc để ghi "khách trả về" của SO
export function drtToSo(drt, m) {
  return { ...m, type: 'in', lines: m.lines.map((l) => ({ ...l, orderLine: (drt.lines || []).find((x) => x.no === l.orderLine)?.soLine })) };
}
// SO gốc còn được trả bao nhiêu ở mỗi dòng: đã giao − đã trả về − phần DRT khác đang chờ nhận
export function soReturnable(so, drts = []) {
  const pending = {};
  drts.filter((d) => d.originalSoId === so.id && OPEN_STATUSES.includes(d.status))
    .forEach((d) => (d.lines || []).forEach((l) => { pending[l.soLine] = (pending[l.soLine] || 0) + leftKg(l); }));
  return Object.fromEntries((so.lines || []).map((l) => [l.no, Math.max(0, returnableKg(l) - (pending[l.no] || 0))]));
}
// Phiếu xuất theo RTV: dòng phiếu (orderLine = dòng RTV) ghi "đã trả NCC" (returnedKg) lên dòng PO gốc (poLine)
export function applyPoReturn(po, rtv, m, sign) {
  const lines = (po.lines || []).map((l) => ({ ...l }));
  for (const ml of m.lines || []) {
    const no = (rtv.lines || []).find((x) => x.no === ml.orderLine)?.poLine;
    const i = lines.findIndex((l) => l.no === no);
    if (i < 0) continue;
    lines[i].returnedKg = Math.max(0, Math.round((n(lines[i].returnedKg) + sign * Math.abs(n(ml.kg))) * 1000) / 1000);
  }
  const over = lines.find((l) => n(l.returnedKg) > n(l.doneKg) + EPS);
  if (sign > 0 && over) throw new Error(`Trả NCC vượt hàng đã nhận theo ${po.id}: ${over.item} mới nhận ${n(over.doneKg)} kg, tổng trả sẽ là ${n(over.returnedKg)} kg.`);
  return { lines };
}
// PO gốc còn được trả NCC bao nhiêu ở mỗi dòng: đã nhận − đã trả NCC − phần RTV khác chưa xuất
export function poReturnable(po, rtvs = []) {
  const pending = {};
  rtvs.filter((d) => d.originalPoId === po.id && OPEN_STATUSES.includes(d.status))
    .forEach((d) => (d.lines || []).forEach((l) => { pending[l.poLine] = (pending[l.poLine] || 0) + leftKg(l); }));
  return Object.fromEntries((po.lines || []).map((l) => [l.no, Math.max(0, returnableKg(l) - (pending[l.no] || 0))]));
}
export const isReturn = (o, moveType) => o?.type === 'SO' && moveType === 'in';
// Kho chung ở đầu đơn (rỗng nếu các dòng khác kho)
export const orderWarehouse = (o, moveType) => (o.type === 'STO' ? (moveType === 'in' ? o.toWarehouse : o.fromWarehouse) : o.warehouse) || '';
// Mỗi dòng có kho riêng (dòng trống thì theo đầu đơn – đơn cũ). STO: dòng có kho xuất và kho nhập
export const lineFrom = (o, l) => l.fromWarehouse || o.fromWarehouse || '';
export const lineTo = (o, l) => l.toWarehouse || o.toWarehouse || '';
export const lineWh = (o, l, moveType = 'out') => (o.type === 'STO' ? (moveType === 'in' ? lineTo(o, l) : lineFrom(o, l)) : l.warehouse || o.warehouse || '');
export const lineDue = (o, l) => l.dueDate || o.dueDate || '';
export const lineShip = (o, l) => l.shipCode || o.shipCode || '';
// Các kho xuất / nhập của STO (để hiển thị, lọc)
export const stoFroms = (o) => [...new Set((o.lines || []).map((l) => lineFrom(o, l)).filter(Boolean))];
export const stoTos = (o) => [...new Set((o.lines || []).map((l) => lineTo(o, l)).filter(Boolean))];
export const stoRoute = (o) => `${stoFroms(o).join(', ')} → ${stoTos(o).join(', ')}`;
// Đơn có phần làm ở kho này không (dòng không ghi kho = kho nào cũng được)
export function orderInWarehouse(o, moveType, wh) {
  return !wh || (o.lines || []).some((l) => { const w = lineWh(o, l, moveType); return !w || w === wh; });
}
// Tóm tắt lên đầu đơn để lọc / sắp xếp: kho, mã giao chung (nếu mọi dòng giống nhau), ngày giao sớm nhất
export function summarizeLines(lines, sto = false) {
  const uniq = (k) => [...new Set(lines.map((l) => l[k] || ''))];
  const dues = lines.map((l) => l.dueDate).filter(Boolean).sort();
  if (sto) {
    const fr = uniq('fromWarehouse'); const to = uniq('toWarehouse');
    return {
      fromWarehouse: fr.length === 1 ? fr[0] : '', fromWarehouses: fr.filter(Boolean),
      toWarehouse: to.length === 1 ? to[0] : '', toWarehouses: to.filter(Boolean), warehouse: '', shipCode: '', dueDate: dues[0] || '',
    };
  }
  const whs = uniq('warehouse'); const ships = uniq('shipCode');
  return {
    warehouse: whs.length === 1 ? whs[0] : '', warehouses: whs.filter(Boolean),
    shipCode: ships.length === 1 ? ships[0] : '', shipCodes: ships.filter(Boolean), dueDate: dues[0] || '',
  };
}

export const ORDER_STATUS = {
  open: { label: 'Chưa thực hiện', tone: '' },
  partial: { label: 'Đang thực hiện', tone: 'amber' },
  done: { label: 'Hoàn tất', tone: 'green' },
  closed: { label: 'Đã đóng', tone: 'purple' },
  cancelled: { label: 'Đã hủy', tone: 'red' },
};
export const OPEN_STATUSES = ['open', 'partial'];
// Đơn đã hoàn tất / đã đóng vẫn sửa được (sai giá, sai thông tin khách…): bắt buộc ghi lý do, lịch sử ghi rõ thay đổi
export const EDITABLE_STATUSES = [...OPEN_STATUSES, 'done', 'closed'];
export const isFinished = (o) => ['done', 'closed'].includes(o?.status);

const EPS = 0.001;
const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
export const leftKg = (l) => Math.max(0, n(l.qtyKg) - n(l.doneKg));
export const transitKg = (l) => Math.max(0, n(l.doneKg) - n(l.receivedKg));
export const orderTotals = (o) => (o.lines || []).reduce(
  (t, l) => ({ qty: t.qty + n(l.qtyKg), done: t.done + n(l.doneKg), left: t.left + leftKg(l), received: t.received + n(l.receivedKg), transit: t.transit + transitKg(l) }),
  { qty: 0, done: 0, left: 0, received: 0, transit: 0 });
// Phần còn lại phiếu này có thể làm: phiếu nhập theo STO = hàng đang đi đường, còn lại = chưa giao/nhận
// SO trả về: được trả tối đa phần đã giao trừ phần đã trả
export const returnableKg = (l) => Math.max(0, n(l.doneKg) - n(l.returnedKg));
export const openKg = (o, l, moveType) => (o.type === 'STO' && moveType === 'in' ? transitKg(l) : isReturn(o, moveType) ? returnableKg(l) : leftKg(l));

// Trạng thái tự tính (trừ khi đã đóng / hủy)
export function statusOf(o, lines = o.lines) {
  if (o.status === 'closed' || o.status === 'cancelled') return o.status;
  const done = lines.reduce((s, l) => s + n(l.doneKg), 0);
  if (done <= EPS) return 'open';
  // STO chỉ hoàn tất khi kho đến đã nhận đủ
  const k = o.type === 'STO' ? 'receivedKg' : 'doneKg';
  return lines.every((l) => n(l[k]) >= n(l.qtyKg) - EPS) ? 'done' : 'partial';
}

// Lập đơn mới: cấp số SO/PO theo Quy tắc mã tự sinh
// hook (không bắt buộc): { read(tx) → dữ liệu đọc trước, write(tx, id, lines, đã đọc) } để ghi thêm trong cùng giao dịch (vd. kế hoạch phân bổ)
export async function createOrder(o, user, secrets, hook) {
  const ruleRef = doc(db, 'codeRules', o.type);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ruleRef);
    const pre = hook?.read ? await hook.read(tx) : null;
    const seed = catalogByKey('codeRules').seed.find((s) => s.code === o.type);
    const rule = snap.exists() ? snap.data() : seed;
    const num = n(rule.next) || 1;
    const id = `${rule.prefix ?? o.type}${String(num).padStart(n(rule.digits) || 6, '0')}`;
    const at = new Date().toISOString();
    const lines = o.lines.map((l, i) => ({ ...l, no: i + 1, doneKg: 0, ...(o.type === 'STO' ? { receivedKg: 0 } : {}) }));
    tx.set(doc(db, 'orders', id), {
      ...o, id, ...(o.type === 'PO' && !String(o.refNo || '').trim() ? { refNo: id } : {}), lines, nextLineNo: lines.length + 1, status: 'open', createdAt: at, createdBy: user.email, updatedAt: at, updatedBy: user.email,
      history: [{ at, by: user.email, byName: user.name, action: 'Lập đơn' }],
    });
    writeSecrets(tx, { id, type: o.type, sales: o.sales }, lines, secrets, user.email);
    hook?.write?.(tx, id, lines, pre);
    if (snap.exists()) tx.update(ruleRef, { next: num + 1 });
    else tx.set(ruleRef, { ...seed, next: num + 1 });
    return id;
  });
}

// Dùng trong giao dịch ghi/hủy phiếu: cộng/trừ "đã giao/nhận" theo dòng đơn
export function applyOrder(order, m, sign) {
  const sto = order.type === 'STO';
  if (!ORDER_FOR_MOVE[m.type]?.includes(order.type)) throw new Error(`Phiếu ${m.type === 'in' ? 'nhập' : 'xuất'} kho không gắn được với ${order.id}.`);
  const receiving = sto && m.type === 'in';
  const returning = isReturn(order, m.type);
  const k = receiving ? 'receivedKg' : returning ? 'returnedKg' : 'doneKg';
  const lines = order.lines.map((l) => ({ ...l }));
  for (const ml of m.lines) {
    const i = lines.findIndex((l) => l.no === ml.orderLine);
    if (i < 0) throw new Error(`Dòng ${ml.item} không khớp dòng nào của đơn ${order.id}.`);
    if (lines[i].item !== ml.item) throw new Error(`Mã hàng ${ml.item} khác mã hàng dòng đơn (${lines[i].item}).`);
    // Hàng trả về nhận ở kho nào cũng được
    const lw = returning || ['DRT', 'RTV'].includes(order.type) ? '' : lineWh(order, lines[i], m.type);
    // Xuất bán trong kho chung (VD Kho Đức Hòa = VAPD + PLAD): dòng đơn ghi VAPD vẫn xuất được từ PLAD (chuyển pháp nhân)
    const sameGroup = lw && m.type === 'out' && !sto && locWh(lw) !== lw && locWh(lw) === locWh(m.warehouse);
    if (lw && lw !== m.warehouse && !sameGroup) throw new Error(`Dòng ${ml.item} của ${order.id} ${m.type === 'out' ? 'xuất từ' : 'nhập về'} kho ${lw}, phiếu đang ở kho ${m.warehouse}.`);
    lines[i][k] = Math.round((n(lines[i][k]) + sign * Math.abs(n(ml.kg))) * 1000) / 1000;
    if (lines[i][k] < -EPS) lines[i][k] = 0;
    // PO chưa chỉ định kho (lập từ ảnh Ecount…): phiếu nhập đầu tiên ghi kho nhận vào dòng đơn;
    // hủy / sửa phiếu đưa dòng về chưa nhận thì bỏ kho đã tự ghi, để nhập lại ở kho khác được
    if (order.type === 'PO' && m.type === 'in' && !returning) {
      if (sign > 0 && !lw && m.warehouse) { lines[i].warehouse = m.warehouse; lines[i].whFromSlip = true; }
      else if (sign < 0 && lines[i].whFromSlip && n(lines[i][k]) <= EPS) { lines[i].warehouse = ''; delete lines[i].whFromSlip; }
    }
  }
  if (sto && !receiving && sign < 0) {
    const bad = lines.find((l) => n(l.receivedKg) > n(l.doneKg) + EPS);
    if (bad) throw new Error(`Kho ${lineTo(order, bad)} đã nhận ${n(bad.receivedKg)} kg ${bad.item} theo ${order.id}: hủy phiếu nhập ở kho đến trước.`);
  }
  if (!sto && !returning && sign < 0) {
    const bad = lines.find((l) => n(l.returnedKg) > n(l.doneKg) + EPS);
    if (bad) throw new Error(order.type === 'PO' ? `Đã trả NCC ${n(bad.returnedKg)} kg ${bad.item} theo ${order.id} (RTV): hủy phiếu xuất trả NCC trước.` : `Khách đã trả về ${n(bad.returnedKg)} kg ${bad.item} theo ${order.id}: hủy phiếu nhập hàng trả về trước.`);
  }
  if (returning) {
    if (sign > 0 && order.status === 'cancelled') throw new Error(`Đơn ${order.id} đã hủy.`);
    const over = lines.find((l) => n(l.returnedKg) > n(l.doneKg) + EPS);
    if (sign > 0 && over) throw new Error(`Trả về vượt hàng đã giao theo ${order.id}: ${over.item} mới giao ${n(over.doneKg)} kg, tổng trả về sẽ là ${n(over.returnedKg)} kg.`);
    return { lines, status: order.status };
  }
  if (sign > 0) {
    const okStatus = receiving ? [...OPEN_STATUSES, 'closed'] : OPEN_STATUSES;
    if (!okStatus.includes(order.status)) throw new Error(`Đơn ${order.id} đang ở trạng thái "${ORDER_STATUS[order.status]?.label}", không giao/nhận thêm được.`);
    if (receiving) {
      const over = lines.find((l) => n(l.receivedKg) > n(l.doneKg) + EPS);
      if (over) throw new Error(`Nhận vượt hàng đã xuất theo ${order.id}: ${over.item} mới xuất ${n(over.doneKg)} kg, tổng nhận sẽ là ${n(over.receivedKg)} kg.`);
    } else {
      const tol = 1 + n(order.tolerancePct) / 100;
      const over = lines.find((l) => n(l.doneKg) > n(l.qtyKg) * tol + EPS);
      if (over) throw new Error(`Vượt số lượng đơn ${order.id}: ${over.item} đặt ${n(over.qtyKg)} kg, tổng ${sto ? 'xuất' : 'giao/nhận'} sẽ là ${n(over.doneKg)} kg.`);
    }
  }
  return { lines, status: statusOf(order, lines) };
}

// Gán dòng phiếu vào dòng đơn theo mã hàng (dòng còn lại nhiều nhất trước). Trả về no của dòng đơn, null nếu không có
// opts: warehouse (kho phiếu), status (TTHH của dòng phiếu) để chọn đúng dòng khi 1 mã hàng có nhiều dòng (khác kho / điểm giao / TTHH)
export function matchOrderLine(order, item, usedKg = {}, moveType = 'out', opts = {}) {
  let best = null;
  let bestLeft = -Infinity;
  for (const l of orderLineChoices(order, item, moveType, opts)) {
    const left = openKg(order, l, moveType) - (usedKg[l.no] || 0);
    if (left > bestLeft) { best = l.no; bestLeft = left; }
  }
  return best;
}

// Các dòng đơn cùng mã hàng mà 1 dòng phiếu gắn vào được (đúng kho, đúng TTHH)
export function orderLineChoices(order, item, moveType = 'out', opts = {}) {
  return (order?.lines || []).filter((l) => l.item === item
    && !(opts.warehouse && !isReturn(order, moveType) && !['DRT', 'RTV'].includes(order.type) && lineWh(order, l, moveType) && lineWh(order, l, moveType) !== opts.warehouse)
    // opts.status: 1 tình trạng hoặc danh sách (hàng HTC tự giải chấp khi xuất khớp cả dòng HTC lẫn DGC/KTC)
    && !(opts.status && l.goodsStatus && ![].concat(opts.status).includes(l.goodsStatus)));
}

// 1 mã hàng nằm ở nhiều dòng đơn (vd. 2 dòng khác đơn giá): dòng phiếu chưa chỉ định dòng đơn chỉ tự gắn khi còn đúng 1 dòng
// còn hàng phải giao/nhận; còn từ 2 dòng trở lên thì trả về danh sách để người lập phiếu chọn dòng (trừ đúng dòng, đúng giá)
export function ambiguousOrderLines(order, item, usedKg = {}, moveType = 'out', opts = {}) {
  const open = orderLineChoices(order, item, moveType, opts).filter((l) => openKg(order, l, moveType) - (usedKg[l.no] || 0) > EPS);
  return open.length > 1 ? open : [];
}

// Sửa đơn (kinh doanh / kế toán / quản trị): giữ "đã giao/nhận", không cho đặt ít hơn phần đã làm
// log (không bắt buộc): { reason, changes: ['Đơn giá: 10 → 12', …] } ghi vào lịch sử đơn
export async function saveOrder(id, patch, user, secrets, log = {}) {
  const ref = doc(db, 'orders', id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy đơn ${id}.`);
    const cur = snap.data();
    if (!EDITABLE_STATUSES.includes(cur.status)) throw new Error('Đơn đã hủy: mở lại đơn trước khi sửa.');
    if (isFinished(cur) && !String(log.reason || '').trim()) throw new Error('Đơn đã hoàn tất / đã đóng: nhập lý do sửa.');
    const old = new Map(cur.lines.map((l) => [l.no, l]));
    let next = n(cur.nextLineNo) || cur.lines.length + 1;
    const lines = patch.lines.map((l) => {
      const o = l.no != null ? old.get(l.no) : null;
      const done = o ? n(o.doneKg) : 0;
      if (o && l.item !== o.item && done > EPS) throw new Error(`Dòng ${o.item} đã giao/nhận ${done} kg, không đổi mã hàng được.`);
      if (n(l.qtyKg) < done - EPS) throw new Error(`Dòng ${l.item}: số lượng đặt không được nhỏ hơn phần đã giao/nhận (${done} kg).`);
      return { ...l, no: o ? o.no : next++, doneKg: done, ...(cur.type === 'STO' ? { receivedKg: o ? n(o.receivedKg) : 0 } : {}),
        ...(o && n(o.returnedKg) ? { returnedKg: n(o.returnedKg) } : {}),
        // Mượn hàng của khách: dòng PO mượn nhớ số kg đã đưa sang SO trả, dòng SO trả nhớ dòng PO mượn (form đơn không sửa 2 trường này)
        ...(o && o.tmkKg != null ? { tmkKg: o.tmkKg } : {}), ...(o && o.borrowLine != null && l.borrowLine == null ? { borrowLine: o.borrowLine } : {}),
        // Đơn vị vận tải admin đã giao cho dòng (form đơn không sửa trường này)
        ...(o && o.carrier && l.carrier == null ? { carrier: o.carrier } : {}) };
    });
    for (const o of cur.lines) {
      if (n(o.doneKg) > EPS && !lines.some((l) => l.no === o.no)) throw new Error(`Dòng ${o.item} đã giao/nhận, không xóa được.`);
    }
    const at = new Date().toISOString();
    tx.update(ref, {
      ...patch, lines, carriers: [...new Set(lines.map((l) => l.carrier).filter(Boolean))], nextLineNo: next, status: statusOf(cur, lines), updatedAt: at, updatedBy: user.email,
      history: [...(cur.history || []), { at, by: user.email, byName: user.name,
        action: `${isFinished(cur) ? `Sửa đơn ${ORDER_STATUS[cur.status].label.toLowerCase()}` : 'Sửa đơn'}${log.reason ? `: ${String(log.reason).trim()}` : ''}`,
        ...(log.changes?.length ? { changes: log.changes } : {}) }],
    });
    writeSecrets(tx, { ...cur, sales: patch.sales ?? cur.sales }, lines, secrets, user.email);
  });
}

// Đóng đơn (không giao/nhận tiếp phần còn lại), hủy đơn (chưa giao/nhận gì), mở lại đơn đã đóng
export async function setOrderState(id, action, reason, user) {
  const ref = doc(db, 'orders', id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.data();
    const done = orderTotals(cur).done;
    let status;
    if (action === 'close') status = 'closed';
    else if (action === 'cancel') {
      if (done > EPS) throw new Error('Đơn đã có giao/nhận, chỉ đóng đơn được, không hủy.');
      status = 'cancelled';
    } else status = statusOf({ ...cur, status: 'open' });
    const at = new Date().toISOString();
    const label = { close: 'Đóng đơn', cancel: 'Hủy đơn', reopen: 'Mở lại đơn' }[action];
    tx.update(ref, {
      status, closeReason: action === 'reopen' ? '' : reason, updatedAt: at, updatedBy: user.email,
      history: [...(cur.history || []), { at, by: user.email, byName: user.name, action: reason ? `${label}: ${reason}` : label }],
    });
  });
}

// Ô số cont có thể ghi nhiều cont: "A, B" / "A; B" / xuống dòng → danh sách không trùng, chữ hoa
export const splitConts = (a) => [...new Set(a.flatMap((x) => String(x || '').split(/[,;\n]+/)).map((x) => x.trim().toUpperCase()).filter(Boolean))];
// Số cont của đơn: theo dòng hàng (PO nhập từ file MUA) + ô Số cont phần Vận tải + số cont đơn lập từ phân bổ
export const orderConts = (o) => splitConts([...(o.lines || []).map((l) => l.contNo || l.container), o.transport?.contNo, o.contNo, o.container]);

// Bổ sung số cont cho đơn đã có (LE 07/12/2026, PO nhập từ file MUA trước khi có ô Số cont):
// lineConts { [line.no]: 'TGCU2383607' } chỉ ghi vào dòng còn trống; ô Số cont phần Vận tải trống thì ghi các cont của đơn.
// Không đổi số lượng / trạng thái; ghi lịch sử đơn. Đơn hủy thì bỏ qua.
export async function fillOrderConts(id, lineConts, user, source = 'file MUA') {
  const ref = doc(db, 'orders', id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy đơn ${id}.`);
    const cur = snap.data();
    if (cur.status === 'cancelled') throw new Error(`Đơn ${id} đã hủy.`);
    const changes = [];
    const lines = (cur.lines || []).map((l) => {
      const c = String(lineConts?.[l.no] || '').trim().toUpperCase();
      if (!c || String(l.contNo || '').trim()) return l;
      changes.push(`Dòng ${l.no} (${l.item}) Số cont: (trống) → ${c}`);
      return { ...l, contNo: c };
    });
    const patch = {};
    if (changes.length) patch.lines = lines;
    const all = orderConts({ ...cur, lines, transport: {} }).join(', ');
    if (!String(cur.transport?.contNo || '').trim() && all) {
      patch.transport = { ...(cur.transport || {}), contNo: all };
      changes.push(`Vận tải · Số cont: (trống) → ${all}`);
    }
    if (!changes.length) return 0;
    const at = new Date().toISOString();
    tx.update(ref, { ...patch, updatedAt: at, updatedBy: user.email,
      history: [...(cur.history || []), { at, by: user.email, byName: user.name, action: `Bổ sung số cont từ ${source}`, changes }] });
    return changes.length;
  });
}
