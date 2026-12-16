// Lớp nối: các màn hình chép từ app Nhân sự (repo HR-APP) dùng chung Firebase, đăng nhập và quản trị gốc của app kho.
// Dữ liệu nhân sự nằm trong Firebase app kho (quan-ly-kho-van-tai), chuyển từ app cũ bằng trang Chuyển dữ liệu (MigrateHr).
export { app, auth, db, googleProvider, SUPER_ADMINS, firebaseConfig } from '../../firebase';

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
export const inAppBrowser = /Zalo|FBAN|FBAV|FB_IAB|Instagram|Line\/|Messenger|MicroMessenger/i.test(ua);
export const sameDomainAuth = false;
// Luôn chạy trong app kho: menu do app kho lo (người chỉ có hồ sơ nhân sự dùng khung riêng, xem Layout.jsx)
export const embedded = true;
export const SALE_APP_URL = '';
