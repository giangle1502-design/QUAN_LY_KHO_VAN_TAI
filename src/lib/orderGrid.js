// Dạng bảng nhập của danh sách PO (giống sheet MUA): mỗi ô sửa xong là lưu ngay.
// Các ô sửa liên tiếp của cùng 1 đơn được gom lại và ghi trong 1 giao dịch (dán nhiều ô từ Excel cũng chỉ 1 lần ghi / đơn).
import { doc, runTransaction, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { EDITABLE_STATUSES, ORDER_STATUS, OPEN_STATUSES, createOrder, statusOf, summarizeLines } from './orders';
import { secretId, splitSecrets } from './orderSecrets';
import { toNumber, toYmd } from './excel';
import { autoPoStatus } from './muaImport';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const EPS = 0.0005;
const GRID_ACTION = 'Sửa trên dạng bảng';
// Gom lịch sử: các ô 1 người sửa liền nhau trong 30 phút ghi chung 1 dòng lịch sử (không phình đơn)
const MERGE_MS = 30 * 60 * 1000;
const show = (v) => (v === '' || v == null ? '(trống)' : String(v));

// Chữ người dùng gõ / dán → giá trị lưu theo kiểu trường
export function parseCell(f, raw) {
  if (raw == null) return '';
  if (typeof raw !== 'string') return raw;
  const s = raw.trim();
  if (!s) return f.type === 'checkbox' ? false : '';
  if (['number', 'currency', 'percent'].includes(f.type)) { const x = toNumber(s.replace(/%$/, '')); return x == null || Number.isNaN(x) ? '' : x; }
  if (f.type === 'date') return toYmd(s) || s;
  if (f.type === 'checkbox') return /^(x|có|co|1|true|yes|✓)$/i.test(s);
  if (f.type === 'email') return s.toLowerCase();
  if (f.type === 'select' && f.labels) {
    const hit = Object.entries(f.labels).find(([k, l]) => k.toLowerCase() === s.toLowerCase() || String(l).toLowerCase() === s.toLowerCase());
    return hit ? hit[0] : s;
  }
  if (f.type === 'select' || f.options?.length) {
    const hit = (f.options || []).find((o) => String(o).toLowerCase() === s.toLowerCase());
    return hit ?? s;
  }
  return s;
}

// edits: [{ level: 'head' | 'line' | 'newLine', no, key, value, label, extra, secret: field }]
export async function saveGridEdits(order, edits, user) {
  const id = order.id;
  const pub = edits.filter((e) => !e.secret);
  const sec = edits.filter((e) => e.secret);
  if (pub.length || sec.length) {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'orders', id);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error(`Không tìm thấy đơn ${id}.`);
      const cur = snap.data();
      // Đơn đã hoàn tất / đã đóng vẫn sửa được thông tin (thông tin có thể nhập sai); mọi thay đổi ghi lịch sử. Đơn hủy thì không.
      if (!EDITABLE_STATUSES.includes(cur.status)) throw new Error(`Đơn ${id} đã hủy: mở lại đơn trước khi sửa.`);
      const action = OPEN_STATUSES.includes(cur.status) ? GRID_ACTION : `${GRID_ACTION} (đơn ${ORDER_STATUS[cur.status]?.label?.toLowerCase() || cur.status})`;
      const patch = {};
      const changes = [];
      const lines = (cur.lines || []).map((l) => ({ ...l }));
      let linesChanged = false;
      let next = n(cur.nextLineNo) || lines.length + 1;
      // Trường riêng tư (vd. giá): lịch sử chỉ ghi là đã sửa, không ghi giá trị (lịch sử ai xem đơn cũng thấy)
      for (const e of sec) changes.push(`${e.level === 'head' ? '' : `Dòng ${e.no} `}${e.label}: đã sửa (trường riêng tư)`);
      for (const e of pub) {
        if (e.level === 'head') {
          if (show(cur[e.key]) !== show(e.value)) changes.push(`${e.label}: ${show(cur[e.key])} → ${show(e.value)}`);
          patch[e.key] = e.value;
          Object.assign(patch, e.extra || {});
        } else if (e.level === 'newLine') {
          lines.push({ ...e.value, no: next++, doneKg: 0 });
          linesChanged = true;
          changes.push(`Thêm dòng ${e.value.item} ${e.value.qtyKg} kg`);
        } else {
          const l = lines.find((x) => x.no === e.no);
          if (!l) throw new Error(`Đơn ${id} không còn dòng số ${e.no}.`);
          const done = n(l.doneKg);
          if (e.key === 'qtyKg') {
            if (!(n(e.value) > 0)) throw new Error(`${l.item}: số lượng phải lớn hơn 0.`);
            if (n(e.value) < done - EPS) throw new Error(`${l.item}: số lượng đặt không được nhỏ hơn phần đã nhận (${done} kg).`);
          }
          if (e.key === 'item' && e.value !== l.item && done > EPS) throw new Error(`Dòng ${l.item} đã nhận ${done} kg, không đổi mã hàng được.`);
          if (show(l[e.key]) !== show(e.value)) changes.push(`Dòng ${l.no} ${e.label}: ${show(l[e.key])} → ${show(e.value)}`);
          l[e.key] = e.value;
          Object.assign(l, e.extra || {});
          linesChanged = true;
        }
      }
      if (linesChanged) Object.assign(patch, { lines, ...summarizeLines(lines), nextLineNo: next, status: statusOf(cur, lines) });
      const at = new Date().toISOString();
      const hist = [...(cur.history || [])];
      const last = hist[hist.length - 1];
      if (changes.length) {
        if (last && last.action === action && last.by === user.email && Date.now() - Date.parse(last.at) < MERGE_MS && (last.changes || []).length < 80)
          hist[hist.length - 1] = { ...last, at, changes: [...(last.changes || []), ...changes] };
        else hist.push({ at, by: user.email, byName: user.name || user.email, action, changes });
      }
      tx.update(ref, { ...patch, history: hist, updatedAt: at, updatedBy: user.email });
    });
  }
  // Trường riêng tư (vd. Giá mua): giá trị nằm ở orderSecrets, chỉ người được xem đọc / ghi
  for (const e of sec) {
    const f = e.secret;
    const base = { orderId: id, orderType: order.type, field: e.key, viewers: f.viewers || [], salesSees: !!f.salesSees, sales: order.sales || '', updatedAt: new Date().toISOString(), updatedBy: user.email };
    await setDoc(doc(db, 'orderSecrets', secretId(id, e.key)), e.level === 'head' ? { ...base, value: e.value } : { ...base, lines: { [String(e.no)]: e.value } }, { merge: true });
  }
}

