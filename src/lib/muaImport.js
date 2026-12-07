// Nhập PO từ file MUA 2026.xlsm (LE, 04/12/2026):
//  - Mỗi dòng sheet "COST CONT" có ĐIỂM GIAO chứa "ĐỨC HÒA 1" (trước 05/12/2026 ghi "KHO VAP") là 1 cont → 1 dòng PO, Số lượng = SỐ LƯỢNG 1 CONT.
//  - Kho nhập theo cột PHÁP NHÂN (LE 05/12/2026): VAP → VAPD, PLA → PLAD, DAM → DKDH (MUA_WH).
//  - Cột "Hình thức vận chuyển": pallet → Kiện, xá → Xá (dòng trống lấy theo dòng khác cùng BCT).
//  - Tìm thông tin mua ở sheet "MUA" theo BCT (cột Số CT), ưu tiên dòng cùng MÃ HÀNG:
//    Nhà cung cấp = MÃ NCC, Đơn giá = ĐƠN GIÁ (USD), Tỷ giá = TỶ GIÁ (VNĐ), Tên hàng, thông tin nhập khẩu (LC, tờ khai…).
//  - Các cont cùng BCT + pháp nhân + NCC gộp thành 1 PO (Số Ecount / Số CT = BCT), tiền tệ USD.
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

