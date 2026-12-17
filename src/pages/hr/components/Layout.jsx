import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useApp as useWhApp } from '../../../context/AppContext';
import { roleLabel } from '../lib/roles';
import { embedded } from '../firebase';
import { markRead, useNotices } from '../lib/notify';
import { useBookings } from '../lib/pending';
import { fmtDT, nowLocal } from '../lib/utils';
import { usePending } from '../lib/pending';
import { AttSyncRunner } from '../pages/MitaSync';
import { useGiftAccess } from '../lib/gifts';

// Menu Nhân sự [nhóm, [[đường dẫn, biểu tượng, tên, số việc chờ]]]: dùng cho khung riêng và cho thư mục 👥 Nhân sự trong menu app kho
export function hrMenuGroups({ can, roles, canHR, canFleet, gifts, pending = {} }) {
  return [
    ['', [['/nhan-su', '🏠', 'Tổng quan nhân sự'], ['/nhan-su/phe-duyet', '✅', 'Chờ tôi duyệt', (pending.leave || 0) + (pending.booking || 0) + (pending.paymentApprove || 0) + (pending.assignReview || 0) + (pending.attfix || 0)]]],
    ['Công việc', [...(can('m_assign') ? [['/nhan-su/giao-viec', '📌', 'Giao việc', pending.assign]] : []), ...(can('m_tasks') ? [['/nhan-su/ke-hoach', '📋', 'Kế hoạch công việc']] : [])]],
    ['Nhân sự', [
      ...(can('m_leave') ? [['/nhan-su/nghi-phep', '🏖️', 'Nghỉ phép', pending.leave]] : []),
      ...(can('m_attendance') ? [['/nhan-su/cham-cong', '🕘', 'Chấm công', pending.attfix]] : []),
      ...(can('payroll') ? [['/nhan-su/bang-luong', '💵', 'Bảng lương']] : []),
    ]],
    // Quà tặng khách hàng: sale (app kho), sale quản lý / quản trị / kế toán, hoặc quyền nhân sự viewGifts / manageGifts
    ['Khách hàng', [...(gifts ? [['/nhan-su/qua-tang', '🎁', 'Quà tặng khách hàng']] : [])]],
    ['Công tác & xe', [
      ...(can('m_booking') ? [['/nhan-su/dat-xe', '🧳', 'Đề nghị công tác', pending.booking], ['/nhan-su/lich-xe', '📅', 'Lịch xe trống']] : []),
      ...(can('m_payments') ? [['/nhan-su/thanh-toan', '💳', 'Đề nghị thanh toán', pending.payment]] : []),
      ...(canFleet ? [['/nhan-su/xe', '🛻', 'Danh sách xe công ty', pending.vehicleDue]] : []),
      ...((can('viewDriverOT') || roles.has('tai_xe')) ? [['/nhan-su/tang-ca', '⏱', 'Tài xế: lịch chạy & tăng ca']] : []),
    ]],
    ['Danh mục', [
      ['/nhan-su/nhan-vien', '👥', 'Nhân viên'],
      ...(canHR ? [['/nhan-su/phong-ban', '🏢', 'Phòng ban']] : []),
      ...(can('manageSettings') ? [['/nhan-su/cai-dat', '⚙️', 'Cài đặt nhân sự']] : []),
      ...(can('managePerms') ? [['/nhan-su/phan-quyen', '🔐', 'Phân quyền & luồng duyệt']] : []),
      ...(can('managePerms') ? [['/nhan-su/chuyen-du-lieu', '📦', 'Chuyển dữ liệu từ app Nhân sự cũ']] : []),
    ]],
  ];
}

// Thông báo cũ (chuyển từ app Nhân sự) có đường dẫn /nghi-phep… → /nhan-su/nghi-phep
export const hrLink = (l) => (!l || l.startsWith('/nhan-su') ? l || '/nhan-su' : '/nhan-su' + (l === '/' ? '' : l));

