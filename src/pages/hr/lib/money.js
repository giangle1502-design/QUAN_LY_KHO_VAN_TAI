// Đọc số tiền thành chữ tiếng Việt: 1250000 → "Một triệu hai trăm năm mươi nghìn đồng"
const D = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];

function read3(n, full) {
  const tr = Math.floor(n / 100); const ch = Math.floor((n % 100) / 10); const dv = n % 10;
  const out = [];
  if (full || tr) out.push(`${D[tr]} trăm`);
  if (ch === 0) { if (dv && (full || tr)) out.push('lẻ'); }
  else if (ch === 1) out.push('mười');
  else out.push(`${D[ch]} mươi`);
  if (dv) {
    if (dv === 1 && ch > 1) out.push('mốt');
    else if (dv === 5 && ch > 0) out.push('lăm');
    else if (dv === 4 && ch > 1) out.push('tư');
    else out.push(D[dv]);
  }
  return out.join(' ');
}

export function moneyToWords(amount) {
  let n = Math.round(Math.abs(Number(amount) || 0));
  if (n === 0) return 'Không đồng';
  const units = ['', ' nghìn', ' triệu', ' tỷ', ' nghìn tỷ', ' triệu tỷ'];
  const groups = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    parts.push(read3(g, i < groups.length - 1) + units[i]);
  }
  const s = parts.join(' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1) + ' đồng';
}
