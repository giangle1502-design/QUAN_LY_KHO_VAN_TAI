// Kho chung (kho vật lý) dùng chung vị trí cho nhiều kho pháp nhân.
// VD Kho Cảng gồm VAP-Cảng, PLA-Cảng, DAM-Cảng: vị trí Cát Lái lưu 1 lần ở `locations/CANG__Cát Lái`,
// hàng của mọi pháp nhân trong nhóm cùng tính sức chứa / Empty bin trên vị trí đó.
// Tồn kho, phiếu, đơn vẫn ghi theo kho pháp nhân như cũ.
// Bảng tra cứu nạp từ danh mục warehouseGroups + warehouses (AppContext gọi setWhGroups khi dữ liệu đổi).

let byWh = new Map(); // mã kho pháp nhân → bản ghi kho chung
let groups = new Map(); // mã kho chung → bản ghi
let whRows = new Map(); // mã kho → bản ghi kho
let tick = 0;
let ready = false; // đã nạp xong cả danh mục kho chung và danh mục kho

export function setWhGroups(groupRows = [], warehouseRows = [], isReady = true) {
  ready = isReady;
  groups = new Map(groupRows.filter((g) => g.active !== false).map((g) => [g.code || g._id, { ...g, code: g.code || g._id, members: g.members || [] }]));
  byWh = new Map();
  for (const g of groups.values()) for (const m of g.members) if (!byWh.has(m)) byWh.set(m, g);
  whRows = new Map(warehouseRows.map((w) => [w.code || w._id, w]));
  tick += 1;
  return tick;
}
export const whGroupsTick = () => tick;
export const whGroupsReady = () => ready;

