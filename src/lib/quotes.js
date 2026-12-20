import { useMemo } from 'react';
import { collection, deleteDoc, doc, query, runTransaction, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useShared } from './live';
import { today } from './utils';

// ============================================================================
// Báo giá cho Sale (LE 20/12/2026) – /sale/bao-gia, lệnh tắt /BG.
//  quotes/{số BG}: company (pháp nhân báo giá, bắt buộc), khách = khách đã chốt đơn (partyCode) hoặc khách đang tiếp cận
//  (prospectId), thông tin khách chụp lại lúc lưu (custName, custAddress, custTaxCode) để bản in không đổi về sau,
//  lines [{ item, itemName, origin, unit, qty, price, note, ...trường tự thêm }], conds [{ label, content }],
//  status draft | sent | ordered | lost (Hết hạn = tự tính khi quá Hiệu lực mà chưa lập SO / chưa từ chối).
// Sale thường chỉ thấy báo giá của mình (owner); sale quản lý, quản trị, kế toán thấy tất cả.
// ============================================================================

export const QUOTE_STATUS = {
  draft: { label: 'Nháp', tone: 'gray' },
  sent: { label: 'Đã gửi khách', tone: 'blue' },
  ordered: { label: 'Đã lập SO', tone: 'green' },
  lost: { label: 'Khách từ chối', tone: 'red' },
  expired: { label: 'Hết hạn', tone: 'amber' },
};

const n = (v) => Number(typeof v === 'string' ? v.replace(/,/g, '') : v) || 0;
const addDays = (ymd, d) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + d * 864e5).toISOString().slice(0, 10);
export const validUntil = (q) => (q.date ? addDays(q.date, Math.max(0, n(q.validDays))) : '');
export const statusOf = (q) => (['draft', 'sent'].includes(q.status || 'draft') && q.date && validUntil(q) < today() ? 'expired' : q.status || 'draft');

// Có số lượng / có xuất xứ ở ít nhất 1 dòng → bản in có các cột đó
export const hasQty = (lines) => (lines || []).some((l) => n(l.qty) > 0);
export const hasOrigin = (lines) => (lines || []).some((l) => String(l.origin || '').trim());
export const lineAmount = (l) => Math.round(n(l.qty) * n(l.price) * 100) / 100;
export function quoteTotals(q) {
  const sub = (q.lines || []).reduce((t, l) => t + lineAmount(l), 0);
  const rate = n(q.vat);
  const tax = rate > 0 ? Math.round((sub * rate) / 100) : 0;
  return { sub, rate, tax, total: sub + tax };
}

export function useQuotes(enabled = true) {
  const { salesOnly, email } = useApp();
  const st = useShared(enabled ? `quotes|${salesOnly ? email : '*'}` : '', () =>
    (salesOnly ? query(collection(db, 'quotes'), where('owner', '==', email || '-')) : collection(db, 'quotes')));
  return useMemo(() => ({ rows: st.snap ? st.snap.docs.map((d) => ({ ...d.data(), id: d.id })) : [], loading: st.loading, error: st.error }), [st]);
}

// Lưu báo giá: mới thì đánh số BG-<pháp nhân>-yymmdd-NN theo ngày báo giá (bộ đếm counters/BG-<pháp nhân>-yymmdd)
export async function saveQuote(id, data, user) {
  const stamp = { updatedAt: serverTimestamp(), updatedBy: user.email };
  if (id) {
    await updateDoc(doc(db, 'quotes', id), { ...data, ...stamp });
    return id;
  }
  const ymd = String(data.date || today()).slice(2).replace(/-/g, '');
  const prefix = `BG-${data.company}-${ymd}`;
  const cRef = doc(db, 'counters', prefix);
  return runTransaction(db, async (tx) => {
    const c = await tx.get(cRef);
    const no = c.exists() ? n(c.data().next) || 1 : 1;
    const newId = `${prefix}-${String(no).padStart(2, '0')}`;
    tx.set(cRef, { next: no + 1 });
    tx.set(doc(db, 'quotes', newId), { ...data, id: newId, status: data.status || 'draft', createdAt: serverTimestamp(), createdBy: user.email, ...stamp });
    return newId;
  });
}
export const setQuoteStatus = (id, status, user, more = {}) => updateDoc(doc(db, 'quotes', id), { status, ...more, updatedAt: serverTimestamp(), updatedBy: user.email });
export const removeQuote = (id) => deleteDoc(doc(db, 'quotes', id));

// ---------- Đọc số thành chữ (tiếng Việt) cho dòng "Bằng chữ" ----------
const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
function readTriple(x, full) {
  const tr = Math.floor(x / 100); const ch = Math.floor((x % 100) / 10); const dv = x % 10;
  const out = [];
  if (full || tr) out.push(`${DIGITS[tr]} trăm`);
  if (ch === 0 && dv && (full || tr)) out.push('lẻ');
  if (ch === 1) out.push('mười');
  else if (ch > 1) out.push(`${DIGITS[ch]} mươi`);
  if (dv) {
    if (dv === 1 && ch > 1) out.push('mốt');
    else if (dv === 5 && ch > 0) out.push('lăm');
    else if (dv === 4 && ch > 1) out.push('tư');
    else out.push(DIGITS[dv]);
  }
  return out.join(' ');
}
export function numberToWords(v, currency = 'VNĐ') {
  let x = Math.round(Math.abs(n(v)));
  if (!x) return `Không ${currency === 'USD' ? 'đô la Mỹ' : 'đồng'}`;
  const units = ['', ' nghìn', ' triệu', ' tỷ'];
  const groups = [];
  while (x > 0) { groups.push(x % 1000); x = Math.floor(x / 1000); }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) { if (i % 3 === 0 && i > 0 && parts.length) parts.push('tỷ'); continue; }
    const unit = i === 0 ? '' : i % 3 === 0 ? ' tỷ' : units[i % 3];
    parts.push(readTriple(g, i < groups.length - 1) + unit);
  }
  const s = parts.join(' ').replace(/\s+/g, ' ').replace(/(tỷ )+tỷ/g, 'tỷ').trim();
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} ${currency === 'USD' ? 'đô la Mỹ' : 'đồng'}.`;
}
