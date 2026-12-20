import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection, useOrders } from '../../lib/hooks';
import { useMovesRange } from '../../lib/slips';
import { INV_START_DEFAULT, cancelReissueSlip, createReissueSlip, mergeInvoiceLines, oldFirst, pendingKg, splitInvoiceLine, syncInvoiceLines, updateInvoiceLine } from '../../lib/invoiceLines';
import { useOrderMoney } from '../../lib/orderMoney';
import { useOrderSecrets, viewOrder } from '../../lib/orderSecrets';
import { inclRateOf, isVatField } from '../../lib/vat';
import { exportSheets } from '../../lib/excel';
import { usePref } from '../../lib/prefs';
import { fmtDate, fmtNum, norm, today } from '../../lib/utils';
import { CloseButton, ErrorBox, Modal } from '../../components/ui';
import Select from '../../components/Select';
import { WithAdd } from '../../components/FormTools';
import { ReportTable, toSheet } from '../reports/Reports';

// ============================================================================
// 🧾 Danh sách hàng hóa cần xử lý (/hang-can-xu-ly, LE 20/12/2026) – tab độc lập kiểu "sổ ghi chú":
//  - Lấy từ chi tiết phiếu xuất giao khách (trừ STO), mỗi dòng PX = 1 dòng.
//  - Quản trị tách dòng (tổng không đổi). Ghi chú trống = xuất HĐ, X = chờ xử lý (SL chưa xử lý).
//  - Tick dòng X → 📄 Lập phiếu xuất kho mới cho khách mới (phiếu chứng từ, không trừ tồn) + 🖨 in phiếu giao hàng.
//  - Kế toán nhập Số hóa đơn. Giá bán (đã gồm VAT) lấy từ SO lúc xem → tính ngược giá chưa VAT + tiền VAT.
// ============================================================================

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r0 = (x) => Math.round(x);

