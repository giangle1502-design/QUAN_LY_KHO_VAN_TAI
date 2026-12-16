import { useEffect } from 'react';
import { createPortal } from 'react-dom';

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  // Hộp thoại gắn vào body (ngoài khung .hr-app) → bọc .hr-app để dùng đúng CSS nhân sự
  return createPortal(
    <div className="hr-app hr-portal"><div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')}>
        <div className="modal-head"><h3>{title}</h3><button className="btn ghost" onClick={onClose}>✕</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div></div>,
    document.body
  );
}

export function Field({ label, required, children, full, hint }) {
  return (
    <label className={'field' + (full ? ' full' : '')}>
      <span>{label}{required && <b className="req"> *</b>}</span>
      {children}
      {hint && <small className="small">{hint}</small>}
    </label>
  );
}

export const Empty = ({ text = 'Chưa có dữ liệu' }) => <div className="empty">{text}</div>;

export function ErrorBox({ error }) {
  if (!error) return null;
  const perm = /permission/i.test(error);
  return (
    <div className="error-box">
      {perm ? 'Không có quyền truy cập dữ liệu này (hoặc quyền Firestore chưa được publish). ' : ''}{error}
    </div>
  );
}

export function Stat({ label, value, sub, tone, onClick, active }) {
  return (
    <div className={'stat ' + (tone || '')} onClick={onClick}
      style={onClick ? { cursor: 'pointer', outline: active ? '2px solid var(--primary)' : 'none' } : undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs">
      {tabs.map(([k, label, n]) => (
        <button key={k} className={'chip' + (value === k ? ' on' : '')} onClick={() => onChange(k)}>
          {label}{n > 0 && <span className="chip-n">{n}</span>}
        </button>
      ))}
    </div>
  );
}

export const confirmDelete = (msg = 'Xóa bản ghi này?') => window.confirm(msg);

export function StatusBadge({ s }) {
  const tone = { 'Đã duyệt': 'green', 'Hoàn tất': 'green', 'Đã thanh toán': 'green', 'Từ chối': 'red', 'Chờ bổ sung': 'amber', 'Đã hủy': '', 'Chờ duyệt': 'blue', 'Đang duyệt': 'blue' }[s] ?? 'blue';
  return <span className={'badge ' + tone}>{s}</span>;
}

// Khung trang đang xây dựng
export function Planned({ title, items }) {
  return (
    <>
      <div className="page-head"><h1>{title}</h1></div>
      <div className="card">
        <p><span className="badge amber">Đang xây dựng</span> Module này nằm trong kế hoạch các bước tiếp theo.</p>
        <ul>{items.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>
    </>
  );
}
