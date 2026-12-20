import { catalogByKey, PO_HEAD_DROP_LABELS } from '../catalogs';
import { isVatField } from './vat';
import { computeFormulas, fieldResolver, parseFormula, refsOf } from './formula';
import { norm, normPlate } from './utils';

// "Hình thức giao hàng" (trường tự thêm ở dòng đơn) trùng nghĩa với trường có sẵn Kiện / Xá (packing): gộp làm một.
// Trường tự thêm đó bị bỏ khỏi form / bảng / Excel; giá trị đã nhập được đọc sang Kiện / Xá (packOf).
export const PACK_ALIAS_KEY = /^c_(hinh_thuc_giao(_hang)?|kien_?xa)(_[a-z0-9]{1,6})?$/;
export const PACK_ALIAS_LABEL = /^(hinh thuc giao( hang)?|kien ?\/? ?xa)$/;
export const isPackAlias = (f) => !!f && (PACK_ALIAS_KEY.test(f.key || '') || PACK_ALIAS_LABEL.test(norm(f.label)));
// Giá trị tự do → 'Kiện' | 'Xá' | ''
export function packOf(v) {
  const t = norm(v);
  if (!t) return '';
  if (/^(xa|hang xa|roi|hang roi|bulk|bao|jumbo)\b/.test(t) || t === 'xa') return 'Xá';
  if (/^(kien|hang kien|pallet|pl)\b/.test(t)) return 'Kiện';
  return '';
}
// Dòng đơn cũ chỉ có giá trị ở trường trùng: điền Kiện / Xá từ đó (không đè giá trị Kiện / Xá đã có)
export function withPacking(l) {
  if (!l || l.packing) return l;
  for (const k of Object.keys(l)) if (PACK_ALIAS_KEY.test(k)) { const p = packOf(l[k]); if (p) return { ...l, packing: p }; }
  return l;
}

// Trường khóa (tạo mã bản ghi) không được ẩn hay bỏ bắt buộc
export function keyFieldsOf(cat) {
  return cat.keyFields || [cat.idField];
}

// Gộp trường có sẵn trong code với cấu hình admin (settings/fields)
// stored: [{ key, label, required, hidden, options, type, custom }] — thứ tự mảng = thứ tự hiển thị
// extra: lựa chọn người dùng thêm nhanh bằng nút (+) trên form (settings/choices) — { [fieldKey]: [giá trị] }
export function mergeFields(catKey, stored = [], extra = {}) {
  const cat = catalogByKey(catKey);
  const sys = new Map(cat.fields.map((f) => [f.key, f]));
  const keys = keyFieldsOf(cat);
  const out = [];
  const seen = new Set();
  // dedupeLabels (PO phần chung, LE 15/12/2026): trường tự thêm trùng tên trường có sẵn (vd. 2 ô Hạn thanh toán, Phí local, Số LC)
  // hoặc trùng trường đã chuyển xuống dòng hàng / đã bỏ (Xuất xứ, Cảng nhập, Cầm hàng, Hãng tàu) → không hiện
  const dropLabels = cat.dedupeLabels ? new Set([...cat.fields.map((f) => norm(f.label)), ...PO_HEAD_DROP_LABELS]) : null;
  for (const s of stored) {
    if (seen.has(s.key)) continue;
    const base = sys.get(s.key);
    if (base) {
      out.push({
        ...base,
        label: s.label || base.label,
        required: keys.includes(base.key) || base.required ? true : base.system ? false : !!s.required,
        hidden: keys.includes(base.key) ? false : !!s.hidden,
        options: CHOICE_TYPES.includes(base.type) && !base.labels && !base.computed && !base.system && s.options?.length ? s.options : base.options,
        // default '' = admin bỏ giá trị mặc định có sẵn trong code
        ...('default' in s ? (s.default === '' ? { default: undefined } : { default: s.default }) : {}),
        ...(s.width ? { width: s.width } : {}), ...(s.height ? { height: s.height } : {}),
        builtin: true,
      });
      seen.add(s.key);
    } else if (s.custom) {
      if (sys.has('packing') && isPackAlias(s)) continue;
      if (dropLabels?.has(norm(s.label))) continue;
      out.push({ ...s, builtin: false });
      seen.add(s.key);
    }
  }
  // Trường có sẵn mới thêm (chưa có trong cấu hình đã lưu): chèn ngay trước trường có sẵn đứng sau nó trong code
  cat.fields.forEach((f, i) => {
    if (seen.has(f.key)) return;
    const next = cat.fields.slice(i + 1).find((x) => seen.has(x.key));
    const at = next ? out.findIndex((x) => x.key === next.key) : -1;
    out.splice(at < 0 ? out.length : at, 0, { ...f, builtin: true });
    seen.add(f.key);
  });
  // Trường công thức trong danh mục: tự tính khi lưu như trường hệ thống
  for (const f of out) if (f.type === 'formula' && f.formula) f.computed = (r) => computeFormulas(out, r)[f.key];
  for (const f of out) {
    f.form = catKey;
    // Giá bán đã gồm VAT (LE 20/12/2026): VAT trên SO (và DO lấy từ SO) mặc định 0%.
    // Mức mặc định > 0 admin đặt trước đây chuyển thành thuế suất thực để tính ngược (inclRate).
    if ((catKey === 'soLine' || catKey === 'soHead') && isVatField(f) && Number(f.default || 0) !== 0) {
      if (!(Number(f.inclRate) > 0)) f.inclRate = Number(f.default);
      f.default = 0;
    } else if ((catKey === 'soLine' || catKey === 'soHead') && isVatField(f) && (f.default === undefined || f.default === '')) f.default = 0;
    // Trường có sẵn mà danh sách chọn cố định trong code (vd. Kiện / Xá) thì không thêm lựa chọn
    if (f.builtin && sys.get(f.key)?.options && !sys.get(f.key).addable) f.fixedChoices = true;
    else if (canChoose(f) && extra?.[f.key]?.length) f.options = [...new Set([...(f.options || []), ...parseChoices(extra[f.key].join(','), f.type)])];
  }
  return out;
}

