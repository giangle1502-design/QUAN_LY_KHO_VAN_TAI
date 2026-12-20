import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import { auth, db, SUPER_ADMINS } from '../firebase';
import { canSeeField, mergeFields, visibleFields } from '../lib/fields';
import { vatVirtualFields } from '../lib/vat';
import { setFormat } from '../lib/utils';
import { migrateMyOldEmails } from '../lib/userRename';
import { listenShared } from '../lib/live';
import { setWhGroups, whsOfLocWh } from '../lib/whGroups';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export function AppProvider({ children }) {
  const [user, setUser] = useState(undefined); // undefined = đang tải
  const [userDoc, setUserDoc] = useState(undefined);
  const [fieldConfig, setFieldConfig] = useState({});
  const [choices, setChoices] = useState({});
  const [settings, setSettings] = useState({ companyName: 'Hệ thống kho & vận tải' });

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u || null)), []);

  const email = user?.email?.toLowerCase() || '';
  const isSuper = SUPER_ADMINS.includes(email);

  useEffect(() => {
    if (!email) { setUserDoc(undefined); return; }
    return onSnapshot(doc(db, 'users', email), (s) => setUserDoc(s.exists() ? s.data() : null), () => setUserDoc(null));
  }, [email]);

  // Vừa được quản trị đổi email: tự chuyển trò chuyện riêng, hộp thông báo, cài đặt hiển thị từ email cũ (1 lần mỗi phiên)
  const oldKey = (userDoc?.oldEmails || []).join(',');
  useEffect(() => {
    if (email && oldKey) migrateMyOldEmails(email, oldKey.split(',')).catch(() => {});
  }, [email, oldKey]);

  // Cấu hình hiển thị riêng của người dùng (định dạng, cột, sắp xếp…) lưu trên tài khoản
  const [remotePrefs, setRemotePrefs] = useState(null);
  const [fmtTick, setFmtTick] = useState(0);
  useEffect(() => {
    if (!email) { setRemotePrefs(null); return; }
    return onSnapshot(doc(db, 'userPrefs', email), (s) => setRemotePrefs(s.exists() ? s.data() : {}), () => setRemotePrefs({}));
  }, [email]);
  // Định dạng ngày / giờ / số: bản trên tài khoản, chưa có thì bản trên trình duyệt
  const fmtRaw = remotePrefs?.fmt ?? (() => { try { return localStorage.getItem(`pref:${email}:fmt`); } catch { return null; } })();
  const fmtKey = fmtRaw || '';
  useMemo(() => { try { setFormat(fmtRaw ? JSON.parse(fmtRaw) : null); } catch { setFormat(null); } }, [fmtRaw]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = userDoc && userDoc.active !== false;
  const allowed = !!user && (isSuper || !!active);
  const role = isSuper ? 'admin' : active ? userDoc.role || 'xem' : '';
  const isAdmin = role === 'admin';
  const myWarehouses = isAdmin ? [] : userDoc?.warehouses || [];

  useEffect(() => {
    if (!allowed) return;
    const u1 = onSnapshot(doc(db, 'settings', 'fields'), (s) => setFieldConfig(s.exists() ? s.data() : {}));
    const u2 = onSnapshot(doc(db, 'settings', 'general'), (s) => s.exists() && setSettings((p) => ({ ...p, ...s.data() })));
    const u3 = onSnapshot(doc(db, 'settings', 'choices'), (s) => setChoices(s.exists() ? s.data() : {}), () => {});
    return () => { u1(); u2(); u3(); };
  }, [allowed]);


  // Kho chung (vị trí dùng chung cho các kho pháp nhân): nạp bảng tra cứu kho → kho chung
  const [whTick, setWhTick] = useState(0);
  useEffect(() => {
    if (!allowed) return undefined;
    let g = [], w = [], gOk = false, wOk = false;
    const upd = () => setWhTick(setWhGroups(g, w, gOk && wOk));
    const o1 = listenShared('c|warehouseGroups', () => collection(db, 'warehouseGroups'), (st) => { g = st.snap ? st.snap.docs.map((d) => ({ _id: d.id, ...d.data() })) : []; gOk = gOk || !!st.snap || !!st.error; upd(); });
    const o2 = listenShared('c|warehouses', () => collection(db, 'warehouses'), (st) => { w = st.snap ? st.snap.docs.map((d) => ({ _id: d.id, ...d.data() })) : []; wOk = wOk || !!st.snap || !!st.error; upd(); });
    return () => { o1(); o2(); };
  }, [allowed]);

  // Kho người dùng được thao tác (mảng rỗng = tất cả)
  // Điều phối vận tải / tài xế thuộc 1 đơn vị vận tải
  const myCarrier = ['van_tai', 'tai_xe', 'tpl'].includes(role) ? userDoc?.carrier || '' : '';
  // Tài khoản 3PL (thầu phụ của GHA): mã 3PL của mình
  const myThreepl = role === 'tpl' ? userDoc?.threepl || '' : '';
  const myIdCard = role === 'tai_xe' ? userDoc?.idCard || '' : '';
  const [carrierDoc, setCarrierDoc] = useState(null);
  useEffect(() => {
    if (!myCarrier) { setCarrierDoc(null); return; }
    return onSnapshot(doc(db, 'carriers', myCarrier), (s) => setCarrierDoc(s.exists() ? s.data() : null), () => setCarrierDoc(null));
  }, [myCarrier]);
  // 3PL chỉ GHA (đơn vị vận tải được dùng 3PL) và quản trị gốc thấy, admin khách không thấy
  const can3PL = isSuper || (role === 'van_tai' && (carrierDoc?.uses3PL === true || carrierDoc?.kind === 'GHA'));
  // 3PL chỉ GHA và quản trị gốc thấy: admin công ty (VAP / PLA / DAM) không thấy trường, lựa chọn, chú thích về 3PL
  const fieldsOf = useCallback((key) => {
    const merged = mergeFields(key, fieldConfig[key], choices[key]);
    // SO / PO dòng hàng: thêm cột tính ngược giá đã gồm VAT (VAT 0%)
    const vx = /^(so|po)Line$/.test(key) ? vatVirtualFields(key, merged, mergeFields(key.replace(/Line$/, 'Head'), fieldConfig[key.replace(/Line$/, 'Head')], choices[key.replace(/Line$/, 'Head')])) : [];
    const fs = vx.length ? [...merged, ...vx] : merged;
    if (can3PL) return fs;
    return fs.filter((f) => !f.only3PL).map((f) => (f.options3PL || f.labelsNo3PL || f.helpNo3PL ? {
      ...f, options: (f.options || []).filter((o) => !(f.options3PL || []).includes(o)),
      labels: { ...(f.labels || {}), ...(f.labelsNo3PL || {}) }, help: f.helpNo3PL || f.help,
    } : f));
  }, [fieldConfig, choices, can3PL]);
  // Mã kho chung: được thao tác khi được giao ít nhất 1 kho pháp nhân trong nhóm (sửa vị trí dùng chung)
  const inMyWarehouses = useCallback((wh) => !myWarehouses.length || myWarehouses.includes(wh)
    || whsOfLocWh(wh).some((m) => m !== wh && myWarehouses.includes(m)), [myWarehouses, whTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const canEdit = useCallback((cat, row) => {
    if (cat.only3PL && !can3PL) return false;
    if (isAdmin) return true;
    if (cat.adminOnly || !cat.editRoles?.includes(role)) return false;
    // Đơn vị vận tải chỉ sửa xe, tài xế của đơn vị mình
    if (role === 'van_tai') return !!myCarrier && (!cat.carrierField || !row || row[cat.carrierField] === myCarrier);
    return !cat.warehouseField || !row || inMyWarehouses(row[cat.warehouseField]);
  }, [isAdmin, role, inMyWarehouses, myCarrier, can3PL]);

  // Thiết lập biểu mẫu (thêm / sửa trường): quản trị hoặc người được cấp quyền
  const canDesign = isAdmin || userDoc?.formDesigner === true;
  const hasRole = useCallback((...roles) => isAdmin || roles.includes(role), [isAdmin, role]);
  // Kinh doanh chỉ thấy đơn SO/PO có Sale phụ trách là mình (trừ người được cho xem đơn của mọi sale)
  // Kế hoạch (LE 20/12/2026): vai trò Kinh doanh + tích "Kế hoạch" → xem mọi đơn như Sale quản trị, thấy giá mua (trường có 'ke_hoach')
  const planner = role === 'kinh_doanh' && userDoc?.planner === true;
  const salesOnly = role === 'kinh_doanh' && userDoc?.seeAllOrders !== true && !planner;
  // Trường chỉ người được chỉ định xem
  const saleAdmin = role === 'kinh_doanh' && !salesOnly;
  // Có bán hàng: vai trò Kinh doanh hoặc vai trò khác có tích "Cũng là Sale"
  const isSale = role === 'kinh_doanh' || userDoc?.isSale === true;
  const seeField = useCallback((f) => canSeeField(f, { isAdmin, email, role, saleAdmin, planner }), [isAdmin, email, role, saleAdmin, planner]);
  const seenFieldsOf = useCallback((key, ...others) => visibleFields(fieldsOf(key), { isAdmin, email, role, saleAdmin, planner }, ...others), [fieldsOf, isAdmin, email, role, saleAdmin, planner]);

  const value = useMemo(() => ({
    user, email, role, isAdmin, isSuper, canDesign, allowed, myWarehouses, inMyWarehouses, canEdit, hasRole, myCarrier, myThreepl, myIdCard, carrierDoc, can3PL, userDoc,
    name: userDoc?.name || user?.displayName || email,
    fieldConfig, fieldsOf, settings, salesOnly, planner, isSale, seeField, seenFieldsOf, remotePrefs, fmtKey, whTick, bumpFormat: () => setFmtTick((t) => t + 1),
    loading: user === undefined || (!!user && userDoc === undefined && !isSuper),
    logout: () => signOut(auth),
  }), [user, email, role, isAdmin, canDesign, allowed, myWarehouses, inMyWarehouses, canEdit, hasRole, myCarrier, myThreepl, myIdCard, carrierDoc, can3PL, userDoc, fieldConfig, fieldsOf, settings, isSuper, salesOnly, planner, isSale, seeField, seenFieldsOf, remotePrefs, fmtKey, fmtTick, whTick]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
