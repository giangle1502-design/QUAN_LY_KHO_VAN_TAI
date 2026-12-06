import { arrayUnion, collection, deleteDoc, doc, getCountFromServer, getDoc, getDocs, increment, limit, orderBy, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';

// Ảnh phiếu giao hàng (tripPhotos) chỉ lưu có hạn (mặc định 2 tháng = 60 ngày) cho nhẹ Firestore (gói Spark miễn phí, không có
// Cloud Functions / lịch chạy nền) → việc nhắc và xóa chạy trên trình duyệt của quản trị khi mở app:
//  1. Ảnh sắp hết hạn (quá keepDays − warnDays ngày): hiện băng nhắc + nút "Tải về (zip)" (ảnh xếp theo ngày / chuyến).
//  2. Ảnh quá hạn (quá keepDays ngày) VÀ đã được nhắc cho quản trị từ ≥ warnDays ngày trước (settings.general.photoWarnLog): tự xóa,
//     chuyến ghi lại photosPurgedAt / photosPurgedCount + lịch sử "Tự xóa ảnh phiếu giao".
// Tiết kiệm lượt đọc: đếm bằng truy vấn đếm (1 lượt đọc / 1000 ảnh), mỗi quản trị chỉ kiểm tra 1 lần / ngày (lưu trên trình duyệt).
export const DEFAULT_KEEP_DAYS = 60;
export const DEFAULT_WARN_DAYS = 7;
const DAY = 86400000;

export function retentionOf(settings = {}) {
  const keep = Math.max(7, Number(settings.photoKeepDays) || DEFAULT_KEEP_DAYS);
  const warn = Math.min(keep - 1, Math.max(1, Number(settings.photoWarnDays) || DEFAULT_WARN_DAYS));
  return { keep, warn, auto: settings.photoAutoDelete !== false };
}

// Mốc thời gian (ISO): ảnh chụp trước warnBefore là sắp hết hạn, trước deleteBefore là quá hạn
export function cutoffs(settings, now = Date.now()) {
  const { keep, warn } = retentionOf(settings);
  return { warnBefore: new Date(now - (keep - warn) * DAY).toISOString(), deleteBefore: new Date(now - keep * DAY).toISOString() };
}

const photosBefore = (iso) => query(collection(db, 'tripPhotos'), where('at', '<', iso));

export async function countBefore(iso) {
  return (await getCountFromServer(photosBefore(iso))).data().count;
}

// Nhật ký nhắc: settings.general.photoWarnLog = { 'YYYY-MM-DD': warnBefore } — ngày nào quản trị được nhắc, đến mốc ảnh nào.
// Chỉ tự xóa ảnh đã được nhắc từ ít nhất `warn` ngày trước → luôn có đủ thời gian tải về, kể cả khi mấy ngày không ai mở app.
export function warnedLimit(settings, now = Date.now()) {
  const { warn } = retentionOf(settings);
  const edge = new Date(now - warn * DAY).toISOString().slice(0, 10);
  const olds = Object.entries(settings.photoWarnLog || {}).filter(([d]) => d <= edge).map(([, c]) => c).sort();
  return olds.pop() || '';
}

export async function markWarned(settings, warnBefore, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const log = { ...(settings.photoWarnLog || {}) };
  if (log[day] && log[day] >= warnBefore) return;
  log[day] = warnBefore;
  // Gọn: bỏ mục cũ hơn 90 ngày (giữ 1 mục cũ nhất còn cần cho warnedLimit)
  const keepFrom = new Date(now - 90 * DAY).toISOString().slice(0, 10);
  const days = Object.keys(log).sort();
  for (const d of days.slice(0, -1)) if (d < keepFrom) delete log[d];
  const ref = doc(db, 'settings', 'general');
  try { await updateDoc(ref, { photoWarnLog: log }); } catch { await setDoc(ref, { photoWarnLog: log }, { merge: true }); }
}

// Tải ảnh (from ≤ at < to) về 1 file zip: <ngày>/<số chuyến>_<số xe>_<n>.jpg + danh-sach.csv
export async function downloadZip({ from = '', to, onProgress } = {}) {
  const conds = [where('at', '<', to)];
  if (from) conds.push(where('at', '>=', from));
  const snap = await getDocs(query(collection(db, 'tripPhotos'), ...conds, orderBy('at')));
  if (snap.empty) return 0;
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const trips = {};
  const ids = [...new Set(snap.docs.map((d) => d.data().tripId).filter(Boolean))];
  for (const [i, id] of ids.entries()) {
    onProgress?.(`Đọc chuyến ${i + 1}/${ids.length}…`);
    try { const t = await getDoc(doc(db, 'trips', id)); trips[id] = t.exists() ? t.data() : {}; } catch { trips[id] = {}; }
  }
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '');
  const rows = [['Ngày chụp', 'Số chuyến', 'Số đơn', 'Số xe', 'Đơn vị vận tải', 'Khách hàng', 'Tệp ảnh']];
  for (const d of snap.docs) {
    const p = d.data();
    const t = trips[p.tripId] || {};
    const day = String(p.at || '').slice(0, 10) || 'khong-ngay';
    const m = /^data:image\/(\w+);base64,(.*)$/s.exec(p.data || '');
    if (!m) continue;
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const file = `${day}/${safe(p.tripId || d.id)}${t.plate ? '_' + safe(t.plate) : ''}_${d.id.split('_').pop()}.${ext}`;
    zip.file(file, m[2], { base64: true });
    rows.push([day, p.tripId || '', (t.orderIds || []).join(' '), t.plate || '', t.carrierName || t.carrier || '', [...new Set((t.lines || []).map((l) => l.partyName).filter(Boolean))].join('; '), file]);
  }
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  zip.file('danh-sach.csv', csv);
  onProgress?.('Đang nén…');
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `anh-phieu-giao_${(from || String(snap.docs[0].data().at || '')).slice(0, 10)}_den_${to.slice(0, 10)}.zip`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return snap.size;
}

// Xóa ảnh chụp trước `before`; chuyến giữ lại ghi chú đã xóa bao nhiêu ảnh, lúc nào, ai/tự động
export async function purgeBefore(before, user, { auto = false, max = 300 } = {}) {
  const snap = await getDocs(query(photosBefore(before), orderBy('at'), limit(max)));
  const byTrip = {};
  for (const d of snap.docs) {
    await deleteDoc(d.ref);
    const id = d.data().tripId || d.id.replace(/_\d+$/, '');
    byTrip[id] = (byTrip[id] || 0) + 1;
  }
  const at = new Date().toISOString();
  const who = auto ? 'Tự động' : user.name || user.email;
  for (const [id, n] of Object.entries(byTrip)) {
    try {
      await updateDoc(doc(db, 'trips', id), { photosPurgedAt: at, photosPurgedCount: increment(n), updatedAt: at, updatedBy: user.email,
        history: arrayUnion({ at, by: user.email, byName: who, action: `${auto ? 'Tự xóa' : 'Xóa'} ${n} ảnh phiếu giao (hết thời hạn lưu)` }) });
    } catch { /* chuyến đã xóa: bỏ qua */ }
  }
  if (snap.size) await setDoc(doc(db, 'settings', 'general'), { photoLastPurge: at, photoLastPurgeCount: snap.size, photoLastPurgeBy: who }, { merge: true });
  return { photos: snap.size, trips: Object.keys(byTrip).length, more: snap.size === max };
}
