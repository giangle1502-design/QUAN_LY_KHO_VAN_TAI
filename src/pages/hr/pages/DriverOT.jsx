import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBookings } from '../lib/pending';
import { DRIVER_TRIP, driverOT, fmtHM, hours } from '../lib/driverOT';
import { rider } from '../lib/flow';
import { addDays, fmtDate, fmtDT, fmtInt, today, weekday } from '../lib/utils';
import DataTable from '../components/DataTable';
import { Tabs } from '../components/ui';

// Báo cáo tăng ca tài xế theo tháng (tài xế xem phần của mình; Hành chính / Kế toán / Giám đốc xem tất cả)
export default function DriverOT() {
  const { config, employees, email, can } = useApp();
  const { data: bookings } = useBookings();
  const all = can('viewDriverOT');
  const [month, setMonth] = useState(today().slice(0, 7));
  const [tab, setTab] = useState('week');
  // Tuần: thứ Hai → Chủ nhật
  const monday = (d) => addDays(d, -((weekday(d) + 6) % 7));
  const [wk, setWk] = useState(monday(today()));
  const wkEnd = addDays(wk, 6);
  const WD = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const otAll = useMemo(() => driverOT(bookings, config, { driverEmail: all ? undefined : email }), [bookings, config, all, email]);
  const weekRows = useMemo(() => bookings
    .filter((b) => b.driverEmail && DRIVER_TRIP.concat(['Chờ duyệt', 'Đang duyệt']).includes(b.status) && (all || b.driverEmail === email))
    .filter((b) => String(b.start).slice(0, 10) <= wkEnd && String(b.actualEnd || b.end).slice(0, 10) >= wk)
    .map((b) => {
      const d0 = String(b.start).slice(0, 10), d1 = String(b.actualEnd || b.end).slice(0, 10);
      const ot = otAll.filter((o) => o.driverEmail === b.driverEmail && o.trips.some((t) => t.id === b.id) && o.date >= wk && o.date <= wkEnd).reduce((x, o) => x + o.total, 0);
      const who = [rider(b), ...(b.travelerNames || [])].filter(Boolean);
      return { ...b, d0, d1, who, ot, km: b.kmEnd ? b.kmEnd - (b.kmStart || 0) : 0 };
    }).sort((a, b2) => (name(a.driverEmail) || '').localeCompare(name(b2.driverEmail) || '') || String(a.start).localeCompare(String(b2.start))), [bookings, wk, wkEnd, all, email, otAll]);
  const name = (em) => employees.find((e) => e.email === em)?.name || em;
  const rows = useMemo(() => driverOT(bookings, config, { month, driverEmail: all ? undefined : email }), [bookings, config, month, all, email]);
  const sum = useMemo(() => {
    const m = new Map();
    rows.forEach((r) => { const x = m.get(r.driverEmail) || { id: r.driverEmail, driverEmail: r.driverEmail, days: 0, morning: 0, evening: 0, total: 0, tentative: 0 }; x.days++; x.morning += r.morning; x.evening += r.evening; x.total += r.total; if (r.tentative) x.tentative++; m.set(r.driverEmail, x); });
    return [...m.values()];
  }, [rows]);
  const ws = config.driverStart || '09:00', we = config.driverEnd || '18:00';
  return (
    <>
      <div className="page-head"><h1>⏱ Tài xế: lịch chạy & tăng ca</h1>
        <div className="actions"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></div></div>
      <p className="small">Giờ làm chuẩn tài xế <b>{ws}–{we}</b> (đổi ở Cài đặt). Tăng ca sáng: từ giờ đi (hoặc giờ tài xế chọn bắt đầu khi đón Giám đốc) đến {ws}. Tăng ca tối: từ {we} đến giờ tài xế xác nhận trả xe. Dòng ⚠ là chuyến chưa xác nhận trả xe — đang tạm tính theo giờ về dự kiến.</p>
      <Tabs value={tab} onChange={setTab} tabs={[['week', 'Lịch chạy theo tuần'], ['day', 'Tăng ca theo ngày'], ['sum', 'Tổng tăng ca theo tài xế']]} />
      {tab === 'week' ? (
        <>
          <div className="actions" style={{ margin: '8px 0' }}>
            <button className="btn sm" onClick={() => setWk(addDays(wk, -7))}>◀ Tuần trước</button>
            <input type="date" value={wk} onChange={(e) => e.target.value && setWk(monday(e.target.value))} />
            <b>Tuần {fmtDate(wk)} – {fmtDate(wkEnd)}</b>
            <button className="btn sm" onClick={() => setWk(addDays(wk, 7))}>Tuần sau ▶</button>
            {wk !== monday(today()) && <button className="btn sm" onClick={() => setWk(monday(today()))}>Tuần này</button>}
            <button className="btn sm" onClick={() => window.print()}>🖨 In</button>
          </div>
          <p className="small">{weekRows.length} chuyến · {new Set(weekRows.map((r) => r.driverEmail)).size} tài xế · tổng tăng ca {fmtHM(weekRows.reduce((x, r) => x + r.ot, 0)) || '0'} giờ</p>
          <DataTable id="driverWeek" rows={weekRows} exportName={`LichChayTaiXe_${wk}`}
            columns={[
              { key: 'driver', label: 'Tài xế', value: (r) => name(r.driverEmail), render: (r) => <b>{name(r.driverEmail)}</b> },
              { key: 'day', label: 'Ngày', value: (r) => r.d0, render: (r) => <>{WD[weekday(r.d0)]} {fmtDate(r.d0)}{r.d1 !== r.d0 && <> → {WD[weekday(r.d1)]} {fmtDate(r.d1)}</>}</> },
              { key: 'time', label: 'Giờ đi → trả xe', value: (r) => `${fmtDT(r.driverStart && r.driverStart < r.start ? r.driverStart : r.start)} → ${fmtDT(r.actualEnd || r.end)}`,
                render: (r) => <>{(r.driverStart && r.driverStart < r.start ? r.driverStart : r.start).slice(11, 16)} → {(r.actualEnd || r.end).slice(11, 16)}{!r.actualEnd && <span className="small"> (dự kiến)</span>}</> },
              { key: 'who', label: 'Đi với ai', value: (r) => r.who.join(', '), render: (r) => <>{r.forDirector && <span className="badge">GĐ</span>} {r.who.join(', ')}</> },
              { key: 'route', label: 'Lộ trình', value: (r) => `${r.fromPlace || ''} → ${r.toPlace || ''}` },
              { key: 'customer', label: 'Khách hàng', value: (r) => r.customer || '' },
              { key: 'purpose', label: 'Mục đích', value: (r) => r.purpose || '', hidden: true },
              { key: 'plate', label: 'Xe', value: (r) => r.plate || '' },
              { key: 'km', label: 'Km', num: true, value: (r) => r.km || 0, render: (r) => (r.km ? fmtInt(r.km) : '') },
              { key: 'ot', label: 'Tăng ca (giờ)', num: true, value: (r) => hours(r.ot), render: (r) => fmtHM(r.ot) },
              { key: 'status', label: 'Trạng thái', value: (r) => (r.status === 'Đã duyệt' && !r.actualEnd ? 'Chưa trả xe' : r.status) },
            ]} />
        </>
      ) : tab === 'day' ? (
        <DataTable id="driverOT" rows={rows.map((r) => ({ ...r, id: r.driverEmail + r.date }))} exportName={`TangCaTaiXe_${month}`}
          columns={[
            { key: 'date', label: 'Ngày', value: (r) => r.date, render: (r) => fmtDate(r.date) },
            { key: 'driver', label: 'Tài xế', value: (r) => name(r.driverEmail) },
            { key: 'trips', label: 'Chuyến', value: (r) => r.trips.map((b) => `${fmtDT(b.driverStart && b.driverStart < b.start ? b.driverStart : b.start)} → ${fmtDT(b.actualEnd || b.end)} ${b.toPlace || ''}`).join('; '),
              render: (r) => r.trips.map((b) => <div key={b.id} className="small">{fmtDT(b.driverStart && b.driverStart < b.start ? b.driverStart : b.start)} → {fmtDT(b.actualEnd || b.end)} · {b.toPlace}{b.forDirector ? ' · đón GĐ' : ''}{!b.actualEnd && <span className="badge amber"> ⚠ chưa trả xe</span>}</div>) },
            { key: 'am', label: `Tăng ca sáng (trước ${ws})`, num: true, value: (r) => hours(r.morning), render: (r) => fmtHM(r.morning) },
            { key: 'pm', label: `Tăng ca tối (sau ${we})`, num: true, value: (r) => hours(r.evening), render: (r) => fmtHM(r.evening) },
            { key: 'total', label: 'Tổng (giờ)', num: true, value: (r) => hours(r.total), render: (r) => <b>{fmtHM(r.total)}</b> },
          ]} />
      ) : (
        <DataTable id="driverOTsum" rows={sum} exportName={`TongTangCa_${month}`}
          columns={[
            { key: 'driver', label: 'Tài xế', value: (r) => name(r.driverEmail) },
            { key: 'days', label: 'Số ngày có tăng ca', num: true, value: (r) => r.days },
            { key: 'am', label: 'Tăng ca sáng (giờ)', num: true, value: (r) => hours(r.morning) },
            { key: 'pm', label: 'Tăng ca tối (giờ)', num: true, value: (r) => hours(r.evening) },
            { key: 'total', label: 'Tổng tăng ca (giờ)', num: true, value: (r) => hours(r.total), render: (r) => <b>{hours(r.total)}</b> },
            { key: 'tent', label: 'Chuyến chưa trả xe', num: true, value: (r) => r.tentative || 0, render: (r) => (r.tentative ? <span className="badge amber">⚠ {r.tentative}</span> : '') },
          ]} />
      )}
    </>
  );
}
