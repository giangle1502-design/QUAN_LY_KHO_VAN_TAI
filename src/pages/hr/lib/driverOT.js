// ===== Tăng ca tài xế =====
// Giờ làm chuẩn tài xế (mặc định 09:00–18:00, đổi ở Cài đặt).
// Tăng ca sáng: từ giờ tài xế bắt đầu (giờ đi, hoặc giờ tài xế chọn khi đi đón Giám đốc sớm) đến giờ bắt đầu chuẩn.
// Tăng ca tối: từ giờ kết thúc chuẩn đến giờ tài xế xác nhận trả xe (chưa trả → tạm tính theo giờ về dự kiến).
// Nghỉ phép nửa ngày buổi sáng vẫn tính tăng ca tối bình thường. Nhiều chuyến cùng ngày: gộp khoảng giờ, không tính trùng.
const toMin = (hm) => { const [h, m] = String(hm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const minOf = (dt) => toMin(String(dt).slice(11, 16));
const dayOf = (dt) => String(dt).slice(0, 10);
const merge = (iv) => iv.sort((a, b) => a[0] - b[0]).reduce((o, x) => { const l = o[o.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else o.push([...x]); return o; }, []);
const len = (iv) => iv.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);

export const DRIVER_TRIP = ['Đã duyệt', 'Hoàn tất'];
export function driverWindow(config) { return { ws: toMin(config.driverStart || '09:00'), we: toMin(config.driverEnd || '18:00') }; }

// Trả về [{ date, driverEmail, morning (phút), evening (phút), trips: [booking], tentative }]
export function driverOT(bookings, config, { month, driverEmail } = {}) {
  const { ws, we } = driverWindow(config);
  const map = new Map();
  const add = (em, d, kind, iv, b, tent) => {
    if (month && !d.startsWith(month)) return;
    const k = em + '|' + d;
    const r = map.get(k) || { date: d, driverEmail: em, am: [], pm: [], trips: [], tentative: false };
    r[kind].push(iv); if (!r.trips.includes(b)) r.trips.push(b); if (tent) r.tentative = true;
    map.set(k, r);
  };
  bookings.filter((b) => b.driverEmail && DRIVER_TRIP.includes(b.status) && (!driverEmail || b.driverEmail === driverEmail)).forEach((b) => {
    const S = b.driverStart && b.driverStart < b.start ? b.driverStart : b.start;
    const tent = !b.actualEnd;
    const E = b.actualEnd || b.end;
    if (!S || !E || E <= S) return;
    const sd = dayOf(S), ed = dayOf(E), s = minOf(S), e = minOf(E);
    if (sd === ed) {
      if (s < ws) add(b.driverEmail, sd, 'am', [s, Math.min(e, ws)], b, tent);
      if (e > we) add(b.driverEmail, sd, 'pm', [Math.max(s, we), e], b, tent);
    } else {
      if (s < ws) add(b.driverEmail, sd, 'am', [s, ws], b, tent);
      if (s > we) add(b.driverEmail, sd, 'pm', [s, 24 * 60], b, tent);
      if (e > we) add(b.driverEmail, ed, 'pm', [we, e], b, tent);
      if (e < ws) add(b.driverEmail, ed, 'am', [0, e], b, tent);
    }
  });
  return [...map.values()].map((r) => ({ ...r, morning: len(merge(r.am)), evening: len(merge(r.pm)) }))
    .map((r) => ({ ...r, total: r.morning + r.evening })).sort((a, b) => a.date.localeCompare(b.date) || a.driverEmail.localeCompare(b.driverEmail));
}
export const fmtHM = (min) => (min ? `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}` : '');
export const hours = (min) => Math.round((min / 60) * 100) / 100;
