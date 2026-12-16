import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { catalogByKey } from '../catalogs';
import { applyOrder, applyPoReturn, drtToSo, summarizeLines } from './orders';
import { palletEffects, palletManaged, readPallets } from './pallets';
import { locWh } from './whGroups';
import { fmtNum } from './utils';
import { afterBorrowMove } from './borrow';
import { fitPids, palletAllocator, withPack, splitKg, splitPallets, sumKg, takeFromPids, usesPalletIds } from './palletIds';

// ============================================================================
// Tồn kho: mỗi dòng tồn = 1 document `stock/{kho__vị trí__mã hàng__lot__tình trạng}`
// lưu số bao, pallet, kg. Mọi thay đổi tồn đi qua 1 phiếu `movements/{số phiếu}`
// và được ghi trong cùng 1 giao dịch (phiếu + tồn + pallet ở vị trí lưu trữ).
// ============================================================================

export const MOVE_TYPES = {
  in: { code: 'PN', label: 'Nhập kho', icon: '📥' },
  out: { code: 'PX', label: 'Xuất kho', icon: '📤' },
  move: { code: 'CV', label: 'Chuyển vị trí', icon: '🔀' },
  status: { code: 'TC', label: 'Đổi tình trạng thế chấp', icon: '🔒' },
  adjust: { code: 'DC', label: 'Điều chỉnh tồn', icon: '⚖️' },
};

