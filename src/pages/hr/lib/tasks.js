import { addDays, daysBetween, monthEnd, today, weekday, weekStart } from './utils';

export const FREQS = ['Một lần', 'Hằng ngày', 'Hằng tuần', 'Hằng tháng', 'Hằng quý', 'Hằng năm'];
export const TASK_STATUSES = ['Mới', 'Đang làm', 'Hoàn thành', 'Hủy'];
export const PRIORITIES = ['Thấp', 'Bình thường', 'Cao', 'Gấp'];
export const DEFAULT_GROUPS = ['Thuế', 'Hóa đơn', 'Công nợ phải thu', 'Công nợ phải trả', 'Ngân hàng', 'Kho', 'Lương & BHXH', 'Báo cáo', 'Hành chính', 'Khác'];

const pad = (n) => String(n).padStart(2, '0');
const clampDay = (y, m, d) => { const last = Number(monthEnd(`${y}-${pad(m)}-01`).slice(8)); return `${y}-${pad(m)}-${pad(Math.min(Math.max(1, d || 1), last))}`; };

// Kỳ + hạn của việc định kỳ chứa ngày `ymd`
function periodOf(t, ymd) {
  const y = Number(ymd.slice(0, 4)); const m = Number(ymd.slice(5, 7));
  switch (t.frequency) {
    case 'Hằng ngày': return { key: ymd, label: ymd, due: ymd };
    case 'Hằng tuần': { const ws = weekStart(ymd); return { key: ws, due: addDays(ws, ((Number(t.dueDay) || 5) + 6) % 7) }; }
    case 'Hằng tháng': return { key: `${y}-${pad(m)}`, due: clampDay(y, m, Number(t.dueDay) || 28) };
    case 'Hằng quý': { const q = Math.ceil(m / 3); const mm = (q - 1) * 3 + (Number(t.dueMonth) || 3); return { key: `${y}-Q${q}`, due: clampDay(y, mm, Number(t.dueDay) || 28) }; }
    case 'Hằng năm': return { key: `${y}`, due: clampDay(y, Number(t.dueMonth) || 12, Number(t.dueDay) || 31) };
    default: return { key: 'once', due: t.dueDate || t.startDate };
  }
}

export function periodLabel(t, key) {
  switch (t.frequency) {
    case 'Hằng ngày': return `${key.slice(8)}/${key.slice(5, 7)}`;
    case 'Hằng tuần': return `Tuần từ ${key.slice(8)}/${key.slice(5, 7)}`;
    case 'Hằng tháng': return `Tháng ${key.slice(5)}/${key.slice(0, 4)}`;
    case 'Hằng quý': return `Quý ${key.slice(6)}/${key.slice(0, 4)}`;
    case 'Hằng năm': return `Năm ${key}`;
    default: return 'Một lần';
  }
}

export function dueRule(t) {
  switch (t.frequency) {
    case 'Hằng ngày': return 'Mỗi ngày làm việc';
    case 'Hằng tuần': return `Hạn ${['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][Number(t.dueDay ?? 5) % 7]} hằng tuần`;
    case 'Hằng tháng': return `Hạn ngày ${t.dueDay || 28} hằng tháng`;
    case 'Hằng quý': return `Hạn ngày ${t.dueDay || 28} tháng thứ ${t.dueMonth || 3} của quý`;
    case 'Hằng năm': return `Hạn ${pad(t.dueDay || 31)}/${pad(t.dueMonth || 12)} hằng năm`;
    default: return t.dueDate ? `Hạn ${t.dueDate.split('-').reverse().join('/')}` : '';
  }
}

// Sinh các lần thực hiện (occurrence) của mọi việc có hạn nằm trong [from, to]
// occurrence: { task, key, due, done, doneDate, note, late, overdue }
export function occurrences(tasks, from, to, config) {
  const hol = new Set(config.holidays || []);
  const ref = today();
  const out = [];
  tasks.forEach((t) => {
    if (t.status === 'Hủy' || t.active === false) return;
    if (t.frequency === 'Một lần' || !t.frequency) {
      const due = t.dueDate || t.startDate || '';
      const done = t.status === 'Hoàn thành';
      // việc một lần: hiện nếu hạn trong kỳ, hoặc còn chưa xong mà đã quá hạn từ trước
      if ((due >= from && due <= to) || (!done && due && due < from && to >= ref) || (!due && !done)) {
        out.push({ task: t, key: 'once', due, done, doneDate: t.completedDate || '', note: t.doneNote || '', progress: Number(t.progress) || (done ? 100 : 0) });
      }
      return;
    }
    const start = t.startDate || '2000-01-01';
    const end = t.endDate || '9999-12-31';
    const seen = new Set();
    daysBetween(from, to).forEach((d) => {
      const p = periodOf(t, d);
      if (seen.has(p.key)) return;
      seen.add(p.key);
      if (p.due < from || p.due > to || p.due < start || p.due > end) return;
      if (t.frequency === 'Hằng ngày') {
        const wd = weekday(d);
        if (wd === 0 || hol.has(d) || (wd === 6 && config.saturday === 'off')) return;
      }
      const c = t.completions?.[p.key];
      out.push({ task: t, key: p.key, due: p.due, done: !!c?.done, doneDate: c?.date || '', note: c?.note || '', by: c?.byName || '' });
    });
  });
  return out.map((o) => ({ ...o, late: o.done && o.doneDate && o.due && o.doneDate > o.due, overdue: !o.done && o.due && o.due < ref }));
}
