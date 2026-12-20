import { useState } from 'react';
import WarehouseGroups from './pages/stock/WarehouseGroups';
import { Navigate, Route, Routes } from 'react-router-dom';
import { sendEmailVerification } from 'firebase/auth';
import { useApp } from './context/AppContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import Home from './pages/Home';
import CatalogPage from './pages/CatalogPage';
import FieldManager from './pages/FieldManager';
import Register from './pages/transport/Register';
import { Delivery, Dock, Guard, GuardApp, KeeperApp } from './pages/transport/Ops';
import Overview from './pages/transport/Overview';
import { GatePoster } from './pages/Gate';
import Stock from './pages/stock/Stock';
import Movements from './pages/stock/Movements';
import MovementForm from './pages/stock/MovementForm';
import OpeningImport from './pages/stock/OpeningImport';
import AdjustImport from './pages/stock/AdjustImport';
import Counts from './pages/stock/Counts';
import Pallets from './pages/stock/Pallets';
import CountDetail, { CountMobile, PrintCount } from './pages/stock/CountDetail';
import PrintMovement from './pages/stock/PrintMovement';
import PrintRequest from './pages/stock/PrintRequest';
import PlanRequest from './pages/stock/PlanRequest';
import PrintReissue from './pages/orders/PrintReissue';
import Receive from './pages/stock/Receive';
import PrintLabels from './pages/stock/PrintLabels';
import PrintPalletTags from './pages/stock/PrintPalletTags';
import PalletIds from './pages/stock/PalletIds';
import Release, { PrintRelease } from './pages/stock/Release';
import PrintJob from './pages/transport/PrintJob';
import PrintTripDelivery from './pages/transport/PrintTripDelivery';
import Dashboard from './pages/Dashboard';
import Orders from './pages/orders/Orders';
import DispatchBoard from './pages/dispatch/Board';
import PendingList from './pages/dispatch/PendingList';
import Customs from './pages/orders/Customs';
import InvoiceLines from './pages/orders/InvoiceLines';
import Allocation from './pages/orders/Allocation';
import ShipPlans from './pages/orders/ShipPlans';
import Reports from './pages/reports/Reports';
import Deletes from './pages/admin/Deletes';
import Hauling from './pages/transport/Hauling';
import Driver from './pages/transport/Driver';
import ResetData from './pages/admin/ResetData';
import PrintDesigner from './pages/PrintDesigner';
import Settings from './pages/Settings';
import Chat from './pages/Chat';
import Help from './pages/Help';
import ChatRules from './pages/admin/ChatRules';
import PhotoRetention from './pages/admin/PhotoRetention';
import SaleCustomers from './pages/sale/Customers';
import SaleActivities from './pages/sale/Activities';
import SaleDebts from './pages/sale/debt/Debts';
import SaleWeekReport from './pages/sale/debt/DailyNotes';
import SaleRevenue from './pages/sale/SaleRevenue';
import SaleQuotes from './pages/sale/Quotes';
import QuotePrint from './pages/sale/QuotePrint';
import HrApp from './pages/hr/HrApp';
import { useApp as useHrApp } from './pages/hr/context/AppContext';

