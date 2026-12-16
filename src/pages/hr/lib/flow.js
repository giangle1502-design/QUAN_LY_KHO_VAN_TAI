import { arrayUnion, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { addDays, daysBetween, num, today, weekday } from './utils';
import { dayPlan } from './shifts';

// ===== Luồng duyệt dùng chung (đơn nghỉ phép, đặt xe, sau này tờ trình) =====
// step: { key, label, approver (email cụ thể) | roles (danh sách vai trò), status, by, byName, at, note }
export const OPEN = ['Chờ duyệt', 'Đang duyệt'];

export function currentStep(d) { return d.steps?.[d.currentStep] || null; }

export function canAct(d, email, roles) {
  if (!OPEN.includes(d.status)) return false;
  const st = currentStep(d);
  if (!st) return false;
  if (d.ownerEmail === email) return false; // không tự duyệt đơn của mình
  if (st.approver) return st.approver === email || roles.has('admin');
  if ((st.approvers || []).includes(email)) return true; // người duyệt đã xác định khi tạo đơn
  if ((st.approvers || []).length && st.key !== 'fleet') return roles.has('admin');
  return (st.roles || []).some((r) => roles.has(r)) || roles.has('admin');
}

export function stepWho(st, empName) {
  if (!st) return '';
  if (st.approver) return empName(st.approver);
  const names = (st.approvers || []).map(empName);
  if (names.length && names.length <= 3) return names.join(' hoặc ');
  return [st.roleLabel || (st.roles || []).join(', '), names.length ? `${names.length} người` : ''].filter(Boolean).join(' · ');
}

// Người được đọc đơn (ngoài các vai trò quản lý): chủ đơn + người duyệt đích danh
export const watchersOf = (ownerEmail, steps) => [...new Set([ownerEmail, ...steps.flatMap((s) => [s.approver, ...(s.approvers || [])]).filter(Boolean)])];

export const logItem = (profile, action, note) => ({ by: profile.email, byName: profile.name, action, note: note || '', at: new Date().toISOString() });

// action: 'approve' | 'reject' | 'return' (chờ bổ sung)
export async function actOn(coll, d, action, note, profile) {
  const steps = d.steps.map((s) => ({ ...s }));
  const i = d.currentStep;
  const st = steps[i];
  const stamp = { by: profile.email, byName: profile.name, at: new Date().toISOString(), note: note || '' };
  let patch = {};
  if (action === 'approve') {
    steps[i] = { ...st, ...stamp, status: 'Đã duyệt' };
    const last = i >= steps.length - 1;
    patch = { steps, currentStep: last ? i : i + 1, status: last ? 'Đã duyệt' : 'Đang duyệt', ...(last ? { approvedAt: serverTimestamp() } : {}) };
  } else if (action === 'reject') {
    steps[i] = { ...st, ...stamp, status: 'Từ chối' };
    patch = { steps, status: 'Từ chối' };
  } else if (action === 'return') {
    steps[i] = { ...st, ...stamp, status: 'Yêu cầu bổ sung' };
    patch = { steps, status: 'Chờ bổ sung', returnNote: note || '' };
  }
  const label = { approve: 'Duyệt', reject: 'Từ chối', return: 'Yêu cầu bổ sung' }[action];
  await updateDoc(doc(db, coll, d.id), {
    ...patch, history: arrayUnion(logItem(profile, `${label} · ${st.label}`, note)),
    updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
}

// Người lập gửi lại sau khi bổ sung → quay về ĐÚNG bước đã yêu cầu
export async function resubmit(coll, d, changes, note, profile) {
  const steps = d.steps.map((s, i) => (i === d.currentStep ? { key: s.key, label: s.label, approver: s.approver || null, approvers: s.approvers || [], roles: s.roles || null, roleLabel: s.roleLabel || '', status: 'Chờ' } : s));
  await updateDoc(doc(db, coll, d.id), {
    ...changes, steps, status: d.currentStep > 0 ? 'Đang duyệt' : 'Chờ duyệt', returnNote: '',
    round: (d.round || 1) + 1,
    history: arrayUnion(logItem(profile, 'Gửi lại sau bổ sung', note)),
    updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
}

// Người tạo sửa / bổ sung khi đơn đang duyệt hoặc ĐÃ DUYỆT (chưa thanh toán), không cần chờ sếp trả lại:
// đã duyệt → mở lại bước duyệt cuối (sếp) để duyệt theo nội dung bổ sung; đang duyệt → bước hiện tại duyệt lại.
export async function supplement(coll, d, changes, note, summary, prev, profile) {
  const steps = d.steps || [];
  const idx = d.status === 'Đã duyệt' ? Math.max(0, steps.length - 1) : Math.min(d.currentStep || 0, Math.max(0, steps.length - 1));
  const reset = (s) => ({ key: s.key, label: s.label, approver: s.approver || null, approvers: s.approvers || [], roles: s.roles || null, roleLabel: s.roleLabel || '', status: 'Chờ' });
  const ns = steps.map((s, i) => (i === idx ? reset(s) : s));
  const at = new Date().toISOString();
  await updateDoc(doc(db, coll, d.id), {
    ...changes, steps: ns, currentStep: idx, status: idx > 0 ? 'Đang duyệt' : 'Chờ duyệt', returnNote: '',
    round: (d.round || 1) + 1,
    lastSupplement: { at, by: profile.email, byName: profile.name || '', note: note || '', summary, prevStatus: d.status },
    revisions: arrayUnion({ at, ...prev }),
    history: arrayUnion(logItem(profile, 'Bổ sung & gửi duyệt lại', [summary, note].filter(Boolean).join(' · '))),
    updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
  return ns[idx];
}

export async function cancelReq(coll, d, profile, note) {
  await updateDoc(doc(db, coll, d.id), {
    status: 'Đã hủy', history: arrayUnion(logItem(profile, 'Hủy đơn', note)), updatedAt: serverTimestamp(), updatedBy: profile.email,
  });
}

export const firstLog = (profile) => [logItem(profile, 'Tạo và gửi duyệt', '')];

// ===== Nghỉ phép =====
// Số ngày nghỉ: bỏ Chủ nhật, ngày lễ; thứ Bảy tính theo cấu hình (nghỉ / nửa ngày / cả ngày)
export function leaveDays(from, to, half, config, emp) {
  if (!from || !to || to < from) return 0;
  let n = 0;
  daysBetween(from, to).forEach((d) => { n += dayPlan(emp, d, config).value; });
  if (half && from === to) n = Math.min(n, 0.5);
  return n;
}

// Số ngày phép năm được hưởng trong năm: tiêu chuẩn + 1 ngày mỗi 5 năm thâm niên; năm đầu tính theo số tháng làm việc
export function annualEntitlement(emp, config, year = Number(today().slice(0, 4))) {
  const base = num(emp?.annualLeaveDays) || num(config.annualLeaveDays) || 12;
  const start = emp?.startDate;
  if (!start) return base + num(emp?.carryOver);
  const sy = Number(start.slice(0, 4));
  if (sy > year) return 0;
  let ent = base;
  if (sy === year) {
    const months = 12 - Number(start.slice(5, 7)) + 1;
    ent = Math.round((base * months / 12) * 2) / 2;
  }
  const seniority = Math.floor((year - sy) / 5);
  return ent + Math.max(0, seniority) + num(emp?.carryOver);
}

// Số dư phép năm.
// Năm bắt đầu dùng app: HR nhập "số phép còn lại tính đến ngày X" (leaveOpen*) → chỉ trừ các đơn đã duyệt từ ngày X trở đi.
// Các năm sau: tiêu chuẩn + thâm niên + phép chuyển năm trước. Cộng/trừ điều chỉnh tay (leaveAdjust) của năm đó.
export function leaveBalance(emp, leaves, config, year = today().slice(0, 4)) {
  const deductTypes = new Set((config.leaveTypes || []).filter((t) => t.deduct).map((t) => t.name));
  const opening = emp?.leaveOpenYear === String(year) && emp?.leaveOpenDate ? { date: emp.leaveOpenDate, left: num(emp.leaveOpenLeft) } : null;
  const mine = leaves.filter((l) => l.ownerEmail === emp?.email && deductTypes.has(l.type) && String(l.from || '').startsWith(year)
    && (!opening || l.from >= opening.date));
  const used = mine.filter((l) => l.status === 'Đã duyệt').reduce((s, l) => s + num(l.days), 0);
  const pending = mine.filter((l) => OPEN.includes(l.status) || l.status === 'Chờ bổ sung').reduce((s, l) => s + num(l.days), 0);
  const adjust = (emp?.leaveAdjust || []).filter((a) => String(a.date || '').startsWith(year)).reduce((s, a) => s + num(a.days), 0);
  const base = opening ? opening.left : annualEntitlement(emp, config, Number(year));
  const total = base + adjust;
  return { total, base, adjust, opening, used, pending, left: total - used, leftAfterPending: total - used - pending };
}

export function leaveSteps(emp, days, config) {
  const steps = [];
  if (emp?.managerEmail && emp.managerEmail !== emp.email) {
    steps.push({ key: 'manager', label: 'Cấp trên trực tiếp', approver: emp.managerEmail, roles: null, status: 'Chờ' });
  }
  steps.push({ key: 'hr', label: 'Nhân sự xác nhận', approver: null, roles: ['nhan_su'], roleLabel: 'Nhân sự (HR)', status: 'Chờ' });
  if (days > num(config.directorStepDays || 0)) {
    steps.push({ key: 'director', label: 'Giám đốc duyệt', approver: null, roles: ['giam_doc'], roleLabel: 'Giám đốc', status: 'Chờ' });
  }
  return steps;
}

// ===== Xe =====
// Đặt xe: Giám đốc (sếp) duyệt, hoặc người được Giám đốc phân quyền duyệt (Cài đặt → Duyệt đặt xe)
export function bookingSteps(fleet) {
  return [{ key: 'fleet', label: 'Duyệt đặt xe', approver: null, approvers: fleet?.approverEmails || [], roles: ['giam_doc'], roleLabel: 'Giám đốc', status: 'Chờ' }];
}
export const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;
// Người đi xe: chuyến của Giám đốc do tài xế đặt thì hiện tên Giám đốc
export const rider = (b) => (b.forDirector ? `GĐ ${b.directorName || ''}`.trim() : b.ownerName);
// Chuyến công tác của Giám đốc (tài xế đặt, hoặc Giám đốc tự đặt) không cần duyệt
export function directorTripSteps(profile) {
  return [{ key: 'fleet', label: 'Chuyến công tác của Giám đốc', approver: null, approvers: [], roles: ['giam_doc'], roleLabel: 'Giám đốc', status: 'Đã duyệt', by: profile.email, byName: profile.name, at: new Date().toISOString(), note: 'Không cần duyệt' }];
}
// Chế độ "ai đặt trước được xe": xác nhận ngay khi lưu
export function autoSteps(profile) {
  return [{ key: 'auto', label: 'Đặt trước được xe', approver: null, approvers: [], roles: [], roleLabel: 'Tự động', status: 'Đã duyệt', by: profile.email, byName: profile.name, at: new Date().toISOString(), note: 'Không cần phê duyệt' }];
}
// Đặt xe còn giữ chỗ (đang chờ hoặc đã duyệt)
export const BOOKING_HOLD = ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung', 'Đã duyệt'];
export function vehicleConflicts(bookings, vehicleId, start, end, exceptId) {
  return bookings.filter((b) => b.vehicleId === vehicleId && b.id !== exceptId && BOOKING_HOLD.includes(b.status) && overlaps(start, end, b.start, b.end));
}

// Cảnh báo hạn: đỏ quá hạn, cam còn ≤ 30 ngày, xanh ổn
export function dueTone(ymd) {
  if (!ymd) return { tone: '', text: '—' };
  const t = today();
  if (ymd < t) return { tone: 'red', text: 'Quá hạn' };
  if (ymd <= addDays(t, 30)) return { tone: 'amber', text: 'Sắp đến hạn' };
  return { tone: 'green', text: 'Còn hạn' };
}

// ===== Luồng duyệt cấu hình được (Phân quyền & luồng duyệt) =====
// Dựng các bước duyệt cụ thể cho 1 đơn từ cấu hình: bước không có người duyệt thì bỏ qua;
// nếu không còn bước nào thì chuyển cho Giám đốc.
export function resolveStep(def, requester, employees, superAdmins) {
  const active = employees.filter((e) => e.status !== 'Đã nghỉ việc');
  let people = [];
  if (def.type === 'manager') people = requester?.managerEmail ? [requester.managerEmail] : [];
  else if (def.type === 'people') people = def.people || [];
  else {
    const rs = def.roles || [];
    people = active.filter((e) => (e.roles || []).some((r) => rs.includes(r))).map((e) => e.email);
    if (rs.some((r) => r === 'giam_doc' || r === 'admin')) people.push(...superAdmins);
  }
  return [...new Set(people)].filter((p) => p && p !== requester?.email);
}

export function buildSteps(flowDefs, requester, { days = 0, employees, superAdmins, roleLabel }) {
  const steps = [];
  (flowDefs || []).forEach((def) => {
    if ((def.companies || []).length && !def.companies.includes(requester?.company)) return;
    if (num(def.minDays) > 0 && !(days > num(def.minDays))) return;
    const approvers = resolveStep(def, requester, employees, superAdmins);
    if (!approvers.length) return; // không có người duyệt → bỏ qua bước
    steps.push({
      key: def.id, label: def.label || 'Duyệt', approver: null, approvers, roles: def.type === 'roles' ? def.roles : [],
      roleLabel: def.type === 'manager' ? 'Cấp trên trực tiếp' : def.type === 'roles' ? (def.roles || []).map(roleLabel).join(' / ') : '',
      status: 'Chờ',
    });
  });
  if (!steps.length) {
    const boss = resolveStep({ type: 'roles', roles: ['giam_doc'] }, requester, employees, superAdmins);
    steps.push({ key: 'fallback', label: 'Giám đốc duyệt', approver: null, approvers: boss, roles: ['giam_doc'], roleLabel: 'Giám đốc', status: 'Chờ' });
  }
  return steps;
}
export const allApprovers = (steps) => [...new Set(steps.flatMap((s) => [s.approver, ...(s.approvers || [])]).filter(Boolean))];
