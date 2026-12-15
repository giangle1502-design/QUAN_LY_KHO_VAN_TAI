import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useScope } from '../../components/ScopeFilter';
import DatePresets, { presetRange } from '../../components/DatePresets';
import { ErrorBox } from '../../components/ui';
import { ST, STATUS_META, fmtDuration, fmtTime, isUnloading, minutesBetween, purposeLabel, tripContList, vnDate } from '../../lib/trips';
import { totalPayload } from '../../components/TripBits';
import { carrierCodeOf } from '../../lib/carrierCode';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtInt, fmtNum, norm } from '../../lib/utils';
import { TripDetail } from '../../pages/transport/Overview';
import { ReportTable, toSheet } from './Reports';

// ============================================================================
// Báo cáo xe ra vào kho: mỗi dòng = 1 lượt xe vào kho có bảo vệ / thủ kho (xe lấy hàng và xe giao hàng vào kho).
// Ghi nhận xe đến (bảo vệ xếp tài), vào cửa nào, giờ xuất / nhập xong (thủ kho), giờ ra cổng; số xe, số cont, tài xế, đơn vị vận tải.
// Lọc theo ngày xe đến (Tuần này / Tháng này / tự chọn), kho / công ty (bộ lọc chung), chiều Nhập / Xuất, tình trạng trong kho.
// ============================================================================

const addDays = (ymd, k) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
// Kho xe vào: xe giao hàng vào kho (STO / cảng → Đức Hòa) tính kho nhận, còn lại kho của chuyến
const whOf = (t) => (t.yard === 'dest' ? t.destWarehouse : t.warehouse) || t.warehouse || '';
const inAtOf = (t) => (t.yard === 'dest' ? t.driverAtDestAt || t.gateConfirmTime : t.gateConfirmTime || t.arrivalTime) || '';
const stateOf = (t) => (t.status === ST.CANCELLED ? 'Đã hủy' : t.gateExitTime ? 'Đã ra cổng' : t.processDoneTime ? 'Xong, chờ ra cổng'
  : t.dockAssignTime ? 'Đang làm hàng ở cửa' : 'Chờ vào cửa');
const STATES = ['Chờ vào cửa', 'Đang làm hàng ở cửa', 'Xong, chờ ra cổng', 'Đã ra cổng', 'Đã hủy'];
const time = (key, label, extra = {}) => ({ key, label, nowrap: true, render: (r) => fmtTime(r[key]), excel: (r) => fmtTime(r[key]), sortVal: (r) => r[key] || '', ...extra });
const mins = (key, label, extra = {}) => ({ key, label, num: true, int: true, nowrap: true, render: (r) => (r[key] == null ? '' : fmtDuration(r[key])), ...extra });

const COLS = [
  { key: 'day', label: 'Ngày đến', date: true, nowrap: true },
  { key: 'id', label: 'Mã chuyến', nowrap: true },
  { key: 'dir', label: 'Nhập / Xuất', nowrap: true, style: (r) => ({ color: r.dir === 'Nhập' ? '#1b6e3a' : '#a35200', fontWeight: 600 }) },
  { key: 'plate', label: 'Biển số', nowrap: true, render: (r) => <span className="plate">{r.plate}</span>, excel: (r) => r.plate },
  { key: 'cont', label: 'Số cont', nowrap: true, render: (r) => (r.cont ? <b className="mono cont-no">{r.cont}</b> : ''), excel: (r) => r.cont },
  { key: 'warehouse', label: 'Kho' },
  { key: 'dock', label: 'Cửa', nowrap: true },
  { key: 'carrier', label: 'Đơn vị vận tải', nowrap: true, render: (r) => <span title={r.carrierName}>{r.carrier}</span>, excel: (r) => r.carrier },
  { key: 'driverName', label: 'Tài xế' },
  { key: 'idCard', label: 'CCCD', hideDefault: true },
  { key: 'driverPhone', label: 'Điện thoại', hideDefault: true },
  { key: 'parties', label: 'Khách hàng / NCC' },
  { key: 'purpose', label: 'Mục đích', hideDefault: true },
  { key: 'from', label: 'Lấy hàng từ', hideDefault: true },
  { key: 'tons', label: 'Tấn', num: true, sum: true },
  time('inAt', 'Giờ xe đến'),
  time('dockAt', 'Vào cửa'),
  time('doneAt', 'Xuất / nhập xong'),
  time('outAt', 'Ra cổng'),
  mins('waitMin', 'Chờ vào cửa'),
  mins('workMin', 'Làm hàng'),
  mins('stayMin', 'Tổng trong kho'),
  { key: 'state', label: 'Tình trạng trong kho', nowrap: true },
  { key: 'statusLabel', label: 'Trạng thái chuyến', hideDefault: true },
  { key: 'dockBy', label: 'Người chỉ định cửa', hideDefault: true },
  { key: 'doneBy', label: 'Người xác nhận xong', hideDefault: true },
  { key: 'note', label: 'Ghi chú', hideDefault: true },
];

