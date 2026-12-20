// ============================================================================
// Danh sách hàng hóa cần xử lý (LE 20/12/2026) – sổ theo dõi xuất hóa đơn, ĐỘC LẬP với đơn hàng (như phần ghi chú):
//  - Mỗi dòng phiếu xuất giao khách (trừ STO) tự thành 1 dòng (id = {số PX}_{thứ tự dòng}).
//  - Admin tách 1 dòng thành nhiều dòng số lượng khác nhau; tổng các dòng tách luôn bằng số lượng xuất gốc.
//  - Ghi chú (LE 20/12/2026, đảo nghĩa): trống = xuất hóa đơn bình thường, "X" = chờ xử lý. SL chưa xử lý = kg dòng X.
//  - Tick các dòng X → "Lập phiếu xuất kho mới" cho khách mới (phiếu chứng từ reissueSlips, KHÔNG trừ tồn, không đổi PX / SO /
//    doanh số): số lượng trừ dần từ dòng cũ nhất; dòng cuối không hết thì tách, phần còn lại giữ X (nằm ngay dưới dòng cũ).
//  - Kế toán nhập Số hóa đơn sau khi xuất.
// Collection invoiceLines. Giá / VAT tính lúc xem từ dòng SO (giá bán đã gồm VAT, VAT 0% → tính ngược), không lưu.
// ============================================================================
import { collection, doc, getDocs, query, runTransaction, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { orderTypeOf } from './slips';
import { today } from './utils';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
const nowISO = () => new Date().toISOString();
export const INV_START_DEFAULT = '2026-12-01';

// Dòng phiếu xuất được đưa vào danh sách: phiếu xuất đã ghi (không hủy, không chờ giải chấp), không phải STO
export const isInvoiceMove = (m) => m.type === 'out' && !['cancelled', 'wait_release', 'draft'].includes(m.status || '')
  && orderTypeOf(m) !== 'STO';

export const srcKeyOf = (m, i) => `${m.id}_${i}`;
export function rowFromMove(m, l, i) {
  return {
    id: srcKeyOf(m, i), srcKey: srcKeyOf(m, i), mvId: m.id, lineIdx: i, date: m.date || '', company: l.company || m.company || '',
    warehouse: m.warehouse || '', orderId: m.orderId || l.orderId || '', orderLine: l.orderLine ?? null, planId: m.planId || '',
    partyCode: m.partyCode || '', partyName: m.partyName || '', origPartyCode: m.partyCode || '', origPartyName: m.partyName || '',
    shipCode: m.shipCode || '', item: l.item || '', itemName: l.itemName || '', lot: l.lot || '', kg: r3(Math.abs(n(l.kg))), origKg: r3(Math.abs(n(l.kg))),
    mark: '', invoiceNo: '', note: '', split: false,
  };
}

// Tạo dòng còn thiếu cho các phiếu xuất (chạy ở máy quản trị / kế toán khi mở danh sách). existing: Set srcKey đã có
export async function syncInvoiceLines(moves, existing, user) {
  const add = [];
  for (const m of moves) {
    if (!isInvoiceMove(m)) continue;
    (m.lines || []).forEach((l, i) => { if (Math.abs(n(l.kg)) > 0.0005 && !existing.has(srcKeyOf(m, i))) add.push(rowFromMove(m, l, i)); });
  }
  const at = nowISO();
  for (let k = 0; k < add.length; k += 400) {
    const b = writeBatch(db);
    add.slice(k, k + 400).forEach((r) => b.set(doc(db, 'invoiceLines', r.id), { ...r, createdAt: at, createdBy: user.email, history: [] }));
    await b.commit();
  }
  return add.length;
}

const hist = (r, user, action) => [...(r.history || []).slice(-30), { at: nowISO(), by: user.email, byName: user.name || '', action }];

export async function updateInvoiceLine(r, patch, user, action) {
  const b = writeBatch(db);
  b.update(doc(db, 'invoiceLines', r.id), { ...patch, updatedAt: nowISO(), updatedBy: user.email, history: hist(r, user, action) });
  await b.commit();
}

// Tách dòng: parts = [kg dòng giữ lại, kg dòng mới 1, …]; tổng phải bằng số lượng dòng đang tách
export async function splitInvoiceLine(r, parts, user) {
  const ps = parts.map((x) => r3(n(x))).filter((x) => x > 0);
  if (ps.length < 2) throw new Error('Nhập ít nhất 2 phần số lượng lớn hơn 0.');
  if (r.reSlipId) throw new Error(`Dòng đã lập phiếu ${r.reSlipId}, không tách được.`);
  const sum = r3(ps.reduce((t, x) => t + x, 0));
  if (Math.abs(sum - n(r.kg)) > 0.001) throw new Error(`Tổng các phần ${sum} kg phải bằng số lượng dòng ${r.kg} kg.`);
  const at = nowISO();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'invoiceLines', r.id);
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error('Dòng không còn.');
    if (Math.abs(n(s.data().kg) - n(r.kg)) > 0.001) throw new Error('Số lượng dòng vừa bị người khác đổi, mở lại danh sách.');
    tx.update(ref, { kg: ps[0], split: true, updatedAt: at, updatedBy: user.email, history: hist(r, user, `Tách ${r.kg} kg → ${ps.join(' + ')} kg`) });
    ps.slice(1).forEach((kg) => {
      const nref = doc(collection(db, 'invoiceLines'));
      const { history: _h, invoiceNo: _i, ...base0 } = r; // eslint-disable-line no-unused-vars
      const base = Object.fromEntries(Object.entries(base0).filter(([k]) => !k.startsWith('_')));
      tx.set(nref, { ...base, id: nref.id, kg, split: true, invoiceNo: '', parentId: r.id, createdAt: at, createdBy: user.email,
        history: [{ at, by: user.email, byName: user.name || '', action: `Tách từ dòng ${r.id} (${r.kg} kg)` }] });
    });
  });
}

