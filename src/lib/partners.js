import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { norm } from './utils';

// ============================================================================
// Đối tác (BP): mỗi công ty 1 mã, vừa có thể là khách hàng vừa là nhà cung cấp.
// partners/{mã} là hồ sơ chung. Soldto (khách hàng) và suppliers (NCC) giữ nguyên làm nơi SO / PO / phiếu kho đọc:
//  • lưu đối tác → ghi phần chung sang soldto / suppliers cùng mã (tích vai trò nào thì bật danh mục đó, bỏ tích → "ngừng giao dịch", không xóa)
//  • lưu ở trang Soldto / Nhà cung cấp cũ → cập nhật ngược hồ sơ đối tác (syncFromCatalog)
// Mã chưa có hồ sơ đối tác vẫn hiện (gộp từ Soldto + NCC theo mã), bấm Lưu hoặc "Tạo hồ sơ" là có.
// ============================================================================

export const PARTNER_TYPES = [
  ['', 'Tất cả'],
  ['anyCustomer', 'Mọi khách hàng (kể cả vừa là NCC)'],
  ['anyVendor', 'Mọi nhà cung cấp (kể cả vừa là KH)'],
  ['customer', 'Chỉ khách hàng'],
  ['vendor', 'Chỉ nhà cung cấp'],
  ['both', 'Vừa KH vừa NCC'],
];
export const PARTNER_STATUS = [['', 'Tất cả'], ['active', 'Sử dụng'], ['inactive', 'Ngừng sử dụng']];

export const roleText = (p) => (p.isCustomer && p.isVendor ? 'KH + NCC' : p.isCustomer ? 'Khách hàng' : p.isVendor ? 'Nhà cung cấp' : 'Chưa chọn vai trò');
export const matchType = (p, t) => !t || (t === 'anyCustomer' ? !!p.isCustomer : t === 'anyVendor' ? !!p.isVendor : t === 'customer' ? p.isCustomer && !p.isVendor : t === 'vendor' ? p.isVendor && !p.isCustomer : !!(p.isCustomer && p.isVendor));

// Trường chung giữa hồ sơ đối tác và từng danh mục cũ: [trường đối tác, trường soldto / suppliers]
const COMMON = {
  soldto: [['code', 'code'], ['name', 'name'], ['taxCode', 'taxCode'], ['billingAddress', 'taxAddress'], ['phone', 'phone'], ['email', 'email']],
  suppliers: [['code', 'code'], ['name', 'name'], ['taxCode', 'taxCode'], ['billingAddress', 'address'], ['phone', 'phone'], ['email', 'email']],
};
// Trường chỉ thuộc vai trò (sale phụ trách, pháp nhân hóa đơn / loại NCC, quốc gia…): sửa ở thẻ Khách hàng / Nhà cung cấp của hồ sơ
export const roleOnlyFields = (catKey, fields) => {
  const skip = new Set([...COMMON[catKey].map(([, k]) => k), 'active']);
  return fields.filter((f) => !skip.has(f.key) && !f.hidden && !f.computed && !f.system);
};

const fromRole = (catKey, r) => {
  const o = {};
  COMMON[catKey].forEach(([pk, rk]) => { if (r[rk] !== undefined && r[rk] !== '') o[pk] = r[rk]; });
  return o;
};
const toRole = (catKey, p) => {
  const o = {};
  COMMON[catKey].forEach(([pk, rk]) => { o[rk] = p[pk] ?? ''; });
  return o;
};

