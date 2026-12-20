import CompleteShortButton from './CompleteShort';
import PrintBtn from '../../components/PrintBtn';
import WhBadge from '../../components/WhBadge';
import { printsLabels, whFullNames } from '../../lib/whGroups';
import CompanyBadge from '../../components/CompanyBadge';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScopeFilters, useOpScope } from '../../components/ScopeFilter';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { collection, doc, getDocs, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useOrders } from '../../lib/hooks';
import { useOrderSecrets, viewOrder } from '../../lib/orderSecrets';
import { ORDER_STATUS, ORDER_TYPES, OPEN_STATUSES, createOrder, leftKg, lineDue, lineFrom, lineShip, lineTo, lineWh, orderConts, orderTotals, returnableKg, setOrderState, stoRoute, summarizeLines, transitKg } from '../../lib/orders';
import { MOVE_TYPES } from '../../lib/stock';
import { kindOf } from '../../catalogs';
import { STATUS_META, fmtTime, vnDate } from '../../lib/trips';
import { exportSheets, exportTemplate, readFirstSheet, toNumber, toYmd } from '../../lib/excel';
import { fmtDate, fmtNum, norm } from '../../lib/utils';
import { packOf } from '../../lib/fields';
import { PO_STAGE, PoStageBadge, poNeedsAlloc, poStage, usePoAllocKg } from '../../lib/poStage';
import { Empty, ErrorBox, Modal, RowOpen } from '../../components/ui';
import Balance from './Balance';
import SlipList from './Slips';
import SOForm from './SOForm';
import OrderGrid from './OrderGrid';
import { MuaImportButton } from './MuaImport';
import DrtList, { DrtButton } from './Returns';
import RtvList, { RtvButton } from './VendorReturns';
import BorrowBox from './Borrow';
import { afterBorrowMove, borrowNeedsSync } from '../../lib/borrow';
import { ColumnPicker, WithAdd } from '../../components/FormTools';
import { displayValue } from '../../components/FieldInput';
import { moneyUnit } from '../../lib/currency';
import { usePref } from '../../lib/prefs';
import { useCollection, usePendingIn, useWaitingOut } from '../../lib/hooks';
import { useShortfall } from '../../lib/shortfall';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import Select from '../../components/Select';
import DynamicFilterPanel, { AdvButton, activeConds, applyFilter, EMPTY_FILTER } from '../../components/DynamicFilterPanel';
import MultiPick from '../../components/MultiPick';
import { SortButton, ViewPresets, useTableTools } from '../../components/TableTools';
import { isSaleUser, salesFor, typesOf } from '../../lib/plasticSales';
import { useOrderMoney } from '../../lib/orderMoney';
import { PoReportCards, poReportDefs, poReportTotals } from './PoReports';
import { contDeadlines } from '../../lib/allocations';

// Đơn vị chính là kg; tấn chỉ là quy đổi (dòng phụ)
const t = (kg) => fmtNum(Number(kg) || 0, 2);
const tn = (kg) => `= ${fmtNum((Number(kg) || 0) / 1000, 3)} tấn`;
const pct = (o) => { const x = orderTotals(o); return x.qty ? Math.min(100, (x.done / x.qty) * 100) : 0; };
// SO/PO: kinh doanh, kế toán. STO: thêm thủ kho (kho đi)
export const canManageOrders = (hasRole, type) => (type === 'STO' ? hasRole('kinh_doanh', 'ke_toan', 'thu_kho') : hasRole('kinh_doanh', 'ke_toan'));
const partyText = (o) => (o.type === 'STO' ? stoRoute(o) : o.partyName || o.partyCode);

// Cảnh báo đơn bán thiếu hàng KTC + DGC → xem tổng hợp để làm đề nghị giải chấp
function ShortBanner({ co }) {
  const { inMyWarehouses } = useApp();
  const rows = useShortfall('').rows.filter((r) => (!r.warehouse || inMyWarehouses(r.warehouse)) && (!co || r.company === co));
  if (!rows.length) return null;
  const kg = rows.reduce((s, r) => s + r.short, 0);
  const need = rows.reduce((s, r) => s + r.need, 0);
  const ids = [...new Set(rows.flatMap((r) => r.orders))];
  return (
    <div className="error-box" style={{ marginBottom: 10 }}>
      ⚠ Tồn KTC + DGC không đủ cho đơn bán (đơn vẫn lập được; lập đề nghị giải chấp là hàng chuyển DGC ngay để xuất): thiếu <b>{t(kg)} kg</b> ở {rows.length} mã hàng ({rows.slice(0, 4).map((r) => `${r.item}${r.warehouse ? ' @' + r.warehouse : ''} ${t(r.short)}`).join('; ')}{rows.length > 4 ? '; …' : ''}).
      {need > 0.001 ? <> Còn cần giải chấp {t(need)} kg.</> : <> Đã có đề nghị giải chấp đủ phần thiếu, chưa đổi DGC.</>}{' '}
      <span className="small">Đơn: {ids.slice(0, 6).join(', ')}{ids.length > 6 ? '…' : ''}.</span>{' '}
      <Link to="/kho/giai-chap?tab=thieu"><b>Xem tổng hợp hàng thiếu →</b></Link>
    </div>
  );
}

// Nút lập phiếu kho theo đơn: SO/STO → phiếu xuất kho (thủ kho), PO/STO/SO trả về → phiếu nhập kho (quản trị lập, thủ kho nhận hàng)
// pend: phiếu nhập đã lập theo đơn, chờ thủ kho nhận ({ ids, byLine }) → trừ vào phần còn phải nhập
// wait: phiếu xuất đã lập theo đơn, chờ giải chấp hàng HTC ({ ids, byLine }) → trừ vào phần còn phải xuất
export function MoveButtons({ o, sm, pend, wait }) {
  const { hasRole, isAdmin, inMyWarehouses } = useApp();
  if (!hasRole('thu_kho') || o.status === 'cancelled') return null;
  const x = orderTotals(o);
  // SO đã giao: hàng khách trả về (phiếu nhập kho theo SO)
  const ret = isAdmin && o.type === 'SO' && (o.lines || []).some((l) => returnableKg(l) > 0);
  if (!OPEN_STATUSES.concat(o.type === 'STO' ? ['closed'] : []).includes(o.status))
    return ret ? <Link className={'btn' + (sm ? ' sm' : '')} onClick={(e) => e.stopPropagation()} to={`/kho/in?order=${o.id}`}>↩ Nhập hàng trả về</Link> : null;
  const cls = 'btn' + (sm ? ' sm' : ' primary');
  // Có dòng còn phải làm ở kho mình phụ trách (dòng không ghi kho = kho nào cũng được)
  const mine = (mt, need) => (o.lines || []).some((l) => need(l) > 0 && (!lineWh(o, l, mt) || inMyWarehouses(lineWh(o, l, mt))));
  const stop = (e) => e.stopPropagation();
  const pk = (l) => (pend?.byLine?.[l.no] || 0);
  const inNeed = o.type === 'PO' ? (l) => leftKg(l) - pk(l) : (l) => transitKg(l) - pk(l);
  const canIn = isAdmin && (o.type === 'PO' ? OPEN_STATUSES.includes(o.status) && x.left > 0 && mine('in', leftKg) : o.type === 'STO' && x.transit > 0 && mine('in', transitKg));
  // Phiếu đã lập (kể cả chờ thủ kho nhận) đủ số của đơn → làm mờ nút, chỉ ra các phiếu đang chờ
  const inFull = canIn && !mine('in', (l) => (inNeed(l) > 0.001 ? 1 : 0));
  const canOut = ['SO', 'STO'].includes(o.type) && OPEN_STATUSES.includes(o.status) && x.left > 0 && mine('out', leftKg);
  // Phiếu xuất đã lập đủ nhưng còn chờ giải chấp (chưa trừ đơn) → làm mờ nút, tránh người khác lập trùng
  const outFull = canOut && !!wait?.ids?.length && !mine('out', (l) => (leftKg(l) - (wait.byLine?.[l.no] || 0) > 0.001 ? 1 : 0));
  return (
    <>
      {canOut && !outFull && (o.type === 'SO'
        ? sm && hasRole('ke_toan') && <Link className={cls} onClick={stop} to={`/du-kien-xuat?so=${o.id}`} title="SO phải lập DO trước, phiếu xuất lập từ Danh sách DO">📝 Lập DO</Link>
        : <Link className={cls} onClick={stop} to={`/kho/out?order=${o.id}`}>📤 Lập phiếu xuất kho</Link>)}
      {outFull && <Link className={'btn' + (sm ? ' sm' : '')} onClick={stop} to="/kho/giai-chap" style={{ opacity: 0.55 }}
        title={`Đã lập đủ phiếu xuất cho đơn, đang chờ giải chấp hàng HTC: ${wait.ids.join(', ')}. Bấm để mở Chờ giải chấp.`}>⏳ Đã lập phiếu xuất ({wait.ids.length}) · chờ giải chấp</Link>}
      {canIn && !inFull && <Link className={cls} onClick={stop} to={`/kho/in?order=${o.id}`}>📥 Lập phiếu nhập kho</Link>}
      {inFull && <span className={'btn' + (sm ? ' sm' : '')} aria-disabled="true" onClick={stop} style={{ opacity: 0.55, cursor: 'not-allowed' }}
        title={`Đã lập đủ phiếu nhập cho đơn, chờ thủ kho nhận hàng: ${pend.ids.join(', ')}`}>📥 Đã lập đủ phiếu ({pend.ids.length}) · chờ thủ kho nhận</span>}
      {ret && !sm && <Link className="btn" onClick={stop} to={`/kho/in?order=${o.id}`}>↩ Nhập hàng trả về</Link>}
    </>
  );
}

export function OrderStatus({ status }) {
  const m = ORDER_STATUS[status] || { label: status };
  return <span className={'badge ' + (m.tone || '')}>{m.label}</span>;
}
export function Progress({ o }) {
  const p = pct(o);
  return <span className="meter"><span className="bar"><div className={p >= 100 ? '' : 'warn'} style={{ width: `${p}%`, background: p >= 100 ? 'var(--green)' : undefined }} /></span>{fmtNum(p, 0)}%</span>;
}

