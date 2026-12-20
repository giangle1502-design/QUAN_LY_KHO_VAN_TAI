import { useLayoutEffect, useRef, useState } from 'react';

// Ô nhập số dùng chung (LE 20/12/2026): gõ 25000 hiện ngay 25,000 để nhân viên đọc đúng hàng ngàn.
// Dấu "," luôn là phân cách hàng ngàn, dấu "." là thập phân; phần thập phân chỉ hiện khi người dùng gõ dấu ".".
// Thay thế trực tiếp <input type="number">: onChange nhận event có target.value là chuỗi số KHÔNG có dấu phẩy
// (vd "25000.5"), nên code cũ parse như trước. Các thuộc tính min / max / step bị bỏ qua (ô chữ).
const clean = (s) => {
  let t = String(s ?? '').replace(/,/g, '').replace(/[^\d.-]/g, '');
  const neg = t.startsWith('-');
  t = t.replace(/-/g, '');
  const i = t.indexOf('.');
  if (i >= 0) t = t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, '');
  return (neg ? '-' : '') + t;
};
const group = (raw) => {
  const s = String(raw ?? '');
  if (s === '' || s === '-') return s;
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [int, dec] = body.split('.');
  const g = (int || '').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + (g || (dec !== undefined ? '0' : '')) + (dec !== undefined ? `.${dec}` : '');
};
// Số lưu dạng number (vd 1375.5) → chuỗi không mất chữ số, không ký hiệu mũ
const toRaw = (v) => {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(parseFloat(v.toFixed(6))) : '';
  return clean(v);
};

export default function NumInput({ value, onChange, className, min, max, step, type, ...rest }) { // eslint-disable-line no-unused-vars
  const ref = useRef(null);
  const caret = useRef(null);
  const [typing, setTyping] = useState(null); // chuỗi đang gõ (giữ "12." hoặc "-" khi chưa thành số)
  const vRaw = toRaw(value);
  const same = (a, b) => a === b || (Number(a || 0) === Number(b || 0) && !(a === '' && b !== '' && Number(b) !== 0));
  const raw = typing != null && same(typing, vRaw) ? typing : vRaw;
  const shown = group(raw);
  // Giữ con trỏ đúng chỗ sau khi chèn / bỏ dấu phẩy: đếm số ký tự (không tính dấu phẩy) bên trái con trỏ
  useLayoutEffect(() => {
    if (caret.current == null || !ref.current || document.activeElement !== ref.current) return;
    let k = caret.current; let pos = 0;
    while (pos < shown.length && k > 0) { if (shown[pos] !== ',') k -= 1; pos += 1; }
    ref.current.setSelectionRange(pos, pos);
    caret.current = null;
  });
  const handle = (e) => {
    const el = e.target;
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    caret.current = before.replace(/,/g, '').replace(/[^\d.-]/g, '').length;
    const next = clean(el.value);
    setTyping(next);
    onChange?.({ target: { value: next, name: rest.name }, currentTarget: { value: next } });
  };
  return (
    <input {...rest} ref={ref} type="text" inputMode="decimal" autoComplete="off" className={['num-input', className].filter(Boolean).join(' ')}
      value={shown} onChange={handle} onBlur={(e) => { setTyping(null); rest.onBlur?.(e); }} />
  );
}
