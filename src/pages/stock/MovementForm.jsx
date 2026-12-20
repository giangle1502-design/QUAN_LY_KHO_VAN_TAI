import { PARTY_SEP, autoPartyLoc, autoPartyLocCode, locByParty, locOfParty, partyLocCode, sameItemOnly, noCapacity } from '../../lib/whGroups';
import { allGroups, whGroupsReady, buysInto, buyWhText, companyOfWh, groupByCode, groupOf, locWh, locsOfWh, printsLabels, siblingsOf, whsForCo, whsOfLocWh } from '../../lib/whGroups';
import { vehicleFill } from '../../lib/plates';
import { MV_FORM, blockLocSet, inBlockLoc, kindOf, statusChoices } from '../../catalogs';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import { RETURN_CONDITIONS } from '../../lib/orders';
import { notifySlip } from '../../lib/chat';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FieldPath, collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { applyMovementToOrderPlans, applyMovementToPlan, cutPlanShort, planLeft, OPEN_PLAN } from '../../lib/shipPlans';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useCompanies, useMyWarehouses, useOpCompany, useOpWarehouse, useItemStock, useOrders, usePendingIn, useStock, useStockMulti, useTrips, useWaitingOut } from '../../lib/hooks';
import { CompanyPicker } from '../../components/TripBits';
import OrderLinePick from '../../components/OrderLinePick';
import { orderLineChoices } from '../../lib/orders';
import { IN_SOURCES, OPEN_STATUSES, ORDER_FOR_MOVE, ORDER_TYPES, ambiguousOrderLines, isLegalSO, isReturn, lineFrom, lineShip, lineTo, lineWh, matchOrderLine, openKg, orderInWarehouse, orderWarehouse, stoRoute } from '../../lib/orders';
import { MOVE_TYPES, ageDays, createWaitingOut, estPallets, kgOf, postMovement, suggestPallets } from '../../lib/stock';
import { releaseStatusOfWh } from '../../lib/release';
import { ST, vnDate } from '../../lib/trips';
import { createPlannedTrips } from '../../lib/transport';
import { SHIP_PICKUP, pickupFrom } from '../../lib/dispatch';
import { MVT } from '../../lib/moveCodes';
import { fmtDate, fmtNum, matchQ, normPlate } from '../../lib/utils';
import { usePref } from '../../lib/prefs';
import { ColumnPicker } from '../../components/FormTools';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { useTableTools } from '../../components/TableTools';
import { CloseButton, ErrorBox, Field, Modal, noSel } from '../../components/ui';
import { QuickAdd, WithAdd } from '../../components/FormTools';
import { ItemCode, ItemStockModal } from '../../components/ItemStock';
import PalletChoice from '../../components/PalletChoice';
import { hasPack, withPack } from '../../lib/palletIds';
import { cleanPallets, packingMode, palletError, palletLater, palletManaged } from '../../lib/pallets';
import { OVER_CAP_CONFIRM, OVER_CAP_MSG, capacityCheck, chooseLocationAt, hasCapacity, splitByCapacity, withStockOccupancy, DIFF_ITEM_MSG, otherItemsAt } from '../../lib/capacity';
import Select from '../../components/Select';
import LotListImport from '../../components/LotListImport';
import { LOT_REQ_HINT, lotPickOrder, lotRequired } from '../../lib/lots';
import { HandlingEditor, cleanHandling, handlingSummary } from '../../components/Handling';
import { CO_SHORT_MSG, groupCodes, notifyLegalTransfer } from '../../lib/legalTransfer';
import { MoveViews } from './MoveTable';
import SwapItemModal from './SwapItem';
import { swapDoItem } from '../../lib/itemSwap';

// Thông tin vận tải gắn trên phiếu xuất (SO và STO). Phiếu nhập không cần.
const EMPTY_TRANSPORT = { plate: '', carrier: '', carrierName: '', idCard: '', driverName: '', driverPhone: '' };
// Phiếu nhập: thêm số cont
const IN_TRANSPORT = { ...EMPTY_TRANSPORT, contNo: '' };