// Trang Đơn hàng: SO → DO (phiếu xuất theo đơn), PO / STO → Danh sách đơn chờ nhập, Cân đối theo mã hàng.
// Mỗi người tự kéo thả thứ tự các thẻ (lưu trên trình duyệt).
export const ORDER_TABS = [['SO', '🧾 SO đã tạo'], ['DO', '🚚 Danh sách đơn hàng xuất kho DO'], ['PO', '🛒 Đơn mua (PO)'], ['cho-nhap', '📥 Danh sách hàng nhập'], ['DRT', '↩ SO trả hàng (DRT)'], ['RTV', '↩ PO trả hàng NCC (RTV)'], ['STO', '🔁 Chuyển kho (STO)'], ['can-doi', '⚖️ Cân đối theo mã hàng']];
export default function Orders() {
  const [params, setParams] = useSearchParams();
  const keys = ORDER_TABS.map(([k]) => k);
  const tab = keys.includes(params.get('tab')) ? params.get('tab') : 'SO';
  const [order, setOrder] = usePref('order-tabs', []);
  const tabs = [...ORDER_TABS].sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99));
  const [drag, setDrag] = useState('');
  const drop = (k) => {
    if (!drag || drag === k) return;
    const cur = tabs.map(([x]) => x).filter((x) => x !== drag);
    cur.splice(cur.indexOf(k), 0, drag);
    setOrder(cur); setDrag('');
  };
  return (
    <div>
      <div className="page-head">
        <h1>🧾 Đơn hàng</h1>
        <div className="seg seg-wrap" title="Kéo thả để đổi thứ tự các thẻ">
          {tabs.map(([k, l]) => (
            <button type="button" key={k} className={(tab === k ? 'on' : '') + (drag === k ? ' dragging' : '')} onClick={() => setParams({ tab: k })}
              draggable onDragStart={() => setDrag(k)} onDragEnd={() => setDrag('')} onDragOver={(e) => e.preventDefault()} onDrop={() => drop(k)}>{l}</button>
          ))}
        </div>
      </div>
      {tab === 'can-doi' ? <Balance /> : tab === 'DO' ? <SlipList key={"DO" + (params.get('loai') || '')} kind="DO" loai={params.get('loai') || ''} /> : tab === 'cho-nhap' ? <SlipList key={"IN" + (params.get('loai') || '')} kind="IN" loai={params.get('loai') || ''} />
        : tab === 'DRT' ? <DrtList initialQ={params.get('q') || ''} />
        : tab === 'RTV' ? <RtvList initialQ={params.get('q') || ''} />
        : <OrderList key={tab} type={tab} initialQ={params.get('q') || ''} startNew={params.get('new') === '1'} onNewDone={() => setParams({ tab })} editId={params.get('edit') || ''} editKind={params.get('kind') || ''} />}
    </div>
  );
}