// Mã "kho" của vị trí: kho chung nếu kho thuộc kho chung, không thì chính kho đó
export const locWh = (wh) => (wh && byWh.get(wh)?.code) || wh || '';
export const groupOf = (wh) => byWh.get(wh) || null;
export const groupByCode = (code) => groups.get(code) || null;
export const allGroups = () => [...groups.values()].sort((a, b) => String(a.code).localeCompare(String(b.code)));
// Các kho pháp nhân dùng chung vị trí với kho này (kể cả chính nó)
export const siblingsOf = (wh) => byWh.get(wh)?.members || (wh ? [wh] : []);
// Mã kho / kho chung (của vị trí) → các kho pháp nhân dùng vị trí đó
export const whsOfLocWh = (code) => groups.get(code)?.members || (code ? [code] : []);
export const locIdOf = (wh, loc) => `${locWh(wh)}__${loc}`;
// Vị trí thuộc kho: vị trí của kho chung, hoặc vị trí còn khai báo riêng ở chính kho pháp nhân (chưa bấm Gộp)
export const locOfWh = (l, wh) => !!wh && (l.warehouse === locWh(wh) || l.warehouse === wh);
// Vị trí của 1 kho pháp nhân (lọc danh mục Vị trí lưu trữ). Trùng mã ở kho chung và kho riêng: lấy của kho chung
export const locsOfWh = (locations, wh) => {
  const k = locWh(wh);
  const all = (locations || []).filter((l) => locOfWh(l, wh));
  return k === wh ? all : all.filter((l) => l.warehouse === k || !all.some((x) => x.warehouse === k && x.code === l.code));
};
// Kho / kho chung không cần sức chứa (cảng, mua nội địa, 3PL…)
export const noCapacity = (whOrGroup) => {
  const g = groups.get(whOrGroup) || byWh.get(whOrGroup);
  return !!(g?.noCapacity || whRows.get(whOrGroup)?.noCapacity);
};
// Vị trí theo mã khách hàng / NCC (Kho Mua nội địa, LE 15/12/2026): hàng mua của Opec, Á Đông… nằm ở kho riêng họ thuê,
// nên vị trí = "Mã NCC - Vị trí" để biết tồn của NCC nào. Ô "Vị trí theo mã khách hàng / NCC" của Kho chung (hoặc kho lẻ);
// chưa đặt: Kho chung / kho có chữ "nội địa" trong mã / tên = có
const isNoiDia = (g) => { const t = String(`${g?.code || ''} ${g?.name || ''}`).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toUpperCase(); return t.includes('NOIDIA') || t.includes('NOI DIA'); };
// Kho KHÁCH HÀNG (hàng mượn của khách, LE 16/12/2026): mã / tên có chữ "khách hàng"
const isKhachHang = (g) => { const t = String(`${g?.code || ''} ${g?.name || ''}`).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toUpperCase(); return t.includes('KHACHHANG') || t.includes('KHACH HANG'); };
const whFlag = (wh, key, guess) => {
  if (!wh) return false;
  const g = groups.get(wh) || byWh.get(wh);
  if (g) return g[key] === true || (typeof g[key] !== 'boolean' && guess(g));
  const w = whRows.get(wh);
  return w?.[key] === true || (typeof w?.[key] !== 'boolean' && guess(w || { code: wh }));
};
// Mỗi khách / NCC đúng 1 vị trí tự động "Mã kho chung - Mã KH/NCC" (KHO KHÁCH HÀNG): phiếu nhập không chọn / thêm vị trí
export const autoPartyLoc = (wh) => whFlag(wh, 'autoPartyLoc', isKhachHang);
export const autoPartyLocCode = (wh, party) => `${locWh(wh)}${PARTY_SEP}${String(party || '').trim()}`;
export const locByParty = (wh) => whFlag(wh, 'bySupplier', (g) => isNoiDia(g) || isKhachHang(g)) || autoPartyLoc(wh);
// Nhập kho chỉ hiện vị trí trống / đang chứa cùng mã hàng (LE 16/12/2026, Kho chung Đức Hòa): vị trí chứa mã khác ẩn khỏi ô chọn vị trí
// trên phiếu nhập / thủ kho nhận hàng. Muốn dồn 2 mã vào 1 vị trí thì xem Tồn kho theo vị trí rồi gõ mã vị trí.
// Ô "Nhập kho chỉ hiện vị trí trống / cùng mã" của Kho chung (hoặc kho lẻ); chưa đặt: kho chung có tính sức chứa = có
export const sameItemOnly = (wh) => {
  if (!wh) return false;
  const g = groups.get(wh) || byWh.get(wh);
  if (g) return typeof g.sameItemOnly === 'boolean' ? g.sameItemOnly : !g.noCapacity;
  return whRows.get(wh)?.sameItemOnly === true;
};
export const PARTY_SEP = ' - ';
export const partyLocCode = (party, pos) => `${String(party || '').trim()}${PARTY_SEP}${String(pos || '').trim()}`;
// Vị trí thuộc NCC / khách: trường partner, hoặc mã vị trí bắt đầu bằng "Mã NCC - "
export const locOfParty = (l, party) => {
  const p = String(party || '').trim().toUpperCase();
  if (!p || !l) return false;
  if (l.partner) return String(l.partner).trim().toUpperCase() === p;
  return String(l.code || '').toUpperCase().startsWith(`${p}${PARTY_SEP}`);
};
// NCC / khách của 1 vị trí ở kho theo NCC (dùng khi chuyển vị trí: chỉ chuyển sang vị trí cùng NCC). Không rõ → undefined (không lọc)
export const partyOfLoc = (wh, l) => {
  if (!wh || !l || !locByParty(wh)) return undefined;
  if (l.partner) return String(l.partner).trim();
  const i = String(l.code || '').indexOf(PARTY_SEP);
  return i > 0 ? l.code.slice(0, i).trim() : undefined;
};

// Quy tắc nhập hàng: hàng mua (PO / nhập trực tiếp từ NCC) chỉ vào kho tích "Nhận hàng mua (PO)" (Cảng, Mua nội địa, Ngoại quan),
// kho khác chỉ nhập bằng chuyển kho (STO) hoặc khách trả hàng. Chưa kho / kho chung nào tích = không giới hạn.
export const poRuleOn = () => [...groups.values()].some((g) => g.poReceive) || [...whRows.values()].some((w) => w.poReceive && w.active !== false);
export const buysInto = (wh) => !poRuleOn() || !wh || !!(whRows.get(wh)?.poReceive || byWh.get(wh)?.poReceive);
export const buyWhText = () => [...[...groups.values()].filter((g) => g.poReceive).map((g) => g.name || g.code), ...[...whRows.values()].filter((w) => w.poReceive && !byWh.get(w.code || w._id)?.poReceive).map((w) => w.code || w._id)].join(', ');