const num = (v) => (v === '' || v == null ? 0 : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
export const newLine = () => ({ item: '', lot: '', mfgDate: '', expDate: '', location: '', goodsStatus: 'KTC', pledgee: '', bags: '', pallets: '', kg: '' });
const stockLine = () => ({ stockId: '', bags: '', pallets: '', kg: '', toLocation: '', toStatus: '', toPledgee: '', sign: '+' });

// Gộp nhiều đơn vào 1 phiếu (1 xe đi / về nhiều đơn): chỉ gộp các đơn cùng loại và cùng "khóa gộp"
// Phiếu xuất: SO cùng khách hàng + cùng công ty xuất; STO cùng kho nhận. Phiếu nhập: PO cùng nhà cung cấp + cùng công ty; STO cùng kho đi.
// Khi lưu: mỗi đơn 1 phiếu con (trừ đúng đơn, công nợ), chung 1 mã phiếu gộp (groupId), in chung 1 bộ phiếu
export function mergeKey(o, type, wh) {
  if (!o || !['in', 'out'].includes(type)) return '';
  if (type === 'out' && o.type === 'SO') return `SO|${o.partyCode || ''}|${o.company || ''}`;
  if (type === 'in' && o.type === 'PO' && kindOf(o) !== 'POK') return `PO|${o.partyCode || ''}|${o.company || ''}`;
  if (o.type === 'STO') {
    const here = (l) => !wh || !lineWh(o, l, type) || lineWh(o, l, type) === wh;
    const ends = [...new Set(o.lines.filter(here).map((l) => (type === 'out' ? lineTo(o, l) : lineFrom(o, l))).filter(Boolean))].sort().join(',');
    return `STO|${ends}`;
  }
  return '';
}
export const mergeRule = (type, t) => ({ SO: 'cùng khách hàng, cùng công ty xuất, cùng kho', PO: 'cùng nhà cung cấp, cùng công ty, cùng kho nhập', STO: type === 'out' ? 'cùng kho xuất, cùng kho nhận' : 'cùng kho đi, cùng kho nhận' }[t] || '');

// Ai được lập loại phiếu nào
// Phiếu nhập: quản trị lập là ghi tồn ngay (không chờ thủ kho xác nhận). Thủ kho chỉ định xe vào cửa, xác nhận nhập / xuất xong (Vận tải → Thủ kho điều phối)
export function canMove(hasRole, type, isAdmin) {
  if (type === 'in') return !!isAdmin;
  return type === 'status' ? hasRole('ke_toan') : hasRole('thu_kho');
}

export default function MovementForm() {
  const { type } = useParams();
  const { hasRole, isAdmin } = useApp();
  const [sp] = useSearchParams();
  if (type === 'in' && !isAdmin && hasRole('thu_kho')) return <Navigate to="/kho/nhan-hang" />;
  // Kế toán: lập phiếu xuất chuyển pháp nhân theo DO của SO loại CPN (?plan=)
  const legalAcct = type === 'out' && !!sp.get('plan') && hasRole('ke_toan');
  if (!MOVE_TYPES[type] || !(canMove(hasRole, type, isAdmin) || legalAcct)) return <Navigate to="/kho/ton" />;
  const form = <Form key={[type, sp.get('src'), sp.get('plan'), sp.get('plans'), sp.get('ship')].join('|')} type={type} />;
  // Chuyển vị trí: dạng bảng nhiều vị trí 1 lần (mặc định) hoặc phiếu từng dòng
  return type === 'move' ? <MoveViews form={form} /> : form;
}

function Form({ type }) {
  const meta = MOVE_TYPES[type];
  const { email, name, whTick, hasRole: roleIs } = useApp();
  const [params] = useSearchParams();
  const warehouses = useMyWarehouses();
  // Phiếu xuất: không mặc định kho (không lấy kho đã chọn lần trước) để tránh quên đổi kho mà xuất nhầm;
  // người lập tự chọn, hoặc lấy theo kho ghi trên dòng đơn / DO. Chỉ được thao tác 1 kho thì chọn sẵn kho đó.
  const [opWhMem, setOpWhMem] = useOpWarehouse();
  const [outWh, setOutWh] = useState('');
  // Phiếu xuất 1 xe lấy hàng ở nhiều kho: kho chọn trên từng mã hàng ({ đơn|mã hàng: kho }); kho đầu tiên là kho chính của phiếu
  const [itemWh, setItemWh] = useState({});
  const [rowWh, setRowWh] = useState([]); // kho chọn ở dòng thêm tay (không theo đơn)
  // Kho chung (VD KHODUCHOA = VAPD + PLAD): phiếu xuất chọn kho chung thì lấy tồn ở mọi kho pháp nhân trong kho chung,
  // kho riêng theo dòng tồn đã chọn; dòng tồn khác pháp nhân xuất hóa đơn = chuyển pháp nhân (tự báo kế toán khi lưu)
  const myWhCodes = new Set(warehouses.map((w) => w.code));
  const isGrp = (c) => !!c && !!groupByCode(c);
  const memWhs = (c) => (isGrp(c) ? whsOfLocWh(c).filter((m) => myWhCodes.has(m)) : c ? [c] : []);
  // Kho của đơn thuộc kho chung (có ≥ 2 kho mình thao tác) → dùng kho chung
  const toGrp = (w) => { const g = w && groupOf(w); return g && memWhs(g.code).length > 1 ? g.code : w || ''; };
  const grpOpts = allGroups().filter((g) => memWhs(g.code).length > 0);
  const rawOut = type === 'out' ? [...new Set([outWh, ...Object.values(itemWh), ...rowWh].filter(Boolean))] : [];
  const anyGrp = rawOut.some(isGrp);
  const outCodes = [...new Set(rawOut.flatMap(memWhs))];
  const opWh = type === 'out' ? outCodes[0] || '' : opWhMem;
  const setOpWh = type === 'out' ? setOutWh : setOpWhMem;
  const wh = warehouses.find((w) => w.code === opWh) || (warehouses.length === 1 ? warehouses[0] : null);
  const whCode = wh?.code || '';
  // Tình trạng hàng HTC sau khi giải chấp ở kho này (DGC; cảng: KTC)
  const relTo = releaseStatusOfWh(wh);
  const items = useCollection('items').rows;
  const allLocRows = useCollection('locations').rows;
  const whLocations = locsOfWh(allLocRows, whCode);
  const statusRows = useCollection('goodsStatus').rows;
  const statuses = useMemo(() => statusChoices(statusRows), [statusRows]);
  const pledgees = useCollection('pledgees').rows;
  const suppliers = useCollection('suppliers').rows;
  const soldto = useCollection('soldto').rows;
  const shipto = useCollection('shipto').rows;
  const reasons = useCollection('reasons').rows;
  const one = useStock(type === 'out' ? '__none__' : whCode || '__none__');
  const multi = useStockMulti(outCodes);
  const { rows: stockAll, loading: stockLoading } = type === 'out' ? multi : one;
  // Phiếu xuất chờ giải chấp đã giữ chỗ hàng (chưa trừ tồn): phiếu xuất / chuyển khác chỉ thấy phần còn lại
  const waitOut = useWaitingOut();
  const stock = useMemo(() => (type === 'in' || !waitOut.byStock?.size ? stockAll : stockAll.map((r) => {
    const h = waitOut.byStock.get(r._id);
    return h ? { ...r, kg: r3(num(r.kg) - h.kg), bags: r3(num(r.bags) - h.bags), pallets: r3(num(r.pallets) - h.pallets), heldKg: h.kg } : r;
  }).filter((r) => num(r.kg) > 0.001)), [stockAll, waitOut, type]);
  const { rows: trips } = useTrips([ST.PROCESSING], whCode);
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  // Số pallet đang chứa: lấy theo tồn thực tế nếu cao hơn số ghi trên vị trí (phiếu cũ chỉ ghi kg)
  // Kho thuộc kho chung (VD Đức Hòa = VAPD + PLAD): vị trí dùng chung nên tính cả tồn các kho pháp nhân cùng nhóm
  const sib = useStockMulti(type === 'out' || !whCode ? [] : siblingsOf(whCode));
  const occStock = sib.rows.length || !stockAll.length ? sib.rows : stockAll;
  const locations = useMemo(() => withStockOccupancy(whLocations, occStock, itemMap), [whLocations, occStock, itemMap]);
  const statusMap = useMemo(() => new Map(statuses.map((s) => [s.code, s])), [statuses]);

  // Phiếu xuất theo SO hoặc STO (kho đi), phiếu nhập theo PO hoặc STO (kho đến, hàng đang đi đường)
  const orderTypes = ORDER_FOR_MOVE[type] || [];
  const { rows: allOrders, loading: ordersLoading } = useOrders(orderTypes.length ? '' : '__none__');
  // Phiếu nhập đã lập theo đơn, chờ thủ kho nhận: trừ vào phần còn phải nhập (không lập trùng)
  const pendIn = usePendingIn();
  // Phiếu xuất chờ giải chấp chưa cập nhật đơn: trừ vào phần còn phải xuất (không lập trùng)
  const openK = (o, l, t) => (t === 'in' && !isReturn(o, t) ? Math.max(0, openKg(o, l, t) - (pendIn.get(o.id)?.byLine?.[l.no] || 0))
    : t === 'out' ? Math.max(0, openKg(o, l, t) - (waitOut.get(o.id)?.byLine?.[l.no] || 0)) : openKg(o, l, t));
  const orders = useMemo(() => allOrders.filter((o) => orderTypes.includes(o.type)
    && o.lines.some((l) => openK(o, l, type) > 0)
    && (OPEN_STATUSES.includes(o.status) || (type === 'in' && o.status === 'closed' && o.type === 'STO') || (isReturn(o, type) && ['done', 'closed'].includes(o.status)))), [allOrders, type, pendIn]); // eslint-disable-line react-hooks/exhaustive-deps
  const [opCo, setOpCo] = useOpCompany();
  // Chuyển pháp nhân: phiếu xuất của công ty X được lấy tồn của công ty khác cùng chủ (VAP / PLA / DAM)
  const companies = useCompanies();
  const grp = useMemo(() => groupCodes(companies), [companies]);
  const [crossCo, setCrossCo] = useState(false);
  // Phiếu nhập: nguồn nhập (trực tiếp / theo PO / theo STO / hàng trả về theo SO)
  const [source, setSource] = useState(type === 'in' ? ({ sto: 'STO', so: 'SO', po: 'PO', drt: 'DRT' }[params.get('src')] || 'direct') : '');
  // Hàng thu hồi (nhập trả về theo SO, MVT 651): giao vận tải đi lấy hàng ở khách (điểm nhận = mã giao của khách)
  const [ret, setRet] = useState({ carrier: '', ship: '', date: '', plate: '' });
  // Phiếu xuất không mặc định công ty nhớ lần trước (LE 20/12/2026: SO PLAC lập PX bị VAPC → lấy sai tồn): công ty theo SO / DO, hoặc người lập tự chọn
  const [head, setHead] = useState({ refNo: '', company: type === 'out' ? '' : opCo, date: vnDate(), tripId: params.get('trip') || '', orderId: params.get('order') || '', partyCode: '', partyName: '', shipCode: '', reason: '', note: '', ...IN_TRANSPORT });
  // Kho pháp nhân (VD VAP-Cảng → VAP): chọn kho tự điền công ty chủ hàng khi phiếu chưa theo đơn
  useEffect(() => {
    const c = companyOfWh(whCode);
    if (!c || head.orderId || head.company === c || (anyGrp && head.company)) return;
    // Phiếu xuất theo đơn / DO: công ty luôn theo đơn, không tự đổi theo pháp nhân chính của kho (kho dùng chung VD VAPD → VAPC)
    if (type === 'out' && (params.get('order') || params.get('plan') || params.get('plans'))) return;
    setHead((h) => ({ ...h, company: c })); setOpCo(c); setCrossCo(false);
  }, [whCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const vehicles = useCollection('vehicles').rows;
  // Trường bổ sung do người thiết kế biểu mẫu thêm (+ Thêm trường), riêng cho từng loại phiếu
  const ex = useExtraFields(MV_FORM[type] || 'mvIn');
  const carriers = useCollection('carriers').rows;
  const drivers = useCollection('drivers').rows;
  const [lines, setLines] = useState(() => [type === 'in' ? newLine() : stockLine()]);
  // Dòng tồn dùng được cho phiếu: đúng công ty xuất, hoặc công ty cùng chủ khi đã bật chuyển pháp nhân
  // Phiếu xuất theo SO chuyển pháp nhân (CPN): chỉ lấy tồn của công ty xuất (không HTC); hàng không rời kho, tồn đổi sang công ty mua
  const legalOrder = type === 'out' ? (() => { const o = orders.find((x) => x.id === head.orderId); return isLegalSO(o) ? o : null; })() : null;
  const canCross = type === 'out' && !legalOrder && !!head.company && grp.has(head.company);
  // Ô chọn kho chỉ hiện kho thuộc công ty trên phiếu (VAP → kho VAP…). Phiếu xuất bật "Lấy tồn công ty cùng chủ" → mọi kho
  // Chọn kho chung = tự lấy được tồn của pháp nhân cùng chủ trong kho chung (ưu tiên đúng pháp nhân trước)
  const cross = crossCo || (type === 'out' && anyGrp);
  const whsCo = (keep) => (type === 'out' && cross ? warehouses : whsForCo(warehouses, head.company, keep));
  const coOk = (r, co = head.company) => !(legalOrder && r.goodsStatus === 'HTC') && (!co || (r.company || '') === co || (canCross && cross && grp.has(r.company || '')));
  // Công ty xuất trước, rồi mới tới công ty cùng chủ
  const ownFirst = (co) => (a, b) => ((a.company || '') === co ? 0 : 1) - ((b.company || '') === co ? 0 : 1);
  // Kiện (có pallet: gỗ / nhựa, số pallet) / Xá. Đơn chỉ ghi Kiện / Xá; thủ kho chọn loại pallet thực tế
  const [pal, setPal] = useState({ palletMode: '', pallets: [] });
  // Điền sẵn Kiện / Xá theo dòng đơn (chưa chọn loại pallet); không đè lựa chọn đã có
  const palFromOrder = (o, keep) => {
    const mode = packingMode(o, keep);
    if (!mode) return;
    setPal((p) => (p.palletMode && (p.palletMode !== mode || p.pallets.some((x) => x.material)) ? p : { palletMode: mode, pallets: [] }));
  };
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [donePO, setDonePO] = useState('');
  const [doneRel, setDoneRel] = useState(null);
  const [doneCut, setDoneCut] = useState('');
  const [doneCross, setDoneCross] = useState('');
  const [doneTrip, setDoneTrip] = useState('');
  const [doneGroup, setDoneGroup] = useState(null);
  const [donePalLater, setDonePalLater] = useState(false); // phiếu nhập hàng Kiện chưa chọn loại pallet
  const [donePosted, setDonePosted] = useState(false); // phiếu nhập đã ghi tồn ngay (kho không có thủ kho)
  const [filter, setFilter] = useState('');
  const [picking, setPicking] = useState(false);
  // Chưa biết hàng nằm kho nào: bấm mã hàng → Xem tồn kho → chọn kho (và dòng tồn) từ bảng
  const [stockItem, setStockItem] = useState('');
  const [findItem, setFindItem] = useState('');

  const tripOpts = trips.filter((t) => (type === 'in' ? t.purpose === 'import' : t.purpose === 'export'));
  // Chọn chuyến xe → tự điền kho, khách / nhà cung cấp
  useEffect(() => {
    const t = trips.find((x) => x.id === head.tripId);
    if (!t) return;
    if (t.warehouse !== opWh) setOpWh(t.warehouse);
    // Xe xuất hàng: lấy luôn đơn vị vận tải, số xe, tài xế từ chuyến xe đã đăng ký ở cổng
    if (type === 'out') setHead((h) => ({ ...h, plate: normPlate(t.plate), carrier: t.carrier || h.carrier, carrierName: t.carrier ? t.carrierName || '' : h.carrierName, idCard: t.idCard || '', driverName: t.driverName || '', driverPhone: t.driverPhone || '' }));
    const l = t.lines?.find((x) => x.orderId) || t.lines?.[0];
    if (l && l.orderId && !head.orderId) pickOrder(l.orderId);
    else if (l && !head.partyCode) setHead((h) => ({ ...h, partyCode: l.partyCode, partyName: l.partyName, shipCode: l.shipCode || '' }));
  }, [head.tripId, trips, orders.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Đơn đang mở phù hợp kho và khách / nhà cung cấp
  const order = orders.find((o) => o.id === head.orderId);
  // PO lập từ ảnh Ecount (hoặc lập tay) chưa chỉ định kho: phiếu nhập chọn kho, lưu xong ghi kho vào dòng đơn
  const noWhOrder = type === 'in' && order?.type === 'PO' && order.lines.some((l) => openK(order, l, 'in') > 0 && !lineWh(order, l, 'in'));
  // Xe đi lấy hàng ở khách: khách trả hàng (SO / DRT) hoặc mua lại hàng của khách (PO loại POK): Nơi nhận = điểm giao hàng của khách
  const pokIn = type === 'in' && source === 'PO' && !!order && kindOf(order) === 'POK';
  const pickAtCustomer = type === 'in' && (['SO', 'DRT'].includes(source) || pokIn);
  const orderOpts = orders.filter((o) => {
    if (type === 'in' && o.type !== source) return false;
    const inWh = type === 'out' && isGrp(outWh) ? memWhs(outWh).some((c) => orderInWarehouse(o, type, c)) : orderInWarehouse(o, type, whCode);
    return (isReturn(o, type) || o.type === 'DRT' || inWh) && (o.type === 'STO' || !head.partyCode || o.partyCode === head.partyCode || o.id === head.orderId);
  }).sort((a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')));
  const [autoFill, setAutoFill] = useState('');
  const [fillNote, setFillNote] = useState('');
  // Chọn từ bảng đơn: { dòng đơn: kg cần xuất } và kho xuất
  const [plan, setPlan] = useState(null);
  // SO gộp thêm cùng xe: [{ orderId, plan: { dòng: kg } | null, planId }]
  const [extra, setExtra] = useState([]);
  const extraIds = useRef(new Set()); // số đơn gộp thêm (phiếu nhập: điền hàng chạy nền)
  const palRef = useRef({}); // phiếu nhập STO: pallet đi theo hàng của từng lệnh
  const sumPallets = () => {
    const m = new Map();
    for (const list of Object.values(palRef.current)) for (const x of list) { const cur = m.get(x.code); if (cur) cur.qty = num(cur.qty) + num(x.qty); else m.set(x.code, { ...x }); }
    return [...m.values()];
  };
  const [ordPicking, setOrdPicking] = useState(false);
  const pickOrder = (id, opts = {}) => {
    const o = orders.find((x) => x.id === id);
    setFillNote('');
    setCrossCo(false);
    setExtra(opts.extra || []);
    extraIds.current = new Set((opts.extra || []).map((e) => e.orderId));
    palRef.current = {};
    if (!opts.extra && extra.length) setLines((ls) => { const k = ls.filter((l) => !l.orderId); return k.length ? k : [type === 'in' ? newLine() : stockLine()]; });
    if (!o) return setHead((h) => ({ ...h, orderId: id }));
    if (type === 'in') setSource(o.type);
    // Hàng trả về theo SO: nhận ở kho đang chọn, điền sẵn lot / TTHH / số lượng đã giao từ các phiếu xuất của SO
    if (isReturn(o, type)) {
      setHead((h) => ({ ...h, orderId: id, partyCode: o.partyCode, partyName: o.partyName, shipCode: '', ...(o.company ? { company: o.company } : {}) }));
      fillFromTransfer(o, '');
      return;
    }
    const ow = orderWarehouse(o, type);
    // Đơn nhiều kho: chưa chọn kho thì lấy kho đầu tiên (còn phải làm) của đơn mà mình được thao tác
    // (kho đang chọn không còn phần nào của đơn thì chuyển sang kho có phần còn phải làm)
    const openWhs = o.lines.filter((l) => openK(o, l, type) > 0).map((l) => lineWh(o, l, type));
    const tw = opts.wh || ow || (whCode && openWhs.some((c) => !c || c === whCode) ? whCode : '') || openWhs.find((c) => c && warehouses.some((x) => x.code === c)) || whCode || '';
    if (type === 'out') {
      // Phiếu xuất: không mặc định kho. Đơn ghi sẵn 1 kho cho mọi dòng thì lấy kho đó; đơn ghi kho theo từng dòng thì
      // chọn sẵn kho cho mã hàng đó; dòng chưa ghi kho thì người lập chọn kho ở dòng mã hàng
      setItemWh({}); setRowWh([]); setPendFill([]);
      // Đã chọn kho chung ở đầu phiếu: giữ kho chung nếu kho của đơn thuộc kho chung đó. Kho của đơn thuộc kho chung → tự dùng kho chung
      // (trừ STO: chuyển kho phải lấy đúng kho đi)
      const g0 = isGrp(outWh) ? outWh : '';
      const toK = (w) => (o.type === 'STO' ? w || '' : g0 && (!w || whsOfLocWh(g0).includes(w)) ? g0 : toGrp(w));
      const one = toK(opts.wh || ow) || (g0 && o.type !== 'STO' ? g0 : '');
      setOutWh(one);
      if (!one) {
        const byItem = new Map();
        o.lines.filter((l) => openK(o, l, type) > 0 && (!opts.plan || opts.plan[l.no] > 0)).forEach((l) => {
          const w = lineWh(o, l, type);
          const w2 = toK(w);
          byItem.set(l.item, byItem.has(l.item) && byItem.get(l.item) !== w2 ? '' : w2);
        });
        const pre = [...byItem].filter(([, w]) => w && (isGrp(w) || warehouses.some((x) => x.code === w)));
        // Mọi mã hàng cùng 1 kho chung: ghi kho chung lên đầu phiếu (chọn tồn FIFO cả đơn)
        const one2 = new Set(pre.map(([, w]) => w));
        if (pre.length && pre.length === byItem.size && one2.size === 1 && isGrp([...one2][0])) setOutWh([...one2][0]);
        else if (pre.length) {
          setItemWh(Object.fromEntries(pre.map(([it, w]) => [`${id}|${it}`, w])));
          setPendFill(pre.map(([it, w]) => ({ oid: id, item: it, wh: w })));
        }
      }
    } else if (tw && tw !== opWh) setOpWh(tw);
    // SO nhiều điểm giao: lấy mã giao của dòng đầu tiên làm ở kho này
    const inPlan = (l) => !opts.plan || opts.plan[l.no] > 0;
    const myLine = o.lines.find((l) => inPlan(l) && openK(o, l, type) > 0 && (!tw || !lineWh(o, l, type) || lineWh(o, l, type) === tw)) || null;
    // STO: các kho đầu kia của những dòng làm ở kho này
    const others = [...new Set(o.lines.filter((l) => inPlan(l) && openK(o, l, type) > 0 && (!tw || lineWh(o, l, type) === tw))
      .map((l) => (type === 'out' ? lineTo(o, l) : lineFrom(o, l))).filter(Boolean))].join(', ');
    const party = o.type !== 'STO' ? { partyCode: o.partyCode, partyName: o.partyName, shipCode: o.shipCode || (myLine ? lineShip(o, myLine) : '') }
      : { partyCode: others, partyName: `Chuyển ${type === 'out' ? 'đến' : 'từ'} kho ${others}`, shipCode: '' };
    // Xuất kho: lấy đơn vị vận tải đã giao cho các dòng đơn làm ở kho này (kế hoạch phân bổ / Giao đơn vị vận tải), nếu phiếu chưa ghi
    const cars = type === 'out' ? [...new Set(o.lines.filter((l) => inPlan(l) && openK(o, l, type) > 0 && (!tw || !lineWh(o, l, type) || lineWh(o, l, type) === tw))
      .map((l) => l.carrier).filter(Boolean))] : [];
    const car = cars.length === 1 ? { carrier: cars[0], carrierName: carriers.find((c) => c.code === cars[0])?.name || '', carrierAuto: true } : { carrier: '', carrierName: '', carrierAuto: false };
    setHead((h) => ({ ...h, orderId: id, ...party, ...(o.company ? { company: o.company } : {}), ...(!h.carrier || h.carrierAuto ? car : {}) }));
    // Đơn lập từ ảnh phiếu Ecount: điền sẵn số xe, tài xế, đơn vị vận tải, số phiếu Ecount (ô nào phiếu đã ghi thì giữ)
    const ec = o.ecount;
    if (ec && (type === 'out' ? ['SO', 'STO'].includes(o.type) : ['PO', 'STO'].includes(o.type))) {
      // Phiếu nhập không có ô vận tải: ghi đơn vị vận tải, số xe / cont vào ghi chú
      if (type === 'in') setHead((h) => ({ ...h, refNo: h.refNo || ec.slipNo || '', note: h.note || (ec.slipNo ? `Ecount ${ec.slipNo}` : ''),
        // Số xe / cont đọc từ phiếu Ecount: dạng cont (4 chữ + 7 số) ghi vào Số cont, còn lại là số xe
        ...(ec.plate ? (/^[A-Z]{4}\d{6,7}$/.test(String(ec.plate).replace(/[\s.-]/g, '')) ? { contNo: h.contNo || ec.plate } : { plate: h.plate || ec.plate }) : {}),
        ...((!h.carrier || h.carrierAuto) && (ec.carrier || ec.carrierName) ? { carrier: ec.carrier || '', carrierName: ec.carrierName || '', carrierAuto: false } : {}) }));
      else setHead((h) => ({ ...h, plate: h.plate || normPlate(ec.plate), idCard: h.idCard || ec.idCard || '', driverName: h.driverName || ec.driverName || '', refNo: h.refNo || ec.slipNo || '',
        ...((!h.carrier || h.carrierAuto) && (ec.carrier || ec.carrierName) ? { carrier: ec.carrier || '', carrierName: ec.carrierName || '', carrierAuto: false } : {}) }));
    }
    // Vận tải ghi trên SO / STO (đơn vị vận tải, số xe, tài xế, CCCD): điền sẵn vào phiếu xuất, ô nào phiếu đã ghi thì giữ
    const tr = o.transport;
    // Phiếu nhập theo PO: số cont theo đơn (hoặc số cont ở dòng PO lập từ file MUA)
    if (type === 'in' && ['PO', 'STO'].includes(o.type)) {
      const conts = [...new Set((o.lines || []).map((l) => l.contNo).filter(Boolean))];
      const cn = tr?.contNo || (conts.length === 1 ? conts[0] : '');
      setHead((h) => ({ ...h, contNo: h.contNo || cn || '' }));
    }
    if (tr && ['in', 'out'].includes(type) && Object.values(tr).some(Boolean)) {
      setHead((h) => ({ ...h, plate: h.plate || normPlate(tr.plate), idCard: h.idCard || tr.idCard || '', driverName: h.driverName || tr.driverName || '', driverPhone: h.driverPhone || tr.driverPhone || '',
        ...((!h.carrier || h.carrierAuto) && (tr.carrier || tr.carrierName) ? { carrier: tr.carrier || '', carrierName: tr.carrierName || '', carrierAuto: false } : {}) }));
    }
    // SO trả hàng: ghi chú sẵn SO gốc, lý do, tình trạng hàng để thủ kho kiểm khi nhận
    if (o.type === 'DRT') setHead((h) => ({ ...h, note: h.note || `Khách trả hàng theo ${o.originalSoId}: ${[...new Set(o.lines.map((l) => [l.reason, l.condition].filter(Boolean).join(', ')).filter(Boolean))].join('; ')}` }));
    if (o.type === 'RTV') setHead((h) => ({ ...h, note: h.note || `Trả hàng NCC theo ${o.originalPoId}: ${[...new Set(o.lines.map((l) => l.reason).filter(Boolean))].join('; ')}` }));
    palFromOrder(o, (l) => inPlan(l) && (!tw || !lineWh(o, l, type) || lineWh(o, l, type) === tw));
    // Nhập theo STO: luôn lấy hàng từ phiếu xuất ở kho đi (mã, lot, NSX, HSD, TTHH, số lượng), không phải nhập lại
    if (type === 'in' && o.type === 'STO') { fillFromTransfer(o, tw); return; }
    setPlan(opts.plan || null);
    if (opts.force) setLines([type === 'in' ? newLine() : stockLine()]);
    const empty = opts.force || lines.every((l) => (type === 'in' ? !l.item : !l.stockId));
    if (!empty) return;
    if (type === 'out') { setAutoFill(id); return; }
    // Phiếu nhập theo PO: điền sẵn các mặt hàng còn chưa về (thủ kho chọn vị trí, sửa số thực nhận)
    // Dòng của các đơn gộp thêm (đã ghi số đơn) giữ nguyên
    const next = poLines(o, tw, opts.plan);
    if (next.length) setLines((ls) => [...next, ...ls.filter((l) => l.orderId)]);
    if (next.length && o.type === 'PO') splitAlloc(o, next, tw).then((r) => {
      if (!r.split) return;
      setLines((ls) => [...r.lines, ...ls.filter((l) => l.orderId)]);
      setFillNote(`Vị trí nhận điền sẵn theo kế hoạch phân bổ của ${o.id}.`);
    }).catch(() => {});
  };

  // Dòng phiếu nhập theo PO / DRT: các mặt hàng còn chưa về ở kho tw (pl: { dòng đơn: kg } khi chọn từ bảng đơn)
  const poLines = (o, tw, pl) => o.lines.filter((l) => openK(o, l, 'in') > 0 && (!tw || !lineWh(o, l) || lineWh(o, l) === tw) && (!pl || pl[l.no] > 0)).map((l) => {
    const it = itemMap.get(l.item);
    const kg = pl ? r3(Math.min(pl[l.no], openK(o, l, 'in') * (1 + num(o.tolerancePct) / 100))) : openK(o, l, 'in');
    const bags = num(it?.bagWeight) ? Math.round(kg / num(it.bagWeight)) : '';
    // SO trả hàng: hàng hư hỏng / cần kiểm tra → gợi ý vị trí khu hàng block (TTHH giữ nguyên)
    const toBlock = o.type === 'DRT' && l.condition === RETURN_CONDITIONS[1];
    const blockLoc = toBlock ? locations.find((x) => x.blockStock && !x.locked)?.code || '' : '';
    // PO: Cảng nhập trên dòng PO = vị trí nhận ở kho cảng (LE 15/12/2026)
    const portLoc = o.type === 'PO' && l.port ? portLocOf(l.port, tw || whCode) : '';
    return { ...newLine(), item: l.item, orderLine: l.no, bags, pallets: suggestPallets(it, bags), kg, ...(l.goodsStatus ? { goodsStatus: l.goodsStatus } : {}),
      ...(portLoc ? { location: portLoc } : {}), ...(toBlock ? { toBlock: true, location: blockLoc } : {}) };
  });
  // Vị trí của kho wh có mã = cảng nhập (không phân biệt hoa thường)
  const portLocOf = (port, wh) => {
    const k = String(port || '').trim().toUpperCase();
    if (!k || !wh) return '';
    return locsOfWh(allLocRows, wh).find((x) => String(x.code).toUpperCase() === k && !x.locked)?.code || '';
  };
  // Kế hoạch phân bổ đã ghi vị trí nhận (kho cảng, kho mua nội địa): chia dòng theo vị trí, điền sẵn vị trí
  const splitAlloc = async (o, next, tw) => {
    const snap = await getDocs(query(collection(db, 'allocations'), where('poId', '==', o.id)));
    const plans = snap.docs.map((d) => d.data()).filter((a) => a.status !== 'cancelled' && a.fromLocation && (!tw || !a.fromWarehouse || a.fromWarehouse === tw));
    if (!plans.length) return { split: false, lines: next };
    const mk = (l, kg, location) => {
      const it = itemMap.get(l.item);
      const bags = num(it?.bagWeight) ? Math.round(kg / num(it.bagWeight)) : '';
      return { ...l, kg: r3(kg), bags, pallets: suggestPallets(it, bags), location };
    };
    const out = [];
    for (const l of next) {
      const byLoc = {};
      plans.filter((a) => a.poLine === l.orderLine).forEach((a) => { byLoc[a.fromLocation] = (byLoc[a.fromLocation] || 0) + num(a.qtyKg); });
      let rest = num(l.kg);
      for (const [loc, kg0] of Object.entries(byLoc)) {
        if (rest <= 0.001) break;
        const kg = Math.min(rest, kg0);
        rest -= kg;
        out.push(mk(l, kg, loc));
      }
      if (rest > 0.001) out.push(Object.keys(byLoc).length ? mk(l, rest, '') : l);
    }
    return { split: true, lines: out };
  };

  // Nhập kho theo STO: lấy đúng lot, NSX, HSD, tình trạng thế chấp từ các phiếu xuất ở kho đi, trừ phần đã nhận
  // Lệnh nhiều tuyến: chỉ lấy các dòng lệnh nhập về kho này (tw)
  const fillFromTransfer = async (o, tw = whCode) => {
    let r;
    try { r = await transferLines(o, tw); } catch (e) { setFillNote(`Không đọc được phiếu xuất của ${o.id}: ${e.message}`); return; }
    const { next, palIn, mine, froms, ret } = r;
    // Pallet đi theo hàng: của lệnh chính + các lệnh gộp thêm (cộng theo mã pallet)
    palRef.current = { ...Object.fromEntries(Object.entries(palRef.current).filter(([k]) => extraIds.current.has(k))), [o.id]: palIn };
    if (palIn.length || Object.values(palRef.current).some((x) => x.length)) setPal({ palletMode: 'pallet', pallets: sumPallets() });
    else if (!ret) palFromOrder(o, (l) => mine.has(l.no));
    // Dòng của các lệnh gộp thêm (đã ghi số đơn) giữ nguyên
    if (next.length) setLines((ls) => [...next, ...ls.filter((l) => l.orderId)]);
    if (ret) {
      setFillNote(next.length
        ? `Đã điền sẵn ${next.length} dòng hàng đã giao theo ${o.id} (mã hàng, lot, NSX, HSD, TTHH, số lượng tối đa được trả). Sửa số lượng thực trả về, TTHH nếu khác và chọn vị trí nhận.`
        : `${o.id} không còn hàng đã giao nào để nhận trả về.`);
      return;
    }
    setFillNote(next.length
      ? `Đã điền sẵn ${next.length} dòng hàng đang đi đường theo ${o.id} từ phiếu xuất ở kho ${froms} (mã hàng, lot, NSX, HSD, TTHH, số lượng). Chỉ cần chọn vị trí nhận và sửa số thực nhận nếu thiếu.`
      : `Không còn hàng đang đi đường theo ${o.id} về kho ${tw} (chưa có phiếu xuất ở kho ${froms} hoặc đã nhận đủ).`);
  };
  // Hàng đang đi đường của 1 lệnh STO về kho tw (hoặc hàng đã giao của SO để nhận trả về), pallet đi theo hàng
  const transferLines = async (o, tw = whCode) => {
    const ret = o.type === 'SO';
    const mine = new Set(o.lines.filter((l) => ret || !tw || !lineTo(o, l) || lineTo(o, l) === tw).map((l) => l.no));
    const froms = [...new Set(o.lines.filter((l) => mine.has(l.no)).map((l) => lineFrom(o, l)).filter(Boolean))].join(', ');
    const snap = await getDocs(query(collection(db, 'movements'), where('orderId', '==', o.id)));
    const m = new Map();
    // Pallet đi theo hàng (phiếu xuất STO, "chuyển theo hàng sang kho nhận") trừ phần các phiếu nhập đã nhận
    const pm = new Map();
    for (const d of snap.docs) {
      const mv = d.data();
      if (ret || mv.status !== 'posted' || mv.palletMode !== 'pallet') continue;
      if (mv.type === 'out' && tw && mv.lines.every((l) => !mine.has(l.orderLine))) continue;
      if (mv.type === 'in' && tw && mv.warehouse !== tw) continue;
      for (const p of mv.pallets || []) {
        if (mv.type === 'out' && p.to !== 'transfer') continue;
        const cur = pm.get(p.code) || { code: p.code, name: p.name || '', material: p.material || '', qty: 0, to: 'in', carrier: '', carrierName: '' };
        cur.qty += (mv.type === 'out' ? 1 : -1) * num(p.qty);
        pm.set(p.code, cur);
      }
    }
    const palIn = [...pm.values()].filter((p) => p.qty > 0);
    for (const d of snap.docs) {
      const mv = d.data();
      if (mv.status !== 'posted') continue;
      const sign = mv.type === 'out' ? 1 : mv.type === 'in' ? -1 : 0;
      for (const l of mv.lines) {
        if (!mine.has(l.orderLine)) continue;
        const key = [l.orderLine, l.company || '', l.item, l.lot, l.goodsStatus, l.pledgee || '', l.mfgDate || '', l.expDate || ''].join('|');
        const cur = m.get(key) || { ...newLine(), item: l.item, lot: l.lot || '', mfgDate: l.mfgDate || '', expDate: l.expDate || '',
          goodsStatus: l.goodsStatus, pledgee: l.pledgee || '', company: l.company || '', orderLine: l.orderLine, bags: 0, pallets: 0, kg: 0 };
        cur.bags = r3(cur.bags + sign * Math.abs(num(l.bags)));
        cur.pallets = r3(cur.pallets + sign * Math.abs(num(l.pallets)));
        cur.kg = r3(cur.kg + sign * Math.abs(num(l.kg)));
        m.set(key, cur);
      }
    }
    const next = [...m.values()].filter((l) => l.kg > 0.001 || l.bags > 0.001);
    // Kế hoạch phân bổ đã ghi vị trí ở kho đến: điền sẵn vị trí cho dòng lệnh chuyển kho tương ứng
    if (!ret && next.length) {
      try {
        const ps = await getDocs(query(collection(db, 'allocations'), where('orderId', '==', o.id)));
        const locOf = new Map(ps.docs.map((d) => d.data()).filter((a) => a.toLocation && a.status !== 'cancelled').map((a) => [a.orderLine, a.toLocation]));
        const lineLoc = new Map(o.lines.filter((l) => l.toLocation).map((l) => [l.no, l.toLocation]));
        next.forEach((l) => { if (!l.location) l.location = locOf.get(l.orderLine) || lineLoc.get(l.orderLine) || ''; });
      } catch { /* không đọc được kế hoạch: thủ kho tự chọn vị trí */ }
    }
    return { next, palIn, mine, froms, ret };
  };

  // Thứ tự lấy hàng: vị trí nhập trước lấy trước, trong 1 vị trí lot ít trước, lot nhiều sau
  const pickCmp = useMemo(() => lotPickOrder(stock), [stock]);
  // Chọn tồn theo FIFO cho các dòng của 1 đơn (pl: { dòng đơn: kg } khi chọn từ bảng / dự kiến); used: số bao đã lấy của từng dòng tồn
  // tag: số đơn gộp thêm (1 xe nhiều SO) ghi vào dòng phiếu để khi lưu tách đúng đơn
  const fifoFor = (o, pl, used, tag, opt = {}) => {
    const W = opt.wh || (type === 'out' && outWh) || whCode;
    // Kho chung: mọi kho pháp nhân trong kho chung
    const Ws = new Set(memWhs(W));
    // FIFO theo vị trí; trong cùng vị trí lot ít lấy trước (lot nhiều nằm trong cùng)
    const fifoSort = (a, b) => ownFirst(o.company || '')(a, b) || pickCmp(a, b);
    const mine = [...stock].filter((r) => Ws.has(r.warehouse) && coOk(r, o.company));
    // Trả NCC (RTV): lấy được cả hàng ở khu block (thường là hàng không đạt), ưu tiên khu block trước
    const rtv = o.type === 'RTV';
    const bl = blockLocSet(locations);
    const fifo = mine.filter((r) => o.type === 'STO' || (statusMap.get(r.goodsStatus)?.allowOutbound !== false && (rtv || !inBlockLoc(r, bl))))
      .sort((a, b) => (rtv ? (inBlockLoc(b, bl) ? 1 : 0) - (inBlockLoc(a, bl) ? 1 : 0) : 0) || fifoSort(a, b));
    // Xuất bán thiếu KTC/DGC: lấy tiếp hàng HTC (nhập trước trước), khi lưu phiếu tự đưa vào đề nghị giải chấp và đổi tình trạng
    const htcRows = o.type === 'STO' ? [] : mine.filter((r) => r.goodsStatus === 'HTC' && !inBlockLoc(r, blockLocSet(locations))).sort(fifoSort);
    const next = [];
    const short = [];
    let htcKg = 0;
    let anyNeed = false;
    for (const ol of o.lines) {
      // Dòng SO của kho khác thì để phiếu ở kho đó làm
      if (opt.item ? ol.item !== opt.item : lineWh(o, ol, 'out') && lineWh(o, ol, 'out') !== W && !Ws.has(lineWh(o, ol, 'out'))) continue;
      // Chọn từ bảng: chỉ các dòng đã tích, đúng số lượng muốn xuất
      if (pl && !(pl[ol.no] > 0)) continue;
      let need = pl ? Math.min(pl[ol.no], openK(o, ol, 'out') * (1 + num(o.tolerancePct) / 100)) : openK(o, ol, 'out');
      if (need > 0.001) anyNeed = true;
      // Dòng đơn ghi TTHH KTC / DGC mà kho thiếu: vẫn lấy hàng HTC rồi giải chấp (LE 16/12/2026)
      const htcOk = !ol.goodsStatus || ['HTC', 'KTC', 'DGC', relTo].includes(ol.goodsStatus);
      const own = (x) => !o.company || (x.company || '') === o.company;
      const okSt = (x) => !ol.goodsStatus || x.goodsStatus === ol.goodsStatus;
      const cands = [...fifo.filter((x) => x.item === ol.item && okSt(x) && own(x)),
        ...(htcOk ? htcRows.filter((x) => x.item === ol.item && own(x)) : []),
        ...fifo.filter((x) => x.item === ol.item && okSt(x) && !own(x)),
        // Cuối cùng: hàng HTC của công ty cùng chủ (Chờ giải chấp, giải chấp xong chuyển pháp nhân)
        ...(htcOk ? htcRows.filter((x) => x.item === ol.item && !own(x) && !htcOtherCo(x)) : [])];
      for (const r of cands) {
        if (need <= 0.001) break;
        const leftBags = num(r.bags) - (used.get(r._id) || 0);
        const kgPerBag = num(r.bags) ? num(r.kg) / num(r.bags) : 0;
        if (!kgPerBag || leftBags <= 0) continue;
        const bags = Math.min(leftBags, Math.ceil(need / kgPerBag - 1e-9));
        const k = bags / num(r.bags);
        used.set(r._id, (used.get(r._id) || 0) + bags);
        next.push({ ...stockLine(), stockId: r._id, orderLine: ol.no, ...(tag ? { orderId: tag } : {}), bags, pallets: r3(num(r.pallets) * k), kg: r3(num(r.kg) * k) });
        if (r.goodsStatus === 'HTC') htcKg += num(r.kg) * k;
        need -= num(r.kg) * k;
      }
      if (need > 0.001) short.push(`${tag ? `${o.id}: ` : ''}${ol.item} thiếu ${fmtNum(need, 2)} kg`);
    }
    return { next, short, htcKg, anyNeed };
  };

  // Xuất kho theo SO/STO: chọn sẵn tồn theo FIFO cho đủ phần còn lại của từng mặt hàng (kể cả các SO gộp thêm cùng xe)
  useEffect(() => {
    if (!autoFill || !order || order.id !== autoFill) return;
    if (!whCode || (type === 'out' && !outWh)) { setFillNote(type === 'out' ? `Chọn kho xuất ở từng mã hàng (bảng Hàng xuất) để chọn sẵn tồn theo FIFO cho ${order.id}.` : `Chọn kho xuất để chọn sẵn tồn theo FIFO cho ${order.id}.`); return; }
    if (stockLoading) return;
    const ow = orderWarehouse(order, 'out');
    const Wt = type === 'out' ? outWh : whCode;
    if (ow && ow !== Wt && !memWhs(Wt).includes(ow)) return;
    const used = new Map();
    const res = [fifoFor(order, plan, used, ''), ...extra.map((e) => orders.find((o) => o.id === e.orderId)).filter(Boolean)
      .map((o) => fifoFor(o, extra.find((e) => e.orderId === o.id).plan, used, o.id))];
    const next = res.flatMap((r) => r.next);
    const short = res.flatMap((r) => r.short);
    const htcKg = res.reduce((a, r) => a + r.htcKg, 0);
    const ids = [order.id, ...extra.map((e) => e.orderId)].join(', ');
    if (next.length) setLines(next);
    if (!res.some((r) => r.anyNeed)) { setFillNote(`${ids} không còn dòng nào cần xuất từ kho ${outWh || whCode} (dòng còn lại thuộc kho khác hoặc đã giao đủ).`); setAutoFill(''); return; }
    setFillNote(`${next.length ? `Đã chọn sẵn ${next.length} dòng tồn theo FIFO cho ${ids}. Sửa số bao nếu xe chở ít hơn.` : `Kho ${outWh || whCode} không còn tồn được xuất cho ${ids}.`}${htcKg > 0.001 ? ` Trong đó ${fmtNum(htcKg, 2)} kg là hàng HTC: phiếu sẽ ở trạng thái Chờ giải chấp cho đến khi lập lệnh giải chấp (đổi sang ${relTo}).` : ''}${short.length ? ` Không đủ tồn: ${short.join(', ')}.` : ''}`);
    setAutoFill(''); setPlan(null);
  }, [autoFill, order, stock, stockLoading, whCode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Phiếu xuất: chọn kho ở dòng mã hàng → chọn lại tồn FIFO của mã hàng đó trong kho đã chọn (khi tồn kho đó tải xong)
  const [pendFill, setPendFill] = useState([]); // [{ oid, item, wh }]
  const pickGroupWh = (oid, item, code) => {
    setItemWh((m) => ({ ...m, [`${oid}|${item}`]: code }));
    setPendFill((p) => [...p.filter((x) => !(x.oid === oid && x.item === item)), { oid, item, wh: code }]);
  };
  const planMapOf = (oid) => (order && oid === order.id
    ? (shipPlan && shipPlan.orderId === oid ? shipPlan.need || Object.fromEntries((shipPlan.lines || []).filter((x) => !shipPlan.ship || (x.shipCode || '') === shipPlan.ship).map((x) => [x.orderLine, planLeft(x)])) : null) || plan
    : extra.find((e) => e.orderId === oid)?.plan || null);
  useEffect(() => {
    if (type !== 'out' || !pendFill.length || stockLoading || ordersLoading) return;
    const inGroup = (l, f) => (stockById.get(l.stockId)?.item || l.pickItem) === f.item && (order ? l.orderId || order.id : '') === f.oid;
    let ls = lines;
    const short = [];
    let n2 = 0;
    for (const f of pendFill) {
      ls = ls.filter((l) => !inGroup(l, f));
      const o = orders.find((x) => x.id === f.oid);
      if (!o || !f.wh) continue;
      const used = new Map();
      ls.forEach((l) => { if (l.stockId) used.set(l.stockId, (used.get(l.stockId) || 0) + num(l.bags)); });
      const r = fifoFor(o, planMapOf(o.id), used, order && o.id !== order.id ? o.id : '', { wh: f.wh, item: f.item });
      ls = [...ls, ...r.next];
      n2 += r.next.length;
      short.push(...r.short.map((x) => `${x} ở kho ${f.wh}`));
    }
    ls = ls.filter((l) => l.stockId || l.pickItem);
    setLines(ls.length ? ls.slice(0, 30) : [stockLine()]);
    setPendFill([]);
    setFillNote(`${n2 ? `Đã chọn sẵn ${n2} dòng tồn theo FIFO.` : ''}${short.length ? ` Không đủ tồn: ${short.join(', ')}.` : ''}`.trim());
  }, [pendFill, stockLoading, stock, ordersLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // 1 xe đi / về nhiều đơn (cùng loại, cùng khóa gộp: xem mergeKey): gộp thêm đơn → điền hàng cho đơn đó (xuất: chọn tồn FIFO),
  // khi lưu mỗi đơn 1 phiếu con cùng mã gộp; in ra 1 bộ phiếu ghi đủ các đơn (mỗi dòng hàng ghi số đơn)
  const mKey = order && !isReturn(order, type) ? mergeKey(order, type, whCode) : '';
  const canMerge = !!mKey && !pokIn;
  const extraOpts = canMerge ? orders.filter((o) => o.type === order.type && o.id !== order.id && !extra.some((e) => e.orderId === o.id)
    && orderInWarehouse(o, type, whCode) && mergeKey(o, type, whCode) === mKey
    && o.lines.some((l) => openK(o, l, type) > 0 && (!lineWh(o, l, type) || lineWh(o, l, type) === whCode))) : [];
  // Phiếu nhập gộp: pallet đi theo hàng của các lệnh STO cộng dồn theo mã pallet
  const addPallets = (oid, list) => {
    palRef.current = { ...palRef.current, [oid]: list };
    if (list.length) setPal({ palletMode: 'pallet', pallets: sumPallets() });
  };
  const addExtra = async (id, pl = null, planId = '', tw = whCode) => {
    const o = orders.find((x) => x.id === id);
    if (!o) return;
    if (type === 'in') {
      extraIds.current.add(id);
      setExtra((x) => (x.some((e) => e.orderId === id) ? x : [...x, { orderId: id, plan: pl, planId }]));
      let next = [];
      let note = '';
      try {
        if (o.type === 'STO') {
          const r = await transferLines(o, tw);
          next = r.next;
          addPallets(o.id, r.palIn);
          if (!next.length) note = `không còn hàng đang đi đường về kho ${tw}`;
        } else {
          next = poLines(o, tw, pl);
          if (next.length) next = (await splitAlloc(o, next, tw).catch(() => ({ lines: next }))).lines;
          if (!next.length) note = `không còn hàng chưa về kho ${tw}`;
        }
      } catch (e) { note = `không đọc được dữ liệu: ${e.message}`; }
      const tagged = next.map((l) => ({ ...l, orderId: o.id }));
      setLines((ls) => { const k = [...ls.filter((l) => l.item || l.orderId), ...tagged]; return k.length ? k : [newLine()]; });
      setFillNote((f) => `${f ? `${f} ` : ''}Gộp thêm ${o.id}: ${tagged.length ? `điền sẵn ${tagged.length} dòng hàng` : note}.`);
      return;
    }
    const used = new Map();
    for (const l of lines) if (l.stockId) used.set(l.stockId, (used.get(l.stockId) || 0) + num(l.bags));
    const r = fifoFor(o, pl, used, o.id);
    setExtra((x) => [...x, { orderId: id, plan: pl, planId }]);
    setLines((ls) => [...ls.filter((l) => l.stockId), ...r.next]);
    setFillNote(`Gộp thêm ${o.id}: ${r.next.length ? `chọn sẵn ${r.next.length} dòng tồn theo FIFO` : `kho ${whCode} không còn tồn được xuất`}${r.short.length ? `; không đủ tồn: ${r.short.join(', ')}` : ''}.`);
  };
  // Bảng chọn đơn: tích nhiều đơn → "Tạo từng đơn" (mỗi đơn 1 phiếu, lập lần lượt) hoặc "Tạo gộp" (1 phiếu gộp nhiều đơn)
  const [queue, setQueue] = useState([]); // các đơn còn chờ lập phiếu riêng: [{ orderId, plan, wh }]
  const [queueN, setQueueN] = useState(0);
  const loadPick = (pk, opts = {}) => pickOrder(pk.orderId, { plan: pk.plan, wh: pk.wh, force: true, ...opts });
  const onOrdersPicked = (mode, picks) => {
    setOrdPicking(false); setDone(''); setDoneGroup(null); setErr('');
    const [f, ...rest] = picks;
    if (!f) return;
    if (mode === 'each' || !rest.length) {
      setQueue(rest); setQueueN(rest.length ? picks.length : 0);
      loadPick(f);
      return;
    }
    setQueue([]); setQueueN(0);
    if (type === 'out') { loadPick(f, { extra: rest.map((e) => ({ orderId: e.orderId, plan: e.plan })) }); return; }
    loadPick(f);
    rest.forEach((e) => addExtra(e.orderId, e.plan, '', f.wh));
    setFillNote(`Phiếu nhập gộp ${picks.length} đơn: ${picks.map((x) => x.orderId).join(', ')}.`);
  };
  const nextInQueue = () => {
    const [n, ...r] = queue;
    if (!n) return;
    setQueue(r); setDone(''); setDoneGroup(null); setErr('');
    loadPick(n);
  };
  const removeExtra = (id) => {
    extraIds.current.delete(id);
    if (palRef.current[id]?.length) { const { [id]: _drop, ...rest } = palRef.current; palRef.current = rest; setPal({ palletMode: 'pallet', pallets: sumPallets() }); } // eslint-disable-line no-unused-vars
    setExtra((x) => x.filter((e) => e.orderId !== id));
    setLines((ls) => { const k = ls.filter((l) => l.orderId !== id); return k.length ? k : [type === 'in' ? newLine() : stockLine()]; });
  };

  // Mở từ nút "Lập phiếu" trên đơn hàng: /kho/out?order=SO000001
  const fromParam = useRef(params.get('order') || '');
  useEffect(() => {
    // Phiếu xuất: chờ nạp xong danh mục kho chung để đơn thuộc Kho Đức Hòa… tự chọn kho chung
    if (!fromParam.current || ordersLoading || !items.length || (type === 'in' && !pendIn.loaded) || (type === 'out' && !whGroupsReady())) return;
    const id = fromParam.current;
    fromParam.current = '';
    const pend = pendIn.get(id);
    if (orders.some((o) => o.id === id)) pickOrder(id);
    else if (type === 'in' && pend) setErr(`Đơn ${id} đã lập đủ phiếu nhập kho: ${pend.ids.join(', ')} (đang chờ thủ kho nhận hàng). Không cần lập thêm; xem ở Phiếu kho hoặc Nhận hàng (chờ nhập).`);
    else setErr(`Đơn ${id} không còn phần nào để ${type === 'in' ? 'nhập' : 'xuất'}.`);
  }, [ordersLoading, orders, items.length, pendIn, whTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const setH = (k, v) => setHead((h) => ({ ...h, [k]: v }));
  // Đổi kho: phiếu nhập giữ nguyên mã hàng, số lượng đã có (theo PO / nhập tay), chỉ bỏ vị trí của kho cũ để chọn vị trí kho mới;
  // phiếu theo đơn chưa có dòng nào thì điền lại theo đơn cho kho mới. Phiếu xuất / chuyển: dòng tồn thuộc kho cũ nên chọn lại (theo đơn: FIFO lại)
  const changeWh = (code) => {
    if (type === 'out') { setItemWh({}); setRowWh([]); }
    setOpWh(code);
    setFillNote('');
    if (type === 'in') {
      if (order && order.type === 'STO') { setLines([newLine()]); if (code) fillFromTransfer(order, code); return; }
      if (lines.some((l) => l.item)) {
        // Đổi kho: bỏ vị trí cũ; dòng PO có Cảng nhập thì lấy lại vị trí cảng của kho mới
        const po = order?.type === 'PO' ? order : null;
        setLines((ls) => ls.map((l) => ({ ...l, location: po ? portLocOf(po.lines.find((x) => x.no === l.orderLine)?.port, code) : '' })));
        return;
      }
      if (order && code) { pickOrder(order.id, { wh: code, force: true }); return; }
      setLines([newLine()]);
      return;
    }
    setLines([stockLine()]);
    if (type === 'out' && order && code) setAutoFill(order.id);
  };
  // Chọn kho từ bảng tồn của một mã hàng; đổi kho thì bỏ các dòng của kho cũ
  const pickFromItemStock = (code, picked) => {
    setStockItem('');
    const all = type !== 'adjust';
    // Xuất theo đơn: chỉ lấy đủ phần đơn còn phải xuất của mã này (theo thứ tự dòng đã tick)
    const item = picked[0]?.item;
    // Kho chung đang chọn có kho này: giữ kho chung, không đổi kho
    const same = code === whCode || (type === 'out' && memWhs(outWh).includes(code));
    const kept = same ? lines.filter((l) => l.stockId) : [];
    let need = order && item ? order.lines.filter((l) => l.item === item && (!lineWh(order, l, type) || lineWh(order, l, type) === code || (same && memWhs(outWh).includes(lineWh(order, l, type))))).reduce((a, l) => a + openK(order, l, type), 0)
      - kept.filter((l) => stockById.get(l.stockId)?.item === item).reduce((a, l) => a + Math.abs(num(l.kg)), 0) : Infinity;
    const add = [];
    for (const x of picked) {
      if (!all) { add.push({ ...stockLine(), stockId: x._id }); continue; }
      if (need <= 0.001) break;
      const kgPerBag = num(x.bags) ? num(x.kg) / num(x.bags) : 0;
      const bags = need === Infinity || !kgPerBag ? num(x.bags) : Math.min(num(x.bags), Math.ceil(need / kgPerBag - 1e-9));
      const k = num(x.bags) ? bags / num(x.bags) : 1;
      add.push({ ...stockLine(), stockId: x._id, bags, pallets: r3(num(x.pallets) * k), kg: r3(num(x.kg) * k) });
      need -= num(x.kg) * k;
    }
    if (add.length) { setAutoFill(''); setFillNote(''); }
    // Đổi kho mà chưa tick dòng nào: đang xuất theo đơn thì chọn lại tồn FIFO ở kho mới
    else if (!same && order && type === 'out') setAutoFill(order.id);
    if (!same) {
      setOpWh(code);
      setLines(add.length ? add.slice(0, 30) : [stockLine()]);
    } else if (add.length) setTopped([...kept, ...add]);
  };
  // Các kho riêng của kho xuất đầu phiếu (kho chung → mọi kho pháp nhân trong đó)
  const outWs = new Set(type === 'out' ? memWhs(outWh) : []);
  const setLine = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  // Xuất theo đơn: phần đơn còn phải xuất của 1 mã hàng ở kho này, trừ các dòng phiếu đã có
  const needFor = (item, ls) => (!order || type !== 'out' ? Infinity
    : order.lines.filter((l) => l.item === item && (!lineWh(order, l, 'out') || lineWh(order, l, 'out') === whCode || outWs.has(lineWh(order, l, 'out')))).reduce((a, l) => a + openK(order, l, 'out'), 0)
      - ls.filter((l) => stockById.get(l.stockId)?.item === item).reduce((a, l) => a + Math.abs(num(l.kg)), 0));
  // Lấy tối đa `need` kg từ 1 dòng tồn (làm tròn lên theo bao)
  const takeFrom = (x, need) => {
    const kgPerBag = num(x.bags) ? num(x.kg) / num(x.bags) : 0;
    const bags = !kgPerBag ? num(x.bags) : Math.min(num(x.bags), Math.ceil(need / kgPerBag - 1e-9));
    const k = num(x.bags) ? bags / num(x.bags) : 1;
    return { ...stockLine(), stockId: x._id, bags, pallets: r3(num(x.pallets) * k), kg: r3(num(x.kg) * k) };
  };
  // Vị trí chọn không đủ số lượng đơn: lấy hết vị trí đó và gợi ý thêm vị trí kế tiếp theo ngày nhập (FIFO), người dùng đổi được
  const setTopped = (ls0) => {
    let ls = ls0.slice(0, 30);
    const added = [];
    if (type === 'out' && order) {
      const used = new Set(ls.map((l) => l.stockId).filter(Boolean));
      const items = [...new Set(ls.map((l) => stockById.get(l.stockId)?.item).filter(Boolean))];
      const htcLast = (r) => (r.goodsStatus === 'HTC' ? 1 : 0);
      for (const item of items) {
        let need = needFor(item, ls);
        if (need <= 0.001) continue;
        const want = order.lines.find((l) => l.item === item)?.goodsStatus;
        const cands = stock.filter((r) => r.item === item && (r.warehouse === whCode || outWs.has(r.warehouse)) && !used.has(r._id) && num(r.bags) > 0 && !blocked(r)
          && coOk(r, order.company) && (!want || r.goodsStatus === want || r.goodsStatus === 'HTC'))
          .sort((a, b) => ownFirst(order.company || '')(a, b) || htcLast(a) - htcLast(b) || pickCmp(a, b));
        for (const r of cands) {
          if (need <= 0.001 || ls.length >= 30) break;
          const nl = takeFrom(r, need);
          // Chèn ngay sau dòng cuối cùng của mã hàng này
          const at = ls.map((l) => stockById.get(l.stockId)?.item).lastIndexOf(item) + 1;
          ls = [...ls.slice(0, at), nl, ...ls.slice(at)];
          used.add(r._id);
          need -= num(nl.kg);
          added.push(`${item} ở ${r.location} (nhập ${fmtDate(r.inDate)}, ${fmtNum(nl.kg, 2)} kg)`);
        }
      }
    }
    setLines(ls);
    if (added.length) setFillNote(`Vị trí đã chọn không đủ số lượng đơn: đã lấy hết vị trí đó và gợi ý thêm theo ngày nhập: ${added.join('; ')}. Bấm "Đổi" ở dòng gợi ý nếu muốn lấy vị trí khác.`);
  };
  // Chọn dòng tồn ở ô chọn của 1 dòng phiếu xuất theo đơn
  const pickOutStock = (i, x) => {
    const others = lines.filter((_, j) => j !== i);
    const need = needFor(x.item, others);
    if (need === Infinity) return setLine(i, { stockId: x._id, bags: '', pallets: '', kg: '', kgTxt: undefined });
    // Đổi vị trí / lot của dòng đang gắn dòng đơn: giữ dòng đơn đó (cùng mã hàng)
    const old = lines[i];
    const keepNo = old.orderLine != null && stockById.get(old.stockId)?.item === x.item ? { orderLine: old.orderLine, ...(old.orderId ? { orderId: old.orderId } : {}) } : {};
    setTopped(lines.map((l, j) => (j === i ? { ...(need > 0.001 ? takeFrom(x, need) : { ...stockLine(), stockId: x._id }), ...keepNo } : l)));
  };
  // Sức chứa vị trí (phiếu nhập): dòng vượt chỗ trống phải chia dòng hoặc tích xác nhận
  const caps = type === 'in' ? capacityCheck(lines, locations, itemMap) : [];
  const [overOk, setOverOk] = useState(false);

  // Dòng tồn sắp xếp FIFO (nhập trước xuất trước), trong 1 vị trí lot ít trước
  const stockRows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return stock
      .filter((r) => coOk(r))
      .filter((r) => !f || [r.item, r.itemName, r.lot, r.location, r.company].join(' ').toLowerCase().includes(f))
      .sort((a, b) => String(a.item).localeCompare(String(b.item)) || ownFirst(head.company)(a, b) || pickCmp(a, b));
  }, [stock, filter, head.company, crossCo, anyGrp, canCross, pickCmp]); // eslint-disable-line react-hooks/exhaustive-deps
  const stockById = useMemo(() => new Map(stock.map((r) => [r._id, r])), [stock]);
  // Xuất theo SO / xuất lẻ: chỉ KTC, DGC (tình trạng cho phép xuất). Xuất theo STO (chuyển kho): mọi tình trạng, kể cả HTC
  const isSTO = order?.type === 'STO';
  // Hàng HTC xuất bán không bị khóa: khi lưu phiếu, phần HTC tự vào đề nghị giải chấp và đổi tình trạng ngay
  // Hàng HTC của pháp nhân khác công ty xuất: chỉ khóa khi pháp nhân đó KHÔNG cùng chủ. Công ty cùng chủ (VAP/PLA/DAM):
  // xuất được (LE 16/12/2026) — phiếu lưu Chờ giải chấp, đề nghị giải chấp lập cho pháp nhân đang cầm cố, giải chấp xong mới ghi xuất + chuyển pháp nhân
  const htcOtherCo = (r) => type === 'out' && !isSTO && r?.goodsStatus === 'HTC' && !!head.company && !!r.company && r.company !== head.company && !(canCross && grp.has(r.company));
  const releasable = (r) => type === 'out' && !isSTO && r?.goodsStatus === 'HTC' && !htcOtherCo(r);
  // Hàng ở khu hàng block: không bán được, chỉ chuyển kho / chuyển vị trí
  const blockLocs = useMemo(() => blockLocSet(locations), [locations]);
  const isRTV = order?.type === 'RTV';
  const blocked = (r) => type === 'out' && !isSTO && (htcOtherCo(r) || (!isRTV && inBlockLoc(r, blockLocs)) || (!releasable(r) && statusMap.get(r.goodsStatus)?.allowOutbound === false));
  // Lập phiếu xuất từ Dự kiến xuất kho của Sale (xem bên dưới)
  const [shipPlan, setShipPlan] = useState(null);
  // Tồn của công ty xuất ở kho này không đủ cho phần cần xuất: cảnh báo, gợi ý lấy tồn công ty cùng chủ (chuyển pháp nhân)
  const coShort = useMemo(() => {
    if (type !== 'out' || !order || isSTO || !head.company || !whCode || stockLoading) return [];
    const byPlan = shipPlan && shipPlan.orderId === order.id;
    const need = new Map();
    const Ws = new Set([whCode, ...memWhs(outWh)]);
    for (const ol of order.lines) {
      if (lineWh(order, ol, 'out') && !Ws.has(lineWh(order, ol, 'out'))) continue;
      const k = byPlan ? (shipPlan.lines || []).filter((x) => x.orderLine === ol.no && (!shipPlan.ship || (x.shipCode || '') === shipPlan.ship)).reduce((a, x) => a + planLeft(x), 0)
        : openK(order, ol, 'out');
      if (k > 0.001) need.set(ol.item, (need.get(ol.item) || 0) + k);
    }
    // Đã chọn nhiều hơn (sửa tay): lấy theo số trên phiếu
    for (const l of lines) {
      const r = stockById.get(l.stockId);
      if (r && need.has(r.item)) need.set(r.item, Math.max(need.get(r.item), lines.filter((x) => stockById.get(x.stockId)?.item === r.item).reduce((a, x) => a + Math.abs(num(x.kg)), 0)));
    }
    const res = [];
    for (const [item, kg] of need) {
      const rs = stock.filter((r) => r.item === item && Ws.has(r.warehouse) && !blocked(r));
      const own = rs.filter((r) => (r.company || '') === head.company).reduce((a, r) => a + num(r.kg), 0);
      if (own + 0.001 >= kg) continue;
      const others = {};
      rs.filter((r) => (r.company || '') !== head.company && grp.has(r.company || '')).forEach((r) => { others[r.company] = (others[r.company] || 0) + num(r.kg); });
      res.push({ item, need: kg, own, others });
    }
    return res;
  }, [type, order, isSTO, head.company, whCode, outWh, stockLoading, stock, lines, shipPlan, grp]); // eslint-disable-line react-hooks/exhaustive-deps
  // Xuất thiếu so với DO: kho không đủ tồn xuất được (hư hỏng, khóa xuất…) → phiếu xuất đúng số đang chọn,
  // phần thiếu mặc định trả về SO (DO đóng, SO còn mở phần đó) hoặc giữ trên DO chờ xuất tiếp
  const [shortMode, setShortMode] = useState('so');
  const doShort = useMemo(() => {
    if (type !== 'out' || !order || isSTO) return [];
    const res = [];
    const plansOf = [];
    if (shipPlan && shipPlan.orderId === order.id) {
      const need = shipPlan.need || Object.fromEntries((shipPlan.lines || []).filter((x) => !shipPlan.ship || (x.shipCode || '') === shipPlan.ship).map((x) => [x.orderLine, planLeft(x)]));
      plansOf.push({ o: order, need, planIds: shipPlan.planIds || [shipPlan.id], main: true });
    }
    for (const e of extra) {
      const o = orders.find((x) => x.id === e.orderId);
      if (o && e.plan && (e.planIds || []).length) plansOf.push({ o, need: e.plan, planIds: e.planIds, main: false });
    }
    for (const { o, need, planIds, main } of plansOf) {
      const byItem = new Map();
      for (const [no, kg] of Object.entries(need || {})) {
        const ol = o.lines.find((x) => String(x.no) === String(no));
        if (ol && num(kg) > 0.001) byItem.set(ol.item, (byItem.get(ol.item) || 0) + num(kg));
      }
      const mine = lines.filter((l) => (l.orderId ? l.orderId === o.id : main));
      for (const [item, needKg] of byItem) {
        const got = mine.filter((l) => stockById.get(l.stockId)?.item === item).reduce((a, l) => a + Math.abs(num(l.kg)), 0);
        const miss = needKg - got;
        if (miss > Math.max(1, needKg * 0.005)) res.push({ orderId: o.id, planIds, item, itemName: o.lines.find((x) => x.item === item)?.itemName || '', need: needKg, got, miss });
      }
    }
    return res;
  }, [type, order, isSTO, shipPlan, extra, orders, lines, stockById]);
  // Dòng phiếu đang lấy tồn của công ty khác công ty xuất
  const crossPicked = type === 'out' && head.company ? lines.map((l) => stockById.get(l.stockId)).filter((r) => r && (r.company || '') && r.company !== head.company) : [];
  const pickPlate = (v) => {
    // Xe đã khai trong danh mục Xe: tự điền tài xế thường chạy (họ tên, CCCD, ĐT); tài xế khác thì sửa lại sau
    const f = vehicleFill(v, vehicles, drivers, carriers);
    // Xe thuê ngoài có thể trùng số với xe của đơn vị khác: chỉ điền đơn vị vận tải khi còn trống
    setHead((h) => ({ ...h, plate: normPlate(v), ...(f && !h.carrier ? { carrier: f.carrier, carrierName: f.carrierName || h.carrierName } : {}), ...(f?.driver || {}) }));
  };
  const pickCarrier = (v) => { const c = carriers.find((x) => x.code === v); setHead((h) => ({ ...h, carrier: v, carrierName: c ? c.name : h.carrierName, carrierAuto: false })); };
  // Đơn vị vận tải tự lấy từ đơn khi danh mục chưa tải xong: điền tên khi có
  useEffect(() => {
    if (!head.carrier || head.carrierName) return;
    const c = carriers.find((x) => x.code === head.carrier);
    if (c) setHead((h) => ({ ...h, carrierName: c.name }));
  }, [head.carrier, head.carrierName, carriers]);
  const pickDriver = (v) => { const d = drivers.find((x) => x.idCard === v); setHead((h) => ({ ...h, idCard: v, ...(d ? { driverName: d.name || '', driverPhone: d.phone || '' } : {}) })); };

  const parties = (type === 'in' && !['SO', 'DRT'].includes(source)) || isRTV ? suppliers : soldto;
  // Pháp nhân xuất hóa đơn theo hợp đồng của khách (VAP / PLA / VAP/PLA): nhắc trên phiếu xuất, lệch thì cảnh báo (không chặn)
  const invEntity = type === 'out' && !isSTO && !isRTV ? soldto.find((x) => x.code === head.partyCode)?.invoiceEntity || '' : '';
  // Mã công ty có thể dài hơn tên pháp nhân trên hợp đồng (VAPC ~ VAP, PLAC ~ PLA)
  const invOk = !invEntity || !head.company || invEntity.split('/').some((e) => e && head.company.toUpperCase().startsWith(e.toUpperCase()));
  // Phiếu có dòng tồn của pháp nhân khác công ty xuất: người lập chọn có chuyển pháp nhân hay không.
  // Không chuyển = khách ký hợp đồng với cả 2 pháp nhân, mỗi pháp nhân tự xuất hóa đơn phần hàng của mình (vẫn 1 phiếu xuất / 1 phiếu soạn)
  const [xferPick, setXferPick] = useState(''); // '' = theo mặc định, 'yes' | 'no'
  const crossCos = [...new Set(crossPicked.map((r) => r.company))];
  const invHas = (co) => !!invEntity && invEntity.split('/').some((e) => e && String(co || '').toUpperCase().startsWith(e.toUpperCase()));
  const xferDefault = crossCos.length && crossCos.every(invHas) && invHas(head.company) ? 'no' : 'yes';
  const xfer = xferPick || xferDefault;
  const invText = { VAP: 'Hóa đơn chỉ xuất pháp nhân VAP', PLA: 'Hóa đơn chỉ xuất pháp nhân PLA', 'VAP/PLA': 'Hóa đơn xuất cả hai pháp nhân VAP/PLA' }[invEntity] || invEntity;
  // Lập phiếu xuất từ Dự kiến xuất kho của Sale: ?plan=DK…&ship=mã giao → chọn sẵn đơn, số lượng từng dòng, mã giao
  // ?plans=DK1,DK2: 1 xe đi nhiều dự kiến (nhiều SO cùng khách, cùng công ty xuất): đơn đầu là đơn chính, các đơn sau gộp thêm
  const planParam = type === 'out' ? params.get('plans') || params.get('plan') || '' : '';
  const shipParam = params.get('ship');
  const [groupPlans, setGroupPlans] = useState([]);
  useEffect(() => {
    if (!planParam || ordersLoading || shipPlan?.key === planParam) return;
    const ids = [...new Set(planParam.split(',').map((x) => x.trim()).filter(Boolean))];
    Promise.all(ids.map((pid) => getDoc(doc(db, 'shipPlans', pid)))).then((snaps) => {
      const miss = snaps.find((s) => !s.exists());
      if (miss) return setErr(`Không tìm thấy dự kiến xuất ${miss.id}.`);
      const ps = snaps.map((s) => ({ ...s.data(), id: s.id }));
      const closed = ps.find((p) => !OPEN_PLAN.includes(p.status));
      if (closed) return setErr(`Dự kiến xuất ${closed.id} đã ${closed.status === 'cancelled' ? 'hủy' : 'lập phiếu xuất xong'}.`);
      const p0 = ps[0];
      const other = ps.find((p) => p.partyCode !== p0.partyCode || (p.company || '') !== (p0.company || ''));
      if (other) return setErr(`Chỉ gộp 1 xe các dự kiến cùng khách hàng và cùng công ty xuất: ${p0.id} (${p0.partyCode}, ${p0.company || 'chưa có công ty'}) khác ${other.id} (${other.partyCode}, ${other.company || 'chưa có công ty'}).`);
      // Số cần xuất theo từng SO (nhiều dự kiến cùng 1 SO thì cộng dồn)
      const byOrder = new Map();
      for (const p of ps) {
        const ls = (p.lines || []).filter((l) => planLeft(l) > 0.001 && (shipParam == null || (l.shipCode || '') === shipParam));
        if (!ls.length) continue;
        const cur = byOrder.get(p.orderId) || { orderId: p.orderId, plan: {}, planIds: [], ship: ls[0].shipCode || '' };
        ls.forEach((l) => { cur.plan[l.orderLine] = (cur.plan[l.orderLine] || 0) + planLeft(l); });
        cur.planIds.push(p.id);
        byOrder.set(p.orderId, cur);
      }
      const list = [...byOrder.values()];
      if (!list.length) return setErr(`Dự kiến xuất ${ids.join(', ')} không còn dòng nào cần xuất.`);
      const [first, ...rest] = list;
      const main = ps.find((p) => p.id === first.planIds[0]);
      setShipPlan({ ...main, key: planParam, ship: first.ship, planIds: first.planIds, need: first.plan });
      setGroupPlans(ps);
      // Dự kiến của Sale chưa xác nhận DO: chưa lập phiếu xuất được
      const sp = ps.find((p) => p.kind === 'sale');
      if (sp) return setErr(`${sp.id} là dự kiến xuất của Sale, chưa xác nhận DO. Kế toán kho mở Dự kiến xuất kho (Sale) → ✔ Xác nhận DO (chọn kho, vận tải) rồi mới lập phiếu xuất.`);
      // Kho xuất kế toán kho đã chọn trên DO: 1 kho cho mọi dòng thì chọn sẵn kho đó
      const doWhs = [...new Set(ps.flatMap((p) => (p.lines || []).filter((l) => planLeft(l) > 0.001).map((l) => l.warehouse || '')))];
      const doWh = doWhs.length === 1 && doWhs[0] ? doWhs[0] : '';
      pickOrder(first.orderId, { plan: first.plan, force: true, ...(doWh ? { wh: doWh } : {}), extra: rest.map((e) => ({ orderId: e.orderId, plan: e.plan, planIds: e.planIds })) });
      setHead((h) => ({ ...h, shipCode: first.ship || h.shipCode, note: h.note || [...new Set(ps.map((p) => p.note).filter(Boolean))].join('; ') }));
      setFillNote(`Lập theo DO ${ps.map((p) => p.id).join(', ')}${list.length > 1 ? ` (1 xe gộp ${list.length} đơn: ${list.map((e) => e.orderId).join(', ')})` : ''}.`);
    }).catch((e) => setErr(e.message));
  }, [planParam, shipParam, ordersLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mã giao của khách: chỉ có 1 mã thì luôn mặc định mã đó; nhiều mã thì bắt buộc chọn
  const shipOpts = useMemo(() => (type === 'out' && head.partyCode ? shipto.filter((s) => s.customerCode === head.partyCode) : []), [type, head.partyCode, shipto]);
  const shipRequired = shipOpts.length > 1 && !['STO', 'RTV'].includes(order?.type);
  useEffect(() => {
    if (shipOpts.length === 1 && head.shipCode !== shipOpts[0].shipCode && !shipto.some((s) => s.shipCode === head.shipCode && s.customerCode === head.partyCode)) setHead((h) => ({ ...h, shipCode: shipOpts[0].shipCode }));
  }, [shipOpts]); // eslint-disable-line react-hooks/exhaustive-deps
  const changeSource = (v) => {
    setSource(v); setFillNote(''); setErr(''); setExtra([]); setQueue([]); setQueueN(0);
    setHead((h) => ({ ...h, orderId: '', partyCode: '', partyName: '', refNo: '' }));
    setLines([newLine()]);
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!wh) return setErr(type === 'out' ? 'Chọn kho xuất ở từng mã hàng (ô Kho cạnh mã hàng trong bảng Hàng xuất).' : 'Chọn kho.');
    if (type === 'in' && !head.company) return setErr('Chọn công ty chủ hàng.');
    if (type === 'out' && !head.company) return setErr('Chọn Công ty xuất (pháp nhân xuất hóa đơn) — phiếu xuất không còn mặc định công ty.');
    if (type === 'in' && ['PO', 'direct'].includes(source) && !buysInto(wh.code))
      return setErr(`Kho ${wh.code} không nhận hàng mua. Hàng mua (PO, nhập trực tiếp) chỉ nhập vào: ${buyWhText()}. Kho này nhập bằng chuyển kho (STO) hoặc khách trả hàng.`);
    if (type === 'in' && source === 'direct' && !head.partyCode.trim()) return setErr('Chọn nhà cung cấp (bấm + để thêm nhà cung cấp mới).');
    if (type === 'in' && source !== 'direct' && !head.orderId) return setErr(`Chọn ${{ PO: 'đơn mua (PO)', STO: 'lệnh chuyển kho (STO)', SO: 'đơn bán (SO) của hàng trả về', DRT: 'SO trả hàng (DRT)' }[source]}.`);
    if (type === 'adjust' && !head.reason) return setErr('Chọn lý do điều chỉnh.');
    if (ex.missing()) return setErr(`Vui lòng nhập: ${ex.missing()}`);
    if (type === 'out' && !legalOrder && !roleIs('thu_kho')) return setErr('Kế toán chỉ lập được phiếu xuất chuyển pháp nhân (theo SO loại CPN). Phiếu xuất bán do thủ kho / quản trị lập.');
    if (legalOrder && lines.some((l) => { const r = stockById.get(l.stockId); return r && ((r.company || '') !== legalOrder.company || r.goodsStatus === 'HTC'); }))
      return setErr(`Chuyển pháp nhân: chỉ chọn tồn của ${legalOrder.company}, không chọn hàng HTC (đang cầm cố). Bỏ các dòng đó ra.`);
    if (type === 'out' && !legalOrder && shipRequired && !head.shipCode) return setErr(`Khách hàng ${head.partyCode} có ${shipOpts.length} mã giao hàng: chọn mã giao (Giao đến).`);
    if (type === 'out' && head.shipCode && shipOpts.length && !shipOpts.some((s) => s.shipCode === head.shipCode)) return setErr(`Mã giao ${head.shipCode} không thuộc khách hàng ${head.partyCode}.`);
    if (type === 'out' && !legalOrder) { const pe = palletError(pal, head, 'out', { managed: palletManaged(wh) }); if (pe) { setOpenBox('pal'); return setErr(pe); } }
    // Phiếu nhập: quản trị lập có thể chưa biết loại pallet; thủ kho kiểm tra, chọn khi nhận hàng
    // Phiếu nhập ghi tồn ngay khi lưu (mọi kho, kể cả Đức Hòa), nên phải đủ vị trí, loại pallet
    const oneStep = type === 'in';
    // Hàng Kiện chưa biết loại pallet: cho lưu trước để in nhãn, nhắc chọn loại pallet sau (Phiếu kho → ⚠ Chưa chọn loại pallet)
    const palLater = palletLater(pal, head, type, { managed: palletManaged(wh) });
    // Thông tin vận tải không bắt buộc: bổ sung sau ở Phiếu kho → mở phiếu → Sửa thông tin vận tải
    const out = [];
    for (const [i, l] of lines.entries()) {
      const no = `Dòng ${i + 1}: `;
      if (type === 'in') {
        if (!l.item || !itemMap.has(l.item)) return setErr(no + 'chọn mã hàng có trong danh mục.');
        // Vị trí: thủ kho chọn khi nhận hàng (quản trị lập phiếu có thể để trống)
        if (oneStep && !String(l.location || '').trim()) return setErr(no + `chọn vị trí (phiếu nhập ghi tồn ngay khi lưu).`);
        if (!num(l.kg) && !num(l.bags) && !num(l.pallets)) return setErr(no + 'nhập số kg, pallet hoặc số bao.');
        if (l.goodsStatus === 'HTC' && !l.pledgee) return setErr(no + 'hàng HTC cần chọn bên nhận thế chấp.');
        if (lotRequired(itemMap.get(l.item)) && !String(l.lot || '').trim()) return setErr(no + `mã ${l.item} bắt buộc quản lý lot: nhập số lot.`);
        // Số pallet chiếm vị trí: chưa nhập thì quy đổi từ kg / bao; vị trí có sức chứa mà không quy đổi được thì bắt nhập
        const inPallets = estPallets(itemMap.get(l.item), l);
        if (!inPallets && hasCapacity(locations.find((x) => x.code === l.location)))
          return setErr(no + `nhập số pallet (vị trí ${l.location} tính sức chứa theo pallet; mã ${l.item} chưa khai báo quy cách bao/pallet để tự quy đổi).`);
        out.push({ ...(l.orderLine != null ? { orderLine: l.orderLine } : {}), ...(l.orderId ? { _oid: l.orderId } : {}), ...(l.toBlock ? { toBlock: true } : {}), item: l.item, itemName: itemMap.get(l.item).name, lot: l.lot.trim(), mfgDate: l.mfgDate, expDate: l.expDate,
          location: l.location, goodsStatus: l.goodsStatus, pledgee: l.goodsStatus === 'HTC' ? l.pledgee : '', company: l.company || head.company,
          bags: num(l.bags), pallets: inPallets, kg: num(l.kg), ...(hasPack(l) ? { pack: l.pack } : {}) });
        continue;
      }
      const r = stockById.get(l.stockId);
      // Phiếu xuất: dòng "+ Lot khác" chưa chọn tồn thì bỏ qua (còn dòng khác đã chọn)
      if (!r && type === 'out' && lines.some((x) => stockById.get(x.stockId))) continue;
      if (!r) return setErr(no + 'chọn dòng tồn.');
      if (blocked(r)) return setErr(no + `hàng ${r.goodsStatus} bị khóa xuất kho.`);
      const sign = type === 'adjust' && l.sign === '-' ? -1 : 1;
      if (!num(l.kg) && !num(l.bags) && !num(l.pallets)) return setErr(no + 'nhập số lượng.');
      if (type === 'move' && (!l.toLocation || l.toLocation === r.location)) return setErr(no + 'chọn vị trí mới khác vị trí cũ.');
      if (type === 'status' && (!l.toStatus || l.toStatus === r.goodsStatus)) return setErr(no + 'chọn tình trạng mới.');
      if (type === 'status' && l.toStatus === 'HTC' && !l.toPledgee) return setErr(no + 'chọn bên nhận thế chấp.');
      out.push({
        ...(l.orderLine != null ? { orderLine: l.orderLine } : {}),
        ...(releasable(r) ? { _rel: r } : {}),
        ...(type === 'out' ? { _wh: r.warehouse } : {}),
        ...(l.orderId ? { _oid: l.orderId } : {}),
        item: r.item, itemName: r.itemName || '', lot: r.lot || '', mfgDate: r.mfgDate || '', expDate: r.expDate || '', inDate: r.inDate || '',
        location: r.location, goodsStatus: r.goodsStatus, pledgee: r.pledgee || '', company: r.company || '',
        bags: sign * num(l.bags), pallets: sign * num(l.pallets), kg: sign * num(l.kg),
        ...(type === 'move' ? { toLocation: l.toLocation } : {}),
        ...(type === 'status' ? { toStatus: l.toStatus, toPledgee: l.toStatus === 'HTC' ? l.toPledgee : '' } : {}),
      });
    }
    if (type === 'in' && caps.some((c) => c?.over) && !overOk) return setErr(`${OVER_CAP_MSG}. Chia thành nhiều dòng hoặc tích "${OVER_CAP_CONFIRM}".`);
    // Gắn từng dòng phiếu vào dòng đơn SO/PO cùng mã hàng
    // 1 xe nhiều SO: dòng của SO gộp thêm (đã ghi số đơn) gắn vào SO đó; dòng chưa ghi đơn thì gắn đơn chính, mã hàng không có trong đơn chính thì tìm ở SO gộp thêm
    const parts = new Map(); // số đơn → { order, lines }
    if (head.orderId) {
      if (!order) return setErr(`Đơn ${head.orderId} không còn mở.`);
      const exOrders = extra.map((e) => orders.find((o) => o.id === e.orderId));
      const gone = extra.find((e, i) => !exOrders[i]);
      if (gone) return setErr(`Đơn gộp thêm ${gone.orderId} không còn mở (đã ${type === 'in' ? 'nhận' : 'giao'} đủ / đóng): bỏ đơn đó ra.`);
      const all = [order, ...exOrders];
      // 14/12/2026: mọi SO phải qua DO (lệnh giao hàng) rồi mới lập phiếu xuất: phiếu xuất SO chỉ lập từ Danh sách DO
      if (type === 'out') {
        const doOf = (oid) => (shipPlan && shipPlan.orderId === oid ? shipPlan.planIds || [shipPlan.id] : (() => { const e = extra.find((x) => x.orderId === oid); return e ? e.planIds || (e.planId ? [e.planId] : []) : []; })());
        const noDo = all.filter((o) => o.type === 'SO' && !doOf(o.id).length);
        if (noDo.length) return setErr(`${noDo.map((o) => o.id).join(', ')} chưa có DO. Mọi SO phải lập DO (lệnh giao hàng) trước: vào Danh sách đơn hàng xuất kho DO, bấm 📤 Lập phiếu xuất ở dòng DO.`);
      }
      const used = {};
      const st = (l) => (type === 'out' ? (l._rel ? [releaseStatusOfWh(warehouses.find((w) => w.code === l._wh) || wh), 'HTC'] : l.goodsStatus) : '');
      // Phiếu xuất nhiều kho: gắn dòng đơn theo kho của dòng tồn; dòng đơn ghi kho khác (người lập đã chọn kho khác) thì gắn theo mã hàng
      const whOf = (l) => (type === 'out' ? l._wh : whCode);
      for (const [i, l] of out.entries()) {
        let o = l._oid ? all.find((x) => x.id === l._oid) : order;
        if (!o) return setErr(`Dòng ${i + 1}: đơn ${l._oid} không còn trong phiếu.`);
        const u = (used[o.id] ||= {});
        const keep = o.lines.find((x) => x.no === l.orderLine && x.item === l.item);
        // 1 mã hàng có nhiều dòng đơn còn mở (vd. 2 đơn giá): không tự đoán dòng, bắt chọn để trừ đúng dòng / đúng giá
        const amb = keep ? [] : ambiguousOrderLines(o, l.item, u, type, { warehouse: whOf(l), status: st(l) });
        if (amb.length) return setErr(`Dòng ${i + 1}: mã hàng ${l.item} có ${amb.length} dòng trong đơn ${o.id} (dòng ${amb.map((x) => x.no).join(', ')}, có thể khác đơn giá / mã giao). Chọn ô "Trừ vào dòng ${o.type}" ở dòng phiếu để trừ đúng dòng.`);
        l.orderLine = keep ? keep.no : matchOrderLine(o, l.item, u, type, { warehouse: whOf(l), status: st(l) });
        if (l.orderLine == null && type === 'out') l.orderLine = matchOrderLine(o, l.item, u, type, { status: st(l) });
        if (l.orderLine == null && !l._oid && exOrders.length) {
          for (const eo of exOrders) {
            const no2 = matchOrderLine(eo, l.item, (used[eo.id] ||= {}), type, { warehouse: whOf(l), status: st(l) }) ?? (type === 'out' ? matchOrderLine(eo, l.item, (used[eo.id] ||= {}), type, { status: st(l) }) : null);
            if (no2 != null) { o = eo; l.orderLine = no2; break; }
          }
        }
        if (l.orderLine == null) return setErr(`Dòng ${i + 1}: mã hàng ${l.item}${type === 'out' ? ` (${l.goodsStatus})` : ''} không có trong đơn ${all.map((x) => x.id).join(', ')} cho kho ${whCode} (kiểm tra kho xuất, TTHH của dòng đơn).`);
        (used[o.id] ||= {})[l.orderLine] = (used[o.id][l.orderLine] || 0) + Math.abs(num(l.kg));
        delete l._oid;
        if (!parts.has(o.id)) parts.set(o.id, { order: o, lines: [] });
        parts.get(o.id).lines.push(l);
      }
      // Phiếu nhập: không vượt phần còn phải nhập sau khi trừ các phiếu đã lập đang chờ thủ kho nhận (từng đơn của phiếu gộp)
      for (const o2 of all) {
        const pend = type === 'in' && !isReturn(o2, type) ? pendIn.get(o2.id) : null;
        if (!pend) continue;
        for (const [no, kg] of Object.entries(used[o2.id] || {})) {
          const ol = o2.lines.find((x) => String(x.no) === String(no));
          const max = openK(o2, ol, 'in') * (1 + num(o2.tolerancePct) / 100);
          if (kg > max + 0.5) return setErr(`${ol.item}: đơn ${o2.id} chỉ còn ${fmtNum(max, 2)} kg chưa lập phiếu (đã có phiếu chờ thủ kho nhận: ${pend.ids.join(', ')}).`);
        }
      }
    }
    out.forEach((l) => delete l._oid);
    // Hàng HTC trong phiếu xuất bán: phiếu lưu "Chờ giải chấp" (in, soạn hàng được; tồn chưa trừ),
    // nhân viên lập lệnh giải chấp gộp nhiều đơn ở Kho → Đề nghị giải chấp → Chờ giải chấp, lúc đó phiếu mới ghi xuất kho
    // Chuyển pháp nhân: dòng lấy tồn của công ty khác công ty xuất. Phiếu giao vẫn mang tên công ty xuất;
    // hệ thống báo cho kế toán (chuông 🔔) để làm chuyển đổi trên phần mềm kế toán
    if (!legalOrder && !invOk && !window.confirm(`Khách ${head.partyCode}: ${invText}, nhưng công ty xuất của phiếu là ${head.company}.\nVẫn lập phiếu xuất với công ty ${head.company}?`)) return;
    const crossAll = type === 'out' && head.company && !legalOrder ? out.filter((l) => l.company && l.company !== head.company) : [];
    const noXfer = crossAll.length > 0 && xfer === 'no';
    const cross = noXfer ? [] : crossAll;
    if (noXfer && !window.confirm(`Phiếu có hàng của ${[...new Set(crossAll.map((l) => l.company))].join(', ')} và chọn KHÔNG CHUYỂN PHÁP NHÂN: mỗi pháp nhân tự xuất hóa đơn phần hàng của mình, không báo kế toán chuyển pháp nhân.\nVẫn lập 1 phiếu xuất, 1 phiếu soạn. Tiếp tục?`)) return;
    if (cross.length) {
      const by = {};
      cross.forEach((l) => { by[l.company] = (by[l.company] || 0) + Math.abs(num(l.kg)); });
      const txt = Object.entries(by).map(([c, k]) => `${c} ${fmtNum(k, 2)} kg`).join(', ');
      if (!window.confirm(`${coShort.length && !anyGrp ? `${CO_SHORT_MSG}.\n\n` : ''}Phiếu xuất của công ty ${head.company} có ${cross.length} dòng lấy tồn của công ty khác: ${txt}.\n`
        + `Đây là CHUYỂN PHÁP NHÂN: phiếu giao hàng vẫn mang tên ${head.company}, tồn trừ đúng công ty đã chọn. `
        + `Hệ thống sẽ gửi thông báo cho kế toán (chuông 🔔) để thực hiện chuyển đổi trên phần mềm kế toán. Tiếp tục?`)) return;
    }
    const rel = out.filter((l) => l._rel);
    if (rel.length && !window.confirm(`Phiếu có ${rel.length} dòng hàng HTC (${fmtNum(rel.reduce((a, l) => a + num(l.kg), 0), 2)} kg).\n`
      + `Phiếu sẽ lưu ở trạng thái CHỜ GIẢI CHẤP: in phiếu, soạn hàng được nhưng chưa trừ tồn. Vào Đề nghị giải chấp → Chờ giải chấp để tạo lệnh giải chấp (gộp nhiều đơn). Tiếp tục?`)) return;
    const shortTotal = doShort.reduce((a, x) => a + x.miss, 0);
    if (legalOrder && !window.confirm(`CHUYỂN PHÁP NHÂN ${legalOrder.company} → ${legalOrder.partyCode}: ${out.length} dòng, ${fmtNum(out.reduce((a, l) => a + Math.abs(num(l.kg)), 0), 2)} kg.\n`
      + `Hàng giữ nguyên kho, vị trí, lot; tồn ${legalOrder.company} giảm, tồn ${legalOrder.partyCode} tăng đúng số này. Kế toán nhận thông báo 🔔. Tiếp tục?`)) return;
    if (shortTotal > 0 && !window.confirm(`Phiếu xuất thiếu ${fmtNum(shortTotal, 2)} kg so với DO (${doShort.map((x) => `${x.item} ${fmtNum(x.miss, 2)} kg`).join(', ')}).\n`
      + (shortMode === 'so' ? 'Phần thiếu sẽ TRẢ VỀ SO: DO đóng sau phiếu này, SO còn mở phần thiếu để lập DO mới. Tiếp tục?' : 'Phần thiếu GIỮ TRÊN DO: DO chờ lập phiếu xuất tiếp. Tiếp tục?'))) return;
    setBusy(true);
    const ids = [];
    try {
      const direct = type === 'in' && source === 'direct';
      const directPO = direct ? { company: head.company, date: head.date, partyCode: head.partyCode.trim(), partyName: head.partyName.trim(), refNo: head.refNo.trim(),
        tolerancePct: 0, note: head.note.trim() } : null;
      // Phiếu nhập ghi tồn ngay (nhập trực tiếp: lập PO luôn theo số nhập)
      const mk = type === 'in' ? (m) => postMovement(m, { email, name }, { newOrder: directPO }) : (m) => (m.lines.some((l) => l._rel) ? createWaitingOut : postMovement)(
        { ...m, lines: m.lines.map(({ _rel, ...l }) => l) }, { email, name });
      const base = {
        type, warehouse: wh.code, company: head.company || '', date: head.date, tripId: head.tripId || '',
        ...(type === 'in' ? { source } : {}),
        partyCode: head.partyCode.trim(), partyName: head.partyName.trim(), shipCode: head.shipCode,
        reason: head.reason, note: head.note.trim(), ...ex.values(),
        ...(noXfer ? { noTransfer: true } : {}),
        ...(type === 'out' ? Object.fromEntries(Object.keys(EMPTY_TRANSPORT).map((k) => [k, legalOrder ? '' : String(head[k] || '').trim()])) : {}),
        ...(type === 'in' ? Object.fromEntries(Object.keys(IN_TRANSPORT).map((k) => [k, String(head[k] || '').trim()])) : {}),
        ...(type === 'out' && !legalOrder ? cleanPallets(pal, head, 'out', { managed: palletManaged(wh) }) : {}),
        // Chuyển pháp nhân: công ty mua nhận tồn tại chỗ (lib/stock.js effectsOf)
        ...(legalOrder ? { toCompany: legalOrder.partyCode, legalTransfer: true, shipCode: '', palletMode: '', pallets: [] } : {}),
        ...(type === 'in' ? cleanPallets(pal, head, 'in', { managed: palletManaged(wh) }) : {}),
        ...((type === 'in' || type === 'out') && !legalOrder ? { handling: cleanHandling(handling, out) } : {}),
      };
      // Dự kiến xuất đang lập theo của từng SO
      const planIdsOf = (oid) => (shipPlan && shipPlan.orderId === oid ? shipPlan.planIds || [shipPlan.id] : extra.find((e) => e.orderId === oid)?.planIds || []);
      let pieces = parts.size > 1 ? [...parts.values()] : [{ order: head.orderId ? order : null, lines: out }];
      // Phiếu xuất 1 xe lấy hàng ở nhiều kho: mỗi đơn × mỗi kho 1 phiếu con (tồn trừ đúng kho), chung 1 số phiếu gộp
      if (type === 'out') {
        pieces = pieces.flatMap((pc) => {
          const by = new Map();
          for (const l of pc.lines) { const w = l._wh || wh.code; if (!by.has(w)) by.set(w, []); const { _wh, ...rest } = l; by.get(w).push(rest); }
          return [...by].map(([w, ls]) => ({ ...pc, wh: w, lines: ls }));
        });
      }
      const whOfPiece = (pc) => (pc.wh && warehouses.find((w) => w.code === pc.wh)) || wh;
      // 1 xe nhiều đơn: mỗi đơn 1 phiếu con (trừ đúng đơn, công nợ), cùng mã phiếu gộp; pallet xuất / nhập kèm ghi ở phiếu đầu
      const cutTotal = [];
      const groupId = pieces.length > 1 ? `${type === 'in' ? 'GN' : 'GX'}${Date.now().toString(36).toUpperCase()}` : '';
      for (const [k, pc] of pieces.entries()) {
        const oid = direct ? '' : pc.order?.id || '';
        const pids = planIdsOf(oid);
        const res = await mk({
          ...base, warehouse: whOfPiece(pc).code, ...(k > 0 ? { pallets: [], ...(base.handling ? { handling: [] } : {}) } : {}), orderId: oid, orderRef: pc.order?.refNo || '', lines: pc.lines,
          // Nhập theo SO trả hàng: ghi SO gốc để cộng "khách trả về" của SO
          ...(pc.order?.type === 'DRT' ? { originalSoId: pc.order.originalSoId || '' } : {}),
          // Xuất trả NCC theo RTV: ghi PO gốc để cộng "đã trả NCC" của PO
          ...(pc.order?.type === 'RTV' ? { originalPoId: pc.order.originalPoId || '' } : {}),
          ...(pids.length === 1 ? { planId: pids[0] } : {}),
          ...(groupId ? { groupId, groupOrders: [...new Set(pieces.map((x) => x.order?.id || ''))], groupIndex: k, ...(type === 'out' ? { groupWarehouses: [...new Set(pieces.map((x) => whOfPiece(x).code))] } : {}) } : {}),
        });
        const mvId = typeof res === 'string' ? res : res.id;
        ids.push(mvId);
        if (k === 0) setDonePO(typeof res === 'string' ? '' : res.orderId);
        const mvLines = pc.lines.map(({ _rel, ...l }) => l);
        // Tin nhắn hệ thống: lập phiếu xuất / nhập (theo cấu hình, không chờ)
        notifySlip({ id: mvId, type, orderId: oid, partyName: head.partyName.trim(), sales: pc.order?.sales || '', company: head.company || '', date: head.date, warehouse: whOfPiece(pc).code, lines: mvLines }, { email, name });
        // Chuyển pháp nhân: dòng lấy tồn công ty khác công ty xuất → báo kế toán
        const crossHere = legalOrder ? mvLines : type === 'out' && head.company && !noXfer ? mvLines.filter((l) => l.company && l.company !== head.company) : [];
        if (crossHere.length) {
          try { await notifyLegalTransfer({ id: mvId, type, company: head.company, ...(legalOrder ? { toCompany: legalOrder.partyCode } : {}), date: head.date, warehouse: whOfPiece(pc).code, orderId: oid, partyCode: head.partyCode.trim(), partyName: head.partyName.trim(), lines: mvLines }, { email, name }, { shortWarned: coShort.length > 0 }); }
          catch (e4) { setErr(`Đã lập phiếu ${mvId} nhưng chưa gửi được thông báo chuyển pháp nhân cho kế toán: ${e4.message}. Báo kế toán xem Báo cáo → Chuyển pháp nhân.`); }
        }
        // Phiếu lập từ dự kiến xuất: cộng số đã xuất vào dự kiến, đủ thì dự kiến chuyển "Đã lập phiếu xuất"
        if (pids.length === 1) {
          try { await applyMovementToPlan(pids[0], { id: mvId, lines: mvLines }, { email, name }); }
          catch (e3) { setErr(`Đã lập phiếu ${mvId} nhưng chưa cập nhật được dự kiến xuất ${pids[0]}: ${e3.message}`); }
        } else if (type === 'out' && oid) {
          // Lập thẳng từ SO (không qua dự kiến) hoặc nhiều dự kiến cùng SO: trừ dần vào các dự kiến còn mở của SO để dự kiến không treo
          try { await applyMovementToOrderPlans(oid, { id: mvId, lines: mvLines, shipCode: head.shipCode }, { email, name }); }
          catch (e3) { console.warn('Chưa cập nhật được dự kiến xuất của', oid, e3); }
        }
        // Xuất thiếu, chọn "Trả về SO": sau phiếu con cuối cùng của đơn (nhiều kho), cắt phần còn lại của DO (cùng mã giao) để SO mở lại phần đó, DO đóng
        const lastOfOrder = !pieces.slice(k + 1).some((x) => (x.order?.id || '') === oid);
        if (type === 'out' && lastOfOrder && shortMode === 'so' && pids.length && doShort.some((x) => x.orderId === oid)) {
          for (const pid of pids) {
            try { const c = await cutPlanShort(pid, mvId, shipParam, { email, name }); if (c > 0) cutTotal.push(`${pid} ${fmtNum(c, 2)} kg`); }
            catch (e6) { setErr(`Đã lập phiếu ${mvId} nhưng chưa trả được phần thiếu của DO ${pid} về SO: ${e6.message}`); }
          }
        }
      }
      const mvId = ids[0];
      if (pickAtCustomer && ret.carrier && mvId) {
        try {
          const shipCode = ret.ship || head.shipCode || order?.lines?.map((l) => lineShip(order, l)).find(Boolean) || '';
          const c = carriers.find((x) => x.code === ret.carrier) || { code: ret.carrier };
          const [tid] = await createPlannedTrips({ wh, carrier: c, trips: [{ date: ret.date || head.date, plate: ret.plate, company: head.company || '', note: `${pokIn ? 'Lấy hàng mua lại của khách' : 'Thu hồi hàng trả về'} theo ${head.orderId}, phiếu nhập ${mvId}`,
            pickup: shipCode ? pickupFrom(SHIP_PICKUP + shipCode, [], shipto) : null,
            lines: lines.filter((l) => l.item && Math.abs(num(l.kg)) > 0).map((l) => ({ orderId: head.orderId, no: l.orderLine ?? null, item: l.item, itemName: itemMap.get(l.item)?.name || '', kg: Math.abs(num(l.kg)), movementId: mvId,
              partyCode: wh.code, partyName: wh.name || `Kho ${wh.code}` })) }] }, { email, name }, pokIn ? 'Lấy hàng mua lại (POK)' : 'Thu hồi hàng');
          setDoneTrip(tid);
        } catch (e5) { setErr(`Đã lập phiếu ${mvId} nhưng chưa tạo được chuyến thu hồi: ${e5.message}. Tạo chuyến ở Vận tải.`); }
      }
      setDoneCut(cutTotal.length ? cutTotal.join(', ') : '');
      if (type === 'out') { setItemWh({}); setRowWh([]); setOutWh(''); setFillNote(''); }
      setOpenBox('');
      setHandling([]);
      setShortMode('so');
      setXferPick('');
      setDoneCross(legalOrder ? `${legalOrder.company} → ${legalOrder.partyCode}` : cross.length ? [...new Set(cross.map((l) => l.company))].join(', ') : '');
      setShipPlan(null); setExtra([]); setGroupPlans([]);
      setDoneGroup(groupId ? { id: groupId, ids, orders: [...new Set(pieces.map((x) => x.order?.id || '').filter(Boolean))], whs: [...new Set(pieces.map((x) => whOfPiece(x).code))] } : null);
      setDonePosted(oneStep);
      setDonePalLater(palLater);
      setDone(mvId);
      if (!(type === 'in' && ['SO', 'DRT'].includes(source) && ret.carrier)) setDoneTrip('');
      setRet({ carrier: '', ship: '', date: '', plate: '' });
      setDoneRel(rel.length ? { wait: true } : null);
      setLines([type === 'in' ? newLine() : stockLine()]);
      setPal({ palletMode: '', pallets: [] });
      setHead((h) => ({ ...h, tripId: '', orderId: '', partyCode: '', partyName: '', shipCode: '', refNo: '', note: '', ...IN_TRANSPORT }));
      ex.reset();
    } catch (e2) {
      const msg = e2.code === 'permission-denied' ? 'Bạn không có quyền lập phiếu cho kho này.' : e2.message;
      setErr(ids.length ? `Đã lập phiếu ${ids.join(', ')}; phiếu cho đơn tiếp theo bị lỗi: ${msg}. Kiểm tra Phiếu kho trước khi lập lại phần còn thiếu.` : msg);
    }
    setBusy(false);
  };

  // ===== Phiếu xuất kho (giao diện gọn): đầu phiếu 1 hàng + các nút thu gọn; hàng xuất là 1 bảng nhóm theo mã hàng =====
  const [openBox, setOpenBox] = useState('');
  // Bốc xếp (phiếu nhập / xuất): không bắt buộc, không ảnh hưởng tồn
  const [handling, setHandling] = useState([]);
  const hlSummary = handlingSummary(handling, lines);
  const toggleBox = (k) => setOpenBox((x) => (x === k ? '' : k));
  // Phần cần xuất của 1 đơn theo mã hàng: theo DO (dự kiến xuất) nếu lập từ DO, không thì phần đơn còn phải xuất ở kho này
  const outNeed = useMemo(() => {
    const m = new Map();
    if (type !== 'out' || !order) return m;
    const add = (o, planMap) => {
      for (const ol of o.lines) {
        const k = planMap ? num(planMap[ol.no]) : openK(o, ol, 'out');
        if (k > 0.001) { const key = `${o.id}|${ol.item}`; const cur = m.get(key) || { kg: 0, nos: [] }; cur.kg += k; cur.nos.push(ol.no); m.set(key, cur); }
      }
    };
    const mainPlan = shipPlan && shipPlan.orderId === order.id
      ? shipPlan.need || Object.fromEntries((shipPlan.lines || []).filter((x) => !shipPlan.ship || (x.shipCode || '') === shipPlan.ship).map((x) => [x.orderLine, planLeft(x)])) : null;
    add(order, mainPlan);
    for (const e of extra) { const o = orders.find((x) => x.id === e.orderId); if (o) add(o, e.plan); }
    return m;
  }, [type, order, shipPlan, extra, orders, whCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const outNeedTotal = [...outNeed.values()].reduce((a, x) => a + x.kg, 0);
  // Nhóm dòng phiếu theo đơn + mã hàng (dòng chưa chọn tồn nằm trong nhóm mã hàng đang thêm lot, không thì nhóm cuối)
  const outGroups = useMemo(() => {
    if (type !== 'out') return [];
    const gs = new Map();
    const g = (oid, item) => {
      const key = `${oid}|${item}`;
      if (!gs.has(key)) gs.set(key, { key, oid, item, rows: [] });
      return gs.get(key);
    };
    for (const k of outNeed.keys()) { const [oid, item] = k.split('|'); g(oid, item); }
    lines.forEach((l, i) => {
      const oid = order ? l.orderId || order.id : '';
      let item = stockById.get(l.stockId)?.item || l.pickItem || '';
      // Dòng trống chưa chọn tồn: đặt vào mã hàng đầu tiên của đơn còn chưa có dòng nào
      if (!item) item = [...gs.values()].find((x) => x.oid === oid && x.item && !x.rows.length)?.item || '';
      g(oid, item).rows.push({ l, i });
    });
    return [...gs.values()].filter((x) => x.item || x.rows.length);
  }, [type, lines, stockById, outNeed, order]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cột "Dòng SO": khi 1 mã hàng có từ 2 dòng đơn còn mở (vd. giá khác nhau) thì chọn dòng đơn cho từng dòng phiếu
  const orderOf = (oid) => (oid && orders.find((o) => o.id === oid)) || order;
  // Kho xuất của 1 mã hàng: kho đã chọn ở dòng mã hàng, không thì kho của dòng tồn đã chọn, kho ghi trên đơn
  const groupWh = (g) => itemWh[g.key] || (isGrp(outWh) ? outWh : '') || g.rows.map(({ l }) => stockById.get(l.stockId)?.warehouse || l.pickWh).find(Boolean) || outWh || '';
  const multiWh = anyGrp || new Set(lines.map((l) => stockById.get(l.stockId)?.warehouse).filter(Boolean)).size > 1;
  const coCol = cross || crossPicked.length > 0;
  const lineCol = type === 'out' && !!order && outGroups.some((g) => g.item && orderLineChoices(orderOf(g.oid), g.item, 'out', { warehouse: groupWh(g) }).length > 1);
  const orderName = (oid) => { const o = orders.find((x) => x.id === oid); return o ? `${o.id}${o.refNo ? ` (${o.refNo})` : ''}` : oid; };
  // Tồn của mã hàng ở kho này không xuất được (hư hỏng, khóa xuất, vị trí Block): nêu ra khi thiếu
  const lockedOf = (item, w) => {
    const rs = stock.filter((r) => r.item === item && (!w || r.warehouse === w) && blocked(r));
    return rs.length ? rs.map((r) => `${fmtNum(num(r.kg), 2)} kg ở ${r.location} (${statusMap.get(r.goodsStatus)?.name || r.goodsStatus})`).join(', ') : '';
  };
  const addLotLine = (item, oid, w) => setLines((ls) => [...ls.filter((l) => l.stockId || l.pickItem), { ...stockLine(), pickItem: item, pickWh: w || '', ...(oid && order && oid !== order.id ? { orderId: oid } : {}) }].slice(0, 30));
  // Mã hàng của đơn / DO đang lập phiếu: bảng tồn chỉ hiện các mã này (kho hết tồn thì báo hết tồn, không hiện mã khác)
  const needItems = useMemo(() => [...new Set([...outNeed.keys()].map((k) => k.split('|')[1]))], [outNeed]);
  // 🔁 Đổi mã (LE 15/12/2026): DO của SO, kho hết tồn mã đặt → chọn mã thay thế; DO đổi sang mã mới, SO thêm dòng mã mới và trừ dòng mã cũ
  const [swapFor, setSwapFor] = useState(null);
  const [pendSwap, setPendSwap] = useState(null);
  const swapTarget = (oid, item) => {
    if (type !== 'out' || !order || order.type !== 'SO' || oid !== order.id || !shipPlan || shipPlan.orderId !== order.id) return null;
    const nos = new Set(order.lines.filter((l) => l.item === item).map((l) => l.no));
    const ids = shipPlan.planIds || [shipPlan.id];
    let best = null;
    for (const p of (groupPlans.length ? groupPlans : [shipPlan]).filter((x) => ids.includes(x.id))) {
      for (const l of p.lines || []) {
        if (!nos.has(l.orderLine) || (shipParam != null && (l.shipCode || '') !== shipParam)) continue;
        const ol = order.lines.find((x) => x.no === l.orderLine);
        const left = Math.min(planLeft(l), num(ol?.qtyKg) - num(ol?.doneKg));
        if (left > 0.001 && (!best || left > best.maxKg)) best = { planId: p.id, oldNo: l.orderLine, maxKg: left };
      }
    }
    return best;
  };
  const openSwap = (g, gw) => { const t = swapTarget(g.oid, g.item); if (t) setSwapFor({ ...t, oid: g.oid, item: g.item, wh: gw }); };
  const doSwap = async ({ newItem, newItemName, kg, reason }) => {
    const t = swapFor;
    const res = await swapDoItem({ planId: t.planId, orderId: t.oid, oldNo: t.oldNo, ship: shipParam, newItem, newItemName, kg, reason }, { email, name });
    const need = { ...(shipPlan.need || {}) };
    need[t.oldNo] = Math.max(0, num(need[t.oldNo]) - kg);
    need[res.newNo] = num(need[res.newNo]) + kg;
    setShipPlan((sp) => ({ ...sp, need, ...(sp.id === t.planId ? { lines: res.planLines } : {}) }));
    setGroupPlans((ps) => ps.map((p) => (p.id === t.planId ? { ...p, lines: res.planLines } : p)));
    // Dòng trống đang chờ chọn lot của mã cũ: bỏ
    setLines((ls) => { const k = ls.filter((l) => l.stockId || l.pickItem !== t.item); return k.length ? k : [stockLine()]; });
    setPendSwap({ oid: t.oid, item: newItem, no: res.newNo, wh: t.wh });
    setSwapFor(null);
    setFillNote(`Đã đổi ${fmtNum(kg, 2)} kg ${t.item} → ${newItem}: DO ${t.planId} và ${t.oid} đã cập nhật (dòng ${res.newNo} mới, giá bán để trống). Đang chọn tồn ${newItem} theo FIFO…`);
  };
  // Đơn đã có dòng mã mới (sau khi đổi mã): chọn tồn FIFO mã mới ở kho của mã cũ
  useEffect(() => {
    if (!pendSwap || !order || order.id !== pendSwap.oid || !order.lines.some((l) => l.no === pendSwap.no)) return;
    if (pendSwap.wh) pickGroupWh(pendSwap.oid, pendSwap.item, pendSwap.wh);
    setPendSwap(null);
  }, [pendSwap, order]); // eslint-disable-line react-hooks/exhaustive-deps
  const trSummary = [head.plate, head.carrierName || head.carrier, head.driverName].filter(Boolean).join(' · ');
  const palSummary = pal.palletMode === 'pallet' ? `Kiện${pal.pallets?.length ? ` · ${pal.pallets.reduce((a, x) => a + num(x.qty), 0)} pallet` : ''}` : pal.palletMode ? 'Xá (không pallet)' : '';
  const noteSummary = [String(head.reason || '').split(' – ')[1], head.note].filter(Boolean).join(' · ');

  const outHead = type !== 'out' ? null : (
    <div className="card mv-head out-head" style={{ marginBottom: 8 }}>
      <div className="out-grid">
        <Field label="Theo DO / SO / STO / RTV" size={{ width: 480 }}>
          <div className="cell-add">
            <Select searchable value={head.orderId} onChange={(e) => pickOrder(e.target.value)}>
              <option value="">-- Không theo đơn --</option>
              {orderOpts.map((o) => {
                const left = o.lines.reduce((s2, l) => s2 + openK(o, l, type), 0);
                const who = o.type === 'STO' ? stoRoute(o) : o.partyName || o.partyCode;
                return <option key={o.id} value={o.id} data-search={[o.partyCode, o.partyName, o.salesName, o.note, ...(o.lines || []).flatMap((l) => [l.item, l.itemName, l.shipCode, l.warehouse, l.fromWarehouse, l.toWarehouse])].join(' ')}>{o.id}{o.refNo ? ` (${o.refNo})` : ''} · {who} · còn {fmtNum(left, 2)} kg</option>;
              })}
            </Select>
            <button type="button" className="btn primary sm" title="Tìm, tích chọn 1 hay nhiều đơn → Tạo từng đơn / Tạo gộp" onClick={() => setOrdPicking(true)}>🔎 Nhiều đơn</button>
          </div>
        </Field>
        <Field label="Công ty xuất (pháp nhân xuất hóa đơn)" help="Phiếu giao hàng mang tên công ty này. Kho chung: ưu tiên tồn công ty này, thiếu mới lấy pháp nhân khác (chuyển pháp nhân). Kho riêng: chỉ tồn công ty này (bật Lấy tồn công ty cùng chủ để chuyển pháp nhân)">
          <CompanyPicker value={head.company} allowAll={false}
            onChange={(v) => { setOpCo(v); setCrossCo(false); setHead((h) => ({ ...h, company: v })); setLines([stockLine()]); if (order && outWh) setAutoFill(order.id); }} />
          {order?.company && head.company && head.company !== order.company && (
            <div className="small" style={{ color: 'var(--red)', marginTop: 4 }}>
              ⚠ Đơn {order.id} thuộc <b>{order.company}</b>, phiếu đang chọn <b>{head.company}</b> → tồn sẽ lấy của {head.company}.{' '}
              <button type="button" className="btn sm" onClick={() => { setOpCo(order.company); setCrossCo(false); setHead((h) => ({ ...h, company: order.company })); setLines([stockLine()]); if (outWh) setAutoFill(order.id); }}>Về {order.company}</button>
            </div>
          )}
        </Field>
        <Field label="Kho xuất" help="Chọn Kho chung (VD Kho Đức Hòa) để lấy hàng của mọi pháp nhân trong kho trên 1 phiếu: kho riêng tự theo dòng tồn đã chọn, dòng khác pháp nhân xuất hóa đơn tự tạo chuyển pháp nhân khi lưu. Để trống: chọn kho ở từng mã hàng">
          <Select value={outWh} className={outWh || Object.keys(itemWh).length ? '' : 'need'} onChange={(e) => changeWh(e.target.value)}>
            <option value="">-- Chọn kho chung / kho --</option>
            {!isSTO && grpOpts.length > 0 && <optgroup label="Kho chung (tồn mọi pháp nhân)">{grpOpts.map((g) => <option key={g.code} value={g.code} data-search={memWhs(g.code).join(' ')}>🏢 {g.code} – {g.name || ''} ({memWhs(g.code).join(', ')})</option>)}</optgroup>}
            <optgroup label="Kho riêng">{whsForCo(warehouses, head.company, outWh).map((w) => <option key={w.code} value={w.code}>🏬 {w.code} – {w.name}</option>)}</optgroup>
          </Select>
        </Field>
        <Field label="Ngày" required><input type="date" value={head.date} onChange={(e) => setH('date', e.target.value)} /></Field>
        <Field label={isRTV ? 'Nhà cung cấp' : legalOrder ? 'Công ty mua (chuyển pháp nhân)' : 'Khách hàng'} size={{ width: 480 }}>
          <div className="cell-add pair">
            <input list="dl-mv-party" value={head.partyCode} placeholder="Mã" className="code"
              onChange={(e) => { const p = parties.find((x) => x.code === e.target.value); setHead((h) => ({ ...h, partyCode: e.target.value, partyName: p ? p.name : h.partyName, shipCode: '', orderId: '' })); }} />
            <QuickAdd catKey={isRTV ? 'suppliers' : 'soldto'} value={head.partyCode} onAdded={(id, r) => setHead((h) => ({ ...h, partyCode: r?.code || id, partyName: r?.name || h.partyName, shipCode: '', orderId: '' }))} />
            <input value={head.partyName} placeholder="Tên" title={head.partyName} onChange={(e) => setH('partyName', e.target.value)} />
          </div>
        </Field>
        {!isRTV && !isSTO && !legalOrder && (
          <Field label="Điểm giao" required={shipRequired} help={shipOpts.length === 1 ? 'Khách chỉ có 1 mã giao: tự chọn sẵn' : shipRequired ? `Khách có ${shipOpts.length} mã giao: bắt buộc chọn` : ''}>
            <WithAdd cat="shipto" preset={{ customerCode: head.partyCode, customerName: head.partyName }} onAdded={(id, r) => setH('shipCode', r?.shipCode || id)}>
              <Select value={head.shipCode} onChange={(e) => setH('shipCode', e.target.value)}>
                <option value="">-- Chọn --</option>
                {shipOpts.map((s2) => <option key={s2.shipCode} value={s2.shipCode}>{s2.shipCode} – {s2.address}</option>)}
              </Select>
            </WithAdd>
          </Field>
        )}
        {/* Vận tải hiện luôn trên phiếu xuất (lấy sẵn từ SO nếu đơn đã ghi): biết thì điền, chưa biết để trống, bổ sung sau ở Danh sách phiếu */}
        {!legalOrder && <>
        <Field label="Đơn vị vận tải" help="Không bắt buộc. Lấy sẵn từ SO nếu đơn đã ghi">
          <div className="cell-add">
            <input list="dl-mv-carrier2" value={head.carrier} placeholder="Mã / chọn" className="code" onChange={(e) => pickCarrier(e.target.value)} title={head.carrierName} />
            <QuickAdd catKey="carriers" value={head.carrier} onAdded={(id, r) => setHead((h) => ({ ...h, carrier: id, carrierName: r?.name || h.carrierName, carrierAuto: false }))} />
          </div>
          {head.carrierName && <small className="small">{head.carrierName}</small>}
        </Field>
        <Field label="Số xe"><WithAdd cat="vehicles" preset={{ plate: head.plate, carrier: head.carrier }} onAdded={(id, r) => pickPlate(r?.plate || id)}><input list="dl-mv-plate2" value={head.plate} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" /></WithAdd></Field>
        <Field label="Tên tài xế"><input value={head.driverName} onChange={(e) => setH('driverName', e.target.value)} /></Field>
        <Field label="CCCD tài xế">
          <div className="cell-add">
            <input list="dl-mv-driver2" value={head.idCard} inputMode="numeric" onChange={(e) => pickDriver(e.target.value)} />
            <QuickAdd catKey="drivers" value={head.idCard} preset={{ idCard: head.idCard, name: head.driverName, phone: head.driverPhone, carrier: head.carrier }} onAdded={(id, r) => setHead((h) => ({ ...h, idCard: r?.idCard || id, driverName: r?.name || h.driverName, driverPhone: r?.phone || h.driverPhone }))} />
          </div>
        </Field>
        </>}
        <datalist id="dl-mv-plate2">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.carrier}</option>)}</datalist>
        <datalist id="dl-mv-carrier2">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
        <datalist id="dl-mv-driver2">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
      </div>
      {ordPicking && <OrderPicker orders={orders.filter((o) => ['SO', 'STO'].includes(o.type))} type={type} openK={openK} myWh={warehouses} whCode={whCode} onClose={() => setOrdPicking(false)} onPick={onOrdersPicked} />}
      {legalOrder && (
        <div className="hint" style={{ margin: '6px 0', padding: 8, border: '1px solid var(--blue, #3b82f6)', borderRadius: 8 }}>
          🏛️ <b>Chuyển pháp nhân {legalOrder.company} → {legalOrder.partyCode}</b> theo {legalOrder.id}: chỉ chọn tồn của <b>{legalOrder.company}</b> (không HTC).
          Hàng <b>không rời kho</b>: lưu phiếu thì tồn {legalOrder.company} giảm, tồn {legalOrder.partyCode} tăng tại đúng kho, vị trí, lot, mã pallet. Không cần vận tải, Kiện/Xá.
        </div>
      )}
      <div className="out-chips">
        {!legalOrder && <button type="button" className={`out-chip${trSummary ? ' ok' : ''}${openBox === 'tr' ? ' open' : ''}`} onClick={() => toggleBox('tr')}>🚚 Chuyến xe · ĐT tài xế: <b>{[head.tripId, head.driverPhone].filter(Boolean).join(' · ') || trSummary || 'chưa có (bổ sung sau được)'}</b> ▾</button>}
        {!legalOrder && <button type="button" className={`out-chip${pal.palletMode ? ' ok' : ' need'}${openBox === 'pal' ? ' open' : ''}`} onClick={() => toggleBox('pal')}>🪵 Kiện / Xá <span className="req">*</span>: <b>{palSummary || 'chưa chọn'}</b> ▾</button>}
        <button type="button" className={`out-chip${noteSummary ? ' ok' : ''}${openBox === 'note' ? ' open' : ''}`} onClick={() => toggleBox('note')}>📝 Lý do · Ghi chú{noteSummary ? <>: <b>{noteSummary.slice(0, 40)}</b></> : ''} ▾</button>
        {!legalOrder && <button type="button" className={`out-chip${hlSummary ? ' ok' : ''}${openBox === 'bx' ? ' open' : ''}`} onClick={() => toggleBox('bx')}>🏗️ Bốc xếp: <b>{hlSummary || 'chưa chỉ định'}</b> ▾</button>}
        <button type="button" className={`out-chip${openBox === 'ex' ? ' open' : ''}`} onClick={() => toggleBox('ex')}>＋ Thông tin bổ sung ▾</button>
      </div>
      {openBox === 'bx' && (
        <div className="transport-box out-panel">
          <HandlingEditor value={handling} onChange={setHandling} lines={lines} warehouse={whCode} />
        </div>
      )}
      {openBox === 'tr' && (
        <div className="transport-box out-panel">
          <div className="form-grid">
            <Field label="Chuyến xe đang ở cửa" help="Chọn để tự điền xe, tài xế đã đăng ký ở cổng">
              <Select value={head.tripId} onChange={(e) => setH('tripId', e.target.value)}>
                <option value="">-- Không gắn chuyến --</option>
                {tripOpts.map((t) => <option key={t.id} value={t.id}>{t.id} · {t.plate} · cửa {t.dock}</option>)}
              </Select>
            </Field>
            <Field label="Số xe"><WithAdd cat="vehicles" preset={{ plate: head.plate, carrier: head.carrier }} onAdded={(id, r) => pickPlate(r?.plate || id)}><input list="dl-mv-plate" value={head.plate} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" /></WithAdd></Field>
            <Field label="Đơn vị vận tải">
              <div className="cell-add pair">
                <input list="dl-mv-carrier" value={head.carrier} placeholder="Mã" className="code" onChange={(e) => pickCarrier(e.target.value)} />
                <QuickAdd catKey="carriers" value={head.carrier} onAdded={(id, r) => setHead((h) => ({ ...h, carrier: id, carrierName: r?.name || h.carrierName, carrierAuto: false }))} />
                <input value={head.carrierName} placeholder="Tên đơn vị" title={head.carrierName} onChange={(e) => setH('carrierName', e.target.value)} />
              </div>
            </Field>
            <Field label="Tài xế (CCCD · họ tên · điện thoại)" size={{ width: 480 }}>
              <div className="cell-add pair">
                <input list="dl-mv-driver" value={head.idCard} placeholder="Số CCCD" className="code" onChange={(e) => pickDriver(e.target.value)} />
                <QuickAdd catKey="drivers" value={head.idCard} preset={{ idCard: head.idCard, name: head.driverName, phone: head.driverPhone, carrier: head.carrier }} onAdded={(id, r) => setHead((h) => ({ ...h, idCard: r?.idCard || id, driverName: r?.name || h.driverName, driverPhone: r?.phone || h.driverPhone }))} />
                <input value={head.driverName} placeholder="Họ tên" onChange={(e) => setH('driverName', e.target.value)} />
                <input value={head.driverPhone} placeholder="Điện thoại" className="code" onChange={(e) => setH('driverPhone', e.target.value)} />
              </div>
            </Field>
          </div>
          <datalist id="dl-mv-plate">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.carrier}</option>)}</datalist>
          <datalist id="dl-mv-carrier">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
          <datalist id="dl-mv-driver">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
        </div>
      )}
      {openBox === 'pal' && (
        <div className="transport-box out-panel">
          <PalletChoice value={pal} onChange={setPal} carrier={head.carrier} carrierName={head.carrierName} sto={isSTO} managed={palletManaged(wh)}
            suggestQty={Math.ceil(lines.reduce((a, l) => a + (Number(l.pallets) || 0), 0)) || ''} />
        </div>
      )}
      {openBox === 'note' && (
        <div className="transport-box out-panel">
          <div className="form-grid">
            <Field label="Lý do">
              <div className="cell-add">
                <Select value={head.reason} onChange={(e) => setH('reason', e.target.value)}>
                  <option value="">-- Chọn --</option>
                  {reasons.map((r) => <option key={r.code} value={`${r.code} – ${r.name}`}>{r.name}</option>)}
                </Select>
                <QuickAdd catKey="reasons" value={String(head.reason || '').split(' – ')[0]} preset={{ appliesTo: 'Xuất kho' }} onAdded={(id, r) => setH('reason', `${id} – ${r?.name || ''}`)} />
              </div>
            </Field>
            <Field label="Ghi chú" size={{ width: 480 }}><textarea rows={1} value={head.note} onChange={(e) => setH('note', e.target.value)} /></Field>
          </div>
        </div>
      )}
      <div style={{ display: openBox === 'ex' ? '' : 'none' }}><ExtraFields ex={ex} title="Thông tin bổ sung của phiếu xuất" /></div>
      {canMerge && (extra.length > 0 || extraOpts.length > 0) && (
        <div className="out-merge">
          <span className="small">🚚 1 xe nhiều đơn ({mergeRule(type, order.type)}):</span>
          <span className="badge blue">{order.id}</span>
          {extra.map((e) => <span key={e.orderId} className="badge green">{orderName(e.orderId)} <button type="button" className="btn ghost sm" title="Bỏ đơn này khỏi phiếu gộp" onClick={() => removeExtra(e.orderId)}>✕</button></span>)}
          {extraOpts.length > 0 && <Select searchable value="" onChange={(e) => e.target.value && addExtra(e.target.value)} style={{ minWidth: 240 }}>
            <option value="">＋ Gộp thêm {ORDER_TYPES[order.type]?.label || order.type} cùng xe…</option>
            {extraOpts.map((o) => <option key={o.id} value={o.id} data-search={[o.partyCode, o.partyName, ...o.lines.flatMap((l) => [l.item, l.itemName, l.shipCode])].join(' ')}>
              {o.id}{o.refNo ? ` (${o.refNo})` : ''} · còn {fmtNum(o.lines.reduce((a, l) => a + openK(o, l, type), 0), 2)} kg</option>)}
          </Select>}
        </div>
      )}
    </div>
  );

  const outTable = type !== 'out' ? null : (
    <div className="card out-goods" style={{ marginBottom: 10 }}>
      <div className="out-goods-head">
        <b>Hàng xuất</b>
        <span className="small">FIFO theo vị trí, lot ít lấy trước · sửa số kg / bao nếu xe chở ít hơn</span>
        <span style={{ flex: 1 }} />
        <span className="cell-add" style={{ minWidth: 220 }}>
          <input list="dl-mv-item" placeholder="Mã hàng cần xuất…" value={findItem} onChange={(e) => setFindItem(e.target.value.trim())}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (itemMap.has(findItem)) setStockItem(findItem); } }} />
          <button type="button" className="btn sm" disabled={!itemMap.has(findItem)} onClick={() => setStockItem(findItem)} title="Xem mã hàng này đang tồn ở kho nào">📦 Tồn</button>
        </span>
        <button type="button" className="btn primary sm" disabled={!whCode} onClick={() => setPicking(true)}>📋 Xem tồn & chọn hàng</button>
        {anyGrp && <span className="small" title="Ưu tiên tồn của công ty xuất; thiếu mới lấy tồn pháp nhân khác trong kho chung. Dòng khác pháp nhân: khi lưu tự tạo chuyển pháp nhân và báo kế toán. Hàng HTC pháp nhân khác: phiếu Chờ giải chấp, giải chấp xong mới ghi xuất.">🏢 Kho chung: ưu tiên tồn {head.company || 'công ty xuất'}, thiếu mới lấy pháp nhân khác</span>}
        {!anyGrp && canCross && [...grp].some((c) => c !== head.company) && (
          <label className="small" style={{ display: 'flex', gap: 4, alignItems: 'center' }} title="Phiếu giao vẫn mang tên công ty xuất; tồn trừ đúng công ty của dòng đã chọn; kế toán được báo để chuyển pháp nhân">
            <input type="checkbox" checked={crossCo} onChange={(e) => { setCrossCo(e.target.checked); if (!e.target.checked) setLines((ls) => { const k = ls.filter((l) => { const r = stockById.get(l.stockId); return !r || !r.company || r.company === head.company; }); return k.length ? k : [stockLine()]; }); }} />
            Lấy tồn công ty cùng chủ ({[...grp].filter((c) => c !== head.company).join(', ')})
          </label>
        )}
      </div>
      {outGroups.some((g) => g.item && !groupWh(g)) && <div className="warn-box" style={{ margin: '0 12px 8px' }}>🏬 <b>Chọn kho xuất ở từng mã hàng</b> (ô Kho ngay cạnh mã hàng, có ghi số tồn từng kho). Các mã hàng lấy ở kho khác nhau vẫn đi chung 1 xe: khi lưu, mỗi kho 1 phiếu con, chung 1 số phiếu gộp và in chung 1 bộ phiếu.</div>}
      {stockItem && (
        <ItemStockModal item={stockItem} itemName={itemMap.get(stockItem)?.name || ''} whCode={whCode} warehouses={warehouses} company={head.company}
          blocked={blocked} chosen={new Set(lines.map((l) => l.stockId).filter(Boolean))} need={order ? order.lines.filter((l) => l.item === stockItem).reduce((a, l) => a + openK(order, l, type), 0) : 0}
          onClose={() => setStockItem('')} onPick={pickFromItemStock} />
      )}
      {swapFor && (
        <SwapItemModal item={swapFor.item} itemName={itemMap.get(swapFor.item)?.name || ''} orderId={swapFor.oid} planId={swapFor.planId} maxKg={swapFor.maxKg}
          whName={swapFor.wh || whCode} items={items.filter((x) => x.active !== false)}
          rows={stock.filter((r) => (!swapFor.wh || memWhs(swapFor.wh).includes(r.warehouse)) && !blocked(r) && coOk(r))}
          onClose={() => setSwapFor(null)} onSwap={doSwap} />
      )}
      {picking && (
        <StockPicker rows={stockRows} blocked={blocked} loading={stockLoading} total={stock.length} company={head.company} filtered={!!filter.trim()}
          onlyItems={order ? needItems : null} onItemStock={(it) => { setPicking(false); setStockItem(it); }}
          onSwap={(it) => { const g = outGroups.find((x) => x.oid === order?.id && x.item === it); if (g) { setPicking(false); openSwap(g, groupWh(g)); } }} canSwap={(it) => !!swapTarget(order?.id, it)}
          otherCo={head.company ? stock.filter((r) => !coOk(r)).length : 0}
          onAllCo={canCross ? (crossCo ? null : () => setCrossCo(true)) : () => { setHead((h) => ({ ...h, company: '' })); setOpCo(''); }} crossLabel={canCross} whName={type === 'out' && isGrp(outWh) ? `${outWh} (kho chung: ${memWhs(outWh).join(', ')})` : wh ? `${wh.code} – ${wh.name}` : whCode} filter={filter} setFilter={setFilter}
          chosen={new Set(lines.map((l) => l.stockId).filter(Boolean))}
          onClose={() => setPicking(false)}
          onPick={(picked) => {
            const add = picked.map((x) => ({ ...stockLine(), stockId: x._id, bags: x.bags, pallets: x.pallets, kg: x.kg }));
            if (order) setTopped([...lines.filter((l) => l.stockId), ...add]);
            else setLines((ls) => [...ls.filter((l) => l.stockId), ...add].slice(0, 30));
            setPicking(false);
          }} />
      )}
      <div className="out-table-wrap">
        <table className="out-table">
          <thead><tr><th style={{ width: 34 }}>#</th>{multiWh && <th>Kho riêng</th>}{coCol && <th>Pháp nhân</th>}<th>Lot</th><th>Vị trí</th><th>TTHH</th><th>Nhập ngày</th><th className="num">Tồn vị trí (kg)</th><th className="num">Xuất (kg)</th><th className="num">Bao</th><th className="num">Pallet</th>{lineCol && <th>Dòng SO</th>}<th style={{ width: 34 }} /></tr></thead>
          {outGroups.map((g) => {
            const need = outNeed.get(g.key);
            const got = g.rows.reduce((a, { l }) => a + (stockById.get(l.stockId) ? Math.abs(num(l.kg)) : 0), 0);
            const miss = need ? need.kg - got : 0;
            const tol = need ? Math.max(1, need.kg * 0.005) : 1;
            const cols = 10 + (coCol ? 1 : 0) + (lineCol ? 1 : 0) + (multiWh ? 1 : 0);
            const gw = groupWh(g);
            const itemName = itemMap.get(g.item)?.name || order?.lines.find((x) => x.item === g.item)?.itemName || '';
            const locked = miss > tol ? lockedOf(g.item, groupWh(g)) : '';
            return (
              <tbody key={g.key}>
                <tr className="grp"><td colSpan={cols}>
                  <div className="grp-row">
                    {g.item ? <><ItemCode code={g.item} onStock={setStockItem} /> <b>{itemName}</b>
                      <WhPick item={g.item} value={gw} warehouses={whsCo(gw)} groups={isSTO ? [] : grpOpts} memWhs={memWhs} company={head.company}
                        ok={(r) => !blocked(r) && coOk(r)} okGrp={(r) => !blocked(r) && !htcOtherCo(r) && (!head.company || !r.company || r.company === head.company || (canCross && grp.has(r.company)))} onChange={(c) => pickGroupWh(g.oid, g.item, c)} /></> : <b>Chọn hàng trong kho</b>}
                    {extra.length > 0 && g.oid && <span className="tag">{orderName(g.oid)}</span>}
                    {need && <span className="tag">Dòng đơn {need.nos.join(', ')}</span>}
                    {need ? <span>{shipPlan && g.oid === shipPlan.orderId ? 'DO cần' : 'Còn phải xuất'} <b>{fmtNum(need.kg, 2)}</b> · chọn được <b>{fmtNum(got, 2)}</b> kg</span>
                      : g.item ? <span>xuất <b>{fmtNum(got, 2)}</b> kg</span> : null}
                    {need && gw && (miss > tol ? <span className="pill short">⚠ Thiếu {fmtNum(miss, 2)} kg</span>
                      : miss < -tol ? <span className="pill short">Vượt {fmtNum(-miss, 2)} kg</span> : <span className="pill ok">✓ Đủ</span>)}
                    <span style={{ flex: 1 }} />
                    {g.item && swapTarget(g.oid, g.item) && <button type="button" className="btn sm" title="Kho hết tồn mã này: chọn mã thay thế (DO đổi sang mã mới, SO thêm dòng mã mới và trừ số lượng mã cũ)" onClick={() => openSwap(g, gw)}>🔁 Đổi mã</button>}
                    {g.item && <button type="button" className="btn sm" disabled={!gw} onClick={() => addLotLine(g.item, g.oid, gw)}>+ Lot khác</button>}
                  </div>
                </td></tr>
                {g.rows.map(({ l, i }, k) => {
                  const r = stockById.get(l.stockId);
                  const q = qtySetters(r, (p) => setLine(i, p));
                  if (!r) {
                    const rw = l.pickWh || gw;
                    const rwSet = new Set(memWhs(rw));
                    // Phiếu theo đơn / DO: chỉ hiện tồn đúng mã hàng của dòng đơn (không hiện mã khác)
                    const onlyItem = l.pickItem || (order ? g.item : '');
                    const opts = stockRows.filter((x) => (!onlyItem || x.item === onlyItem) && (!rw || rwSet.has(x.warehouse)));
                    const outOf = !!(order && onlyItem && rw && !stockLoading && !opts.length);
                    return (
                      <tr key={i}><td className="muted">{k + 1}</td>
                        <td colSpan={cols - 2}>
                          <div className="cell-add">
                          {!g.item && <Select value={rw || ''} className={rw ? '' : 'need'} style={{ maxWidth: 240 }} onChange={(e) => { const c = e.target.value; setLine(i, { pickWh: c }); if (c) setRowWh((x) => [...new Set([...x, c])]); }}>
                            <option value="">-- Kho xuất --</option>
                            {!isSTO && grpOpts.length > 0 && <optgroup label="Kho chung (tồn mọi pháp nhân)">{grpOpts.map((x) => <option key={x.code} value={x.code}>🏢 {x.code} – {x.name || ''} ({memWhs(x.code).join(', ')})</option>)}</optgroup>}
                            <optgroup label="Kho riêng">{whsCo(l.pickWh).map((w) => <option key={w.code} value={w.code}>🏬 {w.code} – {w.name}</option>)}</optgroup>
                          </Select>}
                          {outOf ? <span className="out-empty">⛔ <b>Kho {rw} hết tồn mã {onlyItem}</b>. Xem tồn các kho <button type="button" className="btn sm" onClick={() => setStockItem(onlyItem)}>📦 Tồn {onlyItem}</button> rồi chọn kho có tồn ở ô Kho cạnh mã hàng{swapTarget(g.oid, onlyItem) ? <>, hoặc <button type="button" className="btn sm" onClick={() => openSwap({ ...g, item: onlyItem }, gw)}>🔁 Đổi mã</button></> : ''}.</span>
                          : <Select searchable value="" onChange={(e) => { const x = stockById.get(e.target.value); if (!x) return; if (order) pickOutStock(i, x); else setLine(i, { stockId: x._id, bags: x.bags, pallets: x.pallets, kg: x.kg, kgTxt: undefined }); }}>
                            <option value="">{rw ? `-- Chọn lot / vị trí trong ${isGrp(rw) ? 'kho chung' : 'kho'} ${rw}${l.pickItem ? ` (${l.pickItem})` : ''} --` : '-- Chọn kho xuất trước --'}</option>
                            {opts.map((x) => (
                              <option key={x._id} value={x._id} disabled={blocked(x)}>
                                {x.company ? `[${x.company}] ` : ''}{rwSet.size > 1 ? `${x.warehouse} · ` : ''}{x.item} · lot {x.lot || '-'} · {x.location} · {x.goodsStatus}{x.pledgee ? `(${x.pledgee})` : ''} · {fmtNum(num(x.kg), 2)} kg · nhập {fmtDate(x.inDate)}{htcOtherCo(x) ? ' · HTC pháp nhân khác: KHÓA' : blocked(x) ? ' · KHÓA XUẤT' : releasable(x) ? ' · chờ giải chấp' : ''}
                              </option>
                            ))}
                          </Select>}
                          </div>
                        </td>
                        <td><button type="button" className="btn ghost sm" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button></td></tr>
                    );
                  }
                  const over = Math.abs(num(l.kg)) > num(r.kg) + 0.001;
                  return (
                    <tr key={i}>
                      <td className="muted">{k + 1}</td>
                      {multiWh && <td className="mono">{r.warehouse}</td>}
                      {coCol && <td>{r.company || '-'}{head.company && r.company && r.company !== head.company ? (xfer === 'no' ? <span className="pill" title={`Không chuyển pháp nhân: ${r.company} tự xuất hóa đơn phần này`}>🧾 {r.company} tự xuất HĐ</span>
                        : <span className="pill htc" title={`Khác pháp nhân xuất hóa đơn: khi lưu tự tạo chuyển pháp nhân ${r.company} → ${head.company} và báo kế toán`}>🏛️ chuyển → {head.company}</span>) : ''}</td>}
                      <td className="mono">{r.lot || '-'}{lotRequired(itemMap.get(r.item)) && <b style={{ color: 'var(--red)' }} title={LOT_REQ_HINT}> 🔖</b>}</td>
                      <td className="mono">{r.location}</td>
                      <td>{r.goodsStatus}{r.pledgee ? ` (${r.pledgee})` : ''}{releasable(r) ? <span className="pill htc"> ⏳ chờ giải chấp</span> : ''}{blocked(r) ? ' 🔒' : ''}</td>
                      <td>{fmtDate(r.inDate)}</td>
                      <td className="num">{fmtNum(num(r.kg), 2)}</td>
                      <td className="num"><input className={`qty${over ? ' bad' : ''}`} type="number" step="any" title={over ? 'Vượt tồn của vị trí' : ''} value={l.kgTxt ?? (l.kg === '' || l.kg == null ? '' : parseFloat(num(l.kg).toFixed(3)))} onChange={(e) => q.kg(e.target.value)} /></td>
                      <td className="num"><input className="qty s" type="number" step="any" value={l.bags} onChange={(e) => q.bags(e.target.value)} /></td>
                      <td className="num"><input className="qty s" type="number" step="any" value={l.pallets} onChange={(e) => q.pallets(e.target.value)} /></td>
                      {lineCol && <td>{order && <OrderLinePick order={orderOf(l.orderId)} item={r.item} moveType={type} wh={whCode} value={l.orderLine} onChange={(no) => setLine(i, { orderLine: no })} />}</td>}
                      <td><button type="button" className="btn ghost sm" title="Bỏ dòng này" onClick={() => setLines((ls) => (ls.length === 1 ? [stockLine()] : ls.filter((_, j) => j !== i)))}>✕</button></td>
                    </tr>
                  );
                })}
                {need && miss > tol && gw && (
                  <tr className="miss"><td /><td colSpan={cols - 1}>{got < 0.001 ? <b>⛔ Kho {gw} hết tồn mã {g.item}. </b> : `Kho ${gw} không còn tồn xuất được cho ${fmtNum(miss, 2)} kg. `}{locked ? `(${locked}: khóa xuất) ` : ''}
                    <button type="button" className="btn sm" onClick={() => setStockItem(g.item)}>📦 Xem tồn {g.item} các kho</button> rồi chọn kho có tồn ở ô Kho cạnh mã hàng
                    {swapTarget(g.oid, g.item) ? <>, hoặc <button type="button" className="btn sm" onClick={() => openSwap(g, gw)}>🔁 Đổi mã</button> nếu khách đồng ý mã thay thế</> : ''}
                    {got > 0.001 ? <>; bấm <b>+ Lot khác</b> nếu còn hàng ở vị trí khác</> : ''}{doShort.some((x) => x.orderId === g.oid && x.item === g.item) ? '; phần thiếu xử lý ở khung bên dưới' : ''}.</td></tr>
                )}
              </tbody>
            );
          })}
        </table>
      </div>
      {lines.length < 30 && <div style={{ padding: '8px 12px' }}><button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, stockLine()])}>+ Thêm dòng</button></div>}
    </div>
  );

  return (
    <form onSubmit={submit}>
      <div className="page-head">
        <h1>{meta.icon} {meta.label}{type === 'out' && <small className="mono" style={{ fontSize: 13, marginLeft: 8, color: 'var(--muted)' }} title="Movetype: 601 xuất bán theo SO, 641 xuất chuyển kho STO, 201 xuất khác">MVT {legalOrder ? 411 : order?.type === 'STO' ? 641 : order ? 601 : 201}</small>}{type === 'in' && <i className="help-tip on" title="Quản trị lập và in phiếu nhập. Thủ kho nhận hàng ngoài hiện trường, vào Nhận hàng nhập số thực nhận, lot, vị trí rồi xác nhận: lúc đó tồn kho mới cập nhật và in được nhãn pallet."> ⓘ</i>}</h1>
        <div className="actions">
          {type === 'adjust' && <Link className="btn" to="/kho/dieu-chinh-excel">⬆ Nhập từ Excel</Link>}
          <Link className="btn" to="/kho/phieu">Danh sách phiếu</Link>
          <CloseButton to="/kho/phieu" dirty={() => !busy && (lines.some((l) => l.item || l.stockId || num(l.kg) > 0) || !!(head.orderId || head.partyCode || head.refNo || head.note))} />
        </div>
      </div>
      {done && type === 'in' && donePalLater && <div className="warn-box" style={{ marginBottom: 10 }}>⚠ Hàng Kiện <b>chưa chọn loại pallet</b> (gỗ / nhựa / Kiện) và số pallet: đã lưu phiếu để in nhãn trước. Nhớ cập nhật loại pallet: <Link to={`/kho/phieu/${done}/in`} target="_blank">mở phiếu {done} → Chọn loại pallet</Link>, hoặc ở Phiếu kho lọc <b>⚠ Chưa chọn loại pallet</b>.</div>}
      {done && doneGroup && type === 'in' && <div className="ok-box" style={{ marginBottom: 10 }}>📦 Phiếu nhập gộp <b className="mono">{doneGroup.id}</b>: 1 xe về {doneGroup.orders.length} đơn ({doneGroup.orders.join(', ')}), đã lập phiếu <b className="mono">{doneGroup.ids.join(', ')}</b> (mỗi đơn 1 phiếu con). {donePosted ? <b>Tồn kho đã cập nhật.</b> : <><b>Chờ thủ kho nhận hàng</b>: thủ kho xác nhận 1 lần cho cả xe.</>}
        {' '}<Link className="btn primary" to={`/kho/phieu/${done}/in`} target="_blank">🖨 In phiếu nhập gộp</Link>{donePosted && printsLabels(whCode) && doneGroup.ids.map((x) => <span key={x}> <Link className="btn" to={`/kho/phieu/${x}/nhan`} target="_blank">🏷️ In nhãn {x}</Link></span>)}{!donePosted && <> <Link className="btn" to={`/kho/nhan-hang/${done}`}>📥 Nhận hàng cả xe</Link></>}</div>}
      {done && doneGroup && type !== 'in' && <div className="ok-box" style={{ marginBottom: 10 }}>🚚 Phiếu xuất gộp <b className="mono">{doneGroup.id}</b>: 1 xe {doneGroup.orders.length} đơn ({doneGroup.orders.join(', ')}){doneGroup.whs?.length > 1 ? ` lấy ở ${doneGroup.whs.length} kho (${doneGroup.whs.join(', ')})` : ''}, đã lập phiếu <b className="mono">{doneGroup.ids.join(', ')}</b> (mỗi đơn, mỗi kho 1 phiếu con){doneRel ? '' : ', tồn kho đã cập nhật'}.
        In chung 1 bộ: <Link className="btn primary" to={`/kho/phieu/${done}/soan`} target="_blank">📋 Phiếu soạn hàng gộp</Link> <Link className="btn" to={`/kho/phieu/${done}/in`} target="_blank">🖨 Phiếu {order?.type === 'STO' || String(doneGroup.orders[0]).startsWith('STO') ? 'xuất' : 'giao hàng'} gộp</Link>
        {doneRel && <div style={{ marginTop: 6 }}>⏳ Có hàng HTC nên phiếu có hàng HTC đang <b>chờ giải chấp</b>; vào <Link to="/kho/giai-chap">Đề nghị giải chấp → Chờ giải chấp</Link>.</div>}</div>}
      {done && !doneGroup && <div className="ok-box" style={{ marginBottom: 10 }}>Đã lập phiếu <b className="mono">{done}</b>{donePO && <> và đơn mua <Link className="mono" to="/don-hang?tab=PO">{donePO}</Link> (nhập trực tiếp)</>}.{type === 'in' && donePosted ? ' Tồn kho đã cập nhật.' : type === 'in' ? <> <b>Chờ thủ kho nhận hàng</b> và xác nhận số thực nhận, vị trí (tồn kho cập nhật khi thủ kho xác nhận{source === 'direct' ? ', đơn mua PO lập theo số thực nhận' : ''}).</> : doneRel ? '' : ' Tồn kho đã cập nhật.'} <Link to={`/kho/phieu/${done}/in`} target="_blank">🖨 In phiếu</Link>{type === 'in' && donePosted && printsLabels(whCode) && <> · <Link className="btn primary" to={`/kho/phieu/${done}/nhan`} target="_blank">🏷️ In nhãn pallet</Link></>}

        {type === 'out' && !doneCross.includes('→') && <> · <Link className="btn primary" to={`/kho/phieu/${done}/soan`} target="_blank">📋 In phiếu soạn hàng</Link></>}
        {doneTrip && <div style={{ marginTop: 6 }}>🚚 Đã tạo chuyến đi lấy hàng ở khách <b className="mono">{doneTrip}</b>: đơn vị vận tải thấy chuyến trên link tài xế, điểm nhận hàng là địa chỉ khách. Xem ở <Link to="/van-tai">Vận tải</Link>.</div>}
        {doneCut && <div style={{ marginTop: 6 }}>↩ Xuất thiếu: phần còn lại của DO đã trả về SO ({doneCut}). DO đã đóng; SO hiện lại phần chưa xuất ở Đơn chờ xuất.</div>}
        {doneCross && <div style={{ marginTop: 6 }}>🏛️ {doneCross.includes('→') ? <>Đã chuyển pháp nhân <b>{doneCross}</b> (tồn đổi công ty tại chỗ)</> : <>Phiếu có hàng lấy từ tồn công ty <b>{doneCross}</b> (chuyển pháp nhân)</>}: đã gửi thông báo cho kế toán. Xem <Link to="/bao-cao/chuyen-phap-nhan">Báo cáo chuyển pháp nhân</Link>.</div>}
        {doneRel && <div style={{ marginTop: 6 }}>⏳ Phiếu có hàng HTC nên đang <b>chờ giải chấp</b> (tồn chưa trừ). In phiếu, soạn hàng được; vào <Link to="/kho/giai-chap">Đề nghị giải chấp → Chờ giải chấp</Link> để tạo lệnh giải chấp, khi đó phiếu mới ghi xuất kho.</div>}</div>}
      {queueN > 0 && (
        <div className="warn-box" style={{ marginBottom: 10 }}>📄 <b>Lập từng đơn</b> ({queueN} đơn đã tích): {queue.length ? <>còn <b>{queue.length}</b> đơn chờ lập phiếu riêng: <span className="mono">{queue.map((x) => x.orderId).join(', ')}</span>.</> : 'đây là đơn cuối cùng.'}
          {queue.length > 0 && (done
            ? <> <button type="button" className="btn primary sm" onClick={nextInQueue}>➡ Lập phiếu đơn tiếp theo {queue[0].orderId}</button></>
            : <> <button type="button" className="btn sm" onClick={nextInQueue} title="Không lập phiếu cho đơn đang mở, sang đơn tiếp theo">Bỏ qua, sang {queue[0].orderId} →</button></>)}
          {' '}<button type="button" className="btn ghost sm" onClick={() => { setQueue([]); setQueueN(0); }}>✕ Thôi</button></div>
      )}
      {/* Gọn trong 1 màn hình: chú thích thành ⓘ (rê chuột xem), ô mã + tên cùng hàng, vận tải + Kiện/Xá cạnh nhau */}
      {type === 'out' ? outHead : <div className="card mv-head" style={{ marginBottom: 10 }}>
        <div className="form-grid">
          {/* Phiếu nhập: Kho, Công ty, Ngày xếp chồng bên trái (rộng, thấy đủ tên) cạnh khung Nguồn nhập cao */}
          <div className={type === 'in' ? 'mv-stack' : 'mv-flat'}>
          <Field label="Kho" required>
            <WithAdd cat="warehouses" preset={head.company ? { company: head.company } : undefined} onAdded={(id) => changeWh(id)}>
              <Select value={whCode} onChange={(e) => changeWh(e.target.value)}>
                <option value="">-- Chọn kho --</option>
                {whsCo(whCode).filter((w) => !(type === 'in' && ['PO', 'direct'].includes(source)) || buysInto(w.code) || w.code === whCode).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
              </Select>
            </WithAdd>
          </Field>
          <Field label={type === 'out' ? 'Công ty xuất' : 'Công ty chủ hàng'} required={type === 'in'} help={type === 'in' ? 'Hàng nhập thuộc công ty nào'
            : type === 'out' ? 'Phiếu giao hàng mang tên công ty này. Chỉ hiện tồn của công ty này (bật "Lấy tồn công ty cùng chủ" bên dưới để chuyển pháp nhân); bỏ trống = mọi công ty'
            : 'Chỉ hiện tồn của công ty này; bỏ trống = mọi công ty'}>
            <CompanyPicker value={head.company} allowAll={false} required={type === 'in'}
              onChange={(v) => { setOpCo(v); setCrossCo(false); setHead((h) => ({ ...h, company: v })); if (type !== 'in') setLines([stockLine()]); }} />
          </Field>
          <Field label="Ngày chứng từ" required><input type="date" value={head.date} onChange={(e) => setH('date', e.target.value)} /></Field>
          </div>
          {(type === 'in' || type === 'out') && (
            <>
              {type === 'in' && (
                <Field label="Nguồn nhập" required size={{ width: 480 }} help={{
                  direct: 'Hàng về không có PO trước: lập phiếu nhập này sẽ tự lập luôn đơn mua (PO) đã nhận đủ.',
                  PO: 'Nhập theo đơn mua đã lập trước: phiếu tự trừ phần còn chưa về của PO.',
                  STO: 'Nhận hàng chuyển kho: tự điền lot, TTHH, số lượng từ phiếu xuất ở kho đi.',
                  SO: 'Khách trả hàng: tự điền lot, TTHH, số lượng đã giao từ phiếu xuất của đơn bán.' }[source]}>
                  <div className="seg wrap">
                    {Object.entries(IN_SOURCES).map(([k, x]) => (
                      <button type="button" key={k} className={source === k ? 'on' : ''} title={`Movetype ${IN_MVT[k]}: ${MVT[IN_MVT[k]]?.label}`} onClick={() => source !== k && changeSource(k)}>{x.short} <small className="mono">{IN_MVT[k]}</small></button>
                    ))}
                  </div>
                </Field>
              )}
              {!(type === 'in' && source === 'STO') && (
                <Field label={type === 'out' ? 'Khách hàng' : ['SO', 'DRT'].includes(source) ? 'Khách hàng trả hàng' : 'Nhà cung cấp'} required={type === 'in' && source === 'direct'}>
                  <div className="cell-add pair">
                    <input list="dl-mv-party" value={head.partyCode} placeholder="Mã" className="code"
                      onChange={(e) => { const p = parties.find((x) => x.code === e.target.value); setHead((h) => ({ ...h, partyCode: e.target.value, partyName: p ? p.name : h.partyName, shipCode: '', orderId: '' })); }} />
                    <QuickAdd catKey={type === 'in' && !['SO', 'DRT'].includes(source) ? 'suppliers' : 'soldto'} value={head.partyCode} onAdded={(id, r) => setHead((h) => ({ ...h, partyCode: r?.code || id, partyName: r?.name || h.partyName, shipCode: '', orderId: '' }))} />
                    <input value={head.partyName} placeholder="Tên" title={head.partyName} onChange={(e) => setH('partyName', e.target.value)} />
                  </div>
                </Field>
              )}
              {type === 'in' && source === 'direct' && (
                <Field label="Số chứng từ NCC" help="Số hóa đơn / phiếu giao hàng của nhà cung cấp (ghi vào PO)">
                  <input value={head.refNo} onChange={(e) => setH('refNo', e.target.value)} />
                </Field>
              )}
              {!(type === 'in' && source === 'direct') && <Field label={type === 'out' ? 'Theo đơn bán (SO) / lệnh chuyển kho (STO) / trả NCC (RTV)' : IN_SOURCES[source].label} required={type === 'in'}
                help={orderOpts.length ? (source === 'SO' ? 'Phiếu sẽ ghi nhận phần khách trả về của đơn' : 'Phiếu sẽ tự trừ phần còn lại của đơn') : source === 'SO' ? 'Không có đơn bán nào đã giao hàng' : 'Không có đơn đang mở phù hợp'}>
                <div className="cell-add">
                <Select searchable value={head.orderId} onChange={(e) => pickOrder(e.target.value)}>
                  <option value="">{type === 'in' ? '-- Chọn --' : '-- Không theo đơn --'}</option>
                  {orderOpts.map((o) => {
                    const left = o.lines.reduce((s2, l) => s2 + openK(o, l, type), 0);
                    const who = o.type === 'STO' ? stoRoute(o) : o.partyName || o.partyCode;
                    return <option key={o.id} value={o.id} data-search={[o.partyCode, o.partyName, o.salesName, o.note, ...(o.lines || []).flatMap((l) => [l.item, l.itemName, l.shipCode, l.warehouse, l.fromWarehouse, l.toWarehouse])].join(' ')}>{o.id}{o.refNo ? ` (${o.refNo})` : ''} · {who} · {o.type === 'STO' && type === 'in' ? 'đang đi đường' : isReturn(o, type) ? 'được trả tối đa' : 'còn'} {fmtNum(left, 2)} kg</option>;
                  })}
                </Select>
                {(type === 'out' || ['PO', 'STO'].includes(source)) && <button type="button" className="btn primary sm" title="Tìm, tích chọn 1 hay nhiều đơn → Tạo từng đơn / Tạo gộp" onClick={() => setOrdPicking(true)}>🔎 Chọn nhiều đơn</button>}
                </div>
              </Field>}
              {ordPicking && <OrderPicker orders={type === 'in' ? orders.filter((o) => o.type === source && !isReturn(o, type)) : orders.filter((o) => ['SO', 'STO'].includes(o.type))}
                type={type} openK={openK} myWh={warehouses} whCode={whCode} onClose={() => setOrdPicking(false)} onPick={onOrdersPicked} />}
            </>
          )}
          {type === 'in' && (
            <div className="transport-box span2">
              <div className="section-head">🪵 Hàng về Kiện / Xá <i className="help-tip" title="Chưa biết thì để thủ kho kiểm tra, chọn khi nhận hàng"> ⓘ</i></div>
              <PalletChoice value={pal} onChange={setPal} kind="in" managed={palletManaged(wh)}
                suggestQty={Math.ceil(lines.reduce((a, l) => a + (Number(l.pallets) || 0), 0)) || ''} />
              {pal.palletMode && <button type="button" className="btn sm ghost" onClick={() => setPal({ palletMode: '', pallets: [] })}>Bỏ chọn</button>}
            </div>
          )}
          {type === 'in' && (
            <div className="transport-box span2" style={{ gridColumn: '1 / -1' }}>
              <div className="section-head">🏗️ Bốc xếp {hlSummary ? <span className="badge green">{hlSummary}</span> : <span className="small">(không bắt buộc)</span>}</div>
              <HandlingEditor value={handling} onChange={setHandling} lines={lines} warehouse={whCode} />
            </div>
          )}
          {pickAtCustomer && (
            <div className="transport-box span2">
              <div className="section-head">🚚 {pokIn ? 'Xe đi lấy hàng mua lại ở khách (POK)' : 'Xe đi thu hồi hàng ở khách'} <i className="help-tip" title="Chọn đơn vị vận tải thì khi lập phiếu sẽ tạo luôn chuyến: Nơi nhận là điểm giao hàng của khách, giao về kho này. Để trống nếu khách tự chở hàng tới."> ⓘ</i></div>
              <div className="form-grid">
                <Field label="Đơn vị vận tải">
                  <WithAdd cat="carriers" onAdded={(id) => setRet((r) => ({ ...r, carrier: id }))}>
                    <Select value={ret.carrier} onChange={(e) => setRet((r) => ({ ...r, carrier: e.target.value }))}>
                      <option value="">-- Khách tự chở / chưa giao --</option>
                      {carriers.filter((c) => c.active !== false).map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
                    </Select>
                  </WithAdd>
                </Field>
                {ret.carrier && <>
                  <Field label="Nơi nhận (điểm giao hàng của khách)">
                    <WithAdd cat="shipto" preset={{ customerCode: head.partyCode, customerName: head.partyName }} onAdded={(id, r) => setRet((x) => ({ ...x, ship: r?.shipCode || id }))}>
                      <Select value={ret.ship || head.shipCode || order?.lines?.map((l) => lineShip(order, l)).find(Boolean) || ''} onChange={(e) => setRet((r) => ({ ...r, ship: e.target.value }))}>
                        <option value="">-- Chọn --</option>
                        {shipto.filter((s) => !head.partyCode || s.customerCode === head.partyCode).map((s) => <option key={s.shipCode} value={s.shipCode}>{s.shipCode} – {s.address}</option>)}
                      </Select>
                    </WithAdd>
                  </Field>
                  <Field label="Ngày đi lấy"><input type="date" value={ret.date || head.date} onChange={(e) => setRet((r) => ({ ...r, date: e.target.value }))} /></Field>
                  <Field label="Số xe (nếu biết)"><input value={ret.plate} onChange={(e) => setRet((r) => ({ ...r, plate: normPlate(e.target.value) }))} /></Field>
                </>}
              </div>
            </div>
          )}
          {(type === 'adjust' || type === 'in' || type === 'out') && (
            <Field label="Lý do" required={type === 'adjust'}>
              <div className="cell-add">
                <Select value={head.reason} onChange={(e) => setH('reason', e.target.value)}>
                  <option value="">-- Chọn --</option>
                  {reasons.filter((r) => type !== 'adjust' || ['Điều chỉnh tồn', 'Hàng lỗi'].includes(r.appliesTo)).map((r) => <option key={r.code} value={`${r.code} – ${r.name}`}>{r.name}</option>)}
                </Select>
                <QuickAdd catKey="reasons" value={String(head.reason || '').split(' – ')[0]} preset={{ appliesTo: { in: 'Nhập kho', out: 'Xuất kho', adjust: 'Điều chỉnh tồn' }[type] }}
                  onAdded={(id, r) => setH('reason', `${id} – ${r?.name || ''}`)} />
              </div>
            </Field>
          )}
          {type === 'in' && <>
            {/* Vận tải hàng về (lấy sẵn từ PO nếu đơn đã ghi), in lên phiếu nhập để ký nhận */}
            <Field label="Số cont"><input value={head.contNo || ''} placeholder="VD: TGCU2383607" onChange={(e) => setH('contNo', e.target.value.toUpperCase())} /></Field>
            <Field label="Đơn vị vận tải">
              <div className="cell-add">
                <input list="dl-mv-carrier3" value={head.carrier} placeholder="Mã / chọn" className="code" onChange={(e) => pickCarrier(e.target.value)} title={head.carrierName} />
                <QuickAdd catKey="carriers" value={head.carrier} onAdded={(id, r) => setHead((h) => ({ ...h, carrier: id, carrierName: r?.name || h.carrierName, carrierAuto: false }))} />
              </div>
              {head.carrierName && <small className="small">{head.carrierName}</small>}
            </Field>
            <Field label="Số xe"><WithAdd cat="vehicles" preset={{ plate: head.plate, carrier: head.carrier }} onAdded={(id, r) => pickPlate(r?.plate || id)}><input list="dl-mv-plate3" value={head.plate} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" /></WithAdd></Field>
            <Field label="Tên tài xế"><input value={head.driverName} onChange={(e) => setH('driverName', e.target.value)} /></Field>
            <Field label="CCCD tài xế">
              <div className="cell-add">
                <input list="dl-mv-driver3" value={head.idCard} inputMode="numeric" onChange={(e) => pickDriver(e.target.value)} />
                <QuickAdd catKey="drivers" value={head.idCard} preset={{ idCard: head.idCard, name: head.driverName, phone: head.driverPhone, carrier: head.carrier }} onAdded={(id, r) => setHead((h) => ({ ...h, idCard: r?.idCard || id, driverName: r?.name || h.driverName, driverPhone: r?.phone || h.driverPhone }))} />
              </div>
            </Field>
            <datalist id="dl-mv-plate3">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.carrier}</option>)}</datalist>
            <datalist id="dl-mv-carrier3">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
            <datalist id="dl-mv-driver3">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
          </>}
          <Field label="Ghi chú" size={{ width: type === 'in' || type === 'out' ? 480 : 720 }}><textarea rows={1} value={head.note} onChange={(e) => setH('note', e.target.value)} /></Field>
        </div>
        <ExtraFields ex={ex} title={`Thông tin bổ sung của ${meta.label.toLowerCase()}`} />
      </div>}

      {order && type !== 'out' && <OrderBox order={order} lines={extra.length ? lines.filter((l) => !l.orderId) : lines} type={type} stockById={stockById} wh={whCode} onStock={type === 'in' ? null : setStockItem} pend={type === 'in' && !isReturn(order, type) ? pendIn.get(order.id) : null}
        onRefill={type === 'in' && ['STO', 'SO'].includes(order.type) ? () => fillFromTransfer(order, order.type === 'SO' ? '' : whCode) : null} />}
      {order && type !== 'out' && extra.map((e) => { const o = orders.find((x) => x.id === e.orderId); return o ? (
        <OrderBox key={o.id} order={o} lines={lines.filter((l) => l.orderId === o.id)} type={type} stockById={stockById} wh={whCode} onStock={type === 'in' ? null : setStockItem} pend={type === 'in' ? pendIn.get(o.id) : null} />) : null; })}
      {type !== 'out' && canMerge && (extra.length > 0 || extraOpts.length > 0) && (
        <div className="card group-box" style={{ marginBottom: 10 }}>
          <div className="section-head">{type === 'in' ? '📦 1 xe về nhiều đơn: phiếu nhập gộp' : '🚚 1 xe đi nhiều đơn: phiếu xuất gộp'} <span className="small">({mergeRule(type, order.type)}{order.type !== 'STO' && order.partyCode ? `: ${order.partyCode}` : ''}{order.company ? ` · ${order.company}` : ''})</span></div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge blue">{order.id} (đơn chính)</span>
            {extra.map((e) => {
              const o = orders.find((x) => x.id === e.orderId);
              const kgx = lines.filter((l) => l.orderId === e.orderId).reduce((a, l) => a + Math.abs(num(l.kg)), 0);
              return <span key={e.orderId} className="badge green">{e.orderId}{o?.refNo ? ` (${o.refNo})` : ''} · {fmtNum(kgx, 2)} kg
                <button type="button" className="btn ghost sm" title="Bỏ đơn này khỏi phiếu gộp" onClick={() => removeExtra(e.orderId)}>✕</button></span>;
            })}
            {extraOpts.length > 0 && <Select searchable value="" onChange={(e) => e.target.value && addExtra(e.target.value)} style={{ minWidth: 260 }}>
              <option value="">＋ Gộp thêm {ORDER_TYPES[order.type]?.label || order.type} cùng xe…</option>
              {extraOpts.map((o) => <option key={o.id} value={o.id} data-search={[o.partyCode, o.partyName, ...o.lines.flatMap((l) => [l.item, l.itemName, l.shipCode])].join(' ')}>
                {o.id}{o.refNo ? ` (${o.refNo})` : ''} · {[...new Set(o.lines.filter((l) => openK(o, l, type) > 0 && (!lineWh(o, l, type) || lineWh(o, l, type) === whCode)).map((l) => l.item))].join(', ')} · còn {fmtNum(o.lines.reduce((a, l) => a + openK(o, l, type), 0), 2)} kg</option>)}
            </Select>}
          </div>
          {extra.length > 0 && <p className="small" style={{ margin: '6px 0 0' }}>Mỗi dòng hàng ghi số đơn của dòng. Lưu xong: mỗi đơn 1 phiếu con (trừ đúng đơn{type === 'out' && order.type === 'SO' ? ', công nợ' : ''}), chung 1 số phiếu gộp; in chung <b>1 phiếu {type === 'in' ? 'nhập kho' : 'soạn hàng và 1 phiếu giao hàng'}</b> có cột Số đơn và cộng theo từng đơn.{type === 'in' ? ' Thủ kho xác nhận nhận hàng 1 lần cho cả xe.' : ''} Pallet {type === 'in' ? 'nhập' : 'xuất'} kèm ghi chung cho cả xe.</p>}
        </div>
      )}
      {shipPlan && shipPlan.orderId === head.orderId && <div className={type === 'out' ? 'out-note' : 'ok-box'} style={{ marginBottom: 10 }}>📅 Lập theo <Link to="/du-kien-xuat">dự kiến xuất {groupPlans.length > 1 ? groupPlans.map((p) => p.id).join(', ') : shipPlan.id}</Link> · ngày {shipPlan.date}{shipPlan.ship ? ` · mã giao ${shipPlan.ship}` : ''}: {(shipPlan.lines || []).filter((l) => planLeft(l) > 0.001 && (!shipPlan.ship || (l.shipCode || '') === shipPlan.ship)).map((l) => `${l.item} ${fmtNum(planLeft(l), 2)} kg${l.packing ? ` (${l.packing})` : ''}`).join(', ')}</div>}
      {fillNote && <div className={type === 'out' ? 'out-note' : 'hint'} style={{ marginBottom: 10 }}>{fillNote}</div>}
      {type === 'out' && order?.type === 'SO' && !shipPlan && <div className="warn-box" style={{ marginBottom: 10 }}>⚠ {order.id} là SO: phiếu xuất SO chỉ lập từ DO. Vào <Link to="/don-hang?tab=DO">Danh sách đơn hàng xuất kho DO</Link> bấm <b>📤 Lập phiếu xuất</b> ở dòng DO; SO chưa có DO thì kế toán kho lập DO trước.</div>}
      {noWhOrder && (whCode
        ? <div className="hint" style={{ marginBottom: 10 }}>🏬 Đơn <b>{order.id}</b> chưa chỉ định kho nhập: hàng nhập vào kho <b>{whCode}</b> (đổi ở ô Kho nếu khác). Lưu phiếu xong, đơn tự ghi kho {whCode} cho các dòng chưa có kho.</div>
        : <div className="warn-box" style={{ marginBottom: 10 }}>🏬 Đơn <b>{order.id}</b> chưa chỉ định kho nhập: <b>chọn kho ở ô Kho</b> phía trên, rồi chọn vị trí cho từng dòng.</div>)}
      {invEntity && (
        <div className={invOk ? 'ok-box' : 'error-box'} style={{ marginBottom: 10 }}>
          🧾 Khách <b>{head.partyCode}</b>: <b>{invText}</b>.
          {invOk ? ` Công ty xuất ${head.company || '(chưa chọn)'} khớp hợp đồng.`
            : <> Công ty xuất của phiếu đang là <b>{head.company}</b>, không khớp hợp đồng: kiểm tra lại công ty của đơn trước khi xuất.</>}
        </div>
      )}
      {coShort.length > 0 && !anyGrp && (type !== 'out' || coShort.some((x) => Object.keys(x.others).length) || crossCo) && (
        <div className={crossCo ? 'warn-box' : 'error-box'} style={{ marginBottom: 10 }}>
          <b>⚠ {CO_SHORT_MSG}.</b>
          <ul style={{ margin: '4px 0 6px 18px', padding: 0 }}>
            {coShort.map((x) => (
              <li key={x.item}><b>{x.item}</b>: cần {fmtNum(x.need, 2)} kg, tồn {head.company} ở kho {whCode} còn {fmtNum(x.own, 2)} kg
                {Object.keys(x.others).length ? <> · công ty cùng chủ: {Object.entries(x.others).map(([c, k]) => `${c} ${fmtNum(k, 2)} kg`).join(', ')}</> : ' · công ty cùng chủ cũng không còn tồn ở kho này'}</li>
            ))}
          </ul>
          {!crossCo && canCross && <button type="button" className="btn sm primary" onClick={() => { setCrossCo(true); if (order) setAutoFill(order.id); }}>🏛️ Lấy thêm tồn công ty cùng chủ (chuyển pháp nhân)</button>}
          {crossCo && <span className="small">Đang lấy thêm tồn của công ty cùng chủ. Khi lưu phiếu, hệ thống gửi thông báo cho kế toán để chuyển pháp nhân trên phần mềm kế toán.</span>}
        </div>
      )}
      {crossPicked.length > 0 && (
        <div className="warn-box" style={{ marginBottom: 10 }}>
          🏛️ {crossPicked.length} dòng là tồn của <b>{crossCos.join(', ')}</b>, phiếu xuất của <b>{head.company}</b>. Có chuyển pháp nhân không?
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 6 }}>
            <label><input type="radio" checked={xfer === 'yes'} onChange={() => setXferPick('yes')} /> <b>Chuyển pháp nhân</b> {crossCos.join(', ')} → {head.company} (khi lưu báo kế toán 🔔)</label>
            <label><input type="radio" checked={xfer === 'no'} onChange={() => setXferPick('no')} /> <b>Không chuyển</b>: mỗi pháp nhân tự xuất hóa đơn phần hàng của mình</label>
          </div>
          <div className="small" style={{ marginTop: 4 }}>Cả hai cách đều lập 1 phiếu xuất, 1 phiếu soạn cho khách.{xferDefault === 'no' && !xferPick ? ` Mặc định Không chuyển vì khách ${head.partyCode} có hợp đồng với cả hai pháp nhân (${invEntity}).` : ''}</div>
        </div>
      )}
      {type === 'out' ? outTable : <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">Hàng hóa ({lines.length})</div>
        {type !== 'in' && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span className="cell-add" style={{ minWidth: 260 }}>
              <input list="dl-mv-item" placeholder="Mã hàng cần xuất…" value={findItem} onChange={(e) => setFindItem(e.target.value.trim())}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (itemMap.has(findItem)) setStockItem(findItem); } }} />
              <button type="button" className="btn" disabled={!itemMap.has(findItem)} onClick={() => setStockItem(findItem)} title="Xem mã hàng này đang tồn ở kho nào">📦 Xem tồn kho</button>
            </span>
            <button type="button" className="btn primary" disabled={!whCode} onClick={() => setPicking(true)}>📋 Xem tồn kho & chọn hàng</button>
            {canCross && (
              <label className="small" style={{ display: 'flex', gap: 4, alignItems: 'center' }} title="Phiếu giao vẫn mang tên công ty xuất; tồn trừ đúng công ty của dòng đã chọn; kế toán được báo để chuyển pháp nhân">
                <input type="checkbox" checked={crossCo} onChange={(e) => { setCrossCo(e.target.checked); if (!e.target.checked) setLines((ls) => { const k = ls.filter((l) => { const r = stockById.get(l.stockId); return !r || !r.company || r.company === head.company; }); return k.length ? k : [stockLine()]; }); }} />
                Lấy tồn công ty cùng chủ ({[...grp].filter((c) => c !== head.company).join(', ')}) – chuyển pháp nhân
              </label>
            )}
            <input type="search" placeholder="Lọc tồn theo mã hàng, lot, vị trí…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          </div>
        )}
        {type !== 'in' && !whCode && <div className="hint" style={{ marginBottom: 8 }}>Chưa biết hàng nằm ở kho nào? Gõ mã hàng rồi bấm <b>📦 Xem tồn kho</b> (hoặc bấm vào mã hàng trong đơn ở trên) để xem tồn theo từng kho và chọn kho xuất.</div>}
        {stockItem && (
          <ItemStockModal item={stockItem} itemName={itemMap.get(stockItem)?.name || ''} whCode={whCode} warehouses={warehouses} company={head.company}
            blocked={blocked} chosen={new Set(lines.map((l) => l.stockId).filter(Boolean))} need={order ? order.lines.filter((l) => l.item === stockItem).reduce((a, l) => a + openK(order, l, type), 0) : 0}
            onClose={() => setStockItem('')} onPick={pickFromItemStock} />
        )}
        {picking && (
          <StockPicker rows={stockRows} blocked={blocked} loading={stockLoading} total={stock.length} company={head.company} filtered={!!filter.trim()}
            otherCo={head.company ? stock.filter((r) => !coOk(r)).length : 0}
            onAllCo={canCross ? (crossCo ? null : () => setCrossCo(true)) : () => { setHead((h) => ({ ...h, company: '' })); setOpCo(''); }} crossLabel={canCross} whName={type === 'out' && isGrp(outWh) ? `${outWh} (kho chung: ${memWhs(outWh).join(', ')})` : wh ? `${wh.code} – ${wh.name}` : whCode} filter={filter} setFilter={setFilter}
            chosen={new Set(lines.map((l) => l.stockId).filter(Boolean))}
            onClose={() => setPicking(false)}
            onPick={(picked) => {
              const all = type === 'move' || type === 'status' || type === 'out';
              const add = picked.map((x) => ({ ...stockLine(), stockId: x._id, bags: all ? x.bags : '', pallets: all ? x.pallets : '', kg: all ? x.kg : '' }));
              if (type === 'out' && order) setTopped([...lines.filter((l) => l.stockId), ...add]);
              else setLines((ls) => [...ls.filter((l) => l.stockId), ...add].slice(0, 30));
              setPicking(false);
            }} />
        )}
        {lines.map((l, i) => (
          <div key={i} className="mv-line">
            {type === 'in' ? (<>{extra.length > 0 && <span className="badge" title="Dòng này nhập cho đơn" style={{ alignSelf: 'center' }}>{l.orderId || order?.id}</span>}
              <InLine l={l} set={(p) => setLine(i, p)} itemMap={itemMap} items={items} locations={locations} statuses={statuses} pledgees={pledgees} wh={whCode} party={source === 'STO' ? undefined : String(head.partyCode || '').trim()}
                cap={caps[i]} onSplit={() => setLines((ls) => splitLineAt(ls, i, caps[i]))} used={usedByOthers(lines, i, itemMap)}
                onLocation={(v) => setLines(chooseLocationAt(lines, i, v, locations, itemMap, (m) => window.confirm(m)))} /></>
            ) : (
              <>{extra.length > 0 && <span className="badge" title="Dòng này xuất cho đơn" style={{ alignSelf: 'center' }}>{l.orderId || order?.id}</span>}<StockLine type={type} slipCo={type === 'out' ? head.company : ''} l={l} set={(p) => setLine(i, p)} onPickOut={type === 'out' && order ? (x) => pickOutStock(i, x) : null} rows={stockRows} byId={stockById} blocked={blocked} releasable={releasable} onStock={setStockItem} itemMap={itemMap}
                locations={locations} statuses={statuses} pledgees={pledgees} /></>
            )}
            {order && <OrderLinePick order={(l.orderId && orders.find((o) => o.id === l.orderId)) || order} item={type === 'in' ? l.item : stockById.get(l.stockId)?.item}
              moveType={type} wh={whCode} value={l.orderLine} onChange={(no) => setLine(i, { orderLine: no })} />}
            <button type="button" className="btn ghost" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        {lines.length < 30 && <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, type === 'in' ? newLine() : stockLine()])}>+ Thêm dòng</button>}
        {type === 'in' && <> <LotListImport lines={lines} setLines={setLines} itemMap={itemMap} maxLines={30} /></>}
      </div>}
      {type === 'in' && <OverCapConfirm caps={caps} checked={overOk} onChange={setOverOk} />}
      {doShort.length > 0 && <ShortBox short={doShort} mode={shortMode} setMode={setShortMode} />}
      <ErrorBox error={err} />
      {/* Ghim ở đáy màn hình: phiếu nhiều dòng không phải kéo xuống cuối mới thấy nút */}
      <div className="form-actions sticky-actions">
        {type === 'out' ? <div className="mv-kpis">
          <span>Mặt hàng<b>{new Set(lines.map((l) => stockById.get(l.stockId)?.item).filter(Boolean)).size}</b></span>
          <span>Dòng tồn<b>{lines.filter((l) => l.stockId).length}</b></span>
          {outNeedTotal > 0 && <span>{shipPlan ? 'DO cần' : 'Đơn còn phải xuất'}<b>{fmtNum(outNeedTotal, 2)} kg</b></span>}
          <span>Xuất phiếu này<b>{fmtNum(lines.reduce((s2, l) => s2 + Math.abs(num(l.kg)), 0), 2)} kg</b></span>
          {doShort.length > 0 && <span className="bad">{shortMode === 'so' ? 'Trả về SO' : 'Giữ trên DO'}<b>{fmtNum(doShort.reduce((a, x) => a + x.miss, 0), 2)} kg</b></span>}
          {lines.some((l) => releasable(stockById.get(l.stockId))) && <span className="small" style={{ alignSelf: 'center' }}>Có hàng HTC: phiếu lưu Chờ giải chấp</span>}
        </div>
        : <span className="small" style={{ marginRight: 'auto' }}>{lines.length} dòng · {fmtNum(lines.reduce((s2, l) => s2 + Math.abs(num(l.kg)), 0), 2)} kg</span>}
        <button className="btn primary" disabled={busy}>{busy ? 'Đang ghi…' : `Lập phiếu ${meta.label.toLowerCase()}`}</button>
      </div>
      <datalist id="dl-mv-party">{parties.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</datalist>
      <datalist id="dl-mv-item">{items.filter((x) => x.active !== false).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</datalist>
    </form>
  );
}

