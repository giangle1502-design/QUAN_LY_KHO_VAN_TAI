import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { signOut } from 'firebase/auth';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import { auth, db, SUPER_ADMINS } from '../firebase';
import { permDefault, DEFAULT_FLOWS } from '../lib/perms';
import { setCustomRoles } from '../lib/roles';
import { useApp as useWhApp } from '../../../context/AppContext';

export const DEFAULT_CONFIG = {
  companies: ['VAP', 'PLA', 'DAM'],
  companyNames: { VAP: 'Công ty TNHH Việt An Pha', PLA: 'Công ty Plastics Việt Nam', DAM: 'DAM' },
  leaveTypes: [
    { name: 'Phép năm', paid: true, deduct: true, max: 0, doc: false },
    { name: 'Nghỉ không lương', paid: false, deduct: false, max: 0, doc: false },
    { name: 'Ốm đau', paid: true, deduct: false, max: 0, doc: true },
    { name: 'Thai sản', paid: true, deduct: false, max: 180, doc: true },
    { name: 'Cưới hỏi', paid: true, deduct: false, max: 3, doc: false },
    { name: 'Tang lễ', paid: true, deduct: false, max: 3, doc: false },
    { name: 'Nghỉ bù', paid: true, deduct: false, max: 0, doc: false },
    { name: 'Công tác', paid: true, deduct: false, max: 0, doc: false },
  ],
  holidays: [],               // ['2027-01-01', …]
  saturday: 'half',           // 'off' | 'half' | 'full' – thứ Bảy nghỉ / làm nửa ngày / cả ngày
  annualLeaveDays: 12,        // phép năm tiêu chuẩn
  directorStepDays: 3,        // đơn nghỉ trên số ngày này cần Giám đốc duyệt thêm
  deptOverlapPct: 30,         // cảnh báo khi phòng ban nghỉ cùng lúc vượt %
  fullDayBefore: '10:00',     // xác nhận đi làm trước giờ này = đủ công
  workStart: '07:30',         // khung giờ làm việc để tính tỷ lệ sử dụng xe
  workEnd: '17:30',
  vehicleApproverRoles: ['hanh_chinh'],
};

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export function AppProvider({ children }) {
  // Đăng nhập dùng chung với app kho (không tự nghe onAuthStateChanged)
  const wh = useWhApp();
  const user = wh.user;
  const [empDoc, setEmpDoc] = useState(undefined);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [perms, setPerms] = useState({ map: {}, flows: DEFAULT_FLOWS, customRoles: [], bookingMode: 'approval' });

  const email = user?.email?.toLowerCase() || '';
  const isSuper = SUPER_ADMINS.includes(email);
  // Quản trị app kho = quản trị nhân sự
  const whAdmin = !!wh.allowed && !!wh.isAdmin;

  useEffect(() => {
    if (!email) { setEmpDoc(undefined); return; }
    return onSnapshot(doc(db, 'hrEmployees', email), (s) => setEmpDoc(s.exists() ? { id: s.id, ...s.data() } : null), () => setEmpDoc(null));
  }, [email]);

  const allowed = !!user && (isSuper || whAdmin || !!(empDoc && empDoc.status !== 'Đã nghỉ việc' && empDoc.active !== false));

  useEffect(() => {
    if (!allowed) return;
    const u1 = onSnapshot(doc(db, 'hrSettings', 'config'), (s) => {
      const d = s.exists() ? s.data() : {};
      setConfig({ ...DEFAULT_CONFIG, ...d, companyNames: { ...DEFAULT_CONFIG.companyNames, ...(d.companyNames || {}) } });
    }, () => {});
    const u2 = onSnapshot(collection(db, 'hrEmployees'), (s) =>
      setEmployees(s.docs.map((d) => ({ id: d.id, email: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''))), () => setEmployees([]));
    const u3 = onSnapshot(collection(db, 'hrDepartments'), (s) =>
      setDepartments(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => `${a.company} ${a.name}`.localeCompare(`${b.company} ${b.name}`))), () => setDepartments([]));
    const u4 = onSnapshot(doc(db, 'hrSettings', 'permissions'), (s) => {
      const d = s.exists() ? s.data() : {};
      setCustomRoles(d.customRoles || []);
      setPerms({ map: d.map || {}, flows: { ...DEFAULT_FLOWS, ...(d.flows || {}) }, customRoles: d.customRoles || [], bookingMode: d.bookingMode || 'approval' });
    }, () => {});
    return () => { u1(); u2(); u3(); u4(); };
  }, [allowed]);

  const roles = useMemo(() => {
    const r = new Set(empDoc?.roles || []);
    if (isSuper) { r.add('admin'); r.add('giam_doc'); }
    if (whAdmin) r.add('admin');
    return r;
  }, [empDoc, isSuper, whAdmin]);
  const has = (...rs) => rs.some((r) => roles.has(r));

  const profile = useMemo(() => ({
    email,
    name: empDoc?.name || user?.displayName || email,
    company: empDoc?.company || '',
    departmentId: empDoc?.departmentId || '',
    managerEmail: empDoc?.managerEmail || '',
  }), [email, empDoc, user]);

  // Quyền theo chức năng, cấu hình ở trang Phân quyền
  const can = (key) => isSuper || whAdmin || (perms.map[key] ?? permDefault(key)).some((r) => r === '*' || roles.has(r));
  const value = {
    user, email, profile, me: empDoc, roles, has, can, perms, allowed, config, employees, departments, isSuper,
    isAdmin: has('admin'),
    canHR: can('manageEmployees'),
    canFleet: can('manageFleet'),
    isBoss: has('giam_doc', 'pho_giam_doc', 'admin'),
    loading: user === undefined || (!!user && empDoc === undefined),
    empName: (e) => employees.find((x) => x.email === e)?.name || (e === email ? profile.name : e || ''),
    deptName: (id) => departments.find((d) => d.id === id)?.name || '',
    logout: () => signOut(auth),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
