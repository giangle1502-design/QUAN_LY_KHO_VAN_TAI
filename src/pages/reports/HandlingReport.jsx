import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { useScope } from '../../components/ScopeFilter';
import { ErrorBox } from '../../components/ui';
import Select from '../../components/Select';
import { exportSheets } from '../../lib/excel';
import { pageToPdf, savePdf } from '../../lib/pdf';
import { vnDate } from '../../lib/trips';
import { fmtDate, fmtDateTime, fmtInt, fmtNum, norm } from '../../lib/utils';
import { ReportTable, shownOf, toSheet } from './Reports';

// ============================================================================
// Bảng kê bốc xếp: mỗi dòng = 1 đơn vị bốc xếp trên 1 phiếu nhập / xuất (phiếu đã hủy không tính).
// Lọc theo khoảng ngày chứng từ, đơn vị bốc xếp, loại phiếu, kho / công ty (bộ lọc chung của báo cáo).
// Xuất Excel, PDF (A4 ngang, mỗi đơn vị bốc xếp 1 bảng kê có ký tên), In.
// ============================================================================

const n = (v) => Number(v) || 0;
const TYPE_LABEL = { in: 'Nhập kho', out: 'Xuất kho' };
const STATUS_LABEL = { posted: 'Đã ghi tồn', pending: 'Chờ thủ kho nhận', wait_release: 'Chờ giải chấp' };
const firstOfMonth = (d) => `${d.slice(0, 8)}01`;
const uniq = (xs) => [...new Set(xs.filter(Boolean))];

const DETAIL_COLS = [
  { key: 'date', label: 'Ngày', date: true, nowrap: true },
  { key: 'id', label: 'Số phiếu', nowrap: true },
  { key: 'typeLabel', label: 'Loại phiếu' },
  { key: 'warehouse', label: 'Kho' },
  { key: 'company', label: 'Công ty', hideDefault: true },
  { key: 'orderId', label: 'Theo đơn' },
  { key: 'partyCode', label: 'Mã KH / NCC', hideDefault: true },
  { key: 'partyName', label: 'Khách hàng / NCC' },
  { key: 'plate', label: 'Số xe' },
  { key: 'items', label: 'Mã hàng' },
  { key: 'kg', label: 'Số kg của phiếu', num: true, sum: true, hideDefault: true },
  { key: 'bags', label: 'Số bao', num: true, sum: true, hideDefault: true },
  { key: 'unit', label: 'Mã đơn vị bốc xếp', hideDefault: true },
  { key: 'unitName', label: 'Đơn vị bốc xếp' },
  { key: 'uom', label: 'ĐVT' },
  { key: 'qty', label: 'Số lượng', num: true },
  { key: 'price', label: 'Đơn giá (đ)', num: true, int: true },
  { key: 'amount', label: 'Thành tiền (đ)', num: true, int: true, sum: true },
  { key: 'note', label: 'Ghi chú' },
  { key: 'statusLabel', label: 'Tình trạng phiếu', hideDefault: true },
];
const SUM_COLS = [
  { key: 'unit', label: 'Mã đơn vị bốc xếp', nowrap: true },
  { key: 'unitName', label: 'Đơn vị bốc xếp' },
  { key: 'slips', label: 'Số phiếu', num: true, int: true, sum: true },
  { key: 'nIn', label: 'Phiếu nhập', num: true, int: true, sum: true },
  { key: 'nOut', label: 'Phiếu xuất', num: true, int: true, sum: true },
  { key: 'qtyText', label: 'Số lượng theo ĐVT' },
  { key: 'kg', label: 'Số kg', num: true, sum: true },
  { key: 'amount', label: 'Thành tiền (đ)', num: true, int: true, sum: true },
];

