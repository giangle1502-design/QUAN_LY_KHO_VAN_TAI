// Nhập PO từ sheet "MUA" của file MUA 2026.xlsm (LE 14/12/2026, thay cách đọc COST CONT trước đây):
//  - Mỗi dòng sheet MUA (Số CT, Pháp nhân, Hình thức, MÃ NCC, MÃ HÀNG, SỐ LƯỢNG (KG) tổng, ĐƠN GIÁ (USD), TỶ GIÁ, thông tin LC / tờ khai…) = 1 PO.
//  - Cột "Cầm hàng": Cầm hàng = HTC, Không = KTC (TTHH khi nhập).
import * as XLSX from 'xlsx';
import { norm } from './utils';
import { toNumber, toYmd } from './excel';

export const MUA_DEST = 'KHO ĐỨC HÒA 1';
// Điểm giao nhận: tên mới và tên cũ
export const MUA_DESTS = ['KHO ĐỨC HÒA 1', 'KHO VAP'];
// Kho nhập theo pháp nhân ghi trong file (VAP / PLA / DAM)
export const MUA_WH = { VAP: 'VAPD', PLA: 'PLAD', DAM: 'DKDH' };
// Cột Hình thức vận chuyển: pallet / kiện → Kiện, xá → Xá
export function packingOf(v) {
  const k = norm(v);
  if (!k) return '';
  if (k.includes('pallet') || k.includes('kien')) return 'Kiện';
  if (/^xa\b/.test(k) || k === 'xa') return 'Xá';
  return '';
}

const MUA = {
  bct: ['so ct', 'bct', 'so bct'], company: ['phap nhan'], importKind: ['hinh thuc'], supplier: ['ma ncc'], supplierName: ['ten ncc'],
  item: ['ma hang'], itemName: ['ten hang'], qty: ['so luong (kg)', 'so luong'], price: ['don gia (usd)', 'don gia'], fx: ['ty gia (vnd)', 'ty gia'],
  contractDate: ['ngay hd'], contractNo: ['ma hd'], origin: ['orig'], bank: ['bank gd'], lcDate: ['date lc'], lcNo: ['lc no.', 'lc no'],
  customsDate: ['date khai hq'], customsNo: ['so to khai'], port: ['cang nhap'], shippingLine: ['hang tau'], bookingNo: ['book no'],
  eta: ['eta'], bctNote: ['ghi chu bct'], paymentDue: ['han tt'], paymentTerm: ['payment term'], incoterm: ['inco term', 'incoterm'],
  lcStatus: ['lc status'], pledge: ['cam hang'], customsStatus: ['tt to khai'], localFee: ['phi local'], localFeeInvoice: ['hd phi local'],
  insuranceFee: ['phi bao hiem'], insuranceInvoice: ['hoa don phi bh'],
};
// Trường thông tin nhập khẩu của PO (catalogs PO_IMPORT_FIELDS) lấy từ sheet MUA
export const MUA_HEAD_KEYS = ['importKind', 'contractDate', 'contractNo', 'origin', 'bank', 'lcDate', 'lcNo', 'customsDate', 'customsNo', 'port', 'shippingLine',
  'bookingNo', 'bctNote', 'paymentDue', 'paymentTerm', 'incoterm', 'lcStatus', 'pledge', 'customsStatus', 'customsLane', 'localFee', 'localFeeInvoice', 'insuranceFee', 'insuranceInvoice'];
const DATE_KEYS = ['contractDate', 'lcDate', 'customsDate', 'paymentDue', 'eta', 'deliveryDate'];
const NUM_KEYS = ['localFee', 'insuranceFee'];

// Cột "Hàng cầm" của COST CONT → TTHH khi nhập: Cầm hàng = HTC, Không (hoặc 0) = KTC, trống = chưa rõ
export function goodsStatusOf(v) {
  const k = norm(v);
  if (!k) return '';
  if (k === '0' || k.includes('khong')) return 'KTC';
  if (k.includes('cam') || k === 'co' || k === 'x') return 'HTC';
  return '';
}

// BCT: 1429 (số) = "1429"; "599.1" giữ nguyên
export function bctKey(v) {
  if (v == null) return '';
  if (typeof v === 'number') return String(v);
  const s = String(v).trim();
  return /^\d+(\.\d+)?$/.test(s) ? String(Number(s)) : s.toUpperCase();
}
// Khóa so khớp điểm giao: bỏ dấu, Ð (chữ Latin giống Đ) → d, ký tự không phải chữ / số → khoảng trắng
export const destKey = (v) => norm(String(v ?? '').replace(/[\u00D0\u00F0\u0189]/g, 'd').replace(/[\u00A0\u200B\uFEFF]/g, ' ')).replace(/[^a-z0-9]+/g, ' ').trim();
const findSheet = (wb, ...names) => wb.SheetNames.find((x) => names.includes(norm(x)));

