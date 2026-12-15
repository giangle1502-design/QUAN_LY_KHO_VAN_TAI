import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { catalogByKey } from '../catalogs';
import { fmtClock, fmtDayMonth, vnParts } from './utils';

// ============================================================================
// Luồng xe (giống app QLVT): Xe đến kho → Chờ vào cửa → Đang xuất/nhập → Chờ ra cổng
// → Chờ giao hàng → Hoàn thành.
//  • Kho không có bảo vệ: bỏ bước Xe đến kho (vào thẳng Chờ vào cửa) và Chờ ra cổng.
//  • Xe nhập hàng: hoàn thành khi ra cổng (không có bước giao hàng cho khách).
// Mỗi chuyến xe (GRP) là 1 document trong `trips`, các khách/lô (SP) nằm trong `lines`.
// ============================================================================

export const ST = {
  PLANNED: 'planned',
  ARRIVED: 'arrived',
  WAITING_GATE: 'waiting_gate',
  PROCESSING: 'processing',
  WAITING_EXIT: 'waiting_exit',
  WAITING_DELIVERY: 'waiting_delivery',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
};

export const STAGES = [ST.PLANNED, ST.ARRIVED, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT, ST.WAITING_DELIVERY, ST.COMPLETED];

export const STATUS_META = {
  [ST.PLANNED]: { label: 'Đã giao vận tải, chờ xe đến', tone: '' },
  [ST.ARRIVED]: { label: 'Xe đến kho', tone: '' },
  [ST.WAITING_GATE]: { label: 'Chờ vào cửa', tone: 'amber' },
  [ST.PROCESSING]: { label: 'Đang xuất/nhập', tone: 'blue' },
  [ST.WAITING_EXIT]: { label: 'Chờ ra cổng', tone: 'purple' },
  [ST.WAITING_DELIVERY]: { label: 'Đang giao hàng', tone: 'teal' },
  [ST.COMPLETED]: { label: 'Hoàn thành', tone: 'green' },
  [ST.CANCELLED]: { label: 'Đã hủy', tone: 'red' },
};
export const ACTIVE = [ST.ARRIVED, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT, ST.WAITING_DELIVERY];

export const PURPOSES = [['export', 'Lấy hàng (xuất kho)'], ['import', 'Nhập hàng (vào kho)']];
export const purposeLabel = (p) => (p === 'import' ? 'Nhập hàng' : 'Lấy hàng');

// Các bước chuyến xe sẽ đi qua (để vẽ thanh tiến trình)
// Kho không có bảo vệ (= không có thủ kho) hoặc lấy hàng ở cảng / điểm nhận ngoài: chuyến theo kế hoạch không qua cổng, cửa, thủ kho
export const noYard = (t) => t.source === 'plan' && (t.hasGuard === false || !!t.pickup);

// Xe giao hàng VÀO kho có bảo vệ (VD lấy ở cảng / kho khác về Kho Đức Hòa): tài xế xác nhận điểm nhận,
// bảo vệ kho nhận xác nhận xe đến (= đến điểm giao), thủ kho xác nhận nhập xong (= hoàn thành), bảo vệ cho ra cổng.
// trip.destGuard / destWarehouse ghi khi tạo chuyến; trip.yard = 'dest' khi xe đã vào bãi kho nhận.
// LE 15/12/2026: vận tải nhập số xe là xe hiện ngay ở tab Đăng ký xe của bảo vệ kho nhận (lấy ở cảng / kho không bảo vệ),
// tài xế không cần bấm bước nào trước
export const destPhase = (t) => !!t.destGuard && (t.yard === 'dest' || t.status === ST.WAITING_DELIVERY || (t.status === ST.PLANNED && !!t.plate && noYard(t)));
// Kho nơi xe đang / sắp ở bãi (để bảo vệ, thủ kho kho đó thấy)
export const yardWh = (t) => (destPhase(t) ? t.destWarehouse : t.warehouse);
// Chuyến đang cần bảo vệ / thủ kho của kho xử lý
export function inYard(t) {
  if (t.yard === 'dest') return !!t.destGuard && [ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT].includes(t.status);
  if (t.destGuard && !t.driverAtDestAt && (t.status === ST.WAITING_DELIVERY || (t.status === ST.PLANNED && noYard(t))))
    return !!t.plate && (noYard(t) || !!(t.driverLoadedAt || t.processDoneTime));
  return !!t.hasGuard && !noYard(t) && [ST.PLANNED, ST.ARRIVED, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT].includes(t.status);
}
// Xe đang chờ bảo vệ xác nhận vào (tab Xe chờ vào kho)
export const waitingIn = (t) => inYard(t) && t.yard !== 'dest' && [ST.PLANNED, ST.ARRIVED, ST.WAITING_DELIVERY].includes(t.status) && (t.status !== ST.PLANNED || !!t.plate);
// Thủ kho đang làm hàng nhập (xe giao vào kho)
export const isUnloading = (t) => t.yard === 'dest' || t.purpose === 'import';

