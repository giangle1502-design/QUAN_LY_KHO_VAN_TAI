import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { CUSTOMS_LANES, CUSTOMS_ST, carrierConts, recallCustoms, syncCustomsDoc, syncCustomsLane } from '../../lib/customs';
import { whLabel } from '../../lib/whGroups';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtNum, norm, today } from '../../lib/utils';
import { fmtTime } from '../../lib/trips';
import { CloseButton, ErrorBox } from '../../components/ui';
import { CompanyPicker } from '../../components/TripBits';
import Select from '../../components/Select';
import { BulkEirModal, ContShare, CustomsBadge, CustomsFeeModal, EirModal, FileLinks, LaneBadge } from '../../components/CustomsBits';
import { ReportTable, toSheet } from '../reports/Reports';

// ============================================================================
// 🛃 Chờ khai Hải Quan (/khai-hai-quan): danh sách cont kế toán gửi từ Kế hoạch phân bổ (kho Cảng).
// Đơn vị khai HQ (Đơn vị vận tải tick "Khai dịch vụ Hải Quan") chỉ thấy cont gửi cho mình: nhập Mã EIR, lệnh hạ rỗng,
// đính kèm phiếu hạ rỗng; lấy cont khác thì sửa số cont; không lấy được thì báo về kế hoạch.
// Kế toán / quản trị thấy tất cả, thu hồi yêu cầu gửi nhầm, copy thông tin cont gửi tài xế.
// Đơn vị vận tải được chỉ định chở cont (LE 16/12/2026): chỉ xem cont của mình (EIR, PDF lệnh hạ rỗng, nơi / hạn hạ rỗng,
// hạn lưu bãi) và gửi tài xế của mình; không thấy phí tờ khai, không nhập EIR.
// ============================================================================

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const TABS = [['waiting', '⏳ Chờ khai HQ'], ['done', '✅ Đã có EIR'], ['failed', '⚠ Không lấy được'], ['', 'Tất cả']];