export function applyComputed(fields, row) {
  const r = { ...row };
  for (const f of fields) if (f.computed) r[f.key] = f.computed(r);
  return r;
}

// Mặc định ngày: 'today' = hôm nay, 'today+3' = 3 ngày sau
export function resolveDefault(v) {
  const m = typeof v === 'string' && v.match(/^today([+-]\d+)?$/);
  if (!m) return v;
  const d = new Date(Date.now() + 7 * 3600e3 + Number(m[1] || 0) * 864e5); // giờ Việt Nam
  return d.toISOString().slice(0, 10);
}
export const DATE_DEFAULTS = [['today', 'Hôm nay'], ['today+1', 'Ngày mai'], ['today+2', 'Sau 2 ngày'], ['today+3', 'Sau 3 ngày'], ['today+7', 'Sau 7 ngày'], ['today+30', 'Sau 30 ngày']];
export const canDefault = (f) => !['multiref', 'formula'].includes(f.type) && !f.computed && !f.system;
export const canChoose = (f) => CHOICE_TYPES.includes(f.type) && !f.labels && !f.computed && !f.system;

export function defaultsOf(fields) {
  const r = {};
  for (const f of fields) if (f.default !== undefined && f.default !== '') r[f.key] = resolveDefault(f.default);
  return r;
}

export function safeId(s) {
  // Firestore chỉ cấm '/' trong mã bản ghi (giữ nguyên dấu chấm để email làm mã được)
  const id = String(s ?? '').trim().replace(/\//g, '_').slice(0, 300);
  return id === '.' || id === '..' || /^__.*__$/.test(id) ? `_${id}` : id;
}

export function docIdOf(cat, row) {
  let id = cat.idOf ? cat.idOf(row) : row[cat.idField];
  id = String(id ?? '').trim();
  if (cat.plateId) id = normPlate(id);
  if (cat.upperId) id = id.toUpperCase();
  if (cat.lowerId) id = id.toLowerCase();
  return safeId(id);
}

// Chuẩn hóa giá trị trước khi lưu
export function cleanValue(f, v) {
  if (f.type === 'formula') return v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v);
  if (['number', 'currency', 'percent'].includes(f.type)) return v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v);
  if (f.type === 'checkbox') return !!v;
  if (f.type === 'multiref') return Array.isArray(v) ? v : String(v || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (f.type === 'email') return String(v ?? '').trim().toLowerCase();
  if (f.plate) return normPlate(v);
  if (typeof v === 'string') return v.trim();
  return v ?? '';
}