const EPS = 1e-6;
const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const clean = (s) => String(s ?? '').trim().replace(/\//g, '_');

export function stockId(k) {
  const st = k.goodsStatus === 'HTC' && k.pledgee ? `HTC-${k.pledgee}` : k.goodsStatus;
  // Công ty chủ hàng là 1 phần của dòng tồn (cùng mã, lot, vị trí nhưng khác công ty = 2 dòng)
  return [k.warehouse, k.location, k.item, k.lot || '-', st, ...(k.company ? [k.company] : [])].map(clean).join('__');
}
export const locationId = (wh, loc) => `${clean(wh)}__${clean(loc)}`;

// Phiếu → danh sách biến động tồn (sign = -1 khi hủy phiếu)
export function effectsOf(m, sign = 1) {
  const out = [];
  const base = (l, o = {}) => ({
    warehouse: m.warehouse, location: l.location, item: l.item, itemName: l.itemName || '',
    lot: l.lot || '', mfgDate: l.mfgDate || '', expDate: l.expDate || '', inDate: l.inDate || m.date,
    goodsStatus: l.goodsStatus || 'KTC', pledgee: l.goodsStatus === 'HTC' ? l.pledgee || '' : '', company: l.company ?? m.company ?? '', ...o,
  });
  const q = (l, s) => ({ dBags: s * n(l.bags), dPallets: s * n(l.pallets), dKg: s * n(l.kg) });
  for (const l of m.lines || []) {
    // Mã pallet hàng hóa của dòng: phiếu nhập ghi vào tồn; hủy / sửa phiếu xuất trả lại đúng các pallet đã xuất
    const pids = Array.isArray(l.palletIds) && l.palletIds.length ? l.palletIds : null;
    if (m.type === 'in') out.push({ ...base(l), ...q(l, sign), receive: sign > 0, ...(pids && sign > 0 ? { pids } : {}) });
    if (m.type === 'out' && m.toCompany) {
      // Chuyển pháp nhân (SO loại CPN): hàng không rời kho, tồn đổi chủ tại chỗ (giữ kho, vị trí, lot, tình trạng, mã pallet).
      out.push({ ...base(l), ...q(l, -sign), ...(pids && sign < 0 ? { pids } : {}) });
      out.push({ ...base(l, { company: m.toCompany }), ...q(l, sign) });
      continue;
    }
    if (m.type === 'out') out.push({ ...base(l), ...q(l, -sign), ship: sign > 0, ...(pids && sign < 0 ? { pids } : {}) });
    if (m.type === 'adjust') out.push({ ...base(l), ...q(l, sign) });
    if (m.type === 'move') {
      // Chuyển số lượng giữa 2 mã pallet (pidFrom → pidTo): bên trừ lấy đúng pallet nguồn, bên cộng dồn vào đúng pallet đích (hủy phiếu: đảo lại)
      const xf = l.pidFrom && l.pidTo ? (out0, in0) => [{ xTake: out0 }, { xInto: in0 }] : null;
      // Chuyển vị trí theo pallet ID đã tick (pidPick): lấy đúng pallet đó; cả pallet thì giữ mã sang vị trí mới, chuyển lẻ thì phần chuyển đi cấp mã mới
      const pk = !xf && l.pidPick && sign > 0 ? [{ xPick: l.pidPick }, { xPickTo: l.pidPick }] : null;
      const [xa, xb] = xf ? (sign > 0 ? xf(l.pidFrom, l.pidTo) : [{ xInto: l.pidFrom, xRe: true }, { xTake: l.pidTo }]) : pk || [{}, {}];
      out.push({ ...base(l), ...q(l, -sign), ...xa });
      out.push({ ...base(l, { location: l.toLocation }), ...q(l, sign), receive: sign > 0 && !xf, ...xb });
    }
    if (m.type === 'status') {
      out.push({ ...base(l), ...q(l, -sign) });
      out.push({ ...base(l, { goodsStatus: l.toStatus, pledgee: l.toStatus === 'HTC' ? l.toPledgee || '' : '' }), ...q(l, sign) });
    }
  }
  return out;
}

// Phiếu chuyển pháp nhân: không chuyển hàng HTC (đang cầm cố), dòng phải là tồn của công ty khác công ty mua
export function checkLegalMove(m) {
  if (m.type !== 'out' || !m.toCompany) return;
  for (const l of m.lines || []) {
    if (l.goodsStatus === 'HTC') throw new Error(`${l.item} lot ${l.lot || '-'} tại ${l.location} là hàng HTC (đang cầm cố): không chuyển pháp nhân được. Giải chấp trước.`);
    if ((l.company ?? m.company ?? '') === m.toCompany) throw new Error(`${l.item} lot ${l.lot || '-'} tại ${l.location} đã là tồn của ${m.toCompany}.`);
  }
}

// Cấp số phiếu theo Quy tắc mã tự sinh (trong giao dịch)
async function nextNo(tx, code) {
  const ref = doc(db, 'codeRules', code);
  const snap = await tx.get(ref);
  const seed = catalogByKey('codeRules').seed.find((s) => s.code === code);
  const rule = snap.exists() ? snap.data() : seed;
  const num = Number(rule.next) || 1;
  const id = `${rule.prefix ?? code}${String(num).padStart(Number(rule.digits) || 6, '0')}`;
  // Ghi sau cùng (Firestore: đọc hết rồi mới ghi)
  const bump = () => (snap.exists() ? tx.update(ref, { next: num + 1 }) : tx.set(ref, { ...seed, next: num + 1 }));
  return { id, bump };
}

// Ghi phiếu mới: cấp số, kiểm tra tồn/vị trí/tình trạng, cập nhật tồn và pallet vị trí
// newOrder (nhập trực tiếp): lập luôn đơn mua PO đã nhận đủ theo đúng các dòng phiếu, trong cùng giao dịch
export async function postMovement(m, user, { newOrder } = {}) {
  const r = await runTransaction(db, async (tx) => {
    const no = await nextNo(tx, MOVE_TYPES[m.type].code);
    const at = new Date().toISOString();
    const mv = { ...m, id: no.id, status: 'posted', createdAt: at, createdBy: user.email, createdByName: user.name,
      history: [{ at, by: user.email, byName: user.name, action: 'Lập phiếu' }] };
    return commit(tx, mv, user, at, newOrder, no.bump);
  });
  // Phiếu nhập theo PO mượn của khách (POM): tự lập / cập nhật SO trả hàng (TMK)
  if (m.type === 'in') await afterBorrowMove(m.orderId, user);
  return r;
}

// Phiếu nhập 2 bước: quản trị lập và in phiếu (chưa vào tồn), thủ kho nhận hàng thực tế rồi xác nhận
export async function createPendingIn(m, user) {
  return runTransaction(db, async (tx) => {
    const no = await nextNo(tx, 'PN');
    const at = new Date().toISOString();
    no.bump();
    tx.set(doc(db, 'movements', no.id), { ...m, type: 'in', id: no.id, status: 'pending', createdAt: at, createdBy: user.email, createdByName: user.name,
      history: [{ at, by: user.email, byName: user.name, action: 'Lập phiếu, chờ thủ kho nhận hàng' }] });
    return no.id;
  });
}
// Phiếu xuất bán có hàng HTC: lưu "Chờ giải chấp" (chưa trừ tồn) để in phiếu, soạn hàng;
// khi lập lệnh giải chấp, các dòng HTC đổi sang DGC rồi phiếu mới được ghi tồn (postWaitingOut)
export async function createWaitingOut(m, user) {
  return runTransaction(db, async (tx) => {
    const no = await nextNo(tx, 'PX');
    const at = new Date().toISOString();
    no.bump();
    tx.set(doc(db, 'movements', no.id), { ...m, type: 'out', id: no.id, status: 'wait_release', createdAt: at, createdBy: user.email, createdByName: user.name,
      history: [{ at, by: user.email, byName: user.name, action: 'Lập phiếu, chờ giải chấp hàng HTC' }] });
    return no.id;
  });
}
export async function postWaitingOut(id, user) {
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(doc(db, 'movements', id));
    if (!snap.exists()) throw new Error(`Không tìm thấy phiếu ${id}.`);
    const cur = snap.data();
    if (cur.status !== 'wait_release') throw new Error(`Phiếu ${id} không còn chờ giải chấp.`);
    if (cur.lines.some((l) => l.goodsStatus === 'HTC')) throw new Error(`Phiếu ${id} còn dòng hàng HTC chưa giải chấp.`);
    const at = new Date().toISOString();
    const mv = { ...cur, status: 'posted', confirmedBy: user.email, confirmedByName: user.name, confirmedAt: at,
      history: [...(cur.history || []), { at, by: user.email, byName: user.name, action: 'Đã giải chấp hết hàng HTC: ghi xuất kho' }] };
    return commit(tx, mv, user, at, null, null);
  });
}

