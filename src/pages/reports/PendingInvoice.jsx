import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useScope } from '../../components/ScopeFilter';
import { ErrorBox } from '../../components/ui';
import Select from '../../components/Select';
import { exportSheets } from '../../lib/excel';
import { pendingKg } from '../../lib/invoiceLines';
import { fmtDate, fmtNum, norm, today } from '../../lib/utils';
import { ReportTable, toSheet } from './Reports';

// ============================================================================
// 📝 Báo cáo hàng chưa xử lý (LE 20/12/2026): các dòng X (chờ xử lý) của Danh sách hàng hóa cần xử lý.
// Xem chi tiết / gộp theo mã hàng / gộp theo khách; số ngày chờ tính từ ngày xuất. Quản trị + kế toán.
// ============================================================================

const n = (v) => Number(v) || 0;
const daysSince = (d) => (d ? Math.max(0, Math.round((new Date(today()) - new Date(d)) / 86400000)) : '');

export default function PendingInvoice({ wh, co, q }) {
  const { isAdmin, hasRole } = useApp();
  const can = isAdmin || hasRole('ke_toan');
  const S = useScope(wh, co);
  const [raw, setRaw] = useState([]);
  const [err, setErr] = useState(null);
  const [by, setBy] = useState('line');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    if (!can) return undefined;
    return onSnapshot(query(collection(db, 'invoiceLines'), where('mark', '==', 'X')), (s) => setRaw(s.docs.map((d) => ({ ...d.data(), id: d.id }))), setErr);
  }, [can]);

  const lines = useMemo(() => raw.filter((r) => S.inCo(r.company) && (!wh || S.inWh(r.warehouse))
    && (!from || (r.date || '') >= from) && (!to || (r.date || '') <= to)
    && (!q || norm(`${r.mvId} ${r.orderId} ${r.partyCode} ${r.partyName} ${r.item} ${r.itemName} ${r.lot} ${r.note}`).includes(q)))
    .map((r) => ({ ...r, pend: pendingKg(r), days: daysSince(r.date) }))
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.srcKey || '').localeCompare(b.srcKey || '')), [raw, S, wh, from, to, q]);

  const grouped = useMemo(() => {
    if (by === 'line') return lines;
    const m = new Map();
    for (const r of lines) {
      const k = by === 'item' ? `${r.company}|${r.item}` : `${r.company}|${r.partyCode}`;
      const g = m.get(k) || { _k: k, company: r.company, item: r.item, itemName: r.itemName, partyCode: r.partyCode, partyName: r.partyName, pend: 0, n: 0, oldest: r.date, pxs: new Set() };
      g.pend += r.pend; g.n += 1; if ((r.date || '') < (g.oldest || '9')) g.oldest = r.date; g.pxs.add(r.mvId);
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({ ...g, days: daysSince(g.oldest), pxList: [...g.pxs].join(', ') })).sort((a, b) => b.pend - a.pend);
  }, [lines, by]);

  const cols = by === 'line' ? [
    { key: 'date', label: 'Ngày xuất', date: true, render: (r) => fmtDate(r.date), excel: (r) => r.date },
    { key: 'days', label: 'Số ngày chờ', num: true },
    { key: 'mvId', label: 'Số PX', nowrap: true },
    { key: 'orderId', label: 'Số SO', nowrap: true },
    { key: 'company', label: 'Công ty', nowrap: true },
    { key: 'partyCode', label: 'Khách trên PX', nowrap: true },
    { key: 'partyName', label: 'Tên khách hàng' },
    { key: 'item', label: 'Mã hàng', nowrap: true },
    { key: 'itemName', label: 'Tên hàng' },
    { key: 'lot', label: 'Lot', nowrap: true },
    { key: 'warehouse', label: 'Kho', nowrap: true },
    { key: 'pend', label: 'SL chưa xử lý (kg)', num: true, render: (r) => fmtNum(r.pend), excel: (r) => r.pend },
    { key: 'note', label: 'Ghi chú thêm' },
  ] : [
    { key: 'company', label: 'Công ty', nowrap: true },
    ...(by === 'item' ? [{ key: 'item', label: 'Mã hàng', nowrap: true }, { key: 'itemName', label: 'Tên hàng' }]
      : [{ key: 'partyCode', label: 'Khách trên PX', nowrap: true }, { key: 'partyName', label: 'Tên khách hàng' }]),
    { key: 'n', label: 'Số dòng', num: true },
    { key: 'pend', label: 'SL chưa xử lý (kg)', num: true, render: (r) => fmtNum(r.pend), excel: (r) => r.pend },
    { key: 'oldest', label: 'Ngày xuất cũ nhất', date: true, render: (r) => fmtDate(r.oldest), excel: (r) => r.oldest },
    { key: 'days', label: 'Số ngày chờ (lâu nhất)', num: true },
    { key: 'pxList', label: 'Các PX' },
  ];
  const total = grouped.reduce((t, r) => t + n(r.pend), 0);
  if (!can) return <p className="muted">Chỉ quản trị và kế toán xem được báo cáo này.</p>;
  return (
    <>
      <div className="filters row gap wrap no-print">
        <label className="field sm"><span>Xem theo</span>
          <Select value={by} onChange={(e) => setBy(e.target.value)}><option value="line">Chi tiết từng dòng</option><option value="item">Gộp theo mã hàng</option><option value="party">Gộp theo khách</option></Select></label>
        <label className="field sm"><span>Xuất từ ngày</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field sm"><span>Đến ngày</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="btn" onClick={() => exportSheets(`Hang_chua_xu_ly_${today()}`, { 'Chua xu ly': toSheet(cols, grouped) })}>⬇ Excel</button>
        <button type="button" className="btn" onClick={() => window.print()}>🖨 In</button>
      </div>
      <ErrorBox error={err} />
      <div className="stats-line">{grouped.length} dòng · <b style={{ color: '#c2410c' }}>chưa xử lý {fmtNum(total)} kg</b></div>
      <ReportTable id={`rp-hang-chua-xu-ly-${by}`} cols={cols} rows={grouped} empty="Không có hàng chưa xử lý." />
    </>
  );
}