// Danh sách trường đã gộp → dạng lưu ở settings/fields (giữ trường tự thêm, liên kết, danh sách chọn)
// Kiểu được phép có danh sách giá trị chọn sẵn (vd. VAT 5%, 8%, 10%)
export const CHOICE_TYPES = ['select', 'number', 'percent', 'currency', 'text'];
// Chuỗi "5, 8, 10" → danh sách; kiểu số giữ dạng số
export function parseChoices(text, type) {
  const list = String(text || '').split(',').map((s) => s.trim().replace(/%$/, '').trim()).filter(Boolean);
  return ['number', 'percent', 'currency'].includes(type) ? list.map(Number).filter((x) => Number.isFinite(x)) : list;
}
// Giá trị chữ (vd. VNĐ, USD) gõ vào danh sách chọn của trường kiểu số → bị bỏ; trả về để báo người dùng
export function badChoices(text, type) {
  if (!['number', 'percent', 'currency'].includes(type)) return [];
  return String(text || '').split(',').map((s) => s.trim().replace(/%$/, '').trim()).filter((s) => s && !Number.isFinite(Number(s)));
}
export function toStored(list) {
  // Cột tính ngược VAT (virtual) do chương trình tự thêm, không lưu
  return list.filter((f) => !f.virtual).map((f) => {
    const o = { key: f.key, label: String(f.label || '').trim(), required: !!f.required, hidden: !!f.hidden };
    if (f.options?.length && canChoose(f)) o.options = f.options;
    if (f.default !== undefined && f.default !== '') o.default = f.default;
    if (f.width) o.width = f.width;
    if (f.height) o.height = f.height;
    if (Number(f.inclRate) > 0) o.inclRate = Number(f.inclRate);
    if (f.custom) Object.assign(o, { custom: true, type: f.type, ...(f.ref ? { ref: f.ref } : {}), ...(f.link ? { link: f.link } : {}),
      ...(f.type === 'formula' ? { formula: f.formula || '', resultType: f.resultType || 'number' } : {}), ...(f.viewers?.length ? { viewers: f.viewers } : {}), ...(f.salesSees ? { salesSees: true } : {}) });
    return o;
  });
}

// Tạm tắt tự điền giá bán theo mã hàng (Giá hiện tại của danh mục mã hàng) vào đơn: hệ thống giá chưa đồng bộ
// (LE, 06/12/2026). Khi dùng chung 1 hệ thống thì đổi thành true để trường liên kết "Mã hàng → Giá" tự điền lại.
export const AUTO_ITEM_PRICE = false;
const skipLink = (f) => !AUTO_ITEM_PRICE && f.link?.via === 'item' && ['price', 'priceOld'].includes(f.link.field);

// Trường liên kết: chọn bản ghi ở trường `via` (vd. khách hàng) thì tự lấy giá trị từ trường tương ứng của bản ghi đó
export function linkPatch(fields, via, rec) {
  const p = {};
  for (const f of fields) {
    if (f.link?.via !== via || skipLink(f)) continue;
    const v = rec ? rec[f.link.field] ?? '' : '';
    // Bản ghi liên kết chưa có giá trị (vd. mã hàng chưa khai VAT): giữ giá trị mặc định của trường thay vì xóa trắng
    p[f.key] = v === '' && f.default !== undefined && f.default !== '' ? resolveDefault(f.default) : v;
  }
  return p;
}
// Chỉ điền các trường liên kết đang trống (dùng khi giá trị mặc định / dữ liệu danh mục vừa tải xong)
export function fillEmptyLinks(fields, row, recFor) {
  const p = {};
  for (const f of fields) {
    if (!f.link || skipLink(f) || (row[f.key] !== undefined && row[f.key] !== '' && row[f.key] !== null)) continue;
    const rec = recFor(f.link.via);
    if (rec && rec[f.link.field] !== undefined && rec[f.link.field] !== '') p[f.key] = rec[f.link.field];
  }
  return p;
}

// Trường chỉ người được chỉ định xem (email hoặc mã vai trò); quản trị luôn xem được
// salesSees: sale phụ trách của đơn cũng xem được giá trị trong đơn của mình (vd. Giá bán)
export const isPrivate = (f) => !!(f.custom && (f.viewers?.length || f.salesSees) && f.type !== 'formula');
// 'sale_admin' = Sale quản trị (kinh doanh được tích "xem đơn của mọi sale"), vd. chỉ sale quản trị xem Giá mua
export const SALE_ADMIN = 'sale_admin';
// 'ke_hoach' = người dùng tích "Kế hoạch" (vai trò Kinh doanh): mua – bán – phân bổ, xem giá mua (LE 20/12/2026)
export const PLANNER = 'ke_hoach';
export const isViewer = (f, me) => !!(me.isAdmin || f.viewers?.includes(me.email) || f.viewers?.includes(me.role) || (me.saleAdmin && f.viewers?.includes(SALE_ADMIN))
  || (me.planner && f.viewers?.includes(PLANNER)));