// Kho xuất của 1 mã hàng trên phiếu xuất: liệt kê các kho, ghi số tồn xuất được của mã đó ở từng kho (kho có tồn lên trước)
function WhPick({ item, value, onChange, warehouses, ok, groups = [], memWhs, okGrp, company }) {
  const { rows } = useItemStock(item);
  const avail = new Map();
  rows.filter(ok).forEach((r) => avail.set(r.warehouse, (avail.get(r.warehouse) || 0) + num(r.kg)));
  const list = [...warehouses].sort((a, b) => (avail.has(b.code) ? 1 : 0) - (avail.has(a.code) ? 1 : 0));
  // Kho chung: tồn theo pháp nhân (công ty xuất ghi trước) để thấy ngay phần nào phải chuyển pháp nhân
  const grpText = (g) => {
    const ms = new Set(memWhs(g.code));
    const by = new Map();
    rows.filter((r) => ms.has(r.warehouse) && okGrp(r)).forEach((r) => by.set(r.company || '?', (by.get(r.company || '?') || 0) + num(r.kg)));
    if (!by.size) return ' · không có tồn';
    const parts = [...by].sort((a, b) => (a[0] === company ? 0 : 1) - (b[0] === company ? 0 : 1)).map(([c, k]) => `${c} ${fmtNum(k, 2)}`);
    return ` · còn ${parts.join(' + ')} kg`;
  };
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className={value ? 'wh-pick' : 'wh-pick need'} title="Kho xuất của mã hàng này: kho chung (lấy tồn mọi pháp nhân) hoặc kho riêng">
      <option value="">-- Chọn kho xuất --</option>
      {groups.length > 0 && <optgroup label="Kho chung (tồn mọi pháp nhân)">{groups.map((g) => <option key={g.code} value={g.code} data-search={memWhs(g.code).join(' ')}>🏢 {g.code} – {g.name || ''}{grpText(g)}</option>)}</optgroup>}
      <optgroup label="Kho riêng">{list.map((w) => <option key={w.code} value={w.code}>🏬 {w.code} – {w.name}{avail.has(w.code) ? ` · còn ${fmtNum(avail.get(w.code), 2)} kg` : ' · không có tồn'}</option>)}</optgroup>
    </Select>
  );
}

