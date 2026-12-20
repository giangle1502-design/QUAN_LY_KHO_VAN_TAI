import CompleteShortButton, { ReopenDOButton } from './CompleteShort';
import DatePresets from '../../components/DatePresets';
import { shiptoPreset } from '../../lib/partners';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection, useOrders, useWaitingOut } from '../../lib/hooks';
import { OPEN_STATUSES, leftKg, lineDue, lineShip, lineWh } from '../../lib/orders';
import { useOrderSecrets, viewOrder } from '../../lib/orderSecrets';
import { useOrderMoney } from '../../lib/orderMoney';
import { isUSD } from '../../lib/currency';
import { OPEN_PLAN, PLAN_STATUS, createPlan, isSalePlan, planLeft, plannedByLine, updatePlan, usePlans } from '../../lib/shipPlans';
import { whsForCo } from '../../lib/whGroups';
import { exportSheets } from '../../lib/excel';
import { vnDate } from '../../lib/trips';
import { fmtDate, fmtNum, matchQ, norm } from '../../lib/utils';
import { Empty, ErrorBox, Field, Modal } from '../../components/ui';
import { WithAdd } from '../../components/FormTools';
import Select from '../../components/Select';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import { PlanSwapModal } from '../stock/SwapItem';
import { ItemStockModal } from '../../components/ItemStock';
import NumInput from '../../components/NumInput';

const kg = (v) => fmtNum(Number(v) || 0, 2);
const r3 = (x) => Math.round(x * 1000) / 1000;