export default function App() {
  const { user, allowed, isAdmin, isSuper, role, canDesign, hasRole, isSale, loading, logout, email } = useApp();
  const hr = useHrApp();
  if (loading) return <div className="center">Đang tải…</div>;
  if (!user) return <Login />;
  if (!user.emailVerified) return <VerifyEmail user={user} logout={logout} />;
  // Chưa có tài khoản app kho nhưng có hồ sơ nhân viên (Nhân sự › Nhân viên): chỉ dùng phần Nhân sự (LE chọn 16/12/2026)
  if (!allowed && user.emailVerified && hr.loading) return <div className="center">Đang tải…</div>;
  if (!allowed && hr.allowed)
    return (
      <Routes>
        <Route path="nhan-su/*" element={<HrApp />} />
        <Route path="*" element={<Navigate to="/nhan-su" replace />} />
      </Routes>
    );
  if (!allowed)
    return (
      <div className="center">
        <div className="card narrow">
          <h2>Chưa được cấp quyền</h2>
          <p>Tài khoản <b>{email}</b> chưa có trong danh sách phân quyền. Vui lòng báo quản trị thêm email này ở mục <i>Phân quyền</i>.</p>
          <button className="btn" onClick={logout}>Đăng xuất</button>
        </div>
      </div>
    );
  // Bảo vệ: chỉ màn hình Bảo vệ cổng (2 tab Đăng ký xe / Xác nhận xe ra cổng), không menu, không trang khác
  if (role === 'bao_ve') return <Routes><Route path="xe/qr-cong" element={<GatePoster />} /><Route path="nhan-su/*" element={<HrApp />} /><Route path="*" element={<GuardApp />} /></Routes>;
  // Thủ kho: chỉ Xe & cửa (chờ vào cửa, chỉ định cửa, xuất/nhập xong) và Kiểm kê, không menu, không trang khác
  if (role === 'thu_kho')
    return (
      <Routes>
        <Route path="kho/kiem-ke/:id/in" element={<PrintCount />} />
        <Route path="kho/phieu/:id/in" element={<PrintMovement />} />
        <Route path="nhan-su/*" element={<HrApp />} />
        <Route path="xe/thu-kho" element={<KeeperApp><Dock /></KeeperApp>} />
        <Route path="kho/kiem-ke" element={<KeeperApp><Counts /></KeeperApp>} />
        <Route path="kho/kiem-ke/:id" element={<KeeperApp><CountDetail /></KeeperApp>} />
        <Route path="kho/kiem-ke/:id/dem" element={<KeeperApp><CountMobile /></KeeperApp>} />
        <Route path="*" element={<Navigate to="/xe/thu-kho" replace />} />
      </Routes>
    );
  return (
    <Routes>
      <Route path="kho/phieu/:id/in" element={<PrintMovement />} />
      <Route path="kho/phieu/:id/soan" element={<PrintMovement pick />} />
      <Route path="kho/phieu/:id/de-nghi" element={<PrintRequest />} />
      <Route path="hang-can-xu-ly/phieu/:id/in" element={<PrintReissue />} />
      <Route path="sale/bao-gia/:id/in" element={<QuotePrint />} />
      <Route path="kho/phieu/:id/nhan" element={<PrintLabels />} />
      <Route path="kho/ma-pallet/in" element={<PrintPalletTags />} />
      <Route path="kho/kiem-ke/:id/in" element={<PrintCount />} />
      <Route path="kho/giai-chap/:id/in" element={<PrintRelease />} />
      <Route path="van-tai/job/:id/giao" element={<PrintJob />} />
      <Route path="van-tai/chuyen/:id/giao" element={<PrintTripDelivery />} />
      {hasRole('bao_ve') && <Route path="xe/qr-cong" element={<GatePoster />} />}
      <Route element={<Layout />}>
        <Route index element={role === 'van_tai' || role === 'tpl' ? <Navigate to="/van-tai" /> : role === 'tai_xe' ? <Navigate to="/tai-xe" /> : <Dashboard />} />
        <Route path="van-tai" element={<Hauling />} />
        <Route path="tai-xe" element={<Driver />} />
        <Route path="dm" element={<Home />} />
        <Route path="dm/:key" element={<CatalogPage />} />
        {hasRole('bao_ve', 'thu_kho') && <Route path="xe/dang-ky" element={<Register />} />}
        {hasRole('bao_ve') && <Route path="xe/bao-ve" element={<Guard />} />}
        {hasRole('thu_kho') && <Route path="xe/thu-kho" element={<Dock />} />}
        {(isAdmin || role === 'van_tai') && <Route path="xe/giao-hang" element={<Delivery />} />}
        <Route path="xe/tong-quan" element={<Overview />} />
        <Route path="dieu-phoi" element={<DispatchBoard />} />
        <Route path="dieu-phoi/cho-xuat" element={<PendingList key="out" kind="out" />} />
        <Route path="dieu-phoi/cho-nhap" element={<PendingList key="in" kind="in" />} />
        <Route path="don-hang" element={<Orders />} />
        <Route path="phan-bo" element={<Allocation />} />
        <Route path="khai-hai-quan" element={<Customs />} />
        <Route path="hang-can-xu-ly" element={<InvoiceLines />} />
        <Route path="kho/ke-hoach-nhap" element={<PlanRequest />} />
        <Route path="du-kien-xuat" element={<ShipPlans />} />
        <Route path="bao-cao" element={<Navigate to="/bao-cao/ton-theo-kho" />} />
        <Route path="bao-cao/:report" element={<Reports />} />
        <Route path="kho/ton" element={<Stock />} />
        <Route path="kho/ma-pallet" element={<PalletIds />} />
        <Route path="kho/phieu" element={<Movements />} />
        <Route path="kho/giai-chap" element={<Release />} />
        {hasRole('thu_kho') && <Route path="kho/ton-dau-ky" element={<OpeningImport />} />}
        {hasRole('thu_kho') && <Route path="kho/dieu-chinh-excel" element={<AdjustImport />} />}
        <Route path="kho/kiem-ke" element={<Counts />} />
        {isAdmin && <Route path="kho/kho-chung" element={<WarehouseGroups />} />}
        <Route path="kho/pallet" element={<Pallets />} />
        <Route path="kho/kiem-ke/:id" element={<CountDetail />} />
        <Route path="kho/kiem-ke/:id/dem" element={<CountMobile />} />
        <Route path="kho/nhan-hang" element={<Receive />} />
        <Route path="kho/nhan-hang/:id" element={<Receive />} />
        <Route path="kho/:type" element={<MovementForm />} />
        {canDesign && <Route path="hang-muc" element={<FieldManager />} />}
        {canDesign && <Route path="mau-in" element={<PrintDesigner />} />}
        {canDesign && <Route path="mau-in/:id" element={<PrintDesigner />} />}
        <Route path="quan-tri/xoa" element={<Deletes />} />
        {hasRole('kinh_doanh') && <Route path="sale/khach-hang" element={<SaleCustomers />} />}
        {hasRole('kinh_doanh') && <Route path="sale/hoat-dong" element={<SaleActivities />} />}
        {(hasRole('kinh_doanh') || isSale) && <Route path="sale/bao-gia" element={<SaleQuotes />} />}
        {(hasRole('kinh_doanh', 'ke_toan') || isSale) && <Route path="sale/cong-no" element={<SaleDebts />} />}
        {(hasRole('kinh_doanh') || isSale) && <Route path="sale/bao-cao-tuan" element={<SaleWeekReport />} />}
        {(hasRole('kinh_doanh', 'ke_toan') || isSale) && <Route path="sale/doanh-so" element={<SaleRevenue />} />}
        <Route path="nhan-su/*" element={<HrApp />} />
        <Route path="tro-chuyen" element={<Chat />} />
        <Route path="tro-giup" element={<Help />} />
        <Route path="cai-dat" element={<Settings />} />
        {isAdmin && <Route path="quan-tri/tin-nhan" element={<ChatRules />} />}
        {isAdmin && <Route path="quan-tri/anh-phieu-giao" element={<PhotoRetention />} />}
        {isSuper && <Route path="quan-tri/du-lieu" element={<ResetData />} />}
        <Route path="*" element={<Navigate to="/" />} />
      </Route>
    </Routes>
  );
}

function VerifyEmail({ user, logout }) {
  const [msg, setMsg] = useState('');
  return (
    <div className="center">
      <div className="card narrow">
        <h2>Xác nhận email</h2>
        <p>Đã gửi thư xác nhận tới <b>{user.email}</b>. Mở hộp thư (kể cả mục Spam), bấm link xác nhận rồi quay lại bấm nút bên dưới.</p>
        {msg && <div className="ok-box">{msg}</div>}
        <button className="btn primary" onClick={async () => { await user.reload(); await user.getIdToken(true); window.location.reload(); }}>
          Tôi đã xác nhận
        </button>
        <button className="btn" onClick={() => sendEmailVerification(user).then(() => setMsg('Đã gửi lại thư xác nhận.')).catch((e) => setMsg(e.message))}>
          Gửi lại thư
        </button>
        <button className="btn ghost" onClick={logout}>Đăng xuất</button>
      </div>
    </div>
  );
}