// Thủ kho xác nhận: số thực nhận, lot, vị trí… → ghi tồn, cập nhật đơn (nhập trực tiếp: lập PO theo số thực nhận)
export async function confirmIn(id, lines, user, patch = {}) {
  let orderId = '';
  const r = await runTransaction(db, async (tx) => {
    const snap = await tx.get(doc(db, 'movements', id));
    if (!snap.exists()) throw new Error(`Không tìm thấy phiếu ${id}.`);
    const cur = snap.data();
    if (cur.status !== 'pending') throw new Error(`Phiếu ${id} đã ${cur.status === 'cancelled' ? 'bị hủy' : 'được xác nhận'}.`);
    const at = new Date().toISOString();
    const mv = { ...cur, ...patch, lines, status: 'posted', confirmedBy: user.email, confirmedByName: user.name, confirmedAt: at,
      history: [...(cur.history || []), { at, by: user.email, byName: user.name, action: 'Thủ kho xác nhận đã nhận hàng' }] };
    orderId = cur.orderId || '';
    return commit(tx, mv, user, at, cur.directPO || null, null);
  });
  await afterBorrowMove(orderId, user);
  return r;
}

async function commit(tx, mv, user, at, newOrder, bump) {
  const id = mv.id;
  checkLegalMove(mv);
  let direct = null;
  if (newOrder) {
    const po = await nextNo(tx, 'PO');
    // Gộp dòng phiếu theo mã hàng + tình trạng thành dòng PO
    const keys = new Map();
    const lines = [];
    mv.lines = mv.lines.map((l) => {
      const key = `${l.item}|${l.goodsStatus}`;
      if (!keys.has(key)) {
        keys.set(key, lines.length + 1);
        lines.push({ no: lines.length + 1, item: l.item, itemName: l.itemName || '', qtyKg: 0, doneKg: 0, dueDate: mv.date, warehouse: mv.warehouse, goodsStatus: l.goodsStatus || '', note: '' });
      }
      const ol = lines[keys.get(key) - 1];
      ol.qtyKg = round(ol.qtyKg + n(l.kg));
      ol.doneKg = ol.qtyKg;
      return { ...l, orderLine: ol.no };
    });
    mv.orderId = po.id; mv.orderType = 'PO'; mv.orderRef = newOrder.refNo || '';
    direct = { po, order: {
      ...newOrder, type: 'PO', id: po.id, direct: true, lines, nextLineNo: lines.length + 1, ...summarizeLines(lines), status: 'done', lastMovement: id,
      createdAt: at, createdBy: user.email, updatedAt: at, updatedBy: user.email,
      history: [{ at, by: user.email, byName: user.name, action: `Lập đơn khi nhập kho trực tiếp (phiếu ${id})` }] } };
  }
  const orderRef = mv.orderId && !direct ? doc(db, 'orders', mv.orderId) : null;
  const orderSnap = orderRef ? await tx.get(orderRef) : null;
  if (orderRef && !orderSnap.exists()) throw new Error(`Không tìm thấy đơn ${mv.orderId}.`);
  if (orderSnap) mv.orderType = orderSnap.data().type;
  const orderUpd = orderRef ? applyOrder({ ...orderSnap.data(), id: mv.orderId }, mv, 1) : null;
  // Phiếu nhập theo SO trả hàng (DRT): ghi luôn "khách trả về" của SO gốc
  const soLink = orderSnap ? await readDrtSo(tx, { ...orderSnap.data(), id: mv.orderId }, mv, 1) : null;
  // Pallet nhập / xuất kèm hàng: chỉ ghi tồn pallet ở kho có "Quản lý pallet"; đọc trước, ghi sau cùng
  let writePallets = null;
  if (mv.type === 'out' || mv.type === 'in') {
    const whSnap = await tx.get(doc(db, 'warehouses', mv.warehouse));
    mv.palletTracked = whSnap.exists() ? palletManaged(whSnap.data()) : false;
    writePallets = await readPallets(tx, palletEffects(mv, 1));
  }
  // Mã pallet hàng hóa: phiếu nhập kho có in nhãn → mỗi pallet (nhãn) 1 mã. Dòng đã giữ mã khi in nhãn (Nhận hàng) dùng luôn
  const alloc = usesPalletIds(mv.warehouse) ? await palletAllocator(tx) : null;
  if (alloc && mv.type === 'in') await assignInPids(tx, mv, alloc);
  const taken = await applyEffects(tx, mv, effectsOf(mv, 1), user, alloc);
  notePids(mv, taken);
  if (writePallets) writePallets(user, id);
  if (direct) {
    tx.set(doc(db, 'orders', direct.order.id), direct.order);
    direct.po.bump();
  }
  if (orderRef) tx.update(orderRef, { ...orderUpd, lastMovement: id, updatedAt: at, updatedBy: user.email });
  if (soLink) soLink.write(id, at, user);
  if (bump) bump();
  tx.set(doc(db, 'movements', id), mv);
  return direct ? { id, orderId: direct.order.id } : id;
}

// Phiếu nhập theo DRT: đọc SO gốc (trước mọi lệnh ghi của giao dịch), trả về hàm ghi "khách trả về" lên dòng SO.
// sign = +1 ghi phiếu, −1 hủy phiếu; then (khi sửa phiếu) = phiếu mới ghi lại sau khi đảo phiếu cũ
// Phiếu xuất theo RTV (trả hàng NCC): tương tự, ghi "đã trả NCC" lên dòng PO gốc
async function readDrtSo(tx, order, m, sign, then = null) {
  const rtv = order.type === 'RTV';
  const srcId = rtv ? order.originalPoId : order.type === 'DRT' ? order.originalSoId : '';
  if (!srcId) return null;
  const ref = doc(db, 'orders', srcId);
  const snap = await tx.get(ref);
  if (!snap.exists()) return null;
  const so = { ...snap.data(), id: srcId };
  const step = (base, mv, sg) => (rtv ? applyPoReturn(base, order, mv, sg) : applyOrder(base, drtToSo(order, mv), sg));
  let upd = step(so, m, sign);
  if (then) upd = step({ ...so, lines: upd.lines }, then, 1);
  return {
    // Thủ kho chỉ được đổi lines / lastMovement / updatedAt / updatedBy của SO (quy tắc Firestore)
    write: (mid, at, user) => tx.update(ref, { lines: upd.lines, lastMovement: mid, updatedAt: at, updatedBy: user.email }),
  };
}

