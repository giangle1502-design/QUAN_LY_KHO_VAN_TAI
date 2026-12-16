import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBookings, useVehicles } from '../lib/pending';
import { BOOKING_HOLD, rider } from '../lib/flow';
import { addDays, daysBetween, fmtDate, fmtDT, fmtNum, monthEnd, monthStart, today, WD, weekStart, weekday } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import { Empty, ErrorBox, Tabs } from '../components/ui';
import { BookingForm } from './Bookings';

const toMin = (hhmm) => { const [h, m] = String(hhmm || '00:00').split(':').map(Number); return h * 60 + (m || 0); };

// Phút bận của một lượt đặt trong khung giờ làm việc của ngày d
function busyMinutes(b, d, ws, we) {
  const s = b.start <= `${d}T00:00` ? 0 : b.start.slice(0, 10) === d ? toMin(b.start.slice(11)) : 1440;
  const eRaw = b.actualEnd && b.status === 'Hoàn tất' ? b.actualEnd : b.end;
  const e = eRaw >= `${addDays(d, 1)}T00:00` ? 1440 : eRaw.slice(0, 10) === d ? toMin(eRaw.slice(11)) : 0;
  return [Math.max(s, ws), Math.min(e, we)];
}

export default function Schedule() {
  const { config } = useApp();
  const { data: vehicles } = useVehicles();
  const { data: bookings, error } = useBookings();
  const [mode, setMode] = useState('week');
  const [anchor, setAnchor] = useState(today());
  const [type, setType] = useState('');
  const [showPending, setShowPending] = useState(true);
  const [book, setBook] = useState(null);

  const from = mode === 'week' ? weekStart(anchor) : monthStart(anchor);
  const to = mode === 'week' ? addDays(from, 6) : monthEnd(anchor);
  const days = daysBetween(from, to);
  const ws = toMin(config.workStart || '07:30');
  const we = toMin(config.workEnd || '17:30');
  const span = Math.max(60, we - ws);
  const hol = new Set(config.holidays || []);
  const workDay = (d) => !(weekday(d) === 0 || hol.has(d) || (weekday(d) === 6 && config.saturday === 'off'));

  const statuses = showPending ? [...BOOKING_HOLD, 'Hoàn tất'] : ['Đã duyệt', 'Hoàn tất'];
  const list = vehicles.filter((v) => !type || v.type === type).sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
  const types = [...new Set(vehicles.map((v) => v.type).filter(Boolean))];
  const inRange = bookings.filter((b) => statuses.includes(b.status) && b.start < `${addDays(to, 1)}T00:00` && (b.actualEnd || b.end) > `${from}T00:00`);

  const rows = useMemo(() => list.map((v) => {
    const mine = inRange.filter((b) => b.vehicleId === v.id);
    let busy = 0; let cap = 0;
    const cells = days.map((d) => {
      const segs = mine.map((b) => ({ b, r: busyMinutes(b, d, ws, we) })).filter((x) => x.r[1] > x.r[0]);
      if (workDay(d) && (v.status || 'Hoạt động') === 'Hoạt động') {
        cap += span;
        // gộp đoạn chồng nhau
        const rs = segs.map((x) => x.r).sort((a, b) => a[0] - b[0]);
        let cur = null; let m = 0;
        rs.forEach(([a, b]) => { if (!cur || a > cur[1]) { if (cur) m += cur[1] - cur[0]; cur = [a, b]; } else cur[1] = Math.max(cur[1], b); });
        if (cur) m += cur[1] - cur[0];
        busy += m;
      }
      return { d, segs };
    });
    return { v, cells, busyH: busy / 60, capH: cap / 60 };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [list, inRange, from, to, ws, we]);

  const shift = (n) => {
    if (mode === 'week') setAnchor(addDays(anchor, 7 * n));
    else { const [y, m] = anchor.split('-').map(Number); setAnchor(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10)); }
  };
  const doExport = () => exportSheets(`LichXe_${from}_${to}`, {
    'Tóm tắt': rows.map((r) => ({ Xe: r.v.plate, Loại: r.v.type || '', 'Tình trạng': r.v.status || 'Hoạt động', 'Giờ bận': fmtNum(r.busyH), 'Giờ trống': fmtNum(r.capH - r.busyH), 'Tỷ lệ sử dụng': r.capH ? fmtNum((r.busyH / r.capH) * 100) + '%' : '' })),
    'Chi tiết': inRange.map((b) => ({ Xe: b.plate, 'Người đi': rider(b), 'Người đặt': b.ownerName, 'Bắt đầu': fmtDT(b.start), 'Trả': fmtDT(b.actualEnd || b.end), 'Điểm đến': b.toPlace, 'Trạng thái': b.status })),
  });

  return (
    <>
      <div className="page-head">
        <h1>📅 Lịch xe trống</h1>
        <div className="actions">
          <button className="btn" onClick={doExport}>⬇ Excel</button>
          <button className="btn primary" onClick={() => setBook({})}>+ Đặt xe</button>
        </div>
      </div>
      <div className="filters">
        <Tabs value={mode} onChange={setMode} tabs={[['week', 'Theo tuần'], ['month', 'Theo tháng']]} />
        <button className="btn sm" onClick={() => shift(-1)}>‹</button>
        <b>{fmtDate(from)} – {fmtDate(to)}</b>
        <button className="btn sm" onClick={() => shift(1)}>›</button>
        <button className="btn sm" onClick={() => setAnchor(today())}>Hôm nay</button>
        {types.length > 0 && <Select value={type} onChange={(e) => setType(e.target.value)}><option value="">Tất cả loại xe</option>{types.map((t) => <option key={t}>{t}</option>)}</Select>}
        <label className="small"><input type="checkbox" checked={showPending} onChange={(e) => setShowPending(e.target.checked)} /> Hiện cả đơn chờ duyệt</label>
      </div>
      <ErrorBox error={error} />
      <div className="small" style={{ marginBottom: 8 }}>
        Mỗi ô là một ngày, khung giờ làm việc {config.workStart}–{config.workEnd}. <span className="gantt-key ok" /> Đã duyệt <span className="gantt-key wait" /> Chờ duyệt <span className="gantt-key done" /> Đã trả · Khoảng trắng = xe trống. Bấm vào khoảng trắng để đặt xe.
      </div>
      <div className="table-wrap">
        {list.length === 0 ? <Empty text="Chưa có xe. Hành chính thêm xe ở mục Danh sách xe." /> : (
          <table className={'gantt' + (mode === 'month' ? ' month' : '')}>
            <thead><tr>
              <th>Xe</th>
              {days.map((d) => <th key={d} className={(workDay(d) ? '' : 'off') + (d === today() ? ' today' : '')}>{WD[weekday(d)]}<div>{d.slice(8)}/{d.slice(5, 7)}</div></th>)}
              <th className="num">Bận</th><th className="num">Trống</th><th className="num">Sử dụng</th>
            </tr></thead>
            <tbody>
              {rows.map(({ v, cells, busyH, capH }) => {
                const inactive = (v.status || 'Hoạt động') !== 'Hoạt động';
                return (
                  <tr key={v.id}>
                    <td className="nowrap"><b>{v.plate}</b><div className="small">{v.type}{inactive && <span className="badge red">{v.status}</span>}</div></td>
                    {cells.map(({ d, segs }) => (
                      <td key={d} className={'gcell' + (workDay(d) ? '' : ' off') + (inactive ? ' inactive' : '')}
                        onClick={() => !inactive && setBook({ vehicleId: v.id, start: `${d}T${config.workStart || '08:00'}`, end: `${d}T${config.workEnd || '17:00'}` })}
                        title={segs.length ? segs.map(({ b }) => `${rider(b)}: ${fmtDT(b.start)} → ${fmtDT(b.actualEnd || b.end)} · ${b.toPlace} (${b.status})`).join('\n') : inactive ? v.status : 'Trống – bấm để đặt'}>
                        <div className="gbar">
                          {segs.map(({ b, r }) => (
                            <span key={b.id} className={'gseg ' + (b.status === 'Hoàn tất' ? 'done' : b.status === 'Đã duyệt' ? 'ok' : 'wait')}
                              style={{ left: `${((r[0] - ws) / span) * 100}%`, width: `${Math.max(3, ((r[1] - r[0]) / span) * 100)}%` }} />
                          ))}
                        </div>
                        {mode === 'week' && segs.length > 0 && <div className="gtext">{segs.map(({ b }) => (b.forDirector ? 'GĐ' : String(b.ownerName).split(' ').pop())).join(', ')}</div>}
                      </td>
                    ))}
                    <td className="num">{fmtNum(busyH)}h</td>
                    <td className="num">{fmtNum(Math.max(0, capH - busyH))}h</td>
                    <td className="num"><b>{capH ? fmtNum((busyH / capH) * 100) + '%' : '–'}</b></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {book && <BookingForm initial={book} bookings={bookings} vehicles={vehicles} onClose={() => setBook(null)} />}
    </>
  );
}