export default function InvoiceLines() {
  const { user, isAdmin, hasRole } = useApp();
  const canEdit = isAdmin || hasRole('ke_toan');
  const [from, setFrom] = usePref('inv-lines-from', INV_START_DEFAULT);
  const [co, setCo] = useState('');
  const [mark, setMark] = useState('');
  const [noInv, setNoInv] = useState(false);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState('');
  const [sel, setSel] = useState(() => new Set());
  const [splitRow, setSplitRow] = useState(null);
  const [reRows, setReRows] = useState(null);
  const [tab, setTab] = useState('list');
  const [invRows, setInvRows] = useState(null);

  // Dòng đã có trong danh sách
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!canEdit) return undefined;
    setLoaded(false);
    return onSnapshot(query(collection(db, 'invoiceLines'), where('date', '>=', from || '0000')),
      (s) => { setRows(s.docs.map((d) => ({ ...d.data(), id: d.id }))); setLoaded(true); }, setErr);
  }, [from, canEdit]);

  // Phiếu xuất trong khoảng ngày → tạo dòng còn thiếu (mỗi phiếu chỉ tạo 1 lần, id cố định)
  const moves = useMovesRange(from, today());
  const syncing = useRef(false);
  useEffect(() => {
    if (!canEdit || !loaded || moves.loading || syncing.current) return;
    const have = new Set(rows.map((r) => r.srcKey));
    syncing.current = true;
    syncInvoiceLines(moves.rows, have, user).then((k) => { if (k) setMsg(`Đã thêm ${k} dòng từ phiếu xuất mới.`); })
      .catch(setErr).finally(() => { syncing.current = false; });
  }, [moves.rows, moves.loading, loaded, rows, canEdit, user]);

  // Giá bán từ dòng SO (giá đã gồm VAT) + VAT
  const money = useOrderMoney('SO');
  const secMap = useOrderSecrets('SO');
  const soAll = useOrders('SO').rows;
  const vatField = money.lineSeen.find(isVatField) || money.headSeen.find(isVatField);
  const soById = useMemo(() => new Map(soAll.map((o) => [o.id, o])), [soAll]);
  const viewCache = useMemo(() => new Map(), [soAll, secMap]); // eslint-disable-line react-hooks/exhaustive-deps
  const priceOf = (r) => {
    const raw = soById.get(r.orderId);
    if (!raw || !money.priceKey && !money.amountKey) return null;
    if (!viewCache.has(raw.id)) viewCache.set(raw.id, viewOrder(raw, secMap, money.headSeen, money.lineSeen));
    const o = viewCache.get(raw.id);
    const l = o.lines.find((x) => x.no === r.orderLine) || o.lines.find((x) => x.item === r.item);
    if (!l) return null;
    const p = money.lineMoney(l, o).price; // theo đơn vị giá (đ/tấn hoặc đ/kg)
    if (!p) return null;
    let v = vatField ? (l[vatField.key] ?? o[vatField.key]) : '';
    v = v === '' || v == null ? 0 : vatField?.type === 'percent' ? n(v) : n(v) / 100;
    // VAT 0% (hoặc không có trường VAT) = giá đã gồm VAT → tách ngược theo thuế suất thực; VAT > 0 = giá chưa VAT
    const rate = v > 0 ? v : inclRateOf(vatField) / 100;
    const gross = v > 0 ? p * (1 + v) : p;
    const amt = r0((gross * n(r.kg)) / money.perUnit);
    const net = r0(amt / (1 + rate));
    return { gross, netP: gross / (1 + rate), amt, net, tax: amt - net, rate: rate * 100, incl: !(v > 0) };
  };

  const shown = useMemo(() => {
    const s = norm(q);
    return rows.filter((r) => (!co || r.company === co) && (mark === '' || (mark === 'X' ? r.mark === 'X' : r.mark !== 'X'))
      && (!noInv || !r.invoiceNo)
      && (!s || norm(`${r.mvId} ${r.orderId} ${r.partyCode} ${r.partyName} ${r.origPartyCode} ${r.item} ${r.itemName} ${r.invoiceNo} ${r.note}`).includes(s)))
      // Dòng tách / dòng còn lại sau khi lập phiếu nằm ngay dưới dòng đơn cũ (cùng dòng PX)
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || oldFirst(a, b));
  }, [rows, co, mark, noInv, q]);
  const priced = useMemo(() => shown.map((r) => ({ ...r, _p: priceOf(r) })), [shown, soById, secMap, money.priceKey, money.amountKey, vatField]); // eslint-disable-line react-hooks/exhaustive-deps
  const companies = useMemo(() => [...new Set(rows.map((r) => r.company).filter(Boolean))].sort(), [rows]);
  const selRows = priced.filter((r) => sel.has(r.id));
  const toggle = (id) => setSel((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  const run = async (fn) => { setErr(null); try { await fn(); } catch (e) { setErr(e); } };
  const setMarkOf = (list, v) => run(async () => {
    for (const r of list) if ((r.mark || '') !== v && !r.reSlipId) await updateInvoiceLine(r, { mark: v }, user, v ? 'Ghi chú X (chờ xử lý)' : 'Bỏ X (xuất HĐ)');
  });
  const saveInv = (r, v) => { if ((r.invoiceNo || '') !== v) run(() => updateInvoiceLine(r, { invoiceNo: v }, user, `Số HĐ: ${v || '(xóa)'}`)); };
  const merge = (r) => run(() => mergeInvoiceLines(rows.filter((x) => x.srcKey === r.srcKey), user));
  const sib = (r) => rows.filter((x) => x.srcKey === r.srcKey).length;

  const money0 = (v) => (v == null ? '' : fmtNum(r0(v)));
  const cols = [
    { key: '_sel', label: '☑', render: (r) => <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />, excel: () => '' },
    { key: 'date', label: 'Ngày xuất', date: true, render: (r) => fmtDate(r.date), excel: (r) => r.date },
    { key: 'mvId', label: 'Số PX', nowrap: true },
    { key: 'orderId', label: 'Số SO', nowrap: true },
    { key: 'company', label: 'Công ty', nowrap: true },
    { key: 'partyCode', label: 'Mã khách', nowrap: true,
      render: (r) => <span title={r.partyName}>{r.partyCode !== r.origPartyCode ? <b style={{ color: '#b45309' }}>{r.partyCode}</b> : r.partyCode}</span> },
    { key: 'partyName', label: 'Tên khách hàng' },
    { key: 'origPartyCode', label: 'Khách trên PX', nowrap: true, render: (r) => <span title={r.origPartyName}>{r.origPartyCode}</span> },
    { key: 'item', label: 'Mã hàng', nowrap: true },
    { key: 'itemName', label: 'Tên hàng' },
    { key: 'lot', label: 'Lot', nowrap: true },
    { key: 'warehouse', label: 'Kho', nowrap: true },
    { key: 'kg', label: 'Số lượng (kg)', num: true, render: (r) => <>{fmtNum(r.kg)}{r.split && <small className="muted" title={`Tách từ ${fmtNum(r.origKg)} kg`}> ✂</small>}</>, excel: (r) => r.kg },
    { key: 'mark', label: 'Ghi chú (X = chờ xử lý)', nowrap: true,
      render: (r) => canEdit && !r.reSlipId
        ? <button type="button" className={`btn sm ${r.mark === 'X' ? 'primary' : ''}`} title={r.mark === 'X' ? 'Chờ xử lý – bấm để bỏ X (xuất HĐ)' : 'Xuất hóa đơn – bấm để đánh X (chờ xử lý)'}
          onClick={() => setMarkOf([r], r.mark === 'X' ? '' : 'X')}>{r.mark === 'X' ? 'X' : '–'}</button>
        : r.mark, excel: (r) => r.mark || '' },
    { key: 'pend', label: 'SL chưa xử lý (kg)', num: true, render: (r) => (pendingKg(r) ? <b style={{ color: '#c2410c' }}>{fmtNum(pendingKg(r))}</b> : '0'), excel: (r) => pendingKg(r) },
    { key: 'reSlipId', label: 'Phiếu xuất mới', nowrap: true,
      render: (r) => (r.reSlipId ? <a href={`/hang-can-xu-ly/phieu/${r.reSlipId}/in`} target="_blank" rel="noreferrer" title="In phiếu giao hàng">{r.reSlipId}</a> : '') },
    { key: 'handledDate', label: 'Ngày xử lý', date: true, render: (r) => fmtDate(r.handledDate), excel: (r) => r.handledDate || '' },
    { key: 'invoiceNo', label: 'Số hóa đơn', nowrap: true,
      render: (r) => canEdit ? <input key={`${r.id}|${r.invoiceNo || ''}`} defaultValue={r.invoiceNo || ''} style={{ width: 110 }} placeholder="Số HĐ"
        onBlur={(e) => saveInv(r, e.target.value.trim())} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /> : r.invoiceNo },
    { key: 'p_gross', label: `Giá bán gồm VAT (${money.unitLabel})`, num: true, render: (r) => money0(r._p?.gross), excel: (r) => (r._p ? r0(r._p.gross) : '') },
    { key: 'p_net', label: `Giá chưa VAT (${money.unitLabel})`, num: true, render: (r) => money0(r._p?.netP), excel: (r) => (r._p ? r0(r._p.netP) : '') },
    { key: 'rate', label: 'Thuế suất', num: true, render: (r) => (r._p ? `${r._p.rate}%` : ''), excel: (r) => (r._p ? r._p.rate : '') },
    { key: 'amt', label: 'Thành tiền gồm VAT', num: true, render: (r) => money0(r._p?.amt), excel: (r) => r._p?.amt ?? '' },
    { key: 'net', label: 'Tiền hàng chưa VAT', num: true, render: (r) => money0(r._p?.net), excel: (r) => r._p?.net ?? '' },
    { key: 'tax', label: 'Tiền VAT', num: true, render: (r) => money0(r._p?.tax), excel: (r) => r._p?.tax ?? '' },
    { key: 'note', label: 'Ghi chú thêm',
      render: (r) => canEdit ? <input key={`${r.id}|n|${r.note || ''}`} defaultValue={r.note || ''} style={{ width: 150 }}
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (r.note || '')) run(() => updateInvoiceLine(r, { note: v }, user, `Ghi chú: ${v}`)); }} /> : r.note },
    { key: '_act', label: 'Thao tác', nowrap: true, excel: () => '',
      render: (r) => canEdit && <>
        {isAdmin && !r.invoiceNo && !r.reSlipId && <button type="button" className="btn sm" title="Tách thành nhiều dòng, tổng số lượng không đổi" onClick={() => setSplitRow(r)}>✂ Tách</button>}
        {isAdmin && sib(r) > 1 && r.id === r.srcKey && <button type="button" className="btn sm" title="Gộp các dòng tách về 1 dòng" onClick={() => merge(r)}>⤺ Gộp</button>}
        {r.mark === 'X' && <button type="button" className="btn sm" title="Lập phiếu xuất kho mới cho khách mới từ dòng này" onClick={() => setReRows([r])}>📄 Lập PX mới</button>}
      </> },
  ];

  const sum = (k) => priced.reduce((t, r) => t + (k === 'kg' ? n(r.kg) : k === 'pend' ? pendingKg(r) : n(r._p?.[k])), 0);
  const xlsx = () => exportSheets(`Hang_can_xu_ly_${today()}`, { 'Can xu ly': toSheet(cols, priced) });

  if (!canEdit) return <div className="page"><h2>🧾 Danh sách hàng hóa cần xử lý</h2><p className="muted">Chỉ quản trị và kế toán xem được danh sách này.</p></div>;
  return (
    <div className="page">
      <div className="page-head">
        <h2>🧾 Danh sách hàng hóa cần xử lý</h2>
        <div className="row gap"><button type="button" className="btn" onClick={xlsx}>⬇ Xuất Excel</button><CloseButton /></div>
      </div>
      <p className="muted small">Lấy từ chi tiết phiếu xuất giao khách (trừ STO). Danh sách độc lập: đổi khách / tách dòng ở đây không đổi phiếu xuất, SO hay doanh số của sale.
        Ghi chú trống = xuất hóa đơn, <b>X</b> = chờ xử lý. Tick các dòng X → <b>📄 Lập phiếu xuất kho mới</b> cho khách mới (phiếu chứng từ, không trừ tồn): số lượng trừ dần từ dòng cũ nhất, dòng cuối không hết thì tách phần còn lại giữ X.
        Giá bán đã gồm VAT → tự tính ngược giá chưa VAT và tiền VAT.</p>
      <div className="tabs row gap" style={{ marginBottom: 8 }}>
        <button type="button" className={`btn sm ${tab === 'list' ? 'primary' : ''}`} onClick={() => setTab('list')}>🧾 Danh sách hàng</button>
        <button type="button" className={`btn sm ${tab === 'slips' ? 'primary' : ''}`} onClick={() => setTab('slips')}>📄 Phiếu xuất kho mới</button>
      </div>
      {tab === 'slips' ? <ReissueSlips user={user} isAdmin={isAdmin} /> : <>
      <div className="filters row gap wrap">
        <label className="field sm"><span>Từ ngày xuất</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value || INV_START_DEFAULT)} /></label>
        <label className="field sm"><span>Công ty</span>
          <Select value={co} onChange={(e) => setCo(e.target.value)}><option value="">Tất cả</option>{companies.map((c) => <option key={c} value={c}>{c}</option>)}</Select></label>
        <label className="field sm"><span>Ghi chú</span>
          <Select value={mark} onChange={(e) => setMark(e.target.value)}><option value="">Tất cả</option><option value="X">X – chờ xử lý</option><option value="-">Trống – xuất HĐ</option></Select></label>
        <label className="chk"><input type="checkbox" checked={noInv} onChange={(e) => setNoInv(e.target.checked)} /> Chưa có số hóa đơn</label>
        <input className="search" placeholder="🔍 Tìm PX, SO, khách, mã hàng, số HĐ…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {msg && <p className="ok small">{msg}</p>}
      <ErrorBox error={err || moves.error} />
      <div className="stats-line">
        {priced.length} dòng · {fmtNum(sum('kg'))} kg · <b style={{ color: '#c2410c' }}>chưa xử lý {fmtNum(sum('pend'))} kg</b> · gồm VAT {fmtNum(r0(sum('amt')))} · chưa VAT {fmtNum(r0(sum('net')))} · VAT {fmtNum(r0(sum('tax')))}
        {!money.priceKey && !money.amountKey && <span className="muted"> · (bạn không được xem Giá bán của SO nên cột giá để trống)</span>}
      </div>
      {selRows.length > 0 && (
        <div className="row gap wrap" style={{ margin: '6px 0' }}>
          <b>Đã chọn {selRows.length} dòng ({fmtNum(selRows.reduce((t, r) => t + n(r.kg), 0))} kg):</b>
          <button type="button" className="btn sm primary" onClick={() => setMarkOf(selRows, 'X')}>Đánh X</button>
          <button type="button" className="btn sm" onClick={() => setMarkOf(selRows, '')}>Bỏ X</button>
          <button type="button" className="btn sm primary" disabled={selRows.some((r) => r.mark !== 'X')} title="Chỉ chọn dòng có X (chờ xử lý)" onClick={() => setReRows(selRows)}>📄 Lập phiếu xuất kho mới</button>
          <button type="button" className="btn sm" onClick={() => setInvRows(selRows)}>🧾 Nhập số HĐ</button>
          <button type="button" className="btn sm" onClick={() => setSel(new Set())}>Bỏ chọn</button>
        </div>
      )}
      <ReportTable id="hang-can-xu-ly" cols={cols} rows={priced} empty={loaded ? 'Chưa có dòng nào.' : 'Đang tải…'}
        rowStyle={(r) => (r.mark === 'X' ? { background: '#fff7ed' } : r.invoiceNo ? { background: '#f0fdf4' } : undefined)} />
      </>}
      {splitRow && <SplitModal r={splitRow} onClose={() => setSplitRow(null)} user={user} />}
      {reRows && <ReissueModal list={reRows} onClose={() => { setReRows(null); setSel(new Set()); }} user={user} />}
      {invRows && <InvoiceNoModal list={invRows} onClose={() => { setInvRows(null); setSel(new Set()); }} user={user} />}
    </div>
  );
}

