import PrintBtn from '../../components/PrintBtn';
import WhBadge from '../../components/WhBadge';
import DatePresets, { thisMonth } from '../../components/DatePresets';
import { printsLabels, whFullName } from '../../lib/whGroups';
import { useMemo, useState } from 'react';
import { ScopeFilters, useOpScope } from '../../components/ScopeFilter';
import { Link } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useOrders, usePendingIn, useWaitingOut } from '../../lib/hooks';
import { OPEN_PLAN, isSalePlan, planLeft, plannedByLine, usePlans } from '../../lib/shipPlans';
import { DrtFromMove } from './Returns';
import { CompleteBorrow } from './Borrow';
import CompleteShortButton from './CompleteShort';
import { DO_SOURCES, doSource, orderTypeOf, useSlips } from '../../lib/slips';
import { leftKg, lineShip, lineWh, lineTo, orderTotals, OPEN_STATUSES, stoRoute, transitKg } from '../../lib/orders';
import { stepOf } from '../../lib/moveCodes';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtNum, norm } from '../../lib/utils';
import { usePref } from '../../lib/prefs';
import { Empty, ErrorBox, RowOpen } from '../../components/ui';
import { MovementDetail } from '../stock/Movements';
import EditSlip, { canEditSlip } from '../../components/EditSlip';
import { ColumnPicker } from '../../components/FormTools';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { ViewPresets, useTableTools, shownColsSheet } from '../../components/TableTools';
import Select from '../../components/Select';
import { carrierCodeOf } from '../../lib/carrierCode';
import { stoPlaces, whPlace } from '../../lib/pending';
import { lineCont } from '../../lib/dispatch';
import { contKey, makeContDO } from '../../lib/allocations';
import { isPortWh, locByParty } from '../../lib/whGroups';

const n = (v) => Number(v) || 0;
const kgOf = (m) => (m.lines || []).reduce((a, l) => a + n(l.kg), 0);
const t = (kg) => fmtNum(n(kg), 2);
const uniq = (a) => [...new Set(a.filter(Boolean))];
const lineDueOf = (o, l) => l.dueDate || o.dueDate || '';

// Nhóm tình trạng để lọc: đang chờ (chưa ghi tồn / STO chưa lập phiếu nhập), hoàn thành, đã hủy
const bucketOf = (r) => (r.virtual ? 'doing' : r.m.status === 'cancelled' ? 'cancelled' : ['pending', 'wait_release'].includes(r.m.status) ? 'doing' : 'done');

