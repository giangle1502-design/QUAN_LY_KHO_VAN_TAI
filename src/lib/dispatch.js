import { locOfWh } from './whGroups';
import { OPEN_STATUSES, isLegalSO, leftKg, lineDue, lineShip, lineTo, lineWh, splitConts } from './orders';
import { OPEN_PLAN } from './shipPlans';
import { normPlate } from './utils';

// ============================================================================
// 4 loại đơn vị vận tải (danh mục Đơn vị vận tải → Loại):
//  • Nội bộ: nhóm xe nội bộ (VD nhóm xe Sơn, Hậu, Quân). Admin giao chuyến cho nhóm, tài xế của nhóm tự nhận chuyến.
//  • GHA: xe nhà GHA (có sẵn số xe, tài xế) + thuê 3PL. GHA chỉ định 3PL cho từng chuyến, 3PL nhập xe / tài xế,
//    xác nhận các bước, nhập cước 3PL ↔ GHA (lưu riêng, admin khách không thấy). Cước GHA ↔ VAP/PLA/DAM do GHA nhập.
//  • Thuê ngoài (dịch vụ vận tải: Quang Lộc, Quang Khải, Lê Phát…): tự nhập số xe, tài xế, chụp ảnh khi hoàn thành, nhập cước.
//  • Khách tự lấy: admin nhập số xe, tài xế; chuyến hoàn thành khi xe lấy hàng xong ra về (không có bước giao hàng).
//  • Admin tự hoàn thành (Grab, Lalamove, xe gọi lẻ…): không có link tài xế; quản trị / điều phối tự nhập xe và bấm mọi bước,
//    ảnh phiếu giao không bắt buộc.
// Làm thay tài xế: quản trị / điều phối vận tải làm thay được mọi đơn vị, TRỪ nhóm xe nội bộ (tài xế nội bộ tự xác nhận).
// Danh mục Xe chỉ dùng cho xe nội bộ và xe nhà GHA; xe thuê ngoài gõ số xe tự do.
// ============================================================================
export const KIND = { internal: 'Nội bộ', gha: 'GHA', service: 'Thuê ngoài', self: 'Khách tự lấy', admin: 'Admin tự hoàn thành' };
export const KIND_LABEL = {
  [KIND.internal]: 'Nhóm xe nội bộ (tài xế tự nhận chuyến)',
  [KIND.gha]: 'GHA',
  [KIND.service]: 'Dịch vụ vận tải (tự nhập xe, tài xế, cước)',
  [KIND.self]: 'Khách tự lấy hàng',
  [KIND.admin]: 'Admin tự hoàn thành (Grab, Lalamove…)',
};
// GHA: loại GHA, hoặc tích 'Được dùng 3PL', hoặc mã GHA (danh mục cũ chưa chọn loại)
export const isGHA = (c) => !!c && (c.kind === KIND.gha || c.uses3PL === true || String(c.code || '').toUpperCase() === 'GHA');
export const isSelfPickup = (c) => !!c && c.kind === KIND.self;
export const isInternal = (c) => !!c && c.kind === KIND.internal;
// Admin tự hoàn thành: đơn vị (danh mục) hoặc chuyến (carrierKind / adminDone ghi lúc tạo chuyến)
export const isAdminDone = (c) => !!c && (c.kind === KIND.admin || c.carrierKind === KIND.admin || c.adminDone === true);
// Điều phối (quản trị, điều phối vận tải, 3PL) được làm thay bước tài xế: mọi đơn vị trừ nhóm xe nội bộ
export const canProxySteps = (c) => !isInternal(c);
// Danh mục Xe: mọi đơn vị vận tải tự khai trước xe thường chạy (xe 3PL / thuê thỉnh thoảng thì gõ khi cần, lưu lịch sử)
export const usesVehicleList = (c) => !!c;
// Họ tên + CCCD tài xế: mọi loại vận tải đều nhập được (không bắt buộc), lưu lịch sử số xe → tài xế
export const needsDriverId = (c) => !!c;
// Bắt buộc họ tên tài xế trước khi chạy: chỉ nhóm xe nội bộ / xe nhà GHA
export const requiresDriverName = (c, via3pl = false) => (isInternal(c) || isGHA(c)) && !via3pl;
// Link tài xế của từng đơn vị vận tải (gửi nhóm Zalo; tài xế mở là dùng, không cần tài khoản)
export const driverLink = (code, token) => `${window.location.origin}/tx/${encodeURIComponent(code)}/${token}`;
export const newLinkToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
// Vận tải không hiểu ký hiệu kho: hiện tên kho đầy đủ (+ địa chỉ kho) thay cho mã
export const whOf = (code, whs = []) => whs.find((w) => w.code === code);
export const whText = (code, whs = []) => { const w = whOf(code, whs); return w?.name ? `${w.name} (${code})` : code || ''; };
// Nơi giao của 1 dòng chuyến: khách (tên + địa chỉ giao) hoặc kho nhận của STO (tên kho + địa chỉ kho)
export function placeOf(l, whs = []) {
  const ws = String(l.partyCode || '').split(',').map((x) => whOf(x.trim(), whs)).filter(Boolean);
  if (ws.length) return { sto: true, name: `Kho ${ws.map((w) => w.name || w.code).join(', ')}`, address: l.address || ws.map((w) => w.address).filter(Boolean).join('; ') };
  return { sto: false, name: `${l.partyCode ? `${l.partyCode} – ` : ''}${l.partyName || ''}`, short: l.partyName || l.partyCode, address: l.address || '' };
}
// Chỉ đường cho tài xế: ưu tiên định vị đã ghim (link Google Maps / tọa độ), không có thì theo địa chỉ
export function navUrl({ mapLink = '', address = '' } = {}) {
  const m = String(mapLink).trim();
  if (/^https?:\/\//i.test(m)) return m;
  const ll = m.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  const dest = ll ? `${ll[1]},${ll[2]}` : m || address;
  return dest ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}` : '';
}
// Chép thông tin điểm giao vào dòng chuyến (địa chỉ, người nhận, điện thoại, định vị) để tài xế mở link
// (không đăng nhập, không đọc được danh mục) vẫn thấy. Dòng STO: lấy địa chỉ kho nhận.
export function enrichLine(l, shipto = [], whs = [], locs = []) {
  const s = l.shipCode ? shipto.find((x) => x.shipCode === l.shipCode) : null;
  const w = !s && l.partyCode ? whs.find((x) => x.code === String(l.partyCode).split(',')[0].trim()) : null;
  // Kho nhận STO: vị trí nhận ở nơi riêng (cảng, kho mua nội địa) có địa chỉ / định vị riêng thì lấy của vị trí
  const loc = w && l.toLocation ? locs.find((x) => locOfWh(x, w.code) && x.code === l.toLocation) : null;
  const src = s ? { address: s.address, contact: s.contact, contactPhone: s.phone, mapLink: s.mapLink }
    : w ? { address: loc?.address || w.address, contact: w.manager, contactPhone: w.phone, mapLink: loc?.mapLink || w.mapLink } : {};
  const out = { ...l };
  for (const [k, v] of Object.entries(src)) if (v && !out[k]) out[k] = v;
  return out;
}
export const kindText = (c) => (isGHA(c) ? 'GHA' : isSelfPickup(c) ? 'Khách tự lấy' : isInternal(c) ? 'Nội bộ' : isAdminDone(c) ? 'Admin tự hoàn thành' : 'Dịch vụ');

const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);

// Phần đã giao vận tải (đã có chuyến, trừ chuyến hủy) theo nguồn
export function coverage(trips) {
  const byPlan = new Map(); const byAlloc = new Map(); const byMove = new Map(); const byLine = new Map();
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  for (const t of trips) {
    if (t.status === 'cancelled') continue;
    for (const l of t.lines || []) {
      const kg = n(l.plannedKg);
      if (l.planId) add(byPlan, `${l.planId}#${l.orderLine}#${l.shipCode || ''}`, kg);
      if (l.allocId) add(byAlloc, l.allocId, kg);
      if (l.movementId) add(byMove, `${l.movementId}#${l.orderLine}`, kg);
      // Phiếu xuất đã trừ số còn phải giao của đơn → không tính vào phần đã giao vận tải của dòng đơn
      else if (l.orderId) add(byLine, `${l.orderId}#${l.orderLine}`, kg);
    }
  }
  return { byPlan, byAlloc, byMove, byLine };
}

