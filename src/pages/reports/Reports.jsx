import WhBadge from '../../components/WhBadge';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useParams } from 'react-router-dom';
import { catalogByKey } from '../../catalogs';
import { ColumnPicker } from '../../components/FormTools';
import { displayValue } from '../../components/FieldInput';
import { usePref } from '../../lib/prefs';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { useApp } from '../../context/AppContext';
import { useCollection, useCollections, useCompanies, useOrders } from '../../lib/hooks';
import { OPEN_STATUSES, ORDER_STATUS, leftKg, transitKg } from '../../lib/orders';
import { ageDays, estPallets } from '../../lib/stock';
import { vnDate } from '../../lib/trips';
import { exportSheets } from '../../lib/excel';
import { useOrderSecrets, viewOrder } from '../../lib/orderSecrets';
import { moneyUnit } from '../../lib/currency';
import { fmtDate, fmtDateTime, fmtInt, fmtNum, fmtTrim, norm } from '../../lib/utils';
import { ScopeContext, ScopeFilters, useOpScope, useScope } from '../../components/ScopeFilter';
import { companyOfWh, locWh, noCapacity, whFullName, whFullNames } from '../../lib/whGroups';
import { Empty, ErrorBox, RowOpen } from '../../components/ui';
import { ViewPresets, useTableTools } from '../../components/TableTools';
import { StockDetailModal } from '../../components/StockDetail';
import SalesAnalysis from './SalesAnalysis';
import IOPlan from './IOPlan';
import Overview from './Overview';
import LegalTransfer from './LegalTransfer';
import StockInbound, { SaleItemInline } from './StockInbound';
import StockLedger from './StockLedger';
import HandlingReport from './HandlingReport';
import PendingInvoice from './PendingInvoice';
import TruckLog from './TruckLog';
import { AsOfContext, futureOrderQty, useAsOf, useStockAsOf } from '../../lib/stockAsOf';
import AsOfPicker from '../../components/AsOfPicker';
import { costCols, sumCost, useStockCost } from '../../lib/stockCost';
import { useOrderMoney } from '../../lib/orderMoney';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

// ============================================================================
// Báo cáo: mỗi báo cáo = bộ lọc + 1 hoặc nhiều bảng; bảng nào cũng xuất Excel và in được.
// Số lượng hiển thị theo kg (đơn vị chính, lưu kg).
// ============================================================================

export const REPORTS = [
  ['ke-hoach-xuat-nhap', '🗓️', 'Kế hoạch xuất nhập (Xá / Kiện)'],
  ['xuat-nhap-ton', '📒', 'Xuất nhập tồn theo mã hàng'],
  ['ton-theo-kho', '🏭', 'Tồn kho tổng theo kho'],
  ['ton-theo-vi-tri', '📍', 'Tồn kho theo vị trí'],
  ['ton-theo-trang-thai', '🔒', 'Tồn kho theo trạng thái'],
  ['ton-kho-hang-ve', '🚢', 'Tồn kho và hàng về'],
  ['ton-cho-sale', '💼', 'Tồn kho cho Sale'],
  ['don-chua-giao', '📤', 'Đơn hàng chưa giao'],
  ['po-chua-nhap', '📥', 'Hàng chưa về (PO chưa nhập kho)'],
  ['tong-quan', '📊', 'Tổng quan mua – chuyển kho – bán'],
  ['phan-tich-ban-hang', '📈', 'Phân tích bán hàng'],
  ['chuyen-phap-nhan', '🏛️', 'Chuyển pháp nhân (VAP / PLA / DAM)'],
  ['bang-ke-boc-xep', '🏗️', 'Bảng kê bốc xếp'],
  ['xe-ra-vao', '🚚', 'Xe ra vào kho'],
  ['hang-chua-xu-ly', '📝', 'Hàng chưa xử lý'],
];

const n = (v) => Number(v) || 0;
const T = (kg) => n(kg);
const t3 = (kg) => fmtNum(T(kg), 2);
const STATUS_ORDER = ['KTC', 'HTC', 'DGC'];
const rankSt = (c) => (STATUS_ORDER.includes(c) ? STATUS_ORDER.indexOf(c) : 99);

// Cột có mã danh mục → liên kết sẵn (thêm được cột lấy từ danh mục đó). Bảng khác truyền links riêng.
const DEFAULT_LINKS = { item: 'items', ic: 'items', warehouse: 'warehouses', pledgee: 'pledgees', carrier: 'carriers', partyCode: 'soldto', shipCode: 'shipto' };
const LINK_LABELS = { soldto: 'Khách hàng', suppliers: 'NCC', shipto: 'Nơi giao', items: 'Mã hàng', warehouses: 'Kho', locations: 'Vị trí' };
// Cột đang hiện của từng bảng (theo đúng mảng cols truyền vào) để Excel xuất đúng cột người dùng chọn
const SHOWN = new WeakMap();
// Cột đang hiện + dòng đã lọc / sắp xếp của bảng (dùng cho xuất PDF theo đúng bảng trên màn hình)
export const shownOf = (cols) => SHOWN.get(cols);

// Bảng dùng chung. cols: [{ key, label, num, digits, ton (kg→tấn), sum, render, style }]
// Mỗi người tự chọn / sắp xếp cột (⚙ Cột hiển thị, lưu trên trình duyệt) và thêm cột:
//  - extra: cột tùy chọn bảng tự có (vd. trường tự thêm của đơn hàng), mặc định ẩn
//  - links: [{ key, cat, label?, id?(row) }] → mọi trường (có sẵn + tự thêm) của danh mục liên kết, vd. Mã hàng › Nhóm hàng
// Cột mã kho trong báo cáo hiện tên kho đầy đủ (VAP - Việt An Pha Đức Hòa) thay cho mã; lọc / sắp xếp / Excel theo tên
const WH_KEYS = ['warehouse', 'fromWarehouse', 'toWarehouse', 'whs', 'wh'];
const withWhNames = (cols) => cols.map((c) => (WH_KEYS.includes(c.key) && !c.render && !c.num && !c.keepCode
  ? { ...c, render: (r) => <WhBadge codes={r[c.key]} />, excel: (r) => whFullNames(r[c.key]), sortVal: (r) => whFullNames(r[c.key]) }
  : c));

