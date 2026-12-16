import { collection, doc, getDoc, getDocs, query, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';

// Đổi email nhân viên: chuyển hồ sơ sang email mới và cập nhật mọi chỗ đang dùng email cũ.
export async function changeEmployeeEmail(oldE, newE, data) {
  const ops = [];
  const put = (fn) => ops.push(fn);
  const rep = (arr) => (arr || []).map((x) => (x === oldE ? newE : x));

  // 1. Hồ sơ nhân viên
  put((b) => b.set(doc(db, 'hrEmployees', newE), data));
  put((b) => b.delete(doc(db, 'hrEmployees', oldE)));
  // 2. Ai có cấp trên là người này
  (await getDocs(query(collection(db, 'hrEmployees'), where('managerEmail', '==', oldE)))).docs
    .forEach((d) => put((b) => b.update(d.ref, { managerEmail: newE })));
  // 3. Trưởng phòng, tài xế phụ trách xe
  (await getDocs(query(collection(db, 'hrDepartments'), where('headEmail', '==', oldE)))).docs.forEach((d) => put((b) => b.update(d.ref, { headEmail: newE })));
  (await getDocs(query(collection(db, 'hrVehicles'), where('driverEmail', '==', oldE)))).docs.forEach((d) => put((b) => b.update(d.ref, { driverEmail: newE })));
  // 4. Đơn nghỉ, đặt xe, kế hoạch công việc (người tạo, người duyệt, người theo dõi)
  for (const coll of ['leaveRequests', 'vehicleBookings', 'workTasks']) {
    const seen = new Set();
    const docs = [
      ...(await getDocs(query(collection(db, coll), where('ownerEmail', '==', oldE)))).docs,
      ...(await getDocs(query(collection(db, coll), where('watchers', 'array-contains', oldE)))).docs,
    ].filter((d) => !seen.has(d.id) && seen.add(d.id));
    docs.forEach((d) => {
      const x = d.data();
      const p = { watchers: rep(x.watchers) };
      if (x.ownerEmail === oldE) p.ownerEmail = newE;
      if (x.createdBy === oldE) p.createdBy = newE;
      if (x.handoverTo === oldE) p.handoverTo = newE;
      if (x.steps) p.steps = x.steps.map((s) => ({ ...s, ...(s.approver === oldE ? { approver: newE } : {}), ...(s.approvers ? { approvers: rep(s.approvers) } : {}) }));
      put((b) => b.update(d.ref, p));
    });
  }
  // 5. Chấm công (mã bản ghi có chứa email → tạo lại với mã mới)
  (await getDocs(query(collection(db, 'attendance'), where('ownerEmail', '==', oldE)))).docs.forEach((d) => {
    const x = d.data();
    put((b) => b.set(doc(db, 'attendance', `${x.date}_${newE}`), { ...x, ownerEmail: newE, watchers: rep(x.watchers) }));
    put((b) => b.delete(d.ref));
  });
  (await getDocs(query(collection(db, 'attendance'), where('managerEmail', '==', oldE)))).docs
    .forEach((d) => put((b) => b.update(d.ref, { managerEmail: newE, watchers: rep(d.data().watchers) })));
  // 6. Người được phân quyền duyệt xe
  try {
    const f = await getDoc(doc(db, 'hrSettings', 'fleet'));
    if (f.exists() && (f.data().approverEmails || []).includes(oldE)) put((b) => b.update(f.ref, { approverEmails: rep(f.data().approverEmails) }));
  } catch { /* bỏ qua */ }

  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((fn) => fn(b));
    await b.commit();
  }
  // 7. Hồ sơ lương (chỉ Giám đốc có quyền)
  try {
    const p = await getDoc(doc(db, 'payrollProfiles', oldE));
    if (p.exists()) { const b = writeBatch(db); b.set(doc(db, 'payrollProfiles', newE), p.data()); b.delete(p.ref); await b.commit(); }
  } catch { /* không có quyền bảng lương thì bỏ qua */ }
  return ops.length;
}
