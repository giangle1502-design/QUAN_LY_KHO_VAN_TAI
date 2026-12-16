import { collection, doc, getDocs, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { attMethod, dayPlan } from './shifts';
import { norm } from './utils';

// Đề xuất ký hiệu công từ giờ máy: vào trước giờ "đủ công" của ca → X; vào sau hoặc ra trước 12:30 → ½
export function faceMark(fl, plan, config) {
  if (!fl?.in) return '';
  const fb = plan?.shift?.fullBefore || config.fullDayBefore || '10:00';
  if (fl.in > fb) return '½';
  if (fl.out && fl.out < '12:30' && (plan?.value || 1) >= 1) return '½';
  return 'X';
}

// Ghép nhân viên với dòng trên máy chấm công.
// Thứ tự: Mã máy chấm công → Mã NV → Họ tên. Tên so kiểu viết liền không dấu ("DAMTHITHUE" = "Đàm Thị Huệ").
// Mã bị trùng giữa nhiều nhân viên thì chọn người trùng tên; mã NV trỏ tới người khác tên với người trên máy thì ưu tiên tên.
const cpt = (s) => norm(s).replace(/ /g, '');
export function makeMatcher(employees) {
  const face = new Map(); const code = new Map(); const name = new Map();
  const add = (m, k, e) => { if (!k) return; if (!m.has(k)) m.set(k, []); if (!m.get(k).includes(e)) m.get(k).push(e); };
  employees.forEach((e) => {
    if (e.faceId) { add(face, cpt(e.faceId), e); add(face, cpt(String(e.faceId).replace(/^0+/, '')), e); }
    if (e.code) { add(code, cpt(e.code), e); add(code, cpt(String(e.code).replace(/^0+/, '')), e); }
    if (e.name) add(name, cpt(e.name), e);
  });
  const get = (m, ...ks) => [...new Set(ks.filter(Boolean).flatMap((k) => m.get(k) || []))];
  const pick = (list, byName) => (list.length === 1 ? list[0] : list.filter((e) => byName.includes(e)).length === 1 ? list.find((e) => byName.includes(e)) : null);
  return (id, nm) => {
    const i = cpt(id); const i0 = cpt(String(id || '').replace(/^0+/, '')); const n = cpt(nm);
    const byName = n ? get(name, n) : [];
    const f = pick(get(face, i, i0), byName) || (n ? pick(get(face, n), byName) : null);
    if (f) return f;
    const cs = get(code, i, i0);
    if (cs.length) {
      const c = pick(cs, byName);
      if (c && !(byName.length === 1 && byName[0] !== c)) return c;
      if (byName.length === 1) return byName[0];
      return c;
    }
    return byName.length === 1 ? byName[0] : null;
  };
}

// Nhân viên đang làm có Mã NV / Mã máy chấm công trùng nhau → cảnh báo trên màn hình nhập
export function dupIds(employees) {
  const out = []; const seen = (k, label) => { const m = new Map(); employees.filter((e) => e.status !== 'Đã nghỉ việc' && e[k]).forEach((e) => { const x = cpt(e[k]); m.set(x, [...(m.get(x) || []), e]); }); m.forEach((v) => { if (v.length > 1) out.push(`${label} ${v[0][k]}: ${v.map((e) => e.name).join(', ')}`); }); };
  seen('code', 'Mã NV'); seen('faceId', 'Mã máy chấm công');
  return out;
}

/**
 * Ghi faceLogs (và xác nhận vào bảng công nếu confirmToo).
 * logs: [{ e, date, punches: ['HH:mm', …] }]
 * merge = true: gộp với giờ chấm đã có (đồng bộ nhiều lần trong ngày) và cập nhật lại ngày công do máy xác nhận trước đó.
 */
export async function applyFaceLogs({ logs, config, leaves, profile, email, confirmToo = true, overwrite = false, merge = false, source = '', canUnlock = false }) {
  const res = { n: 0, conf: 0, skipLeave: 0, skipped: 0, appOnly: 0, locked: 0 };
  if (!logs.length) return res;
  const months = [...new Set(logs.map((l) => l.date.slice(0, 7)))];
  const lockedM = new Set();
  if (!canUnlock) {
    const ls = await getDocs(collection(db, 'attendanceLocks'));
    ls.docs.forEach((d) => { if (d.data().locked === true && months.includes(d.id)) lockedM.add(d.id); });
  }
  const oldFace = new Map(); const oldAtt = new Map();
  for (const m of months) {
    if (merge) (await getDocs(query(collection(db, 'faceLogs'), where('month', '==', m)))).docs.forEach((d) => oldFace.set(d.id, d.data()));
    if (confirmToo) (await getDocs(query(collection(db, 'attendance'), where('month', '==', m)))).docs.forEach((d) => oldAtt.set(d.id, d.data()));
  }
  const ops = [];
  logs.forEach((l) => {
    const e = l.e; const id = `${l.date}_${e.email}`;
    if (lockedM.has(l.date.slice(0, 7))) { res.locked++; return; }
    const prev = merge ? oldFace.get(id)?.punches || [] : [];
    const t = [...new Set([...prev, ...l.punches])].filter(Boolean).sort();
    if (!t.length) return;
    const fl = { in: t[0], out: t.length > 1 ? t[t.length - 1] : '' };
    if (merge && oldFace.has(id) && prev.length === t.length) return; // không có giờ mới
    const watchers = [...new Set([e.email, e.managerEmail].filter(Boolean))];
    ops.push((b) => b.set(doc(db, 'faceLogs', id), {
      ownerEmail: e.email, ownerName: e.name, date: l.date, month: l.date.slice(0, 7), in: fl.in, out: fl.out, punches: t,
      managerEmail: e.managerEmail || '', watchers, source, importedBy: email, importedAt: serverTimestamp(),
    }));
    res.n++;
    if (!confirmToo) return;
    if (['app', 'auto'].includes(attMethod(e, config))) { res.appOnly++; return; }
    if (leaves.some((x) => x.ownerEmail === e.email && x.status === 'Đã duyệt' && !x.half && x.from <= l.date && x.to >= l.date)) { res.skipLeave++; return; }
    const old = oldAtt.get(id);
    if (old && old.status === 'Đã xác nhận' && old.source !== 'face' && !overwrite) { res.skipped++; return; }
    const mark = faceMark(fl, dayPlan(e, l.date, config), config);
    ops.push((b) => b.set(doc(db, 'attendance', id), {
      ownerEmail: e.email, ownerName: e.name, company: e.company || '', departmentId: e.departmentId || '', date: l.date, month: l.date.slice(0, 7),
      checkIn: fl.in, checkOut: fl.out, mode: 'Tại văn phòng', note: 'Theo máy chấm công', source: 'face', status: 'Đã xác nhận', mark, reason: '',
      managerEmail: e.managerEmail || '', watchers: [...new Set([...watchers, email])],
      confirmedBy: email, confirmedByName: profile.name, confirmedAt: serverTimestamp(), createdAt: old?.createdAt || serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email,
    }));
    res.conf++;
  });
  for (let k = 0; k < ops.length; k += 400) { const b = writeBatch(db); ops.slice(k, k + 400).forEach((fn) => fn(b)); await b.commit(); }
  return res;
}