// Phiếu xuất thiếu so với DO: chọn trả phần thiếu về SO (mặc định) hay giữ trên DO
function ShortBox({ short, mode, setMode }) {
  const total = short.reduce((a, x) => a + x.miss, 0);
  const sos = [...new Set(short.map((x) => x.orderId))].join(', ');
  const dos = [...new Set(short.flatMap((x) => x.planIds))].join(', ');
  return (
    <div className="short-box">
      <div className="short-title">⚠ Kho không đủ tồn: thiếu {fmtNum(total, 2)} kg so với DO ({short.map((x) => `${x.item} ${fmtNum(x.miss, 2)} kg`).join(', ')})</div>
      <div className="small">Phiếu này xuất đúng số đang chọn. Phần thiếu:</div>
      <label className={`short-opt${mode === 'so' ? ' on' : ''}`}><input type="radio" checked={mode === 'so'} onChange={() => setMode('so')} />
        <span><b>Trả {fmtNum(total, 2)} kg về {sos}</b> (mặc định). DO {dos} đóng sau phiếu này; SO còn mở phần thiếu, hiện lại ở Đơn chờ xuất và báo cáo Đơn hàng chưa xuất để lập DO mới khi có hàng.</span></label>
      <label className={`short-opt${mode === 'keep' ? ' on' : ''}`}><input type="radio" checked={mode === 'keep'} onChange={() => setMode('keep')} />
        <span><b>Giữ trên DO</b>: DO ở trạng thái Đã xuất một phần, chờ lập phiếu xuất tiếp phần thiếu (khi hàng sắp về kho).</span></label>
    </div>
  );
}