function SplitModal({ r, onClose, user }) {
  const [parts, setParts] = useState(['', '']);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const total = parts.reduce((t, x) => t + n(x), 0);
  const left = Math.round((n(r.kg) - total) * 1000) / 1000;
  const save = async () => {
    setBusy(true); setErr(null);
    try { await splitInvoiceLine(r, parts, user); onClose(); } catch (e) { setErr(e); setBusy(false); }
  };
  return (
    <Modal title={`✂ Tách dòng ${r.mvId} · ${r.item} · ${fmtNum(r.kg)} kg`} onClose={onClose}>
      <p className="muted small">Tổng các phần phải bằng {fmtNum(r.kg)} kg. Phần 1 giữ dòng hiện tại, các phần sau thành dòng mới (cùng khách, cùng giá).</p>
      {parts.map((p, i) => (
        <div key={i} className="row gap" style={{ marginBottom: 4 }}>
          <span style={{ width: 60 }}>Phần {i + 1}</span>
          <input inputMode="decimal" style={{ textAlign: 'right', width: 120 }} value={p} onChange={(e) => { const v = e.target.value.replace(/,/g, ''); setParts((s) => s.map((x, k) => (k === i ? v : x))); }} placeholder="kg" />
          {i === parts.length - 1 && left > 0 && <button type="button" className="btn sm" onClick={() => setParts((s) => s.map((x, k) => (k === i ? String(n(x) + left) : x)))}>= còn lại {fmtNum(left)}</button>}
          {parts.length > 2 && <button type="button" className="btn sm" onClick={() => setParts((s) => s.filter((_, k) => k !== i))}>✕</button>}
        </div>
      ))}
      <button type="button" className="btn sm" onClick={() => setParts((s) => [...s, ''])}>+ Thêm phần</button>
      <p className={left === 0 ? 'ok' : 'warn'}>Tổng {fmtNum(total)} kg · {left === 0 ? 'khớp' : `còn ${fmtNum(left)} kg`}</p>
      <ErrorBox error={err} />
      <div className="row gap"><button type="button" className="btn primary" disabled={busy || left !== 0} onClick={save}>Lưu tách dòng</button>
        <button type="button" className="btn" onClick={onClose}>Hủy</button></div>
    </Modal>
  );
}