// kind 'DO': mọi phiếu xuất theo SO / STO (lập trực tiếp, từ Dự kiến xuất kho, từ đơn của Kế hoạch phân bổ, theo chuyến xe)
// kind 'IN': Danh sách hàng nhập (trước là IB · Danh sách đơn chờ nhập) — phiếu nhập đã lập theo PO / STO và STO đã xuất, đang đi đường chưa lập phiếu nhập
export default function SlipList({ kind, loai = '' }) {
  const isDO = kind === 'DO';
  const { inMyWarehouses, salesOnly, isAdmin, hasRole, email, name } = useApp();
  const [doMsg, setDoMsg] = useState('');
  const [doErr, setDoErr] = useState('');
  const [doBusy, setDoBusy] = useState('');
  const [range, setRange] = useState(thisMonth); // mặc định Tháng này, chọn nhanh Tuần này / Tuần trước / Tháng trước
  const scope = useOpScope();
  const [oTypePref, setOType] = usePref(`slips:${kind}:type`, '');
  // Mở từ nhóm Chuyển kho (?loai=STO): chỉ STO; mở từ nhóm Bán / Mua: theo lựa chọn đã nhớ
  // ?loai=TMK: Danh sách DO chờ trả khách (DO của SO trả hàng mượn, LE 16/12/2026)
  const borrowOnly = isDO && loai === 'TMK';
  const [oTypeUrl, setOTypeUrl] = useState(borrowOnly ? '' : loai);
  const oType = oTypeUrl || oTypePref;
  const [fStep, setFStep] = usePref(`slips:${kind}:step`, isDO ? '' : 'doing');
  const [fSrc, setFSrc] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [edit, setEdit] = useState(null);
  const { rows: slips, error } = useSlips(isDO ? 'out' : 'in', range.from, range.to, isDO ? 'wait_release' : 'pending');
  const { rows: orders } = useOrders('');
  const orderMap = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);
  const pendIn = usePendingIn();
  const waitOut = useWaitingOut();
  const types = isDO ? ['SO', 'STO', 'RTV', 'NONE'] : ['PO', 'STO', 'DRT'];
  // DO: thêm các dòng chờ lập phiếu xuất từ Dự kiến xuất kho và Kế hoạch phân bổ (đã gắn / đã tạo SO)
  const { rows: plans } = usePlans();
  const allocs = useCollection(isDO ? 'allocations' : '').rows;
  const shipto = useCollection(isDO ? 'shipto' : '').rows;
  const shiptoMap = useMemo(() => new Map(shipto.map((x) => [x.shipCode || x._id, x])), [shipto]);

  const rows = useMemo(() => {
    // DO: mọi phiếu xuất kho đều hiện (kể cả xuất trả NCC và xuất không theo đơn); IB: phiếu nhập theo PO / STO / DRT
    const out = slips
      .filter((m) => (isDO ? true : m.orderId && types.includes(orderTypeOf(m))))
      .map((m) => {
        const o = m.orderId ? orderMap.get(m.orderId) : undefined;
        return { key: m.id, m, o, type: orderTypeOf(m) || (m.orderId ? '' : 'NONE'), src: isDO ? doSource(m, o, allocs) : null };
      });
    // STO đã xuất ở kho đi, chưa lập phiếu nhập ở kho đến: hiện thành dòng "chưa lập phiếu nhập"
    if (!isDO) {
      for (const o of orders) {
        if (o.type !== 'STO' || o.status === 'cancelled') continue;
        const left = (o.lines || []).reduce((a, l) => a + Math.max(0, transitKg(l) - (pendIn.get(o.id)?.byLine?.[l.no] || 0)), 0);
        if (left > 0.001) out.push({ key: 'v:' + o.id, virtual: true, o, type: 'STO', left, m: { id: '', orderId: o.id, date: o.lastShipDate || o.date, warehouse: uniq((o.lines || []).filter((l) => transitKg(l) > 0).map((l) => lineTo(o, l))).join(', '), lines: (o.lines || []).filter((l) => transitKg(l) > 0).map((l) => ({ item: l.item, kg: transitKg(l), orderLine: l.no, goodsStatus: l.goodsStatus || '' })) } });
      }
      // SO trả hàng (DRT) chưa lập đủ phiếu nhập: dòng "chờ lập phiếu nhập" (IB trả về)
      for (const o of orders) {
        if (o.type !== 'DRT' || !OPEN_STATUSES.includes(o.status)) continue;
        const ls = (o.lines || []).map((l) => ({ item: l.item, itemName: l.itemName, orderLine: l.no, goodsStatus: l.goodsStatus || '', kg: Math.max(0, leftKg(l) - (pendIn.get(o.id)?.byLine?.[l.no] || 0)) })).filter((l) => l.kg > 0.001);
        if (ls.length) out.push({ key: 'v:' + o.id, virtual: true, o, type: 'DRT', left: ls.reduce((a, l) => a + l.kg, 0), m: { id: '', orderId: o.id, date: o.date, warehouse: o.warehouse || '', lines: ls } });
      }
    }
    if (isDO) {
      // Phần SO còn lập phiếu xuất được = còn phải giao − phiếu xuất chờ giải chấp
      const free = (o, l) => leftKg(l) - (waitOut.get(o.id)?.byLine?.[l.no] || 0);
      // 1) Dự kiến xuất còn mở: mỗi dự kiến 1 DO chờ lập phiếu xuất
      const usedByPlan = {};
      for (const p of plans) {
        if (!OPEN_PLAN.includes(p.status)) continue;
        const o = orderMap.get(p.orderId);
        if (!o || !OPEN_STATUSES.includes(o.status)) continue;
        const ls = (p.lines || []).map((l) => {
          const ol = (o.lines || []).find((x) => x.no === l.orderLine);
          const k = `${o.id}#${l.orderLine}`;
          const kgLeft = ol ? Math.max(0, Math.min(planLeft(l), free(o, ol) - (usedByPlan[k] || 0))) : 0;
          usedByPlan[k] = (usedByPlan[k] || 0) + kgLeft;
          return { ...l, kg: kgLeft };
        }).filter((l) => l.kg > 0.001);
        if (!ls.length) continue;
        // Dự kiến của Sale chưa xác nhận: hiện để kế toán kho ✔ Xác nhận DO (chọn kho, vận tải), chưa lập phiếu xuất được
        if (isSalePlan(p)) {
          out.push({ key: 's:' + p.id, virtual: 'sale', o, type: 'SO', left: ls.reduce((a, l) => a + l.kg, 0), plan: p,
            src: { key: 'plan', label: '📅 Dự kiến xuất (Sale)', ref: p.id },
            m: { id: '', orderId: o.id, date: p.date || '', warehouse: '', shipCode: uniq(ls.map((l) => l.shipCode)).join(', '), lines: ls } });
          continue;
        }
        out.push({ key: 'p:' + p.id, virtual: 'plan', o, type: 'SO', left: ls.reduce((a, l) => a + l.kg, 0), plan: p, ships: [...new Set(ls.map((l) => l.shipCode || ''))],
          src: { key: 'plan', label: '📅 Dự kiến xuất', ref: p.contNo ? `${p.id} · cont ${p.contNo}` : p.id },
          m: { id: '', orderId: o.id, date: p.date || '', contNo: p.contNo || '', warehouse: uniq(ls.map((l) => l.warehouse || lineWh(o, (o.lines || []).find((x) => x.no === l.orderLine) || {}))).join(', '), shipCode: uniq(ls.map((l) => l.shipCode)).join(', '), lines: ls } });
      }
      // 2) Kế hoạch phân bổ đã gắn / tạo SO: phần chưa có DO, chưa nằm trong dự kiến xuất
      //    17/12/2026 (LE): mỗi cont 1 dòng (1 DO riêng), không gộp các cont cùng dòng SO; cont đã có DO (doId) hiện ở mục 1
      const planned = plannedByLine(plans);
      const allocUsed = {}; // phần đã hiện ở dòng kế hoạch phân bổ (đơn#dòng → kg)
      const byLine = new Map();
      for (const a of allocs) {
        if (a.status === 'cancelled' || a.orderType !== 'SO' || !a.orderId || a.doId) continue;
        const k = `${a.orderId}#${a.orderLine}#${contKey(a.contNo) || a._id}`;
        const g = byLine.get(k) || { orderId: a.orderId, no: a.orderLine, kg: 0, rows: [] };
        g.kg += n(a.qtyKg); g.rows.push(a);
        byLine.set(k, g);
      }
      for (const g of byLine.values()) {
        const o = orderMap.get(g.orderId);
        const ol = (o?.lines || []).find((x) => x.no === g.no);
        if (!o || !ol || !OPEN_STATUSES.includes(o.status)) continue;
        const kgLeft = Math.min(g.kg, free(o, ol) - (planned[o.id]?.[g.no] || 0) - (allocUsed[`${o.id}#${g.no}`] || 0));
        if (kgLeft <= 0.001) continue;
        allocUsed[`${o.id}#${g.no}`] = (allocUsed[`${o.id}#${g.no}`] || 0) + kgLeft;
        const a0 = g.rows[0];
        // Hàng mua chưa về: PO của dòng phân bổ chưa nhập kg nào
        const po = orderMap.get(a0.poId);
        const pol = (po?.lines || []).find((x) => x.no === a0.poLine);
        const notIn = !!pol && !(n(pol.doneKg) > 0);
        out.push({ key: 'a:' + o.id + '#' + g.no + '#' + (contKey(a0.contNo) || a0._id), virtual: 'alloc', o, ol, type: 'SO', left: kgLeft, notIn, alloc: a0, allocRows: g.rows,
          src: { key: 'alloc', label: '📋 Kế hoạch phân bổ', ref: [a0.poId, a0.contNo].filter(Boolean).join(' · ') },
          m: { id: '', orderId: o.id, date: lineDueOf(o, ol) || a0.date || '', warehouse: lineWh(o, ol) || a0.fromWarehouse || '', shipCode: lineShip(o, ol) || a0.shipCode || '', contNo: contKey(a0.contNo), lines: [{ item: ol.item, itemName: ol.itemName, kg: kgLeft }] } });
      }
      // 3) SO / STO còn phải xuất nhưng chưa có dự kiến xuất, kế hoạch phân bổ hay phiếu xuất chờ giải chấp:
      //    đơn vừa tạo cũng hiện ngay ở đây (chờ lập DO / phiếu xuất), không cần tạo dự kiến trước
      for (const o of orders) {
        if (!['SO', 'STO'].includes(o.type) || !OPEN_STATUSES.includes(o.status)) continue;
        const ls = (o.lines || []).map((ol) => {
          const k = `${o.id}#${ol.no}`;
          const kg = free(o, ol) - (planned[o.id]?.[ol.no] || 0) - (allocUsed[k] || 0);
          return { item: ol.item, itemName: ol.itemName, kg, wh: lineWh(o, ol), ship: lineShip(o, ol), due: lineDueOf(o, ol), company: ol.company };
        }).filter((l) => l.kg > 0.001);
        if (!ls.length) continue;
        out.push({ key: 'o:' + o.id, virtual: 'order', o, type: o.type, left: ls.reduce((a, l) => a + l.kg, 0),
          src: { key: 'order', label: o.type === 'STO' ? '🔁 STO chưa có phiếu xuất' : '🆕 SO chưa có DO', ref: '' },
          m: { id: '', orderId: o.id, date: uniq(ls.map((l) => l.due)).sort()[0] || o.date || '', warehouse: uniq(ls.map((l) => l.wh)).join(', '), shipCode: uniq(ls.map((l) => l.ship)).join(', '),
            company: o.company || '', lines: ls.map(({ item, itemName, kg, company }) => ({ item, itemName, kg, company })) } });
      }
    }
    return out;
  }, [slips, orders, orderMap, pendIn, waitOut, plans, allocs, isDO]); // eslint-disable-line react-hooks/exhaustive-deps

  const ln = (m) => m.lines || [];
  // Số cont: ghi trên phiếu, không có thì lấy theo dòng đơn (PO từ file MUA, STO)
  const contOf = (r) => uniq([r.m.contNo, ...ln(r.m).map((l) => l.contNo), ...(r.m.contNo ? [] : ln(r.m).map((l) => lineCont(r.o, (r.o?.lines || []).find((x) => x.no === l.orderLine) || (!l.orderLine && (r.o?.lines || []).length === 1 ? r.o.lines[0] : null))))].flatMap((x) => String(x || '').split(/\s*,\s*/))).join(', ');
  // Tuyến đường (Danh sách hàng nhập, LE 15/12/2026): Điểm nhận → Kho nhận, như tuyến của chuyến xe:
  //  kho Cảng / kho Mua nội địa lấy vị trí (Cát Lái, OPEC - A1…), kho khác lấy tên kho. STO: nơi kho đi; PO: NCC; DRT: khách
  const placeOf = (wh, locs) => { const ls = uniq(locs); return (isPortWh(wh) || locByParty(wh)) && ls.length ? ls.join(', ') : whPlace(wh); };
  const routeOf = (r) => {
    if (isDO) return '';
    const to = uniq(String(r.m.warehouse || '').split(', ').map((w) => placeOf(w, ln(r.m).filter((l) => !l.warehouse || l.warehouse === w).map((l) => l.location)))).join(', ');
    const from = r.type === 'STO' && r.o ? String(stoPlaces(r.o, orderMap)).split(' → ')[0] : r.o?.partyName || r.m.partyName || r.o?.partyCode || r.m.partyCode || '';
    return [from, to].filter(Boolean).join(' → ');
  };
  const statusOf = (r) => uniq(ln(r.m).map((l) => l.goodsStatus)).join(', ');
  const list = useMemo(() => {
    const f = norm(q);
    return rows
      .filter((r) => !r.m.warehouse || r.m.warehouse.split(', ').some((w) => inMyWarehouses(w)))
      .filter((r) => !scope.whs.length || scope.inWh(r.m.warehouse) || (r.virtual && String(r.m.warehouse).split(', ').some(scope.inWh)))
      .filter((r) => !scope.cos.length || scope.inCo(r.o?.company) || scope.inCo(r.m.company) || (r.m.lines || []).some((l) => scope.inCo(l.company)))
      .filter((r) => !scope.locs.length || (r.m.lines || []).some((l) => scope.inLoc(r.m.warehouse, l.location)))
      .filter((r) => !salesOnly || r.o || (isDO && !r.m.orderId)) // Sale chỉ thấy phiếu của đơn mình phụ trách (và phiếu xuất không theo đơn)
      .filter((r) => !borrowOnly || r.o?.orderKind === 'TMK')
      .filter((r) => !oType || r.type === oType)
      .filter((r) => !fStep || bucketOf(r) === fStep)
      .filter((r) => !fSrc || r.src?.key === fSrc)
      .filter((r) => !f || norm([r.m.id, r.m.orderId, r.o?.refNo, r.o?.partyCode, r.o?.partyName, r.m.partyName, r.m.plate, r.m.driverName, r.m.carrierName, r.m.shipCode, r.m.planId, r.m.warehouse, r.m.contNo, r.plan?.id, ...(isDO ? [] : [contOf(r), routeOf(r)]), ...(r.m.lines || []).flatMap((l) => [l.item, l.itemName, l.lot, l.goodsStatus, l.contNo])].join(' ')).includes(f))
      // Đang chờ lên đầu, rồi mới nhất trước
      .sort((a, b) => (bucketOf(b) === 'doing') - (bucketOf(a) === 'doing') || String(b.m.date).localeCompare(String(a.m.date)) || String(b.m.createdAt || '').localeCompare(String(a.m.createdAt || '')));
  }, [rows, q, scope, oType, fStep, fSrc, inMyWarehouses, salesOnly, orderMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const sum = list.reduce((s, r) => ({ n: s.n + 1, kg: s.kg + (r.virtual ? r.left : r.m.status === 'cancelled' ? 0 : kgOf(r.m)), doing: s.doing + (bucketOf(r) === 'doing' ? 1 : 0), done: s.done + (bucketOf(r) === 'done' ? 1 : 0) }), { n: 0, kg: 0, doing: 0, done: 0 });
  const current = open && slips.find((m) => m.id === open);
  const editing = edit && slips.find((m) => m.id === edit);

  // Đơn còn lại sau các phiếu: SO/STO còn phải xuất (trừ phiếu chờ giải chấp), PO còn phải nhập / STO đang đi đường (trừ phiếu chờ nhận)
  const orderLeft = (r) => {
    const o = r.o;
    if (!o) return null;
    if (isDO) return Math.max(0, orderTotals(o).left - (o.lines || []).reduce((a, l) => a + (waitOut.get(o.id)?.byLine?.[l.no] || 0), 0));
    const pend = (o.lines || []).reduce((a, l) => a + (pendIn.get(o.id)?.byLine?.[l.no] || 0), 0);
    return Math.max(0, (o.type === 'STO' ? orderTotals(o).transit : (OPEN_STATUSES.includes(o.status) ? orderTotals(o).left : 0)) - pend);
  };
  const party = (r) => (r.type === 'STO' ? (r.o ? stoRoute(r.o) : '') : r.o?.partyName || r.m.partyName || r.o?.partyCode || r.m.partyCode || '');
  const statusCell = (r) => {
    if (r.virtual === 'sale') return <span className="badge amber" title="Sale đã lập dự kiến xuất; kế toán kho chọn kho, vận tải rồi xác nhận thành DO">⏳ Dự kiến của Sale · chờ xác nhận DO</span>;
    if (r.virtual === 'plan') return <span className="badge amber" title="DO đã lập, kho chưa lập phiếu xuất">📅 Chờ lập phiếu xuất</span>;
    if (r.virtual === 'order') return <span className="badge amber" title={r.type === 'STO' ? 'STO còn phải xuất, chưa lập phiếu xuất' : 'SO còn phải giao, chưa có DO: kế toán kho lập DO rồi mới lập phiếu xuất'}>{r.type === 'STO' ? '🆕 Chờ lập phiếu xuất' : '🆕 SO chưa có DO · chờ lập DO'}</span>;
    if (r.virtual === 'alloc') return r.notIn ? <span className="badge" title={`PO ${r.alloc.poId} chưa nhập kho: hàng về thì lập phiếu xuất`}>⏳ Chờ hàng về · {r.alloc.poId}</span>
      : <span className="badge amber" title="Kế hoạch phân bổ đã gắn SO, chưa có DO: kế toán kho lập DO rồi mới lập phiếu xuất">📋 Chờ lập DO</span>;
    if (r.virtual && r.type === 'DRT') return <span className="badge amber" title={`Khách trả hàng theo ${r.o.originalSoId}; chưa lập đủ phiếu nhập`}>↩ Khách trả hàng · chưa lập phiếu nhập</span>;
    if (r.virtual) return <span className="badge amber" title="Kho đi đã xuất, hàng đang đi đường; chưa lập phiếu nhập ở kho đến">🚚 Đang đi đường · chưa lập phiếu nhập</span>;
    const st = stepOf(r.m);
    return <span className={'badge ' + st.tone} title={st.title}>{st.label}</span>;
  };
  const makeDOForCont = async (r) => {
    setDoErr(''); setDoMsg(''); setDoBusy(r.key);
    try {
      const ms = [];
      for (const a of r.allocRows || [r.alloc]) ms.push(await makeContDO(a, r.o, r.ol, { allocs, plans }, { email, name }));
      setDoMsg(ms.join(' '));
    } catch (e) { setDoErr(e.code === 'permission-denied' ? 'Bạn không có quyền lập DO cho đơn này.' : e.message); }
    setDoBusy('');
  };
  const actions = (r) => {
    const m = r.m;
    // DO chuyển pháp nhân (SO CPN): kế toán cũng lập phiếu xuất (đổi chủ hàng tại chỗ)
    if (r.virtual === 'plan' && r.o?.orderKind === 'TMK') return (
      <>{(hasRole('thu_kho') || isAdmin) && <Link className="btn sm primary" to={`/kho/out?plan=${r.plan.id}`} title="Có tồn: lập phiếu xuất trả khách (đúng mã, hoặc 🔁 Đổi mã trên phiếu xuất)">📤 Lập phiếu xuất trả</Link>}
        {(isAdmin || hasRole('ke_toan', 'kinh_doanh')) && <CompleteBorrow so={r.o} />}</>
    );
    // ✔ Complete DO: hết tồn, không xuất tiếp (LE 20/12/2026)
    if (r.virtual === 'plan') return <>{hasRole('thu_kho') || (r.plan.legal && hasRole('ke_toan')) ? r.ships.map((sc) => <Link key={sc} className="btn sm primary" to={`/kho/out?plan=${r.plan.id}&ship=${encodeURIComponent(sc)}`}>📤 Lập phiếu xuất{r.ships.length > 1 ? ` (${sc || 'chưa có mã giao'})` : ''}</Link>) : null}
      {' '}<CompleteShortButton kind="DO" plan={r.plan} /></>;
    if (r.virtual === 'sale') return hasRole('ke_toan') ? <Link className="btn sm primary" to={`/du-kien-xuat?xac-nhan=${r.plan.id}`}>✔ Xác nhận DO</Link> : null;
    // SO chưa có DO: chỉ lập DO (kế toán kho), không lập phiếu xuất thẳng từ SO; STO vẫn lập phiếu xuất
    if (r.virtual === 'order') return r.type === 'SO'
      ? (hasRole('ke_toan') ? <Link className="btn sm primary" to={`/du-kien-xuat?so=${r.o.id}`} title="Lập DO: chọn dòng, số lượng, mã giao, kho xuất, vận tải">📝 Lập DO</Link>
        : hasRole('kinh_doanh') ? <Link className="btn sm" to={`/du-kien-xuat?so=${r.o.id}`}>📅 Lập dự kiến xuất</Link> : null)
      : <>{hasRole('thu_kho') ? <Link className="btn sm primary" to={`/kho/out?order=${r.o.id}`}>📤 Lập phiếu xuất</Link> : null}
        {' '}<CompleteShortButton kind="STO" o={r.o} /></>;
    // Mỗi cont 1 DO: lập DO riêng cho cont này (17/12/2026, LE)
    if (r.virtual === 'alloc') return hasRole('ke_toan') || isAdmin ? <button className={'btn sm' + (r.notIn ? '' : ' primary')} disabled={doBusy === r.key} title="Lập DO riêng cho cont này (mỗi cont 1 DO)" onClick={() => makeDOForCont(r)}>📝 Lập DO{r.m.contNo ? ` cont ${r.m.contNo}` : ''}</button> : null;
    if (r.virtual) return isAdmin ? <Link className="btn sm primary" to={`/kho/in?order=${r.o.id}${r.type === 'DRT' ? '&src=drt' : ''}`}>📥 Lập phiếu nhập</Link> : null;
    if (m.status === 'cancelled') return null;
    return (
      <>
        {m.status === 'pending' && hasRole('thu_kho') && <Link className="btn sm primary" to={`/kho/nhan-hang/${m.id}`}>📥 Nhận hàng</Link>}
        {m.status === 'wait_release' && <Link className="btn sm" to="/kho/giai-chap">🔓 Giải chấp</Link>}
        {m.type === 'out' ? <PrintBtn m={m} kind="px">🖨</PrintBtn> : <Link className="btn sm" to={`/kho/phieu/${m.id}/in`} target="_blank">🖨</Link>}
        {m.type === 'out' && <PrintBtn m={m} kind="soan">📋</PrintBtn>}
        {m.type === 'out' && r.o?.type === 'SO' && <DrtFromMove mv={m} so={r.o} />}
        {m.type === 'in' && m.status === 'posted' && printsLabels(m.warehouse) && <PrintBtn m={m} kind="nhan">🏷️</PrintBtn>}
        {canEditSlip(m, { isAdmin, hasRole, inMyWarehouses }) && <button type="button" className="btn sm" onClick={() => setEdit(m.id)}>✏️ Sửa</button>}
      </>
    );
  };

  // Cột bảng: mỗi người tự chọn cột hiển thị và kéo thứ tự (⚙ Cột hiển thị, lưu trên trình duyệt)
  const shipName = (code) => { const x = shiptoMap.get(code); return x?.address || ''; };
  const cols = [
    { key: 'id', label: isDO ? 'Số phiếu xuất' : 'Số phiếu nhập', locked: true, cls: 'mono nowrap', render: (r) => <>{r.m.id || <span className="small">{isDO ? '(chưa có phiếu xuất)' : '(chưa lập)'}</span>}{r.m.editedAt ? <span className="badge" title="Phiếu đã được sửa, xem lịch sử trong chi tiết" style={{ marginLeft: 4 }}>đã sửa</span> : null}</> },
    { key: 'date', label: 'Ngày', cls: 'nowrap', render: (r) => fmtDate(r.m.date) },
    { key: 'status', label: 'Tình trạng', locked: true, cls: 'nowrap', render: statusCell },
    ...(isDO ? [{ key: 'src', label: 'Nguồn lập', cls: 'nowrap small', render: (r) => <>{r.src.label}{r.src.ref ? <div className="mono">{r.src.ref}</div> : null}</> }] : []),
    { key: 'order', label: 'Đơn', cls: 'mono nowrap', render: (r) => !r.m.orderId ? <span className="small" title="Phiếu xuất lập trực tiếp, không gắn SO / STO">(không theo đơn)</span> : <><Link to={`/don-hang?tab=${r.type}&q=${r.m.orderId}`} onClick={(e) => e.stopPropagation()}>{r.m.orderId}</Link><div className="small">{r.type}{r.o?.refNo ? ` · ${r.o.refNo}` : ''}</div>{r.m.groupId && <div className="small" title={`Phiếu gộp ${r.m.groupId}: 1 xe nhiều đơn, mỗi đơn 1 phiếu con, in chung 1 bộ phiếu`}>{r.m.type === 'in' ? '📦' : '🚚'} gộp {r.m.groupId}: {(r.m.groupOrders || []).filter((x) => x !== r.m.orderId).join(', ')}</div>}</> },
    { key: 'refNo', label: 'Số Ecount / số đơn KH', hideDefault: true, cls: 'mono', render: (r) => r.o?.refNo || '' },
    { key: 'company', label: 'Công ty', hideDefault: true, render: (r) => r.o?.company || r.m.company || '' },
    { key: 'party', label: isDO ? 'Khách / tuyến' : 'NCC / tuyến', render: party },
    ...(isDO ? [
      { key: 'ship', label: 'Mã giao', cls: 'small', render: (r) => r.m.shipCode || '' },
      { key: 'doCont', label: 'Số cont', cls: 'nowrap', sortVal: (r) => r.m.contNo || '', excel: (r) => r.m.contNo || '', title: 'DO lập theo cont (kế hoạch phân bổ gắn SO): mỗi cont 1 DO', render: (r) => (r.m.contNo ? <b className="cont-no mono">{r.m.contNo}</b> : '') },
      { key: 'shipAddr', label: 'Địa chỉ giao', hideDefault: true, cls: 'small', render: (r) => String(r.m.shipCode || '').split(', ').map(shipName).filter(Boolean).join('; ') },
      { key: 'sales', label: 'Sale phụ trách', hideDefault: true, cls: 'small', render: (r) => r.o?.sales || r.plan?.salesName || '' },
    ] : []),
    ...(!isDO ? [
      { key: 'cont', label: 'Số cont', cls: 'nowrap', sortVal: contOf, excel: contOf, render: (r) => { const c = contOf(r); return c ? <b className="cont-no mono">{c}</b> : ''; } },
      { key: 'route', label: 'Tuyến đường', cls: 'small', sortVal: routeOf, excel: routeOf, title: 'Điểm nhận → Kho nhận (kho Cảng / Mua nội địa: vị trí; kho khác: tên kho)', render: routeOf },
      { key: 'goodsStatus', label: 'TTHH', cls: 'nowrap', sortVal: statusOf, excel: statusOf, title: 'Tình trạng hàng hóa: KTC / HTC / DGC…', render: (r) => uniq(ln(r.m).map((l) => l.goodsStatus)).map((x) => <span key={x} className={'badge' + (x === 'HTC' ? ' amber' : '')} style={{ marginRight: 2 }}>{x}</span>) },
    ] : []),
    { key: 'warehouse', label: isDO ? 'Kho xuất' : 'Kho nhập', sortVal: (r) => r.m.warehouse || '', excel: (r) => whFullName(r.m.warehouse), render: (r) => <WhBadge code={r.m.warehouse} /> },
    { key: 'items', label: 'Mã hàng', render: (r) => uniq(ln(r.m).map((l) => l.item)).join(', ') },
    { key: 'itemNames', label: 'Tên hàng', hideDefault: true, cls: 'small', render: (r) => uniq(ln(r.m).map((l) => l.itemName)).join(', ') },
    { key: 'lots', label: 'Lot', hideDefault: true, cls: 'small', render: (r) => uniq(ln(r.m).map((l) => l.lot)).join(', ') },
    { key: 'locations', label: 'Vị trí', hideDefault: true, cls: 'small', render: (r) => uniq(ln(r.m).map((l) => l.location)).join(', ') },
    { key: 'kg', label: 'Số kg', num: true, render: (r) => <b>{t(r.virtual ? r.left : kgOf(r.m))}</b> },
    { key: 'bags', label: 'Số bao', num: true, hideDefault: true, render: (r) => (r.virtual ? '' : fmtNum(ln(r.m).reduce((a, l) => a + n(l.bags), 0))) },
    { key: 'pallets', label: 'Pallet', num: true, hideDefault: true, render: (r) => (r.virtual ? '' : fmtNum(ln(r.m).reduce((a, l) => a + n(l.pallets), 0), 2)) },
    { key: 'packing', label: 'Kiện / Xá', hideDefault: true, render: (r) => (r.m.palletMode === 'pallet' ? 'Kiện' : r.m.palletMode === 'xa' ? 'Xá' : '') },
    { key: 'plate', label: 'Số xe', hideDefault: !isDO, cls: 'mono', render: (r) => (r.m.plate ? <span className="plate">{r.m.plate}</span> : <span className="small">–</span>) },
    { key: 'carrier', label: 'Đơn vị vận tải', hideDefault: !isDO, render: (r) => <span className="mono" title={r.m.carrierName || r.alloc?.carrierName || ''}>{carrierCodeOf(r.m) || carrierCodeOf(r.alloc)}</span> },
    { key: 'driver', label: 'Tài xế', hideDefault: true, render: (r) => r.m.driverName || '' },
    { key: 'driverPhone', label: 'ĐT tài xế', hideDefault: true, cls: 'mono', render: (r) => r.m.driverPhone || '' },
    { key: 'idCard', label: 'CCCD tài xế', hideDefault: true, cls: 'mono', render: (r) => r.m.idCard || '' },
    { key: 'trip', label: 'Chuyến xe', hideDefault: true, cls: 'mono', render: (r) => r.m.tripId || '' },
    ...(!isDO ? [{ key: 'docNo', label: 'Số chứng từ', hideDefault: true, cls: 'mono', render: (r) => r.m.refNo || '' },
      { key: 'confirmedBy', label: 'Thủ kho nhận', hideDefault: true, cls: 'small', render: (r) => r.m.confirmedByName || r.m.confirmedBy || '' }] : []),
    { key: 'note', label: 'Ghi chú', hideDefault: true, cls: 'small', render: (r) => r.m.note || '' },
    { key: 'createdBy', label: 'Người lập', hideDefault: true, cls: 'small', render: (r) => r.m.createdByName || r.m.createdBy || '' },
    { key: 'left', label: isDO ? 'Đơn còn phải xuất' : 'Đơn còn phải nhập', num: true, sortVal: (r) => orderLeft(r) ?? '', title: isDO ? 'SL đơn − đã xuất − phiếu xuất chờ giải chấp' : 'PO: SL đơn − đã nhận − phiếu chờ nhận; STO: đang đi đường − phiếu chờ nhận',
      render: (r) => { const left = orderLeft(r); return left == null ? '' : left > 0.001 ? t(left) : <span className="badge green">đủ</span>; } },
  ];
  const [hidden, setHidden] = usePref(`slips:${kind}:hidden`, cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref(`slips:${kind}:cols`, []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hidden.includes(c.key));
  // Sắp xếp nhiều cấp + lọc kiểu Excel từng cột (riêng từng người)
  const tools = useTableTools(`slips:${kind}`, cols, list);
  const view = tools.rows;

  // ⬇ Xuất Excel: đúng các cột đang hiện, đúng thứ tự cột, đúng dòng đang lọc / sắp xếp (mỗi phiếu 1 dòng)
  const exportShown = () => {
    const out = shownColsSheet(shown, view, (c, r) => (c.key === 'date' ? r.m.date : c.key === 'left' ? orderLeft(r) ?? '' : c.key === 'kg' ? (r.virtual ? r.left : kgOf(r.m)) : c.excel ? c.excel(r) : c.render(r)));
    exportSheets(`${isDO ? 'Phieu_xuat_DO' : 'Danh_sach_hang_nhap'}_${range.from}_${range.to}`, { [isDO ? 'DO' : 'Danh sách hàng nhập']: out.length ? out : [{ Ngày: '' }] });
  };
  // ⬇ Xuất đầy đủ: mỗi dòng hàng 1 dòng, đủ mọi thông tin
  const exportExcel = () => {
    const out = [];
    view.forEach((r) => (r.m.lines || []).forEach((l) => out.push({
      [isDO ? 'Số phiếu xuất' : 'Số phiếu nhập']: r.m.id || '(chưa lập)', Ngày: r.m.date, 'Loại đơn': r.type === 'NONE' ? 'Không theo đơn' : r.type, 'Số đơn': r.m.orderId, 'Số Ecount': r.o?.refNo || '',
      ...(isDO ? { Nguồn: r.src?.label.replace(/^\S+\s/, '') || '', 'Số dự kiến / PO phân bổ / chuyến': r.src?.ref || '', 'Mã giao': r.m.shipCode || '' } : {}),
      [isDO ? 'Khách / tuyến' : 'NCC / tuyến']: party(r), ...(!isDO ? { 'Số cont': l.contNo || contOf(r), 'Tuyến đường': routeOf(r), TTHH: l.goodsStatus || '' } : {}), Kho: r.m.warehouse, 'Công ty': r.o?.company || r.m.company || '',
      'Mã hàng': l.item, 'Tên hàng': l.itemName || '', Lot: l.lot || '', 'Vị trí': l.location || '', 'Số kg': n(l.kg), 'Pallet': n(l.pallets), 'Số bao': n(l.bags),
      'Số xe': r.m.plate || '', 'Đơn vị vận tải': carrierCodeOf(r.m) || carrierCodeOf(r.alloc), 'Tài xế': r.m.driverName || '',
      'Tình trạng': r.virtual === 'order' ? (r.type === 'SO' ? 'SO chưa có DO · chờ lập DO' : 'Chờ lập phiếu xuất') : r.virtual === 'sale' ? 'Dự kiến của Sale · chờ xác nhận DO' : r.virtual === 'plan' ? 'Chờ lập phiếu xuất (DO)' : r.virtual === 'alloc' ? (r.notIn ? `Chờ hàng về (${r.alloc.poId})` : 'Chờ lập DO (kế hoạch phân bổ)') : r.virtual ? 'Đang đi đường · chưa lập phiếu nhập' : stepOf(r.m).label.replace(/^\S+\s/, ''),
      [isDO ? 'Đơn còn phải xuất (kg)' : 'Đơn còn phải nhập (kg)']: orderLeft(r) ?? '',
    })));
    exportSheets(`${isDO ? 'Phieu_xuat_DO_day_du' : 'Danh_sach_hang_nhap_day_du'}_${range.from}_${range.to}`, { [isDO ? 'DO' : 'Danh sách hàng nhập']: out.length ? out : [{ Ngày: '' }] });
  };

  return (
    <div>
      <p className="small" style={{ marginTop: 0 }}>
        {borrowOnly ? <>🤝 <b>Danh sách DO chờ trả khách</b>: DO trả hàng mượn của khách, app tự lập khi nhập kho PO mượn (POM), kho để trống. Khi có tồn: bấm <b>📤 Lập phiếu xuất trả</b> chọn kho, trả đúng mã hoặc <b>🔁 Đổi mã</b> trên phiếu xuất. Không trả được: bấm <b>✔ Complete</b>, PO mượn chuyển thành mua lại (POK) để nhập giá.</>
          : isDO ? <>Mọi SO phải qua DO rồi mới lập phiếu xuất. SO chưa có DO: kế toán kho bấm <b>📝 Lập DO</b> (chọn dòng, số lượng, mã giao, kho xuất, vận tải). Dự kiến của Sale (<Link to="/du-kien-xuat">Dự kiến xuất kho</Link>): kế toán kho bấm <b>✔ Xác nhận DO</b> để chọn kho, vận tải. DO đã có: kho bấm <b>📤 Lập phiếu xuất</b> ngay trên dòng. Phiếu xuất đã lập nằm ở đây với đủ tình trạng; khách trả hàng thì bấm <b>↩ Trả hàng</b> ở dòng phiếu xuất. STO vẫn lập phiếu xuất thẳng.</>
          : <>Danh sách hàng nhập: PO / STO / SO trả hàng (DRT) đã lập phiếu nhập kho (chờ thủ kho nhận hoặc đã nhập), STO kho đi đã xuất nhưng chưa lập phiếu nhập, và DRT chưa lập phiếu nhập. Sửa / hủy phiếu thì số đã nhận, còn phải nhập của đơn cập nhật lại.</>}
      </p>
      <div className="stats">
        <div className="stat"><div className="stat-label">Số dòng đang hiển thị</div><div className="stat-value">{sum.n}</div></div>
        <div className="stat"><div className="stat-label">Tổng kg</div><div className="stat-value">{t(sum.kg)} kg</div><div className="stat-sub">= {fmtNum(sum.kg / 1000, 3)} tấn</div></div>
        <div className="stat amber"><div className="stat-label">{isDO ? 'Đang chờ (chờ lập phiếu xuất / giải chấp)' : 'Đang chờ nhập'}</div><div className="stat-value">{sum.doing}</div></div>
        <div className="stat green"><div className="stat-label">{isDO ? 'Đã xuất kho' : 'Đã nhập kho'}</div><div className="stat-value">{sum.done}</div></div>
      </div>
      <div className="filters">
        <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} title="Phiếu đang chờ luôn hiện, kể cả lập trước ngày này" />
        <span>→</span>
        <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <DatePresets from={range.from} to={range.to} onPick={setRange} />
        <ScopeFilters scope={scope} />
        <Select value={oType} onChange={(e) => { setOTypeUrl(''); setOType(e.target.value); }}>
          <option value="">{isDO ? 'Mọi phiếu xuất' : 'PO + STO + DRT'}</option>
          {types.map((x) => <option key={x} value={x}>{x === 'SO' ? 'Đơn bán (SO)' : x === 'PO' ? 'Đơn mua (PO)' : x === 'DRT' ? 'SO trả hàng (DRT)' : x === 'RTV' ? 'Trả hàng NCC (RTV)' : x === 'NONE' ? 'Xuất không theo đơn' : 'Chuyển kho (STO)'}</option>)}
        </Select>
        <Select value={fStep} onChange={(e) => setFStep(e.target.value)}>
          <option value="">Mọi tình trạng</option>
          <option value="doing">{isDO ? 'Đang chờ (chờ lập phiếu xuất / chờ giải chấp)' : 'Đang chờ nhập'}</option>
          <option value="done">{isDO ? 'Đã xuất kho' : 'Đã nhập kho'}</option>
          <option value="cancelled">Đã hủy</option>
        </Select>
        {isDO && <Select value={fSrc} onChange={(e) => setFSrc(e.target.value)}>
          <option value="">Mọi nguồn lập</option>
          {DO_SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>}
        <input type="search" placeholder="Tìm số phiếu, đơn, khách, mã hàng, số xe…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="actions" style={{ marginLeft: 'auto' }}>
          {tools.toolbar}
          <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
          <ViewPresets pid={`slips:${kind}`} snapshot={() => ({ ...tools.snapshot(), hidden, colOrder })} restore={(v) => { tools.restore(v); if (v?.hidden) setHidden(v.hidden); setColOrder(v?.colOrder || []); }} />
          <button className="btn" onClick={exportShown} title="Xuất đúng các cột đang hiện, đúng thứ tự cột và bộ lọc trên màn hình">⬇ Xuất Excel</button>
          <button className="btn" onClick={exportExcel} title="Mỗi dòng hàng 1 dòng: mã hàng, lot, vị trí, số lượng, xe, tài xế… đầy đủ">⬇ Xuất đầy đủ</button></div>
      </div>
      {tools.advPanel}
      {tools.popup}
      <ErrorBox error={error || doErr} />
      {doMsg && <div className="hint" style={{ color: 'var(--green)' }}>{doMsg}</div>}
      <div className="table-wrap">
        {!list.length ? <Empty text={isDO ? 'Chưa có DO trong khoảng ngày này' : 'Không có hàng nhập'} /> : (
          <table>
            <thead><tr>
              <th className="row-act"></th>{shown.map((c) => <th key={c.key} className={c.num ? 'num' : undefined} title={c.title} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}<th></th>
            </tr></thead>
            <tbody>
              {!view.length && <tr><td colSpan={shown.length + 2}><Empty text="Không có dòng nào khớp điều kiện lọc." /></td></tr>}
              {view.map((r) => {
                const m = r.m;
                return (
                  <tr key={r.key} style={{ opacity: m.status === 'cancelled' ? 0.55 : 1 }}>
                    <td className="row-act">{!r.virtual && <RowOpen edit={false} onClick={() => setOpen(m.id)} />}</td>
                    {shown.map((c) => <td key={c.key} className={c.cls || (c.num ? 'num' : undefined)}>{c.render(r)}</td>)}
                    <td className="nowrap" onClick={(e) => e.stopPropagation()}>{actions(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {current && <MovementDetail m={current} onClose={() => setOpen(null)} />}
      {editing && <EditSlip m={editing} onClose={() => setEdit(null)} />}
    </div>
  );
}