// Đơn đang chọn: đặt / đã giao-nhận / còn lại, và còn lại sau phiếu này
function OrderBox({ order, lines, type, stockById, onRefill, wh, pend, onStock }) {
  const meta = ORDER_TYPES[order.type];
  const receiving = order.type === 'STO' && type === 'in';
  const returning = isReturn(order, type);
  if (returning) wh = '';
  const doneOf = (l) => num(receiving ? l.receivedKg : returning ? l.returnedKg : l.doneKg);
  // Phiếu này: dòng đã gắn dòng đơn (orderLine) thì tính đúng dòng đó, còn lại tính vào dòng đầu cùng mã hàng
  const thisKg = {};
  const lineKg = {};
  for (const l of lines) {
    const item = type === 'in' ? l.item : stockById.get(l.stockId)?.item;
    if (!item) continue;
    if (order.lines.some((x) => x.no === l.orderLine && x.item === item)) lineKg[l.orderLine] = (lineKg[l.orderLine] || 0) + Math.abs(num(l.kg));
    else thisKg[item] = (thisKg[item] || 0) + Math.abs(num(l.kg));
  }
  const t = (kg) => fmtNum(kg, 2);
  const sto = order.type === 'STO';
  const perLine = sto || order.lines.some((l) => l.warehouse || l.shipCode || l.goodsStatus || l.dueDate);
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="section-head">{meta.label} {order.id}{order.refNo ? ` · ${order.type === 'PO' ? 'Số CT' : 'Ecount'} ${order.refNo}` : ''}{order.dueDate ? ` · ${meta.due} ${fmtDate(order.dueDate)}` : ''}
        {onRefill && <button type="button" className="btn sm" style={{ marginLeft: 10 }} onClick={onRefill}>↻ Điền lại hàng từ phiếu xuất</button>}</div>
      {pend?.ids?.length ? <div className="hint" style={{ color: 'var(--amber)' }}>Đơn đã có phiếu nhập chờ thủ kho nhận: {pend.ids.map((id, i) => <span key={id}>{i ? ', ' : ''}<Link className="mono" to={`/kho/phieu/${id}/in`} target="_blank">{id}</Link></span>)}. Cột còn lại đã trừ phần này.</div> : null}
      <table>
        <thead><tr><th>Mã hàng</th><th>Tên hàng</th>{perLine && <>{sto ? <><th>Kho xuất</th><th>Kho nhập</th></> : <th>Kho</th>}{order.type === 'SO' && <th>Giao</th>}<th>TTHH</th><th>{meta.due}</th></>}<th className="num">Đặt (kg)</th>{(receiving || returning) && <th className="num">{meta.done}</th>}
          <th className="num">{receiving ? meta.received : returning ? 'Đã trả về' : meta.done}</th><th className="num">{receiving ? meta.transit : returning ? 'Còn được trả' : meta.left}</th><th className="num">Phiếu này</th><th className="num">Còn lại sau phiếu</th></tr></thead>
        <tbody>
          {order.lines.map((l) => {
            const here = (x) => !perLine || !wh || !lineWh(order, x, type) || lineWh(order, x, type) === wh;
            const same = order.lines.filter((x) => x.item === l.item && here(x));
            const share = (lineKg[l.no] || 0) + (same[0] === l ? thisKg[l.item] || 0 : 0);
            const pk = pend?.byLine?.[l.no] || 0;
            const open = Math.max(0, openKg(order, l, type) - pk);
            const after = open - share;
            return (
              <tr key={l.no} style={here(l) ? undefined : { opacity: 0.45 }} title={here(l) ? '' : `Dòng này ${type === 'in' ? 'nhập về' : 'xuất từ'} kho ${lineWh(order, l, type)}`}><td>{onStock ? <ItemCode code={l.item} onStock={onStock} /> : l.item}</td><td>{l.itemName}</td>
                {perLine && <>{sto ? <><td>{lineFrom(order, l)}</td><td>{lineTo(order, l)}</td></> : <td>{lineWh(order, l)}</td>}{order.type === 'SO' && <td>{lineShip(order, l)}</td>}<td>{l.goodsStatus || (order.type === 'SO' ? 'KTC/DGC' : '')}</td><td>{fmtDate(l.dueDate)}</td></>}<td className="num">{t(l.qtyKg)}</td>{(receiving || returning) && <td className="num">{t(num(l.doneKg))}</td>}
                <td className="num">{t(doneOf(l))}</td><td className="num">{t(open)}{pk ? <div className="small" style={{ color: 'var(--amber)' }}>đã trừ {t(pk)} phiếu chờ nhận</div> : null}</td><td className="num">{share ? t(share) : ''}</td>
                <td className="num" style={after < 0 ? { color: 'var(--red)', fontWeight: 600 } : { fontWeight: 600 }}>{t(after)}{after < 0 ? ' (vượt đơn)' : ''}</td></tr>
            );
          })}
        </tbody>
      </table>
      {lines.some((l) => { const it = type === 'in' ? l.item : stockById.get(l.stockId)?.item; return it && !order.lines.some((x) => x.item === it); }) &&
        <div className="error-box">Có mặt hàng không nằm trong đơn {order.id}.</div>}
    </div>
  );
}

