import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useGiftAccess } from './lib/gifts';
import { useApp } from './context/AppContext';
import Layout from './components/Layout';
import Home from './pages/Home';
import Leave from './pages/Leave';
import Bookings from './pages/Bookings';
import Schedule from './pages/Schedule';
import Vehicles from './pages/Vehicles';
import Employees from './pages/Employees';
import Departments from './pages/Departments';
import Settings from './pages/Settings';
import Permissions from './pages/Permissions';
import Approvals from './pages/Approvals';
import Payments from './pages/Payments';
import Assign from './pages/Assign';
import WorkPlan from './pages/WorkPlan';
import Attendance from './pages/Attendance';
import Payroll from './pages/Payroll';
import DriverOT from './pages/DriverOT';
import MigrateHr from './pages/MigrateHr';
import Gifts from './pages/Gifts';
import './hr.css';

// Thư mục 👥 Nhân sự (chép từ app Nhân sự – repo HR-APP), mở tại /nhan-su/… (có 🎁 Quà tặng khách hàng /nhan-su/qua-tang)
// Ai vào được: quản trị app kho, hoặc người có hồ sơ ở Nhân sự › Nhân viên (chưa nghỉ việc).
export default function HrApp() {
  const { allowed, loading, canHR, canFleet, can, email } = useApp();
  const giftAcc = useGiftAccess();
  const loc = useLocation();
  if (loading) return <div className="center">Đang tải…</div>;
  // Sale app kho chưa có hồ sơ nhân viên: chỉ mở được Quà tặng khách hàng
  if (!allowed && giftAcc.show && loc.pathname.startsWith('/nhan-su/qua-tang'))
    return <div className="hr-app"><div className="embed-main"><Gifts /></div></div>;
  if (!allowed)
    return (
      <div className="hr-app"><div className="card narrow" style={{ margin: '40px auto' }}>
        <h2>Chưa có hồ sơ nhân viên</h2>
        <p>Tài khoản <b>{email}</b> chưa có trong danh sách nhân viên. Vui lòng báo phòng Nhân sự thêm email này ở mục <i>Nhân sự › Nhân viên</i>.</p>
      </div></div>
    );
  return (
    <div className="hr-app">
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="phe-duyet" element={<Approvals />} />
          <Route path="thanh-toan" element={<Payments />} />
          <Route path="giao-viec" element={<Assign />} />
          <Route path="nghi-phep" element={<Leave />} />
          <Route path="tang-ca" element={<DriverOT />} />
          <Route path="ke-hoach" element={<WorkPlan />} />
          <Route path="dat-xe" element={<Bookings />} />
          <Route path="lich-xe" element={<Schedule />} />
          {canFleet && <Route path="xe" element={<Vehicles />} />}
          <Route path="nhan-vien" element={<Employees />} />
          {canHR && <Route path="phong-ban" element={<Departments />} />}
          {can('manageSettings') && <Route path="cai-dat" element={<Settings />} />}
          {can('managePerms') && <Route path="phan-quyen" element={<Permissions />} />}
          {can('managePerms') && <Route path="chuyen-du-lieu" element={<MigrateHr />} />}
          <Route path="qua-tang" element={<Gifts />} />
          <Route path="cham-cong" element={<Attendance />} />
          <Route path="bang-luong" element={<Payroll />} />
          <Route path="*" element={<Navigate to="/nhan-su" />} />
        </Route>
      </Routes>
    </div>
  );
}