// Hủy phiếu (quản trị): đảo ngược toàn bộ biến động
export async function cancelMovement(m, reason, user) {
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'movements', m.id);
    const cur = await tx.get(ref);
    if (!cur.exists() || cur.data().status === 'cancelled') throw new Error('Phiếu đã bị hủy.');
    const at0 = new Date().toISOString();
    // Phiếu chờ nhận hàng / chờ giải chấp chưa vào tồn: chỉ đánh dấu hủy
    if (['pending', 'wait_release'].includes(cur.data().status)) {
      tx.update(ref, { status: 'cancelled', cancelReason: reason, cancelledAt: at0, cancelledBy: user.email,
        history: [...(m.history || []), { at: at0, by: user.email, byName: user.name, action: `Hủy phiếu: ${reason}` }] });
      return;
    }
    const orderRef = m.orderId ? doc(db, 'orders', m.orderId) : null;
    const orderSnap = orderRef ? await tx.get(orderRef) : null;
    const orderUpd = orderSnap?.exists() ? applyOrder({ ...orderSnap.data(), id: m.orderId }, m, -1) : null;
    const soLink = orderSnap?.exists() ? await readDrtSo(tx, { ...orderSnap.data(), id: m.orderId }, m, -1) : null;
    const cur0 = cur.data();
    const writePallets = ['in', 'out'].includes(cur0.type) ? await readPallets(tx, palletEffects(cur0, -1)) : null;
    await applyEffects(tx, { ...m, id: m.id }, effectsOf(m, -1), user, usesPalletIds(m.warehouse) ? await palletAllocator(tx) : null);
    if (writePallets) writePallets(user, m.id);
    const at = new Date().toISOString();
    if (orderUpd) tx.update(orderRef, { ...orderUpd, lastMovement: m.id, updatedAt: at, updatedBy: user.email });
    if (soLink) soLink.write(m.id, at, user);
    tx.update(ref, { status: 'cancelled', cancelReason: reason, cancelledAt: at, cancelledBy: user.email,
      history: [...(m.history || []), { at, by: user.email, byName: user.name, action: `Hủy phiếu: ${reason}` }] });
  });
  if (m.type === 'in') await afterBorrowMove(m.orderId, user);
}

