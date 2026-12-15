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

const byAction = (t, re) => { const h = [...(t.history || [])].reverse().find((x) => re.test(String(x.action || ''))); return h ? h.byName || h.by : ''; };

export default function TruckLog({ wh, co, q }) {
  const { inMyWarehouses } = useApp();
  const S = useScope(wh, co);
  const [range, setRange] = useState(() => presetRange('week'));
  const [dir, setDir] = useState('');
  const [state, setState] = useState('');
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

  const list = useMemo(() => rows.filter((r) => (!dir || r.dir === dir) && (!state || r.state === state)
    && (!q || norm(`${r.id} ${r.plate} ${r.cont} ${r.driverName} ${r.idCard} ${r.carrier} ${r.carrierName} ${r.parties} ${r.dock} ${r.warehouse}`).includes(q)))
    .sort((a, b) => String(b.inAt).localeCompare(String(a.inAt))), [rows, dir, state, q]);

  const kpi = (f) => rows.filter(f).length;
  const avg = (k) => { const xs = list.map((r) => r[k]).filter((x) => x != null); return xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null; };
  const tiles = [
    ['Xe đến', kpi((r) => r.state !== 'Đã hủy'), '', ''],
    ['Xe nhập', kpi((r) => r.dir === 'Nhập' && r.state !== 'Đã hủy'), 'Nhập', 'dir'],
    ['Xe xuất', kpi((r) => r.dir === 'Xuất' && r.state !== 'Đã hủy'), 'Xuất', 'dir'],
    ...STATES.map((s) => [s, kpi((r) => r.state === s), s, 'state']),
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
      <div className="actions no-print" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <span className="small">{fmtInt(list.length)} lượt xe · TB chờ vào cửa {avg('waitMin') == null ? '–' : fmtDuration(avg('waitMin'))} · TB làm hàng {avg('workMin') == null ? '–' : fmtDuration(avg('workMin'))} · {fmtNum(list.reduce((s, r) => s + r.tons, 0), 2)} tấn</span>
        <span className="actions">
          <button className="btn" onClick={() => exportSheets(`Xe_ra_vao_${range.from}_${range.to}`, { 'Xe ra vào': toSheet(COLS, list) })}>⬇ Excel</button>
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