const COST = {
  bct: ['bct', 'so bct', 'so ct'], company: ['phap nhan'], supplier: ['ncc', 'ma ncc'], item: ['ma hang'],
  qty: ['so luong 1 cont'], contType: ['loai cont'], contNo: ['so cont'], deliveryDate: ['ngay giao'], dest: ['diem giao'],
  pledged: ['hang cam'], packing: ['hinh thuc van chuyen'], pickup: ['diem lay cont'], carrier: ['nha van chuyen'], customsNo: ['so to khai'], customsDate: ['ngay khai'], customsLane: ['luong khai'], shippingLine: ['hang tau'], bookingNo: ['so bill'],
};
const MUA = {
  bct: ['so ct', 'bct', 'so bct'], company: ['phap nhan'], importKind: ['hinh thuc'], supplier: ['ma ncc'], supplierName: ['ten ncc'],
  item: ['ma hang'], itemName: ['ten hang'], price: ['don gia (usd)', 'don gia'], fx: ['ty gia (vnd)', 'ty gia'],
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

// Đọc workbook → { rows: [dòng cont KHO ĐỨC HÒA 1 / KHO VAP đã ghép MUA], total, dest, sheets }
export function parseMuaWorkbook(wb, dest = MUA_DESTS) {
  const cs = findSheet(wb, 'cost cont');
  const ms = findSheet(wb, 'mua');
  if (!cs || !ms) throw new Error(`File cần có sheet "COST CONT" và sheet "MUA" (đang có: ${wb.SheetNames.join(', ')}).`);
  const ct = table(wb.Sheets[cs], COST, ['bct', 'dest', 'qty']);
  if (!ct) throw new Error('Sheet COST CONT thiếu cột BCT, ĐIỂM GIAO hoặc SỐ LƯỢNG 1 CONT.');
  const mt = table(wb.Sheets[ms], MUA, ['bct']);
  if (!mt) throw new Error('Sheet MUA thiếu cột Số CT (BCT).');
  const byBct = new Map();
  for (const x of mt.rows) {
    const k = bctKey(cell(mt, x, 'bct'));
    if (!k) continue;
    if (!byBct.has(k)) byBct.set(k, []);
    byBct.get(k).push(x);
  }
  // Điểm giao chỉ cần CHỨA "ĐỨC HÒA 1" là nhận (LE 06/12/2026): bỏ qua chữ hoa / thường, dấu, Ð Latin,
  // chữ "KHO" phía trước, mọi chữ / ký tự trước và sau (VD "Kho Đức Hòa 1 - Nhận EIR", "ĐH: DUC HOA 1", "ĐỨCHÒA1").
  // Không nhận "ĐỨC HÒA 10", "ĐỨC HÒA 11"… (số 1 phải đứng riêng).
  const wants = (Array.isArray(dest) ? dest : [dest]).map(destKey).filter(Boolean).map((w) => {
    const core = w.split(' ').length > 2 ? w.replace(/^kho /, '') : w; // "kho duc hoa 1" → "duc hoa 1"; "kho vap" giữ nguyên
    const pat = core.split(' ').map((t) => t.replace(/[^a-z0-9]/g, '')).join(' ?');
    return new RegExp(`(^|[^a-z0-9])${pat}(?![0-9])`);
  });
  const isWanted = (v) => { const k = destKey(v); return !!k && wants.some((re) => re.test(k)); };
  const near = new Map(); // điểm giao gần giống (có "duc hoa" / "kho vap") mà không khớp: báo cho người dùng
  // Hình thức vận chuyển thường chỉ ghi ở dòng đầu của BCT: dòng trống lấy theo BCT
  const packByBct = new Map();
  for (const x of ct.rows) {
    const k = bctKey(cell(ct, x, 'bct')); const p = packingOf(cell(ct, x, 'packing'));
    if (k && p && !packByBct.has(k)) packByBct.set(k, p);
  }
  const out = [];
  let total = 0;
  for (const x of ct.rows) {
    const bct = bctKey(cell(ct, x, 'bct'));
    if (!bct) continue;
    total++;
    if (!isWanted(cell(ct, x, 'dest'))) {
      const k = destKey(cell(ct, x, 'dest'));
      if (/duc ?hoa|kho vap/.test(k)) near.set(txt(cell(ct, x, 'dest')), (near.get(txt(cell(ct, x, 'dest'))) || 0) + 1);
      continue;
    }
    const item = txt(cell(ct, x, 'item')).toUpperCase();
    const cands = byBct.get(bct) || [];
    const m = cands.find((y) => norm(cell(mt, y, 'item')) === norm(item)) || cands[0] || null;
    const mv = (k) => (m ? cell(mt, m, k) : '');
    const head = {};
    for (const k of MUA_HEAD_KEYS) {
      // Cost cont ghi tờ khai / hãng tàu / bill theo từng cont: ưu tiên cost cont khi có
      const v = ['customsNo', 'customsDate', 'customsLane', 'shippingLine', 'bookingNo'].includes(k) && txt(cell(ct, x, k)) ? cell(ct, x, k) : mv(k);
      if (DATE_KEYS.includes(k)) head[k] = toYmd(v);
      else if (NUM_KEYS.includes(k)) head[k] = toNumber(v) ?? '';
      else head[k] = txt(v);
    }
    out.push({
      rowNo: x.rowNo, bct, muaRow: m?.rowNo || null, muaFound: !!m,
      company: (txt(cell(ct, x, 'company')) || txt(mv('company'))).toUpperCase(),
      supplier: (txt(mv('supplier')) || txt(cell(ct, x, 'supplier'))).toUpperCase(), supplierName: txt(mv('supplierName')),
      item: item || txt(mv('item')).toUpperCase(), itemName: txt(mv('itemName')).replace(/\s+/g, ' '),
      qtyKg: toNumber(cell(ct, x, 'qty')) || 0, price: toNumber(mv('price')) ?? '', fx: toNumber(mv('fx')) ?? '',
      goodsStatus: goodsStatusOf(cell(ct, x, 'pledged')), pledgedRead: txt(cell(ct, x, 'pledged')),
      packing: packingOf(cell(ct, x, 'packing')) || packByBct.get(bct) || '', packingRead: txt(cell(ct, x, 'packing')),
      contNo: txt(cell(ct, x, 'contNo')).toUpperCase(), contType: txt(cell(ct, x, 'contType')),
      deliveryDate: toYmd(cell(ct, x, 'deliveryDate')), eta: toYmd(mv('eta')), dest: txt(cell(ct, x, 'dest')), head,
      pickup: txt(cell(ct, x, 'pickup')), carrierRead: txt(cell(ct, x, 'carrier')),
    });
  }
  // Thống kê điểm giao của file (để biết vì sao không có dòng nào)
  const dests = new Map();
  for (const x of ct.rows) { const v = txt(cell(ct, x, 'dest')); if (v) dests.set(v, (dests.get(v) || 0) + 1); }
  return { rows: out, total, dest: (Array.isArray(dest) ? dest : [dest]).join(' / '), sheets: { cost: cs, mua: ms }, near: [...near], destCount: dests.size,
    sampleDests: [...dests].sort((a, b) => b[1] - a[1]).slice(0, 8) };
}

export async function readMuaFile(file, dest) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  return parseMuaWorkbook(wb, dest);
}

// Giá trị chọn trong danh sách (vd. "Da khai" → "Đã khai") theo tên không dấu
export function pickOption(v, options = []) {
  if (!v) return v;
  const k = norm(v);
  return options.find((o) => norm(o) === k) || v;
}