// Tổng hợp theo kỳ: Ngày / Tuần (thứ Hai – Chủ nhật) / Tháng
const weekOf = (d) => { const x = new Date(`${d}T00:00:00Z`); return addDays(d, -((x.getUTCDay() + 6) % 7)); };
const periodOf = (by, d) => (by === 'week' ? weekOf(d) : by === 'month' ? d.slice(0, 7) : d);
const periodLabel = (by, k) => (by === 'week' ? `Tuần ${fmtDate(k)} – ${fmtDate(addDays(k, 6))}` : by === 'month' ? `Tháng ${k.slice(5, 7)}/${k.slice(0, 4)}` : fmtDate(k));
const periodRange = (by, k) => (by === 'week' ? { from: k, to: addDays(k, 6) } : by === 'month'
  ? { from: `${k}-01`, to: new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7), 0)).toISOString().slice(0, 10) } : { from: k, to: k });
const SUM_COLS = [
  { key: 'label', label: 'Kỳ', nowrap: true, sortVal: (r) => r.key },
  { key: 'total', label: 'Tổng xe', num: true, int: true, sum: true },
  { key: 'nIn', label: 'Xe nhập', num: true, int: true, sum: true },
  { key: 'nOut', label: 'Xe xuất', num: true, int: true, sum: true },
  { key: 'wait', label: 'Đang chờ vào cửa', num: true, int: true, sum: true },
  { key: 'work', label: 'Đang xuất / nhập', num: true, int: true, sum: true },
  { key: 'done', label: 'Đã xong', num: true, int: true, sum: true },
  { key: 'exited', label: 'Trong đó đã ra cổng', num: true, int: true, sum: true, hideDefault: true },
  { key: 'cancelled', label: 'Hủy', num: true, int: true, sum: true },
  { key: 'tons', label: 'Tấn', num: true, sum: true },
  mins('avgWait', 'TB chờ vào cửa'),
  mins('avgWork', 'TB làm hàng'),
];
const avgOf = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };

const byAction = (t, re) => { const h = [...(t.history || [])].reverse().find((x) => re.test(String(x.action || ''))); return h ? h.byName || h.by : ''; };