// Sửa phiếu đã lập (phiếu xuất / phiếu nhập): ngày, số chứng từ, ghi chú, mã giao, thông tin vận tải và từng dòng hàng
// (số lượng, mã hàng, lot, vị trí, tình trạng; thêm / bỏ dòng). Lập nhầm mã hàng cũng sửa được, không phải hủy rồi lập lại.
// Phiếu chưa ghi tồn (chờ nhận / chờ giải chấp): chỉ ghi lại phiếu, phần "đang chờ" của đơn tự tính lại.
// Phiếu đã ghi tồn: trong 1 giao dịch đảo số cũ, ghi số mới vào tồn kho, pallet vị trí và "đã giao / đã nhận" của SO / PO / STO.
// retag { số dòng đơn: { item, itemName } }: đơn cũng ghi nhầm mã hàng → đổi luôn mã hàng của dòng đơn
// (chỉ khi dòng đơn đó chưa có phiếu nào khác giao / nhận).
export async function editMovement(id, patch, reason, user, { retag } = {}) {
  const r = await runTransaction(db, async (tx) => {
    const ref = doc(db, 'movements', id);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy phiếu ${id}.`);
    const old = { ...snap.data(), id };
    if (old.status === 'cancelled') throw new Error(`Phiếu ${id} đã hủy, không sửa được.`);
    const at = new Date().toISOString();
    const lines = (patch.lines || old.lines).filter((l) => n(l.kg) > EPS || n(l.bags) > EPS);
    if (!lines.length) throw new Error('Phiếu phải còn ít nhất 1 dòng. Muốn bỏ cả phiếu thì dùng Hủy phiếu.');
    for (const l of lines) if (!l.item || !l.location) throw new Error('Mỗi dòng phải có mã hàng và vị trí.');
    const what = `Sửa phiếu${reason ? `: ${reason}` : ''} — ${lineDiff(old.lines || [], lines).join('; ') || 'đổi thông tin chung'}`;
    const next = { ...old, ...patch, lines, id, updatedAt: at, updatedBy: user.email, editedAt: at,
      history: [...(old.history || []), { at, by: user.email, byName: user.name, action: what }] };
    checkLegalMove(next);
    const retags = Object.entries(retag || {}).filter(([, v]) => v?.item);
    const orderRef = old.orderId ? doc(db, 'orders', old.orderId) : null;
    const orderSnap = orderRef ? await tx.get(orderRef) : null;
    if (retags.length && !orderSnap?.exists()) throw new Error(`Không tìm thấy đơn ${old.orderId} để đổi mã hàng dòng đơn.`);
    if (retags.length && ['DRT', 'RTV'].includes(orderSnap.data().type)) throw new Error('Đơn trả hàng (DRT / RTV) không đổi mã hàng dòng đơn được: sửa đơn gốc trước.');
    // Đổi mã hàng dòng đơn: dòng đó (sau khi bỏ số của phiếu này) không còn giao / nhận / trả nào khác
    const doRetag = (ls, ord, hist) => ls.map((l) => {
      const t = retags.find(([no]) => String(no) === String(l.no));
      if (!t) return l;
      if (n(l.doneKg) > EPS || n(l.receivedKg) > EPS || n(l.returnedKg) > EPS)
        throw new Error(`Dòng ${l.no} (${l.item}) của ${ord.id} còn phiếu khác đã giao / nhận: không đổi mã hàng dòng đơn được. Hủy hoặc sửa các phiếu đó trước.`);
      hist.push(`Dòng ${l.no}: mã hàng ${l.item} → ${t[1].item} (sửa theo phiếu ${id})`);
      return { ...l, item: t[1].item, itemName: t[1].itemName || '' };
    });
    if (old.status !== 'posted') {
      if (retags.length) {
        const ord = { ...orderSnap.data(), id: old.orderId };
        const hist = [];
        // Phiếu chưa ghi tồn chưa cộng vào đơn: dòng đơn phải chưa có phiếu nào
        const ls = doRetag(ord.lines, ord, hist);
        tx.update(orderRef, { lines: ls, updatedAt: at, updatedBy: user.email,
          history: [...(ord.history || []), ...hist.map((h) => ({ at, by: user.email, byName: user.name, action: h }))] });
      }
      tx.set(ref, next);
      return { old, next };
    }
    let orderUpd = null;
    let soLink = null;
    if (orderSnap?.exists() && ['DRT', 'RTV'].includes(orderSnap.data().type)) soLink = await readDrtSo(tx, { ...orderSnap.data(), id: old.orderId }, old, -1, next);
    if (orderSnap?.exists()) {
      const ord = { ...orderSnap.data(), id: old.orderId };
      const back = applyOrder(ord, old, -1);
      const hist = [];
      const backLines = retags.length ? doRetag(back.lines, ord, hist) : back.lines;
      // Đơn đã đóng vẫn cho sửa phiếu đã lập (giữ trạng thái đóng)
      const reopened = ord.status === 'closed' ? 'partial' : back.status;
      const fwd = applyOrder({ ...ord, lines: backLines, status: reopened }, next, 1);
      orderUpd = { lines: fwd.lines, status: ord.status === 'closed' ? 'closed' : fwd.status,
        history: [...(ord.history || []), ...hist.map((h) => ({ at, by: user.email, byName: user.name, action: h })), { at, by: user.email, byName: user.name, action: `${what} — phiếu ${id}` }] };
    }
    const writePallets = ['in', 'out'].includes(old.type) ? await readPallets(tx, [...palletEffects(old, -1), ...palletEffects(next, 1)]) : null;
    const alloc = usesPalletIds(next.warehouse) ? await palletAllocator(tx) : null;
    if (alloc && next.type === 'in') await assignInPids(tx, next, alloc);
    notePids(next, await applyEffects(tx, next, [...effectsOf(old, -1), ...effectsOf(next, 1)], user, alloc));
    if (writePallets) writePallets(user, id);
    if (orderUpd) tx.update(orderRef, { ...orderUpd, lastMovement: id, updatedAt: at, updatedBy: user.email });
    if (soLink) soLink.write(id, at, user);
    tx.set(ref, next);
    return { old, next };
  });
  if (r.old?.type === 'in') await afterBorrowMove(r.old.orderId, user);
  return r;
}

// Liệt kê thay đổi dòng hàng để ghi lịch sử phiếu: "Dòng 1: mã A → B, lot x → y, 1.000 → 900 kg"
export function lineDiff(before, after) {
  const out = [];
  const fmt = (v) => fmtNum(n(v));
  const max = Math.max(before.length, after.length);
  for (let i = 0; i < max; i += 1) {
    const a = before[i]; const b = after[i];
    if (a && !b) { out.push(`Bỏ dòng ${i + 1} (${a.item} lot ${a.lot || '-'} ${a.location}, ${fmt(a.kg)} kg)`); continue; }
    if (!a && b) { out.push(`Thêm dòng ${i + 1} (${b.item} lot ${b.lot || '-'} ${b.location}, ${fmt(b.kg)} kg)`); continue; }
    const ch = [];
    if (a.item !== b.item) ch.push(`mã hàng ${a.item} → ${b.item}`);
    if ((a.lot || '') !== (b.lot || '')) ch.push(`lot ${a.lot || '-'} → ${b.lot || '-'}`);
    if (a.location !== b.location) ch.push(`vị trí ${a.location} → ${b.location}`);
    if ((a.goodsStatus || '') !== (b.goodsStatus || '')) ch.push(`tình trạng ${a.goodsStatus || '-'} → ${b.goodsStatus || '-'}`);
    if ((a.company || '') !== (b.company || '')) ch.push(`công ty ${a.company || '-'} → ${b.company || '-'}`);
    if (Math.abs(n(a.kg) - n(b.kg)) > EPS) ch.push(`${fmt(a.kg)} → ${fmt(b.kg)} kg`);
    if (ch.length) out.push(`Dòng ${i + 1}: ${ch.join(', ')}`);
  }
  return out;
}

async function applyEffects(tx, mv, effects, user, alloc = null) {
  // Gộp biến động theo dòng tồn
  const byStock = new Map();
  for (const e of effects) {
    if (!e.location || !e.item) throw new Error('Thiếu vị trí hoặc mã hàng.');
    const id = stockId(e);
    const cur = byStock.get(id) || { ...e, dBags: 0, dPallets: 0, dKg: 0, pids: [] };
    cur.dBags += e.dBags; cur.dPallets += e.dPallets; cur.dKg += e.dKg;
    if (e.pids) cur.pids = [...cur.pids, ...e.pids];
    if (e.xTake || e.xInto || e.xPick || e.xPickTo) {
      cur.xKg = (cur.xKg || 0) + e.dKg;
      cur.xfers = [...(cur.xfers || []), { take: e.xTake || '', into: e.xInto || '', re: !!e.xRe, pick: e.xPick || '', pickTo: e.xPickTo || '', kg: Math.abs(e.dKg) }];
    }
    cur.receive = cur.receive || e.receive; cur.ship = cur.ship || e.ship;
    byStock.set(id, cur);
  }
  // Kho pháp nhân thuộc kho chung: vị trí (sức chứa, pallet đang có) nằm ở kho chung
  // Chưa bấm Gộp (vị trí còn khai báo riêng ở kho pháp nhân): dùng vị trí của chính kho đó
  const locIdsOf = (e) => [...new Set([locationId(locWh(e.warehouse), e.location), locationId(e.warehouse, e.location)])];
  const locIds = [...new Set(effects.flatMap(locIdsOf))];
  // Xuất bán (SO / xuất lẻ) chỉ được hàng tình trạng cho phép xuất (KTC, DGC); STO chuyển kho được mọi tình trạng (kể cả HTC)
  const statusCodes = mv.orderType === 'STO' ? [] : [...new Set(effects.filter((e) => e.ship).map((e) => e.goodsStatus))];

  // Đọc trước (giao dịch Firestore: đọc hết rồi mới ghi)
  const stockSnaps = new Map();
  for (const id of byStock.keys()) stockSnaps.set(id, await tx.get(doc(db, 'stock', id)));
  const locSnaps = new Map();
  for (const id of locIds) locSnaps.set(id, await tx.get(doc(db, 'locations', id)));
  const statusSnaps = new Map();
  for (const c of statusCodes) statusSnaps.set(c, await tx.get(doc(db, 'goodsStatus', c)));

  // Kiểm tra
  for (const [c, s] of statusSnaps) {
    if (s.exists() && s.data().allowOutbound === false)
      throw new Error(`Hàng tình trạng ${c} (${s.data().name}) bị khóa xuất kho. Lập đề nghị giải chấp (Kho → Đề nghị giải chấp → tab Hàng thiếu) để chuyển sang DGC trước.`);
  }
  const locDelta = new Map();
  for (const [id, e] of byStock) {
    const lid = locIdsOf(e).find((x) => locSnaps.get(x).exists()) || locationId(locWh(e.warehouse), e.location);
    const ls = locSnaps.get(lid);
    if (!ls.exists()) throw new Error(`Vị trí ${e.location} không có trong kho ${locWh(e.warehouse) !== e.warehouse ? `chung ${locWh(e.warehouse)} (của kho ${e.warehouse})` : e.warehouse}.`);
    if (e.receive && e.dPallets > EPS && ls.data().locked) throw new Error(`Vị trí ${e.location} đang bị khóa.`);
    if (e.ship && !['STO', 'RTV'].includes(mv.orderType) && ls.data().blockStock)
      throw new Error(`Hàng ${e.item} lot ${e.lot || '-'} đang ở khu hàng block (${e.location}): không xuất bán được. Chuyển sang vị trí thường trước khi xuất.`);
    const s = stockSnaps.get(id);
    const cur = s.exists() ? s.data() : { bags: 0, pallets: 0, kg: 0 };
    const bags = n(cur.bags) + e.dBags;
    const pallets = n(cur.pallets) + e.dPallets;
    if (bags < -EPS || pallets < -EPS)
      throw new Error(`Không đủ tồn: ${e.item} lot ${e.lot || '-'} tại ${e.location} (${e.goodsStatus}) còn ${n(cur.bags)} bao, ${n(cur.pallets)} pallet.`);
    e.next = { bags: round(bags), pallets: round(pallets), kg: round(Math.max(0, n(cur.kg) + e.dKg)) };
    e.exists = s.exists();
    e.prev = cur;
    locDelta.set(lid, (locDelta.get(lid) || 0) + e.dPallets);
  }

  const taken = alloc ? palletPlan(byStock, alloc) : new Map();

  // Ghi
  const at = new Date().toISOString();
  if (alloc) alloc.flush();
  for (const [id, e] of byStock) {
    const common = { ...e.next, ...(e.nextPids ? { pids: e.nextPids, pidList: e.nextPids.map((p) => p.id) } : {}), lastMovement: mv.id, updatedAt: at, updatedBy: user.email };
    if (e.exists) tx.update(doc(db, 'stock', id), common);
    else tx.set(doc(db, 'stock', id), {
      warehouse: e.warehouse, company: e.company || '', location: e.location, item: e.item, itemName: e.itemName, lot: e.lot,
      mfgDate: e.mfgDate, expDate: e.expDate, inDate: e.inDate, goodsStatus: e.goodsStatus, pledgee: e.pledgee, ...common,
    });
  }
  for (const [lid, d] of locDelta) {
    if (Math.abs(d) < EPS) continue;
    const l = locSnaps.get(lid).data();
    const current = round(Math.max(0, n(l.currentPallets) + d));
    tx.update(doc(db, 'locations', lid), {
      currentPallets: current,
      usedPct: n(l.capacity) ? Math.round((current / n(l.capacity)) * 1000) / 10 : null,
      emptyBin: current < EPS,
      lastMovement: mv.id, updatedAt: at, updatedBy: user.email,
    });
  }
  return taken;
}

const round = (x) => Math.round(x * 1000) / 1000;

// Gợi ý số pallet theo quy cách mã hàng
export function suggestPallets(item, bags) {
  const per = n(item?.bagsPerLayer) * n(item?.layersPerPallet);
  return per && n(bags) ? Math.ceil((n(bags) / per) * 100) / 100 : '';
}
// Số pallet chiếm vị trí của 1 dòng nhập / dòng tồn: số pallet đã ghi; chưa ghi thì quy đổi từ số bao
// (bao/pallet) hoặc số kg (kg/pallet theo quy cách mã hàng). Không đủ quy cách: 0
export function estPallets(item0, line = {}) {
  const { kg, bags, pallets } = line;
  if (n(pallets) > 0) return n(pallets);
  const item = withPack(item0, line); // dòng có quy cách riêng (Fix) thì quy đổi theo quy cách đó
  const per = n(item?.bagsPerLayer) * n(item?.layersPerPallet);
  if (per && n(bags) > 0) return Math.ceil((n(bags) / per) * 100) / 100;
  const pw = n(item?.palletWeight) || per * n(item?.bagWeight);
  if (pw && n(kg) > 0) return Math.ceil((n(kg) / pw) * 100) / 100;
  return 0;
}
export function kgOf(item, bags) {
  return n(item?.bagWeight) && n(bags) ? n(item.bagWeight) * n(bags) : '';
}
export function ageDays(inDate) {
  if (!inDate) return null;
  return Math.floor((Date.now() - Date.parse(inDate + 'T00:00:00+07:00')) / 86400000);
}

// ---------- Mã pallet hàng hóa (xem lib/palletIds.js) ----------
// Phiếu nhập: dòng chưa có mã → chia pallet đúng như nhãn (quy cách mã hàng) và cấp mỗi pallet 1 mã
async function assignInPids(tx, mv, alloc) {
  const need = (mv.lines || []).filter((l) => !(Array.isArray(l.palletIds) && l.palletIds.length) && (n(l.kg) > EPS));
  if (!need.length) return;
  const codes = [...new Set(need.map((l) => l.item).filter(Boolean))];
  const items = new Map();
  for (const c of codes) {
    const s = await tx.get(doc(db, 'items', String(c).replace(/\//g, '_')));
    if (s.exists()) items.set(c, s.data());
  }
  mv.lines = mv.lines.map((l) => {
    if ((Array.isArray(l.palletIds) && l.palletIds.length) || !(n(l.kg) > EPS)) return l;
    const parts = splitPallets(l, items.get(l.item));
    const ids = alloc.take(parts.length);
    return { ...l, palletIds: parts.map((p, i) => ({ id: ids[i], kg: p.kg })) };
  });
}

// Tính danh sách pallet mới của từng dòng tồn trong phiếu (sau khi đã kiểm tra tồn, trước khi ghi)
// Trả về Map stockId → pallet đã lấy ra (để ghi vào dòng phiếu xuất / chuyển)
function palletPlan(byStock, alloc) {
  const pool = new Map(); // mã hàng|lot → pallet lấy ra từ dòng tồn khác trong cùng phiếu (chuyển vị trí, đổi tình trạng)
  const keyOf = (e) => `${e.item}|${e.lot || ''}`;
  const taken = new Map();
  const lists = new Map();
  for (const [id, e] of byStock) {
    if (!usesPalletIds(e.warehouse)) continue;
    lists.set(id, Array.isArray(e.prev?.pids) ? e.prev.pids.map((p) => ({ id: p.id, kg: n(p.kg), ...(p.from ? { from: p.from } : {}) })) : []);
  }
  // 0. Chuyển số lượng giữa 2 mã pallet: trừ đúng pallet nguồn (hết kg thì bỏ mã), cộng vào đúng pallet đích
  //    Chuyển vị trí theo pallet đã tick: lấy đúng pallet (cả pallet giữ mã; lẻ: pallet giữ mã, phần chuyển đi cấp mã mới)
  const picked = new Map();
  for (const [id, e] of byStock) {
    for (const x of e.xfers || []) {
      if (!x.pick || !lists.has(id)) continue;
      const list = lists.get(id);
      const p = list.find((y) => y.id === x.pick);
      if (!p) throw new Error(`Pallet ${x.pick} không còn ở ${e.item} lot ${e.lot || '-'} vị trí ${e.location}: tải lại trang rồi chọn lại.`);
      if (x.kg > p.kg + 0.001) throw new Error(`Pallet ${x.pick} chỉ còn ${fmtNum(p.kg, 2)} kg, không chuyển được ${fmtNum(x.kg, 2)} kg.`);
      if (x.kg >= p.kg - 0.001) { picked.set(x.pick, { id: p.id, kg: p.kg }); lists.set(id, list.filter((y) => y !== p)); }
      else { p.kg = round(p.kg - x.kg); picked.set(x.pick, { id: '', kg: round(x.kg), from: p.id }); }
    }
  }
  for (const [id, e] of byStock) {
    for (const x of e.xfers || []) {
      if (!x.pickTo || !lists.has(id)) continue;
      const got = picked.get(x.pickTo);
      if (!got) continue;
      lists.get(id).push({ id: got.id || alloc.take(1)[0], kg: got.kg, ...(got.from ? { from: got.from } : {}) });
    }
  }
  for (const [id, e] of byStock) {
    for (const x of e.xfers || []) {
      if (!x.take || !lists.has(id)) continue;
      const list = lists.get(id);
      const p = list.find((y) => y.id === x.take);
      if (!p) throw new Error(`Pallet ${x.take} không còn ở ${e.item} lot ${e.lot || '-'} vị trí ${e.location}.`);
      if (p.kg < x.kg - 0.001) throw new Error(`Pallet ${x.take} chỉ còn ${fmtNum(p.kg, 2)} kg, không chuyển được ${fmtNum(x.kg, 2)} kg.`);
      p.kg = round(p.kg - x.kg);
      lists.set(id, list.filter((y) => y.kg > 0.001));
    }
  }
  for (const [id, e] of byStock) {
    for (const x of e.xfers || []) {
      if (!x.into || !lists.has(id)) continue;
      const list = lists.get(id);
      const p = list.find((y) => y.id === x.into);
      if (p) p.kg = round(p.kg + x.kg);
      else if (!x.re || [...lists.values()].some((l) => l.some((y) => y.id === x.into))) throw new Error(`Pallet ${x.into} không còn ở ${e.item} lot ${e.lot || '-'} vị trí ${e.location}: tải lại trang rồi chọn lại.`);
      else list.push({ id: x.into, kg: round(x.kg) }); // pallet đích vừa hết kg (hủy phiếu): ghi lại mã
    }
  }
  // 1. Trừ: lấy pallet ra khỏi dòng tồn (pallet nhỏ trước; xuất lẻ thì pallet giữ mã, trừ kg)
  for (const [id, e] of byStock) {
    if (!lists.has(id)) continue;
    let list = lists.get(id);
    const g = e.dKg - (e.xKg || 0);
    if (g < -EPS && list.length) {
      const r = takeFromPids(list, -g);
      list = r.left;
      const k = keyOf(e);
      pool.set(k, [...(pool.get(k) || []), ...r.taken, ...r.cut.map((c) => ({ id: '', kg: c.kg, from: c.from }))]);
      taken.set(id, [...r.taken, ...r.cut.map((c) => ({ id: c.from, kg: c.kg, part: true }))]);
    }
    lists.set(id, list);
  }
  // 2. Cộng: pallet ghi sẵn trên dòng phiếu → pallet chuyển từ dòng khác (giữ mã) → còn thiếu thì cấp mã mới
  for (const [id, e] of byStock) {
    if (!lists.has(id)) continue;
    let list = lists.get(id);
    const g = e.dKg - (e.xKg || 0);
    if (g > EPS) {
      let need = g;
      const have = new Set(list.map((p) => p.id));
      // (phần cắt lẻ của 1 pallet còn nằm ở dòng khác: trả lại thì cấp mã mới, không ghi trùng mã)
      for (const p of e.pids || []) {
        if (need <= 0.001) break;
        if (!p?.id || p.part || have.has(p.id)) continue;
        const kg = round(Math.min(n(p.kg), need));
        if (kg <= EPS) continue;
        list = [...list, { id: p.id, kg }]; have.add(p.id); need -= kg;
      }
      const k = keyOf(e);
      const rest = [];
      for (const p of pool.get(k) || []) {
        if (need > 0.001 && p.kg <= need + 0.001 && !have.has(p.id)) {
          const pid = p.id || alloc.take(1)[0];
          list = [...list, { id: pid, kg: round(p.kg), ...(p.from ? { from: p.from } : {}) }]; have.add(pid); need -= p.kg;
        } else rest.push(p);
      }
      pool.set(k, rest);
      if (need > 0.001) {
        // Số pallet theo tỉ lệ pallet / kg của biến động (không có: 1 pallet)
        const per = e.dPallets > EPS ? g / e.dPallets : 0;
        const parts = splitKg(need, per, 1);
        const ids = alloc.take(parts.length);
        list = [...list, ...parts.map((kg, i) => ({ id: ids[i], kg }))];
      }
    }
    const prevHad = Array.isArray(e.prev?.pids) && e.prev.pids.length > 0;
    list = e.next.kg <= 0.001 ? [] : fitPids(list, e.next.kg);
    list = list.map((p) => ({ id: p.id, kg: round(p.kg), ...(p.from ? { from: p.from } : {}) }));
    if (prevHad || list.length) e.nextPids = list;
  }
  return taken;
}

// Ghi các pallet đã lấy ra vào dòng phiếu xuất / chuyển vị trí / đổi tình trạng (mỗi dòng tồn ghi cho dòng phiếu đầu tiên của nó)
function notePids(mv, taken) {
  if (!taken?.size || mv.type === 'in') return;
  const left = new Map(taken);
  mv.lines = (mv.lines || []).map((l) => {
    const sid = stockId({ ...l, warehouse: mv.warehouse, goodsStatus: l.goodsStatus || 'KTC', pledgee: l.goodsStatus === 'HTC' ? l.pledgee || '' : '', company: l.company ?? mv.company ?? '' });
    const t = left.get(sid);
    if (!t) return l;
    left.delete(sid);
    return { ...l, palletIds: t };
  });
}
export { sumKg as sumPidKg };
