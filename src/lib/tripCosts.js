import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { evalTree, fieldResolver, parseFormula, refsOf } from './formula';

// ============================================================================
// Chi phí chuyến xe (LE 15/12/2026), chia khung:
//  1. Cước: Đơn giá, % hỗ trợ dầu, Phụ thu vé, Phụ thu hạ rỗng xa và BOT, Neo xe
//       Cước vận chuyển = Đơn giá × (1 + % hỗ trợ dầu) + Phụ thu vé + Phụ thu hạ rỗng xa và BOT + Neo xe (+ phụ thu tự thêm)
//  2. Chi hộ: Phí hạ, Phí nâng, Phí cược cont (mỗi phí 1 số hóa đơn chi hộ); Tổng chi hộ = tổng các phí
//  3. Phí bốc xếp   4. Phí khác (số tiền + lý do)
//  (Phí tờ khai: nhập ở 🛃 Khai Hải Quan, chỉ đơn vị khai HQ thấy, không nằm trong chi phí chuyến)
//  Tổng chi phí = Cước vận chuyển + Tổng chi hộ + Phí bốc xếp + Phí khác.
// Mã trường giữ như cũ để chuyến cũ vẫn đúng: freight (Cước vận chuyển cũ → Đơn giá), offRoute (Phụ thu hạ rỗng trái tuyến →
// hạ rỗng xa và BOT), liftOff / liftOn / contDeposit (trước ở Phí khác → Chi hộ), chiHo (Phí chi hộ cũ: chỉ hiện khi chuyến có số).
// Quản trị tự thêm khoản, đặt công thức, đổi tên, ẩn ở settings/tripCostFields { extra, over, order }.
// ============================================================================
const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
// Nhóm chọn được cho khoản tự thêm (và khung trên form)
export const COST_GROUPS = { surcharge: 'Cước (phụ thu, cộng vào cước vận chuyển)', chiho: 'Chi hộ (có số hóa đơn chi hộ)', boc: 'Phí bốc xếp', fee: 'Phí khác' };
export const GROUP_TOTAL = { surcharge: 'Tổng phụ thu', chiho: 'Tổng chi hộ', boc: 'Tổng phí bốc xếp', fee: 'Tổng phí khác' };
export const BASE_COST_FIELDS = [
  { key: 'freight', label: 'Đơn giá', group: 'base', alias: ['Cước vận chuyển', 'Cước'] },
  { key: 'fuelPct', label: '% hỗ trợ dầu', group: 'pct', type: 'percent' },
  { key: 'ticket', label: 'Phụ thu vé', group: 'surcharge' },
  { key: 'offRoute', label: 'Phụ thu hạ rỗng xa và BOT', group: 'surcharge', alias: ['Phụ thu hạ rỗng trái tuyến'] },
  { key: 'parking', label: 'Neo xe', group: 'surcharge' },
  { key: 'liftOff', label: 'Phí hạ', group: 'chiho', inv: 'hạ', alias: ['Phí hạ rỗng'] },
  { key: 'liftOn', label: 'Phí nâng', group: 'chiho', inv: 'nâng' },
  { key: 'contDeposit', label: 'Phí cược cont', group: 'chiho', inv: 'cược' },
  { key: 'chiHo', label: 'Phí chi hộ (cũ)', group: 'chiho', legacy: true, alias: ['Phí chi hộ'] },
  { key: 'bocXep', label: 'Phí bốc xếp', group: 'boc' },
  // LE 17/12/2026: vận tải nhập phí tờ khai ngay ở form cước (cộng vào tổng chi phí chuyến, có cột riêng trong báo cáo / bảng kê)
  { key: 'customsFee', label: 'Phí tờ khai', group: 'fee', alias: ['Phí khai hải quan'] },
  { key: 'other', label: 'Phí khác', group: 'fee' },
];
// Tên cũ của khoản có sẵn: cấu hình còn lưu tên cũ thì lấy tên mới
const OLD_LABELS = { freight: 'Cước vận chuyển', offRoute: 'Phụ thu hạ rỗng trái tuyến', liftOff: 'Phí hạ rỗng', chiHo: 'Phí chi hộ' };
// Số liệu của chuyến dùng được trong công thức
export const TRIP_VARS = [{ key: '_tons', label: 'Số lượng (tấn)' }, { key: '_kg', label: 'Số lượng (kg)' }];
const GROUPS = ['base', 'pct', 'surcharge', 'chiho', 'boc', 'fee'];
// Chữ sau "Số hóa đơn" của 1 khoản chi hộ: hạ / nâng / cược / tên khoản tự thêm
export const invWord = (f) => f.inv || String(f.label || '').replace(/^phí\s+/i, '').trim().toLowerCase();

