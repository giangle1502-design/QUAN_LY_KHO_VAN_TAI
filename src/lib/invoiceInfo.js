import { isPortWh, locByParty, locOfWh } from './whGroups';

// ============================================================================
// Mẫu chữ (LE 15/12/2026): "Cước vận chuyển hạt nhựa từ Cảng Cát Lái đến …", "… từ kho Việt An Pha KCN Hạnh Phúc, Đức Hòa, Tây Ninh đến …",
// "… từ kho Sotrans Chợ Đệm …", "… từ kho Opec … (kho Mua nội địa) đến …": tự thêm chữ "Cảng" (kho Cảng / điểm nhận loại Cảng)
// hoặc "kho" (kho, vị trí kho Mua nội địa) trước thông tin xuất hóa đơn nếu chưa có.
// Thông tin xuất hóa đơn cước vận chuyển: "Cước vận chuyển hạt nhựa từ <nơi nhận> đến <nơi giao>"
//  • Nơi nhận: điểm nhận (cảng…) nếu chuyến có; không thì kho xuất:
//      - kho tích "Kho phổ biến" (Đức Hòa, 3PL Sotrans, Đặng Huỳnh…): thông tin xuất hóa đơn của kho, không có thì địa chỉ kho
//      - kho khác: vị trí tích "Cần thông tin xuất hóa đơn" (cảng SP-ITC, kho mua nội địa…) → thông tin của vị trí;
//        không có thì thông tin xuất hóa đơn của kho (thiếu thì báo ⚠ và tạm lấy địa chỉ / tên kho)
//  • Nơi giao: mã giao → khách hàng → địa chỉ mã giao; chuyển kho (STO) → kho nhận theo cách trên
// ============================================================================
const s = (v) => String(v ?? '').trim();
const uniq = (a) => [...new Set(a.map(s).filter(Boolean))];
export const INVOICE_PREFIX = 'Cước vận chuyển hạt nhựa';
const plain = (x) => s(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
// Thêm "Cảng" / "kho" trước tên nơi nhận / giao nếu chữ chưa bắt đầu bằng cảng, kho, ICD, depot, nhà máy…
export function placeWord(text, kind = 'kho') {
  const t = s(text);
  if (!t || !kind || /^(cang|kho|icd|depot|nha may|cong ty|cty|bai)\b/.test(plain(t))) return t;
  return `${kind === 'port' ? 'Cảng' : 'kho'} ${t}`;
}

// Thông tin của 1 kho (+ các vị trí lấy hàng / nhận hàng ở kho đó)
export function whInvoice(code, locs = [], { warehouses = [], locations = [] } = {}) {
  const w = warehouses.find((x) => x.code === code);
  if (!w) return { text: s(code), missing: !!code };
  const port = isPortWh(code);
  const kind = port ? 'port' : 'kho';
  // Chưa có thông tin xuất hóa đơn: tên kho + địa chỉ (VD "Việt An Pha KCN Hạnh Phúc, Đức Hòa, Tây Ninh")
  const base = placeWord(s(w.invoiceInfo) || [s(w.name) || code, s(w.address)].filter(Boolean).join(' '), kind);
  if (w.invoiceCommon) return { text: base, missing: false };
  // Kho Cảng, kho Mua nội địa: lấy theo vị trí (Cát Lái, kho NCC Opec…)
  const byLoc = port || locByParty(code);
  const special = uniq(locs).map((lc) => locations.find((x) => locOfWh(x, code) && x.code === lc)).filter((x) => x && (x.needInvoice || byLoc));
  if (special.length) {
    const texts = uniq(special.map((x) => placeWord(s(x.invoiceInfo) || x.code, kind)));
    return { text: texts.join('; '), missing: special.some((x) => !s(x.invoiceInfo)) };
  }
  if (byLoc && uniq(locs).length) return { text: uniq(locs).map((x) => placeWord(x, kind)).join('; '), missing: true };
  return { text: base, missing: !s(w.invoiceInfo) };
}

// Vị trí lấy hàng của chuyến (ghi khi giao vận tải từ phân bổ / phiếu xuất)
export const tripLocations = (t) => uniq([...(String(t.pickupLocation || '').split(',')), ...(t.lines || []).map((l) => l.location)]);

export function tripInvoice(t, cats = {}) {
  const { pickupPoints = [], soldto = [], shipto = [], warehouses = [] } = cats;
  let from;
  if (t.pickup) {
    // Thu hồi hàng từ khách (pickup 'ship:<mã giao>'): thông tin xuất hóa đơn của mã giao / khách, không có thì địa chỉ
    const sc = String(t.pickup).startsWith('ship:') ? String(t.pickup).slice(5) : '';
    const st = sc ? shipto.find((x) => x.shipCode === sc) : null;
    const p = sc ? null : pickupPoints.find((x) => x.code === t.pickup);
    from = sc ? { text: s(st?.invoiceInfo) || s(soldto.find((x) => x.code === st?.customerCode)?.invoiceInfo) || s(t.pickupAddress) || s(t.pickupName), missing: false }
      : { text: placeWord(s(p?.invoiceInfo) || s(t.pickupName) || s(p?.name) || t.pickup, p?.kind === 'Cảng' ? 'port' : p?.kind === 'Kho ngoài' ? 'kho' : ''), missing: false };
  } else from = whInvoice(t.warehouse, tripLocations(t), cats);
  const seen = new Map();
  for (const l of t.lines || []) {
    const k = `${l.partyCode}|${l.shipCode}`;
    if (seen.has(k)) continue;
    const whCode = String(l.partyCode || '').split(',')[0].trim();
    if (!l.shipCode && warehouses.some((w) => w.code === whCode)) { seen.set(k, whInvoice(whCode, [l.toLocation], cats)); continue; }
    const st = l.shipCode ? shipto.find((x) => x.shipCode === l.shipCode && (!l.partyCode || !x.customerCode || x.customerCode === l.partyCode)) || shipto.find((x) => x.shipCode === l.shipCode) : null;
    const c = soldto.find((x) => x.code === l.partyCode);
    const info = s(st?.invoiceInfo) || s(c?.invoiceInfo);
    seen.set(k, { text: info || s(l.address) || s(st?.address) || s(l.partyName) || s(c?.name) || l.partyCode, missing: false });
  }
  const to = [...seen.values()];
  const toText = uniq(to.map((x) => x.text)).join('; ');
  const missing = [...(from.missing ? ['nơi nhận'] : []), ...(to.some((x) => x.missing) ? ['nơi giao'] : [])];
  return { from: from.text, to: toText, missing, text: `${INVOICE_PREFIX} từ ${from.text || '…'} đến ${toText || '…'}` };
}

// Tuyến đường để vận tải nhập cước nhanh: Điểm nhận → Điểm giao → Điểm hạ rỗng (LE 15/12/2026).
// Kho Cảng, kho Mua nội địa: lấy vị trí (Cát Lái, Nhựa Việt Nam…); kho khác: tên kho; khách: tên khách.
// VD "Cát Lái → Nhựa Việt Nam → Chân Thật"
// LE 17/12/2026: chuyến cont kho Cảng chưa ghi vị trí → lấy vị trí lấy cont (Cát Lái, SP-ITC, VICT…) theo tờ khai / phân bổ của cont (costs.pickupLoc)
const whName = (code, warehouses) => { const w = warehouses.find((x) => x.code === code); return s(w?.name) || s(code); };
const byLocWh = (code) => !!code && (isPortWh(code) || locByParty(code));
export function tripRoute(t, { warehouses = [] } = {}) {
  let from;
  if (t.pickup) from = s(t.pickupName) || s(t.pickup);
  else { const own = tripLocations(t); const locs = own.length ? own : uniq(String(t.costs?.pickupLoc || '').split(',')); from = byLocWh(t.warehouse) && locs.length ? locs.join(', ') : whName(t.warehouse, warehouses) || s(t.warehouseName); }
  const to = uniq((t.lines || []).map((l) => {
    const wc = String(l.partyCode || '').split(',')[0].trim();
    if (!l.shipCode && warehouses.some((w) => w.code === wc)) return byLocWh(wc) && l.toLocation ? l.toLocation : whName(wc, warehouses);
    return s(l.partyName) || s(l.partyCode);
  })).join(', ');
  const empty = s(t.costs?.emptyReturnName);
  return { from, to, empty, text: [from, to, empty].filter(Boolean).join(' → ') };
}
// Tổng số lượng theo mã hàng: "Tổng 24.74 tấn · HDPEF1: 24 tấn, …"
export function tripItems(t) {
  const m = new Map();
  for (const l of t.lines || []) { const kg = Number(l.plannedKg ?? Number(l.payload || 0) * 1000) || 0; m.set(l.item || '?', (m.get(l.item || '?') || 0) + kg); }
  const tn = (kg) => String(+(kg / 1000).toFixed(3));
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  const items = [...m.entries()].map(([item, kg]) => `${item}: ${tn(kg)} tấn`).join(', ');
  return { total, items, text: `Tổng ${tn(total)} tấn${items ? ` · ${items}` : ''}` };
}