// Gộp hồ sơ đối tác với Soldto + NCC theo mã → danh sách hiển thị (có _soldto, _supplier để sửa thẻ vai trò)
export function mergePartners(partners, soldto, suppliers) {
  const P = new Map(partners.map((p) => [p._id, p]));
  const S = new Map(soldto.map((s) => [s._id, s]));
  const V = new Map(suppliers.map((s) => [s._id, s]));
  const codes = new Set([...P.keys(), ...S.keys(), ...V.keys()]);
  const out = [];
  for (const code of codes) {
    const p = P.get(code); const s = S.get(code); const v = V.get(code);
    const base = p ? { ...p } : {
      ...(v ? fromRole('suppliers', v) : {}), ...(s ? fromRole('soldto', s) : {}),
      _id: code, code, _virtual: true,
      isCustomer: !!s && s.active !== false, isVendor: !!v && v.active !== false,
      status: (s && s.active !== false) || (v && v.active !== false) ? 'active' : 'inactive',
    };
    // Hồ sơ tạo từ 1 phía (vd. lưu ở trang Soldto) chưa ghi vai trò kia: lấy theo danh mục cũ
    if (p && p.isCustomer == null) base.isCustomer = !!s && s.active !== false;
    if (p && p.isVendor == null) base.isVendor = !!v && v.active !== false;
    out.push({ ...base, code: base.code || code, _soldto: s || null, _supplier: v || null, _salesVirgin: s?.salesVirgin || '', _salesRecycled: s?.salesRecycled || '' });
  }
  return out;
}

// Các mã khác nhau nhưng trùng mã số thuế (thường là 1 công ty được tạo 2 lần: 1 mã KH, 1 mã NCC)
export function dupTaxGroups(rows) {
  const by = new Map();
  rows.forEach((r) => {
    const k = norm(r.taxCode).replace(/[^0-9a-z]/g, '');
    if (k.length < 6 || r.status === 'inactive') return;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  });
  return [...by.values()].filter((g) => g.length > 1);
}

const stamp = (user, isNew) => ({ updatedAt: serverTimestamp(), updatedBy: user.email, ...(isNew ? { createdAt: serverTimestamp(), createdBy: user.email } : {}) });

// Lưu hồ sơ đối tác + đồng bộ Soldto / NCC cùng mã trong 1 lần ghi
// p: hồ sơ (trường đối tác + trường tự thêm); roleData: { soldto: {...}, suppliers: {...} } trường riêng của vai trò
// prev: dòng đang sửa (có _soldto, _supplier, _virtual) hoặc null khi thêm mới
// more(batch, code): ghi thêm trong cùng lần lưu (vd. tạo mã từ khách đang tiếp cận: điểm giao + đánh dấu đã tạo mã)
export async function savePartner(p, roleData, prev, user, more) {
  const batch = writeBatch(db);
  const code = partnerWrites(batch, p, roleData, prev, user);
  if (more) more(batch, code);
  await batch.commit();
  return code;
}
function partnerWrites(batch, p, roleData, prev, user) {
  const code = String(p.code || '').trim();
  if (!code) throw new Error('Thiếu mã đối tác.');
  const active = p.status !== 'inactive';
  const clean = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith('_')));
  batch.set(doc(db, 'partners', code), { ...clean, code, isCustomer: !!p.isCustomer, isVendor: !!p.isVendor, ...stamp(user, !prev || prev._virtual) }, { merge: true });
  const role = (catKey, on, cur) => {
    if (on) batch.set(doc(db, catKey, code), { ...(roleData?.[catKey] || {}), ...toRole(catKey, { ...clean, code }), active, ...stamp(user, !cur) }, { merge: true });
    // Bỏ vai trò: không xóa (SO / PO cũ vẫn trỏ tới), chỉ ngừng giao dịch
    else if (cur && cur.active !== false) batch.set(doc(db, catKey, code), { active: false, ...stamp(user, false) }, { merge: true });
  };
  role('soldto', !!p.isCustomer, prev?._soldto);
  role('suppliers', !!p.isVendor, prev?._supplier);
  return code;
}
// Nhập Excel danh mục Đối tác: đồng bộ sang Soldto / NCC cho các mã vừa nhập. list: [{ id, data }], current: mergePartners hiện có
// salesByCode (tùy chọn): Map mã → { salesVirgin?, salesRecycled? } đọc từ 2 cột Sale phụ trách của file Excel (ghi vào Soldto cùng mã)
export async function syncPartnersToRoles(list, current, user, salesByCode) {
  const byCode = new Map(current.map((r) => [r.code, r]));
  for (let i = 0; i < list.length; i += 120) {
    const batch = writeBatch(db);
    list.slice(i, i + 120).forEach(({ id, data }) => {
      const prev = byCode.get(id) || null;
      const sales = salesByCode?.get(id);
      partnerWrites(batch, { ...(prev || {}), ...data, code: id }, sales ? { soldto: sales } : {}, prev, user);
    });
    await batch.commit();
  }
}