export function stagesOf(trip) {
  if (trip.destGuard) return [ST.PLANNED, ST.WAITING_DELIVERY, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT, ST.COMPLETED];
  const skipYard = noYard(trip);
  return STAGES.filter((s) => {
    if (skipYard && [ST.ARRIVED, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT].includes(s)) return false;
    if (s === ST.PLANNED && trip.source !== 'plan') return false;
    if (!trip.hasGuard && (s === ST.ARRIVED || s === ST.WAITING_EXIT)) return false;
    if ((trip.purpose === 'import' || trip.selfPickup) && s === ST.WAITING_DELIVERY) return false;
    return true;
  });
}
export const firstStatus = (hasGuard) => (hasGuard ? ST.ARRIVED : ST.WAITING_GATE);
// Xe nhập hàng, khách tự lấy: ra cổng là hoàn thành (không có bước giao hàng)
const afterExit = (trip) => (trip.purpose === 'import' || trip.selfPickup || trip.yard === 'dest' ? ST.COMPLETED : ST.WAITING_DELIVERY);
export const afterProcess = (trip) => (trip.hasGuard || trip.yard === 'dest' ? ST.WAITING_EXIT : afterExit(trip));
export { afterExit };

export const nowISO = () => new Date().toISOString();
export function fmtTime(iso) {
  if (!iso) return '—';
  // Ngày/tháng giờ:phút theo cài đặt hiển thị của người dùng
  const p = vnParts(iso);
  return p ? `${fmtDayMonth(p.ymd)} ${fmtClock(p.h, p.mi)}` : '—';
}
export function vnDate(iso) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(iso ? new Date(iso) : new Date());
}
export function minutesBetween(a, b) {
  if (!a || !b) return null;
  return Math.round((Date.parse(b) - Date.parse(a)) / 60000);
}
export function fmtDuration(min) {
  if (min == null) return '';
  if (min < 60) return `${min} phút`;
  return `${Math.floor(min / 60)} giờ ${min % 60} phút`;
}

// Cấp nhiều mã liên tiếp theo Quy tắc mã tự sinh (codeRules/{code}) trong 1 giao dịch
export async function reserveCodes(code, count = 1) {
  const ref = doc(db, 'codeRules', code);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const seed = catalogByKey('codeRules').seed.find((s) => s.code === code);
    const rule = snap.exists() ? snap.data() : seed;
    if (!rule) throw new Error(`Chưa có quy tắc mã ${code}.`);
    const start = Number(rule.next) || 1;
    const digits = Number(rule.digits) || 5;
    const prefix = rule.prefix ?? code;
    const next = start + count;
    if (snap.exists()) tx.update(ref, { next });
    else tx.set(ref, { ...seed, next });
    return Array.from({ length: count }, (_, i) => `${prefix}${String(start + i).padStart(digits, '0')}`);
  });
}

// Số cont của 1 hay nhiều chuyến (cùng xe): trip.contNo + lines[].contNo, không trùng, chữ hoa
// (LE 15/12/2026: bảo vệ, thủ kho cần thấy số cont bên cạnh số xe)
export const tripContList = (trips) => [...new Set([].concat(trips || []).flatMap((t) => [t?.contNo, ...(t?.lines || []).map((l) => l.contNo)])
  .flatMap((x) => String(x || '').split(/[,;\n]+/)).map((x) => x.trim().toUpperCase()).filter(Boolean))];

export function matchesTrip(t, q) {
  if (!q) return true;
  const hay = [t.id, t.plate, ...tripContList(t), t.driverName, t.idCard, t.carrierName, t.warehouse, t.dock,
    ...(t.lines || []).flatMap((l) => [l.id, l.partyCode, l.partyName, l.shipCode])].join(' ').toLowerCase();
  return hay.includes(q.toLowerCase());
}