// Máy kế toán / quản trị: cont đã có EIR → đổi số cont trên đơn + Shipment, ghi EIR vào Shipment (link tài xế)
export function useCustomsSync(list, enabled, user) {
  const done = useRef(new Set());
  useEffect(() => {
    if (!enabled) return;
    (async () => {
      for (const c of list) {
        // Luồng tờ khai (Xanh / Vàng / Đỏ) đơn vị khai HQ nhập → ghi vào PO (LE 20/12/2026)
        if (c.customsLane && c.laneSynced !== c.customsLane && !done.current.has(`lane:${c.id}:${c.customsLane}`)) {
          done.current.add(`lane:${c.id}:${c.customsLane}`);
          try { await syncCustomsLane(c, user); } catch (e) { console.warn('Đồng bộ luồng tờ khai', c.id, e); }
        }
        if (c.status !== 'done' || c.synced || done.current.has(c.id)) continue;
        done.current.add(c.id);
        try { await syncCustomsDoc(c, user); } catch (e) { console.warn('Đồng bộ khai HQ', c.id, e); }
      }
    })();
  }, [list, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
}

export default function Customs() {
  const { isAdmin, hasRole, role, myCarrier, carrierDoc, email, name } = useApp();
  const user = { email, name };
  const office = isAdmin || hasRole('ke_toan', 'kinh_doanh');
  const agentMode = role === 'van_tai' && carrierDoc?.customsService === true;
  // Mọi đơn vị vận tải: thấy cont cần EIR mình được chỉ định chở
  const carrierMode = !office && role === 'van_tai' && !!myCarrier;
  const carrierOnly = carrierMode && !agentMode;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? (carrierOnly ? 'done' : 'waiting');
  const { rows: all, error } = useCollection(office || carrierMode ? 'customsConts' : '');
  const allocs = useCollection(office || carrierMode ? 'allocations' : '').rows;
  const [myTrips, setMyTrips] = useState([]);
  const [myOrders, setMyOrders] = useState([]);
  useEffect(() => (carrierMode ? onSnapshot(query(collection(db, 'trips'), where('carrier', '==', myCarrier)),
    (s) => setMyTrips(s.docs.map((d) => ({ ...d.data(), id: d.id }))), () => setMyTrips([])) : undefined), [carrierMode, myCarrier]);
  useEffect(() => (carrierMode ? onSnapshot(query(collection(db, 'orders'), where('carriers', 'array-contains', myCarrier)),
    (s) => setMyOrders(s.docs.map((d) => d.data())), () => setMyOrders([])) : undefined), [carrierMode, myCarrier]);
  const allocMap = useMemo(() => new Map(allocs.map((a) => [a._id, a])), [allocs]);
  const carriers = useCollection('carriers').rows;
  const [co, setCo] = useState('');
  const [agentF, setAgentF] = useState('');
  const [q, setQ] = useState(params.get('q') || '');
  const [modal, setModal] = useState(null);
  const [bulk, setBulk] = useState(null); // nhập EIR nhiều cont 1 lần
  const [feeC, setFeeC] = useState(null); // 💵 phí tờ khai
  const [pick, setPick] = useState(() => new Set());
  const [err, setErr] = useState('');
  useCustomsSync(all, office && (isAdmin || hasRole('ke_toan')), user);

  const mine = useMemo(() => {
    if (office) return all;
    const ids = new Set(carrierConts(all, myCarrier, { allocMap, trips: myTrips, orders: myOrders }).map((c) => c.id));
    return all.filter((c) => (agentMode && c.agent === myCarrier) || ids.has(c.id));
  }, [all, agentMode, office, myCarrier, allocMap, myTrips, myOrders]);
  // Số xe chuyến của đơn vị chở cont này (điều phối copy gửi tài xế qua Zalo: có luôn số xe)
  const plateOf = (c) => {
    if (!carrierMode) return '';
    const ids = new Set(c.allocIds || []);
    const k = String(c.contNo || '').toUpperCase();
    const t = myTrips.find((x) => x.status !== 'cancelled' && x.plate && ([...(x.allocIds || []), ...(x.lines || []).map((l) => l.allocId)].some((id) => ids.has(id))
      || (k && String([x.contNo, ...(x.lines || []).map((l) => l.contNo)].join(',')).toUpperCase().split(/[,;\n]+/).map((y) => y.trim()).includes(k))));
    return t?.plate || '';
  };
  // Phí tờ khai chỉ đơn vị khai HQ của cont + văn phòng thấy
  const seesFee = (c) => office || (agentMode && c.agent === myCarrier);
  const count = (st) => mine.filter((c) => (st ? c.status === st : c.status !== 'recalled')).length;
  const rows = useMemo(() => {
    const f = norm(q);
    return mine.filter((c) => (tab ? c.status === tab : true) && (!co || c.company === co) && (!agentF || c.agent === agentF))
      .map((c) => {
        const kg = (c.lines || []).reduce((s, l) => s + n(l.qtyKg), 0);
        return {
          ...c, _k: c.id, kg, items: [...new Set((c.lines || []).map((l) => l.item))].join(', '),
          itemsQty: (c.lines || []).map((l) => `${l.item} ${fmtNum(n(l.qtyKg), 0)}`).join(', '),
          bct: (c.bcts || []).join(', '), po: (c.poIds || []).join(', '), tk: (c.customsNos || []).join(', '),
          orders: [...new Set((c.lines || []).map((l) => l.orderId).filter(Boolean))].join(', '),
          from: whLabel(c.fromWarehouse) + (c.fromLocation ? ` · ${c.fromLocation}` : ''),
          stLabel: CUSTOMS_ST[c.status]?.label || c.status, changed: c.contNoSent && c.contNo !== c.contNoSent ? c.contNoSent : '',
          sentDay: String(c.sentAt || '').slice(0, 10), filesN: (c.files || []).length,
          laneLabel: seesFee(c) ? CUSTOMS_LANES[c.customsLane]?.label || '' : '', fee: seesFee(c) ? c.customsFee ?? null : null,
          customsLane: seesFee(c) ? c.customsLane : '', customsFeeNote: seesFee(c) ? c.customsFeeNote : '',
          flowLabel: c.flow === 'self' ? 'Luồng 2 · Admin tự nhập' : 'Luồng 1 · Đơn vị khai HQ',
        };
      })
      .filter((r) => !f || norm([r.contNo, r.contNoSent, r.eir, r.bct, r.po, r.tk, r.items, r.agent, r.dest, r.from, r.orders, r.supplier, r.emptyReturn, r.invName, r.invTax].join(' ')).includes(f))
      .sort((a, b) => String(a.demurrageDate || '9999').localeCompare(String(b.demurrageDate || '9999')) || String(b.sentAt).localeCompare(String(a.sentAt)));
  }, [mine, tab, co, agentF, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const recall = async (c) => {
    if (!window.confirm(`Thu hồi yêu cầu khai HQ cont ${c.contNo || ''}? Đơn vị khai HQ sẽ không thấy cont này nữa.`)) return;
    setErr('');
    try { await recallCustoms(c, user); } catch (e) { setErr(e.message); }
  };
  // Luồng 2 (bên bán gửi EIR): quản trị / kế toán tự nhập EIR
  const canAgent = (c) => (agentMode && c.agent === myCarrier) || isAdmin || (c.flow === 'self' && office);
  // Cont chờ khai cùng PO (Bộ CT) + cùng đơn vị khai HQ: nhập EIR cả PO 1 lần
  const samePo = (r) => mine.filter((c) => c.status === 'waiting' && c.agent === r.agent && (c.bcts || c.poIds || []).some((b) => (r.bcts || r.poIds || []).includes(b)));
  const togglePick = (id) => setPick((s0) => { const x = new Set(s0); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const picked = mine.filter((c) => pick.has(c.id) && c.status === 'waiting' && canAgent(c));
  const ALL_COLS = [
    { key: 'pick', label: '☑ Chọn', excel: () => '', render: (r) => (r.status === 'waiting' && canAgent(r) ? <input type="checkbox" checked={pick.has(r.id)} onChange={() => togglePick(r.id)} title="Chọn để nhập EIR nhiều cont 1 lần" /> : null) },
    { key: 'stLabel', label: 'Tình trạng', nowrap: true, render: (r) => <CustomsBadge st={r.status} /> },
    { key: 'act', label: 'Thao tác', excel: () => '', render: (r) => (
      <span className="actions nowrap">
        {canAgent(r) && r.status === 'waiting' && <button className="btn sm primary" onClick={() => setModal({ c: r, mode: 'eir' })}>🧾 Nhập EIR</button>}
        {canAgent(r) && r.status === 'waiting' && samePo(r).length > 1 && <button className="btn sm" title="Các cont cùng PO, cùng điểm hạ rỗng: 1 file PDF lệnh hạ rỗng cho tất cả" onClick={() => setBulk(samePo(r))}>🧾 Cả PO ({samePo(r).length} cont)</button>}
        {canAgent(r) && r.status === 'waiting' && <button className="btn sm danger" onClick={() => setModal({ c: r, mode: 'fail' })}>✖ Không lấy được</button>}
        {canAgent(r) && r.status === 'done' && <button className="btn sm" onClick={() => setModal({ c: r, mode: 'eir' })}>✎ Sửa EIR</button>}
        {(canAgent(r) || office) && r.status !== 'recalled' && r.flow !== 'self' && <button className={'btn sm' + (r.fee == null ? '' : ' ghost')} title="Luồng tờ khai (Xanh / Vàng / Đỏ, tự ghi vào PO) + phí khai tờ khai" onClick={() => setFeeC(r)}>🚦 {r.fee == null && !r.customsLane ? 'Luồng / phí tờ khai' : 'Sửa luồng / phí'}</button>}
        {r.status === 'done' && <ContShare c={r} plate={plateOf(r)} carrier={carrierMode && r.agent !== myCarrier ? myCarrier : r.carrier} />}
        {office && r.status === 'waiting' && <button className="btn sm ghost" onClick={() => recall(r)}>↩ Thu hồi</button>}
      </span>) },
    { key: 'contNo', label: 'Số cont', nowrap: true, render: (r) => <><b className="mono cont-no">{r.contNo || '–'}</b>{r.contType ? <div className="small">{r.contType}</div> : null}
      {r.changed ? <div className="small" style={{ color: 'var(--amber)' }}>gửi: {r.changed}</div> : null}</> },
    { key: 'eir', label: 'Mã EIR', nowrap: true, render: (r) => (r.eir ? <b className="mono">{r.eir}</b> : '') },
    { key: 'filesN', label: 'Lệnh hạ rỗng (PDF)', render: (r) => <><FileLinks c={r} small />{r.emptyDeadline ? <div className="small">hạn {fmtDate(r.emptyDeadline)}</div> : null}</>, excel: (r) => (r.filesN ? `${r.filesN} file` : '') },
    { key: 'emptyReturn', label: 'Nơi hạ rỗng', hideDefault: true },
    { key: 'emptyDeadline', label: 'Hạn hạ rỗng', date: true, hideDefault: true },
    { key: 'bct', label: 'Số PO (Bộ CT)', nowrap: true },
    { key: 'po', label: 'Mã PO hệ thống', hideDefault: true },
    { key: 'tk', label: 'Số tờ khai' },
    { key: 'laneLabel', label: 'Luồng khai', nowrap: true, render: (r) => <LaneBadge lane={r.customsLane} /> },
    { key: 'fee', label: 'Phí khai (đ)', num: true, sum: true },
    { key: 'customsFeeNote', label: 'Ghi chú phí khai', hideDefault: true },
    { key: 'items', label: 'Mã hàng' },
    { key: 'itemsQty', label: 'Mã hàng + SL (kg)', hideDefault: true },
    { key: 'kg', label: 'SL theo cont (kg)', num: true, sum: true },
    { key: 'company', label: 'Pháp nhân', nowrap: true },
    { key: 'supplier', label: 'Nhà cung cấp', hideDefault: true },
    { key: 'from', label: 'Lấy cont tại' },
    { key: 'dest', label: 'Giao đến' },
    { key: 'demurrageDate', label: 'Hạn lưu bãi', date: true, nowrap: true },
    { key: 'detentionDate', label: 'Hạn lưu cont', date: true, nowrap: true, hideDefault: true },
    { key: 'flowLabel', label: 'Luồng lấy EIR', nowrap: true, render: (r) => (r.flow === 'self' ? <span className="badge amber" title="Hàng mua lại: bên bán khai HQ, gửi EIR; Admin tự nhập">Luồng 2 · Tự nhập</span> : <span className="badge">Luồng 1 · Khai HQ</span>) },
    { key: 'invName', label: 'Đơn vị xuất HĐ hạ rỗng' },
    { key: 'invTax', label: 'MST xuất HĐ hạ rỗng', nowrap: true },
    { key: 'agent', label: 'Đơn vị khai HQ', nowrap: true, render: (r) => <span title={r.agentName}>{r.agent || r.agentName}</span>, excel: (r) => r.agent || r.agentName },
    { key: 'carrier', label: 'Nhà vận chuyển', nowrap: true },
    { key: 'orders', label: 'Số đơn (SO / STO)', hideDefault: true },
    { key: 'note', label: 'Ghi chú kế toán' },
    { key: 'agentNote', label: 'Ghi chú khai HQ', hideDefault: true },
    { key: 'failReason', label: 'Lý do không lấy được', hideDefault: true },
    { key: 'sentAt', label: 'Ngày gửi', nowrap: true, render: (r) => fmtTime(r.sentAt), excel: (r) => fmtTime(r.sentAt), sortVal: (r) => r.sentAt || '' },
    { key: 'sentByName', label: 'Người gửi', hideDefault: true },
    { key: 'doneAt', label: 'Ngày có EIR', nowrap: true, hideDefault: true, render: (r) => fmtTime(r.doneAt), excel: (r) => fmtTime(r.doneAt), sortVal: (r) => r.doneAt || '' },
  ];
  // Đơn vị vận tải (không khai HQ): chỉ xem, không có cột chọn / phí khai; nơi + hạn hạ rỗng hiện sẵn
  const HIDE_CARRIER = ['pick', 'laneLabel', 'fee', 'customsFeeNote', 'sentByName'];
  const COLS = carrierOnly ? ALL_COLS.filter((c) => !HIDE_CARRIER.includes(c.key)).map((c) => (['emptyReturn', 'emptyDeadline'].includes(c.key) ? { ...c, hideDefault: false } : c)) : ALL_COLS;
  const agents = carriers.filter((c) => c.customsService === true);
  if (!office && !carrierMode) return <div className="card">Chỉ kế toán, quản trị và đơn vị vận tải dùng mục này.</div>;
  return (
    <div>
      <div className="page-head">
        <h1>{carrierOnly ? '🛃 EIR cont được giao' : '🛃 Khai Hải Quan – lấy EIR'}</h1>
        <div className="actions">
          <button className="btn" onClick={() => exportSheets(`Khai_HQ_${today()}`, { 'Khai HQ': toSheet(COLS, rows) })}>⬇ Excel</button>
          <CloseButton />
        </div>
      </div>
      {carrierMode && <p className="hint"><b>Cont bạn được giao chở</b> (kế hoạch phân bổ, đơn SO / STO hoặc chuyến của đơn vị): khi đã có EIR, bấm <b>📋 Copy thông tin cont</b> / <b>⬇ Tải PDF</b> (máy tính) hoặc <b>📤 Gửi tài xế</b> (điện thoại) để gửi Mã EIR + lệnh hạ rỗng cho tài xế qua Zalo. Thông tin chỉ xem, không sửa được.</p>}
      {!carrierOnly && <p className="hint">Chỉ cont hàng ở <b>kho Cảng</b> (kế toán gửi từ Kế hoạch phân bổ). Lấy đúng cont: bấm <b>🧾 Nhập EIR</b>, nhập Mã EIR và đính kèm <b>file PDF Lệnh hạ rỗng</b>. Lấy cont khác: chọn <b>Lấy cont khác</b> và sửa số cont. Không lấy được: bấm <b>✖ Không lấy được</b>, cont quay về kế hoạch phân bổ.</p>}
      <div className="seg wrap" style={{ marginBottom: 8 }}>
        {TABS.map(([k, l]) => <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setParams(k ? { tab: k } : { tab: '' })}>{l} ({count(k)})</button>)}
      </div>
      <div className="filters">
        {office && <CompanyPicker value={co} onChange={setCo} />}
        {office && <Select value={agentF} onChange={(e) => setAgentF(e.target.value)}><option value="">Mọi đơn vị khai HQ</option>{agents.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}</Select>}
        {picked.length > 0 && <button className="btn primary" onClick={() => setBulk(picked)}>🧾 Nhập EIR {picked.length} cont đã chọn</button>}
        <input type="search" style={{ flex: 1, minWidth: 260 }} placeholder="🔎 Số cont, Mã EIR, Số PO (Bộ CT), tờ khai, mã hàng, nơi giao…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ErrorBox error={error || err} />
      <ReportTable id={carrierOnly ? 'khai-hq-vt' : 'khai-hq'} cols={COLS} rows={rows} defaultSort={[]} empty={carrierOnly ? 'Chưa có cont cần EIR nào được giao cho đơn vị của bạn.' : tab === 'waiting' ? 'Không có cont nào chờ khai Hải Quan.' : 'Không có dữ liệu.'} />
      {bulk && <BulkEirModal list={bulk} onClose={(ok) => { setBulk(null); if (ok) setPick(new Set()); }} />}
      {feeC && <CustomsFeeModal c={feeC} onClose={() => setFeeC(null)} />}
      {modal && <EirModal c={modal.c} mode={modal.mode} allocMap={allocMap} onClose={() => setModal(null)} />}
    </div>
  );
}