export default function HandlingReport({ wh, co, q }) {
  const { inMyWarehouses } = useApp();
  const S = useScope(wh, co);
  const handlers = useCollection('handlers').rows;
  const [range, setRange] = useState(() => ({ from: firstOfMonth(vnDate()), to: vnDate() }));
  const [unit, setUnit] = useState('');
  const [type, setType] = useState('');
  const [mode, setMode] = useState('detail');
  const [mvs, setMvs] = useState([]);
  const [error, setError] = useState('');
  const [pdf, setPdf] = useState(null); // { groups, printedAt } → dựng trang ẩn rồi chụp ra PDF
  const [pdfMsg, setPdfMsg] = useState('');

  useEffect(() => {
    const qy = query(collection(db, 'movements'), where('date', '>=', range.from || '0000'), where('date', '<=', range.to || '9999'));
    return onSnapshot(qy, (s) => setMvs(s.docs.map((d) => ({ ...d.data(), id: d.id }))), (e) => setError(e.message));
  }, [range.from, range.to]);

  const rows = useMemo(() => {
    const out = [];
    for (const m of mvs) {
      if (m.status === 'cancelled' || !['in', 'out'].includes(m.type) || !m.handling?.length) continue;
      if (type && m.type !== type) continue;
      if (!inMyWarehouses(m.warehouse) || !S.inWh(m.warehouse)) continue;
      if (S.cos.length && !S.inCo(m.company) && !(m.lines || []).some((l) => S.inCo(l.company))) continue;
      const lines = m.lines || [];
      const base = {
        date: m.date, id: m.id, type: m.type, typeLabel: TYPE_LABEL[m.type], warehouse: m.warehouse, company: m.company || '', orderId: m.orderId || '',
        partyCode: m.partyCode || '', partyName: m.partyName || '', plate: m.plate || '', items: uniq(lines.map((l) => l.item)).join(', '),
        kg: lines.reduce((s, l) => s + Math.abs(n(l.kg)), 0), bags: lines.reduce((s, l) => s + Math.abs(n(l.bags)), 0), statusLabel: STATUS_LABEL[m.status] || m.status,
      };
      m.handling.forEach((h, j) => {
        if (unit && h.unit !== unit) return;
        const r = { ...base, _k: `${m.id}-${j}`, unit: h.unit || '', unitName: h.unitName || h.unit || '', uom: h.uom || '', qty: n(h.qty), price: n(h.price), amount: n(h.amount), note: h.note || '' };
        // Nhiều đơn vị bốc xếp trên 1 phiếu: số kg / bao của phiếu chỉ tính ở dòng đầu để cộng không trùng
        if (j > 0) { r.kg = 0; r.bags = 0; }
        if (q && !norm([r.id, r.orderId, r.partyCode, r.partyName, r.plate, r.items, r.unit, r.unitName, r.note].join(' ')).includes(q)) return;
        out.push(r);
      });
    }
    return out.sort((a, b) => String(a.unit).localeCompare(String(b.unit)) || String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  }, [mvs, type, unit, q, inMyWarehouses, S]);

  const sumRows = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const x = m.get(r.unit) || { _k: r.unit || '-', unit: r.unit, unitName: r.unitName, ids: new Set(), inIds: new Set(), outIds: new Set(), qty: {}, kg: 0, amount: 0 };
      x.ids.add(r.id); (r.type === 'in' ? x.inIds : x.outIds).add(r.id);
      x.qty[r.uom] = n(x.qty[r.uom]) + r.qty;
      x.kg += r.kg; x.amount += r.amount;
      m.set(r.unit, x);
    }
    return [...m.values()].map((x) => ({ ...x, slips: x.ids.size, nIn: x.inIds.size, nOut: x.outIds.size,
      qtyText: Object.entries(x.qty).map(([u, v]) => `${fmtNum(v)} ${u}`).join('; ') }));
  }, [rows]);

  const total = rows.reduce((s, r) => s + r.amount, 0);
  const fileTag = `${range.from}_${range.to}${unit ? `_${unit}` : ''}`;
  const excel = () => exportSheets(`Bang_ke_boc_xep_${fileTag}`, { 'Bảng kê chi tiết': toSheet(DETAIL_COLS, rows), 'Tổng hợp theo đơn vị': toSheet(SUM_COLS, sumRows) });

  // PDF theo đúng bảng chi tiết trên màn hình (cột đang hiện, dòng đã lọc / sắp xếp), mỗi đơn vị bốc xếp 1 bảng kê
  const makePdf = () => {
    const shown = mode === 'detail' ? shownOf(DETAIL_COLS) : null;
    const cols = (shown?.cols || DETAIL_COLS.filter((c) => !c.hideDefault)).filter((c) => !c.noExcel);
    const list = shown?.rows || rows;
    if (!list.length) return setPdfMsg('Không có dòng nào để xuất PDF.');
    const by = new Map();
    for (const r of list) { const k = r.unit || ''; if (!by.has(k)) by.set(k, { unit: r.unit, unitName: r.unitName, rows: [] }); by.get(k).rows.push(r); }
    setPdfMsg('Đang tạo PDF…');
    setPdf({ cols, groups: [...by.values()], printedAt: new Date() });
  };
  const sheetRef = useRef(null);
  useEffect(() => {
    if (!pdf || !sheetRef.current) return;
    let alive = true;
    (async () => {
      try {
        await new Promise((ok) => setTimeout(ok, 50));
        const blob = await pageToPdf(sheetRef.current, `Bang ke boc xep ${fileTag}`, { orientation: 'landscape' });
        if (!alive) return;
        const url = savePdf(blob, `Bang_ke_boc_xep_${fileTag}.pdf`);
        window.open(url, '_blank');
        setPdfMsg('');
      } catch (e) { if (alive) setPdfMsg(`Chưa tạo được PDF: ${e.message}`); }
      if (alive) setPdf(null);
    })();
    return () => { alive = false; };
  }, [pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  const unitOpts = handlers.slice().sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const unitName = unit ? (handlers.find((h) => h.code === unit)?.name || unit) : '';
  return (
    <div className="hl-report">
      <ErrorBox error={error} />
      <div className="filters no-print" style={{ alignItems: 'flex-end' }}>
        <label className="field"><span>Từ ngày</span><input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></label>
        <label className="field"><span>Đến ngày</span><input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></label>
        <label className="field" style={{ minWidth: 260 }}><span>Đơn vị bốc xếp</span>
          <Select searchable value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="">-- Tất cả đơn vị bốc xếp --</option>
            {unitOpts.map((h) => <option key={h.code} value={h.code} data-search={[h.name, h.contact, h.phone].join(' ')}>{h.code} – {h.name}{h.active === false ? ' (ngừng)' : ''}</option>)}
          </Select>
        </label>
        <label className="field"><span>Loại phiếu</span>
          <Select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Nhập và xuất</option><option value="in">Phiếu nhập</option><option value="out">Phiếu xuất</option>
          </Select>
        </label>
        <div className="seg">
          <button type="button" className={mode === 'detail' ? 'on' : ''} onClick={() => setMode('detail')}>Chi tiết từng phiếu</button>
          <button type="button" className={mode === 'sum' ? 'on' : ''} onClick={() => setMode('sum')}>Tổng hợp theo đơn vị</button>
        </div>
      </div>
      <div className="actions no-print" style={{ justifyContent: 'flex-end', marginBottom: 10 }}>
        <span className="small grow">{rows.length} dòng · {sumRows.length} đơn vị · Tổng tiền <b>{fmtInt(total)} đ</b></span>
        <button className="btn" onClick={excel}>⬇ Excel</button>
        <button className="btn" onClick={makePdf} disabled={!!pdf} title={mode === 'detail' ? 'PDF A4 ngang theo các cột đang hiện, mỗi đơn vị bốc xếp 1 bảng kê có chỗ ký' : 'PDF theo bảng chi tiết (các cột mặc định)'}>⬇ PDF</button>
        <button className="btn" onClick={() => window.print()}>🖨 In</button>
      </div>
      {pdfMsg && <div className="warn-box no-print">{pdfMsg}</div>}
      <div className="print-only hl-print-title"><h2>BẢNG KÊ BỐC XẾP</h2>
        <p>Từ ngày {fmtDate(range.from)} đến ngày {fmtDate(range.to)}{unitName ? ` · Đơn vị bốc xếp: ${unitName}` : ''}{type ? ` · ${TYPE_LABEL[type]}` : ''}</p></div>
      {mode === 'detail'
        ? <ReportTable id="bang-ke-boc-xep|detail" cols={DETAIL_COLS} rows={rows} empty="Không có phiếu nhập / xuất nào có bốc xếp trong khoảng ngày này. Chỉ định bốc xếp ở phiếu nhập, phiếu xuất (mục 🏗️ Bốc xếp) hoặc Phiếu kho → mở phiếu → Bốc xếp." />
        : <ReportTable id="bang-ke-boc-xep|sum" cols={SUM_COLS} rows={sumRows} empty="Không có dữ liệu bốc xếp." />}
      {pdf && (
        <div style={{ position: 'fixed', left: -20000, top: 0 }} aria-hidden>
          <div ref={sheetRef}><PdfSheets pdf={pdf} range={range} type={type} scopeText={S.text()} /></div>
        </div>
      )}
    </div>
  );
}

// Trang PDF: A4 ngang, mỗi trang tối đa ROWS dòng, tiêu đề cột lặp lại; mỗi đơn vị bốc xếp bắt đầu trang mới, cuối bảng có cộng và chỗ ký
const ROWS_FIRST = 16;
const ROWS_NEXT = 20;
function PdfSheets({ pdf, range, type, scopeText }) {
  const { cols, groups, printedAt } = pdf;
  const val = (c, r) => {
    const v = c.excel ? c.excel(r) : r[c.key];
    if (c.date) return fmtDate(v);
    if (c.num) return c.int ? fmtInt(v) : fmtNum(v);
    return v ?? '';
  };
  const sheets = [];
  const grand = groups.reduce((s, g) => s + g.rows.reduce((a, r) => a + n(r.amount), 0), 0);
  groups.forEach((g, gi) => {
    const chunks = [];
    let i = 0;
    while (i < g.rows.length) { const size = chunks.length ? ROWS_NEXT : ROWS_FIRST; chunks.push(g.rows.slice(i, i + size)); i += size; }
    let stt = 0;
    chunks.forEach((part, pi) => {
      const last = pi === chunks.length - 1;
      sheets.push(
        <div key={`${gi}-${pi}`} className="tpl-sheet hl-sheet">
          {pi === 0 && (
            <div className="hl-sheet-head">
              <h2>BẢNG KÊ BỐC XẾP</h2>
              <p>Từ ngày <b>{fmtDate(range.from)}</b> đến ngày <b>{fmtDate(range.to)}</b>{type ? ` · ${TYPE_LABEL[type]}` : ''}</p>
              <p>Đơn vị bốc xếp: <b>{g.unit ? `${g.unit} – ${g.unitName}` : '(chưa ghi mã)'}</b></p>
              <p className="small">{scopeText}</p>
            </div>
          )}
          {pi > 0 && <p className="small">Bảng kê bốc xếp · {g.unit} – {g.unitName} · trang {pi + 1}</p>}
          <table className="hl-sheet-table">
            <thead><tr><th>STT</th>{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
            <tbody>
              {part.map((r) => { stt += 1; return (
                <tr key={r._k}><td className="c">{stt}</td>{cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{val(c, r)}</td>)}</tr>
              ); })}
            </tbody>
            {last && (
              <tfoot><tr><td className="c">Cộng</td>{cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>
                {c.sum ? (c.int ? fmtInt : fmtNum)(g.rows.reduce((a, r) => a + n(r[c.key]), 0)) : ''}</td>)}</tr></tfoot>
            )}
          </table>
          {last && (
            <>
              <p style={{ marginTop: 8 }}>Tổng tiền bốc xếp: <b>{fmtInt(g.rows.reduce((a, r) => a + n(r.amount), 0))} đ</b>
                {gi === groups.length - 1 && groups.length > 1 ? <> · Tổng cộng {groups.length} đơn vị: <b>{fmtInt(grand)} đ</b></> : null}</p>
              <div className="hl-sign">
                <div><b>Người lập</b><br /><i>(Ký, ghi rõ họ tên)</i></div>
                <div><b>Đại diện đơn vị bốc xếp</b><br /><i>(Ký, ghi rõ họ tên)</i></div>
                <div><b>Kế toán</b><br /><i>(Ký, ghi rõ họ tên)</i></div>
              </div>
              <p className="small" style={{ textAlign: 'right' }}>In lúc {fmtDateTime(printedAt)}</p>
            </>
          )}
        </div>
      );
    });
  });
  return <>{sheets}</>;
}
