import { addDoc, collection, doc, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';

// Đơn nghỉ: HR / Giám đốc / Phó GĐ / Admin xem tất cả; người khác chỉ thấy đơn của mình hoặc đơn mình được giao duyệt
export function leaveQuery(email, can) {
  if (can('viewAllLeave')) return collection(db, 'leaveRequests');
  return query(collection(db, 'leaveRequests'), where('watchers', 'array-contains', email));
}

export async function addRecord(coll, data, profile) {
  const ref = await addDoc(collection(db, coll), {
    ...data, createdAt: serverTimestamp(), createdBy: profile.email, updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
  return ref.id;
}
export const patchRecord = (coll, id, data, profile) =>
  updateDoc(doc(db, coll, id), { ...data, updatedAt: serverTimestamp(), updatedBy: profile.email });

export async function audit(action, target, detail, profile) {
  try {
    await addDoc(collection(db, 'hrAuditLogs'), { by: profile.email, byName: profile.name, action, target, detail: detail || '', at: serverTimestamp() });
  } catch (e) { console.warn('audit', e.message); }
}