// Dự kiến xuất kho: Sale lập từ SO của mình; quản trị kho / thủ kho căn cứ vào đây để lập phiếu xuất kho
export default function ShipPlans() {
  const { hasRole, email, name } = useApp();
  const canPlan = hasRole('kinh_doanh', 'ke_toan');
  const whAcct = hasRole('ke_toan');
  // Phiếu xuất lập ở Danh sách DO (không lập từ dự kiến của Sale)
  const canOut = false;
  const { rows: plans, error } = usePlans();
  // Phiếu xuất đã lập nhưng chờ giải chấp hàng HTC (chưa trừ SO): khóa nút lập phiếu để không lập trùng
  const waitOut = useWaitingOut();
  const { rows: allSO, loading: soLoading } = useOrders('SO');
  const soMap = useMemo(() => new Map(allSO.map((o) => [o.id, o])), [allSO]);
  // Dự kiến còn mở mà SO đã giao đủ / đã đóng / đã hủy (phiếu xuất lập không qua dự kiến, hoặc lập trước khi có tự trừ):
  // tự đóng để không còn treo "Chờ lập phiếu"
  const tried = useRef(new Set());
  useEffect(() => {
    if (soLoading || !waitOut.loaded || !canPlan) return;
    for (const p of plans) {
      const o = soMap.get(p.orderId);
      if (!OPEN_PLAN.includes(p.status) || !o || OPEN_STATUSES.includes(o.status) || waitOut.get(p.orderId)?.ids?.length || tried.current.has(p.id)) continue;
      tried.current.add(p.id);
      const patch = o.status === 'cancelled' && canPlan ? { status: 'cancelled', cancelReason: `Tự hủy: đơn ${o.id} đã hủy`, cancelledBy: email }
        : { status: 'done', doneAt: new Date().toISOString() };
      updatePlan(p.id, patch, { email, name }).catch(() => {});
    }
  }, [plans, soMap, soLoading, waitOut]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phần SO còn lập phiếu xuất được cho 1 dòng dự kiến = SO còn phải giao − phiếu xuất đang chờ giải chấp
  const soFree = (p, l) => {
    const o = soMap.get(p.orderId);
    const ol = o?.lines?.find((x) => x.no === l.orderLine);
    return ol ? leftKg(ol) - (waitOut.get(p.orderId)?.byLine?.[l.orderLine] || 0) : 0;
  };
  // Tên Sale phụ trách (đơn chỉ lưu email)
  const users = useCollection('users').rows;
  const saleName = (p) => p.salesName || users.find((u) => (u._id || u.email) === p.sales)?.name || p.sales || '';
  const [params, setParams] = useSearchParams();
  const [fStatus, setFStatus] = useState('open');
  const [swap, setSwap] = useState(null);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [edit, setEdit] = useState(params.get('so') ? { orderId: params.get('so') } : null);
  // Mở từ Danh sách DO: ?xac-nhan=DK… → form Xác nhận DO của dự kiến đó
  const confirmId = params.get('xac-nhan');
  useEffect(() => { if (confirmId && !edit) { const p = plans.find((x) => x.id === confirmId); if (p) setEdit(p); } }, [confirmId, plans.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Mở thẳng form tạo dự kiến xuất từ menu / thanh yêu thích (?new=1)
  useEffect(() => { if (params.get('new') === '1' && canPlan) setEdit({}); }, [params.get('new')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState('');

  const list = useMemo(() => {
    const f = norm(q);
    return plans.filter((p) => (isSalePlan(p) || p.confirmedAt) && (fStatus === 'all' || (fStatus === 'open' ? isSalePlan(p) && OPEN_PLAN.includes(p.status)
      : fStatus === 'confirmed' ? !isSalePlan(p) && p.status !== 'cancelled' : p.status === fStatus))
      && (!from || (p.date || '') >= from) && (!to || (p.date || '') <= to)
      && (!f || norm([p.id, p.orderId, p.orderRef, p.partyCode, p.partyName, p.salesName, p.sales, p.note, ...(p.lines || []).flatMap((l) => [l.item, l.itemName, l.shipCode])].join(' ')).includes(f)))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || a.id.localeCompare(b.id));
  }, [plans, fStatus, q, from, to]);

  // 1 xe đi nhiều SO: dự kiến cùng mã gộp xe (Sale tích nhiều SO khi tạo), hoặc kho tự tích nhiều dự kiến cùng khách để gộp
  const [pick, setPick] = useState([]);
  const groupOf = (p) => (p.groupId ? plans.filter((x) => x.groupId === p.groupId && OPEN_PLAN.includes(x.status)).sort((a, b) => a.id.localeCompare(b.id)) : []);
  const shipsOfPlans = (ps) => [...new Set(ps.flatMap((p) => (p.lines || []).filter((l) => planLeft(l) > 0.001).map((l) => l.shipCode || '')))];
  const gopLink = (ps, sc) => `/kho/out?plans=${ps.map((x) => x.id).join(',')}${sc ? `&ship=${encodeURIComponent(sc)}` : ''}`;
  const picked = pick.map((id) => plans.find((p) => p.id === id)).filter((p) => p && OPEN_PLAN.includes(p.status));
  const pickBad = picked.find((p) => p.partyCode !== picked[0].partyCode || (p.company || '') !== (picked[0].company || ''));
  const togglePick = (p) => setPick((x) => (x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id]));

  const cancel = async (p) => {
    const why = window.prompt(`Hủy dự kiến xuất ${p.id}? Ghi lý do:`);
    if (why == null) return;
    try { await updatePlan(p.id, { status: 'cancelled', cancelReason: why, cancelledBy: email }, { email, name }); } catch (e) { setErr(e.message); }
  };
  const markDone = async (p) => {
    if (!window.confirm(`Đánh dấu ${p.id} đã xong (không xuất thêm theo dự kiến này)?`)) return;
    try { await updatePlan(p.id, { status: 'done', doneAt: new Date().toISOString() }, { email, name }); } catch (e) { setErr(e.message); }
  };

  const exportExcel = () => exportSheets(`du-kien-xuat-${vnDate()}`, {
    'Dự kiến xuất': list.flatMap((p) => (p.lines || []).map((l) => ({
      'Số dự kiến': p.id, 'Ngày dự kiến xuất': p.date, 'Đơn bán': p.orderId, 'Số đơn KH': p.orderRef || '', 'Công ty': p.company || '',
      'Khách hàng': p.partyCode, 'Tên khách hàng': p.partyName, 'Mã giao': l.shipCode, 'Địa chỉ giao': l.shipAddress || '',
      'Mã hàng': l.item, 'Tên hàng': l.itemName, 'Kiện/Xá': l.packing || '', 'Kho (theo SO)': l.warehouse || '',
      'SL dự kiến (kg)': Number(l.qtyKg) || 0, 'Đã xuất (kg)': Number(l.doneKg) || 0, 'Còn (kg)': planLeft(l),
      'Trạng thái': PLAN_STATUS[p.status]?.label || p.status, 'Sale': saleName(p), 'Ghi chú': p.note || '', 'Phiếu xuất': (p.movementIds || []).join(', '),
    }))),
  });

  return (
    <div>
      <div className="page-head">
        <h1>📅 Dự kiến xuất kho (Sale)</h1>
        <div className="actions">
          {canPlan && <button className="btn primary" onClick={() => setEdit({})}>{whAcct ? '＋ Lập DO' : '＋ Tạo dự kiến xuất'}</button>}
          <Link className="btn" to="/don-hang?tab=DO">🚚 Danh sách DO</Link>
        </div>
      </div>
      <p className="hint">
        Sale lập dự kiến xuất từ đơn bán (SO) của mình: mã hàng, số lượng, mã giao, ngày; không chọn kho.
        Kế toán kho xem danh sách này, bấm <b>✔ Xác nhận DO</b> để chọn kho, vận tải → dự kiến thành DO ở <Link to="/don-hang?tab=DO">Danh sách DO</Link> và lập phiếu xuất từ đó.
        DO do kế toán kho / quản trị lập không hiện ở đây.
      </p>
      <div className="filters">
        <Select value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
          <option value="open">Chờ kế toán kho xác nhận</option>
          <option value="confirmed">Đã xác nhận DO</option>
          <option value="done">Đã lập phiếu xuất</option>
          <option value="cancelled">Đã hủy</option>
          <option value="all">Tất cả</option>
        </Select>
        <label className="small">Từ <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="small">đến <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <DatePresets from={from} to={to} onPick={(r) => { setFrom(r.from); setTo(r.to); }} />
        <input type="search" placeholder="Tìm số dự kiến, SO, khách, mã hàng, mã giao…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={exportExcel}>⬇ Excel</button>
      </div>
      {canOut && picked.length > 0 && (
        <div className={pickBad ? 'error-box' : 'ok-box'} style={{ marginBottom: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>🚚 Đã tích {picked.length} dự kiến ({[...new Set(picked.map((p) => p.orderId))].join(', ')})</span>
          {pickBad ? <span>· chỉ gộp 1 xe các dự kiến cùng khách hàng và cùng công ty xuất ({pickBad.id}: {pickBad.partyCode}{pickBad.company ? `, ${pickBad.company}` : ''} khác {picked[0].partyCode}{picked[0].company ? `, ${picked[0].company}` : ''})</span>
            : shipsOfPlans(picked).map((sc) => <Link key={sc} className="btn primary sm" to={gopLink(picked, sc)}>📤 Lập phiếu xuất gộp 1 xe{shipsOfPlans(picked).length > 1 ? ` (${sc || 'chưa có mã giao'})` : ''}</Link>)}
          <button className="btn sm" onClick={() => setPick([])}>Bỏ chọn</button>
        </div>
      )}
      <ErrorBox error={error || err} />
      <div className="table-wrap">
        {!list.length ? <Empty text="Chưa có dự kiến xuất nào" /> : (
          <table>
            <thead><tr>
              {canOut && <th title="Tích nhiều dự kiến cùng khách để lập 1 phiếu xuất gộp (1 xe nhiều đơn)">🚚</th>}
              <th>Số dự kiến</th><th>Ngày dự kiến xuất</th><th>Đơn bán</th><th>Khách hàng</th>
              <th>Mã giao</th><th>Mã hàng</th><th>Kiện/Xá</th><th className="num">SL dự kiến (kg)</th><th className="num">Đã xuất (kg)</th>
              <th>Trạng thái</th><th>Sale</th><th></th>
            </tr></thead>
            <tbody>
              {list.map((p) => {
                const ls = p.lines || [];
                const open = OPEN_PLAN.includes(p.status);
                // Mỗi mã giao lập 1 phiếu xuất
                const ships = [...new Set(ls.filter((l) => planLeft(l) > 0.001).map((l) => l.shipCode || ''))];
                const waitIds = waitOut.byPlan?.get(p.id) || [];
                const soWait = waitOut.get(p.orderId)?.ids || [];
                // Mã giao không còn gì lập phiếu được (đã có phiếu chờ giải chấp / SO đã giao đủ, đã đóng)
                const blocked = (sc) => waitOut.loaded && !ls.some((l) => (l.shipCode || '') === sc && planLeft(l) > 0.001 && soFree(p, l) > 0.001);
                return ls.map((l, i) => (
                  <tr key={`${p.id}#${i}`} >
                    {!i && <>
                      {canOut && <td rowSpan={ls.length}>{open && <input type="checkbox" checked={pick.includes(p.id)} onChange={() => togglePick(p)} title="Tích để gộp 1 xe với dự kiến khác cùng khách" />}</td>}
                      <td rowSpan={ls.length} className="mono">{p.id}{p.contNo && <div title="DO lập theo cont (kế hoạch phân bổ gắn SO)">📦 <b>{p.contNo}</b></div>}{p.note && <div className="small">{p.note}</div>}
                        {p.groupId && <div className="small" title="Sale lập chung 1 xe nhiều đơn">🚚 gộp xe: {(p.groupOrders || []).filter((x) => x !== p.orderId).join(', ')}</div>}</td>
                      <td rowSpan={ls.length}>{fmtDate(p.date)}</td>
                      <td rowSpan={ls.length} className="mono">{p.orderId}{p.orderRef && <div className="small">{p.orderRef}</div>}</td>
                      <td rowSpan={ls.length}>{p.partyCode}<div className="small">{p.partyName}</div></td>
                    </>}
                    <td title={l.shipAddress || ''}>{l.shipCode}{l.shipAddress && <div className="small">{l.shipAddress}</div>}</td>
                    <td>{l.item}<div className="small">{l.itemName}</div>
                      {l.swapFrom && <div className="small" title="Đã đổi mã từ dòng SO cũ">🔁 thay cho {l.swapFrom.item}</div>}
                      {open && canPlan && planLeft(l) > 0.001 && soFree(p, l) > 0.001 && OPEN_STATUSES.includes(soMap.get(p.orderId)?.status)
                        && <button className="btn ghost sm" title="Đổi sang mã thay thế: dự kiến / DO đổi sang mã mới, SO thêm dòng mã mới và trừ số lượng mã cũ (ghi lịch sử)" onClick={() => setSwap({ p, l })}>🔁 Đổi mã</button>}</td>
                    <td>{l.packing || ''}</td>
                    <td className="num">{kg(l.qtyKg)}</td>
                    <td className="num">{Number(l.doneKg) ? kg(l.doneKg) : ''}</td>
                    {!i && <>
                      <td rowSpan={ls.length}>{isSalePlan(p) && open ? <span className="badge amber">⏳ Chờ kế toán kho xác nhận</span>
                        : <>{p.confirmedAt && <div><span className="badge green" title={`Xác nhận lúc ${fmtDate(p.confirmedAt)} bởi ${p.confirmedByName || p.confirmedBy || ''}`}>✔ Đã xác nhận DO</span></div>}
                          <span className={'badge ' + (PLAN_STATUS[p.status]?.tone || '')}>{PLAN_STATUS[p.status]?.label || p.status}</span></>}
                        {waitIds.length > 0 && <div><Link className="badge amber" to="/kho/giai-chap" title={`Phiếu xuất chờ giải chấp: ${waitIds.join(', ')}`}>⏳ Chờ giải chấp ({waitIds.length})</Link></div>}
                        {(p.movementIds || []).length > 0 && <div className="small">{p.movementIds.map((m) => <Link key={m} className="mono" to={`/kho/phieu/${m}/in`} target="_blank" style={{ marginRight: 4 }}>{m}</Link>)}</div>}
                        {p.cancelReason && <div className="small">{p.cancelReason}</div>}
                        {p.completeShort && <div className="small" title={`${p.completeShort.byName || p.completeShort.by || ''} · ${fmtDate(p.completeShort.at)}`}>✔ Complete (hết tồn): {kg(p.completeShort.kg)} kg {p.completeShort.closeSO ? 'bỏ, đóng SO' : 'trả về SO'}{p.completeShort.reason ? ` · ${p.completeShort.reason}` : ''}</div>}
                        {p.carrier && <div className="small" title="Đơn vị vận tải (admin giao ở Vận chuyển → DO / STO chờ vận tải)">🚚 {p.carrier}</div>}</td>
                      <td rowSpan={ls.length} className="small">{saleName(p)}</td>
                      <td rowSpan={ls.length} style={{ whiteSpace: 'nowrap' }}>
                        {open && canOut && ships.map((s) => (blocked(s)
                          ? <div key={s}><span className="btn sm" aria-disabled="true" style={{ opacity: 0.5, cursor: 'not-allowed' }}
                            title={soWait.length ? `Đơn ${p.orderId} đã lập đủ phiếu xuất, đang chờ giải chấp hàng HTC: ${soWait.join(', ')}` : `Đơn ${p.orderId} không còn phần nào để xuất (đã giao đủ hoặc đã đóng)`}>
                            {soWait.length ? '⏳ Đã lập phiếu · chờ giải chấp' : '📤 SO không còn hàng phải giao'}{ships.length > 1 ? ` (${s || 'chưa có mã giao'})` : ''}</span></div>
                          : <div key={s}><Link className="btn primary sm" to={`/kho/out?plan=${p.id}${s ? `&ship=${encodeURIComponent(s)}` : ''}`}>📤 Lập phiếu xuất{ships.length > 1 ? ` (${s || 'chưa có mã giao'})` : ''}</Link></div>
                        ))}
                        {open && canOut && (() => {
                          const g = groupOf(p);
                          if (g.length < 2 || g[0].id !== p.id) return null;
                          return shipsOfPlans(g).map((sc) => <div key={'g' + sc}><Link className="btn primary sm" to={gopLink(g, sc)} title={`1 xe giao ${g.length} đơn: ${g.map((x) => x.orderId).join(', ')}`}>
                            🚚 Xuất gộp 1 xe ({g.length} đơn){shipsOfPlans(g).length > 1 ? ` · ${sc || 'chưa có mã giao'}` : ''}</Link></div>);
                        })()}
                        {open && whAcct && isSalePlan(p) && <button className="btn sm primary" onClick={() => setEdit(p)}>✔ Xác nhận DO</button>}
                        {open && canPlan && !whAcct && isSalePlan(p) && p.status === 'open' && <button className="btn sm" onClick={() => setEdit(p)}>✎ Sửa</button>}
                        {open && canPlan && isSalePlan(p) && p.status === 'open' && <button className="btn sm danger" onClick={() => cancel(p)}>Hủy</button>}
                        {p.status === 'partial' && (canOut || canPlan) && <button className="btn sm" onClick={() => markDone(p)}>✓ Xong</button>}
                        {open && !isSalePlan(p) && <div><CompleteShortButton kind="DO" plan={p} /></div>}
                        {p.completeShort && <div><ReopenDOButton plan={p} /></div>}
                      </td>
                    </>}
                  </tr>
                ));
              })}
            </tbody>
          </table>
        )}
      </div>
      {swap && <PlanSwapModal plan={swap.p} line={swap.l} order={soMap.get(swap.p.orderId)} onClose={() => setSwap(null)} onDone={() => setSwap(null)} />}
      {edit && <PlanForm plan={edit.id ? edit : null} orderId={edit.orderId || ''} plans={plans}
        onClose={() => { setEdit(null); if (params.get('so') || params.get('new') || confirmId) setParams({}); }} />}
    </div>
  );
}

// Tạo / sửa dự kiến xuất: chọn dòng đơn từ BẢNG (tìm theo khách, mã hàng, số SO; mỗi dòng SO đủ thông tin: ngày giao, kho, mã giao, đơn giá…)
// Tích nhiều dòng của nhiều SO cùng khách, cùng công ty xuất = 1 xe đi nhiều đơn: lưu mỗi SO 1 dự kiến, chung mã gộp xe
// DO (lệnh giao hàng): mở từ SO (?so=… / nút Lập DO) thì form hiện sẵn MỌI dòng còn lại của SO:
// tick ☑ = dòng xuất, bỏ tick = dòng không xuất lần này (vẫn còn trên SO cho DO sau); sửa SL thực xuất từng dòng
// 14/12/2026 (LE): Sale (kinh doanh) lập DỰ KIẾN XUẤT: chỉ mã hàng, số lượng, mã giao, ngày (không kho, không vận tải) → nằm ở Dự kiến xuất kho (Sale);
// kế toán kho xem dự kiến, bấm ✔ Xác nhận DO (chọn kho, vận tải) → thành DO ở Danh sách DO. Kế toán kho / quản trị lập DO thì chọn kho luôn (lập DO = đã xác nhận xuất).
export function PlanForm({ plan, orderId, plans, onClose, initCarrier }) {
  const { email, name, hasRole } = useApp();
  const whAcct = hasRole('ke_toan');
  const saleMode = !whAcct;
  const confirmMode = whAcct && !!plan && isSalePlan(plan);
  const warehouses = useCollection('warehouses').rows.filter((w) => w.active !== false);
  const { rows: orders } = useOrders('SO', true);
  const shipto = useCollection('shipto').rows;
  // Đơn giá: chỉ hiện khi người dùng được xem trường giá (giá bán riêng tư theo Sale / người được xem)
  const { headSeen, lineSeen, priceKey } = useOrderMoney('SO');
  const secMap = useOrderSecrets('SO');
  const priceField = lineSeen.find((f) => f.key === priceKey);
  const [date, setDate] = useState(plan?.date || vnDate());
  const [note, setNote] = useState(plan?.note || '');
  const ex = useExtraFields('shipPlan', plan);
  // Đơn vị vận tải: chỉ định ở đây thì chuyến tự vào Vận chuyển → DO / STO chờ vận tải để admin kiểm tra, giao
  const carriers = useCollection('carriers').rows.filter((c) => c.active !== false);
  const [carrier, setCarrier] = useState(plan?.carrier ?? initCarrier ?? null);
  // Dòng đã chọn: `${SO}#${dòng}` → { qty, ship }
  const [sel, setSel] = useState(() => Object.fromEntries((plan?.lines || []).map((l) => [`${plan.orderId}#${l.orderLine}`, { qty: String(l.qtyKg), ship: l.shipCode || '', wh: l.warehouse || '' }])));
  const [q, setQ] = useState('');
  const [fCo, setFCo] = useState('');
  // Mở từ 1 SO / sửa DO: bảng chọn dòng (gộp SO khác cùng xe) thu gọn, chỉ hiện dòng của SO đó
  const soId = plan?.orderId || orderId || '';
  const [showPick, setShowPick] = useState(!soId);
  // 📦 Xem tồn: dòng đang xem tồn theo kho để chọn kho xuất (LE 16/12/2026)
  const [stockRow, setStockRow] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const planned = useMemo(() => plannedByLine(plans, plan?.id), [plans, plan]);
  const shipsOf = (cust) => shipto.filter((s) => s.customerCode === cust);

  // Mỗi dòng SO còn phải giao = 1 dòng bảng
  const all = useMemo(() => orders.filter((o) => OPEN_STATUSES.includes(o.status) && (!plan || o.id === plan.orderId)).flatMap((o0) => {
    const o = viewOrder(o0, secMap, headSeen, lineSeen);
    return (o.lines || []).map((l) => {
      const left = leftKg(l);
      const inPlans = planned[o.id]?.[l.no] || 0;
      return { key: `${o.id}#${l.no}`, o, l, left, inPlans, free: Math.max(0, left - inPlans), wh: lineWh(o, l, 'out'), due: lineDue(o, l), ship: lineShip(o, l),
        price: priceField ? l[priceKey] : '' };
    });
  }).filter((r) => r.left > 0.001 || sel[r.key])
    .sort((a, b) => String(a.o.partyCode).localeCompare(String(b.o.partyCode)) || String(a.l.item).localeCompare(String(b.l.item))
      || String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.o.id.localeCompare(b.o.id)),
  [orders, secMap, headSeen, lineSeen, planned, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const byKey = useMemo(() => new Map(all.map((r) => [r.key, r])), [all]);
  const chosen = Object.keys(sel).map((k) => byKey.get(k)).filter(Boolean);
  // Bảng 2 (dòng của DO): mọi dòng còn lại của các SO đang lập, dòng bỏ tick vẫn hiện (mờ) để tick lại được
  const doIds = new Set([soId, ...chosen.map((r) => r.o.id)].filter(Boolean));
  const doRows = all.filter((r) => doIds.has(r.o.id) && (r.free > 0.001 || sel[r.key]));
  const soHead = all.find((r) => r.o.id === soId)?.o;
  // Gộp 1 xe chỉ trong cùng khách hàng + cùng công ty xuất
  const anchor = chosen[0]?.o;
  const clash = (r) => anchor && (r.o.partyCode !== anchor.partyCode || (r.o.company || '') !== (anchor.company || ''));
  const companies = [...new Set(all.map((r) => r.o.company || '').filter(Boolean))].sort();
  // Mở từ SO (?so=…): chọn sẵn các dòng còn lại của SO đó, bảng lọc theo khách để tích thêm đơn khác cùng xe
  const pre = useRef(false);
  useEffect(() => {
    if (pre.current || plan || !orderId || !all.length) return;
    pre.current = true;
    const rs = all.filter((r) => r.o.id === orderId && r.free > 0.001);
    if (!rs.length) return;
    setQ(rs[0].o.partyCode || '');
    setSel(Object.fromEntries(rs.map((r) => [r.key, { qty: String(r3(r.free)), ship: defShip(r), wh: r.wh || '' }])));
  }, [all.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const defShip = (r) => {
    const my = shipsOf(r.o.partyCode);
    return r.ship || (my.length === 1 ? my[0].shipCode : '');
  };
  const toggle = (r) => setSel((x) => {
    if (x[r.key]) { const { [r.key]: _gone, ...rest } = x; return rest; }
    return { ...x, [r.key]: { qty: r.free > 0.001 ? String(r3(r.free)) : '', ship: defShip(r), wh: r.wh || '' } };
  });
  const setOne = (k, patch) => setSel((x) => ({ ...x, [k]: { ...x[k], ...patch } }));

  const shown = useMemo(() => all.filter((r) => (!fCo || (r.o.company || '') === fCo)
    && matchQ(q, r.o.id, r.o.refNo, r.o.partyCode, r.o.partyName, r.l.item, r.l.itemName, r.ship, r.wh, r.o.company, r.o.salesName, r.l.packing)),
  [all, q, fCo]);
  const LIMIT = 300;
  const carrierOpts = [...new Set(chosen.map((r) => r.l.carrier).filter(Boolean))];
  const carrierVal = carrier ?? (carrierOpts.length === 1 ? carrierOpts[0] : '');
  const money = (r) => {
    if (r.price === '' || r.price == null || r.price === undefined) return '';
    const v = Number(String(r.price).replace(/,/g, ''));
    return Number.isFinite(v) && String(r.price).trim() !== '' ? `${fmtNum(v, isUSD(r.o) ? 2 : 0)}${isUSD(r.o) ? ' USD' : ''}` : String(r.price);
  };

  const save = async () => {
    setErr('');
    if (!date) return setErr('Chọn ngày dự kiến xuất.');
    if (!chosen.length) return setErr('Tick ☑ ít nhất 1 dòng sẽ xuất.');
    if (ex.missing()) return setErr(`Vui lòng nhập: ${ex.missing()}`);
    if (chosen.some(clash)) return setErr('Chỉ gộp 1 xe các dòng cùng khách hàng và cùng công ty xuất. Bỏ tích các dòng khác khách / khác công ty.');
    const byOrder = new Map();
    for (const r of chosen) {
      const { qty, ship, wh } = sel[r.key];
      const v = Number(qty) || 0;
      if (!saleMode && !wh) return setErr(`${r.o.id} · dòng ${r.l.no} ${r.l.item}: chọn kho xuất.`);
      if (v <= 0) return setErr(`${r.o.id} · dòng ${r.l.no} ${r.l.item}: nhập SL thực xuất, hoặc bỏ tick nếu dòng này không xuất.`);
      const max = r.free * (1 + (Number(r.o.tolerancePct) || 0) / 100);
      if (v > max + 0.5) return setErr(`${r.o.id} · ${r.l.item}: chỉ còn ${kg(r.free)} kg chưa có dự kiến xuất (SO còn ${kg(r.left)} kg, các dự kiến khác ${kg(r.inPlans)} kg).`);
      const my = shipsOf(r.o.partyCode);
      if (!ship && my.length > 1) return setErr(`${r.o.id} · ${r.l.item}: khách ${r.o.partyCode} có ${my.length} mã giao, chọn mã giao.`);
      if (ship && my.length && !my.some((s) => s.shipCode === ship)) return setErr(`${r.o.id} · ${r.l.item}: mã giao ${ship} không thuộc khách ${r.o.partyCode}.`);
      if (!byOrder.has(r.o.id)) byOrder.set(r.o.id, { o: r.o, lines: [] });
      byOrder.get(r.o.id).lines.push({ orderLine: r.l.no, item: r.l.item, itemName: r.l.itemName || '', qtyKg: v, shipCode: ship || '',
        shipAddress: shipto.find((s) => s.shipCode === ship)?.address || '', packing: r.l.packing || '', warehouse: saleMode ? '' : wh });
    }
    const groups = [...byOrder.values()];
    const groupId = groups.length > 1 ? `GD${Date.now().toString(36).toUpperCase()}` : '';
    setBusy(true);
    try {
      for (const g of groups) {
        const o = g.o._raw || g.o;
        const head = { orderId: o.id, orderRef: o.refNo || '', company: o.company || '', partyCode: o.partyCode || '', partyName: o.partyName || '',
          sales: o.sales || '', salesName: o.salesName || '', date, note: note.trim(), carrier: saleMode ? (plan?.carrier || '') : carrierVal, ...ex.values(),
          kind: saleMode ? 'sale' : 'do', ...(confirmMode ? { confirmedAt: new Date().toISOString(), confirmedBy: email, confirmedByName: name || '' } : {}),
          ...(groupId ? { groupId, groupOrders: groups.map((x) => x.o.id) } : {}) };
        if (plan) await updatePlan(plan.id, { ...head, lines: g.lines.map((l) => ({ ...l, doneKg: 0 })) }, { email, name });
        else await createPlan({ ...head, lines: g.lines }, { email, name });
      }
      onClose(true);
    } catch (e) {
      setErr(e.code === 'permission-denied' ? 'Bạn không có quyền lập DO cho đơn này.' : e.message);
    }
    setBusy(false);
  };

  const nOrders = new Set(chosen.map((r) => r.o.id)).size;
  return (
    <Modal title={confirmMode ? `✔ Xác nhận DO từ dự kiến xuất ${plan.id} · ${plan.orderId}` : saleMode ? (plan ? `Sửa dự kiến xuất ${plan.id} · ${plan.orderId}` : `Dự kiến xuất kho${soId ? ` cho ${soId}` : ''}`)
      : plan ? `Sửa DO ${plan.id} · ${plan.orderId}` : soId ? `Lập DO (lệnh giao hàng) cho ${soId}` : 'Lập DO (lệnh giao hàng)'} onClose={onClose} wide cls="do-form">
      {saleMode && <p className="hint">Sale chỉ cần mã hàng, số lượng, mã giao và ngày dự kiến. Kế toán kho xem dự kiến, chọn kho và vận tải rồi xác nhận thành DO.</p>}
      {confirmMode && <p className="hint">Dự kiến của Sale {plan.salesName || plan.sales || ''}: chọn <b>kho xuất</b> từng dòng (và đơn vị vận tải nếu có), sửa số lượng nếu cần, bấm <b>✔ Xác nhận DO</b> → DO vào Danh sách DO để lập phiếu xuất.</p>}
      {soHead && (
        <div className="do-so-head">
          <span><span className="small">Đơn bán</span> <b className="mono">{soHead.id}</b>{soHead.refNo ? <span className="small"> · Ecount {soHead.refNo}</span> : null}</span>
          <span><span className="small">Khách hàng</span> <b>{soHead.partyCode}</b> {soHead.partyName}</span>
          {soHead.company && <span><span className="small">Công ty xuất</span> <b>{soHead.company}</b></span>}
          <span><span className="small">Ngày đơn</span> {fmtDate(soHead.date)}</span>
          {(soHead.salesName || soHead.sales) && <span><span className="small">Sale</span> {soHead.salesName || soHead.sales}</span>}
        </div>
      )}
      {soId && !soHead && <div className="hint" style={{ color: 'var(--amber)' }}>Đơn {soId} không còn dòng nào phải giao (đã giao đủ, đã có DO cho toàn bộ, hoặc đã đóng).</div>}
      <div className="form-grid">
        <Field label="Ngày dự kiến xuất" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        {!saleMode && <Field label="Đơn vị vận tải"><WithAdd cat="carriers" onAdded={(id) => setCarrier(id)}><Select value={carrierVal} onChange={(e) => setCarrier(e.target.value)}>
          <option value="">-- Chưa chỉ định --</option>{carriers.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select></WithAdd></Field>}
        <Field label="Ghi chú"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <ExtraFields ex={ex} />
      {doRows.length > 0 && (
        <>
          <div className="section-head" style={{ marginTop: 10 }}>
            <span className="grow">{saleMode ? 'Dòng hàng dự kiến xuất' : 'Dòng hàng của DO'} · tick ☑ dòng sẽ xuất, bỏ tick dòng không xuất ({chosen.length}/{doRows.length} dòng · {nOrders} đơn{nOrders > 1 ? ' · 🚚 1 xe gộp nhiều đơn' : ''})</span>
          </div>
          <div className="table-wrap">
            <table className="do-lines">
              <thead><tr>
                <th title="Tick = xuất; bỏ tick = không xuất lần này"><input type="checkbox" checked={chosen.length === doRows.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < doRows.length; }}
                  onChange={(e) => setSel(e.target.checked ? Object.fromEntries(doRows.map((r) => [r.key, sel[r.key] || { qty: r.free > 0.001 ? String(r3(r.free)) : '', ship: defShip(r), wh: r.wh || '' }])) : {})} /> Xuất</th>
                {nOrders > 1 && <th>Đơn bán</th>}<th>Dòng</th><th>Mã hàng</th><th>Kiện/Xá</th>{!saleMode && <th>Kho xuất <span className="req">*</span></th>}<th>Ngày giao</th>{priceField && <th className="num">{priceField.label}</th>}
                <th className="num">SO đặt</th><th className="num">Đã giao</th><th className="num">DO khác</th><th className="num">Còn lập được</th>
                <th className="num">SL thực xuất (kg)</th><th>Mã giao</th></tr></thead>
              <tbody>
                {doRows.map((r) => {
                  const my = shipsOf(r.o.partyCode);
                  const v = sel[r.key];
                  const on = !!v;
                  return (
                    <tr key={r.key} className={(on ? '' : 'row-off ') + (on && clash(r) ? 'row-bad' : '')}>
                      <td><input type="checkbox" checked={on} onChange={() => toggle(r)} title={on ? 'Bỏ tick: dòng này không xuất' : 'Tick để xuất dòng này'} /></td>
                      {nOrders > 1 && <td className="mono">{r.o.id}</td>}
                      <td className="small">{r.l.no}</td>
                      <td><b>{r.l.item}</b><div className="small">{r.l.itemName}</div></td>
                      <td>{r.l.packing || ''}</td>
                      {!saleMode && <td style={{ minWidth: 170 }}>{on && <WithAdd cat="warehouses" onAdded={(id, rec) => setOne(r.key, { wh: rec?.code || id })}>
                        <Select value={v.wh || ''} onChange={(e) => setOne(r.key, { wh: e.target.value })}>
                          <option value="">-- Chọn kho --</option>
                          {whsForCo(warehouses, r.o.company, v.wh).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
                        </Select>
                        <button type="button" className="btn sm" title={`Xem tồn ${r.l.item} theo kho để chọn kho xuất`} onClick={() => setStockRow(r)}>📦 Xem tồn</button></WithAdd>}</td>}
                      <td>{fmtDate(r.due)}</td>
                      {priceField && <td className="num">{money(r)}</td>}
                      <td className="num">{kg(r.l.qtyKg)}</td>
                      <td className="num">{Number(r.l.doneKg) ? kg(r.l.doneKg) : ''}</td>
                      <td className="num">{r.inPlans ? kg(r.inPlans) : ''}</td>
                      <td className="num"><b>{kg(r.free)}</b></td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {on ? <>
                          <NumInput min="0" step="any" style={{ width: 110 }} value={v.qty} onChange={(e) => setOne(r.key, { qty: e.target.value })} />
                          {r.free > 0.001 && Number(v.qty) !== r3(r.free) && <button type="button" className="btn ghost sm" title="Lấy hết phần còn lại" onClick={() => setOne(r.key, { qty: String(r3(r.free)) })}>hết</button>}
                        </> : <span className="small">không xuất</span>}
                      </td>
                      <td>
                        {on && <WithAdd cat="shipto" preset={shiptoPreset(r.o.partyCode, r.o.partyName, shipto)} onAdded={(id, rec) => setOne(r.key, { ship: rec?.shipCode || id })}>
                          <Select value={v.ship || ''} onChange={(e) => setOne(r.key, { ship: e.target.value })}>
                            <option value="">-- Chọn --</option>
                            {my.map((s) => <option key={s.shipCode} value={s.shipCode}>{s.shipCode} – {s.address}</option>)}
                          </Select>
                        </WithAdd>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr><td colSpan={(nOrders > 1 ? 11 : 10) + (priceField ? 1 : 0) - (saleMode ? 1 : 0)}>Cộng thực xuất</td><td className="num"><b>{kg(chosen.reduce((a, r) => a + (Number(sel[r.key].qty) || 0), 0))}</b></td><td></td></tr></tfoot>
            </table>
          </div>
          {nOrders > 1 && <p className="hint">Lưu thành {nOrders} DO (mỗi SO 1 DO) chung 1 mã gộp xe. Kho bấm <b>📤 Lập phiếu xuất gộp</b> sẽ ra 1 phiếu soạn hàng (cùng mã hàng gộp 1 dòng) và 1 phiếu giao hàng ghi đủ các SO.</p>}
        </>
      )}
      {soId && !plan && !showPick && <button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={() => setShowPick(true)}>➕ Gộp thêm SO khác cùng khách (1 xe)</button>}
      {showPick && <>
        <div className="section-head" style={{ marginTop: 10 }}>{soId ? 'Gộp thêm dòng SO khác cùng khách (1 xe)' : 'Chọn dòng đơn bán (SO)'} {!plan && <span className="small">· tích nhiều dòng, nhiều SO cùng khách = 1 xe đi nhiều đơn</span>}</div>
      <div className="filters">
        <input type="search" autoFocus={!soId} placeholder="Tìm khách hàng, mã hàng, số SO, mã giao, kho…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 240 }} />
        {companies.length > 1 && <Select value={fCo} onChange={(e) => setFCo(e.target.value)}>
          <option value="">Mọi công ty xuất</option>{companies.map((c) => <option key={c} value={c}>{c}</option>)}</Select>}
        <span className="small">{shown.length} dòng</span>
      </div>
      <div className="table-wrap plan-pick" style={{ maxHeight: 340, overflow: 'auto' }}>
        <table>
          <thead><tr><th></th><th>Đơn bán</th><th>Ngày đơn</th><th>Công ty</th><th>Khách hàng</th><th>Mã hàng</th><th>Kiện/Xá</th><th>Kho</th><th>Ngày giao</th><th>Mã giao</th>
            {priceField && <th className="num">{priceField.label}</th>}<th className="num">SO còn (kg)</th><th className="num">Đã có dự kiến</th><th className="num">Còn lập được</th><th>Sale</th></tr></thead>
          <tbody>
            {shown.slice(0, LIMIT).map((r) => {
              const on = !!sel[r.key];
              const bad = !on && clash(r);
              return (
                <tr key={r.key} className={on ? 'row-on' : ''} style={{ cursor: bad ? 'not-allowed' : 'pointer', opacity: bad ? 0.45 : 1 }}
                  title={bad ? `Khác khách hàng / công ty xuất với dòng đã chọn (${anchor.partyCode}${anchor.company ? `, ${anchor.company}` : ''}): không gộp chung xe` : ''}
                  onClick={() => !bad && (r.free > 0.001 || on) && toggle(r)}>
                  <td><input type="checkbox" checked={on} disabled={bad || (!on && r.free <= 0.001)} readOnly /></td>
                  <td className="mono">{r.o.id}{r.o.refNo && <div className="small">{r.o.refNo}</div>}</td>
                  <td>{fmtDate(r.o.date)}</td>
                  <td>{r.o.company || ''}</td>
                  <td>{r.o.partyCode}<div className="small">{r.o.partyName}</div></td>
                  <td><b>{r.l.item}</b><div className="small">{r.l.itemName}</div></td>
                  <td>{r.l.packing || ''}</td>
                  <td>{r.wh || <span className="small">chưa chọn</span>}</td>
                  <td>{fmtDate(r.due)}</td>
                  <td>{r.ship}</td>
                  {priceField && <td className="num">{money(r)}</td>}
                  <td className="num">{kg(r.left)}</td>
                  <td className="num">{r.inPlans ? kg(r.inPlans) : ''}</td>
                  <td className="num"><b>{kg(r.free)}</b></td>
                  <td className="small">{r.o.salesName || r.o.sales || ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <Empty text={q ? 'Không có dòng đơn nào khớp' : 'Không có đơn bán nào còn hàng phải giao'} />}
        {shown.length > LIMIT && <p className="small">Đang hiện {LIMIT}/{shown.length} dòng: gõ thêm từ khóa để lọc.</p>}
      </div>
      </>}
      <ErrorBox error={err} />
      <div className="actions" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : confirmMode ? '✔ Xác nhận DO' : saleMode ? (nOrders > 1 ? `Lưu dự kiến xuất (${nOrders} đơn, 1 xe)` : 'Lưu dự kiến xuất') : nOrders > 1 ? `Lưu DO (${nOrders} đơn, 1 xe)` : 'Lưu DO'}</button>
        <button className="btn" onClick={onClose}>Đóng</button>
      </div>
      {stockRow && sel[stockRow.key] && (
        <ItemStockModal item={stockRow.l.item} itemName={stockRow.l.itemName || ''} whCode={sel[stockRow.key].wh || ''} warehouses={warehouses} company={stockRow.o.company}
          pickRows={false} pickLabel="Chọn làm kho xuất" curLabel="Đang chọn" need={Number(sel[stockRow.key].qty) || 0}
          note={<>{stockRow.o.id} · dòng {stockRow.l.no}: bấm vào dòng kho (hoặc nút <b>Chọn làm kho xuất</b>) để chọn làm kho xuất của DO; bấm ▸ để xem chi tiết lot, vị trí, tình trạng.</>}
          onClose={() => setStockRow(null)} onPick={(c) => { setOne(stockRow.key, { wh: c }); setStockRow(null); }} />
      )}
    </Modal>
  );
}
