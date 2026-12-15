// Nút in phiếu xuất kho / phiếu soạn hàng / nhãn pallet tô màu theo số lần đã in:
// chưa in = đỏ, in lần đầu = xanh, in lại (từ lần 2) = vàng.
import { Link } from 'react-router-dom';
import { fmtTime } from '../lib/trips';

const KIND = {
  px: { path: 'in', label: 'phiếu xuất kho' },
  soan: { path: 'soan', label: 'phiếu soạn hàng' },
  nhan: { path: 'nhan', label: 'nhãn pallet' },
};

// Số lần đã in của phiếu theo loại bản in
export function printCountOf(m, kind) {
  if (!m) return 0;
  if (kind === 'px') return Number(m.slipPrintCount) || 0;
  if (kind === 'soan') return Number(m.pickPrintCount) || 0;
  if (kind === 'nhan') return Number(m.labelPrintCount) || (m.labelsPrintedAt ? 1 : 0); // phiếu cũ đã in nhãn trước khi có bộ đếm
  return 0;
}

export function printTone(n) {
  return n <= 0 ? 'print-0' : n === 1 ? 'print-1' : 'print-2';
}

export function printTitle(m, kind) {
  const n = printCountOf(m, kind);
  const what = KIND[kind]?.label || 'phiếu';
  if (!n) return `Chưa in ${what}`;
  const at = kind === 'px' ? m.slipPrintedAt : kind === 'soan' ? m.pickPrintedAt : m.labelPrintedAt || m.labelsPrintedAt;
  const by = kind === 'px' ? m.slipPrintedByName || m.slipPrintedBy : kind === 'soan' ? m.pickPrintedByName || m.pickPrintedBy : m.labelPrintedByName || m.labelPrintedBy || m.labelsPrintedBy;
  const last = kind === 'px' ? m.slipLastPrintedAt : kind === 'soan' ? m.pickLastPrintedAt : m.labelLastPrintedAt;
  return `Đã in ${what} ${n} lần${at ? ` · lần đầu ${fmtTime(at)}` : ''}${by ? ` (${by})` : ''}${n > 1 && last && last !== at ? ` · lần gần nhất ${fmtTime(last)}` : ''}`;
}

// Link mở bản in, màu theo số lần in. kind: 'px' | 'soan' | 'nhan'
export default function PrintBtn({ m, kind, sm = true, children, className = '', to, ...rest }) {
  const n = printCountOf(m, kind);
  return (
    <Link className={`btn${sm ? ' sm' : ''} ${printTone(n)} ${className}`.trim()} to={to || `/kho/phieu/${m.id}/${KIND[kind].path}`}
      target="_blank" title={printTitle(m, kind)} {...rest}>
      {children}{n > 1 ? <span className="print-n"> ×{n}</span> : null}
    </Link>
  );
}

// Nút in trên trang in (bấm thì gọi window.print), cùng quy tắc màu
export function PrintNowBtn({ n, onClick, children, disabled, title }) {
  return <button type="button" className={`btn ${printTone(n)}`} disabled={disabled} onClick={onClick}
    title={title || (n ? `Đã in ${n} lần` : 'Chưa in')}>{children}{n > 0 ? <span className="print-n"> (đã in {n} lần)</span> : null}</button>;
}

// Chú thích màu nút in
export function PrintLegend() {
  return (
    <span className="print-legend small" title="Màu nút in theo số lần đã in">
      <span><i style={{ background: '#d32f2f' }} />Chưa in</span>
      <span><i style={{ background: '#2e7d32' }} />In lần đầu</span>
      <span><i style={{ background: '#fbc02d' }} />In lại</span>
    </span>
  );
}
