import { collection, doc, getDoc, getDocs, query, runTransaction, where } from 'firebase/firestore';
import { db } from '../firebase';
import { createOrder, OPEN_STATUSES, statusOf } from './orders';
import { createPlan, OPEN_PLAN } from './shipPlans';

// ============================================================================
// Mượn hàng của khách (LE 16/12/2026)
// 1. PO loại POM (Mượn hàng của khách hàng): nhập vào kho chung KHO KHÁCH HÀNG, vị trí theo mã khách (VD KHOKHACHHANG - BBDD),
//    hàng vẫn nằm ở khách nhưng có tồn để xuất giao cho khách khác.
// 2. Nhập kho PO mượn xong: app tự lập 1 SO loại TMK (trả hàng mượn) cho đúng khách đó, cùng mã, số kg = số đã nhận.
//    Mỗi dòng SO TMK nhớ dòng PO mượn (borrowLine); dòng PO nhớ số kg đã đưa sang SO trả (tmkKg) để nhập thêm / hủy phiếu thì cộng / trừ đúng phần chênh.
//    Lập luôn 1 DO cho SO trả (cùng pháp nhân, số lượng; kho để trống vì chưa biết khi nào có tồn) → "Danh sách DO chờ trả khách".
//    Có tồn: lập phiếu xuất từ DO (trả đúng mã, hoặc 🔁 Đổi mã trên phiếu xuất); SO TMK cũng sửa được mã / giá / số lượng như SO thường.
// 3. Không có hàng trả: Complete SO TMK (đóng phần còn lại) → PO mượn tự chuyển thành POK (mua lại), mở form PO để nhập giá.
// ============================================================================

const EPS = 0.001;
const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r3 = (v) => Math.round(v * 1000) / 1000;

export const isBorrowPO = (o) => o?.type === 'PO' && o?.orderKind === 'POM';
export const isBorrowReturnSO = (o) => o?.type === 'SO' && o?.orderKind === 'TMK';

// Số kg mỗi dòng PO mượn còn phải đưa sang SO trả (đã nhận − đã đưa)
export const borrowDelta = (po) => (po.lines || []).map((l) => ({ no: l.no, delta: r3(n(l.doneKg) - n(l.tmkKg)) })).filter((x) => Math.abs(x.delta) > EPS);
export const borrowNeedsSync = (po) => isBorrowPO(po) && borrowDelta(po).length > 0;

const tmkLineOf = (po, l, kg) => ({
  item: l.item, itemName: l.itemName || '', qtyKg: kg, dueDate: '', warehouse: '', shipCode: '', goodsStatus: '',
  note: `Trả hàng mượn theo ${po.id} dòng ${l.no}`, borrowLine: l.no,
});

