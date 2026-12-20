import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection, useOrders } from '../../lib/hooks';
import { useMovesRange } from '../../lib/slips';
import { INV_START_DEFAULT, mergeInvoiceLines, splitInvoiceLine, syncInvoiceLines, updateInvoiceLine } from '../../lib/invoiceLines';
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
//  - Quản trị tách dòng (tổng không đổi), Ghi chú X = phải xuất HĐ, trống = chờ; dòng trống đổi được khách (chỉ ở đây).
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
  const [custRows, setCustRows] = useState(null);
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
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.srcKey || '').localeCompare(b.srcKey || '') || (a.id === a.srcKey ? -1 : 1));
  }, [rows, co, mark, noInv, q]);
  const priced = useMemo(() => shown.map((r) => ({ ...r, _p: priceOf(r) })), [shown, soById, secMap, money.priceKey, money.amountKey, vatField]); // eslint-disable-line react-hooks/exhaustive-deps
  const companies = useMemo(() => [...new Set(rows.map((r) => r.company).filter(Boolean))].sort(), [rows]);
  const selRows = priced.filter((r) => sel.has(r.id));
  const toggle = (id) => setSel((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  const run = async (fn) => { setErr(null); try { await fn(); } catch (e) { setErr(e); } };
  const setMarkOf = (list, v) => run(async () => {
    for (const r of list) if ((r.mark || '') !== v) await updateInvoiceLine(r, { mark: v }, user, v ? 'Ghi chú X (phải xuất HĐ)' : 'Bỏ X (chờ xuất HĐ)');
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
    { key: 'mark', label: 'Ghi chú (X = xuất HĐ)', nowrap: true,
      render: (r) => canEdit
        ? <button type="button" className={`btn sm ${r.mark === 'X' ? 'primary' : ''}`} title={r.mark === 'X' ? 'Phải xuất hóa đơn – bấm để bỏ X' : 'Chờ xuất hóa đơn – bấm để đánh X'}
          onClick={() => setMarkOf([r], r.mark === 'X' ? '' : 'X')}>{r.mark === 'X' ? 'X' : '–'}</button>
        : r.mark, excel: (r) => r.mark || '' },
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
        {isAdmin && !r.invoiceNo && <button type="button" className="btn sm" title="Tách thành nhiều dòng, tổng số lượng không đổi" onClick={() => setSplitRow(r)}>✂ Tách</button>}
        {isAdmin && sib(r) > 1 && r.id === r.srcKey && <button type="button" className="btn sm" title="Gộp các dòng tách về 1 dòng" onClick={() => merge(r)}>⤺ Gộp</button>}
        {r.mark !== 'X' && <button type="button" className="btn sm" title="Đổi khách hàng (chỉ trong danh sách này)" onClick={() => setCustRows([r])}>👤 Đổi khách</button>}
      </> },
  ];

  const sum = (k) => priced.reduce((t, r) => t + (k === 'kg' ? n(r.kg) : n(r._p?.[k])), 0);
  const xlsx = () => exportSheets(`Hang_can_xu_ly_${today()}`, { 'Can xu ly': toSheet(cols, priced) });

  if (!canEdit) return <div className="page"><h2>🧾 Danh sách hàng hóa cần xử lý</h2><p className="muted">Chỉ quản trị và kế toán xem được danh sách này.</p></div>;
  return (
    <div className="page">
      <div className="page-head">
        <h2>🧾 Danh sách hàng hóa cần xử lý</h2>
        <div className="row gap"><button type="button" className="btn" onClick={xlsx}>⬇ Xuất Excel</button><CloseButton /></div>
      </div>
      <p className="muted small">Lấy từ chi tiết phiếu xuất giao khách (trừ STO). Danh sách độc lập: đổi khách / tách dòng ở đây không đổi phiếu xuất, SO hay doanh số của sale.
        Ghi chú <b>X</b> = phải xuất hóa đơn, trống = chờ. Giá bán đã gồm VAT → tự tính ngược giá chưa VAT và tiền VAT.</p>
      <div className="filters row gap wrap">
        <label className="field sm"><span>Từ ngày xuất</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value || INV_START_DEFAULT)} /></label>
        <label className="field sm"><span>Công ty</span>
          <Select value={co} onChange={(e) => setCo(e.target.value)}><option value="">Tất cả</option>{companies.map((c) => <option key={c} value={c}>{c}</option>)}</Select></label>
        <label className="field sm"><span>Ghi chú</span>
          <Select value={mark} onChange={(e) => setMark(e.target.value)}><option value="">Tất cả</option><option value="X">X – phải xuất HĐ</option><option value="-">Trống – chờ</option></Select></label>
        <label className="chk"><input type="checkbox" checked={noInv} onChange={(e) => setNoInv(e.target.checked)} /> Chưa có số hóa đơn</label>
        <input className="search" placeholder="🔍 Tìm PX, SO, khách, mã hàng, số HĐ…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {msg && <p className="ok small">{msg}</p>}
      <ErrorBox error={err || moves.error} />
      <div className="stats-line">
        {priced.length} dòng · {fmtNum(sum('kg'))} kg · gồm VAT {fmtNum(r0(sum('amt')))} · chưa VAT {fmtNum(r0(sum('net')))} · VAT {fmtNum(r0(sum('tax')))}
        {!money.priceKey && !money.amountKey && <span className="muted"> · (bạn không được xem Giá bán của SO nên cột giá để trống)</span>}
      </div>
      {selRows.length > 0 && (
        <div className="row gap wrap" style={{ margin: '6px 0' }}>
          <b>Đã chọn {selRows.length} dòng ({fmtNum(selRows.reduce((t, r) => t + n(r.kg), 0))} kg):</b>
          <button type="button" className="btn sm primary" onClick={() => setMarkOf(selRows, 'X')}>Đánh X</button>
          <button type="button" className="btn sm" onClick={() => setMarkOf(selRows, '')}>Bỏ X</button>
          <button type="button" className="btn sm" disabled={selRows.some((r) => r.mark === 'X')} title="Chỉ dòng chưa đánh X" onClick={() => setCustRows(selRows)}>👤 Đổi khách</button>
          <button type="button" className="btn sm" onClick={() => setInvRows(selRows)}>🧾 Nhập số HĐ</button>
          <button type="button" className="btn sm" onClick={() => setSel(new Set())}>Bỏ chọn</button>
        </div>
      )}
      <ReportTable id="hang-can-xu-ly" cols={cols} rows={priced} empty={loaded ? 'Chưa có dòng nào.' : 'Đang tải…'}
        rowStyle={(r) => (r.mark === 'X' && !r.invoiceNo ? { background: '#fff7ed' } : r.invoiceNo ? { background: '#f0fdf4' } : undefined)} />
      {splitRow && <SplitModal r={splitRow} onClose={() => setSplitRow(null)} user={user} />}
      {custRows && <CustomerModal list={custRows} onClose={() => { setCustRows(null); setSel(new Set()); }} user={user} />}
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

function CustomerModal({ list, onClose, user }) {
  const soldto = useCollection('soldto').rows;
  const [code, setCode] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const opts = useMemo(() => soldto.filter((c) => c.active !== false && c.code), [soldto]);
  const save = async () => {
    const c = opts.find((x) => x.code === code);
    if (!c) return setErr(new Error('Chọn khách hàng.'));
    setBusy(true); setErr(null);
    try {
      for (const r of list) await updateInvoiceLine(r, { partyCode: c.code, partyName: c.name || c.code }, user, `Đổi khách ${r.partyCode} → ${c.code}`);
      onClose();
    } catch (e) { setErr(e); setBusy(false); }
    return null;
  };
  return (
    <Modal title={`👤 Đổi khách hàng (${list.length} dòng)`} onClose={onClose}>
      <p className="muted small">Chỉ đổi trong Danh sách hàng hóa cần xử lý: phiếu xuất, SO và doanh số của sale giữ nguyên.</p>
      <label className="field"><span>Khách hàng mới</span>
        <WithAdd cat="soldto" onAdded={(id, rec) => setCode(rec?.code || id)}>
          <Select value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">-- Chọn khách hàng --</option>
            {opts.map((c) => <option key={c.code} value={c.code} data-search={`${c.code} ${c.name || ''} ${c.taxCode || ''}`}>{c.code} – {c.name}</option>)}
          </Select></WithAdd></label>
      <ErrorBox error={err} />
      <div className="row gap"><button type="button" className="btn primary" disabled={busy} onClick={save}>Lưu</button><button type="button" className="btn" onClick={onClose}>Hủy</button></div>
    </Modal>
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
