import { guardArrival, hasKeeper, locWh, locOfWh } from './whGroups';
import { collection, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { enrichLine } from './dispatch';
import { splitConts } from './orders';
import { db } from '../firebase';
import { ST, firstStatus, noYard, nowISO, reserveCodes, vnDate } from './trips';
import { calcFreight, matchRate } from './freight';
import { fmtNum, normPlate } from './utils';
import { savePlateHistory } from './plates';
import { shareVehicle } from './jobs';
import { gateSync } from './gate';

// ============================================================================
// Vận tải theo chuyến: admin giao đơn vị vận tải trên đơn → điều phối chia xe thành chuyến (status 'planned')
// → tài xế đăng ký xe/CCCD → Đến kho (vào luồng bảo vệ / thủ kho) → Lấy hàng xong → Đến điểm giao
// → Giao xong (chụp phiếu) → điều phối nhập cước, chi hộ, bốc xếp, số HĐ → kế toán chốt.
// Tài xế chỉ xác nhận giao nhận; cước (kể cả xe nội bộ) do điều phối / kế toán nhập sau.
// ============================================================================
const num = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
export const tripKg = (t) => (t.lines || []).reduce((s, l) => s + num(l.plannedKg ?? num(l.payload) * 1000), 0);

// So khớp số xe không phân biệt khoảng trắng, dấu chấm, gạch (51C-123.45 = 51C12345)
export const plateKey = normPlate;

export const STEPS = {
  reg: 'Nhập số xe',
  arrive: 'Đến điểm nhận hàng',
  loaded: 'Nhận / lấy hàng xong',
  atDest: 'Đến điểm giao hàng',
  delivered: 'Hoàn thành (giao xong)',
};
export function nextStep(t) {
  if (t.source !== 'plan' || [ST.COMPLETED, ST.CANCELLED].includes(t.status)) return null;
  // Chỉ cần số xe (xe thuê ngoài không có trong danh mục, không cần CCCD)
  if (!t.plate) return 'reg';
  if (t.status === ST.PLANNED) return 'arrive';
  // Khách tự lấy: xe ra cổng / xuất xong là hoàn thành, không có bước giao hàng
  if (t.selfPickup && !noYard(t)) return null;
  // Lấy hàng ở kho có bảo vệ (Đức Hòa): thủ kho xuất xong là đã lấy hàng, tài xế không bấm
  // Bảo vệ kho nhận đã đăng ký xe (xe giao vào Đức Hòa): coi như đã lấy hàng, tài xế không phải bấm lại
  if (!t.driverLoadedAt && !(!noYard(t) && t.processDoneTime) && t.yard !== 'dest') return 'loaded';
  if (t.selfPickup) return null;
  if (!t.driverAtDestAt) return 'atDest';
  // Giao vào kho có bảo vệ: thủ kho xác nhận nhập xong là hoàn thành
  if (t.yard === 'dest' && t.deliveryCompleteTime) return null;
  return 'delivered';
}
// Bước chưa làm được vì còn chờ kho / bảo vệ
export function stepBlocked(t, step) {
  // Giao hàng vào kho có bảo vệ: bảo vệ xác nhận xe đến, thủ kho xác nhận hoàn thành
  if (t.destGuard) {
    const wh = t.destWarehouseName || t.destWarehouse;
    if (step === 'atDest') return `Đến ${wh}: trình thông tin cho bảo vệ, bảo vệ xác nhận xe đến`;
    if (step === 'delivered' && t.yard === 'dest') return t.status === ST.WAITING_GATE ? 'Chờ thủ kho gọi vào cửa' : 'Thủ kho xác nhận nhập xong (hoàn thành)';
  }
  if (noYard(t)) return '';
  // Lấy hàng ở kho có bảo vệ: bảo vệ xác nhận xe đến kho (tài xế không tự bấm), chỉ khi kho đã bật "Bảo vệ xác nhận xe đến"
  if (step === 'arrive') return t.guardArrival ? 'Đến kho: trình thông tin cho bảo vệ, bảo vệ xác nhận xe đã đến' : '';
  if (step === 'loaded' && t.status === ST.PROCESSING) return `Thủ kho đang xuất hàng${t.dock ? ` ở cửa ${t.dock}` : ''}`;
  if (step === 'loaded' && [ST.ARRIVED, ST.WAITING_GATE].includes(t.status)) return t.status === ST.ARRIVED ? 'Chờ bảo vệ cho xe vào cổng' : 'Chờ thủ kho gọi vào cửa';
  if ((step === 'atDest' || step === 'delivered') && t.status !== ST.WAITING_DELIVERY)
    return t.status === ST.WAITING_EXIT ? 'Chờ bảo vệ xác nhận ra cổng' : 'Chờ thủ kho xuất hàng xong';
  return '';
}

const hist = (t, user, action, status) => [...(t.history || []), { at: nowISO(), by: user.email, byName: user.name || user.email, action, ...(status ? { status } : {}) }];

// Thực hiện 1 bước của tài xế (điều phối vận tải làm thay được)
// Không cần ảnh phiếu giao: Admin tự hoàn thành (Grab, Lalamove…) và Khách tự lấy (khách nhận hàng là đã bàn giao).
// Xét cả loại đơn vị vận tải hiện tại trong danh mục (chuyến tạo trước khi đổi loại đơn vị không có cờ adminDone / selfPickup)
export const photoOptional = (t, carrierKind = '') => !!(t.adminDone || t.selfPickup || ['Admin tự hoàn thành', 'Khách tự lấy'].includes(t.carrierKind)
  || ['Admin tự hoàn thành', 'Khách tự lấy'].includes(carrierKind));

export async function doStep(t, step, user, data = {}, database = db) {
  const at = nowISO();
  let upd = {};
  if (step === 'reg') {
    upd = { plate: normPlate(data.plate), vehicleType: data.vehicleType || t.vehicleType || '', idCard: String(data.idCard || '').trim(),
      driverName: String(data.driverName || '').trim(), driverPhone: String(data.driverPhone || '').trim(), driverRegAt: at };
    if (!upd.plate) throw new Error('Nhập số xe.');
    if (t.plate && plateKey(t.plate) !== plateKey(upd.plate)) throw new Error(`Chuyến này điều phối đã chỉ định xe ${t.plate}.`);
    if (t.plate) upd.plate = t.plate; // gõ 51C12345 hay 51C-123.45 đều là xe đã chỉ định
    // Giữ thông tin điều phối đã nhập nếu tài xế để trống
    for (const k of ['idCard', 'driverName', 'driverPhone', 'vehicleType']) if (!upd[k]) upd[k] = t[k] || '';
    // Chuyến điều phối đã chỉ định lại xe: tài xế mới mở link / tài khoản bấm « Xác nhận nhận chuyến » (LE 15/12/2026)
    if (data.driverConfirm) upd.needDriverConfirm = false;
    // Xe 3PL ngoài (LE 17/12/2026): xe thuê ngoài thay đổi liên tục → ghi số xe / tài xế vào chuyến, không lưu danh mục xe, lịch sử số xe
    if (typeof data.adhoc3pl === 'boolean') upd.adhoc3pl = data.adhoc3pl;
  } else if (step === 'arrive') {
    // Kho có bảo vệ nhưng bảo vệ chưa dùng app: tài xế báo đến = xếp tài luôn (vào danh sách chờ vào cửa của thủ kho)
    const status = noYard(t) ? ST.WAITING_DELIVERY : firstStatus(t.hasGuard !== false && !!t.guardArrival);
    upd = { status, arrivalTime: at, arrivalDate: vnDate(at), driverArrivedAt: at, ...(status === ST.WAITING_GATE ? { gateConfirmTime: at } : {}) };
  } else if (step === 'loaded') {
    upd = { driverLoadedAt: at };
    // Không qua kho: lấy hàng xong là đi giao (khách tự lấy: xong luôn); chuyến cũ còn kẹt ở Chờ vào cửa cũng đi tiếp
    if (noYard(t)) upd = { ...upd, ...(t.selfPickup ? { status: ST.COMPLETED, deliveryCompleteTime: at } : t.status !== ST.WAITING_DELIVERY ? { status: ST.WAITING_DELIVERY } : {}) };
  }
  else if (step === 'atDest') upd = { driverAtDestAt: at };
  else if (step === 'delivered') {
    // Admin tự hoàn thành (Grab, Lalamove…): ảnh phiếu giao không bắt buộc
    // Điều phối / quản trị làm thay: không có ảnh thì nhập lý do (lưu noPhotoReason) là bỏ qua bước chụp ảnh
    // LE 15/12/2026: tài xế dùng app (link / tài khoản tài xế) bắt buộc chụp ảnh; điều phối / quản trị / kế toán làm thay
    // thì không cần ảnh, không cần lý do (ảnh biên bản tài xế gửi qua Zalo)
    const noPhoto = String(data.noPhotoReason || '').trim();
    data = { ...data, photos: data.photos || [] };
    if (!data.photos.length && !noPhoto && !data.proxy && !photoOptional(t, data.carrierKind)) throw new Error('Chụp ít nhất 1 ảnh phiếu giao hàng (có chữ ký khách).');
    for (const [i, img] of data.photos.entries()) {
      await setDoc(doc(database, 'tripPhotos', `${t.id}_${(t.photoCount || 0) + i + 1}`), { tripId: t.id, carrier: t.carrier || '', data: img, by: user.email, at });
    }
    upd = { status: ST.COMPLETED, deliveryCompleteTime: at, driverDeliveredAt: at, photoCount: (t.photoCount || 0) + data.photos.length,
      lines: t.lines.map((l) => ({ ...l, delivered: true, deliveredTime: l.deliveredTime || at })),
      ...(!data.photos?.length && noPhoto ? { noPhotoReason: noPhoto } : {}) };
    if (!data.photos?.length && noPhoto) data = { ...data, note: `không ảnh, lý do: ${noPhoto}${data.note ? ` · ${data.note}` : ''}` };
    else if (!data.photos?.length && data.proxy) data = { ...data, note: `điều phối hoàn thành thay, không ảnh${data.note ? ` · ${data.note}` : ''}` };
  }
  // 3PL làm bước: lịch sử chuyến ghi tên đơn vị (GHA), admin công ty không thấy tên / email 3PL
  const shown = user.as ? { email: user.as, name: user.as } : user;
  const label = step === 'reg' && data.driverConfirm ? `Tài xế xác nhận nhận chuyến (xe ${upd.plate})` : STEPS[step];
  await updateDoc(doc(database, 'trips', t.id), { ...upd, updatedAt: at, updatedBy: shown.email,
    history: hist(t, shown, label + (data.note ? `: ${data.note}` : ''), upd.status) });
  // Lịch sử số xe → tài xế: lần sau gõ số xe là tự hiện tài xế, CCCD
  // Job: xe / tài xế nhập 1 lần dùng cho mọi Shipment của Job
  if (step === 'reg' && t.jobTrips?.length > 1) await shareVehicle(t, { ...upd, by: shown.email }, database);
  // Danh bạ số xe cho QR chung ở cổng: có số xe thì tài xế mới lấy được mã QR; xong / hủy thì xóa
  await gateSync({ ...t, ...upd }, t.plate, database);
  if (step === 'reg' && !(upd.adhoc3pl ?? t.adhoc3pl)) await savePlateHistory({ carrier: t.carrier, plate: upd.plate, vehicleType: upd.vehicleType, driverName: upd.driverName, idCard: upd.idCard, driverPhone: upd.driverPhone }, database);
}

// ---------------------------------------------------------------------------
// Hủy chỉ định xe (LE 15/12/2026): điều phối vận tải / quản trị đổi xe khi tài xế đã nhận chuyến.
// Bỏ số xe + tài xế khỏi chuyến → link tài xế / tài khoản tài xế cũ không còn thấy chuyến, bảo vệ không còn thấy xe.
// Chỉ định lại xe mới → tài xế mới phải bấm « Xác nhận nhận chuyến » trước khi chạy (needDriverConfirm).
// Được hủy khi xe chưa lấy hàng: chờ xe đến / xe báo đến cổng (chưa vào bãi), hoặc chuyến cảng / kho không bảo vệ chưa lấy hàng.
// Xe đã vào bãi kho có bảo vệ (chờ cửa, đang xuất / nhập) thì không đổi xe được: dùng Hủy chuyến.
export const canUnassign = (t) => t.source === 'plan' && !!t.plate && !t.driverLoadedAt && !t.processDoneTime && t.yard !== 'dest'
  && (t.status === ST.PLANNED || (t.status === ST.ARRIVED && !noYard(t))
    || (noYard(t) && [ST.WAITING_GATE, ST.WAITING_DELIVERY].includes(t.status)));
// Đơn vị không có tài xế dùng link (khách tự lấy, admin tự hoàn thành): không cần tài xế xác nhận lại
const noDriverApp = (t) => !!(t.selfPickup || t.adminDone || ['Admin tự hoàn thành', 'Khách tự lấy'].includes(t.carrierKind));
export async function unassignVehicle(t, user, reason = '', database = db) {
  if (!canUnassign(t)) throw new Error(`Chuyến ${t.id} không hủy chỉ định xe được (xe đã vào kho / đã lấy hàng). Dùng Hủy chuyến.`);
  const at = nowISO();
  const was = [t.plate, t.driverName, t.idCard ? `CCCD ${t.idCard}` : '', t.driverPhone].filter(Boolean).join(' · ');
  const upd = { status: ST.PLANNED, plate: '', vehicleType: '', idCard: '', driverName: '', driverPhone: '', driverRegAt: null,
    driverArrivedAt: null, arrivalTime: null, arrivalDate: t.plannedDate || t.arrivalDate || null, gateConfirmTime: null,
    needDriverConfirm: !noDriverApp(t),
    plateLog: [...(t.plateLog || []), { plate: t.plate, driverName: t.driverName || '', idCard: t.idCard || '', driverPhone: t.driverPhone || '',
      status: t.status, at, by: user.email, reason: String(reason || '').trim() }] };
  await updateDoc(doc(database, 'trips', t.id), { ...upd, updatedAt: at, updatedBy: user.email,
    history: hist(t, user, `Hủy chỉ định xe ${was}${reason ? `: ${reason}` : ''}`, t.status !== ST.PLANNED ? ST.PLANNED : undefined) });
  // Bỏ chuyến khỏi danh bạ số xe ở cổng của xe cũ
  await gateSync({ ...t, ...upd }, t.plate, database);
}

// Điều phối / quản trị / kế toán hoàn thành chuyến thay tài xế (LE 15/12/2026): bỏ qua các bước còn lại, không cần ảnh, không cần lý do.
// Chỉ chuyến không qua bãi kho có bảo vệ (cảng, 3PL, kho không bảo vệ) hoặc xe đã ra cổng đang đi giao (Hauling canFinish).
export async function finishTrip(t, user, database = db) {
  const at = nowISO();
  const upd = { status: ST.COMPLETED, deliveryCompleteTime: at,
    lines: (t.lines || []).map((l) => ({ ...l, delivered: true, deliveredTime: l.deliveredTime || at })) };
  await updateDoc(doc(database, 'trips', t.id), { ...upd, updatedAt: at, updatedBy: user.email,
    history: hist(t, user, 'Điều phối hoàn thành chuyến thay tài xế (không cần ảnh)', ST.COMPLETED) });
  await gateSync({ ...t, ...upd }, t.plate, database);
}

// Cước gợi ý theo bảng giá cho 1 chuyến (lấy điểm giao của dòng đầu)
export function suggestFreight(t, rates) {
  const l = t.lines?.[0] || {};
  const m = { date: t.plannedDate || t.arrivalDate || '', carrier: t.carrier, warehouse: t.warehouse, pickup: t.pickup || '', partyCode: l.partyCode || '', shipCode: l.shipCode || '' };
  return calcFreight(matchRate(rates, m, t.vehicleType || ''), tripKg(t));
}
// Tổng chi phí: lấy tổng đã tính khi lưu (gồm % dầu, phụ thu, phí tự thêm); dữ liệu cũ cộng 4 khoản
export const costTotal = (c) => (c ? (c.total != null ? num(c.total) : num(c.freight) + num(c.chiHo) + num(c.bocXep) + num(c.other)) : 0);

// Chia số tấn của các dòng đơn thành nhiều chuyến theo tải trọng xe (xếp lần lượt từng dòng)
export function splitLoads(lines, loadsKg) {
  const left = lines.map((l) => ({ ...l, rest: num(l.kg) }));
  return loadsKg.map((cap) => {
    const out = []; let room = num(cap);
    for (const l of left) {
      if (room <= 0.5) break;
      const k = Math.min(l.rest, room);
      if (k > 0.5) { out.push({ ...l, kg: Math.round(k) }); l.rest -= k; room -= k; }
    }
    return out;
  });
}

// Tạo các chuyến đã chia (status 'planned')
export async function createPlannedTrips({ wh, carrier, trips }, user, action = 'Chia xe') {
  // Địa chỉ, người nhận, định vị điểm giao chép vào chuyến (tài xế mở link không đọc được danh mục)
  const [shipto, whs] = await Promise.all(['shipto', 'warehouses'].map((c) => getDocs(collection(db, c)).then((q) => q.docs.map((d) => d.data())).catch(() => [])));
  // Vị trí: chỉ đọc vị trí của kho xuất và kho nhận STO (không đọc cả danh mục)
  const locWhs = [...new Set([wh.code, ...trips.flatMap((t) => t.lines.filter((l) => l.toLocation).map((l) => String(l.partyCode || '').split(',')[0].trim()))].filter(Boolean).flatMap((c) => [c, locWh(c)]))].slice(0, 10);
  const locs = trips.some((t) => t.lines.some((l) => l.location || l.toLocation)) && locWhs.length
    ? await getDocs(query(collection(db, 'locations'), where('warehouse', 'in', locWhs))).then((q) => q.docs.map((d) => d.data())).catch(() => []) : [];
  trips = trips.map((t) => ({ ...t, lines: t.lines.map((l) => enrichLine(l, shipto, whs, locs)) }));
  const [first, ...rest] = await reserveCodes('GRP', trips.length);
  const gids = [first, ...rest];
  const sids = await reserveCodes('SP', trips.reduce((s, t) => s + t.lines.length, 0));
  const at = nowISO(); let k = 0;
  for (const [i, t] of trips.entries()) {
    const id = gids[i];
    // Vị trí lấy hàng (cảng SP-ITC, kho mua nội địa…): tài xế thấy vị trí + địa chỉ riêng của vị trí nếu có
    const locCodes = [...new Set(t.lines.flatMap((l) => String(l.location || '').split(',')).map((x) => x.trim()).filter(Boolean))];
    const locRec = locCodes.map((c) => locs.find((x) => locOfWh(x, wh.code) && x.code === c)).find((x) => x?.address || x?.mapLink);
    const trip = {
      source: 'plan', purpose: 'export', warehouse: wh.code, warehouseName: wh.name || '', warehouseAddress: wh.address || '', warehouseMap: wh.mapLink || '',
      ...(t.pickup ? { pickup: t.pickup.code, pickupName: t.pickup.name || '', pickupAddress: t.pickup.address || '', pickupMap: t.pickup.mapLink || '' } : {}), hasGuard: hasKeeper(wh.code), ...(guardArrival(wh.code) ? { guardArrival: true } : {}),
      ...(locCodes.length ? { pickupLocation: locCodes.join(', '), pickupLocAddress: locRec?.address || '', pickupLocMap: locRec?.mapLink || '' } : {}),
      carrier: carrier.code, carrierName: carrier.name || '', plate: normPlate(t.plate), vehicleType: t.vehicleType || '',
      idCard: (t.idCard || '').trim(), driverName: (t.driverName || '').trim(), driverPhone: (t.driverPhone || '').trim(),
      ...(t.adhoc3pl && t.plate ? { adhoc3pl: true } : {}),
      plannedDate: t.date, arrivalDate: t.date, arrivalTime: null, note: t.note || '',
      lines: t.lines.map((l) => ({ id: sids[k++], orderId: l.orderId, orderLine: l.no, item: l.item, itemName: l.itemName || '', partyCode: l.partyCode || '', partyName: l.partyName || '',
        shipCode: l.shipCode || '', address: l.address || '', contact: l.contact || '', ...(l.location ? { location: l.location } : {}), ...(l.toLocation ? { toLocation: l.toLocation } : {}), ...(l.contNo ? { contNo: String(l.contNo).toUpperCase() } : {}), contactPhone: l.contactPhone || '', mapLink: l.mapLink || '', plannedKg: l.kg, payload: Math.round(l.kg) / 1000, delivered: false, deliveredTime: null,
        // Nguồn của phần hàng (để biết dự kiến xuất / phân bổ / phiếu xuất nào đã giao vận tải)
        ...(l.planId ? { planId: l.planId } : {}), ...(l.allocId ? { allocId: l.allocId } : {}), ...(l.movementId ? { movementId: l.movementId } : {}) })),
      company: t.company || '', carrierKind: carrier.kind || '', selfPickup: carrier.kind === 'Khách tự lấy',
      ...(carrier.kind === 'Admin tự hoàn thành' ? { adminDone: true } : {}),
      ...destOf(t.lines, wh.code, whs),
      orderIds: [...new Set(t.lines.map((l) => l.orderId))],
      // Số cont (LE 15/12/2026: điều phối, tài xế thấy cont cần lấy)
      ...(splitConts(t.lines.map((l) => l.contNo)).length ? { contNo: splitConts(t.lines.map((l) => l.contNo)).join(', ') } : {}),
      // Trường bổ sung của biểu mẫu chuyến điều phối (+ Thêm trường)
      ...(t.extra || {}),
      status: ST.PLANNED, gateConfirmTime: null, dock: null, dockAssignTime: null, processDoneTime: null, gateExitTime: null, deliveryCompleteTime: null,
      createdBy: user.email, createdAt: at,
      history: [{ at, by: user.email, byName: user.name || user.email, action: `${action}: ${fmtT(t.lines.reduce((s, l) => s + l.kg, 0))} tấn`, status: ST.PLANNED }],
    };
    await setDoc(doc(db, 'trips', id), trip);
    if (trip.plate) await gateSync({ ...trip, id });
    if (trip.plate && !trip.adhoc3pl) await savePlateHistory({ carrier: carrier.code, plate: trip.plate, vehicleType: trip.vehicleType, payload: t.cap || '', driverName: trip.driverName, idCard: trip.idCard, driverPhone: trip.driverPhone });
    // 3PL chỉ GHA thấy: lưu riêng
    if (t.threepl) await setDoc(doc(db, 'tripPrivate', id), { tripId: id, carrier: carrier.code, threepl: t.threepl, threeplName: t.threeplName || '', by: user.email, at });
  }
  return gids;
}
// Điểm giao là kho có bảo vệ (STO về Kho Đức Hòa): bảo vệ, thủ kho kho nhận xác nhận đến / hoàn thành
function destOf(lines, fromWh, whs) {
  const codes = [...new Set(lines.map((l) => String(l.partyCode || '').split(',')[0].trim()).filter((c) => whs.some((w) => w.code === c)))];
  if (codes.length !== 1 || !hasKeeper(codes[0]) || locWh(codes[0]) === locWh(fromWh)) return {};
  return { destGuard: true, destWarehouse: codes[0], destWarehouseName: whs.find((w) => w.code === codes[0])?.name || '' };
}
const fmtT = (kg) => fmtNum(Math.round(kg) / 1000, 3);

// Nén ảnh chụp phiếu (JPEG, cạnh dài tối đa 1280px) để lưu thẳng vào Firestore (< ~700 KB)
export function compressImage(file, maxSide = 1280) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let side = maxSide; let q = 0.7; let out = '';
      for (let i = 0; i < 6; i++) {
        const k = Math.min(1, side / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        out = c.toDataURL('image/jpeg', q);
        if (out.length < 700000) break;
        side = Math.round(side * 0.8); q = Math.max(0.4, q - 0.1);
      }
      URL.revokeObjectURL(url);
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không đọc được ảnh.')); };
    img.src = url;
  });
}