// Dòng tiêu đề: dòng đầu (trong 10 dòng) có đủ các cột cần
function table(ws, spec, need) {
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  for (let h = 0; h < Math.min(10, rows.length); h++) {
    const heads = rows[h].map((x) => norm(x));
    const col = {};
    for (const [k, alts] of Object.entries(spec)) {
      let i = -1;
      for (const a of alts) { i = heads.indexOf(a); if (i >= 0) break; }
      col[k] = i;
    }
    if (need.every((k) => col[k] >= 0)) return { col, rows: rows.slice(h + 1).map((r, j) => ({ r, rowNo: h + j + 2 })) };
  }
  return null;
}
const cell = (t, x, k) => (t.col[k] >= 0 ? x.r[t.col[k]] : '');
const txt = (v) => (v instanceof Date ? toYmd(v) : String(v ?? '').trim());

// Đọc sheet "MUA" (LE 14/12/2026: PO giống sheet MUA, chỉ lấy số lượng tổng): mỗi dòng (Số CT × Mã hàng) = 1 PO đề xuất.
// Chia cont không làm ở PO nữa: kế toán chia ở Kế hoạch phân bổ (theo sheet COST CONT, tìm theo số tờ khai).
export function parseMuaSheet(wb) {
  const ms = findSheet(wb, 'mua');
  if (!ms) throw new Error(`File cần có sheet "MUA" (đang có: ${wb.SheetNames.join(', ')}).`);
  const mt = table(wb.Sheets[ms], MUA, ['bct', 'item']);
  if (!mt) throw new Error('Sheet MUA thiếu cột Số CT hoặc MÃ HÀNG.');
  const out = [];
  for (const x of mt.rows) {
    const bct = bctKey(cell(mt, x, 'bct'));
    const item = txt(cell(mt, x, 'item')).toUpperCase();
    if (!bct || !item) continue;
    const head = {};
    for (const k of MUA_HEAD_KEYS) {
      const v = cell(mt, x, k);
      if (DATE_KEYS.includes(k)) head[k] = toYmd(v);
      else if (NUM_KEYS.includes(k)) head[k] = toNumber(v) ?? '';
      else head[k] = txt(v);
    }
    out.push({
      rowNo: x.rowNo, bct, company: txt(cell(mt, x, 'company')).toUpperCase(),
      supplier: txt(cell(mt, x, 'supplier')).toUpperCase(), supplierName: txt(cell(mt, x, 'supplierName')),
      item, itemName: txt(cell(mt, x, 'itemName')).replace(/\s+/g, ' '),
      qtyKg: toNumber(cell(mt, x, 'qty')) || 0, price: toNumber(cell(mt, x, 'price')) ?? '', fx: toNumber(cell(mt, x, 'fx')) ?? '',
      eta: toYmd(cell(mt, x, 'eta')), contractDate: toYmd(cell(mt, x, 'contractDate')),
      goodsStatus: goodsStatusOf(cell(mt, x, 'pledge')), head,
    });
  }
  return { rows: out, sheet: ms };
}

export async function readMuaFile(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  return parseMuaSheet(wb);
}

// Giá trị chọn trong danh sách (vd. "Da khai" → "Đã khai") theo tên không dấu
export function pickOption(v, options = []) {
  if (!v) return v;
  const k = norm(v);
  return options.find((o) => norm(o) === k) || v;
}


// Tình trạng LC / tờ khai tự theo số (LE 15/12/2026): có Số LC = Đã mở, chưa có = Chưa mở (giữ "Đã thanh toán" nếu đã chọn);
// có Số tờ khai = Đã khai, chưa có = Chưa khai (giữ "Đã thông quan" nếu đã chọn). Trả về các trường cần đổi.
export function autoPoStatus(h = {}) {
  const out = {};
  const lc = String(h.lcNo ?? '').trim();
  const lcS = h.lcStatus || '';
  if (lc ? !lcS || norm(lcS) === 'chua mo' : lcS !== 'Chưa mở') out.lcStatus = lc ? 'Đã mở' : 'Chưa mở';
  const tk = String(h.customsNo ?? '').trim();
  const tkS = h.customsStatus || '';
  if (tk ? !tkS || norm(tkS) === 'chua khai' : tkS !== 'Chưa khai') out.customsStatus = tk ? 'Đã khai' : 'Chưa khai';
  return out;
}