// Ô chọn vị trí: mỗi vị trí hiện chỗ trống + mã hàng đang chứa (để dồn vị trí khi kho đầy), gõ mã hàng để tìm vị trí đang chứa mã đó.
// item: mã hàng của dòng → chọn vị trí đang chứa mã khác thì hỏi lại; Cancel = bỏ chọn
// used: Map vị trí → số pallet các dòng KHÁC trên cùng phiếu (chưa lưu) đã xếp vào vị trí đó → trừ vào chỗ trống,
// vị trí có sức chứa đã đầy thì ẩn khỏi danh sách (trừ vị trí đang chọn của dòng)
export function LocationSelect({ value, onChange, locations, exclude, wh, item, party, used }) {
  // Thêm nhanh vị trí: ghi vào Kho chung của kho (vị trí dùng chung cho các pháp nhân), kho riêng thì ghi vào chính kho
  const whCode = (wh && locWh(wh)) || locations[0]?.warehouse || '';
  // Kho Mua nội địa (vị trí theo mã NCC / khách): chỉ hiện vị trí "Mã NCC - …" của NCC / khách trên phiếu
  const byParty = party !== undefined && !!wh && locByParty(wh);
  const pCode = String(party || '').trim();
  const list0 = byParty ? locations.filter((x) => locOfParty(x, pCode) || x.code === value) : locations;
  // KHO KHÁCH HÀNG (LE 16/12/2026): mỗi khách / NCC 1 vị trí mặc định "Mã kho chung - Mã KH/NCC", tự chọn, chưa có thì tự tạo.
  // LE 20/12/2026: hàng mượn để ở chỗ khác (không ở kho của khách cho mượn) → chọn / bấm + thêm vị trí "Mã KH - Vị trí" như Mua nội địa;
  // không bắt buộc: để trống / chưa chọn thì dùng vị trí mặc định
  const { email: myEmail } = useApp();
  const autoLoc = byParty && !exclude && autoPartyLoc(wh);
  const autoCode = autoLoc && pCode ? autoPartyLocCode(wh, pCode) : '';
  const autoHas = !!autoCode && locations.some((x) => x.code.toUpperCase() === autoCode.toUpperCase());
  const [autoErr, setAutoErr] = useState('');
  // Vị trí đang chọn thuộc khách này (mặc định, "Mã KH - …", hoặc vị trí có trường partner = khách) → giữ; khác (đổi khách, trống) → về mặc định
  const valueOfParty = !!value && (value === autoCode || String(value).toUpperCase().startsWith(`${pCode.toUpperCase()}${PARTY_SEP}`)
    || (!!autoCode && String(value).toUpperCase().startsWith(`${autoCode.toUpperCase()}${PARTY_SEP}`))
    || locOfParty(locations.find((x) => x.code === value), pCode));
  useEffect(() => {
    if (!autoCode) return;
    if (!valueOfParty) onChange(autoCode);
    if (autoHas) return;
    const id = `${whCode}__${autoCode}`;
    getDoc(doc(db, 'locations', id)).then((old) => (old.exists() ? null : setDoc(doc(db, 'locations', id), { warehouse: whCode, code: autoCode, partner: pCode, currentPallets: 0,
      createdAt: serverTimestamp(), createdBy: myEmail, updatedAt: serverTimestamp(), updatedBy: myEmail })))
      .then(() => setAutoErr('')).catch((e) => setAutoErr(`Không tạo được vị trí ${autoCode}: ${e.message}`));
  }, [autoCode, autoHas, valueOfParty]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nhập kho (có used) ở kho tích "chỉ hiện vị trí trống / cùng mã": ẩn vị trí đang chứa mã khác (vẫn giữ vị trí đang chọn của dòng).
  // Gõ đúng nguyên mã vị trí vào ô tìm thì vẫn hiện, để kho dồn nhiều mã vào 1 vị trí khi đã xem Tồn kho theo vị trí
  const [typed, setTyped] = useState('');
  const sameOnly = !!used && !!item && sameItemOnly(wh || whCode);
  const exact = (x) => typed && x.code.trim().toUpperCase() === typed.trim().toUpperCase();
  const list = sameOnly ? list0.filter((x) => x.code === value || !otherItemsAt(x, item) || exact(x)) : list0;
  const choose = (v) => {
    const other = otherItemsAt(locations.find((x) => x.code === v), item);
    if (other && !window.confirm(`${DIFF_ITEM_MSG}?\n\nVị trí ${v} đang chứa: ${other.join(', ')}\nMã hàng nhập: ${item}`)) return onChange('');
    onChange(v);
  };
  const sel = (
    <Select value={value} onChange={(e) => choose(e.target.value)} searchable={list0.length > 0} onSearch={sameOnly ? setTyped : undefined}>
      <option value="">{byParty ? (pCode ? (autoCode ? `-- Mặc định ${autoCode} --` : `-- Vị trí của ${pCode} --`) : '-- Chọn NCC / khách trước --') : '-- Vị trí --'}</option>
      {autoCode && !autoHas && <option value={autoCode}>{autoCode} · vị trí mặc định (đang tạo)</option>}
      {list.filter((x) => x.code !== exclude && (x.code === value || !used || !hasCapacity(x) || num(x.capacity) - num(x.currentPallets) - (used.get(x.code) || 0) > 0.01)).sort((a, b) => a.code.localeCompare(b.code)).map((x) => {
        const free = Math.max(0, num(x.capacity) - num(x.currentPallets) - (used?.get(x.code) || 0));
        // Có hàng nhưng chưa quy đổi được pallet (mã hàng thiếu quy cách): không báo "trống" mà ghi số kg đang có
        const occ = num(x.currentPallets) > 0.001 || !(num(x.stockKg) > 0.001) ? '' : ` · đang có ${fmtNum(x.stockKg)} kg`;
        const room = num(x.capacity) ? `${num(x.currentPallets) > 0.001 || occ || used?.get(x.code) ? 'còn' : 'trống'} ${fmtNum(free, 1)}/${fmtNum(x.capacity)} pallet` : num(x.currentPallets) > 0.001 || occ ? 'có hàng' : 'trống';
        const its = x.items || [];
        const itTxt = its.length ? ` · Mã: ${its.slice(0, 4).join(', ')}${its.length > 4 ? ` +${its.length - 4}` : ''}` : '';
        const same = item && its.includes(item) ? ' ✔' : '';
        return <option key={x.code} value={x.code} disabled={x.locked} data-search={its.join(' ')}>{x.blockStock ? '🚫 ' : ''}{x.code} · {room}{occ}{itTxt}{same}{x.locked ? ' (khóa)' : ''}{x.blockStock ? ' · khu hàng block' : ''}</option>;
      })}
    </Select>
  );
  if (byParty && autoLoc) {
    if (!pCode) return <span className="small">-- Chọn khách / NCC trước --</span>;
    return <>
      <div className="cell-add" title={`Mặc định ${autoCode} (hàng để tại kho của khách). Hàng để chỗ khác: chọn hoặc bấm + thêm vị trí`}>{sel}<PartyLocAdd whCode={whCode} party={pCode} prefix={autoCode} locations={locations} onAdded={onChange} /></div>
      {autoErr && <small className="small" style={{ color: 'var(--red)', display: 'block' }}>{autoErr}</small>}
    </>;
  }
  if (byParty) return <div className="cell-add">{sel}<PartyLocAdd whCode={whCode} party={pCode} locations={locations} onAdded={onChange} /></div>;
  return (
    <WithAdd cat="locations" preset={whCode ? { warehouse: whCode } : undefined} onAdded={(id, r) => onChange(r?.code || String(id).split('__').pop())}>
      {sel}
    </WithAdd>
  );
}

// Thêm nhanh vị trí "Mã NCC - Vị trí" ngay trên phiếu nhập (Kho Mua nội địa): chỉ gõ phần vị trí, mã NCC / khách lấy từ phiếu
// prefix (KHO KHÁCH HÀNG, LE 20/12/2026): vị trí thêm có dạng "Mã kho - Mã KH - Vị trí", VD KHOKHACHHANG - BBDD - KHO A
function PartyLocAdd({ whCode, party, prefix, locations, onAdded }) {
  const { email, hasRole } = useApp();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!hasRole('thu_kho', 'ke_toan')) return null;
  const save = async () => {
    const p = pos.trim().replace(/\s+/g, ' ');
    if (!p) return setErr('Nhập tên vị trí');
    if (/[/]/.test(p) || p.includes('__')) return setErr('Vị trí không được có dấu / hoặc __');
    const code = prefix ? `${prefix}${PARTY_SEP}${p}` : partyLocCode(party, p);
    if (locations.some((x) => x.code.toUpperCase() === code.toUpperCase())) { onAdded(locations.find((x) => x.code.toUpperCase() === code.toUpperCase()).code); setOpen(false); setPos(''); return null; }
    setBusy(true); setErr('');
    try {
      const id = `${whCode}__${code}`;
      const old = await getDoc(doc(db, 'locations', id));
      if (!old.exists()) await setDoc(doc(db, 'locations', id), { warehouse: whCode, code, partner: party, currentPallets: 0, createdAt: serverTimestamp(), createdBy: email, updatedAt: serverTimestamp(), updatedBy: email });
      onAdded(code); setOpen(false); setPos('');
    } catch (e) { setErr(`Không thêm được vị trí: ${e.message}`); } finally { setBusy(false); }
    return null;
  };
  if (!party) return null;
  if (!open) return <button type="button" className="btn sm quick-add" title={`Thêm vị trí mới cho ${party}`} onClick={() => setOpen(true)}>+</button>;
  return (
    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
      <b className="mono">{prefix || party}{PARTY_SEP}</b>
      <input autoFocus value={pos} placeholder="Vị trí mới, VD KHO1" style={{ width: 130 }} onChange={(e) => setPos(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }} />
      <button type="button" className="btn sm primary" disabled={busy} onClick={save}>Thêm</button>
      <button type="button" className="btn sm" onClick={() => { setOpen(false); setErr(''); }}>✕</button>
      {err && <small className="small" style={{ color: 'var(--red)', width: '100%' }}>{err}</small>}
    </span>
  );
}