// 📄 Lập phiếu xuất kho mới cho khách mới từ các dòng X (phiếu chứng từ, không trừ tồn). Ngày phiếu = ngày làm (hôm nay).
function ReissueModal({ list, onClose, user }) {
  const soldto = useCollection('soldto').rows;
  const [code, setCode] = useState('');
  const groups = useMemo(() => {
    const m = new Map();
    for (const r of list) {
      const g = m.get(r.item) || { item: r.item, itemName: r.itemName, kg: 0, n: 0 };
      g.kg = Math.round((g.kg + n(r.kg)) * 1000) / 1000; g.n += 1; m.set(r.item, g);
    }
    return [...m.values()];
  }, [list]);
  const [qty, setQty] = useState(() => Object.fromEntries(groups.map((g) => [g.item, String(g.kg)])));
  const [note, setNote] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const opts = useMemo(() => soldto.filter((c) => c.active !== false && c.code), [soldto]);
  const cos = [...new Set(list.map((r) => r.company))];
  const save = async () => {
    const c = opts.find((x) => x.code === code);
    if (!c) return setErr(new Error('Chọn khách hàng mới.'));
    setBusy(true); setErr(null);
    try {
      const id = await createReissueSlip({ rows: list, party: c, qty: Object.fromEntries(Object.entries(qty).map(([k, v]) => [k, n(v)])), note }, user);
      setDone(id);
    } catch (e) { setErr(e); }
    setBusy(false);
    return null;
  };
  if (done) return (
    <Modal title="📄 Đã lập phiếu xuất kho mới" onClose={onClose}>
      <p>Đã lập phiếu <b>{done}</b>. Các dòng đã xử lý bỏ X, phần còn lại (nếu có) tách thành dòng mới giữ X ngay dưới dòng cũ.</p>
      <div className="row gap">
        <a className="btn primary" href={`/hang-can-xu-ly/phieu/${done}/in`} target="_blank" rel="noreferrer">🖨 In phiếu giao hàng</a>
        <button type="button" className="btn" onClick={onClose}>Đóng</button>
      </div>
    </Modal>
  );
  return (
    <Modal title={`📄 Lập phiếu xuất kho mới (${list.length} dòng)`} onClose={onClose}>
      <p className="muted small">Phiếu chứng từ cho khách mới, ngày làm {fmtDate(today())}: <b>không trừ tồn kho</b>, không đổi phiếu xuất gốc, SO hay doanh số của sale.
        Số lượng trừ dần từ dòng cũ nhất xuống; dòng cuối không hết thì tách, phần còn lại giữ X.</p>
      {cos.length > 1 && <p className="warn">Các dòng thuộc nhiều công ty ({cos.join(', ')}): mỗi phiếu chỉ 1 công ty, chọn lại.</p>}
      <label className="field"><span>Khách hàng mới *</span>
        <WithAdd cat="soldto" onAdded={(id, rec) => setCode(rec?.code || id)}>
          <Select value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">-- Chọn khách hàng --</option>
            {opts.map((c) => <option key={c.code} value={c.code} data-search={`${c.code} ${c.name || ''} ${c.taxCode || ''}`}>{c.code} – {c.name}</option>)}
          </Select></WithAdd></label>
      <table className="picker" style={{ margin: '8px 0' }}>
        <thead><tr><th>Mã hàng</th><th>Tên hàng</th><th>Số dòng</th><th>Tổng đã chọn (kg)</th><th>Lập phiếu (kg)</th><th>Còn chờ xử lý (kg)</th></tr></thead>
        <tbody>{groups.map((g) => {
          const left = Math.round((g.kg - n(qty[g.item])) * 1000) / 1000;
          return (
            <tr key={g.item}><td>{g.item}</td><td>{g.itemName}</td><td className="num">{g.n}</td><td className="num">{fmtNum(g.kg)}</td>
              <td><input inputMode="decimal" style={{ textAlign: 'right', width: 120 }} value={qty[g.item] ? fmtNum(qty[g.item]) : ''}
                onChange={(e) => { const v = e.target.value.replace(/,/g, ''); if (/^\d*\.?\d*$/.test(v)) setQty((s) => ({ ...s, [g.item]: v })); }} /></td>
              <td className="num" style={{ color: left < 0 ? '#b91c1c' : undefined }}>{fmtNum(left)}</td></tr>
          );
        })}</tbody>
      </table>
      <label className="field"><span>Ghi chú phiếu</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <ErrorBox error={err} />
      <div className="row gap"><button type="button" className="btn primary" disabled={busy || cos.length > 1} onClick={save}>Lập phiếu</button><button type="button" className="btn" onClick={onClose}>Hủy</button></div>
    </Modal>
  );
}