// Đồng bộ PO mượn → SO trả hàng (TMK). Gọi sau khi ghi / hủy / sửa phiếu nhập theo PO mượn, và khi mở PO mượn còn chênh.
// Trả về số SO TMK (hoặc '' nếu không có gì để làm)
export async function syncBorrowReturn(poId, user) {
  const poRef = doc(db, 'orders', poId);
  const first = await getDoc(poRef);
  if (!first.exists()) return '';
  const po0 = { ...first.data(), id: poId };
  if (!isBorrowPO(po0) || !borrowDelta(po0).length) return po0.returnSoId || '';
  // Chưa có SO trả: lập SO TMK (cấp số như SO thường), cùng giao dịch ghi tmkKg + returnSoId lên PO
  if (!po0.returnSoId) {
    const lines = (po0.lines || []).filter((l) => n(l.doneKg) > EPS).map((l) => tmkLineOf(po0, l, r3(n(l.doneKg))));
    if (!lines.length) return '';
    const so = {
      type: 'SO', orderKind: 'TMK', company: po0.company || '', date: new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10),
      partyCode: po0.partyCode || '', partyName: po0.partyName || '', sales: '', refNo: '', tolerancePct: 0,
      note: `Trả hàng mượn của khách theo PO mượn ${poId}`, borrowPoId: poId,
      lines, warehouse: '', warehouses: [], shipCode: '', shipCodes: [], dueDate: '', transport: {},
    };
    const soId = await createOrder(so, user, {}, {
      read: async (tx) => {
        const s = await tx.get(poRef);
        const po = { ...s.data(), id: poId };
        if (po.returnSoId) throw new Error(`PO ${poId} đã có SO trả ${po.returnSoId}.`);
        return po;
      },
      write: (tx, soId, _lines, po) => {
        const at = new Date().toISOString();
        tx.update(poRef, {
          lines: po.lines.map((l) => ({ ...l, tmkKg: r3(n(l.doneKg)) })), returnSoId: soId, updatedAt: at, updatedBy: user.email,
          history: [...(po.history || []), { at, by: user.email, byName: user.name, action: `Tự lập SO trả hàng mượn ${soId}` }],
        });
      },
    });
    await makeReturnDo({ ...so, id: soId, lines: lines.map((l, i) => ({ ...l, no: i + 1 })) }, user);
    return soId;
  }
  // Đã có SO trả: cộng / trừ phần chênh vào dòng TMK cùng dòng PO (không trừ dưới số đã giao trả)
  const soRef = doc(db, 'orders', po0.returnSoId);
  const soId = await runTransaction(db, async (tx) => {
    const [ps, ss] = [await tx.get(poRef), await tx.get(soRef)];
    const po = { ...ps.data(), id: poId };
    if (!ss.exists()) throw new Error(`Không tìm thấy SO trả ${po.returnSoId}.`);
    const so = { ...ss.data(), id: po.returnSoId };
    // SO trả đã đóng / hủy / hoàn tất: không đổi nữa (Complete xong PO đã là POK)
    if (!OPEN_STATUSES.includes(so.status) && so.status !== 'done') return so.id;
    const at = new Date().toISOString();
    const soLines = (so.lines || []).map((l) => ({ ...l }));
    let next = n(so.nextLineNo) || soLines.length + 1;
    const changes = [];
    const poLines = po.lines.map((pl) => {
      const delta = r3(n(pl.doneKg) - n(pl.tmkKg));
      if (Math.abs(delta) <= EPS) return pl;
      const i = soLines.findIndex((l) => l.borrowLine === pl.no);
      if (i < 0) {
        if (delta > 0) { soLines.push({ ...tmkLineOf(po, pl, delta), no: next++, doneKg: 0 }); changes.push(`Thêm dòng ${pl.item}: ${delta} kg`); }
      } else {
        const l = soLines[i];
        const qty = r3(Math.max(n(l.doneKg), n(l.qtyKg) + delta));
        changes.push(`Dòng ${l.no} (${l.item}): ${n(l.qtyKg)} → ${qty} kg`);
        l.qtyKg = qty;
      }
      return { ...pl, tmkKg: r3(n(pl.doneKg)) };
    });
    const soUpd = { lines: soLines, nextLineNo: next, updatedAt: at, updatedBy: user.email,
      history: [...(so.history || []), { at, by: user.email, byName: user.name, action: `Cập nhật theo phiếu nhập PO mượn ${poId}`, changes }] };
    if (so.status !== 'closed') soUpd.status = statusOf({ ...so, status: 'open' }, soLines);
    tx.update(soRef, soUpd);
    tx.update(poRef, { lines: poLines, updatedAt: at, updatedBy: user.email });
    return so.id;
  });
  await syncReturnDo(soId, user);
  return soId;
}

// DO trả hàng mượn: cùng pháp nhân, khách, số lượng của SO trả; kho để trống (chưa biết khi nào có tồn)
const doLine = (l) => ({ orderLine: l.no, item: l.item, itemName: l.itemName || '', qtyKg: l.qtyKg, shipCode: '', shipAddress: '', packing: '', warehouse: '' });
async function makeReturnDo(so, user) {
  try {
    await createPlan({ orderId: so.id, orderRef: '', company: so.company || '', partyCode: so.partyCode || '', partyName: so.partyName || '', sales: '', salesName: '',
      date: so.date, note: `Trả hàng mượn theo ${so.borrowPoId}`, carrier: '', kind: 'do', borrowReturn: true, borrowPoId: so.borrowPoId || '',
      confirmedAt: new Date().toISOString(), confirmedBy: user.email, confirmedByName: user.name || '', lines: (so.lines || []).map(doLine) }, user);
  } catch (e) { console.warn('Lập DO trả hàng mượn', so.id, e?.message); }
}
// Số lượng SO trả đổi (nhập thêm / hủy phiếu nhập PO mượn): DO trả còn mở theo đúng phần SO còn phải giao; chưa có DO thì lập
async function syncReturnDo(soId, user) {
  try {
    const ss = await getDoc(doc(db, 'orders', soId));
    if (!ss.exists()) return;
    const so = { ...ss.data(), id: soId };
    if (!OPEN_STATUSES.includes(so.status)) return;
    const plans = (await getDocs(query(collection(db, 'shipPlans'), where('orderId', '==', soId)))).docs.map((d) => ({ ...d.data(), id: d.id }));
    const open = plans.filter((p) => OPEN_PLAN.includes(p.status));
    if (!plans.length) { await makeReturnDo(so, user); return; }
    if (open.length !== 1) return; // nhiều DO / DO đã xuất xong: để người dùng tự chỉnh
    const p = open[0];
    const others = plans.filter((x) => x.id !== p.id && x.status !== 'cancelled');
    const lines = (so.lines || []).map((l) => {
      const used = others.reduce((a, x) => a + (x.lines || []).filter((y) => y.orderLine === l.no).reduce((b, y) => b + n(y.doneKg), 0), 0);
      const cur = (p.lines || []).find((y) => y.orderLine === l.no);
      const want = r3(Math.max(cur ? n(cur.doneKg) : 0, n(l.qtyKg) - used));
      return cur ? { ...cur, qtyKg: want } : { ...doLine(l), qtyKg: want, doneKg: 0 };
    }).filter((l) => n(l.qtyKg) > EPS || n(l.doneKg) > EPS);
    await runTransaction(db, async (tx) => {
      tx.update(doc(db, 'shipPlans', p.id), { lines, updatedAt: new Date().toISOString(), updatedBy: user.email });
    });
  } catch (e) { console.warn('Cập nhật DO trả hàng mượn', soId, e?.message); }
}