// Thêm nhanh 1 vai trò cho mã đã có (NCC → cũng là khách hàng, hoặc ngược lại), giữ nguyên mã và lịch sử
export async function addRole(row, role, user) {
  const p = { ...row, ...(role === 'customer' ? { isCustomer: true } : { isVendor: true }), status: 'active' };
  return savePartner(p, {}, row, user);
}

// Gộp các mã trùng mã số thuế vào 1 mã giữ lại: mã giữ lại nhận đủ vai trò; mã kia ngừng sử dụng (SO / PO cũ không đổi)
export async function mergeInto(keep, others, user) {
  const roleData = {};
  const p = { ...keep, status: 'active' };
  for (const o of others) {
    if (o.isCustomer) { p.isCustomer = true; if (!keep._soldto && o._soldto) roleData.soldto = stripMeta(o._soldto); }
    if (o.isVendor) { p.isVendor = true; if (!keep._supplier && o._supplier) roleData.suppliers = stripMeta(o._supplier); }
  }
  await savePartner(p, roleData, keep, user);
  for (const o of others) {
    await savePartner({ ...o, status: 'inactive', mergedInto: keep.code, note: [o.note, `Đã gộp vào mã ${keep.code}`].filter(Boolean).join(' · ') }, {}, o, user);
  }
}
const stripMeta = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_') && !['code', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'active'].includes(k)));

// Tạo hồ sơ đối tác cho mọi mã Soldto / NCC chưa có (không đổi Soldto / NCC)
export async function createMissingPartners(rows, user) {
  const list = rows.filter((r) => r._virtual);
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach((r) => {
      const clean = Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_')));
      batch.set(doc(db, 'partners', r.code), { ...clean, ...stamp(user, true), migratedAt: new Date().toISOString() }, { merge: true });
    });
    await batch.commit();
  }
  return list.length;
}

// Lưu ở trang Soldto / Nhà cung cấp (hoặc nhập Excel, thêm nhanh +) → cập nhật hồ sơ đối tác cùng mã.
// Không chặn việc lưu chính nếu lỗi (vd. chưa dán quy tắc Firestore cho partners)
export async function syncFromCatalog(catKey, items, user) {
  if (!COMMON[catKey] || !items.length) return;
  try {
    for (let i = 0; i < items.length; i += 400) {
      const batch = writeBatch(db);
      items.slice(i, i + 400).forEach(({ id, data }) => {
        const on = data.active !== false;
        batch.set(doc(db, 'partners', id), {
          ...fromRole(catKey, { ...data, code: id }), code: id,
          [catKey === 'soldto' ? 'isCustomer' : 'isVendor']: on,
          ...(on ? { status: 'active' } : {}),
          updatedAt: serverTimestamp(), updatedBy: user.email,
        }, { merge: true });
      });
      await batch.commit();
    }
  } catch (e) {
    console.warn('Chưa đồng bộ được hồ sơ đối tác', e);
  }
}

