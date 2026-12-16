import { collection, doc, getDocs, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';

// Đính kèm chứng từ (hình ảnh, PDF) lưu thẳng trong Firestore — không cần Firebase Storage (gói trả phí).
// Mỗi file: hrFiles/{id} (thông tin) + hrFiles/{id}/parts/{n} (dữ liệu chia nhỏ ~700 KB / phần).
export const MAX_MB = 10;
const PART = 700000;
const toB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
// Ảnh chụp điện thoại thường 3–8 MB → thu nhỏ cạnh dài 1800px, JPEG 82% (~200–500 KB) vẫn đọc rõ chữ
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type) || file.size < 400000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return out && out.size < file.size ? new File([out], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}
export async function uploadFile(file0, profile, ref = {}) {
  const file = await shrinkImage(file0);
  if (file.size > MAX_MB * 1048576) throw new Error(`${file0.name}: quá ${MAX_MB} MB.`);
  const b64 = await toB64(file);
  const parts = Math.ceil(b64.length / PART) || 1;
  const fref = doc(collection(db, 'hrFiles'));
  // Tối đa 12 phần mỗi lần ghi
  const meta = { name: file.name, type: file.type || 'application/octet-stream', size: file.size, parts, ownerEmail: profile.email, ownerName: profile.name || '', ...ref, createdAt: serverTimestamp() };
  let b = writeBatch(db); b.set(fref, meta); let n = 1;
  for (let i = 0; i < parts; i++) {
    b.set(doc(db, 'hrFiles', fref.id, 'parts', String(i)), { i, d: b64.slice(i * PART, (i + 1) * PART) });
    if (++n >= 12) { await b.commit(); b = writeBatch(db); n = 0; }
  }
  if (n) await b.commit();
  return { id: fref.id, name: file.name, type: meta.type, size: file.size };
}
export async function openFile(att) {
  const w = window.open('', '_blank'); // mở ngay trong lúc bấm để không bị chặn pop-up (iPhone)
  if (w) w.document.write('<p style="font:14px sans-serif;padding:20px">Đang tải ' + att.name.replace(/</g, '') + '…</p>');
  try {
    const s = await getDocs(collection(db, 'hrFiles', att.id, 'parts'));
    const b64 = s.docs.map((d) => d.data()).sort((a, b) => a.i - b.i).map((x) => x.d).join('');
    const bin = atob(b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u8], { type: att.type }));
    if (w) w.location.href = url; else window.location.href = url;
  } catch (e) { if (w) w.close(); window.alert('Không mở được file: ' + e.message); }
}
export const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
