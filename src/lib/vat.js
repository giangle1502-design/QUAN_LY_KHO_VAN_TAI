// VAT trên đơn SO / PO (LE 16/12/2026).
// Trường VAT là trường tự thêm (kiểu % hoặc số, danh sách chọn 0 / 5 / 8 / 10 …), nhận theo tên ("VAT", "Thuế GTGT", "Thuế suất").
// Chọn VAT 0% = giá nhập đã bao gồm VAT → thêm các cột tự tính ngược: giá chưa VAT + tiền VAT, cộng lại đúng bằng giá đã gồm VAT.
// Thuế suất thực dùng để tính ngược: inclRate lưu trên trường VAT (quản trị đặt ngay tại ô VAT), chưa đặt thì lấy mức VAT mặc định (> 0), không có thì 8%.
import { norm } from './utils';

const VAT_LABEL = /(^|[^a-z])(vat|gtgt)([^a-z]|$)|thue suat|^thue( ?\(?%\)?)?$/;
export const looksVat = (f) => !!f && !f.virtual && VAT_LABEL.test(norm(f.label));
export const isVatField = (f) => !!f && !!f.custom && looksVat(f) && ['percent', 'number'].includes(f.type);
// Mức VAT có sẵn khi trường VAT chưa có danh sách chọn (để ô VAT luôn là ô chọn có nút + và ☆)
export const VAT_RATES = [0, 5, 8, 10];
// Trường VAT kiểu % / số / chữ chưa có danh sách chọn → dùng 0, 5, 8, 10
export function withVatChoices(f) {
  if (!looksVat(f) || f.options?.length || !['percent', 'number', 'text'].includes(f.type) || f.fixedChoices) return f;
  return { ...f, options: f.type === 'text' ? VAT_RATES.map(String) : [...VAT_RATES], vatFallback: true };
}

export const FALLBACK_INCL_RATE = 8;
// Thuế suất thực (%) dùng tính ngược khi VAT = 0%
export function inclRateOf(f) {
  if (Number(f?.inclRate) > 0) return Number(f.inclRate);
  if (Number(f?.default) > 0) return Number(f.default);
  return FALLBACK_INCL_RATE;
}

// Làm tròn: tiền VNĐ (số nguyên lớn) làm tròn đồng; số lẻ (USD, giá nhỏ) giữ 2 chữ số
const decimalsFor = (g) => (Number.isInteger(Math.round(g * 1e6) / 1e6) && Math.abs(g) >= 1000 ? 0 : 2);
const round = (x, d) => { const k = 10 ** d; return Math.round(x * k) / k; };
// Giá chưa VAT từ giá đã gồm VAT. vat: VAT của dòng (phân số); chỉ tính khi VAT = 0 (giá đã gồm VAT), khác 0 thì để trống
export function vatNet(gross, vat, real) {
  if (Number(vat) !== 0) return NaN;
  return round(gross / (1 + Number(real)), decimalsFor(gross));
}
// Tiền VAT = giá đã gồm VAT − giá chưa VAT (luôn cộng lại đúng bằng giá đã gồm VAT)
export function vatTax(gross, vat, real) {
  const net = vatNet(gross, vat, real);
  return Number.isNaN(net) ? NaN : round(gross - net, decimalsFor(gross));
}

const has = (f, ...words) => words.some((w) => norm(f.label).includes(w));
const isMoney = (f) => f.custom && !f.virtual && !isVatField(f) && (f.type === 'currency' || f.type === 'formula'
  || (['number', 'text'].includes(f.type) && /\b(gia|tien)\b/.test(norm(f.label))));

// Cột tự tính ngược thêm vào dòng hàng SO / PO (không lưu, tính khi hiển thị như trường công thức)
export function vatVirtualFields(formKey, lineFields, headFields = []) {
  if (!['soLine', 'poLine'].includes(formKey)) return [];
  const vat = lineFields.find(isVatField) || headFields.find(isVatField);
  if (!vat) return [];
  const m = lineFields.filter(isMoney);
  const amount = m.find((f) => has(f, 'thanh tien', 'tong tien', 'gia tri')) || m.find((f) => f.type === 'formula' && f.resultType === 'currency');
  const priceWords = formKey === 'poLine' ? ['gia mua', 'gia nhap'] : ['gia ban'];
  const price = m.find((f) => f.type !== 'formula' && has(f, ...priceWords)) || m.find((f) => f.type !== 'formula' && has(f, 'don gia'))
    || m.find((f) => f.type !== 'formula' && has(f, 'gia'));
  const v = vat.type === 'percent' ? `[${vat.key}]` : `[${vat.key}] / 100`;
  const r = inclRateOf(vat) / 100;
  const help = `Chỉ tính khi ${vat.label} = 0% (giá đã gồm VAT): tách ngược theo thuế suất ${inclRateOf(vat)}%. Giá chưa VAT + Tiền VAT = giá đã gồm VAT.`;
  const mk = (key, label, src, fn) => ({ key, label, type: 'formula', resultType: src.type === 'formula' ? src.resultType || 'currency' : 'currency',
    formula: `${fn}([${src.key}], ${v}, ${r})`, custom: true, virtual: true, builtin: false, form: formKey, help });
  const out = [];
  if (price) out.push(mk('vx_price', `${price.label} chưa VAT (tính ngược)`, price, 'VATNET'));
  if (amount) out.push(mk('vx_net', `${amount.label} chưa VAT (tính ngược)`, amount, 'VATNET'), mk('vx_tax', 'Tiền VAT (tính ngược)', amount, 'VATTAX'));
  else if (price) out.push(mk('vx_ptax', 'Tiền VAT trên đơn giá (tính ngược)', price, 'VATTAX'));
  return out;
}
