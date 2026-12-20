import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useOrders } from '../../lib/hooks';
import { useOrderMoney } from '../../lib/orderMoney';
import { useOrderSecrets, viewOrder } from '../../lib/orderSecrets';
import { useActivities, useProspects } from '../../lib/sale';
import { exportSheets } from '../../lib/excel';
import { usePref } from '../../lib/prefs';
import { CloseButton, ErrorBox } from '../../components/ui';
import { ReportTable, toSheet } from '../reports/Reports';
import { FilterBar, Stat, addDays, fmtDate, scopedQuery, useApp, useQuery, useRange, weekStart } from './debt/shim';

// ============================================================================
// 📈 Doanh số theo sale (/sale/doanh-so) – như trang Tổng quan của app Sale_control (LE 20/12/2026):
//  • Mỗi sale: hoạt động khách hàng, khách đang tiếp cận mới, khách mới chốt đơn, số SO, sản lượng đặt / đã giao,
//    doanh số (giá bán trên SO, đã gồm VAT), đã thu, số báo cáo tuần / tháng.
//  • Báo cáo theo tuần / tháng: doanh số từng sale theo từng tuần (thứ Hai) hoặc từng tháng, biểu đồ cột.
//  • Theo khách hàng, theo mặt hàng. Sale thường chỉ thấy số của mình; sale quản lý / quản trị / kế toán thấy tất cả.
// Doanh số tính từ SO (ngày đơn), bỏ đơn hủy, SO chuyển pháp nhân (CPN), SO trả hàng mượn (TMK).
// ============================================================================

const n = (v) => Number(v) || 0;
const r0 = (v) => Math.round(n(v));
const tan = (kg) => Math.round(n(kg) / 10) / 100;
const short = (v) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)} tỷ` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} tr` : r0(v).toLocaleString('en-US'));
const tsYmd = (t) => { const d = t?.toDate ? t.toDate() : t ? new Date(t) : null; return d && !Number.isNaN(+d) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d) : ''; };
const COLORS = ['#1565c0', '#e65100', '#2e7d32', '#6a1b9a', '#c62828', '#00838f', '#5d4037', '#ad1457', '#558b2f', '#283593'];