// Kho có bảo vệ & thủ kho (hiện chỉ Kho Đức Hòa): chuyến xe qua bảo vệ cổng; thủ kho chỉ định xe vào cửa nào, xác nhận nhập / xuất xong.
// Kho không có: chuyến xe bỏ các bước đó. (Phiếu nhập ở mọi kho đều ghi tồn ngay khi lưu, không chờ thủ kho.)
// Kho thuộc Kho chung: theo ô của Kho chung (chưa đặt: Kho chung tên / mã có "Đức Hòa" = có). Kho lẻ: ô "Có bảo vệ" của kho (mặc định có)
const isDucHoa = (g) => { const t = `${g.code || ''} ${g.name || ''}`.normalize('NFC').toUpperCase(); return t.includes('DUCHOA') || t.includes('DUC HOA') || t.includes('ĐỨC HÒA') || t.includes('ĐỨC HOÀ'); };
export const hasKeeper = (wh) => {
  if (!wh) return true;
  const g = groups.get(wh) || byWh.get(wh);
  if (g) return typeof g.hasGuard === 'boolean' ? g.hasGuard : isDucHoa(g);
  return whRows.get(wh)?.hasGuard !== false;
};

// Bảo vệ đã bắt đầu dùng app để xác nhận xe đến lấy hàng (ô "Bảo vệ xác nhận xe đến" của Kho chung / kho lẻ).
// Chưa tích (mặc định, LE 07/12/2026): tài xế tự bấm "Đến điểm nhận hàng" cả ở Kho chung Đức Hòa.
export const guardArrival = (wh) => {
  if (!wh || !hasKeeper(wh)) return false;
  const g = groups.get(wh) || byWh.get(wh);
  return g ? g.guardArrival === true : whRows.get(wh)?.guardArrival === true;
};

// Kiểm kê / cycle count chỉ làm ở kho mình tự quản lý (Kho Đức Hòa): kho thuộc Kho chung có thủ kho, hoặc kho lẻ tên / mã có "Đức Hòa"
export const countable = (wh) => {
  if (!wh) return false;
  const g = byWh.get(wh);
  if (g) return hasKeeper(wh);
  const w = whRows.get(wh);
  return w?.hasGuard === true || isDucHoa(w || { code: wh });
};

// In nhãn pallet / lot: chỉ kho mình tự quản lý (Kho Đức Hòa). Kho khách (Cảng, Mua nội địa, Ngoại quan, 3PL…) không in nhãn.
// Kho thuộc Kho chung: theo ô "In nhãn pallet" của Kho chung (chưa đặt: Kho chung tên / mã có "Đức Hòa" = có).
// Kho lẻ: ô "In nhãn pallet" của kho (chưa đặt: tên / mã có "Đức Hòa" = có)
export const printsLabels = (wh) => {
  if (!wh) return false;
  const g = groups.get(wh) || byWh.get(wh);
  if (g) return typeof g.printLabels === 'boolean' ? g.printLabels : isDucHoa(g);
  const w = whRows.get(wh);
  return typeof w?.printLabels === 'boolean' ? w.printLabels : isDucHoa(w || { code: wh });
};

// Kho thuê ngoài không dùng app (Sotrans, Linh Phát…): phiếu xuất / nhập gửi "Phiếu đề nghị" cho kho (LE 20/12/2026).
// Ô "Kho ngoài: gửi Phiếu đề nghị" của kho / Kho chung; chưa đặt: tên / mã có Sotrans / Linh Phát
const isOutsideWh = (w) => /sotrans|linh ?phat/.test(String(`${w?.code || ''} ${w?.name || ''}`).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase());
export const sendsRequest = (wh) => {
  if (!wh) return false;
  const w = whRows.get(wh);
  if (typeof w?.requestSlip === 'boolean') return w.requestSlip;
  const g = groups.get(wh) || byWh.get(wh);
  if (typeof g?.requestSlip === 'boolean') return g.requestSlip;
  return isOutsideWh(w || { code: wh }) || (!!g && isOutsideWh(g));
};

// Pháp nhân mặc định của kho (VD VAP-Cảng → VAP)
// Kho cảng (hàng mua về cảng rồi mới phân bổ cont đi các kho / khách): tích "Kho cảng" ở Danh sách kho;
// kho chưa khai thì đoán theo mã / tên kho hoặc kho chung có chữ "cảng"
const unaccent = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
export const isPortWh = (wh) => {
  if (!wh) return false;
  const r = whRows.get(wh);
  if (r && typeof r.isPort === 'boolean') return r.isPort;
  const g = byWh.get(wh);
  if (g && typeof g.isPort === 'boolean') return g.isPort;
  return /\bcang\b|\bport\b/.test(unaccent([wh, r?.name, g?.code, g?.name].join(' ')));
};
export const whRow = (code) => whRows.get(code) || null;
export const companyOfWh = (wh) => whRows.get(wh)?.company || '';
export const whLabel = (code) => {
  const g = groups.get(code);
  if (g) return `${g.code} – ${g.name || ''} (kho chung)`;
  const w = whRows.get(code);
  return w ? `${w.code} – ${w.name || ''}` : code || '';
};

