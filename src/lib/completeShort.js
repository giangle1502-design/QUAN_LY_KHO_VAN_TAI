import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { OPEN_PLAN, planLeft } from './shipPlans';
import { ORDER_STATUS, OPEN_STATUSES, orderTotals } from './orders';

// ✔ Complete DO / ✔ Complete STO khi không còn tồn để xuất (LE 20/12/2026):
// - DO: phần chưa xuất của DO trả về SO (cutKg, như xuất thiếu) rồi DO hoàn tất; tùy chọn đóng luôn SO (không giao tiếp).
// - STO: đóng phần chưa xuất (trạng thái Đã đóng, cờ completeShort); hàng đã xuất đang đi đường vẫn lập phiếu nhập được.
const n = (v) => Number(v) || 0;
const r3 = (x) => Math.round(x * 1000) / 1000;
const nowISO = () => new Date().toISOString();
const COMPLETE_KEY = 'complete';

export const planOpenKg = (p) => r3((p?.lines || []).reduce((a, l) => a + planLeft(l), 0));

export async function completeDO(planId, { reason = '', closeSO = false } = {}, user) {
  const ref = doc(db, 'shipPlans', planId);
  let res = { cutKg: 0, orderId: '', soClosed: false };
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy DO ${planId}.`);
    const p = snap.data();
    if (!OPEN_PLAN.includes(p.status)) throw new Error(`DO ${planId} không còn mở (${p.status}).`);
    const oRef = p.orderId ? doc(db, 'orders', p.orderId) : null;
    const oSnap = closeSO && oRef ? await tx.get(oRef) : null;
    let cut = 0;
    const lines = (p.lines || []).map((l) => {
      const left = planLeft(l);
      if (!(left > 0.0005)) return l;
      cut += left;
      return { ...l, cutKg: r3(n(l.cutKg) + left), cutBy: { ...(l.cutBy || {}), [COMPLETE_KEY]: r3(n(l.cutBy?.[COMPLETE_KEY]) + left) } };
    });
    const at = nowISO();
    const why = String(reason || '').trim();
    tx.update(ref, {
      lines, status: 'done', doneAt: at, shortClosed: true, shortKg: r3(n(p.shortKg) + cut),
      completeShort: { at, by: user.email, byName: user.name || '', reason: why, kg: r3(cut), closeSO: !!closeSO },
      updatedAt: at, updatedBy: user.email,
    });
    res = { cutKg: r3(cut), orderId: p.orderId || '', soClosed: false };
    if (oSnap?.exists()) {
      const o = oSnap.data();
      if (OPEN_STATUSES.includes(o.status)) {
        const label = `Complete DO ${planId} (hết tồn), đóng SO`;
        tx.update(oRef, { status: 'closed', closeReason: why || label, completeShort: true, updatedAt: at, updatedBy: user.email,
          history: [...(o.history || []), { at, by: user.email, byName: user.name, action: why ? `${label}: ${why}` : label }] });
        res.soClosed = true;
      }
    }
  });
  return res;
}

export async function completeSTO(orderId, reason, user) {
  const ref = doc(db, 'orders', orderId);
  let res = { leftKg: 0, transitKg: 0 };
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy ${orderId}.`);
    const o = snap.data();
    if (o.type !== 'STO') throw new Error(`${orderId} không phải STO.`);
    if (!OPEN_STATUSES.includes(o.status)) throw new Error(`${orderId} đang "${ORDER_STATUS[o.status]?.label || o.status}", không Complete được.`);
    const x = orderTotals(o);
    const at = nowISO();
    const why = String(reason || '').trim();
    const label = `Complete STO (hết tồn, bỏ ${r3(x.left)} kg chưa xuất)`;
    tx.update(ref, {
      status: 'closed', closeReason: why || 'Complete STO: hết tồn', completeShort: true, completeShortKg: r3(x.left),
      updatedAt: at, updatedBy: user.email,
      history: [...(o.history || []), { at, by: user.email, byName: user.name, action: why ? `${label}: ${why}` : label }],
    });
    res = { leftKg: r3(x.left), transitKg: r3(x.transit) };
  });
  return res;
}

// ↩ Mở lại DO đã Complete (bấm nhầm / có hàng lại): bỏ phần đã trả về SO khi Complete, DO mở lại để lập phiếu xuất
export async function reopenCompletedDO(planId, user) {
  const ref = doc(db, 'shipPlans', planId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Không tìm thấy DO ${planId}.`);
    const p = snap.data();
    if (!p.completeShort) throw new Error(`DO ${planId} không phải DO đã Complete.`);
    let back = 0;
    const lines = (p.lines || []).map((l) => {
      const c = Math.min(n(l.cutBy?.[COMPLETE_KEY]), n(l.cutKg));
      if (!(c > 0)) return l;
      back += c;
      const { [COMPLETE_KEY]: _x, ...rest } = l.cutBy || {};
      return { ...l, cutKg: r3(n(l.cutKg) - c), cutBy: rest };
    });
    const anyDone = lines.some((l) => n(l.doneKg) > 0.001);
    const anyCut = lines.some((l) => n(l.cutKg) > 0.001);
    const at = nowISO();
    tx.update(ref, { lines, status: anyDone ? 'partial' : 'open', doneAt: null, completeShort: null,
      shortKg: r3(Math.max(0, n(p.shortKg) - back)), shortClosed: anyCut,
      reopenLog: [...(p.reopenLog || []), { at, by: user.email, byName: user.name || '', kg: r3(back) }], updatedAt: at, updatedBy: user.email });
  });
}
