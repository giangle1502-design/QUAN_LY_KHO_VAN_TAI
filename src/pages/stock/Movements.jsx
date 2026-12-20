import PrintBtn, { PrintLegend } from '../../components/PrintBtn';
import WhBadge from '../../components/WhBadge';
import DatePresets, { thisMonth } from '../../components/DatePresets';
import { vehicleFill } from '../../lib/plates';
import CompanyBadge from '../../components/CompanyBadge';
import { HandlingView } from '../../components/Handling';
import { locWh, printsLabels, sendsRequest, whFullName } from '../../lib/whGroups';
import { needsPalletType } from '../../lib/pallets';
import { crossLines } from '../../lib/legalTransfer';
import { useEffect, useMemo, useState } from 'react';
import { ScopeFilters, useOpScope } from '../../components/ScopeFilter';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, deleteField, doc, getDocs, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { MOVE_TYPES, cancelMovement } from '../../lib/stock';
import { revertMovementFromOrderPlans, revertMovementFromPlan } from '../../lib/shipPlans';
import { MVT, MVT_GROUPS, moveCodes, signedTotal, stepOf, wasPosted } from '../../lib/moveCodes';
import { fmtTime } from '../../lib/trips';
import { exportSheets } from '../../lib/excel';
import { shownColsSheet } from '../../components/TableTools';
import { fmtDate, fmtInt, fmtNum, normPlate } from '../../lib/utils';
import { Empty, ErrorBox, Modal, RowOpen } from '../../components/ui';
import { ColumnPicker, WithAdd } from '../../components/FormTools';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { usePref } from '../../lib/prefs';
import EditSlip, { canEditSlip } from '../../components/EditSlip';
import { ExtraView } from '../../components/ExtraFields';
import { MV_FORM } from '../../catalogs';
import Select from '../../components/Select';
import { COST_SRC, useStockCost } from '../../lib/stockCost';
import { carrierCodeOf } from '../../lib/carrierCode';

// Số lượng có dấu (nhập +, xuất −); chuyển vị trí / đổi tình trạng không đổi tổng tồn → hiện ± số lượng
const qtyCell = (m, k, cancel) => {
  const v = signedTotal(m, k, cancel);
  // Phiếu chưa ghi tồn (chờ nhận / chờ giải chấp / hủy trước khi ghi): số lượng nhạt, chưa tính vào tồn
  const live = cancel || m.status === 'posted' || (m.status === 'cancelled' && wasPosted(m));
  if (Math.abs(v) < 1e-9) {
    const raw = (m.lines || []).reduce((a, l) => a + Math.abs(Number(l[k]) || 0), 0);
    return raw ? <span className="small">± {fmtNum(raw)}</span> : '';
  }
  const txt = `${v > 0 ? '+' : '−'}${fmtNum(Math.abs(v))}`;
  return live ? <b style={{ color: v > 0 ? 'var(--green)' : 'var(--red)' }}>{txt}</b> : <span className="small" title="Chưa ghi vào tồn kho">({txt})</span>;
};
const mvtText = (m, cancel) => moveCodes(m, cancel).join('/');
const STEP_FILTERS = [['', 'Mọi tình trạng'], ['doing', 'Đang làm (chưa hoàn thành)'], ['done', 'Hoàn thành'], ['cancelled', 'Đã hủy'], ['palletType', '⚠ Chưa chọn loại pallet']];

// Gộp các phiếu xuất đã lập riêng (cùng khách, cùng kho / kho chung) thành 1 phiếu gộp: in chung 1 phiếu soạn, 1 phiếu giao.
// Không đổi tồn, không đổi đơn: chỉ ghi chung mã gộp (groupId) như phiếu xuất 1 xe nhiều đơn
const canGroupOut = (m) => m.type === 'out' && m.status !== 'cancelled';
// Tick để in ở thanh trên (LE 20/12/2026: cột nút in nằm cuối bảng phải kéo ngang)
const canPick = (m) => m.status !== 'cancelled' && ['in', 'out'].includes(m.type);
// Nút in của 1 phiếu (cột đầu bảng + thanh phiếu đã chọn). full = thêm Phiếu đề nghị kho ngoài
function printBtns(m, full = false) {
  if (m.status === 'cancelled') return null;
  if (m.status === 'pending') return <Link className="btn sm" to={`/kho/nhan-hang/${m.id}`}>📥 Nhận hàng</Link>;
  const req = (full || sendsRequest(m.warehouse)) && ['in', 'out'].includes(m.type)
    ? <> <Link className="btn sm" to={`/kho/phieu/${m.id}/de-nghi`} target="_blank" title="Phiếu đề nghị cho kho thuê ngoài (Sotrans, Linh Phát…)">📨 Đề nghị</Link></> : null;
  if (m.type === 'out') return <><PrintBtn m={m} kind="soan">📋 Soạn hàng</PrintBtn> <PrintBtn m={m} kind="px">🖨 Phiếu xuất</PrintBtn>{req}</>;
  if (m.type === 'in') return <>{printsLabels(m.warehouse) ? <PrintBtn m={m} kind="nhan">🏷️ In nhãn</PrintBtn> : <Link className="btn sm" to={`/kho/phieu/${m.id}/in`} target="_blank">🖨 Phiếu nhập</Link>}{req}</>;
  return null;
}
async function groupOutSlips(sel, user) {
  // Phiếu đã thuộc phiếu gộp khác: lấy luôn các phiếu con của gộp đó
  const gids = [...new Set(sel.map((m) => m.groupId).filter(Boolean))];
  const extra = [];
  for (const g of gids) {
    const snap = await getDocs(query(collection(db, 'movements'), where('groupId', '==', g)));
    snap.docs.forEach((d) => { if (!sel.some((m) => m.id === d.id)) extra.push({ ...d.data(), id: d.id }); });
  }
  const all = [...sel, ...extra.filter((m) => m.status !== 'cancelled')]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  const groupId = `GX${Date.now().toString(36).toUpperCase()}`;
  const at = new Date().toISOString();
  const groupOrders = [...new Set(all.map((m) => m.orderId || ''))];
  const groupWarehouses = [...new Set(all.map((m) => m.warehouse))];
  for (const [k, m] of all.entries()) {
    await updateDoc(doc(db, 'movements', m.id), {
      groupId, groupOrders, groupIndex: k, groupWarehouses, groupedManually: true,
      history: [...(m.history || []), { at, by: user.email, byName: user.name, action: `Gộp ${all.length} phiếu xuất (${all.map((x) => x.id).join(', ')}) thành phiếu gộp ${groupId}${m.groupId ? ` (bỏ mã gộp cũ ${m.groupId})` : ''}` }],
      updatedAt: at, updatedBy: user.email,
    });
  }
  return { groupId, ids: all.map((m) => m.id) };
}