export function ReportTable({ cols: rawCols, rows, empty = 'Không có dữ liệu.', rowStyle, id, links, extra = [], onRowClick, rowTitle, defaultSort, expandKey, renderExpand }) {
  const { pathname } = useLocation();
  const { seenFieldsOf } = useApp();
  // mảng cols gốc vẫn là khóa SHOWN (Excel của trang tra theo đúng mảng truyền vào)
  const baseCols = withWhNames(rawCols);
  const pid = id || `${pathname}|${baseCols.slice(0, 3).map((c) => c.key).join(',')}`;
  const linkList = (links || baseCols.filter((c) => DEFAULT_LINKS[c.key]).map((c) => ({ key: c.key, cat: DEFAULT_LINKS[c.key] })))
    .filter((lk) => catalogByKey(lk.cat))
    .map((lk) => ({ ...lk, label: lk.label || LINK_LABELS[lk.cat] || baseCols.find((c) => c.key === lk.key)?.label || catalogByKey(lk.cat).short }));
  const linkCols = linkList.flatMap((lk) => {
    const cat = catalogByKey(lk.cat);
    return seenFieldsOf(lk.cat).filter((f) => !f.hidden && f.key !== cat.idField && f.type !== 'formula')
      .map((f) => ({ key: `L:${lk.key}:${f.key}`, label: `${lk.label} › ${f.label}`, link: lk, field: f, num: NUM_TYPES.includes(f.type), date: f.type === 'date' }));
  });
  const optCols = [...extra, ...linkCols];
  const optKeys = optCols.map((c) => c.key);
  const [hiddenBase, setHiddenBase] = usePref(`rpHidden:${pid}`, baseCols.filter((c) => c.hideDefault).map((c) => c.key));
  const [shownOpt, setShownOpt] = usePref(`rpExtra:${pid}`, []);
  const [order, setOrder] = usePref(`rpOrder:${pid}`, []);
  const hidden = [...hiddenBase, ...optKeys.filter((k) => !shownOpt.includes(k))];
  const setHidden = (h) => { setHiddenBase(h.filter((k) => !optKeys.includes(k))); setShownOpt(optKeys.filter((k) => !h.includes(k))); };
  // Chỉ nghe danh mục có cột liên kết đang bật (tiết kiệm lượt đọc)
  const data = useCollections([...new Set(linkCols.filter((c) => shownOpt.includes(c.key)).map((c) => c.link.cat))]);
  const lookups = useMemo(() => {
    const m = {};
    for (const [k, list] of Object.entries(data)) {
      const cat = catalogByKey(k);
      m[k] = new Map(list.map((x) => [String(cat.idOf ? cat.idOf(x) : x[cat.idField] ?? x._id), x]));
    }
    return m;
  }, [data]);
  const linkVal = (c, r) => {
    const code = c.link.id ? c.link.id(r) : r[c.link.key];
    return code == null || code === '' ? undefined : lookups[c.link.cat]?.get(String(code))?.[c.field.key];
  };
  const all = [...baseCols, ...optCols.map((c) => (c.link
    ? { ...c, render: (r) => displayValue(c.field, linkVal(c, r)), excel: (r) => displayValue(c.field, linkVal(c, r), true), sortVal: (r) => linkVal(c, r) }
    : c))];
  const ordered = orderCols(all, order);
  const cols = ordered.filter((c) => !hidden.includes(c.key));
  const keys = ordered.map((c) => c.key);
  // Sắp xếp nhiều cấp + lọc từng cột / nâng cao (lưu riêng người dùng, từng bảng)
  const tools = useTableTools(pid, all, rows, { defaultSort });
  const list = tools.rows;
  SHOWN.set(rawCols, { cols, rows: list });

  if (!rows.length) return <Empty text={empty} />;
  const show = (c, r) => (c.render ? c.render(r) : c.trim ? fmtTrim(r[c.key]) : c.ton ? t3(r[c.key]) : c.int ? fmtInt(r[c.key]) : c.num ? fmtNum(r[c.key]) : c.date ? fmtDate(r[c.key]) : r[c.key]);
  const hasSum = cols.some((c) => c.sum);
  return (
    <>
      <div className="report-cols no-print">
        {tools.toolbar}
        <ColumnPicker cols={all.map((c) => ({ key: c.key, label: c.link ? `🔗 ${c.label}` : optKeys.includes(c.key) ? `➕ ${c.label}` : c.label }))}
          hidden={hidden} setHidden={setHidden} order={order} setOrder={setOrder} />
        <ViewPresets pid={pid} snapshot={() => ({ ...tools.snapshot(), hiddenBase, shownOpt, order })}
          restore={(v) => { tools.restore(v); setHiddenBase(v?.hiddenBase || []); setShownOpt(v?.shownOpt || []); setOrder(v?.order || []); }} />
        {list.length !== rows.length && <span className="small">Đang lọc: {list.length} / {rows.length} dòng</span>}
      </div>
      {tools.advPanel}
      {tools.popup}
      <div className="table-wrap report-table">
        <table>
          <thead><tr><th className="stt">STT</th>{onRowClick && <th className="row-act no-print"></th>}{cols.map((c) => <th key={c.key} className={(c.num || c.ton ? 'num ' : '') + 'col-drag'} {...dragHeadProps(c.key, keys, setOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}</tr></thead>
          <tbody>
            {!list.length && <tr><td colSpan={cols.length + (onRowClick ? 2 : 1)}><Empty text="Không có dòng nào khớp điều kiện lọc." /></td></tr>}
            {list.map((r, i) => (
              <Fragment key={r._k ?? i}>
              <tr style={{ ...rowStyle?.(r), ...(expandKey != null && r._k === expandKey ? { background: 'var(--primary-soft)' } : null) }}>
                <td className="stt">{i + 1}</td>
                {onRowClick && <td className="row-act no-print"><RowOpen edit={false} label="🔍 Xem" title={rowTitle} onClick={() => onRowClick(r)} /></td>}
                {cols.map((c) => (
                  <td key={c.key} className={(c.num || c.ton ? 'num' : '') + (c.nowrap ? ' nowrap' : '') + (c.onClick ? ' cell-link' : '')} style={c.style?.(r)}
                    onClick={c.onClick ? (e) => { e.stopPropagation(); c.onClick(r); } : undefined} title={c.onClick ? c.clickTitle || 'Bấm để xem chi tiết' : undefined}>{show(c, r)}</td>
                ))}
              </tr>
              {expandKey != null && r._k === expandKey && renderExpand && (
                <tr className="row-expand"><td colSpan={cols.length + (onRowClick ? 2 : 1)} style={{ background: '#fafbfd', whiteSpace: 'normal' }}>
                  <ExpandBox>{renderExpand(r)}</ExpandBox></td></tr>
              )}
              </Fragment>
            ))}
          </tbody>
          {hasSum && list.length > 0 && (
            <tfoot><tr><td />{onRowClick && <td className="no-print" />}{cols.map((c, i) => (
              <td key={c.key} className={c.num || c.ton ? 'num' : ''}>
                {c.sum ? (c.trim ? fmtTrim(list.reduce((s, r) => s + n(r[c.key]), 0)) : c.ton ? t3(list.reduce((s, r) => s + n(r[c.key]), 0)) : (c.int ? fmtInt : fmtNum)(list.reduce((s, r) => s + n(r[c.key]), 0))) : i === 0 ? 'Cộng' : ''}
              </td>
            ))}</tr></tfoot>
          )}
        </table>
      </div>
    </>
  );
}
// Chi tiết mở dưới dòng: rộng đúng phần bảng đang nhìn thấy, đứng yên khi cuộn ngang bảng (không bị cắt cột bên phải)
function ExpandBox({ children }) {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const wrap = ref.current?.closest('.table-wrap');
    if (!wrap) return undefined;
    const fit = () => setW(wrap.clientWidth - 24);
    fit();
    const ro = new ResizeObserver(fit); ro.observe(wrap);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} style={{ position: 'sticky', left: 8, width: w || undefined, maxWidth: w || undefined }}>{children}</div>;
}
const NUM_TYPES = ['number', 'currency', 'percent'];
// Dòng Excel theo đúng cột trên màn hình (cột người dùng đã chọn; số kg xuất dạng số)
export const toSheet = (baseCols, rows0) => {
  const shown = SHOWN.get(baseCols);
  const cols = shown?.cols || baseCols;
  // Excel theo đúng bảng trên màn hình: các dòng đã lọc + sắp xếp
  const rows = shown?.rows && shown.rows.length <= rows0.length ? shown.rows : rows0;
  return (rows.length ? rows : [{}]).map((r, i) => ({
    STT: rows.length ? i + 1 : '',
    ...Object.fromEntries(cols.filter((c) => !c.noExcel).map((c) => [c.label + (c.ton ? ' (kg)' : ''),
      !rows.length ? '' : c.excel ? c.excel(r) : c.ton ? Math.round(T(r[c.key]) * 1000) / 1000 : r[c.key] ?? ''])),
  }));
};

// Báo cáo tồn tại 1 thời điểm: có ô "Tồn đến ngày" (Xuất nhập tồn đã có Từ ngày – Đến ngày riêng)
const AS_OF_REPORTS = ['ton-theo-kho', 'ton-theo-vi-tri', 'ton-theo-trang-thai', 'ton-kho-hang-ve', 'ton-cho-sale'];

export default function Reports() {
  const { report } = useParams();
  const cur = REPORTS.find((r) => r[0] === report) || REPORTS[0];
  // Chọn nhiều kho / vị trí / công ty; báo cáo chỉ hiểu 1 kho nhận wh (rỗng khi chọn nhiều)
  const scope = useOpScope();
  const { wh, co } = scope;
  const [q, setQ] = useState('');
  // Tồn đến ngày (mặc định hôm nay): phiếu có ngày sau ngày này chưa tính vào tồn (vd. phiếu xuất ngày mai)
  const [asOf, setAsOf] = useState(vnDate());
  const snap = AS_OF_REPORTS.includes(cur[0]);
  const props = { wh, co, q: norm(q) };
  const Body = { 'xuat-nhap-ton': StockLedger, 'ton-theo-kho': ByWarehouse, 'ton-theo-vi-tri': ByLocation, 'ton-theo-trang-thai': ByStatus,
    'ton-kho-hang-ve': StockInbound, 'ton-cho-sale': ForSales, 'don-chua-giao': OpenSO, 'po-chua-nhap': OpenPO, 'phan-tich-ban-hang': SalesAnalysis, 'ke-hoach-xuat-nhap': IOPlan, 'tong-quan': Overview, 'chuyen-phap-nhan': LegalTransfer, 'bang-ke-boc-xep': HandlingReport, 'xe-ra-vao': TruckLog, 'hang-chua-xu-ly': PendingInvoice }[cur[0]];
  return (
    <div className="report-page">
      <div className="page-head">
        <h1>{cur[1]} {cur[2]}</h1>
        <div className="actions no-print"><span className="small">{snap ? `Tồn đến hết ngày ${fmtDate(asOf || vnDate())}` : `Ngày ${fmtDate(vnDate())}`}</span></div>
      </div>
      <div className="report-tabs no-print">
        {REPORTS.map(([k, ic, l]) => <NavLink key={k} to={`/bao-cao/${k}`} className={({ isActive }) => (isActive || (k === cur[0]) ? 'on' : '')}>{ic} {l}</NavLink>)}
      </div>
      <div className="filters no-print">
        <ScopeFilters scope={scope} />
        <input type="search" placeholder="Tìm mã hàng, tên hàng, khách, NCC…" value={q} onChange={(e) => setQ(e.target.value)} />
        {snap && <AsOfPicker value={asOf} onChange={setAsOf} />}
      </div>
      <p className="print-only small">{snap ? `Tồn đến hết ngày ${fmtDate(asOf || vnDate())} · ` : ''}{scope.text()}{q ? ` · Lọc: ${q}` : ''} · In lúc {fmtDateTime(new Date())}</p>
      <ScopeContext.Provider value={scope}><AsOfContext.Provider value={snap ? asOf : ''}><Body key={cur[0]} {...props} /></AsOfContext.Provider></ScopeContext.Provider>
    </div>
  );
}

function Actions({ onExcel }) {
  return (
    <div className="actions no-print" style={{ justifyContent: 'flex-end', marginBottom: 10 }}>
      <button className="btn" onClick={onExcel}>⬇ Excel</button>
      <button className="btn" onClick={() => window.print()}>🖨 In</button>
    </div>
  );
}

// Dữ liệu dùng chung
function useBase(wh, co) {
  const { inMyWarehouses } = useApp();
  const S = useScope(wh, co);
  const asOf = useAsOf();
  const { rows: all, error, future } = useStockAsOf(S.wh, asOf);
  const stock = useMemo(() => all.filter(S.row), [all, S]);
  const items = useCollection('items').rows;
  const statuses = useCollection('goodsStatus').rows;
  const warehouses = useCollection('warehouses').rows.filter((w) => w.active !== false && inMyWarehouses(w.code) && S.inWh(w.code))
    .sort((a, b) => a.code.localeCompare(b.code));
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const locked = useMemo(() => new Set(statuses.filter((s) => s.allowOutbound === false).map((s) => s.code)), [statuses]);
  const statusCodes = (statuses.length ? statuses.map((s) => s.code) : STATUS_ORDER).sort((a, b) => rankSt(a) - rankSt(b) || a.localeCompare(b));
  return { stock, future, error, itemMap, locked, statusCodes, statuses, warehouses, inMyWarehouses, S };
}
const matchItem = (q, ...xs) => !q || norm(xs.join(' ')).includes(q);

// ---------------------------------------------------------------------------
// 1. Tồn kho tổng theo từng kho
const DetailBtn = ({ onClick }) => <button type="button" className="btn sm" onClick={(e) => { e.stopPropagation(); onClick(); }} title="Xem hàng đang nằm ở vị trí nào">🔍 Xem chi tiết</button>;

function ByWarehouse({ wh, co, q }) {
  const { stock, error, warehouses } = useBase(wh, co);
  const companies = useCompanies();
  const sc = useStockCost();
  const [detail, setDetail] = useState(null); // { item?, warehouse? } → bảng tồn theo vị trí
  const list = stock.filter((r) => matchItem(q, r.item, r.itemName));

  // Pháp nhân của từng dòng tồn (công ty chủ hàng; dòng cũ chưa ghi công ty → công ty của kho)
  const coOf = (r) => String(r.company || companyOfWh(r.warehouse) || '').trim();
  const pivot = useMemo(() => {
    const m = new Map();
    for (const r of list) {
      const x = m.get(r.item) || { _k: r.item, item: r.item, itemName: r.itemName, total: 0 };
      x[`w_${r.warehouse}`] = n(x[`w_${r.warehouse}`]) + n(r.kg);
      const c = coOf(r);
      x[`c_${c}`] = n(x[`c_${c}`]) + n(r.kg);
      x.total += n(r.kg);
      (x.rs = x.rs || []).push(r);
      m.set(r.item, x);
    }
    return [...m.values()].map(({ rs, ...x }) => (sc.canSee ? { ...x, ...sumCost(rs, sc.costOf) } : x)).sort((a, b) => a.item.localeCompare(b.item));
  }, [list, sc]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cột tổng theo pháp nhân: chỉ pháp nhân đang có tồn trong phạm vi lọc
  const cos = useMemo(() => {
    const set = new Set(list.filter((r) => n(r.kg)).map(coOf));
    const order = companies.map((c) => c.code);
    return [...set].sort((a, b) => ((order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999)) || a.localeCompare(b));
  }, [list, companies]); // eslint-disable-line react-hooks/exhaustive-deps
  const coName = (c) => companies.find((x) => x.code === c)?.name || '';
  // Bấm ô số lượng → hàng đó trong kho đó đang ở vị trí nào (vd. KVAC: Cảng Cát Lái 2,000 kg, VICT 30,000 kg)
  // Số kg: chỉ hiện phần thập phân khi số thật sự lẻ (trim)
  const pivotCols = [{ key: 'item', label: 'Mã hàng', nowrap: true, onClick: (r) => setDetail({ item: r.item }), clickTitle: 'Bấm để xem mã hàng ở các kho / vị trí' }, { key: 'itemName', label: 'Tên hàng' },
    ...warehouses.map((w) => ({ key: `w_${w.code}`, label: whFullName(w.code), ton: true, trim: true, sum: true,
      onClick: (r) => n(r[`w_${w.code}`]) && setDetail({ item: r.item, warehouse: w.code }), clickTitle: `Bấm để xem ${whFullName(w.code)} (${w.code}) đang để ở vị trí nào` })),
    ...cos.map((c) => ({ key: `c_${c}`, label: c ? `Tổng ${c}${coName(c) ? ` - ${coName(c)}` : ''}` : 'Tổng (chưa ghi pháp nhân)', ton: true, trim: true, sum: true, style: () => ({ background: '#f3f7fc', fontWeight: 600 }) })),
    { key: 'total', label: 'Tổng', ton: true, trim: true, sum: true, onClick: (r) => setDetail({ item: r.item }) },
    ...costCols(sc).map((c) => (c.key === 'buyPrice' ? { ...c, label: 'Giá mua BQ (đ/kg)' } : c)),
    { key: 'detail', label: 'Chi tiết', noSort: true, noFilter: true, noExcel: true, render: (r) => <DetailBtn onClick={() => setDetail({ item: r.item })} /> }];

  const excel = () => exportSheets(`BC_ton_theo_kho_${vnDate()}`, { 'Mã hàng x kho': toSheet(pivotCols, pivot) });
  return (
    <>
      <ErrorBox error={error} />
      <Actions onExcel={excel} />
      <div className="section-head">Theo mã hàng và kho (kg)</div>
      <p className="hint no-print">Bấm vào số tồn của một kho (hoặc nút 🔍 Xem chi tiết) để xem hàng đang nằm ở vị trí nào.</p>
      <ReportTable cols={pivotCols} rows={pivot} empty="Chưa có tồn kho." />
      {detail && <StockDetailModal stock={list} filter={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// 2. Tồn kho theo vị trí: mỗi dòng = 1 mã hàng tại 1 vị trí (không cộng tổng theo kho / công ty)
function ByLocation({ wh, co, q }) {
  const { stock, error, itemMap, inMyWarehouses, S } = useBase(wh, co);
  const asOf = useAsOf();
  const locations = useCollection('locations').rows;
  const sc = useStockCost();
  const [mode, setMode] = useState('used');
  const [detail, setDetail] = useState(null);
  const { rows, nLoc, nEmpty } = useMemo(() => {
    // Vị trí dùng chung (kho chung): vị trí thuộc kho chung, gom hàng của mọi kho pháp nhân trong nhóm
    const byLoc = new Map();
    for (const r of stock) {
      if (!(n(r.kg) > 0 || n(r.bags) > 0)) continue;
      const k = `${locWh(r.warehouse)}__${r.location || ''}`;
      const x = byLoc.get(k) || [];
      x.push(r);
      byLoc.set(k, x);
    }
    const out = [];
    const seen = new Set();
    let used = 0, empty = 0;
    // Số pallet đang chứa của cả vị trí (mọi mã hàng, mọi pháp nhân): quy đổi tồn kg / bao theo quy cách mã hàng;
    // xem tồn hôm nay thì lấy thêm số pallet ghi trên vị trí (lấy số lớn hơn), như ô chọn vị trí khi nhập kho
    const occOf = (rs, l) => {
      const est = Math.round(rs.reduce((s2, r) => s2 + estPallets(itemMap.get(r.item), r), 0) * 100) / 100;
      const cur = asOf || !l ? est : Math.max(est, n(l.currentPallets));
      const cap = l && !noCapacity(l.warehouse) ? n(l.capacity) : 0;
      return { pallets: cur, cap, over: cap > 0 && cur > cap + 0.01 };
    };
    const addItems = (warehouse, code, rs, locked, occ) => {
      const byItem = new Map();
      for (const r of rs) {
        const x = byItem.get(r.item) || [];
        x.push(r);
        byItem.set(r.item, x);
      }
      for (const [item, xs] of byItem) {
        const uniq = (f) => [...new Set(xs.map(f).filter(Boolean))];
        out.push({
          _k: `${warehouse}-${code}-${item}`, warehouse, code, locked, item, itemName: itemMap.get(item)?.name || '',
          whs: uniq((r) => r.warehouse).join(', '), company: uniq((r) => r.company).join(', '),
          lots: uniq((r) => r.lot).join(', '), status: uniq((r) => r.goodsStatus).sort((a, b) => rankSt(a) - rankSt(b)).join(', '),
          bags: xs.reduce((s, r) => s + n(r.bags), 0), kg: xs.reduce((s, r) => s + n(r.kg), 0),
          oldest: xs.map((r) => r.inDate).filter(Boolean).sort()[0] || '',
          occPallets: occ.pallets, occCap: occ.cap, occOver: occ.over,
          ...(sc.canSee ? sumCost(xs, sc.costOf) : {}),
        });
      }
    };
    for (const l of locations) {
      if (!inMyWarehouses(l.warehouse) || !S.locRow(l)) continue;
      const k = `${l.warehouse}__${l.code}`;
      seen.add(k);
      const rs = byLoc.get(k) || [];
      if (rs.length) { used++; addItems(l.warehouse, l.code, rs, !!l.locked, occOf(rs, l)); } else if (!l.locked) empty++;
      // Empty bin / vị trí khóa không có hàng: vẫn hiện 1 dòng trống để biết còn chỗ
      if (!rs.length) out.push({ _k: `${l.warehouse}-${l.code}`, warehouse: l.warehouse, code: l.code, locked: !!l.locked, empty: true, item: '', bags: 0, kg: 0, occPallets: 0, occCap: noCapacity(l.warehouse) ? 0 : n(l.capacity) });
    }
    // Hàng nằm ở vị trí chưa khai báo trong danh mục (hoặc chưa có vị trí)
    for (const [k, rs] of byLoc) {
      if (seen.has(k)) continue;
      const [w, c] = k.split('__');
      used++;
      addItems(w, c, rs, false, occOf(rs, null));
    }
    const list = out
      .filter((x) => matchItem(q, x.code, x.item, x.itemName, x.lots))
      .filter((x) => !mode || (mode === 'used' && !x.empty) || (mode === 'empty' && x.empty && !x.locked) || (mode === 'locked' && x.locked))
      .sort((a, b) => a.warehouse.localeCompare(b.warehouse) || a.code.localeCompare(b.code, 'vi', { numeric: true }) || a.item.localeCompare(b.item));
    return { rows: list, nLoc: used, nEmpty: empty };
  }, [stock, locations, inMyWarehouses, S, q, mode, itemMap, sc, asOf]);
  const pl = (v) => String(Math.round(n(v) * 100) / 100);
  const occTxt = (r) => (r.occCap ? `${pl(r.occPallets)}/${pl(r.occCap)}` : pl(r.occPallets));
  const cols = [
    { key: 'warehouse', label: 'Kho / Kho chung' },
    { key: 'code', label: 'Vị trí', nowrap: true, render: (r) => r.code || '(chưa có vị trí)', excel: (r) => r.code },
    { key: 'item', label: 'Mã hàng', nowrap: true,
      render: (r) => (r.empty ? (r.locked ? <span className="badge red">Khóa</span> : <span className="badge green">Empty bin</span>) : <b>{r.item}</b>),
      excel: (r) => (r.empty ? (r.locked ? 'Khóa' : 'Empty bin') : r.item) },
    { key: 'itemName', label: 'Tên hàng' },
    { key: 'lots', label: 'Lot' }, { key: 'status', label: 'Tình trạng' },
    { key: 'company', label: 'Công ty', hideDefault: true }, { key: 'whs', label: 'Kho pháp nhân', hideDefault: true },
    { key: 'bags', label: 'Số bao', num: true },
    { key: 'kg', label: 'Tồn (kg)', ton: true },
    // Số pallet đang chứa / sức chứa của cả vị trí, VD 10/14 hay 18/14 (vượt sức chứa tô đỏ)
    { key: 'occPallets', label: 'Số lượng pallet đang chứa', nowrap: true,
      render: (r) => <span title={r.occCap ? `Vị trí ${r.code} đang chứa ${pl(r.occPallets)} pallet / sức chứa ${pl(r.occCap)} pallet` : 'Vị trí không khai báo sức chứa'}
        style={r.occOver ? { background: '#ffd6d6', color: '#b00000', fontWeight: 700, padding: '1px 6px', borderRadius: 4 } : undefined}>{occTxt(r)}{r.occOver ? ' ⚠' : ''}</span>,
      excel: (r) => occTxt(r) },
    { key: 'oldest', label: 'Nhập sớm nhất', render: (r) => fmtDate(r.oldest), nowrap: true },
    ...costCols(sc),
  ];
  const excel = () => exportSheets(`BC_ton_theo_vi_tri_${vnDate()}`, { 'Mã hàng theo vị trí': toSheet(cols, rows) });
  return (
    <>
      <ErrorBox error={error} />
      <div className="toolbar no-print">
        <div className="seg">
          {[['used', 'Đang chứa hàng'], ['empty', 'Empty bin'], ['locked', 'Đang khóa'], ['', 'Tất cả']].map(([k, l]) => (
            <button key={k} type="button" className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>
          ))}
        </div>
        <span className="small">{nLoc} vị trí đang chứa · {nEmpty} Empty bin · {rows.length} dòng</span>
        <span style={{ marginLeft: 'auto' }}><Actions onExcel={excel} /></span>
      </div>
      <ReportTable id="rp-loc-items" cols={cols} rows={rows} empty="Không có dữ liệu." defaultSort={[{ key: 'warehouse', dir: 'asc' }, { key: 'code', dir: 'asc' }, { key: 'item', dir: 'asc' }]}
        onRowClick={(r) => !r.empty && setDetail({ locWh: r.warehouse, location: r.code, item: r.item })} rowTitle="Bấm để xem lot / tình trạng của mã hàng ở vị trí này"
        links={[{ key: 'code', cat: 'locations', id: (r) => `${r.warehouse}__${r.code}` }]} />
      {detail && <StockDetailModal stock={stock} filter={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// 3. Tồn kho theo trạng thái (KTC, HTC, DGC) và theo bên nhận thế chấp
function ByStatus({ wh, co, q }) {
  const { stock, error, statusCodes, statuses } = useBase(wh, co);
  const pledgees = useCollection('pledgees').rows;
  const [detail, setDetail] = useState(null);
  const list = stock.filter((r) => matchItem(q, r.item, r.itemName, r.pledgee));
  const total = list.reduce((s, r) => s + n(r.kg), 0);
  const sumRows = statusCodes.map((c) => {
    const rs = list.filter((r) => r.goodsStatus === c);
    const kg = rs.reduce((s, r) => s + n(r.kg), 0);
    const st = statuses.find((s) => s.code === c);
    return { _k: c, code: c, name: st?.name || '', outbound: st?.allowOutbound === false ? 'Khóa xuất' : 'Được xuất', kg,
      bags: rs.reduce((s, r) => s + n(r.bags), 0), pallets: rs.reduce((s, r) => s + n(r.pallets), 0), pct: total ? Math.round((kg / total) * 1000) / 10 : 0 };
  });
  const sumCols = [{ key: 'code', label: 'Trạng thái' }, { key: 'name', label: 'Diễn giải' }, { key: 'outbound', label: 'Xuất kho' },
    { key: 'kg', label: 'Tồn (kg)', ton: true, sum: true }, { key: 'bags', label: 'Số bao', num: true, sum: true },
    { key: 'pallets', label: 'Pallet', num: true, digits: 1, sum: true }, { key: 'pct', label: '% tổng tồn', num: true, digits: 1 }];

  const byItem = useMemo(() => {
    const m = new Map();
    for (const r of list) {
      const k = `${r.warehouse}__${r.item}`;
      const x = m.get(k) || { _k: k, warehouse: r.warehouse, item: r.item, itemName: r.itemName, total: 0 };
      x[`s_${r.goodsStatus}`] = n(x[`s_${r.goodsStatus}`]) + n(r.kg);
      x.total += n(r.kg);
      m.set(k, x);
    }
    return [...m.values()].sort((a, b) => a.warehouse.localeCompare(b.warehouse) || a.item.localeCompare(b.item));
  }, [list]);
  const itemCols = [{ key: 'warehouse', label: 'Kho' }, { key: 'item', label: 'Mã hàng', nowrap: true }, { key: 'itemName', label: 'Tên hàng' },
    ...statusCodes.map((c) => ({ key: `s_${c}`, label: c, ton: true, sum: true })), { key: 'total', label: 'Tổng', ton: true, sum: true }];

  // Hàng thế chấp theo bên nhận thế chấp
  const pledged = useMemo(() => {
    const m = new Map();
    for (const r of list.filter((x) => x.goodsStatus === 'HTC')) {
      const k = `${r.pledgee}__${r.warehouse}__${r.item}`;
      const p = pledgees.find((x) => x.code === r.pledgee);
      const x = m.get(k) || { _k: k, pledgee: r.pledgee || '(chưa ghi)', pledgeeName: p?.name || '', contract: p?.contractNo || '', warehouse: r.warehouse,
        item: r.item, itemName: r.itemName, lots: new Set(), bags: 0, kg: 0 };
      x.lots.add(r.lot); x.bags += n(r.bags); x.kg += n(r.kg);
      m.set(k, x);
    }
    return [...m.values()].map((x) => ({ ...x, lots: [...x.lots].filter(Boolean).join(', ') }))
      .sort((a, b) => a.pledgee.localeCompare(b.pledgee) || a.item.localeCompare(b.item));
  }, [list, pledgees]);
  const pledgeCols = [{ key: 'pledgee', label: 'Bên nhận thế chấp' }, { key: 'pledgeeName', label: 'Tên' }, { key: 'contract', label: 'Số hợp đồng' },
    { key: 'warehouse', label: 'Kho' }, { key: 'item', label: 'Mã hàng', nowrap: true }, { key: 'itemName', label: 'Tên hàng' }, { key: 'lots', label: 'Lot' },
    { key: 'bags', label: 'Số bao', num: true, sum: true }, { key: 'kg', label: 'Tồn (kg)', ton: true, sum: true }];

  const excel = () => exportSheets(`BC_ton_theo_trang_thai_${vnDate()}`, {
    'Tổng theo trạng thái': toSheet(sumCols, sumRows), 'Theo mã hàng': toSheet(itemCols, byItem), 'Hàng thế chấp': toSheet(pledgeCols, pledged) });
  return (
    <>
      <ErrorBox error={error} />
      <Actions onExcel={excel} />
      <div className="section-head">Tổng theo trạng thái</div>
      <ReportTable cols={sumCols} rows={sumRows} />
      <div className="section-head" style={{ marginTop: 16 }}>Theo mã hàng (kg)</div>
      <ReportTable cols={itemCols} rows={byItem} empty="Chưa có tồn kho." onRowClick={(r) => setDetail({ warehouse: r.warehouse, item: r.item })} rowTitle="Bấm để xem vị trí" />
      {detail && <StockDetailModal stock={list} filter={detail} onClose={() => setDetail(null)} />}
      <div className="section-head" style={{ marginTop: 16 }}>Hàng thế chấp (HTC) theo bên nhận thế chấp</div>
      <ReportTable cols={pledgeCols} rows={pledged} empty="Không có hàng thế chấp." />
    </>
  );
}

// ---------------------------------------------------------------------------
// Đơn đang mở thuộc kho đang xem (đơn chưa ghi kho tính cho mọi kho)
function useOpenOrders(wh, co) {
  const { inMyWarehouses } = useApp();
  const { rows: all, error } = useOrders('', true);
  const S = useScope(wh, co);
  const rows = useMemo(() => all.filter((o) => S.inCo(o.company)), [all, S]);
  const inScope = (code) => (code ? inMyWarehouses(code) && S.inWh(code) : true);
  return { orders: rows, error, inScope };
}

// 4. Tồn kho cho Sale: tồn, sắp về, chưa giao, có thể bán
function ForSales({ wh, co, q }) {
  const { stock, future, error, locked, itemMap, S } = useBase(wh, co);
  const [pick, setPick] = useState(''); // mã hàng đang mở chi tiết ngay dưới dòng (đơn chưa xuất, hàng về theo ngày, NCC, khách)
  const { orders, inScope } = useOpenOrders(wh, co);
  const today = vnDate();
  const rows = useMemo(() => {
    const m = new Map();
    const get = (code, nm) => {
      if (!m.has(code)) m.set(code, { _k: code, item: code, itemName: nm || itemMap.get(code)?.name || '', stock: 0, locked: 0, incoming: 0, pending: 0, eta: '', due: '', soN: 0, poN: 0 });
      return m.get(code);
    };
    for (const r of stock) {
      const x = get(r.item, r.itemName);
      x.stock += n(r.kg);
      if (locked.has(r.goodsStatus)) x.locked += n(r.kg);
    }
    // Phiếu sau ngày xem tồn: hàng đó chưa xuất / chưa nhập tại ngày xem → cộng lại vào chưa giao / sắp về
    const fq = futureOrderQty(future, S.row);
    for (const [it, kg] of fq.so) { const x = get(it); x.pending += kg; x.soN += 1; }
    for (const [it, kg] of fq.po) { const x = get(it); x.incoming += kg; x.poN += 1; }
    for (const o of orders) {
      for (const l of o.lines) {
        if (o.type === 'SO' && inScope(l.warehouse || o.warehouse) && leftKg(l) > 0) {
          const x = get(l.item, l.itemName); x.pending += leftKg(l); x.soN += 1;
          const due = l.dueDate || o.dueDate;
          if (due && (!x.due || due < x.due)) x.due = due;
        }
        // Hàng sắp về: PO còn chưa về; STO về kho đang xem (còn phải xuất + đang đi đường)
        let inc = 0;
        const fw = l.fromWarehouse || o.fromWarehouse;
        const tw = l.toWarehouse || o.toWarehouse;
        if (o.type === 'PO' && inScope(l.warehouse || o.warehouse)) inc = leftKg(l);
        // Chọn nhiều kho: STO giữa các kho đang chọn không tính, STO từ ngoài vào là hàng về, STO ra ngoài là hàng phải xuất
        const anyWh = S.whs.length > 0;
        if (o.type === 'STO' && anyWh && S.inWh(tw) && !S.inWh(fw)) inc = leftKg(l) + transitKg(l);
        if (o.type === 'STO' && !anyWh) inc = transitKg(l);
        if (o.type === 'STO' && anyWh && S.inWh(fw) && !S.inWh(tw) && leftKg(l) > 0) {
          const x = get(l.item, l.itemName); x.pending += leftKg(l); x.soN += 1;
        }
        if (inc > 0) {
          const x = get(l.item, l.itemName); x.incoming += inc; x.poN += 1;
          const eta = l.dueDate || o.dueDate;
          if (eta && (!x.eta || eta < x.eta)) x.eta = eta;
        }
      }
    }
    return [...m.values()].map((x) => {
      const usable = x.stock - x.locked;
      return { ...x, usable, sellNow: usable - x.pending, sellAll: usable + x.incoming - x.pending };
    }).filter((x) => matchItem(q, x.item, x.itemName)).sort((a, b) => a.item.localeCompare(b.item));
  }, [stock, future, orders, locked, itemMap, q, wh, S]); // eslint-disable-line react-hooks/exhaustive-deps
  const neg = (k) => (r) => (r[k] < 0 ? { color: 'var(--red)', fontWeight: 700 } : { fontWeight: 600 });
  const cols = [
    { key: 'item', label: 'Mã hàng', nowrap: true, onClick: (r) => setPick(pick === r.item ? '' : r.item), clickTitle: 'Bấm để xem / đóng chi tiết: đơn chưa xuất, hàng sắp về (ETA, NCC), khách hàng',
      render: (r) => <b>{pick === r.item ? '▾' : '▸'} {r.item}</b>, excel: (r) => r.item },
    { key: 'itemName', label: 'Tên hàng' },
    { key: 'stock', label: 'Tồn kho', ton: true, sum: true },
    { key: 'locked', label: 'Trong đó HTC (khóa)', ton: true, sum: true },
    { key: 'usable', label: 'Tồn được bán', ton: true, sum: true },
    { key: 'pending', label: 'Hàng chưa giao (SO)', ton: true, sum: true },
    { key: 'sellNow', label: 'Có thể bán ngay', ton: true, sum: true, style: neg('sellNow') },
    { key: 'incoming', label: 'Hàng sắp về (PO)', ton: true, sum: true },
    { key: 'eta', label: 'ETA gần nhất', render: (r) => <span style={r.eta && r.eta < today ? { color: 'var(--red)' } : undefined}>{fmtDate(r.eta)}</span>, excel: (r) => r.eta, nowrap: true },
    { key: 'sellAll', label: 'Có thể bán (gồm hàng sắp về)', ton: true, sum: true, style: neg('sellAll') },
  ];
  const excel = () => exportSheets(`BC_ton_cho_sale_${vnDate()}`, { 'Tồn cho Sale': toSheet(cols, rows) });
  return (
    <>
      <p className="hint">
        <b>Tồn được bán</b> = tồn kho − hàng thế chấp (HTC). <b>Có thể bán ngay</b> = tồn được bán − hàng chưa giao.
        <b> Có thể bán (gồm hàng sắp về)</b> = có thể bán ngay + PO còn chưa về{wh ? ' + STO đang chuyển về kho này' : ' + hàng chuyển kho đang đi đường'}. Đơn vị: kg.
      </p>
      <ErrorBox error={error} />
      <Actions onExcel={excel} />
      <p className="hint no-print">Bấm vào <b>mã hàng</b> để mở chi tiết ngay dưới dòng: tồn từng kho, đơn chưa xuất (khách hàng, còn bao nhiêu, sale), hàng sắp về (ETA, số lượng, nơi nhận, NCC). Bấm lại để đóng.</p>
      <ReportTable cols={cols} rows={rows} empty="Chưa có tồn kho hoặc đơn hàng." expandKey={pick || null} renderExpand={(r) => <SaleItemInline item={r.item} wh={wh} co={co} />} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 5 & 6. Đơn bán chưa giao / đơn mua chưa nhập kho (theo từng dòng mặt hàng)
function useOrderLines(type, wh, co, q, onlyLate) {
  const { orders, error, inScope } = useOpenOrders(wh, co);
  const { fieldsOf, seenFieldsOf } = useApp();
  const today = vnDate();
  // Trường tự thêm của đơn (phần chung + dòng hàng, kể cả công thức; trường riêng tư chỉ người được xem thấy) → cột thêm của báo cáo
  const fk = type.toLowerCase();
  const headSeen = useMemo(() => seenFieldsOf(`${fk}Head`, fieldsOf(`${fk}Line`)), [seenFieldsOf, fieldsOf, fk]);
  const lineSeen = useMemo(() => seenFieldsOf(`${fk}Line`, fieldsOf(`${fk}Head`)), [seenFieldsOf, fieldsOf, fk]);
  const secMap = useOrderSecrets(type);
  const headX = headSeen.filter((f) => (f.custom || f.fx) && !f.hidden);
  const lineX = lineSeen.filter((f) => f.custom && !f.hidden);
  const fxLists = [lineSeen, headSeen];
  const extra = [
    ...headX.map((f) => ({ key: `h_${f.key}`, label: f.label, f })),
    ...lineX.map((f) => ({ key: `l_${f.key}`, label: lineX.some((x) => x !== f && x.label === f.label) || headX.some((x) => x.label === f.label) ? `${f.label} (dòng)` : f.label, f })),
  ].map((c) => ({ key: c.key, label: c.label, num: NUM_TYPES.includes(c.f.type) || c.f.type === 'formula', nowrap: true,
    render: (r) => displayValue(c.f, r[c.key], false, r._unit?.[c.key]), excel: (r) => displayValue(c.f, r[c.key], true) }));
  const rows = orders.filter((o) => o.type === type && OPEN_STATUSES.includes(o.status))
    .map((o) => viewOrder(o, secMap, headSeen, lineSeen))
    .flatMap((o) => o.lines.filter((l) => leftKg(l) > 0 && inScope(l.warehouse || o.warehouse)).map((l) => {
      const due = l.dueDate || o.dueDate || '';
      return {
        _k: `${o.id}-${l.no}`, id: o.id, refNo: o.refNo || '', date: o.date, partyCode: o.partyCode, partyName: o.partyName, company: o.company || '', shipCode: l.shipCode || o.shipCode || '',
        warehouse: l.warehouse || o.warehouse || '', item: l.item, itemName: l.itemName, qty: n(l.qtyKg), done: n(l.doneKg), left: leftKg(l),
        due, late: due && due < today ? ageDays(due) : 0, status: o.status, goodsStatus: l.goodsStatus || '',
        port: l.port || o.port || '', origin: l.origin || o.origin || '', _o: o, _l: l,
        ...Object.fromEntries(headX.map((f) => [`h_${f.key}`, o[f.key]])), ...Object.fromEntries(lineX.map((f) => [`l_${f.key}`, l[f.key]])),
        _unit: Object.fromEntries([...headX.map((f) => [`h_${f.key}`, moneyUnit(f, o, fxLists)]), ...lineX.map((f) => [`l_${f.key}`, moneyUnit(f, o, fxLists)])]),
      };
    }))
    .filter((r) => matchItem(q, r.id, r.refNo, r.partyCode, r.partyName, r.item, r.itemName))
    .filter((r) => !onlyLate || r.late > 0)
    .sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.id.localeCompare(b.id));
  return { rows, error, extra };
}
const lateStyle = (r) => (r.late > 0 ? { color: 'var(--red)', fontWeight: 600 } : undefined);

function OpenSO({ wh, co, q }) {
  const [onlyLate, setOnlyLate] = useState(false);
  const { rows, error, extra } = useOrderLines('SO', wh, co, q, onlyLate);
  const { stock, locked } = useBase(wh, co);
  const usable = useMemo(() => {
    const m = new Map();
    for (const r of stock) if (!locked.has(r.goodsStatus)) m.set(r.item, n(m.get(r.item)) + n(r.kg));
    return m;
  }, [stock, locked]);
  const list = rows.map((r) => ({ ...r, avail: n(usable.get(r.item)) }));
  const cols = [
    { key: 'id', label: 'Số SO', nowrap: true }, { key: 'refNo', label: 'Số Ecount' }, { key: 'company', label: 'Công ty' }, { key: 'date', label: 'Ngày đơn', render: (r) => fmtDate(r.date), nowrap: true },
    { key: 'partyCode', label: 'Mã KH' }, { key: 'partyName', label: 'Khách hàng' }, { key: 'shipCode', label: 'Giao đến' }, { key: 'warehouse', label: 'Kho' },
    { key: 'item', label: 'Mã hàng', nowrap: true }, { key: 'itemName', label: 'Tên hàng' },
    { key: 'qty', label: 'Đặt', ton: true, sum: true }, { key: 'done', label: 'Đã giao', ton: true, sum: true },
    { key: 'left', label: 'Còn phải giao', ton: true, sum: true, style: () => ({ fontWeight: 700 }) },
    { key: 'avail', label: 'Tồn được xuất (mã hàng)', ton: true, style: (r) => (r.avail < r.left ? { color: 'var(--amber)', fontWeight: 600 } : undefined) },
    { key: 'due', label: 'Hạn giao', render: (r) => fmtDate(r.due), nowrap: true, style: lateStyle },
    { key: 'late', label: 'Trễ (ngày)', num: true, int: true, style: lateStyle },
    { key: 'status', label: 'Trạng thái', render: (r) => ORDER_STATUS[r.status]?.label, excel: (r) => ORDER_STATUS[r.status]?.label },
  ];
  const byCustomer = useMemo(() => {
    const m = new Map();
    for (const r of list) {
      const x = m.get(r.partyCode) || { _k: r.partyCode, partyCode: r.partyCode, partyName: r.partyName, orders: new Set(), left: 0, late: 0 };
      x.orders.add(r.id); x.left += r.left; if (r.late > 0) x.late += r.left;
      m.set(r.partyCode, x);
    }
    return [...m.values()].map((x) => ({ ...x, orders: x.orders.size })).sort((a, b) => b.left - a.left);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  const custCols = [{ key: 'partyCode', label: 'Mã KH' }, { key: 'partyName', label: 'Khách hàng' }, { key: 'orders', label: 'Số đơn', num: true, int: true, sum: true },
    { key: 'left', label: 'Còn phải giao', ton: true, sum: true }, { key: 'late', label: 'Trong đó quá hạn', ton: true, sum: true, style: (r) => (r.late > 0 ? { color: 'var(--red)' } : undefined) }];
  const excel = () => exportSheets(`BC_don_chua_giao_${vnDate()}`, { 'Chi tiết': toSheet(cols, list), 'Theo khách hàng': toSheet(custCols, byCustomer) });
  return (
    <>
      <ErrorBox error={error} />
      <div className="toolbar no-print">
        <label className="small"><input type="checkbox" checked={onlyLate} onChange={(e) => setOnlyLate(e.target.checked)} /> Chỉ đơn quá hạn giao</label>
        <span style={{ marginLeft: 'auto' }}><Actions onExcel={excel} /></span>
      </div>
      <div className="section-head">Theo khách hàng (kg)</div>
      <ReportTable cols={custCols} rows={byCustomer} empty="Không có đơn chưa giao." />
      <div className="section-head" style={{ marginTop: 16 }}>Chi tiết từng dòng đơn (kg)</div>
      <ReportTable cols={cols} rows={list} extra={extra} empty="Không có đơn chưa giao." />
    </>
  );
}

const PO_LINKS = [{ key: 'partyCode', cat: 'suppliers', label: 'NCC' }, { key: 'item', cat: 'items' }, { key: 'warehouse', cat: 'warehouses' }];
// Hàng chưa về (LE 20/12/2026, giống Sale control ④ Hàng chưa về): dòng PO còn chưa nhập kho theo ETA.
// Ô thống kê + biểu đồ tuần bấm để lọc; tổng hợp theo cảng / NCC / xuất xứ / mã hàng; giá mua chỉ người được xem giá mua PO thấy.
const addD = (ymd, d) => { const x = new Date(`${ymd}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
const mondayOf = (ymd) => addD(ymd, -((new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7));
function OpenPO({ wh, co, q }) {
  const [pick, setPick] = useState(''); // '' | in7 | in30 | late | none | w:YYYY-MM-DD
  const { rows: all, error, extra } = useOrderLines('PO', wh, co, q, false);
  const money = useOrderMoney('PO');
  const seePrice = !!(money.priceKey || money.amountKey);
  const today = vnDate();
  const base = useMemo(() => all.map((r) => {
    if (!seePrice) return r;
    const m = money.lineMoney(r._l, r._o);
    const price = m.price; // VNĐ theo đơn vị giá
    return { ...r, price, value: (price * r.left) / money.perUnit };
  }), [all, seePrice, money.lineMoney]); // eslint-disable-line react-hooks/exhaustive-deps
  const wkOf = (r) => (r.due ? mondayOf(r.due) : 'none');
  const TESTS = {
    in7: (r) => r.due && r.due >= today && r.due <= addD(today, 7),
    in30: (r) => r.due && r.due >= today && r.due <= addD(today, 30),
    late: (r) => r.due && r.due < today,
    none: (r) => !r.due,
  };
  const test = pick.startsWith('w:') ? (r) => wkOf(r) === pick.slice(2) : TESTS[pick];
  const rows = test ? base.filter(test) : base;
  const sumKg = (l) => l.reduce((x, r) => x + r.left, 0);
  const tiles = [
    ['', 'Tổng hàng chưa về', base, ''], ['in7', 'Về trong 7 ngày tới', base.filter(TESTS.in7), 'green'], ['in30', 'Về trong 30 ngày tới', base.filter(TESTS.in30), 'green'],
    ['late', 'Quá ETA chưa về', base.filter(TESTS.late), 'red'], ['none', 'Chưa có ETA', base.filter(TESTS.none), 'amber'],
  ];
  const weeks = useMemo(() => {
    const m = new Map();
    base.forEach((r) => { const k = wkOf(r); m.set(k, (m.get(k) || 0) + r.left); });
    return [...m.entries()].sort((a, b) => (a[0] === 'none' ? 1 : b[0] === 'none' ? -1 : a[0].localeCompare(b[0])))
      .map(([k, kg]) => ({ k, label: k === 'none' ? 'Chưa ETA' : fmtDate(k).slice(0, 5), t: +(kg / 1000).toFixed(1) }));
  }, [base]); // eslint-disable-line react-hooks/exhaustive-deps
  const group = (keyOf, label) => {
    const m = new Map();
    rows.forEach((r) => { const k = keyOf(r) || '(trống)'; const x = m.get(k) || { _k: k, k, left: 0, value: 0 }; x.left += r.left; x.value += r.value || 0; m.set(k, x); });
    return { label, rows: [...m.values()].sort((a, b) => b.left - a.left) };
  };
  const groups = [group((r) => r.port, 'Theo cảng đến'), group((r) => r.partyName || r.partyCode, 'Theo nhà cung cấp'), group((r) => r.origin, 'Theo xuất xứ'), group((r) => r.item, 'Theo mã hàng')];
  const priceCols = seePrice ? [{ key: 'price', label: `Giá mua (${money.unitLabel})`, num: true }, { key: 'value', label: 'Giá trị chưa về (đ)', num: true, sum: true }] : [];
  const cols = [
    { key: 'due', label: 'ETA', render: (r) => (r.due ? <>{fmtDate(r.due)}{r.late > 0 && <div><span className="badge red">Quá ETA {r.late} ngày</span></div>}</> : <span className="badge amber">Chưa có ETA</span>), excel: (r) => fmtDate(r.due), nowrap: true, style: lateStyle },
    { key: 'item', label: 'Mã hàng', nowrap: true }, { key: 'itemName', label: 'Tên hàng' },
    { key: 'left', label: 'Chưa về', ton: true, sum: true, style: () => ({ fontWeight: 700 }) },
    { key: 'partyName', label: 'Nhà cung cấp' }, { key: 'port', label: 'Cảng đến' }, { key: 'origin', label: 'Xuất xứ' },
    { key: 'refNo', label: 'Số CT (BCT)', nowrap: true }, { key: 'id', label: 'Số PO', nowrap: true }, { key: 'company', label: 'Công ty' },
    { key: 'warehouse', label: 'Nhập về kho' }, { key: 'qty', label: 'Đặt', ton: true, sum: true, hideDefault: true }, { key: 'done', label: 'Đã nhận', ton: true, sum: true, hideDefault: true },
    ...priceCols,
    { key: 'late', label: 'Trễ ETA (ngày)', num: true, int: true, style: lateStyle, hideDefault: true },
    { key: 'status', label: 'Trạng thái', render: (r) => ORDER_STATUS[r.status]?.label, excel: (r) => ORDER_STATUS[r.status]?.label, hideDefault: true },
  ];
  const gCols = (label) => [{ key: 'k', label }, { key: 'left', label: 'Chưa về', ton: true, sum: true }, ...(seePrice ? [{ key: 'value', label: 'Giá trị (đ)', num: true, sum: true }] : [])];
  const excel = () => exportSheets(`Hang_chua_ve_${vnDate()}`, { 'Hàng chưa về': toSheet(cols, rows), ...Object.fromEntries(groups.map((g) => [g.label, toSheet(gCols(g.label), g.rows)])) });
  const pickLabel = pick.startsWith('w:') ? `Tuần từ ${fmtDate(pick.slice(2))}` : tiles.find((x) => x[0] === pick)?.[1];
  return (
    <>
      <ErrorBox error={error} />
      <div className="stats">
        {tiles.map(([k, label, list, tone]) => (
          <button type="button" key={k || 'all'} className={`stat po-rep ${tone}${pick === k && k ? ' on' : ''}`} onClick={() => setPick(pick === k ? '' : k)} title="Bấm để lọc, bấm lại để bỏ lọc">
            <div className="stat-label">{label}</div><div className="stat-value">{fmtNum(sumKg(list) / 1000, 3)} tấn</div>
            <div className="stat-sub">{list.length} dòng{seePrice ? ` · ${fmtNum(list.reduce((x, r) => x + (r.value || 0), 0) / 1e6, 1)} tr đ` : ''}</div>
          </button>
        ))}
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">Lịch hàng về theo tuần (tấn, theo ETA) — bấm cột để lọc</div>
        <ResponsiveContainer width="100%" height={200}>
          <BarChart data={weeks} margin={{ left: 0, right: 8, top: 4 }} onClick={(e) => { const k = e?.activePayload?.[0]?.payload?.k; if (k) setPick(pick === `w:${k}` || (k === 'none' && pick === 'none') ? '' : k === 'none' ? 'none' : `w:${k}`); }}>
            <CartesianGrid vertical={false} stroke="#eef1f5" />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} />
            <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
            <Tooltip formatter={(v) => [`${v} tấn`, 'Hàng về']} labelFormatter={(l) => (l === 'Chưa ETA' ? l : `Tuần từ ${l}`)} />
            <Bar dataKey="t" fill="#1565c0" radius={[4, 4, 0, 0]} maxBarSize={36} cursor="pointer" />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="toolbar no-print">
        {pick && <span className="badge blue">Đang lọc: {pickLabel} <button type="button" className="btn ghost sm" onClick={() => setPick('')}>✕ Xóa lọc</button></span>}
        <span style={{ marginLeft: 'auto' }}><Actions onExcel={excel} /></span>
      </div>
      <div className="grid2" style={{ marginBottom: 12 }}>
        {groups.map((g) => (
          <div key={g.label}><div className="section-head">{g.label}</div>
            <ReportTable id={`hcv-${g.label}`} cols={gCols(g.label.replace('Theo ', ''))} rows={g.rows} empty="Không có." /></div>
        ))}
      </div>
      <div className="section-head">Chi tiết dòng hàng chưa về ({rows.length})</div>
      <ReportTable id="hang-chua-ve" cols={cols} rows={rows} extra={extra} links={PO_LINKS} empty="Không có hàng chưa về." />
    </>
  );
}