// ---------------------------------------------------------------------------
// Sale phụ trách hạt nhựa Nguyên sinh / Tái sinh trong file Excel Khách hàng / NCC
// (lưu ở Soldto cùng mã: salesVirgin / salesRecycled = email tài khoản Kinh doanh)
// ---------------------------------------------------------------------------
const SALE_NOTE = (t) => [
  'Kiểu: Email tài khoản (hoặc họ tên) vai trò Kinh doanh trong Phân quyền.',
  'Không bắt buộc. Chỉ dùng cho dòng có tích Là khách hàng.',
  `Sale được bán mã hàng loại ${t} cho khách này. Khách đã gán sale: chỉ sale được gán mới thấy khách. Chưa gán ai: mọi sale đều thấy.`,
  'Để trống: giữ nguyên sale đang gán (dòng mới: chưa gán). Ghi Bỏ để bỏ gán.',
  'Không phân biệt hoa thường, có dấu hay không dấu.',
  'Ví dụ: sale.a@vietanpha.vn hoặc Nguyễn Văn A',
].join('\n');
export const SALE_COLS = [
  { key: 'salesVirgin', label: 'Sale phụ trách hạt nhựa nguyên sinh', note: SALE_NOTE('Nguyên sinh') },
  { key: 'salesRecycled', label: 'Sale phụ trách hạt nhựa tái sinh', note: SALE_NOTE('Tái sinh') },
];
const CLEAR_WORDS = ['bo', 'bo gan', 'xoa', '-', 'khong'];

// Đọc 2 cột Sale phụ trách từ sheet (mảng dòng, dòng 1 là tiêu đề). codeLabel: tên cột mã đối tác.
// users: danh sách tài khoản { email, name, role }. Trả về { byCode: Map, notes: [...] }
export function readPartnerSales(sheet, codeLabel, users) {
  const header = (sheet[0] || []).map(norm);
  const codeCol = header.findIndex((h) => h && (h === norm(codeLabel) || h === 'code'));
  const cols = SALE_COLS.map((c) => ({ ...c, i: header.findIndex((h) => h && (h === norm(c.label) || h === norm(c.key))) })).filter((c) => c.i >= 0);
  const byCode = new Map();
  const notes = [];
  if (codeCol < 0 || !cols.length) return { byCode, notes };
  const sales = users.filter((u) => u.active !== false && !u.renamedTo);
  const find = (raw) => {
    const s = String(raw ?? '').trim();
    const low = s.toLowerCase();
    const byMail = sales.find((u) => String(u.email || u._id || '').toLowerCase() === low);
    if (byMail) return byMail;
    const byName = sales.filter((u) => norm(u.name) === norm(s));
    return byName.length === 1 ? byName[0] : byName.length > 1 ? 'many' : null;
  };
  sheet.slice(1).forEach((cells, idx) => {
    const code = String(cells[codeCol] ?? '').trim();
    if (!code) return;
    const o = {};
    cols.forEach((c) => {
      const raw = String(cells[c.i] ?? '').trim();
      if (!raw) return;
      if (CLEAR_WORDS.includes(norm(raw))) { o[c.key] = ''; return; }
      const u = find(raw);
      if (u === 'many') return notes.push(`Dòng ${idx + 2}: ${c.label} "${raw}" trùng tên nhiều tài khoản, hãy ghi email`);
      if (!u) return notes.push(`Dòng ${idx + 2}: ${c.label} "${raw}" không có trong Phân quyền (chưa gán)`);
      if (u.role !== 'kinh_doanh' && u.isSale !== true) notes.push(`Dòng ${idx + 2}: ${c.label} "${raw}" không phải Sale (vai trò Kinh doanh / Cũng là Sale) (vẫn gán)`);
      o[c.key] = String(u.email || u._id).toLowerCase();
    });
    if (Object.keys(o).length) byCode.set(code, o);
  });
  return { byCode, notes };
}