// Sau khi ghi / hủy / sửa phiếu nhập: đơn là PO mượn thì đồng bộ SO trả. Không chặn việc ghi phiếu
// (thủ kho không đọc được đơn → bỏ qua; mở PO mượn sau đó app tự đồng bộ)
export async function afterBorrowMove(orderId, user) {
  if (!orderId) return;
  try { await syncBorrowReturn(orderId, user); } catch (e) { console.warn('Đồng bộ SO trả hàng mượn', orderId, e?.message); }
}

// Complete SO trả: đóng SO TMK (phần chưa trả không trả nữa), PO mượn chuyển thành POK (mua lại của khách).
// Trả về số PO để mở form sửa (nhập giá mua lại)
export async function completeBorrowReturn(soId, reason, user) {
  const soRef = doc(db, 'orders', soId);
  const planIds = (await getDocs(query(collection(db, 'shipPlans'), where('orderId', '==', soId)))).docs.map((d) => d.id);
  return runTransaction(db, async (tx) => {
    const ss = await tx.get(soRef);
    if (!ss.exists()) throw new Error(`Không tìm thấy ${soId}.`);
    const so = { ...ss.data(), id: soId };
    if (!isBorrowReturnSO(so)) throw new Error(`${soId} không phải SO trả hàng mượn (TMK).`);
    if (!so.borrowPoId) throw new Error(`${soId} không gắn PO mượn nào.`);
    if (['cancelled'].includes(so.status)) throw new Error(`${soId} đã hủy.`);
    const poRef = doc(db, 'orders', so.borrowPoId);
    const ps = await tx.get(poRef);
    if (!ps.exists()) throw new Error(`Không tìm thấy PO mượn ${so.borrowPoId}.`);
    const po = { ...ps.data(), id: so.borrowPoId };
    const planSnaps = [];
    for (const id of planIds) planSnaps.push(await tx.get(doc(db, 'shipPlans', id)));
    if (po.orderKind !== 'POM') throw new Error(`${po.id} không còn là PO mượn (đang là ${po.orderKind || 'PON'}).`);
    const qty = (so.lines || []).reduce((s, l) => s + n(l.qtyKg), 0);
    const done = (so.lines || []).reduce((s, l) => s + n(l.doneKg), 0);
    const left = r3(Math.max(0, qty - done));
    const at = new Date().toISOString();
    const why = String(reason || '').trim();
    tx.update(soRef, {
      status: so.status === 'done' ? 'done' : 'closed', closeReason: why || 'Không trả được hàng mượn: chuyển PO mượn thành mua lại', borrowCompletedAt: at,
      updatedAt: at, updatedBy: user.email,
      history: [...(so.history || []), { at, by: user.email, byName: user.name,
        action: `Complete: đã trả ${r3(done)} kg, ${left} kg không trả, ${po.id} chuyển thành POK (mua lại)${why ? `: ${why}` : ''}` }],
    });
    // DO trả còn mở (chờ trả khách): đóng luôn, không còn nằm trong Danh sách DO chờ trả khách
    for (const ps2 of planSnaps) {
      if (!ps2.exists() || !OPEN_PLAN.includes(ps2.data().status)) continue;
      tx.update(ps2.ref, { status: 'cancelled', cancelReason: `Complete ${soId}: chuyển PO mượn thành mua lại`, updatedAt: at, updatedBy: user.email });
    }
    tx.update(poRef, {
      orderKind: 'POK', borrowConverted: { soId, at, by: user.email, returnedKg: r3(done), keptKg: left }, updatedAt: at, updatedBy: user.email,
      history: [...(po.history || []), { at, by: user.email, byName: user.name,
        action: `Chuyển PO mượn (POM) thành mua lại của khách (POK) khi Complete ${soId}: đã trả ${r3(done)} kg, mua lại ${left} kg. Nhập giá mua lại.` }],
    });
    return po.id;
  });
}
