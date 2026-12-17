import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { ColumnTable, db, ErrorBox, fmtDate, num, settingsRef, today, useApp, useQuery } from './shim';
import { CopyImageButton } from './PeriodReport';

// ============================================================================
// Tiến triển thu nợ THEO KHÁCH HÀNG: mỗi khách 1 dòng — nợ hiện tại, diễn biến các lần nhắc,
// số lần nhắc (tổng / trong kỳ), hẹn thanh toán, đã thu từ lần nhắc đầu, tình trạng.
// ============================================================================
const money = (v) => Math.round(num(v)).toLocaleString('en-US');
const daysLate = (due, ref) => (due && due < ref ? Math.round((Date.parse(ref) - Date.parse(due)) / 864e5) : 0);
const atOf = (n) => (n.at?.toDate ? n.at.toDate() : n.atLocal ? new Date(n.atLocal) : null);
const keyOf = (entity, k) => (entity || '') + '|' + (k || '');
const dd = (d) => (d ? fmtDate(d).slice(0, 5) : '');

export const STATUS = {
  done: ['✅ Đã thu đủ', '#1b7a3a', '#e8f5ec'],
  part: ['🟢 Thu một phần', '#1b7a3a', '#eef8f1'],
  wait: ['🟡 Đang chờ', '#8a5a00', '#fff6e0'],
  late: ['🔴 Quá hẹn', '#c62828', '#fdecec'],
  none: ['⚪ Chưa nhắc', '#5b6475', '#f1f3f7'],
};
const Badge = ({ s }) => { const [l, c, bg] = STATUS[s] || STATUS.wait; return <span style={{ color: c, background: bg, borderRadius: 10, padding: '2px 8px', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600 }}>{l}</span>; };

// Một dòng diễn biến: "16/12 Báo khách TT (HĐ 4051): sale làm gì → KH: phản hồi"
const lineOf = (n) => {
  const act = n.content ? n.content : n.action;
  const inv = n.invoices?.length ? ` (HĐ ${n.invoices.join(', ')})` : '';
  return { d: dd(n.day), act: act + inv, resp: n.response || '' };
};