export function useCostConfig() {
  const [cfg, setCfg] = useState({ extra: [], groups: {}, over: {}, order: [] });
  useEffect(() => onSnapshot(doc(db, 'settings', 'tripCostFields'), (s) => {
    const d = s.exists() ? s.data() : {};
    setCfg({ extra: d.extra || [], groups: d.groups || {}, over: d.over || {}, order: d.order || [] });
  }, () => {}), []);
  return cfg;
}
// Danh sách trường chi phí đang dùng (gốc + tự thêm; bỏ trường ẩn), theo khung: cước, %, phụ thu, chi hộ, bốc xếp, phí khác
export function useCostFields() {
  const cfg = useCostConfig();
  return costFieldsWith(cfg).filter((f) => !f.hidden);
}
// Mọi trường (kể cả trường ẩn) sau khi áp cấu hình: đổi tên, công thức, ẩn, thứ tự. Khoản có sẵn giữ đúng khung theo mẫu mới
export function costFieldsWith({ extra = [], over = {}, order = [] } = {}) {
  const base = BASE_COST_FIELDS.map((f) => {
    const o = over[f.key] || {};
    const lb = String(o.label || '').trim();
    return { ...f, base: true, label: lb && lb !== OLD_LABELS[f.key] ? lb : f.label, ...(o.formula ? { formula: o.formula } : {}), hidden: !!o.hidden };
  });
  const ex = extra.filter((f) => f.key && f.label && !BASE_COST_FIELDS.some((b) => b.key === f.key)).map((f) => ({ ...f, group: COST_GROUPS[f.group] ? f.group : 'fee' }));
  const idx = new Map(order.map((k, i) => [k, i]));
  const all = [...base, ...ex].map((f, i) => ({ f, w: idx.has(f.key) ? idx.get(f.key) : 1000 + i })).sort((a, b) => a.w - b.w).map((x) => x.f);
  return GROUPS.flatMap((g) => all.filter((f) => f.group === g));
}
// Tìm trường theo tên trong công thức (kể cả tên cũ, để công thức đã đặt vẫn chạy)
const lc = (x) => String(x || '').trim().toLowerCase();
function costResolver(fields) {
  const find = fieldResolver(fields, TRIP_VARS);
  return (name) => find(name) || fields.find((f) => (f.alias || []).some((a) => lc(a) === lc(name))) || null;
}

// Kiểm tra công thức: trả về '' nếu đúng, ngược lại là lỗi
export function checkCostFormula(src, fields, selfKey) {
  try {
    const find = costResolver(fields);
    for (const r of refsOf(parseFormula(src))) {
      const f = find(String(r).replace(/^SUM:/, ''));
      if (!f) return `Không có trường [${r}]. Dùng tên trường chi phí hoặc [Số lượng (tấn)].`;
      if (f.key === selfKey) return 'Công thức không được dùng chính trường này.';
    }
    return '';
  } catch (e) { return e.message; }
}

// Tính trường công thức + các tổng từ các ô đã nhập. ctx: { kg } của chuyến
export function calcCosts(c = {}, fields = BASE_COST_FIELDS, ctx = {}) {
  const v = { ...c };
  const fs = fields.filter((f) => f.formula);
  if (fs.length) {
    const find = costResolver(fields);
    const trip = { _kg: n(ctx.kg), _tons: n(ctx.kg) / 1000 };
    const get = (name) => { const f = find(name); if (!f) return 0; if (f.key in trip) return trip[f.key]; return f.type === 'percent' ? n(v[f.key]) / 100 : n(v[f.key]); };
    // Vài lượt để công thức dùng kết quả công thức khác
    for (let i = 0; i < 3; i++) for (const f of fs) { try { v[f.key] = Math.round(evalTree(parseFormula(f.formula), get)); } catch { v[f.key] = 0; } }
  }
  const sumOf = (g) => fields.filter((f) => f.group === g).reduce((s, f) => s + n(v[f.key]), 0);
  const fuel = Math.round(n(v.freight) * n(v.fuelPct) / 100);
  const surcharge = sumOf('surcharge');
  const chiho = sumOf('chiho');
  const boc = sumOf('boc');
  const fees = sumOf('fee');
  const freightTotal = n(v.freight) + fuel + surcharge;
  return { ...Object.fromEntries(fs.map((f) => [f.key, v[f.key]])), fuel, surcharge, freightTotal, chiho, boc, fees, total: freightTotal + chiho + boc + fees };
}
// Tổng cước vận chuyển của chuyến (đã lưu; chuyến cũ: chỉ có cước)
export const freightTotalOf = (c) => (c ? (c.freightTotal != null ? n(c.freightTotal) : n(c.freight)) : 0);
// Tổng 1 nhóm của chuyến theo cấu hình trường hiện tại
export const groupTotalOf = (c, fields, g) => (c ? fields.filter((f) => f.group === g).reduce((s, f) => s + n(c[f.key]), 0) : 0);
// Dòng "Hóa đơn chi hộ" của chuyến: ["Số hóa đơn hạ: 12345", "Số hóa đơn nâng: 4567", …]
export function chihoInvLines(c, fields) {
  const m = c?.chihoInv || {};
  return fields.filter((f) => f.group === 'chiho' && String(m[f.key] || '').trim()).map((f) => `Số hóa đơn ${invWord(f)}: ${String(m[f.key]).trim()}`);
}
