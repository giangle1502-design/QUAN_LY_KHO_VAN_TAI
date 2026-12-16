import { weekday } from './utils';

// ===== Ca làm việc & lịch làm việc từng nhân viên =====
// Ca: { id, name, start, end, value (công/ngày: 1 hoặc 0.5), fullBefore (xác nhận/vào trước giờ này = đủ công) }
export const WEEKDAYS = [[1, 'Thứ Hai'], [2, 'Thứ Ba'], [3, 'Thứ Tư'], [4, 'Thứ Năm'], [5, 'Thứ Sáu'], [6, 'Thứ Bảy'], [0, 'Chủ nhật']];

export function shiftsOf(config) {
  if (config.shifts?.length) return config.shifts;
  return [
    { id: 'hc', name: 'Hành chính 8:00–17:00', start: '08:00', end: '17:00', value: 1, fullBefore: config.fullDayBefore || '10:00' },
    { id: 'sang', name: 'Sáng 7:30–16:30', start: '07:30', end: '16:30', value: 1, fullBefore: config.fullDayBefore || '10:00' },
    { id: 'nua', name: 'Nửa ngày sáng 8:00–12:00', start: '08:00', end: '12:00', value: 0.5, fullBefore: '09:00' },
  ];
}
export const defaultShift = (config) => { const all = shiftsOf(config); return all.find((s) => s.id === config.defaultShiftId) || all[0]; };

// Kế hoạch làm việc của nhân viên trong ngày: { off, shift, value }
// Lịch riêng của nhân viên (emp.schedule[thứ] = mã ca | 'off') ưu tiên; nếu không có thì theo ca mặc định của nhân viên / công ty,
// Chủ nhật nghỉ, thứ Bảy theo Cài đặt (nghỉ / nửa ngày / cả ngày). Ngày lễ luôn nghỉ.
export function dayPlan(emp, ymd, config) {
  const wd = weekday(ymd);
  if ((config.holidays || []).includes(ymd)) return { off: true, holiday: true, shift: null, value: 0 };
  const all = shiftsOf(config);
  const own = emp?.schedule?.[wd];
  if (own === 'off') return { off: true, shift: null, value: 0 };
  if (own) { const s = all.find((x) => x.id === own); if (s) return { off: false, shift: s, value: Number(s.value) || 1 }; }
  const base = all.find((x) => x.id === emp?.shiftId) || defaultShift(config);
  if (wd === 0) return { off: true, shift: null, value: 0 };
  if (wd === 6) {
    if (config.saturday === 'off') return { off: true, shift: null, value: 0 };
    if (config.saturday === 'half') return { off: false, shift: { ...base, end: '12:00' }, value: 0.5 };
  }
  return { off: false, shift: base, value: Number(base.value) || 1 };
}

export const shiftLabel = (s) => (s ? `${s.start}–${s.end}` : 'Nghỉ');
// Mô tả ngắn lịch tuần của nhân viên
export function weekSummary(emp, config) {
  const all = shiftsOf(config);
  const parts = WEEKDAYS.map(([wd, l]) => {
    const own = emp?.schedule?.[wd];
    if (!own) return null;
    return `${l.replace('Thứ ', 'T').replace('Chủ nhật', 'CN').replace('Hai', '2').replace('Ba', '3').replace('Tư', '4').replace('Năm', '5').replace('Sáu', '6').replace('Bảy', '7')}: ${own === 'off' ? 'nghỉ' : shiftLabel(all.find((x) => x.id === own))}`;
  }).filter(Boolean);
  const base = all.find((x) => x.id === emp?.shiftId);
  return [base ? shiftLabel(base) : '', ...parts].filter(Boolean).join(' · ');
}

// Hình thức chấm công của nhân viên: 'machine' = máy chấm công khuôn mặt (nhập Excel), 'app' = tự xác nhận trên app, 'both' = cả hai
// 'auto' = tự động đủ công (Sale): không phải chấm, ngày không làm thì tự tạo đơn nghỉ phép
export const ATT_METHODS = [['machine', 'Máy chấm công (văn phòng)'], ['app', 'Tự chấm trên app (thị trường / bên ngoài)'], ['both', 'Cả hai'], ['auto', 'Tự động đủ công (Sale)']];
// Nhân viên Sale (vai trò / chức danh / phòng có chữ "sale" hoặc "kinh doanh") mặc định tự động đủ công
export const isSaleEmp = (emp) => /sale|kinh doanh/i.test([...(emp?.roles || []), emp?.position || '', emp?.title || '', emp?.departmentName || ''].join(' '));
export const attMethod = (emp, config) => emp?.attMethod || (isSaleEmp(emp) ? 'auto' : config.attMethodDefault || 'machine');
export const attMethodLabel = (m) => ({ machine: 'Máy chấm công', app: 'Tự chấm trên app', both: 'Máy + app', auto: 'Tự động đủ công' }[m] || m);