export default function SaleRevenue() {
  const { email, isAdmin: mgr, isAccountant, staffList, staffName } = useApp();
  const isAdmin = mgr || isAccountant; // xem mọi sale
  const [range, setRange] = useRange('Tháng này');
  const [staff, setStaff] = useState('');
  const [per, setPer] = usePref('sale-rev-per', 'week');
  const [tab, setTab] = useState('sale');

  // Đơn bán + giá
  const money = useOrderMoney('SO');
  const secMap = useOrderSecrets('SO');
  const so = useOrders('SO');
  const acts = useActivities();
  const pros = useProspects();
  const scope = { me: email, isAdmin, staffFilter: staff, from: range.from, to: range.to };
  const deps = [email, isAdmin, staff, range.from, range.to];
  const pays = useQuery(() => scopedQuery('payments', scope), deps);
  const notes = useQuery(() => scopedQuery('dailyNotes', scope), deps);

  const mine = (owner) => (isAdmin ? !staff || owner === staff : owner === email);
  const inR = (d) => d && d >= range.from && d <= range.to;

  // Dòng SO hợp lệ (mọi ngày, để tìm khách mới chốt đơn) → dòng trong kỳ
  const lines = useMemo(() => so.rows.filter((o) => o.status !== 'cancelled' && o.date && !['CPN', 'TMK'].includes(o.orderKind)).flatMap((o0) => {
    const o = viewOrder(o0, secMap, money.headSeen, money.lineSeen);
    return (o.lines || []).map((l) => ({
      d: o.date, so: o.id, sale: String(o.sales || '').toLowerCase(), cc: o.partyCode || o.partyName || '', cn: o.partyName || o.partyCode || '',
      item: l.item || '', itemName: l.itemName || '', kg: n(l.qtyKg), done: Math.max(0, n(l.doneKg) - n(l.returnedKg)), amt: money.lineMoney(l, o).full,
    }));
  }), [so.rows, secMap, money.headSeen, money.lineSeen, money.priceKey, money.amountKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const firstBuy = useMemo(() => { const m = new Map(); for (const r of lines) if (!m.has(r.cc) || r.d < m.get(r.cc)) m.set(r.cc, r.d); return m; }, [lines]);
  const cur = useMemo(() => lines.filter((r) => inR(r.d) && mine(r.sale)), [lines, range.from, range.to, staff, email, isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  const rep = useMemo(() => {
    const rows = new Map();
    const row = (e) => {
      const k = e || '(chưa ghi sale)';
      if (!rows.has(k)) rows.set(k, { _k: k, sale: k, name: e ? staffName(e) : '(chưa ghi sale)', acts: 0, pros: 0, newCust: new Set(), so: new Set(), kg: 0, done: 0, amt: 0, paid: 0, notes: 0 });
      return rows.get(k);
    };
    staffList.filter((s) => s.role === 'sale' && mine(s.email)).forEach((s) => row(s.email));
    for (const r of cur) {
      const x = row(r.sale); x.so.add(r.so); x.kg += r.kg; x.done += r.done; x.amt += r.amt;
      if (firstBuy.get(r.cc) === r.d && r.cc) x.newCust.add(r.cc);
    }
    acts.rows.filter((a) => inR(a.date) && mine(String(a.owner || '').toLowerCase())).forEach((a) => { row(String(a.owner).toLowerCase()).acts += 1; });
    pros.rows.filter((p) => inR(tsYmd(p.createdAt)) && mine(String(p.owner || '').toLowerCase())).forEach((p) => { row(String(p.owner).toLowerCase()).pros += 1; });
    pays.data.forEach((p) => { if (inR(p.date)) row(String(p.ownerEmail || '').toLowerCase()).paid += n(p.amount); });
    notes.data.forEach((x) => { if (inR(x.date)) row(String(x.ownerEmail || '').toLowerCase()).notes += 1; });
    const list = [...rows.values()].map((x) => ({ ...x, newCust: x.newCust.size, newList: [...x.newCust].join(', '), so: x.so.size }))
      .sort((a, b) => b.amt - a.amt || b.kg - a.kg || b.acts - a.acts);
    const total = list.reduce((t, x) => { ['acts', 'pros', 'newCust', 'so', 'kg', 'done', 'amt', 'paid', 'notes'].forEach((k) => { t[k] = (t[k] || 0) + x[k]; }); return t; }, {});
    return { list, total };
  }, [cur, acts.rows, pros.rows, pays.data, notes.data, staffList, firstBuy]); // eslint-disable-line react-hooks/exhaustive-deps

  // Theo tuần / tháng: doanh số từng sale
  const periods = useMemo(() => {
    const key = (d) => (per === 'month' ? d.slice(0, 7) : weekStart(d));
    const label = (k) => (per === 'month' ? `T${k.slice(5)}/${k.slice(2, 4)}` : `${fmtDate(k).slice(0, 5)}–${fmtDate(addDays(k, 6)).slice(0, 5)}`);
    const sales = [...new Set(cur.map((r) => r.sale || '(chưa ghi sale)'))];
    const m = new Map();
    for (const r of cur) {
      const k = key(r.d);
      if (!m.has(k)) m.set(k, { _k: k, k, label: label(k), amt: 0, kg: 0, so: new Set() });
      const x = m.get(k); const s = r.sale || '(chưa ghi sale)';
      x.amt += r.amt; x.kg += r.kg; x.so.add(r.so); x[`a:${s}`] = (x[`a:${s}`] || 0) + r.amt; x[`q:${s}`] = (x[`q:${s}`] || 0) + r.kg;
    }
    return { sales, rows: [...m.values()].map((x) => ({ ...x, so: x.so.size })).sort((a, b) => a.k.localeCompare(b.k)) };
  }, [cur, per]);

  const group = (keyOf, nameOf) => {
    const m = new Map();
    for (const r of cur) {
      const k = keyOf(r);
      if (!m.has(k)) m.set(k, { _k: k, k, name: nameOf(r), so: new Set(), kg: 0, done: 0, amt: 0, sales: new Set() });
      const x = m.get(k); x.so.add(r.so); x.kg += r.kg; x.done += r.done; x.amt += r.amt; if (r.sale) x.sales.add(staffName(r.sale));
    }
    return [...m.values()].map((x) => ({ ...x, so: x.so.size, sales: [...x.sales].join(', '), price: x.kg ? (x.amt / x.kg) * 1000 : 0 })).sort((a, b) => b.amt - a.amt || b.kg - a.kg);
  };
  const byCust = useMemo(() => group((r) => r.cc, (r) => r.cn), [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  const byItem = useMemo(() => group((r) => r.item, (r) => r.itemName), [cur]); // eslint-disable-line react-hooks/exhaustive-deps

  const noPrice = !money.priceKey && !money.amountKey;
  const money0 = (v) => r0(v).toLocaleString('en-US');
  const saleCols = [
    { key: 'name', label: 'Nhân viên sale' },
    { key: 'acts', label: 'Hoạt động KH', num: true },
    { key: 'pros', label: 'KH tiếp cận mới', num: true },
    { key: 'newCust', label: 'KH mới chốt đơn', num: true, render: (r) => <span title={r.newList}>{r.newCust}</span> },
    { key: 'so', label: 'Số SO', num: true },
    { key: 'kg', label: 'Sản lượng đặt (tấn)', num: true, render: (r) => tan(r.kg), excel: (r) => tan(r.kg) },
    { key: 'done', label: 'Đã giao (tấn)', num: true, render: (r) => tan(r.done), excel: (r) => tan(r.done) },
    { key: 'amt', label: 'Doanh số (gồm VAT)', num: true, render: (r) => money0(r.amt), excel: (r) => r0(r.amt) },
    { key: 'share', label: '% doanh số', num: true, render: (r) => (rep.total.amt ? `${Math.round((r.amt / rep.total.amt) * 100)}%` : ''), excel: (r) => (rep.total.amt ? Math.round((r.amt / rep.total.amt) * 100) : '') },
    { key: 'paid', label: 'Đã thu', num: true, render: (r) => money0(r.paid), excel: (r) => r0(r.paid) },
    { key: 'notes', label: 'Số BC tuần / tháng', num: true },
  ];
  const perCols = [
    { key: 'label', label: per === 'month' ? 'Tháng' : 'Tuần (T2–CN)', nowrap: true },
    ...periods.sales.map((s) => ({ key: `a:${s}`, label: staffName(s) || s, num: true, render: (r) => (r[`a:${s}`] ? money0(r[`a:${s}`]) : ''), excel: (r) => r0(r[`a:${s}`]) })),
    { key: 'so', label: 'Số SO', num: true },
    { key: 'kg', label: 'Sản lượng (tấn)', num: true, render: (r) => tan(r.kg), excel: (r) => tan(r.kg) },
    { key: 'amt', label: 'Tổng doanh số', num: true, render: (r) => <b>{money0(r.amt)}</b>, excel: (r) => r0(r.amt) },
  ];
  const grpCols = (first) => [
    { key: 'k', label: first, nowrap: true }, { key: 'name', label: 'Tên' }, { key: 'sales', label: 'Sale' },
    { key: 'so', label: 'Số SO', num: true },
    { key: 'kg', label: 'Sản lượng đặt (tấn)', num: true, render: (r) => tan(r.kg), excel: (r) => tan(r.kg) },
    { key: 'done', label: 'Đã giao (tấn)', num: true, render: (r) => tan(r.done), excel: (r) => tan(r.done) },
    { key: 'price', label: 'Giá bình quân (đ/tấn)', num: true, render: (r) => money0(r.price), excel: (r) => r0(r.price) },
    { key: 'amt', label: 'Doanh số', num: true, render: (r) => money0(r.amt), excel: (r) => r0(r.amt) },
  ];
  const custCols = grpCols('Mã khách');
  const itemCols = grpCols('Mã hàng');
  const chart = periods.rows.map((x) => ({ label: x.label, ...Object.fromEntries(periods.sales.map((s) => [staffName(s) || s, r0(x[`a:${s}`] || 0)])) }));

  const xlsx = () => exportSheets(`DoanhSo_Sale_${range.from}_${range.to}`, {
    'Theo sale': toSheet(saleCols, rep.list), [per === 'month' ? 'Theo thang' : 'Theo tuan']: toSheet(perCols, periods.rows),
    'Theo khach hang': toSheet(custCols, byCust), 'Theo mat hang': toSheet(itemCols, byItem),
  });
  const t = rep.total;
  const err = so.error || acts.error || pros.error || pays.error || notes.error;
  return (
    <div className="page">
      <div className="page-head">
        <h2>📈 Doanh số theo sale</h2>
        <div className="row gap"><button type="button" className="btn" onClick={xlsx}>⬇ Xuất Excel</button><CloseButton /></div>
      </div>
      <FilterBar range={range} setRange={setRange} staff={staff} setStaff={setStaff} />
      <ErrorBox error={err} />
      {noPrice && <p className="muted small">Bạn không được xem Giá bán của SO nên cột doanh số bằng 0 (chỉ có sản lượng).</p>}
      <div className="stats">
        <Stat label="Doanh số (gồm VAT)" value={short(t.amt || 0)} sub={`${(t.so || 0)} SO`} />
        <Stat label="Sản lượng đặt" value={`${tan(t.kg)} tấn`} sub={`đã giao ${tan(t.done)} tấn`} />
        <Stat label="Đã thu" value={short(t.paid || 0)} />
        <Stat label="Hoạt động KH" value={t.acts || 0} sub={`${t.pros || 0} KH tiếp cận mới`} />
        <Stat label="KH mới chốt đơn" value={t.newCust || 0} />
        <Stat label="BC tuần / tháng" value={t.notes || 0} />
      </div>
      <div className="row gap wrap" style={{ margin: '10px 0' }}>
        {[['sale', '👤 Theo sale'], ['per', '📅 Theo tuần / tháng'], ['cust', '🏢 Theo khách hàng'], ['item', '🏷️ Theo mặt hàng']].map(([k, l]) => (
          <button key={k} type="button" className={`btn sm${tab === k ? ' primary' : ''}`} onClick={() => setTab(k)}>{l}</button>))}
      </div>
      {tab === 'sale' && <ReportTable id="sale-doanh-so" cols={saleCols} rows={rep.list} />}
      {tab === 'per' && (
        <>
          <div className="row gap" style={{ marginBottom: 8 }}>
            <button type="button" className={`btn sm${per === 'week' ? ' primary' : ''}`} onClick={() => setPer('week')}>Theo tuần</button>
            <button type="button" className={`btn sm${per === 'month' ? ' primary' : ''}`} onClick={() => setPer('month')}>Theo tháng</button>
            <span className="muted small">Mẹo: chọn khoảng ngày dài (vd. 3 tháng) để so sánh nhiều tuần / tháng.</span>
          </div>
          {chart.length > 0 && !noPrice && (
            <div style={{ height: 260, marginBottom: 10 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" fontSize={11} /><YAxis tickFormatter={short} fontSize={11} width={60} />
                  <Tooltip formatter={(v) => money0(v)} /><Legend />
                  {periods.sales.map((s, i) => <Bar key={s} dataKey={staffName(s) || s} stackId="a" fill={COLORS[i % COLORS.length]} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <ReportTable id={`sale-doanh-so-${per}`} cols={perCols} rows={periods.rows} />
        </>
      )}
      {tab === 'cust' && <ReportTable id="sale-doanh-so-kh" cols={custCols} rows={byCust} />}
      {tab === 'item' && <ReportTable id="sale-doanh-so-mh" cols={itemCols} rows={byItem} />}
    </div>
  );
}