export default function TruckLog({ wh, co, q }) {
  const { inMyWarehouses } = useApp();
  const S = useScope(wh, co);
  const [range, setRange] = useState(() => presetRange('week'));
  const [dir, setDir] = useState('');
  const [state, setState] = useState('');
  const [by, setBy] = useState('day');
  const [raw, setRaw] = useState([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);

  // Ngày đến của xe giao hàng vào kho có thể sau ngày lập chuyến vài ngày: đọc rộng hơn 7 ngày rồi lọc theo giờ xe đến thật
  useEffect(() => {
    const qy = query(collection(db, 'trips'), where('arrivalDate', '>=', addDays(range.from || '2000-01-01', -7)), where('arrivalDate', '<=', range.to || '9999-12-31'));
    return onSnapshot(qy, (s) => { setRaw(s.docs.map((d) => ({ ...d.data(), id: d.id }))); setError(''); }, (e) => setError(e.message));
  }, [range.from, range.to]);

  const rows = useMemo(() => raw.map((t) => {
    const inAt = inAtOf(t);
    const w = whOf(t);
    // Chỉ xe thực sự vào kho có bảo vệ / thủ kho (có giờ bảo vệ xếp tài hoặc đã vào cửa)
    if (!inAt || !(t.gateConfirmTime || t.dockAssignTime || t.hasGuard || t.destGuard)) return null;
    const day = vnDate(inAt);
    if ((range.from && day < range.from) || (range.to && day > range.to)) return null;
    if (!inMyWarehouses(w) || !S.inWh(w)) return null;
    const unloading = isUnloading(t);
    const parties = [...new Set((t.lines || []).map((l) => l.partyName || l.partyCode).filter(Boolean))].join(', ');
    return {
      _k: t.id, trip: t, day, id: t.id, dir: unloading ? 'Nhập' : 'Xuất', plate: t.plate || '', cont: tripContList(t).join(', '),
      warehouse: w, dock: t.dock || '', carrier: carrierCodeOf(t), carrierName: t.carrierName || '', driverName: t.driverName || '',
      idCard: t.idCard || '', driverPhone: t.driverPhone || '', parties, purpose: t.yard === 'dest' ? 'Giao hàng vào kho' : purposeLabel(t.purpose),
      from: t.yard === 'dest' ? t.pickupName || t.warehouse : '', tons: totalPayload(t),
      inAt, dockAt: t.dockAssignTime || '', doneAt: t.processDoneTime || '', outAt: t.gateExitTime || '',
      waitMin: minutesBetween(inAt, t.dockAssignTime), workMin: minutesBetween(t.dockAssignTime, t.processDoneTime),
      stayMin: minutesBetween(inAt, t.gateExitTime),
      state: stateOf(t), statusLabel: STATUS_META[t.status]?.label || t.status, note: t.note || '',
      dockBy: byAction(t, /^Vào cửa/), doneBy: byAction(t, /xác nhận (nhập|xuất) xong/i),
    };
  }).filter(Boolean), [raw, range.from, range.to, inMyWarehouses, S]);

  const list = useMemo(() => rows.filter((r) => (!dir || r.dir === dir) && (!state || r.state === state || (state === 'xong' && ['Xong, chờ ra cổng', 'Đã ra cổng'].includes(r.state)))
    && (!q || norm(`${r.id} ${r.plate} ${r.cont} ${r.driverName} ${r.idCard} ${r.carrier} ${r.carrierName} ${r.parties} ${r.dock} ${r.warehouse}`).includes(q)))
    .sort((a, b) => String(b.inAt).localeCompare(String(a.inAt))), [rows, dir, state, q]);

  const summary = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      if (dir && r.dir !== dir) continue;
      const k = periodOf(by, r.day);
      const x = m.get(k) || { _k: k, key: k, label: periodLabel(by, k), total: 0, nIn: 0, nOut: 0, wait: 0, work: 0, done: 0, exited: 0, cancelled: 0, tons: 0, w: [], h: [] };
      if (r.state === 'Đã hủy') x.cancelled += 1;
      else {
        x.total += 1; x[r.dir === 'Nhập' ? 'nIn' : 'nOut'] += 1; x.tons += r.tons;
        if (r.state === 'Chờ vào cửa') x.wait += 1; else if (r.state === 'Đang làm hàng ở cửa') x.work += 1; else x.done += 1;
        if (r.state === 'Đã ra cổng') x.exited += 1;
        x.w.push(r.waitMin); x.h.push(r.workMin);
      }
      m.set(k, x);
    }
    return [...m.values()].map((x) => ({ ...x, avgWait: avgOf(x.w), avgWork: avgOf(x.h) })).sort((a, b) => b.key.localeCompare(a.key));
  }, [rows, by, dir]);

  const kpi = (f) => rows.filter(f).length;
  const avg = (k) => { const xs = list.map((r) => r[k]).filter((x) => x != null); return xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null; };
  const tiles = [
    ['Xe đến', kpi((r) => r.state !== 'Đã hủy'), '', ''],
    ['Xe nhập', kpi((r) => r.dir === 'Nhập' && r.state !== 'Đã hủy'), 'Nhập', 'dir'],
    ['Xe xuất', kpi((r) => r.dir === 'Xuất' && r.state !== 'Đã hủy'), 'Xuất', 'dir'],
    ['Đang chờ vào cửa', kpi((r) => r.state === 'Chờ vào cửa'), 'Chờ vào cửa', 'state'],
    ['Đang xuất / nhập', kpi((r) => r.state === 'Đang làm hàng ở cửa'), 'Đang làm hàng ở cửa', 'state'],
    ['Đã xong', kpi((r) => r.state === 'Xong, chờ ra cổng' || r.state === 'Đã ra cổng'), 'xong', 'state'],
    ['Xong, chờ ra cổng', kpi((r) => r.state === 'Xong, chờ ra cổng'), 'Xong, chờ ra cổng', 'state'],
    ['Đã ra cổng', kpi((r) => r.state === 'Đã ra cổng'), 'Đã ra cổng', 'state'],
    ['Đã hủy', kpi((r) => r.state === 'Đã hủy'), 'Đã hủy', 'state'],
  ];
  const current = open && raw.find((t) => t.id === open);

  return (
    <div>
      <div className="filters no-print">
        <DatePresets from={range.from} to={range.to} onPick={setRange} />
        <span className="small">Xe đến từ</span>
        <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <span>→</span>
        <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <button type="button" className="btn sm" onClick={() => setRange({ from: vnDate(), to: vnDate() })}>Hôm nay</button>
        <span className="small">Tổng hợp theo</span>
        <div className="seg">
          {[['day', 'Ngày'], ['week', 'Tuần'], ['month', 'Tháng']].map(([k, l]) => <button key={k} type="button" className={by === k ? 'on' : ''} onClick={() => setBy(k)}>{l}</button>)}
        </div>
      </div>
      <p className="print-only small">Xe đến từ {fmtDate(range.from)} đến {fmtDate(range.to)}{dir ? ` · ${dir}` : ''}{state ? ` · ${state}` : ''}</p>
      <div className="stats no-print">
        {tiles.map(([label, v, val, kind]) => {
          const on = kind === 'dir' ? dir === val : kind === 'state' ? state === val : !dir && !state;
          return (
            <div key={label} className={`stat${on ? ' on' : ''}`} style={{ cursor: 'pointer', outline: on && kind ? '2px solid var(--primary)' : 'none' }}
              onClick={() => { if (!kind) { setDir(''); setState(''); } else if (kind === 'dir') setDir(dir === val ? '' : val); else setState(state === val ? '' : val); }}>
              <div className="stat-label">{label}</div><div className="stat-value">{fmtInt(v)}</div>
            </div>
          );
        })}
      </div>
      <div className="section">
        <div className="section-head">📊 Tổng hợp xe theo {by === 'week' ? 'tuần' : by === 'month' ? 'tháng' : 'ngày'}{dir ? ` · xe ${dir.toLowerCase()}` : ''} <span className="small">(bấm 🔍 Xem để lọc bảng chi tiết theo kỳ đó)</span></div>
        <ReportTable id={`xe-ra-vao-tong-${by}`} cols={SUM_COLS} rows={summary} onRowClick={(r) => { setRange(periodRange(by, r.key)); setState(''); }}
          rowTitle="Xem chi tiết các xe của kỳ này" empty="Không có xe trong khoảng ngày này." />
      </div>
      <div className="section-head">🚚 Chi tiết từng lượt xe</div>
      <div className="actions no-print" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <span className="small">{fmtInt(list.length)} lượt xe · TB chờ vào cửa {avg('waitMin') == null ? '–' : fmtDuration(avg('waitMin'))} · TB làm hàng {avg('workMin') == null ? '–' : fmtDuration(avg('workMin'))} · {fmtNum(list.reduce((s, r) => s + r.tons, 0), 2)} tấn</span>
        <span className="actions">
          <button className="btn" onClick={() => exportSheets(`Xe_ra_vao_${range.from}_${range.to}`, { 'Tổng hợp': toSheet(SUM_COLS, summary), 'Xe ra vào': toSheet(COLS, list) })}>⬇ Excel</button>
          <button className="btn" onClick={() => window.print()}>🖨 In</button>
        </span>
      </div>
      <ErrorBox error={error} />
      <ReportTable id="xe-ra-vao" cols={COLS} rows={list} onRowClick={(r) => setOpen(r.id)} rowTitle="Xem mốc thời gian và lịch sử chuyến"
        empty="Không có lượt xe nào vào kho trong khoảng ngày này." />
      {current && <TripDetail trip={current} onClose={() => setOpen(null)} />}
    </div>
  );
}