// SL chưa xử lý: dòng có X = toàn bộ số lượng, dòng không X = 0
export const pendingKg = (r) => (r.mark === 'X' ? r3(n(r.kg)) : 0);
// Thứ tự trừ dần: dòng cũ trước (ngày, số PX, dòng gốc trước dòng tách)
export const oldFirst = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.srcKey || '').localeCompare(b.srcKey || '')
  || (a.id === a.srcKey ? -1 : b.id === b.srcKey ? 1 : 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));

// Lập phiếu xuất kho mới (phiếu chứng từ, không trừ tồn) từ các dòng X đã tick.
// qty = { [mã hàng]: kg lập phiếu } (≤ tổng kg đã tick của mã đó). Trả về số phiếu.
export async function createReissueSlip({ rows, party, qty, note = '' }, user) {
  if (!rows.length) throw new Error('Chưa chọn dòng nào.');
  if (rows.some((r) => r.mark !== 'X')) throw new Error('Chỉ chọn các dòng có X (chờ xử lý).');
  const cos = [...new Set(rows.map((r) => r.company || ''))];
  if (cos.length > 1) throw new Error(`Các dòng đã chọn thuộc nhiều công ty (${cos.join(', ')}). Mỗi phiếu chỉ 1 công ty.`);
  if (!party?.code) throw new Error('Chọn khách hàng mới.');
  const date = today();
  const company = cos[0];
  const prefix = `PXM-${company || 'X'}-${date.slice(2).replace(/-/g, '')}`;
  const cRef = doc(db, 'counters', prefix);
  const byItem = new Map();
  for (const r of [...rows].sort(oldFirst)) { if (!byItem.has(r.item)) byItem.set(r.item, []); byItem.get(r.item).push(r); }
  for (const [item, list] of byItem) {
    const q = r3(n(qty[item])), tot = r3(list.reduce((t, r) => t + n(r.kg), 0));
    if (q < 0 || q > tot + 0.0005) throw new Error(`${item}: số lượng lập phiếu ${q} kg vượt tổng đã chọn ${tot} kg.`);
  }
  if (![...byItem.keys()].some((i) => r3(n(qty[i])) > 0)) throw new Error('Nhập số lượng lập phiếu.');
  const at = nowISO();
  const h = (action) => ({ at, by: user.email, byName: user.name || '', action });
  return runTransaction(db, async (tx) => {
    const c = await tx.get(cRef);
    const snaps = new Map();
    for (const r of rows) {
      const s = await tx.get(doc(db, 'invoiceLines', r.id));
      if (!s.exists()) throw new Error(`Dòng ${r.mvId} · ${r.item} không còn, mở lại danh sách.`);
      const d = s.data();
      if (d.mark !== 'X' || Math.abs(n(d.kg) - n(r.kg)) > 0.0005) throw new Error(`Dòng ${r.mvId} · ${r.item} vừa bị người khác đổi, mở lại danh sách.`);
      snaps.set(r.id, d);
    }
    const no = c.exists() ? n(c.data().next) || 1 : 1;
    const id = `${prefix}-${String(no).padStart(2, '0')}`;
    const lines = [], lineIds = [], newRows = [];
    for (const [item, list] of byItem) {
      let q = r3(n(qty[item]));
      if (q <= 0) continue;
      const took = { item, itemName: list[0].itemName || '', kg: 0, lots: new Set(), whs: new Set(), pxs: new Set() };
      for (const r of list) {
        if (q <= 0.0005) break;
        const d = snaps.get(r.id);
        const take = r3(Math.min(q, n(d.kg)));
        const rest = r3(n(d.kg) - take);
        q = r3(q - take);
        const done = { mark: '', partyCode: party.code, partyName: party.name || party.code, prevPartyCode: d.partyCode || '', prevPartyName: d.partyName || '',
          reSlipId: id, handledDate: date, updatedAt: at, updatedBy: user.email };
        const hs = [...(d.history || []).slice(-30)];
        if (rest > 0.0005) {
          const nref = doc(collection(db, 'invoiceLines'));
          const { history: _h, ...base } = d; // eslint-disable-line no-unused-vars
          newRows.push([nref, { ...base, id: nref.id, kg: rest, mark: 'X', split: true, invoiceNo: '', reSlipId: '', handledDate: '', parentId: r.id,
            createdAt: at, createdBy: user.email, history: [h(`Tách từ dòng ${r.id} khi lập ${id} (còn ${rest} kg chờ xử lý)`)] }]);
          tx.update(doc(db, 'invoiceLines', r.id), { ...done, kg: take, split: true, history: [...hs, h(`Lập ${id} cho ${party.code}: ${take} kg, tách ${rest} kg còn X`)] });
        } else tx.update(doc(db, 'invoiceLines', r.id), { ...done, history: [...hs, h(`Lập ${id} cho ${party.code}: ${take} kg`)] });
        lineIds.push(r.id);
        took.kg = r3(took.kg + take);
        if (d.lot) took.lots.add(d.lot);
        if (d.warehouse) took.whs.add(d.warehouse);
        if (d.mvId) took.pxs.add(d.mvId);
      }
      lines.push({ item: took.item, itemName: took.itemName, kg: took.kg, lot: [...took.lots].join(', '), warehouse: [...took.whs].join(', '), fromPx: [...took.pxs] });
    }
    newRows.forEach(([ref, data]) => tx.set(ref, data));
    tx.set(cRef, { next: no + 1 });
    tx.set(doc(db, 'reissueSlips', id), { id, date, company, partyCode: party.code, partyName: party.name || party.code, lines, lineIds,
      totalKg: r3(lines.reduce((t, l) => t + l.kg, 0)), note: String(note || '').trim(), status: 'active', createdAt: at, createdBy: user.email, createdByName: user.name || '' });
    return id;
  });
}