// Thứ tự nhập: Số kg → Pallet → Số bao (kg là đơn vị chính; tấn, pallet là quy đổi); sửa ô nào thì hai ô kia tự tính lại
function QtyFields({ l, onKg, onPallets, onBags, palletExtra }) {
  return (
    <>
      <Field label="Số kg">
        <input type="number" step="any" value={l.kgTxt ?? (l.kg === '' || l.kg == null ? '' : parseFloat(num(l.kg).toFixed(3)))} onChange={(e) => onKg(e.target.value)} />
        {num(l.kg) > 0 && <small className="small">= {fmtNum(num(l.kg) / 1000, 3)} tấn</small>}
      </Field>
      <Field label="Pallet"><input type="number" step="any" value={l.pallets} onChange={(e) => onPallets(e.target.value)} />{palletExtra}</Field>
      <Field label="Số bao"><input type="number" step="any" value={l.bags} onChange={(e) => onBags(e.target.value)} /></Field>
    </>
  );
}

// Bên nhận thế chấp mặc định cho hàng HTC: Techcombank (mã / tên có "Tech" hoặc "TCB") — quy tắc của người dùng
export const defaultPledgee = (pledgees) => (pledgees || []).find((p) => /tech|\btcb\b/i.test(`${p.code} ${p.name}`))?.code || '';

