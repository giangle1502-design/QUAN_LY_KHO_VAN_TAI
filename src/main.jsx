import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { configured } from './firebase';
import { AppProvider } from './context/AppContext';
import App from './App';
import { AppProvider as HrProvider } from './pages/hr/context/AppContext';
import LinkDriver from './pages/LinkDriver';
import GatePage from './pages/Gate';
import './styles.css';

const root = ReactDOM.createRoot(document.getElementById('root'));
if (!configured) {
  root.render(
    <div className="center">
      <div className="card narrow">
        <h2>Chưa cấu hình Firebase</h2>
        <p>Khai báo các biến VITE_FIREBASE_* (xem README mục 1) rồi build lại.</p>
      </div>
    </div>
  );
} else if (window.location.pathname.startsWith('/tx/')) {
  // Link tài xế: không cần tài khoản, không dùng phiên đăng nhập của app
  root.render(<LinkDriver />);
} else if (/^\/cong\/?$/.test(window.location.pathname)) {
  // QR chung dán ở cổng bảo vệ: tài xế gõ số xe, hiện mã QR cho bảo vệ quét (không cần tài khoản)
  root.render(<GatePage />);
} else {
  root.render(
    <React.StrictMode>
      <BrowserRouter>
        <AppProvider>
          {/* Hồ sơ nhân sự (thư mục 👥 Nhân sự): dùng chung đăng nhập của app kho */}
          <HrProvider>
            <App />
          </HrProvider>
        </AppProvider>
      </BrowserRouter>
    </React.StrictMode>
  );
}
