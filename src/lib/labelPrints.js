// Nhật ký in nhãn pallet: mỗi lần bấm In ghi 1 bản ghi (ai, lúc nào, nhãn nào, lý do in lại).
// Dùng để đánh dấu "In lại lần k" trên nhãn và để kiểm tra khi cần.
import { collection, doc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { db } from '../firebase';

// Gõ nhanh số thứ tự nhãn: "3, 7, 12-14" → [3, 7, 12, 13, 14] (lọc trong 1..max)
export function parseLabelNos(text, max) {
  const out = new Set();
  for (const part of String(text || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    let a = Number(m[1]); let b = Number(m[2] || m[1]);
    if (a > b) [a, b] = [b, a];
    for (let i = Math.max(1, a); i <= Math.min(max, b); i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

// [3,7,12,13,14] → "3, 7, 12-14"
export function formatLabelNos(nos) {
  const s = [...nos].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i ? `${s[i]}-${s[j]}` : String(s[i]));
    i = j;
  }
  return parts.join(', ');
}

export async function loadLabelPrints(moveId) {
  const snap = await getDocs(query(collection(db, 'labelPrints'), where('moveId', '==', moveId)));
  return snap.docs.map((d) => d.data()).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export async function logLabelPrint(rec) {
  const id = `${rec.moveId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const data = { ...rec, id, at: new Date().toISOString() };
  await setDoc(doc(db, 'labelPrints', id), data);
  return data;
}

// Số lần đã in của từng nhãn (theo khóa dòng-pallet) với cùng bộ số liệu (sig).
// Phiếu đã xác nhận mà chưa có nhật ký (in trước khi có tính năng này): coi như đã in 1 lần.
export function printCounts(logs, sig, legacyPrinted) {
  const cnt = new Map();
  for (const r of logs || []) {
    if (sig && r.sig && r.sig !== sig) continue;
    for (const k of r.keys || []) cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  if (legacyPrinted && !(logs || []).some((r) => !sig || !r.sig || r.sig === sig)) return { cnt, base: 1 };
  return { cnt, base: 0 };
}