// ---------------------------------------------------------------------------
// Luồng thống nhất KH / NCC (LE 20/12/2026): không cần tích "Là khách hàng" / "Là nhà cung cấp" mới lập được đơn.
// SO / PO chọn được mọi đối tác đang sử dụng (có ở Soldto, NCC hoặc hồ sơ Đối tác). Lưu đơn với mã chưa có ở danh mục
// của loại đơn (vd. lập PO mượn của khách chưa là NCC) → app tự ghi danh mục đó + bật vai trò trên hồ sơ đối tác.
// ---------------------------------------------------------------------------
const OTHER = { soldto: 'suppliers', suppliers: 'soldto' };
export const otherRoleCat = (catKey) => OTHER[catKey] || '';
// rows: danh mục của loại đơn; others: danh mục vai trò kia; partners: hồ sơ đối tác → danh sách chọn (bản ghi thiếu vai trò có _needRole)
export function unifyParties(catKey, rows, others, partners) {
  if (!OTHER[catKey]) return rows;
  const out = new Map();
  const P = new Map((partners || []).map((p) => [p._id, p]));
  const O = new Map((others || []).map((r) => [r._id, r]));
  const live = (code) => {
    const p = P.get(code); const o = O.get(code);
    if (p) return p.status !== 'inactive';
    return !!o && o.active !== false;
  };
  for (const r of rows) {
    const code = r.code || r._id;
    if (r.active !== false) { out.set(code, r); continue; }
    // Bỏ tích vai trò (danh mục ghi ngừng giao dịch) nhưng đối tác vẫn sử dụng: vẫn chọn được, lưu đơn thì bật lại
    if (live(code)) out.set(code, { ...r, active: true, _needRole: true });
    else out.set(code, r);
  }
  const add = (code, p) => {
    if (!code || out.has(code)) return;
    out.set(code, { ...toRole(catKey, { ...p, code }), _id: code, code, active: true, _needRole: true, _p: p });
  };
  for (const o of others || []) if (o.active !== false) { const code = o.code || o._id; add(code, { ...fromRole(OTHER[catKey], { ...o, code }), ...(P.get(code) || {}) }); }
  for (const p of partners || []) if (p.status !== 'inactive') add(p.code || p._id, p);
  return [...out.values()];
}
// Lưu đơn với đối tác thiếu vai trò: ghi Soldto / NCC cùng mã (bật lại nếu đang ngừng) + tích vai trò trên hồ sơ đối tác.
// Lỗi không chặn việc lưu đơn (đơn vẫn lưu mã + tên)
export async function ensurePartyRole(catKey, rec, user) {
  if (!OTHER[catKey] || !rec?._needRole) return;
  const code = String(rec.code || rec._id || '').trim();
  if (!code) return;
  try {
    const batch = writeBatch(db);
    const base = rec._p ? toRole(catKey, { ...rec._p, code }) : {};
    batch.set(doc(db, catKey, code), { ...base, code, name: rec.name || base.name || code, active: true, updatedAt: serverTimestamp(), updatedBy: user.email,
      ...(rec._p ? { createdAt: serverTimestamp(), createdBy: user.email } : {}) }, { merge: true });
    batch.set(doc(db, 'partners', code), { code, [catKey === 'soldto' ? 'isCustomer' : 'isVendor']: true, status: 'active', updatedAt: serverTimestamp(), updatedBy: user.email }, { merge: true });
    await batch.commit();
  } catch (e) {
    console.warn(`Chưa ghi được ${code} vào danh mục ${catKey}`, e);
  }
}

// Mã giao gợi ý khi bấm + thêm nhanh điểm giao trên SO / DO (LE 20/12/2026): điểm đầu tiên = mã khách, điểm sau = mã khách-2, -3…
// (mã giao là duy nhất toàn danh mục; người dùng vẫn sửa được trong hộp thêm nhanh)
export function nextShipCode(customerCode, shipto) {
  const c = String(customerCode || '').trim();
  if (!c) return '';
  const used = new Set((shipto || []).map((s) => String(s.shipCode || s._id || '').toUpperCase()));
  if (!used.has(c.toUpperCase())) return c;
  for (let i = 2; i < 1000; i += 1) if (!used.has(`${c}-${i}`.toUpperCase())) return `${c}-${i}`;
  return '';
}
// Preset cho hộp thêm nhanh điểm giao của 1 khách
export const shiptoPreset = (customerCode, customerName, shipto) => ({ customerCode, customerName, shipCode: nextShipCode(customerCode, shipto) });