export default function Layout() {
  const { profile, roles, can, logout, canHR, canFleet } = useApp();
  const [open, setOpen] = useState(false);
  // Người dùng app kho: menu Nhân sự nằm trong menu app kho. Người chỉ có hồ sơ nhân sự (chưa có tài khoản kho): khung riêng có menu bên trái
  const wh = useWhApp();
  // Bảo vệ, thủ kho dùng màn hình riêng không có menu app kho → cũng dùng khung có menu nhân sự
  const standalone = !wh.allowed || ['bao_ve', 'thu_kho'].includes(wh.role);
  const pending = usePending();
  const giftAcc = useGiftAccess();
  const notices = useNotices(profile.email).filter((n) => !n.read);
  const nav = useNavigate();
  // Tài xế: nhắc chuyến đã quá giờ về mà chưa xác nhận trả xe
  const { data: bks } = useBookings();
  const overdue = bks.filter((b) => b.driverEmail === profile.email && b.status === 'Đã duyệt' && String(b.end) < nowLocal());
  const bar = (notices.length > 0 || overdue.length > 0) && (
    <div className="notice-bar">
      {overdue.map((b) => (
        <div key={b.id} className="notice late">
          <span>🚗 <b>Chưa xác nhận trả xe</b> — chuyến {b.plate} {fmtDT(b.start)} → {b.toPlace} (về dự kiến {fmtDT(b.end)}). Hãy xác nhận <b>đúng giờ trả xe thực tế</b> để tính tăng ca chính xác.</span>
          <button className="btn sm primary" onClick={() => nav('/nhan-su/dat-xe')}>Xác nhận trả xe</button>
        </div>
      ))}
      {notices.slice(0, 3).map((n) => (
        <div key={n.id} className="notice">
          <span>🔔 <b>{n.title}</b>{n.body && <> — {n.body}</>}{n.fromName && <span className="small"> · {n.fromName}</span>}</span>
          <span>{n.link && <button className="btn sm" onClick={() => { markRead(n.id); nav(hrLink(n.link)); }}>Xem</button>} <button className="btn sm" onClick={() => markRead(n.id)}>Đã xem</button></span>
        </div>
      ))}
      {notices.length > 3 && <div className="small">… và {notices.length - 3} thông báo khác</div>}
    </div>
  );
  // Nhúng trong app Sale Control / Sale Hạt Màu: chỉ hiện nội dung, menu do app chính lo
  if (embedded && !standalone) return <div className="embed-main"><AttSyncRunner />{bar}<Outlet /></div>;
  const groups = hrMenuGroups({ can, roles, canHR, canFleet, gifts: giftAcc.show, pending });
  return (
    <div className="shell">
      <AttSyncRunner />
      <aside className={'side' + (open ? ' open' : '')}>
        <div className="brand">Nhân sự – Hành chính<small>VAP · PLA · DAM</small></div>
        <nav>
          {groups.filter(([, items]) => items.length).map(([g, items]) => (
            <div key={g || 'home'}>
              {g && <div className="nav-group">{g}</div>}
              {items.map(([to, icon, label, n]) => (
                <NavLink key={to} to={to} end={to === '/nhan-su'} onClick={() => setOpen(false)}>
                  <span className="ico">{icon}</span>{label}
                  {n > 0 && <span className="nav-badge urgent">{n}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="me">
          <div><b>{profile.name}</b><small>{profile.email}</small>
            <small className="role">{[...roles].map(roleLabel).join(' · ') || 'Nhân viên'}</small></div>
          {wh.allowed && <a className="btn ghost sm" href="/">⇦ Về app kho</a>}
          <button className="btn ghost sm" onClick={logout}>Đăng xuất</button>
        </div>
      </aside>
      {open && <div className="side-bg" onClick={() => setOpen(false)} />}
      <main>
        <button className="menu-btn" onClick={() => setOpen(true)}>☰</button>
        {bar}
        <Outlet />
      </main>
    </div>
  );
}