export default function DebtProgress({ notes, range, staff, onOpen }) {
  const { email, isAdmin, isAccountant, staffName } = useApp();
  const seeAll = isAdmin || isAccountant;
  const [st, setSt] = useState('');
  const [withNone, setWithNone] = useState(false);
  const img = useRef(null);

  // Nợ hiện tại theo file công nợ theo hóa đơn mới nhất
  const [batchIds, setBatchIds] = useState(null);
  useEffect(() => onSnapshot(settingsRef('invoiceDebts'), (s) => setBatchIds(Object.values(s.data()?.entities || {}).map((m) => m.batchId).filter(Boolean)), () => setBatchIds([])), []);
  const owner = seeAll ? staff : email;
  const inv = useQuery(
    () => (batchIds?.length ? query(collection(db, 'invoiceDebts'), where('batchId', 'in', batchIds.slice(0, 10)), ...(owner ? [where('ownerEmail', '==', owner)] : [])) : null),
    [(batchIds || []).join(','), owner]
  );

  const rows = useMemo(() => {
    const ref = today();
    const debt = new Map();
    inv.data.forEach((r) => {
      const k = keyOf(r.entity, r.customerKey);
      if (!debt.has(k)) debt.set(k, { entity: r.entity, customerName: r.customerName, ownerEmail: r.ownerEmail, list: [], remaining: 0, late: 0, maxLate: 0 });
      const x = debt.get(k); x.list.push(r);
      const rem = num(r.remaining); if (rem <= 0) return;
      x.remaining += rem; const d = daysLate(r.dueDate || r.date, ref);
      if (d) { x.late += rem; x.maxLate = Math.max(x.maxLate, d); }
    });
    const by = new Map();
    notes.filter((n) => !staff || n.by === staff || n.custOwner === staff).forEach((n) => {
      const k = keyOf(n.entity, n.customerKey);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(n);
    });
    const keys = new Set([...by.keys()].filter((k) => by.get(k).some((n) => n.day >= range.from && n.day <= range.to)));
    if (withNone) debt.forEach((x, k) => { if (x.late > 0 && !by.has(k)) keys.add(k); });
    return [...keys].map((k) => {
      const all = (by.get(k) || []).sort((a, b) => (atOf(b) || 0) - (atOf(a) || 0));
      const inP = all.filter((n) => n.day >= range.from && n.day <= range.to);
      const d = debt.get(k);
      const first = all[all.length - 1]; // lần nhắc đầu tiên (trong 6 tháng)
      const promised = all.find((n) => n.promiseDate);
      const cur = d ? d.remaining : null;
      const collected = first && cur != null ? Math.max(0, num(first.debtAtNote) - cur) : 0;
      let status = 'wait';
      if (!all.length) status = 'none';
      else if (cur != null && cur <= 0.5) status = 'done';
      else if (promised && promised.promiseDate < today() && collected <= 0) status = 'late';
      else if (collected > 0) status = 'part';
      const firstEver = first;
      return {
        key: k, entity: d?.entity || first?.entity || '', customerName: d?.customerName || first?.customerName || '',
        owner: d?.ownerEmail || first?.custOwner || first?.by || '', sale: staffName(d?.ownerEmail || first?.custOwner || first?.by || ''),
        remaining: cur, late: d?.late || 0, maxLate: d?.maxLate || 0,
        total: all.length, inPeriod: inP.length, since: firstEver?.day || '', sinceDays: firstEver?.day ? Math.max(0, Math.round((Date.parse(today()) - Date.parse(firstEver.day)) / 864e5)) : 0,
        lines: all.slice(0, 3).map(lineOf), more: Math.max(0, all.length - 3),
        promiseDate: promised?.promiseDate || '', promiseAmount: num(promised?.promiseAmount), promiseLate: !!(promised && promised.promiseDate < today() && status !== 'done'),
        collected, status, debtObj: d, notes: all,
      };
    }).sort((a, b) => ['late', 'none', 'wait', 'part', 'done'].indexOf(a.status) - ['late', 'none', 'wait', 'part', 'done'].indexOf(b.status) || num(b.late) - num(a.late));
  }, [inv.data, notes, staff, range.from, range.to, withNone, staffName]);

  const shown = rows.filter((r) => !st || r.status === st);
  const count = (s) => rows.filter((r) => r.status === s).length;

  const storyText = (r) => [`Nhắc ${r.total} lần${r.inPeriod !== r.total ? ` (kỳ này ${r.inPeriod})` : ''}${r.since ? ` · từ ${fmtDate(r.since)} (${r.sinceDays} ngày)` : ''}`, ...r.lines.map((l) => `${l.d} ${l.act}${l.resp ? ' → KH: ' + l.resp : ''}`)].join('\n');
  const Story = ({ r }) => (
    <div style={{ minWidth: 260, fontSize: 13 }}>
      {r.total ? <div style={{ fontWeight: 700, marginBottom: 2 }}>Nhắc {r.total} lần <span style={{ fontWeight: 400, color: 'var(--muted, #5b6475)' }}>· kỳ này {r.inPeriod} · từ {fmtDate(r.since)} ({r.sinceDays} ngày)</span></div> : <div style={{ color: '#c62828' }}>Chưa có ghi nhận nhắc nợ</div>}
      {r.lines.map((l, i) => <div key={i}><b>{l.d}</b> {l.act}{l.resp && <> → <i>KH: {l.resp}</i></>}</div>)}
      {r.more > 0 && <div style={{ color: 'var(--muted, #5b6475)' }}>… và {r.more} lần trước</div>}
    </div>
  );
  const Debt = ({ r }) => (r.remaining == null ? <span className="small">không có trong file công nợ</span> : (
    <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><b>{money(r.remaining)}</b>{r.late > 0 && <div style={{ color: '#c62828', fontSize: 12 }}>quá hạn {money(r.late)} · {r.maxLate} ngày</div>}</div>
  ));
  const PromiseCell = ({ r }) => (r.promiseDate ? <div style={{ whiteSpace: 'nowrap', color: r.promiseLate ? '#c62828' : undefined }}>{fmtDate(r.promiseDate)}{r.promiseLate && ' ⚠'}{r.promiseAmount > 0 && <div style={{ fontSize: 12 }}>{money(r.promiseAmount)}</div>}</div> : '');

  const cols = [
    { k: 'cust', l: 'Khách hàng', v: (r) => r.customerName, render: (r) => <div style={{ minWidth: 180 }}><b>{r.customerName}</b><div className="small">{r.entity} · {r.sale}</div></div> },
    { k: 'debt', l: 'Nợ hiện tại', v: (r) => r.remaining ?? '', num: true, render: (r) => <Debt r={r} /> },
    { k: 'late', l: 'Quá hạn', v: (r) => r.late, num: true },
    { k: 'story', l: 'Diễn biến nhắc nợ', v: storyText, render: (r) => <Story r={r} /> },
    { k: 'total', l: 'Tổng số lần nhắc', v: (r) => r.total, num: true },
    { k: 'inP', l: 'Số lần nhắc trong kỳ', v: (r) => r.inPeriod, num: true },
    { k: 'since', l: 'Nhắc lần đầu', v: (r) => fmtDate(r.since) },
    { k: 'promise', l: 'Hẹn thanh toán', v: (r) => (r.promiseDate ? fmtDate(r.promiseDate) + (r.promiseAmount ? ' – ' + money(r.promiseAmount) : '') : ''), render: (r) => <PromiseCell r={r} /> },
    { k: 'coll', l: 'Đã thu từ lần nhắc đầu', v: (r) => r.collected, num: true, render: (r) => (r.collected > 0 ? <b style={{ color: '#1b7a3a' }}>{money(r.collected)}</b> : '0') },
    { k: 'status', l: 'Tình trạng', v: (r) => STATUS[r.status][0], render: (r) => <Badge s={r.status} /> },
    { k: 'sale', l: 'Sale', v: (r) => r.sale },
    { k: 'entity', l: 'Pháp nhân', v: (r) => r.entity },
  ];

  return (
    <>
      <ErrorBox error={inv.error} />
      <div className="filters" style={{ marginBottom: 8 }}>
        <div className="presets">
          <button className={'chip' + (!st ? ' on' : '')} onClick={() => setSt('')}>Tất cả ({rows.length})</button>
          {Object.keys(STATUS).filter((s) => s !== 'none' || withNone).map((s) => <button key={s} className={'chip' + (st === s ? ' on' : '')} onClick={() => setSt(s)}>{STATUS[s][0]} ({count(s)})</button>)}
        </div>
        <label className="small nowrap"><input type="checkbox" checked={withNone} onChange={(e) => setWithNone(e.target.checked)} /> Thêm khách quá hạn chưa nhắc</label>
      </div>
      <p className="small" style={{ marginTop: 0 }}>Mỗi khách 1 dòng. Khách có nhắc nợ từ {fmtDate(range.from)} đến {fmtDate(range.to)}; "Tổng số lần nhắc" tính cả các lần trước kỳ (6 tháng gần nhất). Đã thu = nợ lúc nhắc lần đầu trừ nợ trong file công nợ mới nhất. Bấm tên khách để xem đủ lịch sử / ghi nhận thêm.</p>
      {(inv.loading || batchIds === null) && <p className="small">Đang tải công nợ…</p>}
      <ColumnTable id="debtProgress" columns={cols.map((c) => (c.k === 'cust' ? { ...c, render: (r) => <a href="#" onClick={(e) => { e.preventDefault(); onOpen(r); }} style={{ color: 'inherit', textDecoration: 'none' }} title="Xem lịch sử / ghi nhận thêm">{c.render(r)}</a> } : c))}
        rows={shown} rowKey={(r) => r.key} exportName="TienTrien_ThuNo" empty="Không có khách phù hợp"
        defaultHidden={['late', 'total', 'inP', 'since', 'sale', 'entity']}
        extraButtons={() => <CopyImageButton target={img} fileName={`TienTrien_ThuNo_${range.from}_${range.to}`} />} />

      {/* Bảng gọn để copy hình gửi sếp / Zalo (không hiện trên màn hình) */}
      <div style={{ position: 'fixed', left: -10000, top: 0 }}>
        <div ref={img} style={{ background: '#fff', color: '#1d2433', padding: 16, width: 980, fontFamily: 'Inter, Arial, sans-serif', fontSize: 13 }}>
          <div style={{ fontSize: 17, fontWeight: 700, color: '#14213d' }}>TIẾN TRIỂN THU NỢ THEO KHÁCH HÀNG</div>
          <div style={{ color: '#5b6475', marginBottom: 8 }}>{fmtDate(range.from)} – {fmtDate(range.to)}{staff ? ` · Sale: ${staffName(staff)}` : ''}{st ? ` · ${STATUS[st][0]}` : ''} · {shown.length} khách · nợ hiện tại {money(shown.reduce((t, r) => t + num(r.remaining), 0))} đ · đã thu {money(shown.reduce((t, r) => t + r.collected, 0))} đ</div>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead><tr style={{ background: '#eef2f8' }}>{['#', 'Khách hàng', 'Nợ hiện tại', 'Diễn biến nhắc nợ', 'Hẹn TT', 'Đã thu', 'Tình trạng'].map((h) => <th key={h} style={{ border: '1px solid #cfd6e4', padding: '5px 7px', textAlign: 'left' }}>{h}</th>)}</tr></thead>
            <tbody>{shown.slice(0, 40).map((r, i) => {
              const td = { border: '1px solid #cfd6e4', padding: '5px 7px', verticalAlign: 'top' };
              return (
                <tr key={r.key}>
                  <td style={{ ...td, textAlign: 'center' }}>{i + 1}</td>
                  <td style={{ ...td, width: 190 }}><b>{r.customerName}</b><div style={{ color: '#5b6475', fontSize: 12 }}>{r.entity} · {r.sale}</div></td>
                  <td style={{ ...td, width: 120 }}><Debt r={r} /></td>
                  <td style={td}><Story r={r} /></td>
                  <td style={{ ...td, width: 90 }}><PromiseCell r={r} /></td>
                  <td style={{ ...td, width: 100, textAlign: 'right' }}>{r.collected > 0 ? <b style={{ color: '#1b7a3a' }}>{money(r.collected)}</b> : '0'}</td>
                  <td style={{ ...td, width: 110 }}><Badge s={r.status} /></td>
                </tr>
              );
            })}</tbody>
          </table>
          {shown.length > 40 && <div style={{ color: '#5b6475', marginTop: 6 }}>… còn {shown.length - 40} khách (lọc theo sale / tình trạng để gửi gọn hơn)</div>}
        </div>
      </div>
    </>
  );
}

// Cho NoteModal: dựng đối tượng khách từ dòng tiến triển
export const toNoteCustomer = (r) => ({
  key: r.key, entity: r.entity, customerName: r.customerName, ownerEmail: r.owner,
  remaining: num(r.remaining), late: num(r.late),
  list: r.debtObj?.list?.length ? r.debtObj.list : [{ customerKey: r.key.split('|')[1], invoiceNo: '', remaining: 0 }],
});
