import { addDoc, collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { db } from '../firebase';

// Thông báo trong app (collection hrNotices): hiện ở đầu trang của người nhận đến khi bấm "Đã xem".
export async function notify(to, { title, body = '', link = '' }, profile) {
  const list = [...new Set((Array.isArray(to) ? to : [to]).filter((x) => x && x !== profile.email))];
  await Promise.all(list.map((em) => addDoc(collection(db, 'hrNotices'), {
    to: em, title, body, link, read: false, from: profile.email, fromName: profile.name || '', createdAt: serverTimestamp(),
  })));
}
export function useNotices(email) {
  const [list, setList] = useState([]);
  useEffect(() => {
    if (!email) return undefined;
    return onSnapshot(query(collection(db, 'hrNotices'), where('to', '==', email)), (s) => {
      setList(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)));
    }, () => setList([]));
  }, [email]);
  return list;
}
export const markRead = (id) => updateDoc(doc(db, 'hrNotices', id), { read: true, readAt: serverTimestamp() });
