// ============================================================================
// Danh sách hàng hóa cần xử lý (LE 20/12/2026) – sổ theo dõi xuất hóa đơn, ĐỘC LẬP với đơn hàng (như phần ghi chú):
//  - Mỗi dòng phiếu xuất giao khách (trừ STO) tự thành 1 dòng (id = {số PX}_{thứ tự dòng}).
//  - Admin tách 1 dòng thành nhiều dòng số lượng khác nhau; tổng các dòng tách luôn bằng số lượng xuất gốc.
//  - Ghi chú: "X" = phải xuất hóa đơn, trống = chờ xuất hóa đơn. Dòng trống sau khi cân đối thì sửa Khách hàng (chỉ trong
//    danh sách này, không đổi PX / SO / doanh số của sale).
//  - Kế toán nhập Số hóa đơn sau khi xuất.
// Collection invoiceLines. Giá / VAT tính lúc xem từ dòng SO (giá bán đã gồm VAT, VAT 0% → tính ngược), không lưu.
// ============================================================================
import { collection, doc, getDocs, query, runTransaction, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { orderTypeOf } from './slips';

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
      const { history: _h, invoiceNo: _i, ...base } = r; // eslint-disable-line no-unused-vars
      tx.set(nref, { ...base, id: nref.id, kg, split: true, invoiceNo: '', parentId: r.id, createdAt: at, createdBy: user.email,
        history: [{ at, by: user.email, byName: user.name || '', action: `Tách từ dòng ${r.id} (${r.kg} kg)` }] });
    });
  });
}

// Gộp lại các dòng tách của cùng 1 dòng phiếu xuất (dòng chưa có số hóa đơn) về dòng gốc
export async function mergeInvoiceLines(rows, user) {
  const main = rows.find((x) => x.id === x.srcKey) || rows[0];
  const others = rows.filter((x) => x.id !== main.id);
  if (!others.length) return;
  if (rows.some((x) => x.invoiceNo)) throw new Error('Có dòng đã có Số hóa đơn, không gộp được.');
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