// Tên kho đầy đủ để hiển thị trên báo cáo (không bắt nhớ mã kho): "VAP - Việt An Pha Đức Hòa", "Kho ngoại quan ICD Long Bình".
// Kho có pháp nhân mà tên chưa ghi pháp nhân → thêm "PHÁP NHÂN - " phía trước. Kho chung → tên kho chung. Không có trong danh mục → giữ mã.
const plainUp = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'D').toUpperCase();
export const whFullName = (code) => {
  if (!code) return '';
  const w = whRows.get(code);
  if (w) {
    const name = String(w.name || '').trim() || code;
    const co = String(w.company || '').trim();
    return co && !plainUp(name).startsWith(plainUp(co)) ? `${co} - ${name}` : name;
  }
  const g = groups.get(code);
  return g ? String(g.name || '').trim() || code : code;
};
// Danh sách mã kho "K1, K2" → tên đầy đủ
export const whFullNames = (codes) => String(codes || '').split(/\s*,\s*/).filter(Boolean).map(whFullName).join(', ');

// Kho theo pháp nhân: chọn công ty VAP thì ô chọn kho chỉ hiện kho có ô "Pháp nhân" = VAP (tương tự PLA, DAM…),
// cộng kho chưa ghi pháp nhân (dùng chung). Công ty chưa có kho nào trong danh mục (VD Công ty khách) hoặc chưa chọn công ty → mọi kho.
// Kho chung (mã nhóm) không có pháp nhân → luôn hiện.
// Kho thuộc nhiều pháp nhân: ô "Pháp nhân" (chính) + "Pháp nhân khác dùng chung kho" (alsoCompanies), VD VAPD thuộc VAPC và DAMC
export const companiesOfWh = (w) => [String(w?.company || '').trim(), ...(Array.isArray(w?.alsoCompanies) ? w.alsoCompanies : [])].map((c) => String(c || '').trim()).filter(Boolean);
const coHasWh = (co) => [...whRows.values()].some((w) => w.active !== false && companiesOfWh(w).includes(co));
export const whOfCo = (code, co) => {
  co = String(co || '').trim();
  if (!co || !code) return true;
  const cs = companiesOfWh(whRows.get(code));
  return !cs.length || cs.includes(co) || !coHasWh(co);
};
// Lọc danh sách kho (bản ghi có code) theo công ty; `keep` = mã kho đang chọn (1 mã hoặc mảng), luôn giữ lại để không mất giá trị cũ
export const whsForCo = (rows, co, keep) => {
  const k = new Set((Array.isArray(keep) ? keep : [keep]).filter(Boolean));
  return (rows || []).filter((w) => { const c = w.code || w._id; return k.has(c) || whOfCo(c, co); });
};

// Màu nhận diện kho (LE 08/12/2026): ô "Màu nhận diện" ở Danh sách kho; trống → màu của Kho chung chứa kho
// (các kho pháp nhân cùng 1 kho vật lý cùng màu, VD VAPD / PLAD ở Đức Hòa); Kho chung chưa đặt → màu tự chọn theo mã.
// Bảng màu khác màu công ty (VAP xanh dương, PLA xanh lá, DAM cam) để nhãn kho không lẫn với nhãn công ty.
const WH_PALETTE = ['#6a1b9a', '#00838f', '#ad1457', '#5d4037', '#283593', '#827717', '#c62828', '#00695c', '#4e342e', '#4527a0', '#0277bd', '#9e9d24'];
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
const hashColor = (code) => {
  let h = 0;
  for (const ch of String(code || '').toUpperCase()) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  return WH_PALETTE[h % WH_PALETTE.length];
};
export const whColor = (code) => {
  if (!code) return '#757575';
  const w = whRows.get(code);
  if (isHex(w?.color)) return w.color;
  const g = groups.get(code) || byWh.get(code);
  if (g) return isHex(g.color) ? g.color : hashColor(g.code);
  return hashColor(code);
};