// Pháp nhân của phiếu (phiếu nhiều pháp nhân: lấy theo dòng)
const coCodes = (m) => (m.company ? [m.company] : [...new Set((m.lines || []).map((l) => l.company).filter(Boolean))]);

export default function Movements() {
  const { inMyWarehouses, isAdmin, email, name, hasRole } = useApp();
  const [picked, setPicked] = useState(new Set());
  const [grpMsg, setGrpMsg] = useState(null);
  const [grpBusy, setGrpBusy] = useState(false);
  const scope = useOpScope();
  const { wh } = scope;
  const [range, setRange] = useState(thisMonth);
  const [type, setType] = useState('');
  const [fStep, setFStep] = useState('');
  const [sp] = useSearchParams();
  const [showMvt, setShowMvt] = useState(sp.get('mvt') === '1');
  const { co } = scope;
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);

  useEffect(() => {
    const qy = query(collection(db, 'movements'), where('date', '>=', range.from || '0000'), where('date', '<=', range.to || '9999'));
    return onSnapshot(qy, (s) => setRows(s.docs.map((d) => ({ ...d.data(), id: d.id }))), (e) => setError(e.message));
  }, [range.from, range.to]);

  const list = useMemo(() => {
    const f = q.trim().toLowerCase();
    return rows
      .filter((m) => inMyWarehouses(m.warehouse) && scope.inWh(m.warehouse) && (!type || m.type === type) && (!fStep || (fStep === 'palletType' ? needsPalletType(m) : fStep === 'cancelled' ? m.status === 'cancelled' : fStep === 'doing' ? ['pending', 'wait_release'].includes(m.status) : m.status === 'posted')) && (!scope.cos.length || scope.inCo(m.company) || (m.lines || []).some((l) => scope.inCo(l.company))) && (!scope.locs.length || (m.lines || []).some((l) => scope.inLoc(m.warehouse, l.location) || scope.inLoc(m.warehouse, l.toLocation))))
      .filter((m) => !f || [m.id, ...moveCodes(m), ...(m.status === 'cancelled' ? moveCodes(m, true) : []), m.tripId, m.plate, m.driverName, m.carrierName, m.orderId, m.orderRef, m.partyCode, m.partyName, ...(m.lines || []).flatMap((l) => [l.item, l.lot, l.location])].join(' ').toLowerCase().includes(f))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }, [rows, inMyWarehouses, scope, type, q, fStep]);
  // Phiếu đã ghi tồn rồi mới hủy: thêm 1 dòng đảo (mã hủy, số lượng ngược dấu) như SAP
  const view = useMemo(() => list.flatMap((m) => (m.status === 'cancelled' && wasPosted(m) ? [{ m }, { m, rev: true }] : [{ m }])), [list]);
  const current = open && rows.find((m) => m.id === open);
  // Phiếu nhập hàng Kiện đã lưu trước (để in nhãn) mà chưa chọn loại pallet: nhắc cập nhật
  const palTodo = useMemo(() => rows.filter((m) => needsPalletType(m) && inMyWarehouses(m.warehouse)), [rows, inMyWarehouses]);

  const pickedRows = rows.filter((m) => picked.has(m.id));
  const grpErr = pickedRows.length < 2 ? '' : pickedRows.some((m) => !canGroupOut(m)) ? 'Chỉ gộp được phiếu xuất chưa hủy.'
    : new Set(pickedRows.map((m) => m.partyCode || '')).size > 1 ? 'Chỉ gộp phiếu cùng khách hàng.'
      : new Set(pickedRows.map((m) => locWh(m.warehouse))).size > 1 ? 'Chỉ gộp phiếu cùng kho (hoặc cùng kho chung).' : '';
  const togglePick = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const doGroup = async () => {
    if (grpErr || pickedRows.length < 2) return;
    if (!window.confirm(`Gộp ${pickedRows.length} phiếu xuất ${pickedRows.map((m) => m.id).join(', ')} của khách ${pickedRows[0].partyName || pickedRows[0].partyCode} thành 1 phiếu gộp?\nIn chung 1 phiếu soạn hàng, 1 phiếu giao hàng. Tồn kho và đơn hàng không thay đổi.`)) return;
    setGrpBusy(true); setGrpMsg(null);
    try { const r = await groupOutSlips(pickedRows, { email, name }); setGrpMsg(r); setPicked(new Set()); }
    catch (e) { setError(`Chưa gộp được: ${e.message}`); }
    setGrpBusy(false);
  };

  // Cột của danh sách: ẩn / hiện, kéo thả đổi thứ tự (lưu theo từng người dùng)
  const cols = [
    { key: 'id', label: 'Số phiếu', locked: true, cls: 'mono nowrap', render: (m) => m.id, rev: (m) => m.id },
    { key: 'mvt', label: 'MVT', title: 'Mã nghiệp vụ kiểu SAP, bấm ⓘ Bảng mã movetype để xem', cls: 'mono nowrap', tip: (m) => moveCodes(m).map((c) => `${c}: ${MVT[c]?.label}`).join('\n'),
      render: (m) => <b>{mvtText(m)}</b>, rev: (m) => <b title={moveCodes(m, true).map((c) => `${c}: ${MVT[c]?.label}`).join('\n')}>{mvtText(m, true)}</b> },
    { key: 'type', label: 'Loại', cls: 'nowrap', render: (m) => <>{MOVE_TYPES[m.type]?.icon} {MOVE_TYPES[m.type]?.label}</>, rev: (m) => `↩ Hủy ${MOVE_TYPES[m.type]?.label.toLowerCase()}` },
    { key: 'date', label: 'Ngày', cls: 'nowrap', render: (m) => fmtDate(m.date), rev: (m) => fmtDate(String(m.cancelledAt || '').slice(0, 10)) },
    { key: 'step', label: 'Tình trạng', cls: 'nowrap', tip: (m) => stepOf(m).title, rev: () => <span className="badge red">↩ Đảo tồn</span>,
      render: (m) => { const st = stepOf(m); return <span onClick={(e) => e.stopPropagation()}>{m.status === 'pending' ? <Link className={'badge ' + st.tone} to={`/kho/nhan-hang/${m.id}`}>{st.label}</Link>
        : m.status === 'wait_release' ? <Link className={'badge ' + st.tone} to="/kho/giai-chap">{st.label}</Link>
        : <span className={'badge ' + st.tone}>{st.label}</span>}{needsPalletType(m) && <Link className="badge amber" to={`/kho/phieu/${m.id}/in`} target="_blank" title="Hàng Kiện chưa chọn loại pallet (gỗ / nhựa / Kiện) và số pallet: bấm để chọn">⚠ Chọn loại pallet</Link>}</span>; } },
    { key: 'wh', label: 'Kho', sortVal: (m) => m.warehouse || '', excel: (m) => whFullName(m.warehouse), render: (m) => <WhBadge code={m.warehouse} />, rev: (m) => <WhBadge code={m.warehouse} name={false} /> },
    { key: 'company', label: 'Công ty', sortVal: (m) => coCodes(m).join(', '), render: (m) => <CompanyBadge codes={coCodes(m)} />, rev: (m) => <span className="small">{m.cancelReason}</span> },
    { key: 'plate', label: 'Số xe / chuyến', cls: 'mono', render: (m) => (m.plate ? <span className="plate">{m.plate}</span> : m.tripId) },
    { key: 'contNo', label: 'Số cont', hideDefault: true, cls: 'mono', render: (m) => m.contNo || '' },
    { key: 'carrier', label: 'Đơn vị vận tải', render: (m) => <span className="mono" title={m.carrierName || ''}>{carrierCodeOf(m)}</span> },
    { key: 'driver', label: 'Tài xế', render: (m) => m.driverName || '' },
    { key: 'idCard', label: 'CCCD tài xế', hideDefault: true, cls: 'mono', render: (m) => m.idCard || '' },
    { key: 'order', label: 'Đơn', cls: 'mono', render: (m) => <>{m.orderId}{m.groupId && <div className="small" title={`Phiếu gộp ${m.groupId}: 1 xe ${m.type === 'in' ? 'về' : 'đi'} nhiều đơn, mỗi đơn 1 phiếu con, in chung 1 bộ phiếu`}>{m.type === 'in' ? '📦' : '🚚'} gộp {m.groupId}{(m.groupOrders || []).some((x) => x && x !== m.orderId) ? `: ${(m.groupOrders || []).filter((x) => x && x !== m.orderId).join(', ')}` : ''}</div>}</> },
    { key: 'refNo', label: 'Số Ecount / chứng từ', hideDefault: true, render: (m) => m.orderRef || m.refNo || '' },
    { key: 'party', label: 'Khách / NCC', render: (m) => m.partyName || m.partyCode },
    { key: 'items', label: 'Mặt hàng', render: (m) => [...new Set((m.lines || []).map((l) => l.item))].join(', '), rev: (m) => [...new Set((m.lines || []).map((l) => l.item))].join(', ') },
    { key: 'lots', label: 'Lot', hideDefault: true, render: (m) => [...new Set((m.lines || []).map((l) => l.lot).filter(Boolean))].join(', ') },
    { key: 'locs', label: 'Vị trí', hideDefault: true, render: (m) => [...new Set((m.lines || []).map((l) => l.location).filter(Boolean))].join(', ') },
    { key: 'bags', label: 'Số bao', num: true, cls: 'num', render: (m) => qtyCell(m, 'bags'), rev: (m) => qtyCell(m, 'bags', true) },
    { key: 'kg', label: 'Kg (±)', title: 'Nhập vào +, xuất đi −', num: true, cls: 'num', render: (m) => qtyCell(m, 'kg'), rev: (m) => qtyCell(m, 'kg', true) },
    { key: 'note', label: 'Ghi chú', hideDefault: true, cls: 'small', render: (m) => m.note || '' },
    { key: 'by', label: 'Người lập', cls: 'small', render: (m) => m.createdByName || m.createdBy, rev: (m) => m.cancelledBy },
  ];
  const [hidden, setHidden] = usePref('slips:MV:hidden', cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref('slips:MV:cols', []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hidden.includes(c.key));
  // Dòng tổng cuối danh sách: theo bộ lọc đang chọn; số đã ghi tồn (kể cả dòng đảo hủy) và số chưa ghi tồn tách riêng
  const totals = useMemo(() => {
    const t = { slips: list.length, cancelled: 0, kg: 0, bags: 0, kgWait: 0, bagsWait: 0 };
    list.forEach((m) => { if (m.status === 'cancelled') t.cancelled += 1; });
    view.forEach(({ m, rev }) => {
      const live = rev || m.status === 'posted' || (m.status === 'cancelled' && wasPosted(m));
      if (m.status === 'cancelled' && !wasPosted(m)) return;
      ['kg', 'bags'].forEach((k) => {
        const v = signedTotal(m, k, !!rev);
        if (live) t[k] += v; else t[k + 'Wait'] += v;
      });
    });
    return t;
  }, [list, view]);
  const totCell = (k) => {
    const v = totals[k]; const w = totals[k + 'Wait'];
    const sgn = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${fmtNum(Math.abs(x))}`;
    return <><b style={{ color: v > 0 ? 'var(--green)' : v < 0 ? 'var(--red)' : undefined }}>{sgn(v)}</b>
      {Math.abs(w) > 1e-9 && <div className="small" title="Phiếu chưa ghi vào tồn kho (chờ nhận / chờ giải chấp)">({sgn(w)} chưa ghi tồn)</div>}</>;
  };
  const [editId, setEditId] = useState(null);
  const editRow = editId && rows.find((m) => m.id === editId);

  // ⬇ Excel: đúng các cột đang hiện, đúng thứ tự cột và bộ lọc trên màn hình (mỗi phiếu 1 dòng)
  const exportShown = () => {
    const out = shownColsSheet(shown, view, (c, { m, rev }) => (c.key === 'kg' || c.key === 'bags' ? signedTotal(m, c.key, !!rev) || ((m.lines || []).reduce((a, l) => a + Math.abs(Number(l[c.key]) || 0), 0))
      : c.key === 'date' ? (rev ? String(m.cancelledAt || '').slice(0, 10) : m.date)
      : rev ? (c.rev ? c.rev(m) : '') : c.sortVal ? c.sortVal(m) : c.render(m)));
    exportSheets(`Phieu_kho_${range.from}_${range.to}`, { 'Phiếu kho': out.length ? out : [{ 'Số phiếu': '' }] });
  };
  // ⬇ Xuất đầy đủ: mỗi dòng hàng của phiếu 1 dòng, đủ mọi thông tin
  const exportExcel = () => {
    const out = [];
    view.forEach(({ m, rev }) => m.lines.forEach((l) => out.push({
      'Số phiếu': m.id, Movetype: mvtText({ ...m, lines: [l] }, rev), 'Diễn giải movetype': moveCodes({ ...m, lines: [l] }, rev).map((c) => MVT[c]?.label).join(', '),
      Loại: MOVE_TYPES[m.type]?.label, 'Ngày': rev ? String(m.cancelledAt || '').slice(0, 10) : m.date, Kho: m.warehouse, 'Công ty': m.company || '', 'Chuyến xe': m.tripId, 'Số xe': m.plate || '', 'Đơn vị vận tải': carrierCodeOf(m), 'Tài xế': m.driverName || '', 'CCCD tài xế': m.idCard || '', 'ĐT tài xế': m.driverPhone || '', 'Đơn SO/PO': m.orderId || '', 'Số Ecount': m.orderRef || '',
      'Mã KH/NCC': m.partyCode, 'Tên KH/NCC': m.partyName, 'Mã hàng': l.item, 'Tên hàng': l.itemName, Lot: l.lot,
      'Vị trí': l.location, 'Đến vị trí': l.toLocation || '', 'Tình trạng': l.goodsStatus, 'Tình trạng mới': l.toStatus || '',
      'Số bao': signedTotal({ ...m, lines: [l] }, 'bags', rev) || Number(l.bags) || 0, Pallet: signedTotal({ ...m, lines: [l] }, 'pallets', rev) || Number(l.pallets) || 0,
      'Kg (+ nhập / − xuất)': signedTotal({ ...m, lines: [l] }, 'kg', rev) || Number(l.kg) || 0, 'Lý do': rev ? m.cancelReason : m.reason,
      'Tình trạng': rev ? 'Dòng hủy (đảo tồn)' : stepOf(m).title,
      'Người lập': m.createdByName || m.createdBy,
    })));
    exportSheets(`Phieu_kho_day_du_${range.from}_${range.to}`, { 'Phiếu kho': out.length ? out : [{ 'Số phiếu': '' }] });
  };

  return (
    <div>
      <div className="page-head"><h1>🧾 Phiếu kho</h1><div className="actions"><button className="btn" onClick={() => setShowMvt(true)}>ⓘ Bảng mã movetype</button><button className="btn" onClick={exportShown} title="Xuất đúng các cột đang hiện, đúng thứ tự cột và bộ lọc trên màn hình">⬇ Xuất Excel</button><button className="btn" onClick={exportExcel} title="Mỗi dòng hàng 1 dòng: mã hàng, lot, vị trí, số lượng, xe, tài xế… đầy đủ">⬇ Xuất đầy đủ</button></div></div>
      <div className="filters">
        <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <span>→</span>
        <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <DatePresets from={range.from} to={range.to} onPick={setRange} />
        <ScopeFilters scope={scope} />
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Tất cả loại phiếu</option>
          {Object.entries(MOVE_TYPES).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
        </Select>
        <Select value={fStep} onChange={(e) => setFStep(e.target.value)}>
          {STEP_FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
        <input type="search" placeholder="Tìm số phiếu, movetype, mã hàng, lot, khách…" value={q} onChange={(e) => setQ(e.target.value)} />
        <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
        {palTodo.length > 0 && fStep !== 'palletType' && <button className="btn" style={{ borderColor: 'var(--amber, #d97706)' }} onClick={() => setFStep('palletType')} title="Phiếu nhập hàng Kiện đã lưu trước để in nhãn, chưa chọn pallet gỗ / nhựa / Kiện và số pallet">⚠ {palTodo.length} phiếu nhập chưa chọn loại pallet</button>}
      </div>
      <ErrorBox error={error} />
      {picked.size > 0 && (
        <div className="hint" style={{ marginBottom: 8 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>Đã chọn <b>{picked.size}</b> phiếu: in ngay ở đây, không cần kéo sang phải</span>
            {isAdmin && <button className="btn primary sm" disabled={!!grpErr || picked.size < 2 || grpBusy} onClick={doGroup}
              title={grpErr || (picked.size < 2 ? 'Chọn thêm phiếu xuất cùng khách, cùng kho để gộp' : '')}>🔗 Gộp {picked.size} phiếu xuất thành 1</button>}
            <button className="btn sm" onClick={() => setPicked(new Set())}>Bỏ chọn</button>
          </div>
          {isAdmin && grpErr && <div className="small" style={{ color: 'var(--red, #c62828)' }}>{grpErr}</div>}
          <table className="compact" style={{ marginTop: 6, width: 'auto' }}><tbody>
            {pickedRows.map((m) => (
              <tr key={m.id}><td className="mono nowrap"><b>{m.id}</b></td><td className="small">{m.partyName || m.partyCode || m.warehouse}</td>
                <td className="nowrap">{printBtns(m, true)}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
      {grpMsg && (
        <div className="ok-box" style={{ marginBottom: 8 }}>🔗 Đã gộp <b className="mono">{grpMsg.ids.join(', ')}</b> thành phiếu gộp <b className="mono">{grpMsg.groupId}</b>. In chung:{' '}
          <Link className="btn primary sm" to={`/kho/phieu/${grpMsg.ids[0]}/soan`} target="_blank">📋 Phiếu soạn hàng gộp</Link>{' '}
          <Link className="btn sm" to={`/kho/phieu/${grpMsg.ids[0]}/in`} target="_blank">🖨 Phiếu giao hàng gộp</Link></div>
      )}
      <div className="table-wrap">
        {!list.length ? <Empty /> : (
          <table>
            <thead><tr><th title="Tích phiếu để in phiếu soạn / phiếu giao hàng ở thanh trên (quản trị: gộp phiếu xuất cùng khách)" style={{ width: 28 }} /><th className="row-act"></th>
              <th className="nowrap"><PrintLegend /></th>
              {shown.map((c) => <th key={c.key} className={(c.num ? 'num ' : '') + 'col-drag'} title={c.title || 'Kéo thả tiêu đề để đổi thứ tự cột'} {...dragHeadProps(c.key, colKeys, setColOrder)}>{c.label}</th>)}</tr></thead>
            <tbody>
              {view.map(({ m, rev }) => {
                if (rev) return (
                  <tr key={m.id + '#rev'} style={{ background: 'var(--red-bg, #fff5f5)' }}>
                    <td /><td className="row-act"><RowOpen edit={false} onClick={() => setOpen(m.id)} /></td><td></td>
                    {shown.map((c) => <td key={c.key} className={c.cls}>{c.rev ? c.rev(m) : ''}</td>)}
                  </tr>
                );
                const canE = canEditSlip(m, { isAdmin, hasRole, inMyWarehouses });
                return (
                <tr key={m.id} style={{ opacity: m.status === 'cancelled' ? 0.6 : 1 }}>
                  <td onClick={(e) => e.stopPropagation()}>{canPick(m) && <input type="checkbox" checked={picked.has(m.id)} onChange={() => togglePick(m.id)} title="Chọn để in ở thanh trên (quản trị: gộp phiếu xuất)" />}</td>
                  <td className="row-act nowrap"><RowOpen edit={false} onClick={() => setOpen(m.id)} />{canE && <RowOpen label="✏" title="Sửa phiếu: mã hàng, lot, vị trí, số lượng…" onClick={() => setEditId(m.id)} />}</td>
                  <td className="nowrap" onClick={(e) => e.stopPropagation()}>{printBtns(m)}</td>
                  {shown.map((c) => <td key={c.key} className={c.cls} title={c.tip ? c.tip(m) : undefined}>{c.render(m)}</td>)}
                </tr>
                );
              })}
            </tbody>
            <tfoot className="sticky-foot"><tr>
              <td colSpan={3} className="nowrap">Tổng</td>
              {shown.map((c, i) => <td key={c.key} className={c.num ? 'num nowrap' : 'nowrap'}>{c.key === 'kg' || c.key === 'bags' ? totCell(c.key)
                : i === 0 ? <>{fmtInt(totals.slips)} phiếu{totals.cancelled ? <span className="small"> ({fmtInt(totals.cancelled)} đã hủy)</span> : null}</> : ''}</td>)}
            </tr></tfoot>
          </table>
        )}
      </div>
      {editRow && <EditSlip m={editRow} onClose={() => setEditId(null)} />}
      {current && <MovementDetail m={current} onClose={() => setOpen(null)} />}
      {showMvt && <MvtTable onClose={() => setShowMvt(false)} />}
    </div>
  );
}

// Bảng tra cứu movetype
export function MvtTable({ onClose }) {
  return (
    <Modal title="Bảng mã movetype (kiểu SAP)" onClose={onClose}>
      <p className="small">Mỗi phiếu kho có 1 mã nghiệp vụ. Hủy phiếu đã ghi tồn tạo thêm 1 dòng mã hủy với số lượng ngược dấu. Số lượng: <b style={{ color: 'var(--green)' }}>+ nhập vào</b>, <b style={{ color: 'var(--red)' }}>− xuất đi</b>; chuyển vị trí, đổi tình trạng không đổi tổng tồn (±).</p>
      <table>
        <thead><tr><th>Nhóm</th><th>Mã</th><th>Nghiệp vụ</th><th>Dấu SL</th></tr></thead>
        <tbody>{MVT_GROUPS.flatMap(([g, cs]) => cs.map((c, i) => (
          <tr key={c}>{!i && <td rowSpan={cs.length}><b>{g}</b></td>}<td className="mono"><b>{c}</b></td><td>{MVT[c].label}</td>
            <td className="num">{MVT[c].sign > 0 ? '+' : MVT[c].sign < 0 ? '−' : '±'}</td></tr>
        )))}</tbody>
      </table>
    </Modal>
  );
}

// Chi tiết phiếu (dùng chung cho Phiếu kho, DO, Danh sách đơn chờ nhập): in, sửa, hủy, thông tin vận tải
export function MovementDetail({ m, onClose }) {
  const { isAdmin, email, name, hasRole, inMyWarehouses } = useApp();
  const [editing, setEditing] = useState(false);
  const canEdit = canEditSlip(m, { isAdmin, hasRole, inMyWarehouses });
  // Phiếu nhập: giá mua từ dòng PO (chỉ người được xem giá mua)
  const sc = useStockCost();
  const showCost = sc.canSee && m.type === 'in';
  const lineCost = (l) => (showCost ? sc.moveLineCost(m, l) : null);
  const costTotal = showCost ? m.lines.reduce((s, l) => s + (lineCost(l)?.price || 0) * (Number(l.kg) || 0), 0) : 0;
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // Phiếu gộp (1 xe nhiều đơn): các phiếu con cùng mã gộp
  const [group, setGroup] = useState([]);
  useEffect(() => {
    if (!m.groupId) { setGroup([]); return undefined; }
    return onSnapshot(query(collection(db, 'movements'), where('groupId', '==', m.groupId)),
      (snap) => setGroup(snap.docs.map((d) => d.data()).sort((a, b) => (Number(a.groupIndex) || 0) - (Number(b.groupIndex) || 0))), () => setGroup([]));
  }, [m.groupId]);
  const cancelOne = async (x) => {
    await cancelMovement(x, reason, { email, name });
    // Phiếu xuất lập từ dự kiến xuất: trả lại số lượng cho dự kiến để lập phiếu khác
    if (x.type === 'out' && x.planId) {
      try { await revertMovementFromPlan(x.planId, x, { email, name }); }
      catch (e2) { setErr(`Đã hủy phiếu ${x.id} nhưng chưa cập nhật được dự kiến xuất ${x.planId}: ${e2.message}`); }
    } else if (x.type === 'out' && x.orderId) {
      try { await revertMovementFromOrderPlans(x.orderId, x, { email, name }); } catch (e2) { setErr(`Đã hủy phiếu ${x.id} nhưng chưa cập nhật được dự kiến xuất của ${x.orderId}: ${e2.message}`); }
    }
  };
  const cancel = async () => {
    setErr(''); setBusy(true);
    try { await cancelOne(m); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  // Hủy cả phiếu gộp: hủy lần lượt mọi phiếu con chưa hủy
  const cancelGroup = async () => {
    const live = group.filter((x) => x.status !== 'cancelled');
    if (!window.confirm(`Hủy cả phiếu gộp ${m.groupId}: ${live.length} phiếu con (${live.map((x) => `${x.id} · ${x.orderId}`).join(', ')})?`)) return;
    setErr(''); setBusy(true);
    const done = [];
    try {
      for (const x of live) { await cancelOne(x); done.push(x.id); }
    } catch (e) { setErr(`${done.length ? `Đã hủy ${done.join(', ')}; ` : ''}lỗi khi hủy phiếu tiếp theo: ${e.message}`); }
    setBusy(false);
  };
  // Phiếu gộp tay ở danh sách Phiếu kho: tách phiếu này ra (còn 1 phiếu thì bỏ luôn mã gộp của phiếu đó)
  const ungroup = async () => {
    if (!window.confirm(`Tách phiếu ${m.id} khỏi phiếu gộp ${m.groupId}? Tồn kho và đơn hàng không thay đổi.`)) return;
    setErr(''); setBusy(true);
    try {
      const at = new Date().toISOString();
      const rest = group.filter((x) => x.id !== m.id && x.status !== 'cancelled');
      const clear = (x, action) => updateDoc(doc(db, 'movements', x.id), { groupId: deleteField(), groupOrders: deleteField(), groupIndex: deleteField(), groupWarehouses: deleteField(), groupedManually: deleteField(),
        history: [...(x.history || []), { at, by: email, byName: name, action }], updatedAt: at, updatedBy: email });
      await clear(m, `Tách khỏi phiếu gộp ${m.groupId}`);
      if (rest.length === 1) await clear(rest[0], `Bỏ phiếu gộp ${m.groupId} (chỉ còn 1 phiếu)`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`${MOVE_TYPES[m.type]?.label} ${m.id}`} onClose={onClose} wide>
      <p>Movetype <b className="mono">{moveCodes(m).join('/')}</b> ({moveCodes(m).map((c) => MVT[c]?.label).join(', ')})
        {m.status === 'cancelled' && wasPosted(m) && <> · hủy: <b className="mono">{moveCodes(m, true).join('/')}</b></>}
        {' · '}<span className={'badge ' + stepOf(m).tone}>{stepOf(m).label}</span></p>
      <p>
        Ngày {fmtDate(m.date)} · Kho {m.warehouse}{m.tripId ? ` · Chuyến ${m.tripId}` : ''}{m.orderId ? ` · Đơn ${m.orderId}${m.orderRef ? ` (${m.orderRef})` : ''}` : ''}
        {m.partyCode || m.partyName ? ` · ${m.partyCode} ${m.partyName}` : ''}{m.shipCode ? ` · giao ${m.shipCode}` : ''}
        {m.reason ? ` · Lý do: ${m.reason}` : ''}
      </p>
      {m.note && <p className="small">Ghi chú: {m.note}</p>}
      {m.groupId && group.length > 1 && (
        <div className="hint" style={{ marginBottom: 8 }}>{m.type === 'in' ? '📦' : '🚚'} Thuộc <b>phiếu gộp {m.groupId}</b> (1 xe {group.length} đơn, mỗi đơn 1 phiếu con, in chung 1 bộ):{' '}
          {group.map((x) => <span key={x.id} className={'badge ' + (x.status === 'cancelled' ? 'red' : x.id === m.id ? 'blue' : '')} style={{ marginRight: 4 }}>{x.id} · {x.orderId}{x.status === 'cancelled' ? ' (đã hủy)' : ''}</span>)}
          {m.type === 'out' ? <PrintBtn m={m} kind="px">🖨 In cả phiếu gộp</PrintBtn> : <Link className="btn sm" to={`/kho/phieu/${m.id}/in`} target="_blank">🖨 In cả phiếu gộp</Link>}
          {m.type === 'out' && <> <PrintBtn m={m} kind="soan">📋 Phiếu soạn hàng gộp</PrintBtn></>}
          {isAdmin && m.groupedManually && <> <button type="button" className="btn sm" disabled={busy} onClick={ungroup} title="Gộp nhầm: tách phiếu này ra in riêng">✂ Tách khỏi phiếu gộp</button></>}</div>
      )}
      <ExtraView formKey={MV_FORM[m.type]} rec={m} />
      <p>{m.type === 'out' ? <PrintBtn m={m} kind="px">🖨 In phiếu xuất kho</PrintBtn> : <Link className="btn sm" to={`/kho/phieu/${m.id}/in`} target="_blank">🖨 In phiếu</Link>}
        {['in', 'out'].includes(m.type) && m.status !== 'cancelled' && <> <Link className={`btn sm${sendsRequest(m.warehouse) ? ' primary' : ''}`} to={`/kho/phieu/${m.id}/de-nghi`} target="_blank"
          title="Kho thuê ngoài (Sotrans, Linh Phát…): phiếu đề nghị theo từng pháp nhân, copy hình gửi Zalo cho kho">📨 {m.type === 'out' ? 'Phiếu đề nghị xuất kho' : 'Đề nghị nhập kho'}</Link></>}
        {m.status === 'pending' && <> <Link className="btn sm primary" to={`/kho/nhan-hang/${m.id}`}>📥 Thủ kho nhận hàng</Link></>}
        {m.type === 'in' && m.status === 'posted' && printsLabels(m.warehouse) && <> <PrintBtn m={m} kind="nhan">🏷️ In nhãn pallet</PrintBtn></>}
        {m.type === 'out' && <> <PrintBtn m={m} kind="soan">📋 Phiếu soạn hàng</PrintBtn></>}
        {m.type === 'out' && !m.toCompany && crossLines(m).length > 0 && <> <Link className="btn sm" to={`/kho/phieu/${m.id}/in?cpn=1`} target="_blank" title="Phiếu chỉ có 2 công ty: pháp nhân chủ tồn bán cho công ty xuất hóa đơn">🔁 Phiếu chuyển pháp nhân</Link></>}
        {(m.type === 'out' || (m.type === 'in' && printsLabels(m.warehouse))) && <> <PrintLegend /></>}
        {canEdit && <> <button type="button" className="btn sm" onClick={() => setEditing(true)} title="Sửa mã hàng, lot, vị trí, số lượng, ngày, ghi chú; tồn kho và đơn SO / PO / STO cập nhật theo">✏️ Sửa phiếu</button></>}</p>
      {editing && <EditSlip m={m} onClose={() => setEditing(false)} />}
      {m.status === 'cancelled' && <div className="error-box">Đã hủy: {m.cancelReason}</div>}
      {['in', 'out'].includes(m.type) && <TransportBox m={m} />}
      {['in', 'out'].includes(m.type) && <HandlingView m={m} />}
      <div className="table-wrap" style={{ marginBottom: 12 }}>
        <table>
          <thead><tr><th>Mã hàng</th><th>Tên hàng</th><th>Lot</th><th>Vị trí</th>{m.type === 'move' && <th>Đến vị trí</th>}<th>Tình trạng</th>
            {m.type === 'status' && <th>Tình trạng mới</th>}<th className="num">Số bao</th><th className="num">Pallet</th><th className="num">Kg</th>
            {showCost && <><th className="num" title="Giá mua trên dòng PO, quy ra VNĐ (đơn USD × tỷ giá)">Giá mua (đ/kg)</th><th className="num">Thành tiền (VNĐ)</th></>}</tr></thead>
          <tbody>
            {m.lines.map((l, i) => (
              <tr key={i}><td>{l.item}</td><td>{l.itemName}</td><td>{l.lot}</td><td>{l.location}</td>{m.type === 'move' && <td>{l.toLocation}</td>}
                <td>{l.goodsStatus}{l.pledgee ? ` (${l.pledgee})` : ''}</td>{m.type === 'status' && <td>{l.toStatus}{l.toPledgee ? ` (${l.toPledgee})` : ''}</td>}
                <td className="num">{fmtNum(l.bags)}</td><td className="num">{fmtNum(l.pallets, 2)}</td><td className="num">{fmtNum(l.kg)}</td>
                {showCost && (() => { const c = lineCost(l); return <><td className="num" title={c ? COST_SRC[c.src] : 'Dòng PO chưa có giá mua'}>{c ? fmtInt(Math.round(c.price)) : ''}</td><td className="num">{c ? fmtInt(Math.round(c.price * (Number(l.kg) || 0))) : ''}</td></>; })()}</tr>
            ))}
          </tbody>
          {showCost && costTotal > 0 && <tfoot><tr><td colSpan={99} className="num"><b>Tổng tiền hàng theo giá mua: {fmtInt(Math.round(costTotal))} đ</b></td></tr></tfoot>}
        </table>
      </div>
      <div className="section-head">Lịch sử</div>
      <table><tbody>{(m.history || []).map((h, i) => <tr key={i}><td className="nowrap">{fmtTime(h.at)}</td><td>{h.action}</td><td className="small">{h.byName || h.by}</td></tr>)}</tbody></table>
      <ErrorBox error={err} />
      {isAdmin && m.status !== 'cancelled' && (
        <div className="form-actions">
          <input placeholder="Lý do hủy phiếu" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn danger" disabled={!reason.trim() || busy} onClick={cancel}>{['pending', 'wait_release'].includes(m.status) ? 'Hủy phiếu' : 'Hủy phiếu (đảo tồn kho)'}{group.length > 1 ? ` ${m.id} (đơn ${m.orderId})` : ''}</button>
          {group.filter((x) => x.status !== 'cancelled').length > 1 && <button className="btn danger" disabled={!reason.trim() || busy} onClick={cancelGroup} title="Hủy mọi phiếu con của phiếu gộp">Hủy cả phiếu gộp {m.groupId} ({group.filter((x) => x.status !== 'cancelled').length} phiếu)</button>}
        </div>
      )}
    </Modal>
  );
}

// Thông tin vận tải của phiếu xuất: không bắt buộc khi lập phiếu, thủ kho / quản trị bổ sung sau
const TRANSPORT = ['plate', 'carrier', 'carrierName', 'idCard', 'driverName', 'driverPhone'];
const IN_TRANSPORT = [...TRANSPORT, 'contNo'];
function TransportBox({ m }) {
  const { hasRole, inMyWarehouses, email, name, isAdmin } = useApp();
  const vehicles = useCollection('vehicles').rows;
  const carriers = useCollection('carriers').rows;
  const drivers = useCollection('drivers').rows;
  const [edit, setEdit] = useState(false);
  const KEYS = m.type === 'in' ? IN_TRANSPORT : TRANSPORT;
  const [h, setH] = useState(() => Object.fromEntries(KEYS.map((k) => [k, m[k] || ''])));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // Phiếu nhập: quản trị sửa (quy tắc Firestore cho thủ kho chỉ mở với phiếu xuất)
  const can = (m.type === 'in' ? isAdmin : hasRole('thu_kho') && inMyWarehouses(m.warehouse)) && m.status !== 'cancelled';
  const missing = !m.plate && !m.driverName && !m.carrierName && !m.carrier && !m.contNo;
  const set = (k, v) => setH((x) => ({ ...x, [k]: v }));
  const pickPlate = (v) => {
    const f = vehicleFill(v, vehicles, drivers, carriers);
    // Xe thuê ngoài có thể trùng số với xe của đơn vị vận tải khác: chỉ điền đơn vị vận tải khi còn trống; tài xế thường chạy của xe tự điền
    setH((x) => ({ ...x, plate: normPlate(v), ...(f && !x.carrier ? { carrier: f.carrier, carrierName: f.carrierName || x.carrierName } : {}), ...(f?.driver || {}) }));
  };
  const pickCarrier = (v) => { const c = carriers.find((x) => x.code === v); setH((x) => ({ ...x, carrier: v, carrierName: c ? c.name : x.carrierName })); };
  const pickDriver = (v) => { const d = drivers.find((x) => x.idCard === v); setH((x) => ({ ...x, idCard: v, ...(d ? { driverName: d.name || '', driverPhone: d.phone || '' } : {}) })); };
  const save = async () => {
    setErr(''); setBusy(true);
    const at = new Date().toISOString();
    try {
      // Phiếu xuất gộp (1 xe nhiều đơn): cùng xe nên cập nhật cho mọi phiếu con
      let list = [m];
      if (m.groupId) {
        const g = await getDocs(query(collection(db, 'movements'), where('groupId', '==', m.groupId))).catch(() => null);
        if (g) list = g.docs.map((d) => d.data()).filter((x) => x.status !== 'cancelled');
        if (!list.some((x) => x.id === m.id)) list.push(m);
      }
      for (const x of list) {
        await updateDoc(doc(db, 'movements', x.id), { ...Object.fromEntries(KEYS.map((k) => [k, String(h[k] || '').trim()])), updatedAt: at, updatedBy: email,
          history: [...(x.history || []), { at, by: email, byName: name, action: `Cập nhật thông tin vận tải${list.length > 1 ? ` (phiếu gộp ${m.groupId})` : ''}` }] });
      }
      setEdit(false);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Bạn không có quyền sửa phiếu của kho này.' : e.message); }
    setBusy(false);
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="section-head"><span className="grow">🚚 Thông tin vận tải</span>
        {can && !edit && <button type="button" className="btn sm" onClick={() => setEdit(true)}>{missing ? '+ Bổ sung' : '✏️ Sửa'} thông tin vận tải</button>}</div>
      {!edit ? (
        <p style={{ margin: 0 }}>{missing ? <span className="small">Chưa có thông tin vận tải.</span>
          : <>{m.contNo ? <>Cont <b>{m.contNo}</b> · </> : null}Số xe <b>{m.plate || '–'}</b> · Đơn vị vận tải {m.carrierName || m.carrier || '–'} · Tài xế {m.driverName || '–'}{m.idCard ? ` · CCCD ${m.idCard}` : ''}{m.driverPhone ? ` · ĐT ${m.driverPhone}` : ''}</>}</p>
      ) : (
        <>
          <div className="form-grid">
            {m.type === 'in' && <label className="field"><span>Số cont</span><input value={h.contNo} onChange={(e) => set('contNo', e.target.value.toUpperCase())} /></label>}
            <label className="field"><span>Số xe</span><WithAdd cat="vehicles" preset={{ plate: h.plate, carrier: h.carrier }} onAdded={(id, r) => pickPlate(r?.plate || id)}><input list="dl-tb-plate" value={h.plate} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" /></WithAdd></label>
            <label className="field"><span>Đơn vị vận tải</span><WithAdd cat="carriers" onAdded={(id, r) => { pickCarrier(id); if (r?.name) set('carrierName', r.name); }}><input list="dl-tb-carrier" value={h.carrier} placeholder="Mã" onChange={(e) => pickCarrier(e.target.value)} /></WithAdd>
              <input value={h.carrierName} placeholder="Tên đơn vị" style={{ marginTop: 4 }} onChange={(e) => set('carrierName', e.target.value)} /></label>
            <label className="field"><span>Tài xế</span><WithAdd cat="drivers" preset={{ idCard: h.idCard, name: h.driverName, phone: h.driverPhone, carrier: h.carrier }} onAdded={(id, r) => { pickDriver(r?.idCard || id); if (r?.name) set('driverName', r.name); if (r?.phone) set('driverPhone', r.phone); }}><input list="dl-tb-driver" value={h.idCard} placeholder="Số CCCD" onChange={(e) => pickDriver(e.target.value)} /></WithAdd>
              <input value={h.driverName} placeholder="Họ tên" style={{ marginTop: 4 }} onChange={(e) => set('driverName', e.target.value)} />
              <input value={h.driverPhone} placeholder="Điện thoại" style={{ marginTop: 4 }} onChange={(e) => set('driverPhone', e.target.value)} /></label>
          </div>
          <ErrorBox error={err} />
          <div className="form-actions"><button type="button" className="btn" onClick={() => setEdit(false)}>Thôi</button><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu thông tin vận tải'}</button></div>
          <datalist id="dl-tb-plate">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.carrier}</option>)}</datalist>
          <datalist id="dl-tb-carrier">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
          <datalist id="dl-tb-driver">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
        </>
      )}
    </div>
  );
}