// Danh sách phiếu xuất kho mới (phiếu chứng từ cho khách mới) + in phiếu giao hàng / hủy
function ReissueSlips({ user, isAdmin }) {
  const [rows, setRows] = useState([]);
  const [err, setErr] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => onSnapshot(collection(db, 'reissueSlips'), (s) => setRows(s.docs.map((d) => ({ ...d.data(), id: d.id }))), setErr), []);
  const shown = useMemo(() => {
    const s = norm(q);
    return rows.filter((r) => !s || norm(`${r.id} ${r.partyCode} ${r.partyName} ${(r.lines || []).map((l) => `${l.item} ${l.itemName} ${(l.fromPx || []).join(' ')}`).join(' ')} ${r.note}`).includes(s))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [rows, q]);
  const cancel = async (r) => {
    const reason = window.prompt(`Hủy phiếu ${r.id}? Các dòng sẽ trở lại X (khách cũ). Lý do:`);
    if (reason == null) return;
    setErr(null);
    try { await cancelReissueSlip(r, user, reason); } catch (e) { setErr(e); }
  };
  const cols = [
    { key: 'id', label: 'Số phiếu', nowrap: true },
    { key: 'date', label: 'Ngày làm', date: true, render: (r) => fmtDate(r.date), excel: (r) => r.date },
    { key: 'company', label: 'Công ty', nowrap: true },
    { key: 'partyCode', label: 'Mã khách', nowrap: true },
    { key: 'partyName', label: 'Tên khách hàng' },
    { key: 'items', label: 'Mã hàng', render: (r) => (r.lines || []).map((l) => l.item).join(', '), excel: (r) => (r.lines || []).map((l) => l.item).join(', ') },
    { key: 'totalKg', label: 'Số lượng (kg)', num: true, render: (r) => fmtNum(r.totalKg), excel: (r) => r.totalKg },
    { key: 'fromPx', label: 'Từ PX', render: (r) => [...new Set((r.lines || []).flatMap((l) => l.fromPx || []))].join(', '), excel: (r) => [...new Set((r.lines || []).flatMap((l) => l.fromPx || []))].join(', ') },
    { key: 'note', label: 'Ghi chú' },
    { key: 'createdByName', label: 'Người lập', render: (r) => r.createdByName || r.createdBy },
    { key: 'status', label: 'Trạng thái', nowrap: true, render: (r) => (r.status === 'cancelled' ? <span className="warn" title={r.cancelReason}>Đã hủy</span> : 'Đã lập'), excel: (r) => (r.status === 'cancelled' ? 'Đã hủy' : 'Đã lập') },
    { key: '_act', label: 'Thao tác', nowrap: true, excel: () => '',
      render: (r) => <>
        <a className="btn sm" href={`/hang-can-xu-ly/phieu/${r.id}/in`} target="_blank" rel="noreferrer">🖨 In phiếu giao hàng</a>
        {isAdmin && r.status !== 'cancelled' && <button type="button" className="btn sm" onClick={() => cancel(r)}>✕ Hủy</button>}
      </> },
  ];
  return (
    <>
      <div className="filters row gap wrap">
        <input className="search" placeholder="🔍 Tìm số phiếu, khách, mã hàng, PX…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn sm" onClick={() => exportSheets(`Phieu_xuat_moi_${today()}`, { 'Phieu xuat moi': toSheet(cols, shown) })}>⬇ Xuất Excel</button>
      </div>
      <ErrorBox error={err} />
      <ReportTable id="phieu-xuat-moi" cols={cols} rows={shown} empty="Chưa có phiếu nào."
        rowStyle={(r) => (r.status === 'cancelled' ? { color: '#999', textDecoration: 'line-through' } : undefined)} />
    </>
  );
}

function InvoiceNoModal({ list, onClose, user }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try { for (const r of list) await updateInvoiceLine(r, { invoiceNo: v.trim() }, user, `Số HĐ: ${v.trim() || '(xóa)'}`); onClose(); } catch (e) { setErr(e); setBusy(false); }
  };
  return (
    <Modal title={`🧾 Nhập số hóa đơn cho ${list.length} dòng`} onClose={onClose}>
      <label className="field"><span>Số hóa đơn</span><input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="VD: 0001234" /></label>
      <ErrorBox error={err} />
      <div className="row gap"><button type="button" className="btn primary" disabled={busy} onClick={save}>Lưu</button><button type="button" className="btn" onClick={onClose}>Hủy</button></div>
    </Modal>
  );
}