// Dòng mới gõ ở cuối bảng: đủ Công ty, Nhà cung cấp, Mã hàng, Số lượng thì lập PO (hoặc thêm dòng vào PO có sẵn)
export const DRAFT_REQUIRED = ['company', 'partyCode', 'item', 'qtyKg'];
export function draftMissing(d, headFields, lineFields) {
  const miss = [];
  for (const f of headFields) if ((f.required || DRAFT_REQUIRED.includes(f.key)) && !d.oid && (d.head[f.key] === '' || d.head[f.key] == null)) miss.push(f.label);
  for (const f of lineFields) if ((f.required || DRAFT_REQUIRED.includes(f.key)) && !f.system && (d.line[f.key] === '' || d.line[f.key] == null)) miss.push(f.label);
  if (d.line.qtyKg !== '' && d.line.qtyKg != null && !(n(d.line.qtyKg) > 0)) miss.push('Số lượng > 0');
  return miss;
}

// Lập PO từ 1 dòng nháp. existing = PO đang mở cùng công ty + NCC + Số Ecount (để dán nhiều dòng của 1 chứng từ vào chung 1 PO)
export async function createFromDraft(d, { headFields, lineFields, type = 'PO', names }, user) {
  const line = { item: d.line.item, itemName: names.item(d.line.item), qtyKg: n(d.line.qtyKg), dueDate: d.line.dueDate || '', warehouse: d.line.warehouse || '', goodsStatus: d.line.goodsStatus || '', note: d.line.note || '' };
  for (const f of lineFields) if (!(f.key in line) && f.type !== 'formula' && !f.system && d.line[f.key] !== undefined) line[f.key] = d.line[f.key];
  if (d.oid) {
    await saveGridEdits(d.order, [{ level: 'newLine', value: line }], user);
    return d.oid;
  }
  const headVals = {};
  for (const f of headFields) if (f.type !== 'formula' && !f.system && d.head[f.key] !== undefined) headVals[f.key] = d.head[f.key];
  const sp = splitSecrets(headFields, lineFields, headVals, [line]);
  const data = {
    ...sp.head, ...(type === 'PO' ? autoPoStatus(sp.head) : {}), type, company: d.head.company, date: d.head.date || new Date().toISOString().slice(0, 10),
    partyCode: d.head.partyCode, partyName: names.party(d.head.partyCode), sales: String(d.head.sales || '').trim().toLowerCase(),
    refNo: String(d.head.refNo || '').trim(), tolerancePct: n(d.head.tolerancePct), note: String(d.head.note || '').trim(),
    lines: sp.lines, ...summarizeLines(sp.lines),
  };
  return createOrder(data, user, sp.secrets);
}