// ---------------------------------------------------------------------------
// Bổ sung số cont cho PO đã có (LE 07/12/2026). rows = dòng cont đã đọc từ file (bct, item / itemRead, qtyKg, contNo, contType, dueDate).
// Mỗi dòng PO chưa có số cont:
//  1. ghi chú dòng có "Cont XXXX1234567" (PO nhập từ file trước đây) → lấy số đó
//  2. cont cùng BCT (Số Ecount của PO) + cùng mã hàng chưa nằm ở PO nào: ưu tiên cùng kg + cùng ngày giao, rồi cùng kg,
//     rồi BCT chỉ còn đúng 1 cont của mã đó. Không chắc thì không đề xuất (ghi lý do).
// PO đã có cont ở dòng nhưng ô Số cont phần Vận tải trống → đề xuất ghi vào ô đó.
// ---------------------------------------------------------------------------
const CONT_RE = /\b([A-Z]{4}\s?\d{6,7})\b/i;
const itemKey = (v) => String(v || '').toUpperCase().replace(/[\s\-_.]/g, '');
export function planContFill(rows, orders) {
  const pos = orders.filter((o) => o.type === 'PO' && o.status !== 'cancelled').sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const used = new Set();
  for (const o of pos) {
    for (const l of o.lines || []) if (l.contNo) used.add(String(l.contNo).trim().toUpperCase());
    for (const c of String(o.transport?.contNo || '').split(/[,;\n]+/)) if (c.trim()) used.add(c.trim().toUpperCase());
  }
  const byBct = new Map();
  for (const r of rows) {
    if (!r.contNo) continue;
    if (!byBct.has(r.bct)) byBct.set(r.bct, []);
    byBct.get(r.bct).push(r);
  }
  const out = [];
  for (const o of pos) {
    const bcts = String(o.refNo || '').split(/[,;]+/).map((x) => bctKey(x.trim())).filter(Boolean);
    const cands = bcts.flatMap((b) => byBct.get(b) || []);
    const inFile = cands.length > 0;
    let lineHas = false;
    for (const l of o.lines || []) {
      if (String(l.contNo || '').trim()) { lineHas = true; continue; }
      const base = { key: `${o.id}#${l.no}`, poId: o.id, status: o.status, company: o.company || '', refNo: o.refNo || '', lineNo: l.no, item: l.item, qtyKg: Number(l.qtyKg) || 0, due: l.dueDate || o.dueDate || '' };
      const m = String(l.note || '').match(CONT_RE);
      if (m) {
        const c = m[1].replace(/\s/g, '').toUpperCase();
        used.add(c);
        out.push({ ...base, cont: c, how: 'Ghi chú dòng' });
        continue;
      }
      if (!inFile) continue; // PO không có BCT trong file: bỏ qua
      const free = cands.filter((r) => !used.has(r.contNo) && itemKey(r.item || r.itemRead) === itemKey(l.item));
      const kgEq = (r) => Math.abs((Number(r.qtyKg) || 0) - base.qtyKg) < 0.5;
      const sameDay = free.filter((r) => kgEq(r) && r.dueDate && r.dueDate === base.due);
      let pick = sameDay[0]; let how = sameDay.length > 1 ? `Cùng BCT, mã, kg, ngày giao (1 trong ${sameDay.length} cont giống nhau)` : 'Cùng BCT, mã, kg, ngày giao';
      if (!pick && free.filter(kgEq).length) { pick = free.find(kgEq); how = free.filter(kgEq).length === 1 ? 'Cùng BCT, mã, kg' : 'Cùng BCT, mã, kg (nhiều cont cùng kg: kiểm tra lại)'; }
      if (!pick && free.length === 1) { pick = free[0]; how = 'BCT chỉ còn 1 cont mã này (kg khác)'; }
      if (pick) { used.add(pick.contNo); out.push({ ...base, cont: pick.contNo, contType: pick.contType, how, warn: how.includes('kiểm tra') || how.includes('kg khác') }); }
      else out.push({ ...base, cont: '', how: free.length ? `Có ${free.length} cont, không chắc cont nào` : 'Không còn cont trống của mã này trong file' });
    }
    if (lineHas && !String(o.transport?.contNo || '').trim() && !out.some((x) => x.poId === o.id)) {
      const cs = [...new Set((o.lines || []).map((l) => String(l.contNo || '').trim().toUpperCase()).filter(Boolean))];
      out.push({ key: `${o.id}#head`, poId: o.id, status: o.status, company: o.company || '', refNo: o.refNo || '', lineNo: null, item: [...new Set((o.lines || []).map((l) => l.item))].join(', '),
        qtyKg: (o.lines || []).reduce((a, l) => a + (Number(l.qtyKg) || 0), 0), due: o.dueDate || '', cont: cs.join(', '), how: 'Dòng đã có cont, ghi thêm vào ô Số cont phần Vận tải', head: true });
    }
  }
  return out;
}