export function InLine({ l, set, itemMap, locations, statuses, pledgees, wh, cap, onSplit, onLocation, party, used }) {
  // Quy cách đóng gói (⚙ Quy cách, 🔧 Fix, cảnh báo "chưa có quy cách") chỉ cần ở kho tính sức chứa theo pallet (Kho chung Đức Hòa);
  // kho tích "Không cần sức chứa" (Cảng, Mua nội địa, 3PL…) không cần thiết lập (LE 16/12/2026)
  const needSpec = !!wh && !noCapacity(wh);
  const it0 = itemMap.get(l.item);
  // Quy cách của dòng: quy cách riêng (Fix) nếu có, không thì quy cách mã hàng
  const it = withPack(it0, l);
  const [panel, setPanel] = useState(''); // '' | 'spec' (quy cách mã hàng) | 'pack' (Fix quy cách riêng dòng)
  const pCode = String(party || '').trim();
  // Quy cách riêng lần trước của NCC này cho mã này: tự điền khi dòng chưa có (người dùng vẫn đổi / bỏ được)
  const memo = pCode && it0?.packBy?.[pCode];
  useEffect(() => {
    if (!memo || hasPack(l) || l.packOff) return;
    set(packPatch(it0, l, { bagsPerLayer: num(memo.bagsPerLayer), layersPerPallet: num(memo.layersPerPallet) }));
  }, [l.item, pCode, memo?.bagsPerLayer, memo?.layersPerPallet]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hàng HTC chưa chọn bên nhận thế chấp (đơn ghi HTC, hoặc đơn chưa ghi rồi chọn HTC khi nhập): tự điền Tech
  const techPl = defaultPledgee(pledgees);
  useEffect(() => {
    if (l.goodsStatus === 'HTC' && !l.pledgee && techPl) set({ pledgee: techPl });
  }, [l.goodsStatus, l.pledgee, techPl]); // eslint-disable-line react-hooks/exhaustive-deps
  const setBags = (v) => set({ bags: v, pallets: suggestPallets(it, v), kg: kgOf(it, v), kgTxt: undefined });
  const setKg = (v) => {
    const kg = v === '' ? '' : r3(num(v));
    const bags = kg !== '' && num(it?.bagWeight) ? r3(kg / num(it.bagWeight)) : '';
    // Mã hàng chỉ khai báo kg/pallet (không có kg/bao): pallet quy đổi thẳng từ kg
    const byKg = bags === '' && kg !== '' ? estPallets(it, { kg }) : 0;
    set({ kgTxt: v, kg, bags: bags === '' ? l.bags : bags, pallets: bags === '' ? (byKg || l.pallets) : suggestPallets(it, bags) });
  };
  // Vừa lưu quy cách cho mã hàng: tính lại pallet / bao của dòng theo quy cách mới
  const onSpec = (spec) => {
    const x = withPack({ ...it0, ...spec }, l);
    const bags = num(l.bags) ? num(l.bags) : num(l.kg) && num(x.bagWeight) ? r3(num(l.kg) / num(x.bagWeight)) : '';
    const pallets = bags !== '' ? suggestPallets(x, bags) : estPallets(x, { kg: l.kg });
    set({ ...(bags !== '' ? { bags } : {}), ...(pallets ? { pallets } : {}) });
  };
  const setPallets = (v) => {
    const per = num(it?.bagsPerLayer) * num(it?.layersPerPallet);
    const bags = per && v !== '' ? r3(num(v) * per) : '';
    set({ pallets: v, ...(bags === '' ? {} : { bags, kg: kgOf(it, bags) === '' ? l.kg : kgOf(it, bags), kgTxt: undefined }) });
  };
  return (
    <div className="mv-grid">
      <Field label="Mã hàng" required>
        <WithAdd cat="items" onAdded={(id) => set({ item: id })}><input list="dl-mv-item" value={l.item} onChange={(e) => { const x = itemMap.get(e.target.value); set({ item: e.target.value, ...(e.target.value !== l.item ? { pack: null, packOff: false } : {}), ...(x && l.bags ? { pallets: suggestPallets(x, l.bags), kg: kgOf(x, l.bags), kgTxt: undefined } : {}) }); }} /></WithAdd>
        {it && <small className="small">{it.name}</small>}
      </Field>
      <Field label="Lot" required={lotRequired(it)} help={lotRequired(it) ? 'Mã bắt buộc quản lý lot' : ''}><input value={l.lot} title={lotRequired(it) ? LOT_REQ_HINT : ''} onChange={(e) => set({ lot: e.target.value })} /></Field>
      {/* NSX, HSD chỉ hiện với mã hàng có tích "Quản lý NSX / HSD" (hạt nhựa không cần) */}
      {(it?.trackDates || l.mfgDate || l.expDate) && <>
        <Field label="NSX"><input type="date" value={l.mfgDate} onChange={(e) => set({ mfgDate: e.target.value })} /></Field>
        <Field label="HSD"><input type="date" value={l.expDate} onChange={(e) => set({ expDate: e.target.value })} /></Field>
      </>}
      <Field label="Vị trí" required><LocationSelect value={l.location} onChange={(v) => (onLocation ? onLocation(v) : set({ location: v }))} locations={locations} wh={wh} item={l.item} party={party} used={used} />
        {cap?.acked && <small className="small" style={{ color: 'var(--amber)' }}>Đã xác nhận nhập vượt: {l.location} còn trống {fmtNum(cap.free, 2)}/{fmtNum(cap.capacity)}, dòng này {fmtNum(cap.need, 2)} pallet</small>}
        {(() => { const o = otherItemsAt(locations.find((x) => x.code === l.location), l.item); return o && <small className="small" style={{ color: 'var(--amber)' }}>⚠ Vị trí {l.location} đang chứa mã khác: {o.join(', ')}</small>; })()}
        {/* Phiếu nhập ghi tồn ngay khi lưu: kho chưa chọn / kho chưa khai báo vị trí thì nói rõ cách làm */}
        {wh === '' && <small className="small" style={{ color: 'var(--amber)' }}>Chọn kho nhập ở ô Kho phía trên trước</small>}
        {wh && party !== undefined && autoPartyLoc(wh) && <small className="small">Kho {locWh(wh)}: hàng để tại kho của khách thì giữ vị trí mặc định{party ? <> <b>{autoPartyLocCode(wh, party)}</b></> : ''}; hàng để chỗ khác thì chọn hoặc bấm + thêm vị trí <b>{party ? autoPartyLocCode(wh, party) : `${locWh(wh)}${PARTY_SEP}Mã KH`}{PARTY_SEP}Vị trí</b></small>}
        {wh && party !== undefined && locByParty(wh) && !autoPartyLoc(wh) && <small className="small">Kho {locWh(wh)}: vị trí theo NCC / khách, dạng <b>{party || 'Mã NCC'}{PARTY_SEP}Vị trí</b>{party ? ' · bấm + để thêm vị trí mới' : ''}</small>}
        {wh && !locations.length && <small className="small" style={{ color: 'var(--amber)' }}>Kho {wh}{locWh(wh) !== wh ? ` (kho chung ${locWh(wh)})` : ''} chưa có vị trí nào: bấm + để thêm</small>}
        {l.toBlock && !locations.find((x) => x.code === l.location)?.blockStock && <small className="small" style={{ color: 'var(--amber)' }}>Hàng khách trả hư hỏng / cần kiểm tra: nên để ở vị trí 🚫 khu hàng block{locations.some((x) => x.blockStock) ? '' : ' (kho chưa có, tích "Khu hàng block" ở Vị trí lưu trữ)'}</small>}
        {locations.find((x) => x.code === l.location)?.blockStock && <small className="small" style={{ color: 'var(--red)' }}>🚫 Khu hàng block: không xuất bán được</small>}
      </Field>
      <Field label="Tình trạng">
        <WithAdd cat="goodsStatus" onAdded={(id) => set({ goodsStatus: id })}>
          <Select value={l.goodsStatus} onChange={(e) => set({ goodsStatus: e.target.value })}>
            {statuses.map((s) => <option key={s.code} value={s.code}>{s.code} – {s.name}</option>)}
            {/* Tình trạng lấy từ đơn (VD HTC) mà danh mục chưa có: vẫn hiện đúng, không tự nhảy về KTC */}
            {l.goodsStatus && !statuses.some((s) => s.code === l.goodsStatus) && <option value={l.goodsStatus}>{l.goodsStatus}</option>}
            {!statuses.length && l.goodsStatus !== 'KTC' && <option value="KTC">KTC</option>}
          </Select>
        </WithAdd>
      </Field>
      {l.goodsStatus === 'HTC' && (
        <Field label="Bên nhận thế chấp" required>
          <WithAdd cat="pledgees" onAdded={(id) => set({ pledgee: id })}>
            <Select value={l.pledgee} onChange={(e) => set({ pledgee: e.target.value })}>
              <option value="">-- Chọn --</option>
              {pledgees.map((p) => <option key={p.code} value={p.code}>{p.code} – {p.name}</option>)}
            </Select>
          </WithAdd>
        </Field>
      )}
      <QtyFields l={l} onKg={setKg} onPallets={setPallets} onBags={setBags} palletExtra={it0 && needSpec && (
        // Nút ngay dưới ô Pallet: ⚙ thiết lập quy cách mã hàng (mã chưa có), 🔧 Fix quy cách riêng dòng này
        <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
          {!hasSpecOf(it0) && <button type="button" className="btn sm primary" title="Mã hàng chưa có quy cách: thiết lập ngay, lưu vào danh mục Mã hàng" onClick={() => setPanel(panel === 'spec' ? '' : 'spec')}>⚙ Quy cách</button>}
          <button type="button" className={`btn sm${hasPack(l) ? ' primary' : ''}`} title="Hàng về khác quy cách: số bao/lớp, số lớp/pallet riêng dòng này (không đổi quy cách mã hàng)" onClick={() => setPanel(panel === 'pack' ? '' : 'pack')}>🔧 Fix</button>
        </span>
      )} />
      {it0 && needSpec && <ItemSpec it={it0} onSaved={onSpec} open={panel === 'spec'} setOpen={(v) => setPanel(v ? 'spec' : '')} />}
      {it0 && needSpec && <LinePack it0={it0} l={l} set={set} party={pCode} open={panel === 'pack'} setOpen={(v) => setPanel(v ? 'pack' : '')} />}
      {cap?.over && <CapWarn cap={cap} onSplit={onSplit} />}
    </div>
  );
}

// Đặt / bỏ quy cách riêng của dòng và tính lại pallet (bao giữ nguyên; chưa có bao thì quy đổi từ kg)
function packPatch(it0, l, pack) {
  const x = withPack(it0, { pack });
  const bags = num(l.bags) ? num(l.bags) : num(l.kg) && num(x?.bagWeight) ? r3(num(l.kg) / num(x.bagWeight)) : '';
  const pallets = bags !== '' ? suggestPallets(x, bags) : estPallets(x, { kg: l.kg });
  return { pack, packOff: !pack, ...(bags !== '' ? { bags } : {}), pallets: pallets || (pack ? '' : l.pallets) };
}

// Nút Fix: hàng về khác quy cách mã hàng (NCC khác, hàng xá chất lại…) → nhập số bao/lớp, số lớp/pallet cho riêng dòng này.
// Không đổi quy cách mã hàng. Nhớ theo mã hàng + NCC để lần sau NCC đó giao mã đó tự điền.
function LinePack({ it0, l, set, party, open, setOpen }) {
  const { email } = useApp();
  const [f, setF] = useState({ bagsPerLayer: '', layersPerPallet: '' });
  const [err, setErr] = useState('');
  const on = hasPack(l);
  useEffect(() => { if (open) { setF({ bagsPerLayer: l.pack?.bagsPerLayer ?? '', layersPerPallet: l.pack?.layersPerPallet ?? '' }); setErr(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const per = num(f.bagsPerLayer) * num(f.layersPerPallet);
  const desc = (p) => { const b = num(p.bagsPerLayer) * num(p.layersPerPallet); const kg = b * num(it0.bagWeight); return `${fmtNum(p.bagsPerLayer)} bao/lớp × ${fmtNum(p.layersPerPallet)} lớp = ${fmtNum(b)} bao/pallet${kg ? ` (${fmtNum(kg)} kg)` : ''}`; };
  const save = () => {
    if (!(num(f.bagsPerLayer) > 0 && num(f.layersPerPallet) > 0)) return setErr('Nhập số bao/lớp và số lớp/pallet (> 0)');
    const pack = { bagsPerLayer: num(f.bagsPerLayer), layersPerPallet: num(f.layersPerPallet) };
    set(packPatch(it0, l, pack)); setOpen(false);
    // Nhớ theo NCC (lỗi quyền thì bỏ qua, dòng vẫn dùng quy cách riêng)
    if (party) updateDoc(doc(db, 'items', String(it0.code).replace(/\//g, '_')), new FieldPath('packBy', party), { ...pack, at: new Date().toISOString(), by: email }).catch(() => {});
    return null;
  };
  if (!open) {
    return (
      <div className="small" style={{ gridColumn: '1 / -1', color: on ? 'var(--amber)' : undefined }}>
        {on ? <>📦 Quy cách riêng dòng này: <b>{desc(l.pack)}</b>{party && it0.packBy?.[party] ? ` · theo lần giao trước của ${party}` : ''} </> : <>Hàng về khác quy cách mã hàng? </>}
        <button type="button" className={`btn sm${on ? ' primary' : ''}`} title="Số bao/lớp, số lớp/pallet của riêng dòng này (không đổi quy cách mã hàng)" onClick={() => setOpen(true)}>🔧 Fix pallet</button>
        {on && <button type="button" className="btn sm" onClick={() => set(packPatch(it0, l, null))}>Dùng quy cách mã hàng</button>}
      </div>
    );
  }
  const inp = (k, label) => (
    <label className="small" style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>{label}
      <input type="number" step="any" min="0" autoFocus={k === 'bagsPerLayer'} value={f[k]} style={{ width: 100 }} onChange={(e) => setF((o) => ({ ...o, [k]: e.target.value }))}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }} />
    </label>
  );
  const kg = per * num(it0.bagWeight);
  const total = per ? (num(l.bags) ? num(l.bags) / per : kg && num(l.kg) ? num(l.kg) / kg : 0) : 0;
  return (
    <div className="card" style={{ gridColumn: '1 / -1', margin: 0, padding: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <b className="small" style={{ width: '100%' }}>🔧 Quy cách riêng dòng {it0.code} (chỉ dòng này, không đổi quy cách mã hàng{party ? `; nhớ cho lần sau ${party} giao mã này` : ''})</b>
      {inp('bagsPerLayer', 'Số bao/lớp')}
      {inp('layersPerPallet', 'Số lớp/pallet')}
      {per > 0 && <span className="small">= {fmtNum(per)} bao{kg ? `, ${fmtNum(kg)} kg` : ''}/pallet{total ? <> → cần <b>{fmtNum(Math.ceil(total * 100) / 100, 2)} pallet</b></> : ''}</span>}
      <button type="button" className="btn sm primary" onClick={save}>Áp dụng</button>
      <button type="button" className="btn sm" onClick={() => setOpen(false)}>Hủy</button>
      {err && <small className="small" style={{ color: 'var(--red)', width: '100%' }}>{err}</small>}
    </div>
  );
}

// Quy cách mã hàng ngay trên dòng phiếu nhập: mã chưa có quy cách thì mở sẵn ô nhập, lưu thẳng vào danh mục Mã hàng
// (không phải quay lại danh mục). Pallet của dòng tự tính lại theo quy cách vừa lưu.
const hasSpecOf = (it) => !!(num(it?.bagsPerLayer) * num(it?.layersPerPallet) || num(it?.palletWeight));
export function ItemSpec({ it, onSaved, open, setOpen }) {
  const { email, isAdmin, hasRole } = useApp();
  const missing = !hasSpecOf(it);
  const [f, setF] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const canEdit = isAdmin || hasRole('thu_kho', 'ke_toan', 'kinh_doanh');
  useEffect(() => { setF({ bagWeight: it.bagWeight ?? '', bagsPerLayer: it.bagsPerLayer ?? '', layersPerPallet: it.layersPerPallet ?? '', palletWeight: it.palletWeight ?? '' }); setErr(''); }, [it.code, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const per = num(f.bagsPerLayer) * num(f.layersPerPallet);
  const autoPw = per * num(f.bagWeight);
  const txt = (x) => {
    const p = num(x.bagsPerLayer) * num(x.layersPerPallet);
    const pw = num(x.palletWeight) || p * num(x.bagWeight);
    return [num(x.bagWeight) && `${fmtNum(x.bagWeight)} kg/bao`, p && `${fmtNum(x.bagsPerLayer)} bao/lớp × ${fmtNum(x.layersPerPallet)} lớp = ${fmtNum(p)} bao/pallet`, pw && `${fmtNum(pw)} kg/pallet`].filter(Boolean).join(' · ');
  };
  const save = async () => {
    const v = (k) => (f[k] === '' || f[k] == null ? null : num(f[k]));
    if (!(per || num(f.palletWeight))) return setErr('Nhập Số bao/lớp + Số lớp/pallet, hoặc Kg/pallet');
    if (['bagWeight', 'bagsPerLayer', 'layersPerPallet', 'palletWeight'].some((k) => v(k) != null && v(k) <= 0)) return setErr('Các số phải lớn hơn 0');
    const spec = { bagWeight: v('bagWeight'), bagsPerLayer: v('bagsPerLayer'), layersPerPallet: v('layersPerPallet'), palletWeight: autoPw || v('palletWeight') };
    setBusy(true); setErr('');
    try {
      await updateDoc(doc(db, 'items', String(it.code).replace(/\//g, '_')), { ...spec, updatedAt: serverTimestamp(), updatedBy: email });
      onSaved(spec); setOpen(false);
    } catch (e) {
      setErr(/permission/i.test(e.message) ? 'Chưa có quyền lưu quy cách (quản trị cần dán lại Rules Firestore mới)' : `Không lưu được: ${e.message}`);
    } finally { setBusy(false); }
    return null;
  };
  if (!open) {
    return (
      <div className="small" style={{ gridColumn: '1 / -1', color: missing ? 'var(--amber)' : undefined }}>
        {missing ? <>⚠ Mã {it.code} chưa có quy cách đóng gói: phải gõ số pallet tay. </> : <>Quy cách {it.code}: {txt(it)} </>}
        {canEdit && <button type="button" className={`btn sm${missing ? ' primary' : ''}`} onClick={() => setOpen(true)}>⚙ {missing ? 'Thiết lập quy cách' : 'Sửa'}</button>}
      </div>
    );
  }
  const inp = (k, label, ph) => (
    <label className="small" style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>{label}
      <input type="number" step="any" min="0" value={f[k]} placeholder={ph} style={{ width: 110 }} onChange={(e) => setF((o) => ({ ...o, [k]: e.target.value }))}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }} />
    </label>
  );
  return (
    <div className="card" style={{ gridColumn: '1 / -1', margin: 0, padding: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <b className="small" style={{ width: '100%' }}>⚙ Quy cách mã {it.code} (lưu vào danh mục Mã hàng, dùng cho mọi phiếu sau)</b>
      {inp('bagWeight', 'Kg/bao', 'VD 25')}
      {inp('bagsPerLayer', 'Số bao/lớp', 'VD 5')}
      {inp('layersPerPallet', 'Số lớp/pallet', 'VD 11')}
      {autoPw ? <span className="small">= {fmtNum(per)} bao, <b>{fmtNum(autoPw)} kg</b>/pallet</span> : inp('palletWeight', 'Hoặc Kg/pallet', 'VD 1375')}
      <button type="button" className="btn sm primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu quy cách'}</button>
      <button type="button" className="btn sm" onClick={() => setOpen(false)}>Hủy</button>
      {err && <small className="small" style={{ color: 'var(--red)', width: '100%' }}>{err}</small>}
    </div>
  );
}

// Cảnh báo dòng nhập vượt số pallet còn trống của vị trí + nút chia thành nhiều dòng
function CapWarn({ cap, onSplit }) {
  return (
    <div className="error-box" style={{ gridColumn: '1 / -1', margin: 0 }}>
      ⚠ <b>{OVER_CAP_MSG}</b>: {cap.location} còn trống {fmtNum(cap.free, 2)}/{fmtNum(cap.capacity)} pallet, dòng này {fmtNum(cap.need, 2)} pallet.{' '}
      {onSplit && <button type="button" className="btn sm" onClick={onSplit}>✂ Chia thành nhiều dòng (mỗi dòng ≤ {fmtNum(cap.capacity)} pallet)</button>}
    </div>
  );
}

// Ô tích bắt buộc khi vẫn nhập vượt giới hạn vị trí
export function OverCapConfirm({ caps, checked, onChange }) {
  const over = caps.filter((c) => c?.over);
  if (!over.length) return null;
  return (
    <div className="error-box">
      ⚠ {OVER_CAP_MSG} ở {over.length} dòng ({[...new Set(over.map((c) => c.location))].join(', ')}). Chia thành nhiều dòng để chọn vị trí khác, hoặc{' '}
      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 600 }}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {OVER_CAP_CONFIRM}
      </label>
    </div>
  );
}

// Pallet các dòng khác (≠ i) trên phiếu đã xếp theo vị trí: ô chọn vị trí của dòng i trừ đi để không chọn trùng vị trí đã đầy
export function usedByOthers(lines, i, itemMap) {
  const m = new Map();
  lines.forEach((l, j) => {
    if (j === i || !l.location) return;
    const p = estPallets(itemMap.get(l.item), l);
    if (p > 0) m.set(l.location, (m.get(l.location) || 0) + p);
  });
  return m;
}

// Thay dòng i bằng các dòng đã chia theo sức chứa vị trí
export const splitLineAt = (lines, i, cap) => [...lines.slice(0, i), ...splitByCapacity(lines[i], cap), ...lines.slice(i + 1)];

const STATUS_COLS = ['HTC', 'KTC', 'DGC'];
// Bảng tồn kho dạng cột để tick chọn nhiều dòng; dòng bị khóa xuất (HTC khi xuất bán) không chọn được
function StockPicker({ rows: allRows, blocked, whName, filter, setFilter, chosen, onClose, onPick, loading, total, company, otherCo, onAllCo, filtered, crossLabel, onlyItems, onItemStock, onSwap, canSwap }) {
  // Phiếu theo đơn / DO: chỉ hiện tồn các mã hàng của đơn; mã nào hết tồn thì báo rõ (xem tồn kho khác / đổi mã)
  const only = onlyItems?.length ? new Set(onlyItems) : null;
  const rows = only ? allRows.filter((r) => only.has(r.item)) : allRows;
  const outOf = only && !loading ? onlyItems.filter((it) => !allRows.some((r) => r.item === it && !blocked(r))) : [];
  const allLabel = crossLabel ? '🏛️ Lấy tồn công ty cùng chủ (chuyển pháp nhân)' : 'Xem tồn của mọi công ty';
  const [sel, setSel] = useState(() => new Set());
  const others = [...new Set(rows.map((r) => r.goodsStatus))].filter((c) => !STATUS_COLS.includes(c));
  const cols = [...STATUS_COLS, ...others];
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const sumBy = (c) => rows.filter((r) => r.goodsStatus === c).reduce((a, r) => a + num(r.kg), 0);
  return (
    <Modal title={`Tồn kho ${whName} – tick chọn hàng`} onClose={onClose} wide>
      <input type="search" placeholder="Lọc theo mã hàng, tên, lot, vị trí…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: '100%', marginBottom: 8 }} autoFocus />
      {only && <div className="hint" style={{ marginBottom: 8 }}>Chỉ hiện tồn mã hàng của đơn / DO: {onlyItems.join(', ')}.</div>}
      {outOf.length > 0 && !filtered && outOf.map((it) => (
        <div key={it} className="error-box" style={{ marginBottom: 8 }}>
          ⛔ <b>Kho {whName} hết tồn mã {it}</b>{company ? ` (công ty ${company})` : ''}. Xem tồn các kho rồi chọn kho có tồn ở ô Kho cạnh mã hàng:{' '}
          {onItemStock && <button type="button" className="btn sm" onClick={() => onItemStock(it)}>📦 Tồn {it} các kho</button>}
          {onSwap && canSwap?.(it) && <> hoặc <button type="button" className="btn sm" onClick={() => onSwap(it)}>🔁 Đổi mã</button> (xem tồn mã khác, chọn mã thay thế)</>}
        </div>
      ))}
      {crossLabel && company && (onAllCo && otherCo ? <div className="hint" style={{ marginBottom: 8 }}>Đang hiện tồn của công ty xuất <b>{company}</b>. Thiếu hàng? <button type="button" className="btn sm" onClick={onAllCo}>{allLabel}</button></div>
        : !onAllCo ? <div className="hint" style={{ marginBottom: 8 }}>Hiện cả tồn công ty cùng chủ: dòng tô vàng là <b>chuyển pháp nhân</b> (phiếu giao vẫn mang tên {company}, kế toán được báo khi lưu).</div> : null)}
      <div className="table-wrap" style={{ maxHeight: '60vh', overflow: 'auto' }}>
        <table className="picker">
          <thead><tr><th></th><th>Công ty</th><th>Kho</th><th>Mã hàng</th><th>Tên hàng</th><th>Lot</th><th>Vị trí</th><th>Ngày nhập</th>
            {cols.map((c) => <th key={c} className="num">{c} (kg)</th>)}<th className="num">Pallet</th><th className="num">Số bao</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const lock = blocked(r); const had = chosen.has(r._id);
              return (
                <tr key={r._id} className={lock ? 'locked' : sel.has(r._id) ? 'picked' : ''} onClick={noSel(() => !lock && !had && toggle(r._id))} style={{ cursor: lock || had ? 'not-allowed' : 'pointer' }}>
                  <td>{lock ? '🔒' : <input type="checkbox" checked={had || sel.has(r._id)} disabled={had} onChange={() => toggle(r._id)} onClick={(e) => e.stopPropagation()} />}</td>
                  <td style={crossLabel && company && r.company && r.company !== company ? { background: 'var(--amber-soft)', fontWeight: 600 } : undefined}>{r.company || ''}</td><td>{r.warehouse}</td><td>{r.item}</td><td>{r.itemName}</td><td>{r.lot || '-'}</td><td>{r.location}</td>
                  <td>{fmtDate(r.inDate)} <small className="small">({ageDays(r.inDate)} ngày)</small></td>
                  {cols.map((c) => <td key={c} className="num">{r.goodsStatus === c ? <b>{fmtNum(num(r.kg), 2)}</b> : ''}{r.goodsStatus === c && r.pledgee ? <small className="small"> {r.pledgee}</small> : ''}</td>)}
                  <td className="num">{fmtNum(r.pallets, 2)}</td><td className="num">{fmtNum(r.bags)}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={10 + cols.length} className="small">
              {loading ? 'Đang tải tồn kho…'
                : only && !filtered ? `Kho ${whName} không có tồn mã ${onlyItems.join(', ')}.`
                : !total ? `Kho ${whName} chưa có tồn kho nào (chưa có phiếu nhập được thủ kho xác nhận, hoặc chưa nhập tồn đầu kỳ).`
                : otherCo && rows.length === 0 && !filtered ? <>Kho có {otherCo} dòng tồn nhưng không thuộc công ty <b>{company}</b> đang chọn. {onAllCo && <button type="button" className="btn sm" onClick={onAllCo}>{allLabel}</button>}</>
                : <>Không có hàng tồn khớp bộ lọc{company ? ` (công ty ${company})` : ''}.{company && otherCo && onAllCo ? <> <button type="button" className="btn sm" onClick={onAllCo}>{allLabel}</button></> : null}</>}
            </td></tr>}
          </tbody>
          <tfoot><tr><td colSpan={8}>Cộng</td>{cols.map((c) => <td key={c} className="num">{fmtNum(sumBy(c), 2)}</td>)}<td colSpan={2}></td></tr></tfoot>
        </table>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, gap: 8, flexWrap: 'wrap' }}>
        <small className="small">🔒 = hàng bị khóa xuất. Xuất bán chọn được cả hàng HTC: phiếu lưu Chờ giải chấp, ghi xuất kho khi lập lệnh giải chấp. Hàng HTC của công ty cùng chủ cũng chọn được (bật Lấy tồn công ty cùng chủ): phiếu Chờ giải chấp, đề nghị giải chấp lập cho công ty đang cầm cố, giải chấp xong mới ghi xuất và chuyển pháp nhân. Có thể chọn nhiều dòng, kể cả KTC, DGC, HTC trong cùng một phiếu.</small>
        <button type="button" className="btn primary" disabled={!sel.size} onClick={() => onPick(rows.filter((r) => sel.has(r._id)))}>Thêm {sel.size} dòng vào phiếu</button>
      </div>
    </Modal>
  );
}

// Sửa số lượng 1 dòng xuất / chuyển: kg, bao, pallet đổi theo tỷ lệ của dòng tồn
function qtySetters(r, set) {
  return {
    bags: (v) => {
      if (!r || !num(r.bags)) return set({ bags: v, kgTxt: undefined });
      const k = num(v) / num(r.bags);
      set({ bags: v, pallets: r3(num(r.pallets) * k), kg: r3(num(r.kg) * k), kgTxt: undefined });
    },
    kg: (v) => {
      const kg = v === '' ? '' : r3(num(v));
      if (!r || !num(r.kg) || kg === '') return set({ kgTxt: v, kg });
      const k = kg / num(r.kg);
      set({ kgTxt: v, kg, bags: r3(num(r.bags) * k), pallets: r3(num(r.pallets) * k) });
    },
    pallets: (v) => {
      if (!r || !num(r.pallets) || v === '') return set({ pallets: v });
      const k = num(v) / num(r.pallets);
      set({ pallets: v, bags: r3(num(r.bags) * k), kg: r3(num(r.kg) * k), kgTxt: undefined });
    },
  };
}

function StockLine({ type, slipCo, l, set, onPickOut, rows, byId, blocked, releasable, locations, statuses, pledgees, onStock, itemMap }) {
  const r = byId.get(l.stockId);
  // Số lượng xuất/chuyển → pallet, kg chia theo tỷ lệ tồn
  const setBags = (v) => {
    if (!r || !num(r.bags)) return set({ bags: v, kgTxt: undefined });
    const k = num(v) / num(r.bags);
    set({ bags: v, pallets: r3(num(r.pallets) * k), kg: r3(num(r.kg) * k), kgTxt: undefined });
  };
  const setKg = (v) => {
    const kg = v === '' ? '' : r3(num(v));
    if (!r || !num(r.kg) || kg === '') return set({ kgTxt: v, kg });
    const k = kg / num(r.kg);
    set({ kgTxt: v, kg, bags: r3(num(r.bags) * k), pallets: r3(num(r.pallets) * k) });
  };
  const setPallets = (v) => {
    if (!r || !num(r.pallets) || v === '') return set({ pallets: v });
    const k = num(v) / num(r.pallets);
    set({ pallets: v, bags: r3(num(r.bags) * k), kg: r3(num(r.kg) * k), kgTxt: undefined });
  };
  const pick = (id) => {
    const x = byId.get(id);
    if (!x) return set({ stockId: id });
    if (onPickOut) return onPickOut(x);
    const all = type === 'move' || type === 'status';
    set({ stockId: id, bags: all ? x.bags : '', pallets: all ? x.pallets : '', kg: all ? x.kg : '', kgTxt: undefined });
  };
  return (
    <div className="mv-grid">
      {r ? (
        <div className="field full">
          <span>Hàng chọn từ tồn kho</span>
          <div className="stock-pick">
            <span><small>Công ty</small>{r.company || '-'}{slipCo && r.company && r.company !== slipCo ? <b style={{ color: 'var(--amber)' }}> 🏛️ chuyển pháp nhân → {slipCo}</b> : ''}</span><span><small>Kho</small>{r.warehouse}</span><span><small>Mã hàng</small><ItemCode code={r.item} onStock={onStock} /></span>
            <span className="grow"><small>Tên hàng</small>{r.itemName}</span><span><small>Lot</small>{r.lot || '-'}{lotRequired(itemMap?.get(r.item)) && <b style={{ color: 'var(--red)' }} title={LOT_REQ_HINT}> 🔖 lấy đúng lot</b>}</span><span><small>Vị trí</small>{r.location}</span>
            <span><small>Tình trạng</small>{r.goodsStatus}{r.pledgee ? ` (${r.pledgee})` : ''}{blocked(r) ? ' 🔒' : ''}{releasable?.(r) ? <b style={{ color: 'var(--amber)' }}> ⏳ phiếu chờ giải chấp</b> : ''}</span>
            <span><small>Còn</small>{fmtNum(num(r.kg), 2)} kg · {fmtNum(r.pallets, 2)} pl · {fmtNum(r.bags)} bao</span>
            <button type="button" className="btn sm ghost" onClick={() => set({ stockId: '', bags: '', pallets: '', kg: '', kgTxt: undefined })}>Đổi</button>
          </div>
        </div>
      ) : (
      <Field label="Dòng tồn (FIFO)" required size={{ width: 480 }}>
        <Select value={l.stockId} onChange={(e) => pick(e.target.value)}>
          <option value="">-- Chọn hàng trong kho --</option>
          {rows.map((x) => (
            <option key={x._id} value={x._id} disabled={blocked(x)}>
              {x.company ? `[${x.company}] ` : ''}{x.item} · lot {x.lot || '-'} · {x.location} · {x.goodsStatus}{x.pledgee ? `(${x.pledgee})` : ''} · {fmtNum(x.bags)} bao / {fmtNum(x.pallets, 2)} pl · nhập {fmtDate(x.inDate)} ({ageDays(x.inDate)} ngày){blocked(x) ? ' · KHÓA XUẤT' : releasable?.(x) ? ' · chờ giải chấp' : ''}
            </option>
          ))}
        </Select>
      </Field>
      )}
      {type === 'adjust' && (
        <Field label="Tăng / giảm">
          <Select value={l.sign} onChange={(e) => set({ sign: e.target.value })}><option value="+">Tăng (+)</option><option value="-">Giảm (−)</option></Select>
        </Field>
      )}
      {type === 'move' && <Field label="Đến vị trí" required><LocationSelect value={l.toLocation} onChange={(v) => set({ toLocation: v })} locations={locations} exclude={r?.location} item={r?.item} /></Field>}
      {type === 'status' && (
        <>
          <Field label="Tình trạng mới" required>
            <WithAdd cat="goodsStatus" onAdded={(id) => set({ toStatus: id })}>
              <Select value={l.toStatus} onChange={(e) => set({ toStatus: e.target.value })}>
                <option value="">-- Chọn --</option>
                {statuses.filter((s) => s.code !== r?.goodsStatus).map((s) => <option key={s.code} value={s.code}>{s.code} – {s.name}</option>)}
              </Select>
            </WithAdd>
          </Field>
          {l.toStatus === 'HTC' && (
            <Field label="Bên nhận thế chấp" required>
              <WithAdd cat="pledgees" onAdded={(id) => set({ toPledgee: id })}>
                <Select value={l.toPledgee} onChange={(e) => set({ toPledgee: e.target.value })}>
                  <option value="">-- Chọn --</option>
                  {pledgees.map((p) => <option key={p.code} value={p.code}>{p.code} – {p.name}</option>)}
                </Select>
              </WithAdd>
            </Field>
          )}
        </>
      )}
      <QtyFields l={l} onKg={setKg} onPallets={setPallets} onBags={setBags} />
    </div>
  );
}

// Bảng chọn đơn xuất kho: tìm theo số đơn, mã hàng, khách hàng, kho… → tích dòng đơn (cùng 1 đơn, cùng kho xuất) → nhập số lượng xuất
// Bảng chọn đơn cho phiếu xuất (SO / STO) và phiếu nhập (PO / STO): tìm kiếm, lọc nâng cao, chọn cột, kéo thả cột (lưu theo người dùng);
// tích 1 hay nhiều đơn (bấm ▸ để xem / chọn từng dòng hàng, sửa số kg) → "Tạo từng đơn" (mỗi đơn 1 phiếu, lập lần lượt) hoặc "Tạo gộp" (1 phiếu gộp)
function OrderPicker({ orders, type, openK, myWh, whCode, onClose, onPick }) {
  const isIn = type === 'in';
  const [q, setQ] = useState('');
  const [fWh, setFWh] = useState(whCode || '');
  const [fType, setFType] = useState('');
  const [sel, setSel] = useState({}); // số đơn → { dòng đơn: kg (chuỗi) }
  const [pickOrder, setPickOrder] = useState([]); // thứ tự tích đơn
  const [open, setOpen] = useState({});
  const [err, setErr] = useState('');
  const mine = new Set(myWh.map((w) => w.code));
  const types = [...new Set(orders.map((o) => o.type))];
  // Mỗi đơn 1 dòng; các dòng hàng còn phải xuất / nhập ở kho mình phụ trách
  const rows = useMemo(() => {
    const out = [];
    for (const o of orders) {
      const ls = [];
      for (const l of o.lines) {
        const left = openK(o, l, type);
        if (left <= 0.001) continue;
        const wh = lineWh(o, l, type);
        if (wh && !mine.has(wh)) continue;
        ls.push({ key: `${o.id}#${l.no}`, l, wh, left, due: l.dueDate || o.dueDate || '', ship: o.type === 'SO' ? lineShip(o, l) : '' });
      }
      if (!ls.length) continue;
      const party = o.type === 'STO' ? (isIn ? `từ kho ${[...new Set(o.lines.map((l) => lineFrom(o, l)).filter(Boolean))].join(', ')}` : `→ kho ${[...new Set(o.lines.map((l) => lineTo(o, l)).filter(Boolean))].join(', ')}`)
        : `${o.partyCode || ''} ${o.partyName || ''}`.trim();
      out.push({ id: o.id, o, ls, party, whs: [...new Set(ls.map((x) => x.wh || ''))], due: ls.map((x) => x.due).filter(Boolean).sort()[0] || '',
        ships: [...new Set(ls.map((x) => x.ship).filter(Boolean))].join(', '), items: [...new Set(ls.map((x) => x.l.item))].join(', '),
        itemNames: [...new Set(ls.map((x) => x.l.itemName).filter(Boolean))].join(', '), left: ls.reduce((a, x) => a + x.left, 0) });
    }
    return out;
  }, [orders]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownLines = (r) => r.ls.filter((x) => !fWh || !x.wh || x.wh === fWh);
  const picked = (r) => Object.values(sel[r.id] || {}).reduce((a, v) => a + num(v), 0);
  const cols = [
    { key: 'id', label: isIn ? 'Số đơn / lệnh' : 'Số đơn', locked: true, cls: 'mono nowrap', render: (r) => <>{r.id} <span className="badge">{r.o.type}</span></> , sortVal: (r) => r.id },
    { key: 'refNo', label: 'Số Ecount', hideDefault: true, render: (r) => r.o.refNo || '' },
    { key: 'date', label: 'Ngày đơn', hideDefault: true, date: true, sortVal: (r) => r.o.date || '', render: (r) => fmtDate(r.o.date) },
    { key: 'due', label: isIn ? 'ETA / ngày nhận' : 'Ngày giao', date: true, sortVal: (r) => r.due, render: (r) => fmtDate(r.due) },
    { key: 'party', label: isIn ? 'Nhà cung cấp / kho đi' : 'Khách hàng / kho nhận', sortVal: (r) => r.party, render: (r) => r.party },
    { key: 'company', label: 'Công ty', render: (r) => r.o.company || '' },
    { key: 'wh', label: isIn ? 'Kho nhập' : 'Kho xuất', sortVal: (r) => r.whs.join(', '), render: (r) => r.whs.map((w) => w || 'kho nào cũng được').join(', ') },
    ...(!isIn ? [{ key: 'ship', label: 'Mã giao', render: (r) => r.ships }] : []),
    { key: 'items', label: 'Mặt hàng', render: (r) => r.items },
    { key: 'itemNames', label: 'Tên hàng', hideDefault: true, render: (r) => r.itemNames },
    { key: 'sales', label: 'Sale', hideDefault: true, render: (r) => r.o.salesName || r.o.sales || '' },
    { key: 'left', label: isIn ? 'Còn phải nhập (kg)' : 'Còn phải xuất (kg)', num: true, sortVal: (r) => r.left, render: (r) => fmtNum(r.left, 2) },
    { key: 'pick', label: 'SL chọn (kg)', num: true, noFilter: true, sortVal: (r) => picked(r), render: (r) => (sel[r.id] ? <b>{fmtNum(picked(r), 2)}</b> : '') },
  ];
  const pid = `ordpick:${type}`;
  const [hidden, setHidden] = usePref(`${pid}:hidden`, cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref(`${pid}:cols`, []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hidden.includes(c.key));
  const base = rows.filter((r) => shownLines(r).length && (!fType || r.o.type === fType)
    && matchQ(q, r.id, r.o.refNo, r.party, r.o.company, r.whs, r.ships, r.items, r.itemNames, r.o.salesName, r.o.note));
  const tools = useTableTools(pid, cols, base);
  const view = tools.rows;
  const toggleOrder = (r) => {
    setErr('');
    if (sel[r.id]) {
      setSel((x) => { const n = { ...x }; delete n[r.id]; return n; });
      setPickOrder((x) => x.filter((id) => id !== r.id));
      return;
    }
    // Đơn có hàng ở nhiều kho: lấy kho đang lọc / kho đang chọn / kho đầu tiên của đơn
    const ls = shownLines(r);
    const w = (fWh && ls.some((x) => x.wh === fWh) && fWh) || (whCode && ls.some((x) => x.wh === whCode) && whCode) || ls.find((x) => x.wh)?.wh || '';
    setSel((x) => ({ ...x, [r.id]: Object.fromEntries(ls.filter((x2) => !w || !x2.wh || x2.wh === w).map((x2) => [x2.l.no, String(r3(x2.left))])) }));
    setPickOrder((x) => [...x, r.id]);
  };
  const toggleLine = (r, x) => setSel((s0) => {
    const cur = { ...(s0[r.id] || {}) };
    if (cur[x.l.no] != null) delete cur[x.l.no]; else cur[x.l.no] = String(r3(x.left));
    const n = { ...s0 };
    if (Object.keys(cur).length) n[r.id] = cur; else delete n[r.id];
    setPickOrder((p) => (Object.keys(cur).length ? (p.includes(r.id) ? p : [...p, r.id]) : p.filter((id) => id !== r.id)));
    return n;
  });
  const setKg = (r, no, v) => setSel((s0) => ({ ...s0, [r.id]: { ...(s0[r.id] || {}), [no]: v } }));
  const chosen = pickOrder.map((id) => rows.find((r) => r.id === id)).filter((r) => r && sel[r.id]);
  // Kho của từng đơn đã chọn (dòng đã tích)
  const whOf = (r) => { const nos = new Set(Object.keys(sel[r.id] || {}).map(String)); return [...new Set(r.ls.filter((x) => nos.has(String(x.l.no))).map((x) => x.wh).filter(Boolean))]; };
  const total = chosen.reduce((a, r) => a + picked(r), 0);
  // Gộp được khi cùng loại đơn, cùng kho và cùng khóa gộp (xem mergeKey)
  const mergeErr = (() => {
    if (chosen.length < 2) return '';
    const multiWh = chosen.find((r) => whOf(r).length > 1);
    if (multiWh) return `${multiWh.id} có dòng ở nhiều kho: bỏ tích bớt dòng (bấm ▸) để mỗi đơn chỉ còn 1 kho.`;
    const whs = [...new Set(chosen.map((r) => whOf(r)[0] || '').filter(Boolean))];
    if (whs.length > 1) return `Các đơn ${isIn ? 'nhập về' : 'xuất từ'} nhiều kho (${whs.join(', ')}): phiếu gộp chỉ 1 kho.`;
    const w = whs[0] || fWh || whCode;
    const k0 = mergeKey(chosen[0].o, type, w);
    if (!k0) return `${chosen[0].id} (${chosen[0].o.type}) không gộp được với đơn khác.`;
    const bad = chosen.find((r) => mergeKey(r.o, type, w) !== k0);
    if (bad) return `Chỉ gộp các đơn ${mergeRule(type, chosen[0].o.type)}: ${bad.id} (${bad.party}${bad.o.company ? ` · ${bad.o.company}` : ''}) khác ${chosen[0].id} (${chosen[0].party}${chosen[0].o.company ? ` · ${chosen[0].o.company}` : ''}).`;
    return '';
  })();
  const ok = (mode) => {
    setErr('');
    if (!chosen.length) return setErr('Tích ít nhất 1 đơn.');
    if (mode === 'merge' && mergeErr) return setErr(mergeErr);
    const picks = [];
    for (const r of chosen) {
      const plan = {};
      for (const [no, v] of Object.entries(sel[r.id])) {
        const kg = r3(num(v));
        const x = r.ls.find((y) => String(y.l.no) === String(no));
        if (!(kg > 0)) return setErr(`${r.id} · ${x?.l.item || no}: nhập số kg muốn ${isIn ? 'nhập' : 'xuất'}.`);
        plan[no] = kg;
      }
      const w = whOf(r)[0] || fWh || whCode;
      if (!w) return setErr(`${r.id}: các dòng đã chọn không ghi kho ${isIn ? 'nhập' : 'xuất'}, chọn kho ở ô lọc Kho.`);
      picks.push({ orderId: r.id, plan, wh: w });
    }
    onPick(mode, picks);
  };
  const allOn = view.length > 0 && view.every((r) => sel[r.id]);
  return (
    <Modal title={isIn ? 'Chọn đơn nhập kho (PO / STO)' : 'Chọn đơn xuất kho (SO / STO)'} onClose={onClose} wide>
      <div className="filters" style={{ marginBottom: 8 }}>
        <input type="search" autoFocus placeholder={`Tìm số đơn, mã hàng, tên hàng, ${isIn ? 'nhà cung cấp' : 'khách hàng, mã giao'}, kho…`} value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 240 }} />
        <Select value={fWh} onChange={(e) => setFWh(e.target.value)}>
          <option value="">Kho: tất cả</option>
          {myWh.map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
        </Select>
        {types.length > 1 && <Select value={fType} onChange={(e) => setFType(e.target.value)}>
          <option value="">Mọi loại đơn</option>
          {types.map((t) => <option key={t} value={t}>{ORDER_TYPES[t]?.label || t} ({t})</option>)}
        </Select>}
        <div className="actions" style={{ marginLeft: 'auto' }}>
          {tools.toolbar}
          <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
        </div>
      </div>
      {tools.advPanel}
      {tools.popup}
      <div className="table-wrap" style={{ maxHeight: '58vh', overflow: 'auto' }}>
        <table className="picker">
          <thead><tr>
            <th style={{ width: 54 }}><input type="checkbox" title="Tích / bỏ tích mọi đơn đang hiện" checked={allOn} onChange={() => { if (allOn) { setSel({}); setPickOrder([]); } else view.filter((r) => !sel[r.id]).forEach(toggleOrder); }} /></th>
            {shown.map((c) => <th key={c.key} className={c.num ? 'num' : undefined} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}
          </tr></thead>
          <tbody>
            {!view.length && <tr><td colSpan={shown.length + 1} className="small">Không có đơn nào còn phải {isIn ? 'nhập' : 'xuất'} phù hợp.</td></tr>}
            {view.map((r) => {
              const on = !!sel[r.id];
              const ls = shownLines(r);
              return [
                <tr key={r.id} className={on ? 'picked' : ''} style={{ cursor: 'pointer' }} onClick={noSel(() => toggleOrder(r))}>
                  <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={on} onChange={() => toggleOrder(r)} />
                    <button type="button" className="btn ghost sm" title="Xem / chọn từng dòng hàng, sửa số kg" onClick={() => setOpen((x) => ({ ...x, [r.id]: !x[r.id] }))}>{open[r.id] ? '▾' : '▸'} {ls.length}</button>
                  </td>
                  {shown.map((c) => <td key={c.key} className={c.cls || (c.num ? 'num' : undefined)}>{c.render(r)}</td>)}
                </tr>,
                open[r.id] && (
                  <tr key={`${r.id}-lines`} className="picker-sub"><td></td><td colSpan={shown.length} style={{ paddingTop: 0 }}>
                    <table className="picker">
                      <thead><tr><th></th><th>Mã hàng</th><th>Tên hàng</th><th>TTHH</th>{!isIn && <th>Mã giao</th>}<th>Kho</th><th>{isIn ? 'ETA' : 'Ngày giao'}</th><th className="num">Còn (kg)</th><th className="num">SL {isIn ? 'nhập' : 'xuất'} (kg)</th></tr></thead>
                      <tbody>{ls.map((x) => {
                        const v = sel[r.id]?.[x.l.no];
                        return (
                          <tr key={x.key} className={v != null ? 'picked' : ''} style={{ cursor: 'pointer' }} onClick={noSel(() => toggleLine(r, x))}>
                            <td><input type="checkbox" checked={v != null} readOnly /></td><td>{x.l.item}</td><td>{x.l.itemName}</td>
                            <td>{x.l.goodsStatus || (r.o.type === 'SO' ? 'KTC/DGC' : 'Tất cả')}</td>{!isIn && <td>{x.ship}</td>}<td>{x.wh || 'Kho nào cũng được'}</td><td>{fmtDate(x.due)}</td>
                            <td className="num">{fmtNum(x.left, 2)}</td>
                            <td className="num" onClick={(e) => e.stopPropagation()}>{v != null && <input type="number" step="any" min="0" value={v} style={{ width: 100 }} onChange={(e) => setKg(r, x.l.no, e.target.value)} />}</td>
                          </tr>
                        );
                      })}</tbody>
                    </table>
                  </td></tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      <ErrorBox error={err} />
      {chosen.length > 1 && mergeErr && <div className="warn-box" style={{ marginTop: 6 }}>⚠ Chưa gộp được: {mergeErr} Vẫn bấm <b>Tạo từng đơn</b> được.</div>}
      <div className="form-actions">
        <span className="small" style={{ marginRight: 'auto' }}>{chosen.length
          ? `Đã chọn ${chosen.length} đơn (${chosen.map((r) => r.id).join(', ')}) · ${fmtNum(total, 2)} kg (${fmtNum(total / 1000, 3)} tấn)`
          : `Bấm vào dòng để tích đơn; bấm ▸ để chọn từng dòng hàng. Gộp được các đơn ${isIn ? 'PO cùng nhà cung cấp, hoặc STO cùng kho đi' : 'SO cùng khách hàng, hoặc STO cùng kho nhận'}, cùng công ty, cùng kho.`}</span>
        {chosen.length > 1 ? <>
          <button type="button" className="btn" onClick={() => ok('each')} title="Mỗi đơn 1 phiếu riêng: mở lần lượt từng đơn để kiểm tra rồi lưu">📄 Tạo từng đơn ({chosen.length} phiếu)</button>
          <button type="button" className="btn primary" disabled={!!mergeErr} title={mergeErr || '1 phiếu gộp, mỗi dòng hàng ghi số đơn'} onClick={() => ok('merge')}>{isIn ? '📦' : '🚚'} Tạo gộp 1 phiếu ({chosen.length} đơn)</button>
        </> : <button type="button" className="btn primary" onClick={() => ok('each')}>{isIn ? 'Điền hàng theo đơn →' : 'Chọn hàng theo FIFO →'}</button>}
      </div>
    </Modal>
  );
}

// Movetype của phiếu nhập theo nguồn
const IN_MVT = { direct: 501, PO: 101, STO: 101, SO: 651, DRT: 651 };