function OrderList({ type, initialQ = '', startNew = false, onNewDone, editId = '', editKind = '' }) {
  const pendIn = usePendingIn();
  const waitOut = useWaitingOut();
  const meta = ORDER_TYPES[type];
  const { hasRole, inMyWarehouses, fieldsOf, seenFieldsOf, isAdmin, email, name: userName, salesOnly } = useApp();
  const canManage = canManageOrders(hasRole, type);
  const sto = type === 'STO';
  const so = type === 'SO';
  const pl = so || type === 'PO'; // SO, PO: kho / ngày / TTHH theo từng dòng
  const fk = type.toLowerCase();
  // Trường được xem (bỏ trường riêng tư không được chỉ định), giá trị riêng tư + công thức gộp vào đơn
  const headSeen = useMemo(() => seenFieldsOf(`${fk}Head`, fieldsOf(`${fk}Line`)), [seenFieldsOf, fieldsOf, fk]);
  const lineSeen = useMemo(() => seenFieldsOf(`${fk}Line`, fieldsOf(`${fk}Head`)), [seenFieldsOf, fieldsOf, fk]);
  // Trường tự thêm + Đơn vị tiền tệ / Tỷ giá (có sẵn) hiện trên danh sách, chi tiết, Excel
  const customHead = headSeen.filter((f) => (f.custom || f.fx || f.listCol) && !f.hidden);
  const fxLists = [lineSeen, headSeen];
  const customLine = lineSeen.filter((f) => f.custom && !f.hidden);
  const { rows: rawRows, error } = useOrders(type);
  const secMap = useOrderSecrets(type);
  // PO: trạng thái theo hàng về + kế hoạch phân bổ (Chưa thực hiện / Chưa phân bổ / Phân bổ 1 phần / Hoàn thành)
  const allocKg = usePoAllocKg(type === 'PO');
  const rows = useMemo(() => rawRows.map((o) => {
    const v = viewOrder(o, secMap, headSeen, lineSeen);
    return type === 'PO' ? { ...v, poStage: poStage(o, allocKg.get(o.id)), poNoAlloc: !poNeedsAlloc(o) } : v;
  }), [rawRows, secMap, headSeen, lineSeen, type, allocKg]);
  // Quản trị: giữ "sale phụ trách" trên giá trị riêng tư khớp với đơn (đổi sale / gán sale cho đơn cũ)
  useEffect(() => {
    if (!isAdmin || !secMap.docs?.length || !rawRows.length) return;
    const salesOf = new Map(rawRows.map((o) => [o.id, o.sales || '']));
    const stale = secMap.docs.filter((d) => salesOf.has(d.orderId) && (d.sales || '') !== salesOf.get(d.orderId));
    stale.forEach((d) => updateDoc(doc(db, 'orderSecrets', d._id), { sales: salesOf.get(d.orderId) }).catch(() => {}));
  }, [isAdmin, secMap, rawRows]);
  // Trạng thái lọc: nhớ theo người dùng, từng loại đơn (mở từ link tìm 1 đơn thì tạm xem mọi trạng thái)
  const [savedStatus, setSavedStatus] = usePref(`orderListStatus:${type}`, 'opening');
  const [tmpStatus, setTmpStatus] = useState(initialQ ? '' : null);
  // Chọn được nhiều trạng thái (mảng); bản lưu cũ là 1 giá trị chuỗi
  const status0 = tmpStatus ?? savedStatus;
  const statuses = Array.isArray(status0) ? status0 : status0 ? [status0] : [];
  const setStatus = (v) => { setTmpStatus(null); setSavedStatus(Array.isArray(v) ? v : v ? [v] : []); };
  const statusLabel = (s) => (s === 'opening' ? 'Đang mở' : s.startsWith('st:') ? PO_STAGE[s.slice(3)]?.label : ORDER_STATUS[s]?.label || s);
  // Chọn nhiều kho / công ty (đơn có ít nhất 1 dòng thuộc kho đang chọn)
  const scope = useOpScope();
  const { co } = scope;
  const [q, setQ] = useState(initialQ);
  const [open, setOpen] = useState(null);
  const [edit, setEdit] = useState(null); // null | 'new' | order
  const [made, setMade] = useState(''); // số đơn vừa lập (báo nếu bộ lọc đang ẩn)
  const navigate = useNavigate();
  const [msg, setMsg] = useState('');
  // Mở thẳng form lập đơn mới từ menu / thanh yêu thích (?new=1)
  useEffect(() => { if (startNew && canManage) setEdit('new'); }, [startNew]); // eslint-disable-line react-hooks/exhaustive-deps
  // PO mượn của khách (POM) đã nhập kho mà chưa có / chưa khớp SO trả (vd. thủ kho nhập kho, không được lập SO): người quản lý đơn mở danh sách PO thì app tự lập / cập nhật
  const borrowTried = useRef(new Set());
  useEffect(() => {
    if (type !== 'PO' || !canManage) return;
    for (const o of rawRows) {
      const k = `${o.id}|${o.updatedAt}`;
      if (!borrowNeedsSync(o) || borrowTried.current.has(k)) continue;
      borrowTried.current.add(k);
      afterBorrowMove(o.id, { email, name: userName });
    }
  }, [type, canManage, rawRows]); // eslint-disable-line react-hooks/exhaustive-deps
  // Mở thẳng form sửa 1 đơn (?edit=PO000123), vd. PO mượn vừa chuyển thành mua lại (POK) để nhập giá
  const editDone = useRef('');
  useEffect(() => {
    if (!editId || editDone.current === editId || !canManage) return;
    const o = rows.find((x) => x.id === editId);
    // editKind (vd. POK sau Complete SO trả hàng mượn): chờ danh sách nhận bản đơn đã đổi loại, tránh mở form với dữ liệu cũ
    if (o && (!editKind || o.orderKind === editKind)) { editDone.current = editId; setEdit(o); }
  }, [editId, editKind, rows, canManage]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = vnDate();
  // PO: 3 báo cáo nhanh (thanh toán / hàng về / chưa khai), bấm ô → lọc đúng các đơn của ô (bỏ qua bộ lọc trạng thái)
  const money = useOrderMoney(type);
  const [rep, setRep] = useState('');
  const repDefs = useMemo(() => (type === 'PO' ? poReportDefs(today) : []), [type, today]);
  const repDef = repDefs.find((d) => d.key === rep);
  const [repOpen, setRepOpen] = usePref('po-reps-open', true);
  // ⏰ Cont quá hạn / sắp hết hạn lưu bãi – lưu cont (theo kế hoạch phân bổ), chỉ tab PO
  const allocRows = useCollection(type === 'PO' ? 'allocations' : '').rows;
  const ordMap = useMemo(() => new Map(rows.map((o) => [o.id, o])), [rows]);
  const contDue = useMemo(() => (type === 'PO' ? contDeadlines(allocRows, ordMap, today) : null), [type, allocRows, ordMap, today]);
  // Tiền hàng cả đơn (VNĐ, đơn USD nhân tỷ giá)
  const orderMoney = (o) => (o.lines || []).reduce((s, l) => s + money.lineMoney(l, o).full, 0);

  // Tìm kiếm nâng cao: nhiều điều kiện tự thêm trên trường của đơn và của dòng hàng (nhớ theo loại đơn)
  const [adv, setAdv] = usePref(`filter:orders:${type}`, EMPTY_FILTER);
  const [advOpen, setAdvOpen] = usePref(`filter-open:orders:${type}`, false);
  const advFields = useMemo(() => {
    const seen = new Set();
    // PO: trường sheet MUA ẩn trên form (nhập ở Dạng bảng) vẫn tìm được: Hạn thanh toán, Số tờ khai, Số LC…
    const keep = (f) => (f.key && !seen.has(f.key) && (!f.hidden || f.grid) ? (seen.add(f.key), true) : false);
    const head = [
      { key: 'id', label: 'Số đơn', type: 'text' },
      { key: 'conts', label: 'Số cont', type: 'text' },
      { key: 'plate', label: 'Số xe', type: 'text' },
      type === 'PO' ? { key: 'poStage', label: 'Trạng thái', type: 'select', options: Object.keys(PO_STAGE), labels: Object.fromEntries(Object.entries(PO_STAGE).map(([k, v]) => [k, v.label])) }
      : { key: 'status', label: 'Trạng thái', type: 'select', options: Object.keys(ORDER_STATUS), labels: Object.fromEntries(Object.entries(ORDER_STATUS).map(([k, v]) => [k, v.label])) },
      { key: 'company', label: 'Công ty', type: 'text' },
      { key: 'date', label: 'Ngày tạo đơn', type: 'date' },
      { key: 'dueDate', label: so ? 'Ngày giao (sớm nhất)' : pl ? 'ETA (sớm nhất)' : 'Ngày chuyển (sớm nhất)', type: 'date' },
      ...(sto ? [] : [{ key: 'partyCode', label: `Mã ${meta.partyLabel}`, type: 'text' }, { key: 'partyName', label: `Tên ${meta.partyLabel}`, type: 'text' }, { key: 'sales', label: 'Sale phụ trách', type: 'text' }]),
      { key: 'refNo', label: type === 'PO' ? 'Số CT' : 'Số Ecount', type: 'text' },
      { key: 'note', label: 'Ghi chú đơn', type: 'text' },
      { key: 'createdBy', label: 'Người lập', type: 'text' },
      ...(type === 'PO' ? [{ key: 'amountVnd', label: 'Tiền hàng (VNĐ)', type: 'number' }, { key: 'payDays', label: 'Số ngày đến hạn thanh toán', type: 'number' }] : []),
      ...headSeen.filter((f) => f.type !== 'formula' || f.resultType),
    ].filter(keep);
    const line = [
      { key: 'item', label: 'Mã hàng', type: 'text' },
      { key: 'itemName', label: 'Tên hàng', type: 'text' },
      ...(sto ? [{ key: 'fromWh', label: 'Kho xuất', type: 'text' }, { key: 'toWh', label: 'Kho nhập', type: 'text' }] : [{ key: 'wh', label: so ? 'Kho xuất' : 'Kho nhập', type: 'text' }]),
      ...(so ? [{ key: 'shipCode', label: 'Mã giao', type: 'text' }] : []),
      { key: 'goodsStatus', label: 'TTHH', type: 'text' },
      { key: 'qtyKg', label: 'Số lượng đặt (kg)', type: 'number' },
      { key: 'doneKg', label: `${meta.done} (kg)`, type: 'number' },
      { key: 'left', label: `${meta.left} (kg)`, type: 'number' },
      { key: 'note', label: 'Ghi chú dòng', type: 'text' },
      ...lineSeen,
    ].filter((f) => f.key && (!f.hidden || f.grid)).map((f) => ({ ...f, key: `l_${f.key}`, label: `${f.label} (dòng hàng)` })).filter(keep);
    return [...head, ...line];
  }, [headSeen, lineSeen, sto, so, pl, meta, type]);
  const advN = activeConds(adv);
  // Chữ để ô tìm nhanh so: thông tin chung của đơn + từng dòng hàng (mã hàng, số cont…)
  const headText = (o) => [o.id, o.refNo, o.partyCode, o.partyName, o.fromWarehouse, o.toWarehouse, o.shipCode, o.transport?.contNo, o.transport?.plate, o.contNo];
  const lineText = (l) => [l.item, l.itemName, l.warehouse, l.fromWarehouse, l.toWarehouse, l.shipCode, l.contNo, l.container];
  // Đơn + giá trị từng dòng hàng (mảng) để so điều kiện
  const withLines = (o) => {
    const x = { ...o, orderKind: kindOf(o), conts: orderConts(o), plate: o.transport?.plate || '' };
    if (type === 'PO') {
      x.amountVnd = Math.round(orderMoney(o));
      x.payDays = o.paymentDue ? Math.round((new Date(`${o.paymentDue}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000) : '';
    }
    advFields.forEach((f) => {
      if (!f.key.startsWith('l_')) return;
      const k = f.key.slice(2);
      x[f.key] = (o.lines || []).map((l) => (k === 'wh' ? lineWh(o, l) : k === 'fromWh' ? lineFrom(o, l) : k === 'toWh' ? lineTo(o, l) : k === 'shipCode' ? lineShip(o, l) : k === 'left' ? leftKg(l) : k === 'doneKg' ? Number(l.doneKg) || 0 : l[k]));
    });
    return x;
  };

  // Đơn người dùng được xem (theo kho được giao), trước khi áp bộ lọc trên trang
  const mine = useMemo(() => rows.filter((o) => (o.lines || []).some((l) => [lineWh(o, l, 'out'), lineWh(o, l, 'in')].some((w) => !w || inMyWarehouses(w)))), [rows, inMyWarehouses]);
  // Đơn trong phạm vi công ty / kho đang chọn (chưa lọc trạng thái): số liệu các ô báo cáo PO tính trên đây
  const inScope = useMemo(() => mine
    .filter((o) => scope.inCo(o.company))
    .filter((o) => !scope.whs.length || (o.lines || []).some((l) => [lineWh(o, l, 'out'), lineWh(o, l, 'in')].some((w) => w && scope.inWh(w)))), [mine, scope]);
  const repTotals = useMemo(() => (repDefs.length ? poReportTotals(inScope, repDefs, money.lineMoney) : {}), [inScope, repDefs, money.lineMoney]);
  const list = useMemo(() => {
    const f = norm(q);
    const base = inScope
      .filter((o) => (repDef ? repDef.match(o) : !statuses.length || statuses.some((status) => (status === 'opening' ? (o.poStage && !o.poNoAlloc ? !['full', 'cancelled'].includes(o.poStage) : OPEN_STATUSES.includes(o.status)) : (status.startsWith('st:') ? o.poStage === status.slice(3) : o.status === status)))))
      .filter((o) => !f || norm([...headText(o), ...(o.lines || []).flatMap(lineText)].join(' ')).includes(f))
      .sort((a, b) => String((repDef ? a[repDef.sortKey] : a.dueDate) || '9999').localeCompare(String((repDef ? b[repDef.sortKey] : b.dueDate) || '9999')) || String(b.createdAt).localeCompare(String(a.createdAt)));
    if (!advN) return base;
    const ok = new Set(applyFilter(base.map(withLines), advFields, adv).map((o) => o.id));
    return base.filter((o) => ok.has(o.id));
  }, [inScope, status0, q, sto, co, scope, adv, advN, advFields, repDef]); // eslint-disable-line react-hooks/exhaustive-deps
  const sum = list.reduce((s, o) => { const x = orderTotals(o); return { qty: s.qty + x.qty, done: s.done + x.done, transit: s.transit + x.transit, left: s.left + (OPEN_STATUSES.includes(o.status) ? x.left : 0) }; }, { qty: 0, done: 0, left: 0, transit: 0 });
  const late = list.filter((o) => OPEN_STATUSES.includes(o.status) && o.dueDate && o.dueDate < today);
  const current = open && rows.find((o) => o.id === open);
  // Đơn bị bộ lọc ẩn (kho / công ty / trạng thái / tìm kiếm / lọc nâng cao): báo và cho hiện lại tất cả
  const hiddenN = mine.length - list.length;
  const justMade = made && mine.some((o) => o.id === made) && !list.some((o) => o.id === made);
  const showAll = () => { setRep(''); scope.setWhs([]); scope.setCos([]); setStatus(''); setQ(''); setAdv(EMPTY_FILTER); tools.setColFilters({}); };
  // Cột danh sách đơn: mỗi người dùng tự chọn cột muốn xem (⚙ Cột hiển thị)
  // Cột thêm lưu riêng danh sách đã bật (người dùng đã lưu cột ẩn từ trước vẫn thấy cột mới ở trạng thái ẩn)
  const [shownExtra, setShownExtra] = usePref(`orderListExtra:${type}`, []);
  // Tên đơn vị vận tải: chỉ nghe danh mục khi đã bật cột (tiết kiệm lượt đọc)
  const carrierRows = useCollection(type !== 'PO' && shownExtra.includes('carrier') ? 'carriers' : '').rows;
  const carrierName = useMemo(() => new Map(carrierRows.map((c) => [c.code || c._id, c.name || c.code])), [carrierRows]);
  const uniqText = (o, f) => [...new Set((o.lines || []).map((l) => f(o, l)).filter(Boolean))].join(', ');
  const cols = [
    { key: 'id', label: 'Số đơn', locked: true, cls: 'mono nowrap', render: (o) => <>{o.id}{o.direct ? <span className="badge" title="Lập tự động khi nhập kho trực tiếp" style={{ marginLeft: 4 }}>trực tiếp</span> : null}{o.fromPo ? <span className="badge" title={`Tự lập từ ${o.fromPo} (file MUA)`} style={{ marginLeft: 4 }}>từ {o.fromPo}</span> : null}</> },
    { key: 'company', label: 'Công ty', render: (o) => <CompanyBadge code={o.company} /> },
    { key: 'refNo', label: type === 'PO' ? 'Số CT' : 'Số Ecount', cls: 'mono', render: (o) => o.refNo, hideDefault: true },
    { key: 'date', label: 'Ngày tạo đơn', cls: 'nowrap', date: true, render: (o) => fmtDate(o.date) },
    { key: 'conts', ...(type === 'PO' ? {} : { extra: true }), label: 'Số cont', cls: 'mono small', sortVal: (o) => orderConts(o).join(', '), render: (o) => orderConts(o).join(', ') },
    ...(sto ? [] : [{ key: 'party', label: meta.partyLabel, cls: 'nowrap', sortVal: (o) => partyText(o), render: (o) => partyText(o) }, { key: 'sales', label: 'Sale phụ trách', cls: 'small', render: (o) => o.sales || '' }]),
    ...customHead.map((f) => ({ key: f.key, label: f.label, num: NUMERIC.includes(f.type), date: f.type === 'date', sortVal: (o) => (f.key === 'orderKind' ? kindOf(o) : o[f.key]), render: (o) => displayValue(f, f.key === 'orderKind' ? kindOf(o) : o[f.key], false, moneyUnit(f, o, fxLists)) })),
    ...(sto ? [{ key: 'from', label: 'Kho xuất', sortVal: (o) => whFullNames(uniqText(o, lineFrom)), excel: (o) => whFullNames(uniqText(o, lineFrom)), render: (o) => <WhBadge codes={uniqText(o, lineFrom)} /> }, { key: 'to', label: 'Kho nhập', sortVal: (o) => whFullNames(uniqText(o, lineTo)), excel: (o) => whFullNames(uniqText(o, lineTo)), render: (o) => <WhBadge codes={uniqText(o, lineTo)} /> }]
      : [{ key: 'warehouse', label: so ? 'Kho xuất' : 'Kho nhập', sortVal: (o) => whFullNames(uniqText(o, lineWh)), excel: (o) => whFullNames(uniqText(o, lineWh)), render: (o) => <WhBadge codes={uniqText(o, lineWh)} /> }]),
    ...(so ? [{ key: 'ship', label: 'Mã giao', sortVal: (o) => uniqText(o, lineShip), render: (o) => uniqText(o, lineShip) }] : []),
    { key: 'items', label: 'Mã hàng', sortVal: (o) => [...new Set(o.lines.map((l) => l.item))], render: (o) => [...new Set(o.lines.map((l) => l.item))].join(', ') },
    { key: 'itemNames', label: 'Tên hàng', sortVal: (o) => [...new Set(o.lines.map((l) => l.itemName).filter(Boolean))].join(', '), render: (o) => [...new Set(o.lines.map((l) => l.itemName).filter(Boolean))].join(', ') },
    { key: 'qty', label: 'Đặt (kg)', num: true, sortVal: (o) => orderTotals(o).qty, render: (o, c) => t(c.x.qty) },
    { key: 'done', label: meta.done, num: true, sortVal: (o) => orderTotals(o).done, render: (o, c) => t(c.x.done) },
    ...(sto ? [{ key: 'transit', label: meta.transit, num: true, sortVal: (o) => orderTotals(o).transit, render: (o, c) => t(c.x.transit) }] : []),
    { key: 'left', label: meta.left, num: true, sortVal: (o) => (OPEN_STATUSES.includes(o.status) ? orderTotals(o).left : 0), render: (o, c) => <b>{OPEN_STATUSES.includes(o.status) ? t(c.x.left) : '–'}</b> },
    { key: 'progress', label: 'Tiến độ (%)', num: true, sortVal: (o) => { const x = orderTotals(o); return x.qty ? Math.round((x.done / x.qty) * 1000) / 10 : 0; }, render: (o) => <div style={{ width: 130 }}><Progress o={o} /></div> },
    { key: 'due', label: so ? 'Ngày giao (sớm nhất)' : pl ? 'ETA (sớm nhất)' : 'Ngày chuyển (sớm nhất)', cls: 'nowrap', date: true, sortVal: (o) => o.dueDate || '', style: (o, c) => (c.isLate ? { color: 'var(--red)', fontWeight: 600 } : undefined), render: (o, c) => <>{fmtDate(o.dueDate)}{c.isLate ? ' ⚠' : ''}</> },
    // PO: cột cho 3 báo cáo nhanh (Hạn thanh toán, Số tờ khai, Tiền hàng VNĐ)
    ...(type === 'PO' ? [
      { key: 'paymentDue', label: 'Hạn thanh toán', cls: 'nowrap', date: true, sortVal: (o) => o.paymentDue || '',
        style: (o) => (o.paymentDue && o.paymentDue < today && o.lcStatus !== 'Đã thanh toán' && o.status !== 'cancelled' ? { color: 'var(--red)', fontWeight: 600 } : undefined),
        render: (o) => <>{fmtDate(o.paymentDue)}{o.lcStatus === 'Đã thanh toán' ? <span className="badge green" style={{ marginLeft: 4 }}>đã TT</span> : null}</> },
      { key: 'customsNo', label: 'Số tờ khai', cls: 'mono nowrap', sortVal: (o) => o.customsNo || '', render: (o) => o.customsNo || (o.importKind === 'Nội địa' ? '' : <span className="small" style={{ color: 'var(--red)' }}>chưa khai</span>) },
      { key: 'amount', label: 'Tiền hàng (VNĐ)', num: true, sortVal: (o) => orderMoney(o), excel: (o) => Math.round(orderMoney(o)), render: (o) => fmtNum(orderMoney(o), 0) },
    ] : []),
    { key: 'status', label: 'Trạng thái', locked: true, sortVal: (o) => (o.poStage ? Object.keys(PO_STAGE).indexOf(o.poStage) : ORDER_STATUS[o.status]?.label || o.status), render: (o) => (o.poStage ? <PoStageBadge stage={o.poStage} /> : <OrderStatus status={o.status} />) },
    // Cột thêm: mặc định ẩn, người dùng tự bật trong ⚙ Cột hiển thị
    ...(type === 'PO' ? [] : [{ key: 'carrier', extra: true, label: 'Đơn vị vận tải', sortVal: (o) => uniqText(o, (_, l) => l.carrier || ''), render: (o) => (uniqText(o, (_, l) => l.carrier || '') ? <span className="mono" title={uniqText(o, (_, l) => (l.carrier ? carrierName.get(l.carrier) || '' : ''))}>{uniqText(o, (_, l) => l.carrier || '')}</span> : <span className="small">–</span>) }]),
    // Trường tự thêm ở dòng hàng (kể cả công thức như Thành tiền, trường riêng tư mình được xem): mỗi dòng một giá trị
    ...customLine.map((f) => ({ key: `l_${f.key}`, extra: true, label: f.label, cls: 'nowrap', num: NUMERIC.includes(f.type) || (f.type === 'formula' && f.resultType !== 'text'),
      sortVal: (o) => (o.lines || []).map((l) => l[f.key]).filter((v) => v !== '' && v != null), render: (o) => lineValues(o, f, moneyUnit(f, o, fxLists)) })),
    { key: 'plate', extra: true, label: 'Số xe', cls: 'nowrap', sortVal: (o) => o.transport?.plate || '', render: (o) => (o.transport?.plate ? <span className="plate">{o.transport.plate}</span> : '') },
    { key: 'goodsStatus', extra: true, label: 'TTHH', sortVal: (o) => uniqText(o, (_, l) => l.goodsStatus), render: (o) => uniqText(o, (_, l) => l.goodsStatus) },
    { key: 'lineNote', extra: true, label: 'Ghi chú dòng', cls: 'small', sortVal: (o) => uniqText(o, (_, l) => l.note), render: (o) => uniqText(o, (_, l) => l.note) },
    { key: 'note', extra: true, label: 'Ghi chú đơn', cls: 'small', render: (o) => o.note || '' },
    { key: 'createdBy', extra: true, label: 'Người lập', cls: 'small', sortVal: (o) => o.createdByName || o.createdBy || '', render: (o) => o.createdByName || o.createdBy || '' },
    { key: 'updatedAt', extra: true, label: 'Sửa lần cuối', cls: 'small nowrap', sortVal: (o) => String(o.updatedAt || ''), render: (o) => (o.updatedAt ? fmtTime(o.updatedAt) : '') },
  ];
  const [hiddenBase, setHiddenBase] = usePref(`orderListHidden:${type}`, cols.filter((c) => c.hideDefault).map((c) => c.key));
  const extraKeys = cols.filter((c) => c.extra).map((c) => c.key);
  const hidden = [...hiddenBase.filter((k) => !extraKeys.includes(k)), ...extraKeys.filter((k) => !shownExtra.includes(k))];
  const setHidden = (h) => { setHiddenBase(h.filter((k) => !extraKeys.includes(k))); setShownExtra(extraKeys.filter((k) => !h.includes(k))); };
  // Thứ tự cột: mỗi người tự kéo thả (tiêu đề bảng hoặc trong ⚙ Cột hiển thị)
  const [colOrder, setColOrder] = usePref(`orderListOrder:${type}`, []);
  // Cột Ngày tạo đơn (LE 2026-12-06): bật lại 1 lần nếu người dùng đã ẩn từ trước
  const [dateOn, setDateOn] = usePref(`orderListDateOn:${type}`, false);
  useEffect(() => {
    if (dateOn) return;
    if (hiddenBase.includes('date')) setHiddenBase(hiddenBase.filter((k) => k !== 'date'));
    setDateOn(true);
  }, [dateOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cột Số cont của PO (LE 07/12/2026): người đã lưu thứ tự cột thì chèn 1 lần ngay sau Ngày tạo đơn, bỏ ẩn nếu có
  const [contOn, setContOn] = usePref(`orderListContOn:${type}`, false);
  useEffect(() => {
    if (contOn || type !== 'PO') return;
    if (hiddenBase.includes('conts')) setHiddenBase(hiddenBase.filter((k) => k !== 'conts'));
    if (colOrder?.length && !colOrder.includes('conts')) { const o = [...colOrder]; o.splice(o.includes('date') ? o.indexOf('date') + 1 : 1, 0, 'conts'); setColOrder(o); }
    setContOn(true);
  }, [contOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const orderedCols = orderCols(cols, colOrder);
  const colKeys = orderedCols.map((c) => c.key);
  const shownCols = orderedCols.filter((c) => c.locked || !hidden.includes(c.key));
  // Sắp xếp nhiều cấp + lọc kiểu Excel từng cột (riêng từng người, từng loại đơn)
  const tools = useTableTools(`orders:${type}`, cols, list);
  const view = tools.rows;
  // PO: xem dạng danh sách (mỗi đơn 1 dòng) hoặc Dạng bảng nhập kiểu sheet MUA (mỗi dòng hàng 1 dòng, sửa thẳng từng ô)
  const [viewMode, setViewMode] = usePref(`orderView:${type}`, 'list');
  const grid = type === 'PO' && viewMode === 'grid';
  // Dạng bảng nhập (mỗi dòng hàng 1 dòng): ô tìm / tìm kiếm nâng cao theo dòng hàng chỉ giữ các dòng khớp
  // (VD tìm 1 số cont → chỉ hiện dòng của cont đó, không hiện cả PO). Khớp ở thông tin chung của đơn thì hiện mọi dòng.
  const lineAdv = advN > 0 && [...Object.entries(adv.form || {}).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length)).map(([k]) => k), ...(adv.conds || []).map((c) => c.field)]
    .some((k) => k && (k.startsWith('l_') || k === 'conts'));
  const lineMatch = useMemo(() => {
    const f = norm(q);
    if (!grid || (!f && !lineAdv)) return null;
    return (o, l) => {
      if (f && !norm(headText(o).join(' ')).includes(f) && !norm(lineText(l).join(' ')).includes(f)) return false;
      if (!lineAdv) return true;
      const own = l.contNo || l.container;
      const x = { ...withLines({ ...o, lines: [l] }), ...(own ? { conts: [own] } : {}) };
      return applyFilter([x], advFields, adv).length > 0;
    };
  }, [grid, q, lineAdv, adv, advFields]); // eslint-disable-line react-hooks/exhaustive-deps

  // Đơn cũ chưa có Sale phụ trách: gán = người lập đơn nếu người đó là kinh doanh
  const users = useCollection(isAdmin && !sto ? 'users' : '').rows;
  const noSales = rawRows.filter((o) => !o.sales && users.some((u) => u.email === o.createdBy && isSaleUser(u)));
  const fillSales = async () => {
    if (!window.confirm(`Gán Sale phụ trách = người lập đơn cho ${noSales.length} đơn chưa có sale?`)) return;
    const at = new Date().toISOString();
    try {
      for (const o of noSales) await updateDoc(doc(db, 'orders', o.id), { sales: o.createdBy, updatedAt: at, updatedBy: email });
      setMsg(`Đã gán sale cho ${noSales.length} đơn.`);
    } catch (e) { setMsg(`Không gán được: ${e.message}`); }
  };

  const exportExcel = () => {
    const out = [];
    view.forEach((o) => o.lines.forEach((l) => out.push({
      'Số đơn': o.id, 'Công ty': o.company || '', 'Ngày đơn': o.date,
      ...(sto ? { 'Kho xuất': lineFrom(o, l), 'Kho nhập': lineTo(o, l) } : { [`Mã ${meta.partyLabel}`]: o.partyCode, [`Tên ${meta.partyLabel}`]: o.partyName, 'Sale phụ trách': o.sales || '' }),
      ...Object.fromEntries(customHead.map((f) => [f.label, displayValue(f, o[f.key], true)])),
      ...(type === 'PO' ? { 'Hạn thanh toán': o.paymentDue || '', 'Số tờ khai': o.customsNo || '', 'Tiền hàng dòng (VNĐ)': Math.round(money.lineMoney(l, o).full) } : {}),
      ...(so ? { 'Mã giao hàng': lineShip(o, l) } : {}), TTHH: l.goodsStatus || '', ...(sto ? {} : { Kho: lineWh(o, l) }), [meta.due]: lineDue(o, l),
      ...Object.fromEntries(customLine.map((f) => [f.label, displayValue(f, l[f.key], true)])),
      'Mã hàng': l.item, 'Tên hàng': l.itemName, 'Đặt (kg)': l.qtyKg, [`${meta.done} (kg)`]: l.doneKg || 0,
      ...(sto ? { 'Đang đi đường (kg)': transitKg(l), 'Đã nhận (kg)': l.receivedKg || 0 } : {}),
      [`${meta.left} (kg)`]: OPEN_STATUSES.includes(o.status) ? leftKg(l) : 0, ...(type === 'PO' ? {} : { 'Đơn vị vận tải': l.carrier || '' }), 'Trạng thái': o.poStage ? PO_STAGE[o.poStage]?.label : ORDER_STATUS[o.status]?.label, 'Ghi chú': o.note,
    })));
    exportSheets(`${type}_${today}`, { [meta.label]: out.length ? out : [{ 'Số đơn': '' }] });
  };

  // Bấm 1 ô báo cáo PO: lọc đúng các đơn của ô (bỏ ô tìm nhanh, lọc nâng cao, lọc cột để số đơn khớp với ô)
  const pickRep = (k) => {
    setRep(k);
    if (k) { setQ(''); if (advN) setAdv(EMPTY_FILTER); tools.setColFilters({}); }
  };
  return (
    <div>
      {type === 'PO' && <PoReportCards defs={repDefs} totals={repTotals} active={rep} onPick={pickRep} open={repOpen} setOpen={setRepOpen}
        cont={contDue} onCont={(k) => navigate(`/phan-bo?han=${k}`)} />}
      {repDef && (
        <div className="warn-box" style={{ marginBottom: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>Đang lọc theo báo cáo: <b>{repDef.label}</b> ({repDef.hint}). Bộ lọc trạng thái tạm bỏ qua.</span>
          <button type="button" className="btn sm" onClick={() => setRep('')}>✕ Xóa lọc – hiện tất cả</button>
        </div>
      )}
      {type === 'PO' ? (
        <div className="stats-line">
          <span>Đang hiển thị <b>{list.length}</b> đơn</span>
          <span>Tổng đặt <b>{t(sum.qty)}</b> kg {tn(sum.qty)}</span>
          <span className="green">{meta.done} <b>{t(sum.done)}</b> kg</span>
          <span className="amber">{meta.left} <b>{t(sum.left)}</b> kg {tn(sum.left)}</span>
          <span className="red">Quá ngày hàng về <b>{late.length}</b> đơn</span>
          <Link to="/bao-cao/po-chua-nhap" style={{ marginLeft: 'auto' }}>📦 Báo cáo Hàng chưa về ›</Link>
        </div>
      ) : <div className="stats">
        <div className="stat"><div className="stat-label">Số đơn đang hiển thị</div><div className="stat-value">{list.length}</div></div>
        <div className="stat"><div className="stat-label">Tổng đặt</div><div className="stat-value">{t(sum.qty)} kg</div><div className="stat-sub">{tn(sum.qty)}</div></div>
        <div className="stat green"><div className="stat-label">{meta.done}</div><div className="stat-value">{t(sum.done)} kg</div><div className="stat-sub">{tn(sum.done)}</div></div>
        {sto && <div className="stat"><div className="stat-label">{meta.transit}</div><div className="stat-value">{t(sum.transit)} kg</div><div className="stat-sub">{tn(sum.transit)}</div></div>}
        <div className="stat amber"><div className="stat-label">{meta.left}</div><div className="stat-value">{t(sum.left)} kg</div><div className="stat-sub">{tn(sum.left)}</div></div>
        <div className="stat red"><div className="stat-label">{type === 'SO' ? 'Quá hạn giao' : type === 'PO' ? 'Quá ngày hàng về' : 'Quá ngày chuyển'}</div><div className="stat-value">{late.length} đơn</div></div>
      </div>}
      <div className="filters">
        <ScopeFilters scope={scope} noLoc />
        <MultiPick value={statuses} onChange={setStatus} allLabel="Tất cả trạng thái" unit="trạng thái" style={{ minWidth: 190 }}
          opts={[{ value: 'opening', label: 'Đang mở (chưa xong)', short: 'Đang mở' },
            ...(type === 'PO' ? Object.entries(PO_STAGE).map(([k, s]) => ({ value: `st:${k}`, label: s.label }))
              : Object.entries(ORDER_STATUS).map(([k, s]) => ({ value: k, label: s.label })))]} />
        <input type="search" placeholder={`Tìm số đơn, ${meta.partyLabel.toLowerCase()}, mã hàng, số cont…`} value={q} onChange={(e) => setQ(e.target.value)} />
        <AdvButton open={advOpen} n={advN} onClick={() => setAdvOpen(!advOpen)} />
        {type === 'PO' && (
          <div className="seg" title="Dạng bảng nhập: sửa trực tiếp từng ô như sheet MUA, lưu ngay">
            <button type="button" className={grid ? '' : 'on'} onClick={() => setViewMode('list')}>☰ Danh sách</button>
            <button type="button" className={grid ? 'on' : ''} onClick={() => setViewMode('grid')}>▦ Dạng bảng nhập</button>
          </div>
        )}
        {!advOpen && advN > 0 && <button type="button" className="btn sm ghost" onClick={() => setAdv(EMPTY_FILTER)}>✕ Bỏ lọc nâng cao</button>}
        <div className="actions" style={{ marginLeft: 'auto' }}>
          <SortButton cols={cols} sorts={tools.sorts} setSorts={tools.setSorts} />
          {tools.filtered && <button type="button" className="btn sm ghost" onClick={() => tools.setColFilters({})}>✕ Bỏ lọc cột</button>}
          {!grid && <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.extra ? `➕ ${c.label}` : c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />}
          <ViewPresets pid={`orders:${type}`} snapshot={() => ({ ...tools.snapshot(), hiddenBase, shownExtra, colOrder, adv })}
            restore={(v) => { tools.restore(v); setHiddenBase(v?.hiddenBase || []); setShownExtra(v?.shownExtra || []); setColOrder(v?.colOrder || []); setAdv(v?.adv || EMPTY_FILTER); }} />
          <button className="btn" onClick={exportExcel}>⬇ Excel</button>
          {canManage && !sto && <ImportOrders type={type} existing={rows} onDone={setMsg} />}
          {isAdmin && noSales.length > 0 && <button className="btn" onClick={fillSales} title="Sale chỉ thấy đơn có Sale phụ trách là mình">Gán sale cho {noSales.length} đơn cũ</button>}
          {canManage && type === 'PO' && <MuaImportButton existing={rows} headSeen={headSeen} lineSeen={lineSeen} onDone={setMsg} />}
          {canManage && <button className="btn primary" onClick={() => setEdit('new')}>+ Lập {meta.short}</button>}
        </div>
      </div>
      {msg && <div className="ok-box" style={{ marginBottom: 10 }}>{msg}</div>}
      {advOpen && <DynamicFilterPanel scope={`orders:${type}`} fields={advFields} value={adv} rows={() => mine.map(withLines)} onApply={(v) => { setAdv(v); if (activeConds(v) && statuses.length === 1 && statuses[0] === 'opening') setStatus([]); }} />}
      {tools.popup}
      {type === 'SO' && <ShortBanner co={co} />}
      <ErrorBox error={error} />
      {hiddenN > 0 && !!(justMade || !list.length || scope.cos.length || scope.whs.length) && (
        <div className={justMade ? 'warn-box' : 'small'} style={{ margin: '0 0 8px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {justMade ? <span>Đơn <b>{made}</b> vừa lưu nhưng đang bị bộ lọc ẩn khỏi danh sách ({scope.text()}{statuses.length ? ` · ${statuses.map(statusLabel).join(', ')}` : ''}{q ? ` · tìm "${q}"` : ''}).</span>
            : <span>{hiddenN} đơn đang bị bộ lọc ẩn ({scope.text()}).</span>}
          <button type="button" className="btn sm" onClick={showAll}>Hiện tất cả đơn</button>
        </div>
      )}
      {grid ? (
        <OrderGrid type={type} view={view} allOrders={rows} headSeen={headSeen} lineSeen={lineSeen} fxLists={fxLists} canManage={canManage}
          onOpen={setOpen} onEdit={(o) => setEdit(o)} lineMatch={lineMatch} />
      ) : <div className="table-wrap">
        {!list.length ? <Empty /> : (
          <table>
            <thead><tr><th className="row-act"></th>{shownCols.map((c) => <th key={c.key} className={(c.num ? 'num ' : '') + 'col-drag'} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}<th></th></tr></thead>
            <tbody>
              {!view.length && <tr><td colSpan={shownCols.length + 2}><Empty text="Không có đơn nào khớp điều kiện lọc của cột." /></td></tr>}
              {view.map((o) => {
                const ctx = { x: orderTotals(o), isLate: OPEN_STATUSES.includes(o.status) && o.dueDate && o.dueDate < today };
                return (
                  <tr key={o.id} style={{ opacity: ['closed', 'cancelled'].includes(o.status) ? 0.6 : 1 }}>
                    <td className="row-act"><RowOpen edit={false} onClick={() => setOpen(o.id)} />
                      {canManage && o.status !== 'cancelled' && (!salesOnly || o.type === 'STO' || o.sales === email)
                        && <RowOpen onClick={() => setEdit(o)} title={OPEN_STATUSES.includes(o.status) ? 'Sửa đơn' : 'Sửa đơn đã hoàn tất / đã đóng (ghi lý do, lưu lịch sử)'} />}</td>
                    {shownCols.map((c) => <td key={c.key} className={(c.num ? 'num ' : '') + (c.cls || '')} style={c.style?.(o, ctx)}>{c.render(o, ctx)}</td>)}
                    <td className="nowrap"><MoveButtons o={o} sm pend={pendIn.get(o.id)} wait={waitOut.get(o.id)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>}
      {current && !edit && <OrderDetail o={current} onClose={() => setOpen(null)} onEdit={() => setEdit(current)} />}
      {edit && <SOForm type={type} order={edit === 'new' ? null : edit} onClose={(id) => { if (id && edit === 'new') setMade(id); setEdit(null); if (id) setOpen(id); if (startNew) onNewDone?.(); }} />}
    </div>
  );
}

// Giá trị 1 trường dòng hàng trên danh sách đơn: 1 dòng (hoặc mọi dòng cùng giá trị) → 1 giá trị;
// nhiều dòng → từng dòng kèm mã hàng; công thức ra tiền (vd. Thành tiền) có thêm dòng Cộng (đơn giá thì không cộng)
const NUMERIC = ['number', 'currency', 'percent'];
function lineValues(o, f, unit) {
  const ls = (o.lines || []).filter((l) => l[f.key] !== '' && l[f.key] != null);
  if (!ls.length) return '';
  const vals = ls.map((l) => displayValue(f, l[f.key], false, unit));
  if (new Set(vals).size === 1 && (ls.length === 1 || !isAmount(f))) return vals[0];
  const total = isAmount(f) ? ls.reduce((s, l) => s + (Number(l[f.key]) || 0), 0) : null;
  return (
    <div className="line-vals">
      {ls.map((l, i) => <div key={l.no ?? i}><span className="small">{l.item}:</span> {vals[i]}</div>)}
      {total != null && <div><b>Cộng: {displayValue(f, total, false, unit)}</b></div>}
    </div>
  );
}
const isAmount = (f) => f.type === 'formula' && (f.resultType || 'number') === 'currency';

// ---------------------------------------------------------------------------
function OrderDetail({ o, onClose, onEdit }) {
  const pendIn = usePendingIn();
  const waitOut = useWaitingOut();
  const meta = ORDER_TYPES[o.type];
  const { hasRole, isAdmin, email, name, fieldsOf, seenFieldsOf, salesOnly } = useApp();
  const [assign, setAssign] = useState(false);
  const so = o.type === 'SO';
  const fk = o.type.toLowerCase();
  const headAll = seenFieldsOf(`${fk}Head`, fieldsOf(`${fk}Line`));
  const lineAll = seenFieldsOf(`${fk}Line`, fieldsOf(`${fk}Head`));
  const hv = (f) => (f.key === 'orderKind' ? kindOf(o) : o[f.key]);
  const headCustom = headAll.filter((f) => (f.custom || f.fx || f.listCol) && !f.hidden && hv(f) !== '' && hv(f) != null);
  const lineCustom = lineAll.filter((f) => f.custom && !f.hidden);
  const unitOf = (f) => moneyUnit(f, o, [lineAll, headAll]);
  // Sale chỉ được xem đơn mua / đơn nhập của người khác (để biết hàng sắp về mà chào), sửa được đơn mình phụ trách
  const canManage = canManageOrders(hasRole, o.type) && (!salesOnly || o.type === 'STO' || o.sales === email);
  const sto = o.type === 'STO';
  const [moves, setMoves] = useState([]);
  const [trips, setTrips] = useState([]);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => onSnapshot(query(collection(db, 'movements'), where('orderId', '==', o.id)),
    (s) => setMoves(s.docs.map((d) => d.data()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))), () => setMoves([])), [o.id]);
  useEffect(() => onSnapshot(query(collection(db, 'trips'), where('orderIds', 'array-contains', o.id)),
    (s) => setTrips(s.docs.map((d) => ({ ...d.data(), id: d.id }))), () => setTrips([])), [o.id]);
  const x = orderTotals(o);
  const isOpen = OPEN_STATUSES.includes(o.status);
  const hasRet = (o.lines || []).some((l) => Number(l.returnedKg) > 0);
  const act = async (action) => {
    setErr(''); setBusy(true);
    try { await setOrderState(o.id, action, reason.trim(), { email, name }); setReason(''); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const moveType = meta.moveType;

  return (
    <Modal title={`${meta.label} ${o.id}`} onClose={onClose} wide>
      {canManage && o.status !== 'cancelled' && <button className="btn primary sm" style={{ float: 'right', marginLeft: 8 }} onClick={onEdit}
        title={isOpen ? 'Sửa đơn' : 'Sửa giá, thông tin đơn đã hoàn tất / đã đóng (ghi lý do, lưu lịch sử)'}>✏️ Sửa đơn</button>}
      <p>
        {o.poStage ? <PoStageBadge stage={o.poStage} /> : <OrderStatus status={o.status} />} {o.refNo ? <> · {o.type === 'PO' ? 'Số CT' : 'Số Ecount'} <b className="mono">{o.refNo}</b></> : null} · Ngày {fmtDate(o.date)}
        {' · '}{meta.partyLabel}: <b>{sto ? partyText(o) : `${o.partyCode} ${o.partyName}`}</b>{o.sales ? <> · Sale: <b>{o.sales}</b></> : null}
        {headCustom.map((f) => <span key={f.key}> · {f.label}: <b>{displayValue(f, hv(f), false, unitOf(f))}</b></span>)}
        {Number(o.tolerancePct) ? ` · Dung sai ${o.tolerancePct}%` : ''}
      </p>
      {o.ecount && (o.ecount.slipNo || o.ecount.plate || o.ecount.carrierName) && (
        <p className="small">📷 Lập từ ảnh phiếu Ecount <b className="mono">{o.ecount.slipNo}</b>
          {[o.ecount.carrierName && `ĐVVT ${o.ecount.carrierName}`, o.ecount.plate && `xe ${o.ecount.plate}`, o.ecount.driverName && `tài xế ${o.ecount.driverName}`, o.ecount.idCard && `CCCD ${o.ecount.idCard}`].filter(Boolean).map((x) => ` · ${x}`).join('')}
          {' '}(điền sẵn vào phiếu {o.type === 'SO' ? 'xuất' : 'nhập'} kho)</p>
      )}
      {o.direct && <p className="small">Đơn mua lập tự động khi <b>nhập kho trực tiếp</b> (hàng về không có PO trước).</p>}
      {o.transport && Object.values(o.transport).some(Boolean) && <p className="small">🚚 Vận tải: {[o.transport.contNo && `cont ${o.transport.contNo}`, o.transport.carrierName || o.transport.carrier, o.transport.plate && `xe ${o.transport.plate}`, o.transport.driverName && `tài xế ${o.transport.driverName}`, o.transport.idCard && `CCCD ${o.transport.idCard}`, o.transport.driverPhone && `ĐT ${o.transport.driverPhone}`].filter(Boolean).join(' · ')}</p>}
      {o.note && <p className="small">Ghi chú: {o.note}</p>}
      {o.closeReason && <p className="small">Lý do {o.status === 'cancelled' ? 'hủy' : 'đóng'}: {o.closeReason}</p>}
      <div className="stats">
        <div className="stat"><div className="stat-label">Đặt</div><div className="stat-value">{t(x.qty)} kg</div><div className="stat-sub">{tn(x.qty)}</div></div>
        <div className="stat green"><div className="stat-label">{meta.done}</div><div className="stat-value">{t(x.done)} kg</div><div className="stat-sub">{tn(x.done)}</div></div>
        {sto && <div className="stat"><div className="stat-label">{meta.transit}</div><div className="stat-value">{t(x.transit)} kg</div><div className="stat-sub">{tn(x.transit)}</div></div>}
        {sto && <div className="stat green"><div className="stat-label">{meta.received}</div><div className="stat-value">{t(x.received)} kg</div><div className="stat-sub">{tn(x.received)}</div></div>}
        <div className="stat amber"><div className="stat-label">{meta.left}</div><div className="stat-value">{isOpen ? t(x.left) : '0'} kg</div>{!isOpen && x.left > 0 && <div className="stat-sub">{t(x.left)} kg không thực hiện ({ORDER_STATUS[o.status].label.toLowerCase()})</div>}</div>
      </div>
      <div className="table-wrap" style={{ marginBottom: 12 }}>
        <table>
          <thead><tr><th>#</th><th>{meta.due}</th>{sto ? <><th>Kho xuất</th><th>Kho nhập</th></> : <th>{so ? 'Kho xuất' : 'Kho nhập'}</th>}<th>Mã hàng</th><th>Tên hàng</th>{so && <th>Mã giao</th>}<th>TTHH</th>{lineCustom.map((f) => <th key={f.key}>{f.label}</th>)}<th className="num">Đặt (kg)</th><th className="num">{meta.done}</th>{hasRet && <th className="num">{o.type === 'PO' ? 'Đã trả NCC' : 'Khách trả về'}</th>}
            {sto && <><th className="num">{meta.transit}</th><th className="num">{meta.received}</th></>}<th className="num">{meta.left}</th>{o.type !== 'PO' && <th>Vận tải</th>}<th>Ghi chú</th></tr></thead>
          <tbody>{o.lines.map((l) => (
            <tr key={l.no}><td>{l.no}</td><td className="nowrap">{fmtDate(lineDue(o, l))}</td>{sto ? <><td><WhBadge code={lineFrom(o, l)} /></td><td><WhBadge code={lineTo(o, l)} /></td></> : <td><WhBadge code={lineWh(o, l)} empty="Kho nào cũng được" /></td>}<td>{l.item}</td><td>{l.itemName}</td>
              {so && <td>{lineShip(o, l)}</td>}<td>{l.goodsStatus || (so ? 'KTC/DGC' : '')}</td>{lineCustom.map((f) => <td key={f.key}>{displayValue(f, l[f.key], false, unitOf(f))}</td>)}<td className="num">{t(l.qtyKg)}</td><td className="num">{t(l.doneKg)}</td>{hasRet && <td className="num">{t(l.returnedKg)}</td>}
              {sto && <><td className="num">{t(transitKg(l))}</td><td className="num">{t(l.receivedKg)}</td></>}
              <td className="num"><b>{isOpen ? t(leftKg(l)) : '–'}</b>{pendIn.get(o.id)?.byLine?.[l.no] ? <div className="small" style={{ color: 'var(--amber)' }}>đã lập phiếu chờ nhận {t(pendIn.get(o.id).byLine[l.no])}</div> : null}
                {isOpen && waitOut.get(o.id)?.byLine?.[l.no] ? <div className="small" style={{ color: 'var(--amber)' }}>đã lập phiếu xuất, chờ giải chấp {t(waitOut.get(o.id).byLine[l.no])}</div> : null}</td>{o.type !== 'PO' && <td>{l.carrier || <span className="small">–</span>}</td>}<td className="small">{l.note}</td></tr>
          ))}</tbody>
        </table>
      </div>

      <BorrowBox o={o} canManage={canManage} />
      {o.fromPo && <p className="small">🔁 Lệnh chuyển kho tự lập từ đơn mua <b className="mono">{o.fromPo}</b> (file MUA): hàng đã xuất khỏi kho chung, chờ Kho Đức Hòa nhập.</p>}
      {o.type === 'PO' && !o.direct && <PoAllocations o={o} />}
      <div className="form-actions" style={{ justifyContent: 'flex-start', marginBottom: 8 }}><MoveButtons o={o} pend={pendIn.get(o.id)} wait={waitOut.get(o.id)} />
        <DrtButton so={o} />
        <RtvButton po={o} />
        {hasRole('ke_toan') && o.type !== 'PO' && isOpen && <button type="button" className="btn" onClick={() => setAssign(true)}>🚛 Giao đơn vị vận tải</button>}</div>
      {assign && <AssignCarrier o={o} onClose={() => setAssign(false)} />}
      <div className="section-head">Phiếu {sto || hasRet ? 'xuất / nhập kho' : MOVE_TYPES[moveType].label.toLowerCase()} theo đơn ({moves.length})</div>
      {!moves.length ? <Empty text={`Chưa có phiếu ${sto ? 'xuất / nhập kho' : MOVE_TYPES[moveType].label.toLowerCase()} nào gắn đơn này.`} /> : (
        <table style={{ marginBottom: 12 }}><tbody>
          {moves.map((m) => (
            <tr key={m.id} style={{ opacity: m.status === 'cancelled' ? 0.5 : 1 }}>
              <td className="mono"><Link to={`/kho/phieu/${m.id}/in`} target="_blank">{m.id}</Link></td><td>{MOVE_TYPES[m.type]?.icon} {MOVE_TYPES[m.type]?.label}</td><td>{fmtDate(m.date)}</td><td>Kho {m.warehouse}</td>
              <td className="mono">{m.tripId}</td>
              <td className="num">{t(m.lines.reduce((s, l) => s + Math.abs(Number(l.kg) || 0), 0))} kg</td>
              <td>{m.status === 'cancelled' ? <span className="badge red">Đã hủy</span>
                : m.type === 'in' && printsLabels(m.warehouse) ? <PrintBtn m={m} kind="nhan">🏷️ In nhãn</PrintBtn>
                : m.type === 'out' ? <><PrintBtn m={m} kind="soan">📋 Soạn</PrintBtn> <PrintBtn m={m} kind="px">🖨 Phiếu xuất</PrintBtn></> : ''}</td>
            </tr>
          ))}
        </tbody></table>
      )}
      <div className="section-head">Chuyến xe đăng ký theo đơn ({trips.length})</div>
      {!trips.length ? <Empty text="Chưa có chuyến xe." /> : (
        <table style={{ marginBottom: 12 }}><tbody>
          {trips.map((tr) => (
            <tr key={tr.id}><td className="mono">{tr.id}</td><td><span className="plate">{tr.plate}</span></td><td>{tr.warehouse}</td>
              <td>{fmtDate(tr.arrivalDate)}</td>
              <td className="num">{t(tr.lines.filter((l) => l.orderId === o.id).reduce((s, l) => s + (Number(l.payload) || 0), 0) * 1000)} kg dự kiến</td>
              <td><span className={'badge ' + (STATUS_META[tr.status]?.tone || '')}>{STATUS_META[tr.status]?.label}</span></td></tr>
          ))}
        </tbody></table>
      )}

      <div className="section-head">Lịch sử</div>
      <table><tbody>{(o.history || []).map((hh, i) => <tr key={i}><td className="nowrap">{fmtTime(hh.at)}</td>
        <td>{hh.action}{hh.changes?.length ? <ul className="small" style={{ margin: '2px 0 0', paddingLeft: 18 }}>{hh.changes.map((c, j) => <li key={j}>{c}</li>)}</ul> : null}</td>
        <td className="small">{hh.byName || hh.by}</td></tr>)}</tbody></table>

      <ErrorBox error={err} />
      {canManage && (
        <div className="form-actions" style={{ flexWrap: 'wrap' }}>
          {o.status !== 'cancelled' && <button className="btn" onClick={onEdit} title={isOpen ? '' : 'Sửa giá, thông tin đơn đã hoàn tất / đã đóng (ghi lý do, lưu lịch sử)'}>✏️ Sửa đơn</button>}
          {isOpen && o.type === 'SO' && <Link className="btn primary" to={`/du-kien-xuat?so=${o.id}`}>📝 Lập DO (lệnh giao hàng)</Link>}
          {isOpen && <input placeholder="Lý do đóng / hủy" value={reason} onChange={(e) => setReason(e.target.value)} />}
          {isOpen && <button className="btn" disabled={!reason.trim() || busy} onClick={() => act('close')} title="Không giao/nhận tiếp phần còn lại">Đóng đơn</button>}
          {isOpen && sto && <CompleteShortButton kind="STO" o={o} sm={false} />}
          {isOpen && x.done === 0 && <button className="btn danger" disabled={!reason.trim() || busy} onClick={() => act('cancel')}>Hủy đơn</button>}
          {['closed', 'cancelled'].includes(o.status) && <button className="btn" disabled={busy} onClick={() => act('reopen')}>Mở lại đơn</button>}
        </div>
      )}
    </Modal>
  );
}

// Kế hoạch phân bổ của 1 PO: đã chia bao nhiêu cho khách / kho nào, còn bao nhiêu chưa chia
function PoAllocations({ o }) {
  const [rows, setRows] = useState([]);
  useEffect(() => onSnapshot(query(collection(db, 'allocations'), where('poId', '==', o.id)),
    (s) => setRows(s.docs.map((d) => ({ _id: d.id, ...d.data() })).filter((a) => a.status !== 'cancelled')), () => setRows([])), [o.id]);
  const by = (no) => rows.filter((a) => a.poLine === no);
  const sumKg = (list) => list.reduce((s, a) => s + (Number(a.qtyKg) || 0), 0);
  const dest = (a) => (a.destType === 'customer' ? a.partyName || a.partyCode : a.destType === 'warehouse' ? `Kho ${a.toWarehouse}` : 'chưa chốt');
  return (
    <>
      <div className="section-head">Kế hoạch phân bổ <Link className="btn sm" to="/phan-bo?tab=chua">📋 Mở kế hoạch phân bổ</Link></div>
      <table style={{ marginBottom: 12 }}>
        <thead><tr><th>#</th><th>Mã hàng</th><th className="num">Đặt (kg)</th><th className="num">Đã phân bổ (kg)</th><th className="num">Chưa phân bổ (kg)</th><th>Phân bổ cho</th></tr></thead>
        <tbody>{o.lines.map((l) => {
          const list = by(l.no);
          const groups = {};
          list.forEach((a) => { const k = dest(a); groups[k] = (groups[k] || 0) + (Number(a.qtyKg) || 0); });
          return (
            <tr key={l.no}><td>{l.no}</td><td>{l.item}</td><td className="num">{t(l.qtyKg)}</td><td className="num">{t(sumKg(list))}</td>
              <td className="num"><b>{t(Math.max(0, (Number(l.qtyKg) || 0) - sumKg(list)))}</b></td>
              <td className="small">{Object.entries(groups).map(([k, v]) => `${k}: ${t(v)} kg`).join(' · ') || '–'}</td></tr>
          );
        })}</tbody>
      </table>
    </>
  );
}

// ---------------------------------------------------------------------------
// Nhập đơn từ Excel (xuất từ Ecount): mỗi dòng = 1 mặt hàng, gộp theo Số đơn Ecount
const HEAD = {
  company: ['cong ty', 'ma cong ty', 'cong ty ban', 'cong ty mua'],
  refNo: ['so don ecount', 'so don', 'so chung tu', 'so hop dong'],
  date: ['ngay don', 'ngay', 'ngay chung tu'],
  partyCode: ['ma kh/ncc', 'ma khach hang', 'ma nha cung cap', 'ma doi tac'],
  partyName: ['ten kh/ncc', 'ten khach hang', 'ten nha cung cap', 'ten doi tac'],
  shipCode: ['ma giao hang', 'shipto'],
  warehouse: ['kho', 'ma kho'],
  dueDate: ['han giao/eta', 'han giao', 'eta', 'ngay hang ve', 'ngay giao'],
  item: ['ma hang', 'ma san pham'],
  qtyT: ['so luong (tan)', 'so luong tan', 'tan'],
  qtyKg: ['so luong (kg)', 'kg'],
  tolerancePct: ['dung sai (%)', 'dung sai'],
  note: ['ghi chu'],
  packing: ['kien / xa', 'kien/xa', 'kien xa', 'hinh thuc giao hang', 'hinh thuc giao'],
};
const TEMPLATE = ['Công ty', 'Số đơn Ecount', 'Ngày đơn', 'Mã KH/NCC', 'Tên KH/NCC', 'Mã giao hàng', 'Kho', 'Hạn giao/ETA', 'Mã hàng', 'Số lượng (kg)', 'Dung sai (%)', 'Ghi chú', 'Kiện / Xá'];
// Ghi chú hướng dẫn trên từng cột của file mẫu (song song với TEMPLATE)
const TEMPLATE_NOTES = [
  'Kiểu: Chữ (mã công ty). BẮT BUỘC. Mã trong danh mục Công ty, VD: VAP, PLA, DAM.',
  'Kiểu: Chữ. BẮT BUỘC. Số đơn trên Ecount; các dòng cùng số đơn gộp thành 1 đơn (mỗi dòng 1 mặt hàng). Số đơn đã có trong hệ thống thì bỏ qua. Ví dụ: SO-2611-001',
  'Kiểu: Ngày (dd/mm/yyyy hoặc ô Ngày của Excel). Không bắt buộc, để trống = hôm nay. Ví dụ: 15/11/2026',
  'Kiểu: Chữ. Mã khách hàng (SO) / nhà cung cấp (PO) trong danh mục Khách hàng / NCC. Cần Mã hoặc Tên. Ví dụ: KH000123',
  'Kiểu: Chữ. Không bắt buộc nếu đã có Mã (tự lấy tên theo mã). Ví dụ: Công ty TNHH Nhựa ABC',
  'Kiểu: Chữ. Chỉ dùng cho SO: mã Điểm giao hàng của khách. Không bắt buộc. Ví dụ: KH000123-01',
  'Kiểu: Chữ. Mã kho trong danh mục Kho. Không bắt buộc (chọn sau trên đơn). Ví dụ: KHO-HCM',
  'Kiểu: Ngày (dd/mm/yyyy). SO: hạn giao; PO: ngày hàng về (ETA). Không bắt buộc. Ví dụ: 30/11/2026',
  'Kiểu: Chữ. BẮT BUỘC. Mã hàng phải có trong danh mục Mã hàng (dòng mã chưa có bị bỏ qua). Ví dụ: PP-1102K',
  'Kiểu: Số (kg). BẮT BUỘC, lớn hơn 0. Có thể thay cột này bằng cột "Số lượng (tấn)". Ví dụ: 25,000',
  'Kiểu: Số, phần trăm (5 = 5%). Không bắt buộc, để trống = 0. Ví dụ: 5',
  'Kiểu: Chữ. Không bắt buộc. Ghi chú của đơn.',
  'Kiểu: Danh sách chọn: Kiện (có pallet) hoặc Xá (hàng rời). Không bắt buộc. Cột cũ "Hình thức giao hàng" cũng được nhận. Ví dụ: Kiện',
];

function ImportOrders({ type, existing, onDone }) {
  const { email, name, salesOnly } = useApp();
  const ref = useRef();
  const [busy, setBusy] = useState(false);
  const run = async (file) => {
    setBusy(true);
    const errs = [];
    try {
      const [items, parties] = await Promise.all([getDocs(collection(db, 'items')), getDocs(collection(db, ORDER_TYPES[type].party))]);
      const itemMap = new Map(items.docs.map((d) => [d.data().code, d.data()]));
      const partyMap = new Map(parties.docs.map((d) => [d.data().code, d.data()]));
      const rows = await readFirstSheet(file);
      const heads = (rows[0] || []).map((x) => norm(x));
      const col = (k) => heads.findIndex((x) => HEAD[k].includes(x));
      const c = Object.fromEntries(Object.keys(HEAD).map((k) => [k, col(k)]));
      if (c.refNo < 0 || c.item < 0 || (c.qtyT < 0 && c.qtyKg < 0)) throw new Error('File cần có cột Số đơn Ecount, Mã hàng, Số lượng (kg) hoặc Số lượng (tấn). Bấm "Tải file mẫu".');
      const v = (r, k) => (c[k] >= 0 ? r[c[k]] : '');
      const groups = new Map();
      rows.slice(1).forEach((r, i) => {
        const refNo = String(v(r, 'refNo') ?? '').trim();
        if (!refNo && !String(v(r, 'item') ?? '').trim()) return;
        const no = `Dòng ${i + 2}: `;
        const item = String(v(r, 'item') ?? '').trim();
        const kg = c.qtyKg >= 0 ? toNumber(v(r, 'qtyKg')) || 0 : (toNumber(v(r, 'qtyT')) || 0) * 1000;
        if (!refNo) return errs.push(no + 'thiếu số đơn.');
        if (!itemMap.has(item)) return errs.push(no + `mã hàng "${item}" chưa có trong danh mục.`);
        if (!(kg > 0)) return errs.push(no + 'thiếu số lượng.');
        if (!groups.has(refNo)) {
          const pc = String(v(r, 'partyCode') ?? '').trim();
          groups.set(refNo, {
            type, company: String(v(r, 'company') ?? '').trim().toUpperCase(), refNo, date: toYmd(v(r, 'date')) || vnDate(), partyCode: pc, partyName: String(v(r, 'partyName') || partyMap.get(pc)?.name || '').trim(),
            shipCode: type === 'SO' ? String(v(r, 'shipCode') ?? '').trim() : '', warehouse: String(v(r, 'warehouse') ?? '').trim(),
            dueDate: toYmd(v(r, 'dueDate')), tolerancePct: toNumber(v(r, 'tolerancePct')) || 0, note: String(v(r, 'note') ?? '').trim(), lines: [],
          });
        }
        // SO: kho, mã giao, ngày giao theo từng dòng (1 đơn nhiều kho / nhiều điểm giao)
        groups.get(refNo).lines.push({ item, itemName: itemMap.get(item).name, qtyKg: Math.round(kg * 1000) / 1000, note: '', packing: packOf(v(r, 'packing')),
          ...(type !== 'STO' ? { warehouse: String(v(r, 'warehouse') ?? '').trim(), shipCode: type === 'SO' ? String(v(r, 'shipCode') ?? '').trim() : '', dueDate: toYmd(v(r, 'dueDate')) || '', goodsStatus: '' } : {}) });
      });
      const have = new Set(existing.filter((o) => o.status !== 'cancelled').map((o) => o.refNo));
      let made = 0;
      let skipped = 0;
      for (const g of groups.values()) {
        if (have.has(g.refNo)) { skipped++; continue; }
        if (!g.partyCode && !g.partyName) { errs.push(`Đơn ${g.refNo}: thiếu mã/tên đối tác.`); continue; }
        if (!g.company) { errs.push(`Đơn ${g.refNo}: thiếu công ty.`); continue; }
        if (type !== 'STO') Object.assign(g, summarizeLines(g.lines));
        // SO: mỗi đơn một loại hạt nhựa; sale phụ trách theo khách hàng + loại
        if (type === 'SO') {
          const pts = typesOf(g.lines.map((l) => l.item), itemMap);
          if (pts.length > 1) { errs.push(`Đơn ${g.refNo}: có cả ${pts.join(' và ')}, mỗi SO chỉ một loại hạt nhựa.`); continue; }
          g.sales = (pts.length ? salesFor(partyMap.get(g.partyCode), pts[0]) : '') || (salesOnly ? email : '');
        }
        await createOrder(g, { email, name });
        made++;
      }
      onDone(`Đã tạo ${made} đơn${skipped ? `, bỏ qua ${skipped} đơn đã có (trùng số Ecount)` : ''}.${errs.length ? ` Lỗi: ${errs.slice(0, 8).join(' ')}${errs.length > 8 ? ` … và ${errs.length - 8} lỗi khác` : ''}` : ''}`);
    } catch (e) {
      onDone(`Không nhập được: ${e.message}`);
    }
    setBusy(false);
    ref.current.value = '';
  };
  return (
    <>
      <button className="btn" onClick={() => exportTemplate(`Mau_${type}`, TEMPLATE, TEMPLATE_NOTES)}>Tải file mẫu</button>
      <button className="btn" disabled={busy} onClick={() => ref.current.click()}>{busy ? 'Đang nhập…' : '⬆ Nhập Excel'}</button>
      <input ref={ref} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => e.target.files[0] && run(e.target.files[0])} />
    </>
  );
}

// Admin giao đơn vị vận tải cho từng dòng đơn (SO / STO): đơn vị đó thấy đơn và chia xe
function AssignCarrier({ o: view, onClose }) {
  const o = view._raw || view;
  const { email, name } = useApp();
  const carriers = useCollection('carriers').rows.filter((c) => c.active !== false);
  const navigate = useNavigate();
  // Chưa giao theo dòng thì gợi ý đơn vị vận tải đã điền ở ô "🚚 Vận tải" của form đơn
  const [map, setMap] = useState(() => Object.fromEntries(o.lines.map((l) => [l.no, l.carrier || o.transport?.carrier || ''])));
  const [all, setAll] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (go) => {
    setBusy(true); setErr('');
    const lines = o.lines.map((l) => ({ ...l, carrier: map[l.no] || '' }));
    const at = new Date().toISOString();
    const changed = lines.filter((l, i) => (o.lines[i].carrier || '') !== l.carrier).map((l) => `dòng ${l.no} → ${l.carrier || 'bỏ'}`);
    try {
      await updateDoc(doc(db, 'orders', o.id), { lines, carriers: [...new Set(lines.map((l) => l.carrier).filter(Boolean))], updatedAt: at, updatedBy: email,
        history: [...(o.history || []), { at, by: email, byName: name, action: `Giao vận tải: ${changed.join(', ') || 'không đổi'}` }] });
      onClose();
      if (go) navigate(`/van-tai?tab=cho-giao&q=${encodeURIComponent(o.id)}`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const opts = <>{carriers.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}{c.kind === 'Nội bộ' ? ' (nội bộ)' : ''}</option>)}</>;
  return (
    <Modal title={`Giao đơn vị vận tải · ${o.id}`} onClose={onClose} wide>
      <p className="hint">Chỉ định xong, các dòng này vào <b>Vận chuyển → DO / STO chờ vận tải</b>. Tại đó tick dòng rồi bấm <b>🚚 Gửi vận tải</b> (hoặc chia nhiều xe) thì đơn vị vận tải mới thấy Shipment.</p>
      <div className="filters">Áp cho tất cả dòng:
        <WithAdd cat="carriers" onAdded={(id) => { setAll(id); setMap(Object.fromEntries(o.lines.map((l) => [l.no, id]))); }}><Select value={all} onChange={(e) => { setAll(e.target.value); setMap(Object.fromEntries(o.lines.map((l) => [l.no, e.target.value]))); }}><option value="">-- Chọn --</option>{opts}</Select></WithAdd></div>
      <div className="table-wrap"><table>
        <thead><tr><th>#</th><th>Kho xuất</th><th>Mã hàng</th><th>Giao đến</th><th className="num">Còn lại (kg)</th><th>Đơn vị vận tải</th></tr></thead>
        <tbody>{o.lines.map((l) => (
          <tr key={l.no}><td>{l.no}</td><td><WhBadge code={lineWh(o, l, 'out')} /></td><td>{l.item} {l.itemName}</td><td>{o.type === 'STO' ? `Kho ${lineTo(o, l)}` : lineShip(o, l) || o.partyName}</td>
            <td className="num">{t(leftKg(l))}</td>
            <td><WithAdd cat="carriers" onAdded={(id) => setMap((m) => ({ ...m, [l.no]: id }))}><Select value={map[l.no]} onChange={(e) => setMap((m) => ({ ...m, [l.no]: e.target.value }))}><option value="">-- Chưa giao --</option>{opts}</Select></WithAdd></td></tr>
        ))}</tbody>
      </table></div>
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={onClose}>Thôi</button><button className="btn" disabled={busy} onClick={() => save(false)}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
        <button className="btn primary" disabled={busy} onClick={() => save(true)} title="Lưu rồi mở Vận chuyển → DO / STO chờ vận tải, lọc sẵn đơn này để Gửi vận tải">🚚 Lưu và gửi vận tải</button></div>
    </Modal>
  );
}
