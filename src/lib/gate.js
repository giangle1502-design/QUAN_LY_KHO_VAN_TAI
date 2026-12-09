import { collection, deleteField, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { ST, nowISO } from './trips';
import { gateKey } from './qr';

// ============================================================================
// Danh bạ số xe cho trang QR chung ở cổng (/cong, không cần tài khoản):
// gatePlates/{số xe viết liền} = { plate, trips: { <mã chuyến>: { wh, whName, dest, destName, status } } }
// Chỉ ghi khi vận tải đã nhập số xe vào chuyến; chuyến hoàn thành / hủy thì xóa khỏi danh bạ.
// Trang /cong chỉ ĐỌC ĐÚNG 1 số xe tài xế gõ (không liệt kê được), không có tên / CCCD / SĐT.
// ============================================================================
const DONE = [ST.COMPLETED, ST.CANCELLED];

const entryOf = (t) => ({
  wh: t.warehouse || '', whName: t.pickupName || t.warehouseName || t.warehouse || '',
  dest: t.destWarehouse || '', destName: t.destWarehouseName || [...new Set((t.lines || []).map((l) => l.partyName || l.partyCode).filter(Boolean))].slice(0, 2).join(', '),
  purpose: t.purpose || '', status: t.status || '', at: nowISO(),
});

// Ghi / xóa chuyến trong danh bạ theo trạng thái mới nhất (t: chuyến đầy đủ sau khi lưu). Không chặn thao tác chính nếu lỗi.
export async function gateSync(t, prevPlate = '', database = db) {
  try {
    const pk = gateKey(t.plate);
    const old = gateKey(prevPlate);
    if (old && old !== pk) await setDoc(doc(database, 'gatePlates', old), { trips: { [t.id]: deleteField() }, updatedAt: nowISO() }, { merge: true });
    if (!pk) return;
    const live = !DONE.includes(t.status);
    await setDoc(doc(database, 'gatePlates', pk), { plate: pk, trips: { [t.id]: live ? entryOf(t) : deleteField() }, updatedAt: nowISO() }, { merge: true });
  } catch { /* danh bạ cổng chỉ là phụ: trang bảo vệ tự bổ sung lại */ }
}

// Đọc số xe cho trang /cong (REST, không đăng nhập)
export async function gateLookup(plate) {
  const pk = gateKey(plate);
  const env = import.meta.env;
  const url = `https://firestore.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/gatePlates/${pk}?key=${env.VITE_FIREBASE_API_KEY}`;
  const r = await fetch(url);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error('Không kiểm tra được số xe (mạng yếu?). Thử lại.');
  const j = await r.json();
  const m = j.fields?.trips?.mapValue?.fields || {};
  const s = (f, k) => f[k]?.stringValue || '';
  return Object.entries(m).map(([id, v]) => { const f = v.mapValue?.fields || {}; return { id, wh: s(f, 'wh'), whName: s(f, 'whName'), dest: s(f, 'dest'), destName: s(f, 'destName'), purpose: s(f, 'purpose'), status: s(f, 'status') }; })
    .filter((x) => !DONE.includes(x.status));
}

// Tích « Có bảo vệ & thủ kho » / « Bảo vệ xác nhận xe đến » ở Kho chung: áp luôn cho chuyến CHƯA làm bước đó
// (trước đây chỉ áp cho chuyến tạo sau khi tích, nên chuyến đang chạy vẫn để tài xế tự xác nhận).
export async function applyGuardToTrips(group, user) {
  const members = new Set([group.code, ...(group.members || [])]);
  const guarded = group.hasGuard === true;
  const arrival = guarded && group.guardArrival === true;
  const snap = await getDocs(query(collection(db, 'trips'), where('status', 'in', [ST.PLANNED, ST.ARRIVED, ST.WAITING_GATE, ST.WAITING_DELIVERY])));
  let n = 0;
  for (const d of snap.docs) {
    const t = { id: d.id, ...d.data() };
    if (t.source !== 'plan') continue;
    const upd = {};
    // Lấy hàng ở kho này: chưa báo đến thì theo cài đặt mới
    if (members.has(t.warehouse) && !t.pickup && t.status === ST.PLANNED) {
      if ((t.hasGuard !== false) !== guarded) upd.hasGuard = guarded;
      if (!!t.guardArrival !== arrival) upd.guardArrival = arrival;
    }
    // Giao vào kho này (STO, hàng về) từ kho khác: chưa báo đến điểm giao thì qua bảo vệ
    const into = [...new Set((t.lines || []).map((l) => String(l.partyCode || '').split(',')[0].trim()).filter((c) => members.has(c)))];
    if (guarded && into.length === 1 && !members.has(t.warehouse) && !t.destGuard && !t.driverAtDestAt) {
      Object.assign(upd, { destGuard: true, destWarehouse: into[0], destWarehouseName: group.name || into[0] });
    }
    if (!Object.keys(upd).length) continue;
    const at = nowISO();
    await updateDoc(d.ref, { ...upd, updatedAt: at, updatedBy: user.email,
      history: [...(t.history || []), { at, by: user.email, byName: user.name || user.email, action: `Áp cài đặt bảo vệ của Kho chung ${group.code}` }] });
    n += 1;
  }
  return n;
}

// Trang bảo vệ / vận tải đang mở: bổ sung vào danh bạ các chuyến có số xe (chuyến cũ, chuyến sửa xe ở chỗ khác)
const seen = new Set();
export function gateBackfill(trips) {
  for (const t of trips || []) {
    const k = `${t.id}|${t.status}|${gateKey(t.plate)}`;
    if (!t.plate || seen.has(k)) continue;
    seen.add(k);
    gateSync(t);
  }
}