export function canSeeField(f, me) {
  if (!isPrivate(f) || isViewer(f, me)) return true;
  return !!(f.salesSees && me.role === 'kinh_doanh' && me.ownSale !== false);
}
// Lọc trường người dùng được xem. Trường công thức chỉ hiện khi xem được mọi trường nó dùng
export function visibleFields(list, me, ...others) {
  const find = fieldResolver(list, ...others);
  const vis = (f, depth = 0) => {
    if (!canSeeField(f, me)) return false;
    if (f.type !== 'formula' || depth > 5) return true;
    try {
      return refsOf(parseFormula(f.formula)).every((r) => { const x = find(r.replace(/^SUM:/, '')); return !x || vis(x, depth + 1); });
    } catch { return true; }
  };
  return list.filter((f) => vis(f));
}

// Lựa chọn độ rộng / cao trường (px). Rộng ≥ 900 = cả dòng
export const WIDTH_OPTS = [[0, 'Tự động'], [120, 'Hẹp'], [200, 'Vừa'], [320, 'Rộng'], [480, 'Rất rộng (2 cột)'], [720, '3 cột'], [900, 'Cả dòng']];
export const HEIGHT_OPTS = [[0, 'Tự động'], [38, '1 dòng'], [60, '2 dòng'], [84, '3 dòng'], [130, '5 dòng'], [200, '8 dòng']];

// Lựa chọn thêm nhanh trên form (nút + cạnh ô danh sách chọn): ai nhập đơn / phiếu cũng thêm được, không phải vào Sửa trường
export async function addChoice(f, value) {
  const { doc, setDoc, arrayUnion } = await import('firebase/firestore');
  const { db } = await import('../firebase');
  await setDoc(doc(db, 'settings', 'choices'), { [f.form]: { [f.key]: arrayUnion(value) } }, { merge: true });
}
// Sửa / xóa 1 lựa chọn đã có (nút ✏ cạnh ô danh sách chọn). newV '' = xóa lựa chọn.
// Đổi ở cả lựa chọn thêm nhanh (settings/choices) và danh sách chọn đã lưu ở Sửa trường (settings/fields).
// Bản ghi cũ đã lưu giá trị cũ giữ nguyên.
export async function editChoice(f, oldV, newV) {
  const { doc, getDoc, setDoc } = await import('firebase/firestore');
  const { db } = await import('../firebase');
  const swap = (list) => [...new Set((list || []).flatMap((x) => (String(x) === String(oldV) ? (newV === '' ? [] : [newV]) : [x])))];
  let hit = false;
  const ch = (await getDoc(doc(db, 'settings', 'choices'))).data()?.[f.form]?.[f.key];
  if (ch?.some((x) => String(x) === String(oldV))) {
    await setDoc(doc(db, 'settings', 'choices'), { [f.form]: { [f.key]: swap(ch) } }, { merge: true });
    hit = true;
  }
  const stored = (await getDoc(doc(db, 'settings', 'fields'))).data()?.[f.form];
  const sf = Array.isArray(stored) ? stored.find((x) => x.key === f.key) : null;
  if (sf?.options?.some((x) => String(x) === String(oldV))) {
    await setDoc(doc(db, 'settings', 'fields'), { [f.form]: stored.map((x) => (x.key === f.key ? { ...x, options: swap(x.options) } : x)) }, { merge: true });
    hit = true;
  }
  if (!hit) throw new Error(`Lựa chọn "${oldV}" có sẵn trong chương trình, không sửa được ở đây.`);
}
// Sau khi Sửa trường lưu danh sách chọn (đã gồm các lựa chọn thêm nhanh) thì bỏ phần thêm nhanh để xóa lựa chọn được
export async function clearChoices(...forms) {
  const { doc, setDoc, deleteField } = await import('firebase/firestore');
  const { db } = await import('../firebase');
  try { await setDoc(doc(db, 'settings', 'choices'), Object.fromEntries(forms.map((k) => [k, deleteField()])), { merge: true }); } catch { /* chưa có quyền: bỏ qua */ }
}

// Đặt giá trị mặc định / thuế suất tính ngược ngay tại ô chọn (nút ★ cạnh ô VAT). all: fieldsOf(f.form)
export async function setFieldProp(f, all, patch) {
  const { doc, setDoc } = await import('firebase/firestore');
  const { db } = await import('../firebase');
  const list = toStored(all.map((y) => (y.key === f.key ? { ...y, ...patch } : y)))
    // Bỏ mặc định của trường có sẵn (vd. Đơn vị tiền tệ = VNĐ): lưu '' để không quay lại mặc định trong code
    .map((o) => (o.key === f.key && patch.default === '' && f.builtin ? { ...o, default: '' } : o));
  // Firestore không nhận undefined: bỏ hết trước khi ghi
  await setDoc(doc(db, 'settings', 'fields'), { [f.form]: JSON.parse(JSON.stringify(list)) }, { merge: true });
}
