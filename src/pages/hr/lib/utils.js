// Ngày theo giờ Việt Nam, định dạng YYYY-MM-DD
export function vnDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
}
export const today = () => vnDate();
// Giờ hiện tại theo giờ VN: 'YYYY-MM-DDTHH:mm'
export function nowLocal() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}

export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const monthStart = (ymd = today()) => ymd.slice(0, 8) + '01';
export function monthEnd(ymd = today()) {
  const [y, m] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
// Thứ trong tuần: 0 = CN, 1 = T2 … 6 = T7
export function weekday(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export const weekStart = (ymd = today()) => addDays(ymd, -((weekday(ymd) + 6) % 7)); // thứ Hai
export const WD = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
// 'YYYY-MM-DDTHH:mm' → 'dd/MM/yyyy HH:mm'
export function fmtDT(s) {
  if (!s) return '';
  return `${fmtDate(s.slice(0, 10))} ${s.slice(11, 16)}`;
}
export function fmtTs(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).replace(',', '');
}
export function daysBetween(from, to) {
  const out = [];
  let cur = from;
  while (cur <= to && out.length < 400) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}

export const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
// Định dạng số: "," hàng nghìn, "." thập phân
export const fmtNum = (v, digits = 1) => num(v).toLocaleString('en-US', { maximumFractionDigits: digits });
export const fmtInt = (v) => Math.round(num(v)).toLocaleString('en-US');

export function norm(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