// Danh sách "Chờ giao vận tải": phần hàng đã chỉ định đơn vị vận tải (ở Dự kiến xuất, Kế hoạch phân bổ, SO / STO, phiếu xuất)
// nhưng chưa giao cho đơn vị đó. Mỗi dòng = 1 chuyến đề xuất; admin kiểm tra rồi bấm Giao vận tải.
export function pendingDispatch({ orders: all, plans, allocs, moves, trips, shipto = [] }) {
  // SO chuyển pháp nhân (CPN): hàng không rời kho, không cần vận tải
  const orders = all.filter((o) => !isLegalSO(o));
  const cov = coverage(trips);
  const oMap = new Map(orders.map((o) => [o.id, o]));
  const addr = (sc) => shipto.find((s) => s.shipCode === sc)?.address || '';
  const rows = [];
  const lineTaken = new Map(); // phần của dòng đơn đã nằm trong dòng Dự kiến xuất / Phân bổ đang chờ
  const take = (k, kg) => lineTaken.set(k, (lineTaken.get(k) || 0) + kg);

  // 1. Dự kiến xuất kho (theo mã giao, theo kho)
  for (const p of plans) {
    if (!OPEN_PLAN.includes(p.status)) continue;
    const o = oMap.get(p.orderId);
    if (!o || !OPEN_STATUSES.includes(o.status)) continue;
    // Dự kiến của Sale chưa xác nhận DO: chưa giao vận tải (kế toán kho xác nhận DO, chọn vận tải trước)
    if (p.kind === 'sale') { for (const l of p.lines || []) take(`${o.id}#${l.orderLine}`, Math.max(0, n(l.qtyKg) - n(l.doneKg))); continue; }
    const groups = new Map();
    for (const l of p.lines || []) {
      const ol = o.lines.find((x) => x.no === l.orderLine);
      // Chưa có đơn vị vận tải vẫn hiện (danh sách DO chờ chỉ định vận tải)
      const carrier = p.carrier || ol?.carrier || o.transport?.carrier || '';
      const kg = Math.max(0, n(l.qtyKg) - n(cov.byPlan.get(`${p.id}#${l.orderLine}#${l.shipCode || ''}`)));
      if (kg <= 0.5) continue;
      take(`${o.id}#${l.orderLine}`, kg);
      const wh = l.warehouse || (ol ? lineWh(o, ol, 'out') : '');
      const gk = `${l.shipCode || ''}|${wh}|${carrier}`;
      const g = groups.get(gk) || { key: `plan:${p.id}:${gk}`, src: 'plan', srcId: p.id, srcLabel: `📦 DO ${p.id}${p.contNo ? ` · cont ${p.contNo}` : ''}`, plan: p, orderId: o.id, orderType: o.type, company: o.company || '',
        date: p.date || '', warehouse: wh, partyCode: o.partyCode || '', partyName: o.partyName || '', shipCode: l.shipCode || '', address: l.shipAddress || addr(l.shipCode), carrier, items: [] };
      g.items.push({ orderId: o.id, no: l.orderLine, item: l.item, itemName: l.itemName || '', kg, planId: p.id, contNo: splitConts([l.contNo || p.contNo]).join(', ') || lineCont(o, ol), shipCode: l.shipCode || '', address: g.address, partyCode: g.partyCode, partyName: g.partyName,
        ...(l.location ? { location: l.location } : {}) });
      groups.set(gk, g);
    }
    rows.push(...groups.values());
  }

  // 2. Kế hoạch phân bổ đã gắn SO / STO (mỗi dòng phân bổ / cont = 1 chuyến)
  for (const a of allocs) {
    // Cont đã gắn SO có DO riêng (doId): DO đó là dòng chờ vận tải, không tính lại ở đây
    if (a.status === 'cancelled' || !a.orderId || !a.carrier || a.doId) continue;
    const o = oMap.get(a.orderId);
    if (!o || !OPEN_STATUSES.includes(o.status)) continue;
    const kg = Math.max(0, n(a.qtyKg) - n(cov.byAlloc.get(a._id || a.id)));
    if (kg <= 0.5) continue;
    take(`${o.id}#${a.orderLine}`, kg);
    const ol = o.lines.find((x) => x.no === a.orderLine);
    const sto = o.type === 'STO';
    const party = sto ? { partyCode: a.toWarehouse || (ol ? lineTo(o, ol) : ''), partyName: `Kho ${a.toWarehouse || (ol ? lineTo(o, ol) : '')}` } : { partyCode: o.partyCode || '', partyName: o.partyName || '' };
    rows.push({ key: `alloc:${a._id || a.id}`, src: 'alloc', srcId: a._id || a.id, srcLabel: `📋 Phân bổ ${a.poId}${a.contNo ? ` · cont ${a.contNo}` : ''}`, orderId: o.id, orderType: o.type, company: o.company || '',
      date: a.date || '', warehouse: a.fromWarehouse || (ol ? lineWh(o, ol, 'out') : ''), ...party, shipCode: a.shipCode || '', address: addr(a.shipCode), carrier: a.carrier,
      items: [{ orderId: o.id, no: a.orderLine, item: a.item, itemName: a.itemName || '', kg, allocId: a._id || a.id, contNo: splitConts([a.contNo]).join(', ') || lineCont(o, ol), shipCode: a.shipCode || '', address: addr(a.shipCode), ...party,
        ...(a.fromLocation ? { location: a.fromLocation } : {}), ...(sto && a.toLocation ? { toLocation: a.toLocation } : {}) }] });
  }

  // 3. Phiếu xuất đã ghi đơn vị vận tải nhưng chưa có chuyến
  for (const m of moves) {
    if (m.type !== 'out' || m.status === 'cancelled' || !m.carrier || m.tripId || !m.orderId || m.toCompany) continue;
    const o = oMap.get(m.orderId);
    const items = [];
    for (const l of m.lines || []) {
      const kg = Math.max(0, n(l.kg) - n(cov.byMove.get(`${m.id}#${l.orderLine}`)));
      if (kg <= 0.5) continue;
      const it = items.find((x) => x.no === l.orderLine && x.item === l.item);
      if (it) { it.kg += kg; if (l.location && !String(it.location || '').split(',').includes(l.location)) it.location = it.location ? `${it.location},${l.location}` : l.location; }
      else items.push({ orderId: m.orderId, no: l.orderLine, item: l.item, itemName: l.itemName || '', kg, movementId: m.id, contNo: lineCont(o, o?.lines?.find((x) => x.no === l.orderLine)), shipCode: m.shipCode || '', address: addr(m.shipCode), location: l.location || '',
        partyCode: m.partyCode || o?.partyCode || '', partyName: m.partyName || o?.partyName || '' });
    }
    if (!items.length) continue;
    rows.push({ key: `px:${m.id}`, src: 'px', srcId: m.id, srcLabel: `📤 Phiếu xuất ${m.id}`, orderId: m.orderId, orderType: m.orderType || o?.type || '', company: m.company || o?.company || '',
      date: m.date || '', warehouse: m.warehouse, partyCode: items[0].partyCode, partyName: items[0].partyName, shipCode: m.shipCode || '', address: addr(m.shipCode), carrier: m.carrier, items });
  }

  // 4. Phần còn lại của SO / STO chưa có DO (chưa / đã chỉ định vận tải): gộp các dòng cùng điểm giao, cùng kho, cùng vận tải
  for (const o of orders) {
    if (!['SO', 'STO'].includes(o.type) || !OPEN_STATUSES.includes(o.status)) continue;
    const og = new Map();
    for (const l of o.lines || []) {
      const k = `${o.id}#${l.no}`;
      const rest = Math.min(n(l.qtyKg) - n(cov.byLine.get(k)), leftKg(l)) - n(lineTaken.get(k));
      if (rest <= 0.5) continue;
      const sto = o.type === 'STO';
      const ship = sto ? '' : lineShip(o, l);
      const party = sto ? { partyCode: lineTo(o, l), partyName: `Kho ${lineTo(o, l)}` } : { partyCode: o.partyCode || '', partyName: o.partyName || '' };
      const wh = lineWh(o, l, 'out');
      // Đơn vị vận tải: admin giao theo dòng, chưa có thì lấy ô "🚚 Vận tải" trên form đơn (STO tự lập từ file MUA cũng ghi ở đây)
      const car = l.carrier || o.transport?.carrier || '';
      const gk = `${ship}|${party.partyCode}|${wh}|${car}`;
      const g = og.get(gk) || { key: `order:${o.id}:${gk}`, src: 'order', srcId: o.id, srcLabel: `${sto ? '🔁 STO' : '🧾 SO'} ${o.id}${sto ? '' : ' · chưa có DO'}`, orderId: o.id, orderType: o.type, company: o.company || '',
        date: lineDue(o, l) || '', warehouse: wh, ...party, shipCode: ship, address: addr(ship), carrier: car, sales: o.sales || '', salesName: o.salesName || '', orderRef: o.refNo || '', items: [] };
      if (lineDue(o, l) && (!g.date || lineDue(o, l) < g.date)) g.date = lineDue(o, l);
      g.items.push({ orderId: o.id, no: l.no, item: l.item, itemName: l.itemName || '', kg: rest, contNo: lineCont(o, l), shipCode: ship, address: addr(ship), packing: l.packing || '', ...party });
      og.set(gk, g);
    }
    rows.push(...og.values());
  }
  // Xe / tài xế đã ghi ở ô "🚚 Vận tải" trên form đơn (cùng đơn vị vận tải): chép sẵn vào Shipment khi gửi,
  // để bảo vệ / QR cổng tìm được xe theo đúng số xe đã đăng ký trên đơn
  const vehicleOf = (r) => {
    const tr = oMap.get(r.orderId)?.transport;
    const plate = normPlate(tr?.plate);
    if (!plate || (tr.carrier && r.carrier && tr.carrier !== r.carrier)) return null;
    return { plate, vehicleType: tr.vehicleType || '', driverName: tr.driverName || '', idCard: tr.idCard || '', driverPhone: tr.driverPhone || '' };
  };
  return rows.map((r) => ({ ...r, kg: r.items.reduce((s, i) => s + i.kg, 0), vehicle: vehicleOf(r), conts: splitConts(r.items.map((i) => i.contNo)) }))
    .sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')) || a.key.localeCompare(b.key));
}
// Số cont của 1 dòng đơn (PO/STO lập từ file MUA ghi theo dòng); dòng không có thì lấy ô Số cont của đơn
// (phần 🚚 Vận tải / đơn lập từ phân bổ). LE 15/12/2026: điều phối vận tải cần thấy số cont
export const lineCont = (o, l) => splitConts([l?.contNo || l?.container]).join(', ') || splitConts([o?.transport?.contNo, o?.contNo, o?.container]).join(', ');
// Số cont của chuyến: ghi khi tạo chuyến (trip.contNo, lines[].contNo); chuyến cũ chưa ghi thì tính từ đơn (nếu đọc được)
export function tripConts(t, oMap) {
  const own = splitConts([t?.contNo, ...(t?.lines || []).map((l) => l.contNo)]);
  if (own.length || !oMap) return own;
  return splitConts((t?.lines || []).map((l) => { const o = oMap.get(l.orderId); return o ? lineCont(o, o.lines?.find((x) => x.no === l.orderLine)) : ''; }));
}
export const SRC_LABEL = { plan: '📦 DO', alloc: '📋 Kế hoạch phân bổ', px: '📤 Phiếu xuất', order: '🧾 SO / STO chưa có DO' };
// Điểm giao của 1 dòng chờ vận tải: 1 Shipment chỉ đi 1 điểm giao (nhiều điểm giao = ghép Job)
export const pointOf = (r) => (r.orderType === 'STO' ? `wh:${r.partyCode}${r.items?.[0]?.toLocation ? `/${r.items[0].toLocation}` : ''}` : `ship:${r.shipCode || r.partyCode || ''}`);
export const pointText = (r) => (r.orderType === 'STO' ? r.partyName || r.partyCode : `${r.partyName || r.partyCode || ''}${r.shipCode ? ` · ${r.shipCode}` : ''}`);

// ============================================================================
// Điểm nhận hàng của chuyến = nơi xe đến lấy hàng rồi đi giao chỗ khác:
//  • kho của mình (kho xuất của chuyến, VD Kho VAP/PLA/DAM Đức Hòa): mặc định, để trống
//  • điểm nhận ngoài danh sách kho (danh mục Điểm nhận hàng: cảng, ICD, kho ngoại quan…)
//  • khách hàng (mã giao) khi thu hồi hàng về: giá trị 'ship:<mã giao>'
// ============================================================================
export const SHIP_PICKUP = 'ship:';
export function pickupFrom(value, points = [], shipto = []) {
  if (!value) return null;
  if (String(value).startsWith(SHIP_PICKUP)) {
    const sc = String(value).slice(SHIP_PICKUP.length);
    const s = shipto.find((x) => x.shipCode === sc);
    return { code: value, name: s ? `Khách ${s.customerName || s.customerCode} (${sc})` : `Khách – mã giao ${sc}`, address: s?.address || '', mapLink: s?.mapLink || '', invoiceInfo: s?.invoiceInfo || '' };
  }
  return points.find((x) => x.code === value) || null;
}