// Hủy phiếu xuất kho mới: các dòng đã lập phiếu trở lại X, khách cũ (dòng tách còn lại giữ nguyên, quản trị Gộp nếu cần)
export async function cancelReissueSlip(slip, user, reason = '') {
  const s = await getDocs(query(collection(db, 'invoiceLines'), where('reSlipId', '==', slip.id)));
  if (s.docs.some((d) => d.data().invoiceNo)) throw new Error('Có dòng của phiếu đã có Số hóa đơn, xóa số HĐ trước khi hủy.');
  const at = nowISO();
  const b = writeBatch(db);
  s.docs.forEach((d) => {
    const r = d.data();
    b.update(d.ref, { mark: 'X', partyCode: r.prevPartyCode || r.origPartyCode || r.partyCode, partyName: r.prevPartyName || r.origPartyName || r.partyName,
      reSlipId: '', handledDate: '', updatedAt: at, updatedBy: user.email, history: hist(r, user, `Hủy phiếu ${slip.id} → trở lại X`) });
  });
  b.update(doc(db, 'reissueSlips', slip.id), { status: 'cancelled', cancelledAt: at, cancelledBy: user.email, cancelReason: reason });
  await b.commit();
}

// Gộp lại các dòng tách của cùng 1 dòng phiếu xuất (dòng chưa có số hóa đơn) về dòng gốc
export async function mergeInvoiceLines(rows, user) {
  const main = rows.find((x) => x.id === x.srcKey) || rows[0];
  const others = rows.filter((x) => x.id !== main.id);
  if (!others.length) return;
  if (rows.some((x) => x.invoiceNo)) throw new Error('Có dòng đã có Số hóa đơn, không gộp được.');
  if (rows.some((x) => x.reSlipId)) throw new Error('Có dòng đã lập phiếu xuất kho mới, hủy phiếu trước khi gộp.');
  if (new Set(rows.map((x) => x.partyCode)).size > 1) throw new Error('Các dòng tách đang khác khách hàng, không gộp được.');
  const total = r3(rows.reduce((t, x) => t + n(x.kg), 0));
  const b = writeBatch(db);
  b.update(doc(db, 'invoiceLines', main.id), { kg: total, split: false, updatedAt: nowISO(), updatedBy: user.email, history: hist(main, user, `Gộp ${rows.length} dòng tách → ${total} kg`) });
  others.forEach((x) => b.delete(doc(db, 'invoiceLines', x.id)));
  await b.commit();
}

export async function loadInvoiceKeys(from) {
  const s = await getDocs(query(collection(db, 'invoiceLines'), where('date', '>=', from)));
  return new Set(s.docs.map((d) => d.data().srcKey));
}
