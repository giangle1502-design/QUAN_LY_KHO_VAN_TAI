import { vnDate } from '../lib/trips';

// ============================================================================
// Nút chọn nhanh khoảng ngày cho các danh sách / báo cáo: Tuần này, Tuần trước, Tháng này, Tháng trước.
// Tuần tính từ thứ Hai đến Chủ nhật, tháng tính trọn tháng (theo giờ Việt Nam).
// Dùng: <DatePresets from={from} to={to} onPick={(r) => setRange(r)} />  (r = { from, to })
// ============================================================================

const ymd = (d) => d.toISOString().slice(0, 10);
const at = (s) => new Date(`${s}T00:00:00Z`);
const plus = (s, days) => { const d = at(s); d.setUTCDate(d.getUTCDate() + days); return ymd(d); };

export function presetRange(key, today = vnDate()) {
  const d = at(today);
  const dow = (d.getUTCDay() + 6) % 7; // thứ Hai = 0
  const monday = plus(today, -dow);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const monthOf = (yy, mm) => ({ from: ymd(new Date(Date.UTC(yy, mm, 1))), to: ymd(new Date(Date.UTC(yy, mm + 1, 0))) });
  switch (key) {
    case 'week': return { from: monday, to: plus(monday, 6) };
    case 'lastWeek': return { from: plus(monday, -7), to: plus(monday, -1) };
    case 'lastMonth': return monthOf(y, m - 1);
    case 'month':
    default: return monthOf(y, m);
  }
}
export const thisMonth = () => presetRange('month');

export const DATE_PRESETS = [['week', 'Tuần này'], ['lastWeek', 'Tuần trước'], ['month', 'Tháng này'], ['lastMonth', 'Tháng trước']];

export default function DatePresets({ from, to, onPick, style }) {
  const today = vnDate();
  const cur = DATE_PRESETS.find(([k]) => { const r = presetRange(k, today); return r.from === from && r.to === to; })?.[0] || '';
  return (
    <div className="seg date-presets no-print" style={style} title="Chọn nhanh khoảng ngày">
      {DATE_PRESETS.map(([k, label]) => (
        <button key={k} type="button" className={cur === k ? 'on' : ''} onClick={() => onPick(presetRange(k, today))}>{label}</button>
      ))}
    </div>
  );
}
