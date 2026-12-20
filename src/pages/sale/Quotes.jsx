import { useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { usePref } from '../../lib/prefs';
import { defaultsOf, cleanValue } from '../../lib/fields';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtNum, matchQ, today } from '../../lib/utils';
import { customerSales } from '../../lib/plasticSales';
import { useProspects } from '../../lib/sale';
import { useOrderMoney } from '../../lib/orderMoney';
import { QUOTE_STATUS, hasQty, lineAmount, quoteTotals, removeQuote, saveQuote, setQuoteStatus, statusOf, useQuotes, validUntil } from '../../lib/quotes';
import { usePartnerRows } from '../Partners';
import { ReportTable, toSheet } from '../reports/Reports';
import FieldInput, { ChoiceAdd } from '../../components/FieldInput';
import { AddFieldButton } from '../../components/FormTools';
import Select from '../../components/Select';
import CompanyBadge from '../../components/CompanyBadge';
import { Empty, ErrorBox, Field, Modal } from '../../components/ui';
import SOForm from '../orders/SOForm';
import { CreateCodeModal, ProspectForm, useSales } from './SaleForms';

// ============================================================================
// 📄 Sale control › Báo giá (/sale/bao-gia, /BG) – LE 20/12/2026.
// Báo giá bắt buộc chọn pháp nhân (VAP / PLA / DAM); khách = khách đã chốt đơn (danh mục Khách hàng) hoặc khách đang tiếp cận.
// Bản in (/sale/bao-gia/:id/in): logo + thông tin pháp nhân, cột Xuất xứ chỉ khi có dòng chọn xuất xứ,
// cột Số lượng / Thành tiền chỉ khi có dòng nhập số lượng. Khách đồng ý → Lập SO từ báo giá.
// ============================================================================

const n = (v) => Number(typeof v === 'string' ? v.replace(/,/g, '') : v) || 0;
const custKey = (q) => (q.partyCode ? `C:${q.partyCode}` : q.prospectId ? `P:${q.prospectId}` : '');
const openPrint = (id) => window.open(`/sale/bao-gia/${encodeURIComponent(id)}/in`, '_blank');

// Khách chọn được trên báo giá: khách đã chốt đơn (của mình) + khách đang tiếp cận (của mình)
export function useCustomerOptions() {
  const { salesOnly, email } = useApp();
  const partners = usePartnerRows();
  const prospects = useProspects();
  return useMemo(() => {
    const closed = partners.rows.filter((r) => r.isCustomer && r.status !== 'inactive' && (!salesOnly || customerSales(r._soldto || {}).includes(email) || !customerSales(r._soldto || {}).length))
      .map((r) => ({ key: `C:${r.code}`, partyCode: r.code, name: r.name || r.code, label: `${r.code} – ${r.name || ''}`, address: r.billingAddress || r.address || '', taxCode: r.taxCode || '', contact: r.contact || '', phone: r.phone || '', search: [r.taxCode, r.phone, r.keywords].join(' ') }));
    const open = prospects.rows.filter((p) => (p.status || 'open') !== 'dropped')
      .map((p) => ({ key: p.convertedCode ? `C:${p.convertedCode}` : `P:${p.id}`, prospectId: p.convertedCode ? '' : p.id, partyCode: p.convertedCode || '', name: p.name, label: p.name, address: p.address || '', taxCode: p.taxCode || '', contact: p.contact || '', phone: p.phone || '', search: [p.taxCode, p.phone, p.contact].join(' '), prospect: p }))
      .filter((o) => !o.partyCode); // đã tạo mã thì nằm ở nhóm Đã chốt đơn
    const map = new Map([...closed, ...open].map((o) => [o.key, o]));
    return { closed, open, map, prospects: prospects.rows };
  }, [partners.rows, prospects.rows, salesOnly, email]);
}

export default function SaleQuotes() {
  const { salesOnly, email, isAdmin, name } = useApp();
  const { viNameOf } = useSales();
  const saleOf = (r) => (r.owner ? viNameOf(r.owner) : r.ownerName || '');
  const quotes = useQuotes();
  const cust = useCustomerOptions();
  const [st, setSt] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const [toSo, setToSo] = useState(null);
  const [msg, setMsg] = useState('');
  const rows = quotes.rows
    .map((x) => ({ ...x, _k: x.id, _st: statusOf(x), _until: validUntil(x), _tot: quoteTotals(x), _kind: x.partyCode ? 'Đã chốt đơn' : 'Đang tiếp cận' }))
    .filter((x) => (!st || x._st === st) && matchQ(q, x.id, x.custName, x.partyCode, x.company, x.ownerName, ...(x.lines || []).flatMap((l) => [l.item, l.itemName])));
  const mine = (x) => isAdmin || !salesOnly || x.owner === email;
  const setStatus = async (x, s) => {
    try { await setQuoteStatus(x.id, s, { email, name }); } catch (e) { window.alert(e.message); }
  };
  const del = async (x) => { if (window.confirm(`Xóa báo giá ${x.id}?`)) try { await removeQuote(x.id); } catch (e) { window.alert(e.message); } };
  const cols = [
    { key: 'id', label: 'Số báo giá', nowrap: true, render: (r) => <b className="mono">{r.id}</b> },
    { key: 'date', label: 'Ngày', date: true, nowrap: true },
    { key: 'company', label: 'Pháp nhân', render: (r) => <CompanyBadge code={r.company} />, excel: (r) => r.company },
    { key: 'custName', label: 'Khách hàng', render: (r) => <>{r.partyCode && <span className="mono">{r.partyCode} – </span>}{r.custName}</>, excel: (r) => [r.partyCode, r.custName].filter(Boolean).join(' – ') },
    { key: '_kind', label: 'Loại khách', render: (r) => <span className={`badge ${r.partyCode ? 'green' : 'amber'}`}>{r._kind}</span> },
    ...(salesOnly ? [] : [{ key: 'owner', label: 'Sale', render: saleOf, excel: saleOf, sortVal: saleOf }]),
    { key: '_until', label: 'Hiệu lực đến', date: true, nowrap: true },
    { key: 'items', label: 'Mã hàng', render: (r) => (r.lines || []).map((l) => l.item).join(', '), excel: (r) => (r.lines || []).map((l) => l.item).join(', ') },
    { key: 'total', label: 'Tổng tiền', num: true, render: (r) => (r._tot.sub ? `${fmtNum(r._tot.total)} ${r.currency === 'USD' ? 'USD' : ''}` : '–'), excel: (r) => r._tot.total, sortVal: (r) => r._tot.total },
    { key: '_st', label: 'Trạng thái', render: (r) => <span className={`badge ${QUOTE_STATUS[r._st]?.tone || ''}`}>{QUOTE_STATUS[r._st]?.label}{r.soId ? ` · ${r.soId}` : ''}</span>, excel: (r) => QUOTE_STATUS[r._st]?.label + (r.soId ? ` ${r.soId}` : '') },
    { key: 'actions', label: '', noExcel: true, noSort: true, noFilter: true, render: (r) => (
      <span className="nowrap" onClick={(e) => e.stopPropagation()}>
        <button className="btn sm" onClick={() => setEdit({ rec: r })} title={mine(r) && r.status !== 'ordered' ? 'Sửa báo giá' : 'Xem báo giá'}>{mine(r) && r.status !== 'ordered' ? '✏ Sửa' : '👁 Xem'}</button>{' '}
        <button className="btn sm" onClick={() => openPrint(r.id)} title="In / lưu PDF">🖨</button>{' '}
        {mine(r) && !['ordered'].includes(r.status) && <button className="btn sm success" onClick={() => setToSo(r)} title="Khách đồng ý: lập SO từ báo giá">➜ SO</button>}{' '}
        {mine(r) && r.status === 'draft' && <button className="btn sm" onClick={() => setStatus(r, 'sent')} title="Đánh dấu đã gửi khách">✉</button>}{' '}
        {mine(r) && !['ordered', 'lost'].includes(r.status) && <button className="btn sm" onClick={() => setStatus(r, 'lost')} title="Khách từ chối">✗</button>}{' '}
        {mine(r) && r.status !== 'ordered' && <button className="btn sm danger" onClick={() => del(r)} title="Xóa">🗑</button>}
      </span>) },
  ];
  const extra = [
    { key: 'x_tax', label: 'MST khách', render: (r) => r.custTaxCode || '', excel: (r) => r.custTaxCode || '' },
    { key: 'x_contact', label: 'Người liên hệ', render: (r) => [r.contact, r.contactPhone].filter(Boolean).join(' – ') },
    { key: 'x_vat', label: 'VAT', render: (r) => (r.vat === '' || r.vat == null ? '' : `${r.vat}%`) },
    { key: 'x_cur', label: 'Tiền tệ', render: (r) => r.currency || 'VNĐ' },
  ];
  return (
    <div>
      <div className="page-head">
        <h1>📄 Báo giá</h1>
        <div className="actions">
          <button className="btn" onClick={() => exportSheets(`BaoGia_${today()}`, { 'Báo giá': toSheet(cols, rows) })}>⬇ Excel</button>
          <button className="btn primary" onClick={() => setEdit({})}>＋ Lập báo giá mới</button>
        </div>
      </div>
      <div className="filters">
        <div className="presets">
          <button type="button" className={'chip' + (!st ? ' on' : '')} onClick={() => setSt('')}>Tất cả</button>
          {Object.entries(QUOTE_STATUS).map(([k, v]) => <button key={k} type="button" className={'chip' + (st === k ? ' on' : '')} onClick={() => setSt(st === k ? '' : k)}>{v.label}</button>)}
        </div>
        <input type="search" placeholder="Tìm số báo giá, khách, mã hàng…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
      </div>
      {msg && <div className="hint ok">{msg}</div>}
      <ErrorBox error={quotes.error ? `Chưa đọc được báo giá (${quotes.error}). Nếu báo thiếu quyền: cần dán quy tắc Firestore mới (mục quotes).` : ''} />
      {quotes.loading ? <Empty text="Đang tải…" /> : (
        <ReportTable id="sale-quotes" cols={cols} rows={rows} extra={extra} defaultSort={[{ key: 'id', dir: 'desc' }]}
          empty={quotes.rows.length ? 'Không có báo giá nào khớp bộ lọc.' : 'Chưa có báo giá nào. Bấm “＋ Lập báo giá mới”.'} />
      )}
      {edit && <QuoteForm rec={edit.rec} cust={cust} readOnly={edit.rec && (!mine(edit.rec) || edit.rec.status === 'ordered')} onClose={(id) => { setEdit(null); if (id) setMsg(`Đã lưu báo giá ${id}.`); }} onSo={(r) => { setEdit(null); setToSo(r); }} />}
      {toSo && <QuoteToSo quote={toSo} cust={cust} onClose={(soId) => { setToSo(null); if (soId) setMsg(`Đã lập ${soId} từ báo giá.`); }} />}
    </div>
  );
}

// ---------- Form báo giá ----------
export function QuoteForm({ rec, cust, readOnly, onClose, onSo }) {
  const { fieldsOf, email, name, salesOnly, hasRole, isAdmin } = useApp();
  const { list: saleList, viNameOf } = useSales();
  const headFields = fieldsOf('quote').filter((f) => !f.hidden);
  const lineFields = fieldsOf('quoteLine').filter((f) => !f.hidden);
  const condFields = fieldsOf('quoteCond');
  const items = useCollection('items').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const seePrice = isAdmin || hasRole('kinh_doanh', 'ke_toan');
  // Mặc định riêng của từng sale (VAT, tiền tệ, hiệu lực, điều kiện) – nút 📌
  const [myDef, setMyDef] = usePref('quoteDef', null);
  const blankLine = () => ({ ...defaultsOf(lineFields), item: '', itemName: '', qty: '', price: '', note: '' });
  const [h, setH] = useState(() => {
    if (rec) return { ...rec };
    const d = defaultsOf(headFields);
    const pick = (k) => (myDef && myDef[k] !== undefined && myDef[k] !== '' ? myDef[k] : d[k]);
    return { ...d, date: d.date || today(), company: '', cust: '', owner: email, validDays: pick('validDays') ?? 7, vat: pick('vat') ?? 8, currency: pick('currency') || 'VNĐ' };
  });
  const [lines, setLines] = useState(() => (rec?.lines?.length ? rec.lines.map((l) => ({ ...l })) : [blankLine()]));
  const [conds, setConds] = useState(() => (rec ? rec.conds || [] : myDef?.conds?.length ? myDef.conds.map((c) => ({ ...c })) : [{ label: 'Thanh toán', content: '' }, { label: 'Giao hàng', content: '' }]));
  const [ck, setCk] = useState(() => (rec ? custKey(rec) : ''));
  const [addP, setAddP] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const c = cust.map.get(ck);
  const usd = h.currency === 'USD';
  const setHead = (k, v) => setH((x) => ({ ...x, [k]: v }));
  const setLine = (i, p) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const pickCust = (k) => {
    setCk(k);
    const o = cust.map.get(k);
    if (o) setH((x) => ({ ...x, contact: x.contact || o.contact, contactPhone: x.contactPhone || o.phone }));
  };
  const tot = quoteTotals({ lines, vat: h.vat });
  const withQty = hasQty(lines);

  const values = () => {
    const head = Object.fromEntries(headFields.map((f) => [f.key, cleanValue(f, h[f.key])]));
    const ls = lines.filter((l) => l.item || l.itemName).map((l) => Object.fromEntries([['item', l.item || ''], ['itemName', l.itemName || ''],
      ...lineFields.filter((f) => !['item', 'itemName'].includes(f.key)).map((f) => [f.key, cleanValue(f, l[f.key])])]));
    return {
      ...head, company: h.company, owner: String(h.owner || email).toLowerCase(), ownerName: viNameOf(h.owner || email) || name || '',
      partyCode: c?.partyCode || (rec && ck === custKey(rec) ? rec.partyCode || '' : ''), prospectId: c?.prospectId || (rec && ck === custKey(rec) ? rec.prospectId || '' : ''),
      custName: c?.name || rec?.custName || '', custAddress: c?.address ?? rec?.custAddress ?? '', custTaxCode: c?.taxCode ?? rec?.custTaxCode ?? '',
      conds: conds.filter((x) => String(x.label || '').trim() || String(x.content || '').trim()).map((x) => ({ label: String(x.label || '').trim(), content: String(x.content || '').trim() })),
      lines: ls,
    };
  };
  const submit = async (e, then) => {
    e?.preventDefault();
    const v = values();
    const miss = [];
    if (!v.company) miss.push('Pháp nhân báo giá');
    if (!v.custName) miss.push('Khách hàng');
    headFields.filter((f) => f.required && (v[f.key] === '' || v[f.key] == null)).forEach((f) => miss.push(f.label));
    if (!v.lines.length) miss.push('ít nhất 1 dòng hàng');
    v.lines.forEach((l, i) => { if (!l.item) miss.push(`Mã hàng dòng ${i + 1}`); if (!n(l.price)) miss.push(`Đơn giá dòng ${i + 1}`); });
    if (miss.length) return setErr(`Còn thiếu: ${miss.join(', ')}`);
    setBusy(true); setErr('');
    try {
      const id = await saveQuote(rec?.id, v, { email, name });
      if (then === 'print') openPrint(id);
      onClose(id);
    } catch (e2) { setErr(e2.code === 'permission-denied' ? 'Chưa có quyền lưu báo giá: quản trị cần dán quy tắc Firestore mới (mục quotes, counters BG-).' : e2.message); setBusy(false); }
  };
  const saveMyDefault = () => {
    setMyDef({ vat: h.vat, currency: h.currency, validDays: h.validDays, conds: conds.filter((x) => x.label || x.content) });
    window.alert('Đã lưu VAT, tiền tệ, hiệu lực và các điều kiện hiện tại làm mặc định cho báo giá mới của bạn.');
  };
  const headF = (k) => headFields.find((f) => f.key === k);
  const otherHead = headFields.filter((f) => !['date', 'validDays', 'currency', 'vat'].includes(f.key));
  const lf = lineFields.filter((f) => f.key !== 'itemName');
  const condF = (k) => condFields.find((f) => f.key === k);
  const dis = readOnly || busy;
  const coField = { key: 'company', label: 'Pháp nhân báo giá', type: 'ref', ref: 'companies', required: true, noQuickAdd: true };

  return (
    <Modal title={rec ? `${readOnly ? 'Xem' : 'Sửa'} báo giá ${rec.id}` : '➕ Lập báo giá'} onClose={() => onClose()} wide cls="order-form quote-form" dirty={() => !busy && !readOnly}>
      <form onSubmit={submit}>
        <div className="section-head"><span className="grow">Thông tin chung</span>{!readOnly && <AddFieldButton formKey="quote" />}</div>
        <div className="form-grid">
          <Field label="Pháp nhân báo giá" required help="Logo, tên, địa chỉ, MST in trên báo giá lấy theo pháp nhân này">
            <FieldInput field={coField} value={h.company || ''} onChange={(v) => setHead('company', v)} disabled={dis || !!rec} />
          </Field>
          {['date', 'validDays'].map((k) => headF(k) && (
            <Field key={k} label={headF(k).label} required={headF(k).required} help={headF(k).help}>
              <FieldInput field={headF(k)} value={h[k]} onChange={(v) => setHead(k, v)} disabled={dis} />
            </Field>
          ))}
          <Field label="Hiệu lực đến"><div className="readonly-val">{fmtDate(validUntil(h)) || '–'}</div></Field>
          <Field label="Khách hàng" required full help="Khách đã chốt đơn (danh mục Khách hàng) và khách đang tiếp cận của bạn. + = thêm khách tiếp cận mới">
            <div className="cell-add">
              <Select value={ck} onChange={(e) => pickCust(e.target.value)} disabled={dis} searchable placeholder="Gõ tên, mã, MST…">
                <option value="">-- Chọn khách hàng --</option>
                {rec && ck && !c && <option value={ck}>{rec.custName}</option>}
                <optgroup label="✅ Đã chốt đơn">{cust.closed.map((o) => <option key={o.key} value={o.key} data-search={o.search}>{o.label}</option>)}</optgroup>
                <optgroup label="🎯 Đang tiếp cận">{cust.open.map((o) => <option key={o.key} value={o.key} data-search={o.search}>{o.label} (đang tiếp cận)</option>)}</optgroup>
              </Select>
              {!dis && <button type="button" className="btn sm quick-add" title="Thêm khách đang tiếp cận mới" onClick={() => setAddP(true)}>+</button>}
            </div>
            {(c || rec) && <small className="muted">{c?.prospectId || (!c && rec?.prospectId) ? <span className="badge amber">Đang tiếp cận</span> : <span className="badge green">Đã chốt đơn</span>} {[c?.address ?? rec?.custAddress, (c?.taxCode ?? rec?.custTaxCode) && `MST ${c?.taxCode ?? rec?.custTaxCode}`].filter(Boolean).join(' · ')}</small>}
          </Field>
          {!salesOnly && (
            <Field label="Sale phụ trách">
              <Select value={h.owner || ''} onChange={(e) => setHead('owner', e.target.value)} disabled={dis}>
                {saleList.map((u) => <option key={u.email} value={u.email} data-search={u.name}>{viNameOf(u.email)}</option>)}
                {h.owner && !saleList.some((u) => u.email === h.owner) && <option value={h.owner}>{viNameOf(h.owner)}</option>}
              </Select>
            </Field>
          )}
          {['currency', 'vat'].map((k) => headF(k) && (
            <Field key={k} label={headF(k).label} help={headF(k).help}>
              <FieldInput field={headF(k)} value={h[k]} onChange={(v) => setHead(k, v)} disabled={dis} />
            </Field>
          ))}
          {otherHead.map((f) => (
            <Field key={f.key} label={f.label} required={f.required} help={f.help} full={f.type === 'textarea'} size={f}>
              <FieldInput field={f} value={h[f.key]} onChange={(v) => setHead(f.key, v)} disabled={dis} />
            </Field>
          ))}
        </div>

        <div className="section-head"><span className="grow">Dòng hàng</span>{!readOnly && <AddFieldButton formKey="quoteLine" />}</div>
        <div className="table-wrap">
          <table className="quote-lines">
            <thead><tr><th>#</th>{lf.map((f) => <th key={f.key} className={`q-${f.key}${['qty', 'price'].includes(f.key) ? ' num' : ''}`}>{f.key === 'item' ? 'Mã hàng / Tên hàng' : f.label}{f.key === 'price' ? ` (${usd ? 'USD' : 'đ'})` : ''}</th>)}<th className="num q-amount">Thành tiền</th><th className="q-del" /></tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const cur = seePrice ? itemMap.get(l.item)?.price : null;
                return (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    {lf.map((f) => (
                      <td key={f.key} className={`q-${f.key}`}>
                        {f.key === 'item' ? (
                          <>
                            <FieldInput field={f} value={l.item} disabled={dis} onChange={(v) => setLine(i, { item: v, ...(itemMap.get(v) ? { itemName: itemMap.get(v).name || '' } : {}) })} />
                            <input value={l.itemName || ''} placeholder="Tên hàng" onChange={(e) => setLine(i, { itemName: e.target.value })} disabled={dis} style={{ marginTop: 4 }} />
                          </>
                        ) : (
                          <>
                            <FieldInput field={f} value={l[f.key]} unit={f.type === 'currency' && usd ? 'USD' : undefined} onChange={(v) => setLine(i, { [f.key]: v })} disabled={dis} />
                            {f.key === 'price' && n(cur) > 0 && <small className="muted nowrap" title="Giá bán hiện tại ở danh mục Mã hàng (chỉ tham khảo, không tự điền)">giá hiện tại {fmtNum(cur)}</small>}
                          </>
                        )}
                      </td>
                    ))}
                    <td className="num nowrap">{n(l.qty) ? fmtNum(lineAmount(l)) : '–'}</td>
                    <td>{!dis && lines.length > 1 && <button type="button" className="btn sm danger" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>}</td>
                  </tr>
                );
              })}
              {withQty && (
                <>
                  <tr className="sub-total"><td colSpan={lf.length + 1} className="num"><b>Cộng tiền hàng</b></td><td className="num nowrap"><b>{fmtNum(tot.sub)}</b></td><td /></tr>
                  {tot.rate > 0 && <tr className="sub-total"><td colSpan={lf.length + 1} className="num">VAT {tot.rate}%</td><td className="num nowrap">{fmtNum(tot.tax)}</td><td /></tr>}
                  <tr className="sub-total"><td colSpan={lf.length + 1} className="num"><b>Tổng cộng</b></td><td className="num nowrap"><b>{fmtNum(tot.total)}</b></td><td /></tr>
                </>
              )}
            </tbody>
          </table>
        </div>
        {!dis && <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, blankLine()])}>＋ Thêm dòng</button>}
        <p className="hint small">Bỏ trống Số lượng ở mọi dòng = khách chỉ cần đơn giá (bản in không có cột Số lượng, Thành tiền). Có dòng chọn Xuất xứ thì bản in mới có cột Xuất xứ.</p>

        <div className="section-head"><span className="grow">Điều kiện (in thành khung ĐIỀU KIỆN; dòng Hiệu lực tự in theo ngày)</span></div>
        <table className="quote-conds">
          <thead><tr><th style={{ width: '32%' }}>{condF('label')?.label || 'Điều kiện'}</th><th>{condF('content')?.label || 'Nội dung'}</th><th /></tr></thead>
          <tbody>
            {conds.map((x, i) => (
              <tr key={i}>
                {['label', 'content'].map((k) => (
                  <td key={k}><CondInput field={condF(k)} value={x[k] || ''} disabled={dis} onChange={(v) => setConds((cs) => cs.map((y, j) => (j === i ? { ...y, [k]: v } : y)))} /></td>
                ))}
                <td>{!dis && <button type="button" className="btn sm danger" onClick={() => setConds((cs) => cs.filter((_, j) => j !== i))}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!dis && <button type="button" className="btn sm" onClick={() => setConds((cs) => [...cs, { label: '', content: '' }])}>＋ Thêm điều kiện</button>}

        <ErrorBox error={err} />
        <div className="form-actions">
          {!readOnly && <button className="btn primary" disabled={busy}>💾 Lưu</button>}
          {!readOnly && <button type="button" className="btn" disabled={busy} onClick={() => submit(null, 'print')}>💾 Lưu & 🖨 In</button>}
          {readOnly && rec && <button type="button" className="btn" onClick={() => openPrint(rec.id)}>🖨 In / PDF</button>}
          {rec && !readOnly && rec.status !== 'ordered' && <button type="button" className="btn success" disabled={busy} onClick={() => onSo(rec)}>➜ Khách đồng ý · Lập SO</button>}
          {!readOnly && <button type="button" className="btn" onClick={saveMyDefault} title="Báo giá mới của bạn tự điền sẵn VAT, tiền tệ, hiệu lực và các điều kiện này">📌 Lưu làm mặc định của tôi</button>}
          <button type="button" className="btn" onClick={() => onClose()}>Đóng</button>
        </div>
      </form>
      {addP && <ProspectForm onClose={(ok, pid) => { setAddP(false); if (ok && pid) setTimeout(() => pickCust(`P:${pid}`), 300); }} />}
    </Modal>
  );
}

// Ô điều kiện / nội dung: chọn trong danh sách (+ lưu lựa chọn mới vào danh sách, ☆ mặc định) hoặc gõ nội dung riêng cho báo giá này
function CondInput({ field: f, value, onChange, disabled }) {
  if (!f) return <input value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} />;
  const opts = [...new Set([...(f.options || []).map(String), ...(value ? [value] : [])])];
  return (
    <ChoiceAdd field={f} disabled={disabled} onAdded={onChange} value={value}>
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} searchable allowNew={(t) => onChange(t)} placeholder="Chọn hoặc gõ nội dung mới…">
        <option value="">-- Chọn hoặc gõ --</option>
        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
      </Select>
    </ChoiceAdd>
  );
}

// ---------- Khách đồng ý → lập SO từ báo giá (khách đang tiếp cận: tạo mã khách hàng trước) ----------
function QuoteToSo({ quote, cust, onClose }) {
  const { email, name } = useApp();
  const money = useOrderMoney('SO');
  const prospect = quote.prospectId ? cust.prospects.find((p) => p.id === quote.prospectId) : null;
  const [code, setCode] = useState(quote.partyCode || prospect?.convertedCode || '');
  if (!code && prospect) {
    return <CreateCodeModal prospect={prospect} onClose={(c) => { if (!c) return onClose(); setCode(c); }} />;
  }
  if (!code) {
    window.alert('Báo giá chưa có khách hàng có mã.');
    onClose();
    return null;
  }
  const kgOf = (l) => (/^t/i.test(String(l.unit || '')) ? n(l.qty) * 1000 : n(l.qty));
  // Đơn giá báo giá theo ĐVT của dòng → đơn giá trên SO theo đơn vị giá của SO (đ/tấn hoặc đ/kg)
  const priceOf = (l) => {
    const perKg = /^t/i.test(String(l.unit || '')) ? n(l.price) / 1000 : n(l.price);
    return Math.round(perKg * money.perUnit * 10000) / 10000;
  };
  const draft = {
    title: `từ báo giá ${quote.id}`,
    head: { company: quote.company, partyCode: code, sales: quote.owner || '', currency: quote.currency || 'VNĐ', note: `Theo báo giá ${quote.id}` },
    lines: (quote.lines || []).map((l) => ({ item: l.item, itemName: l.itemName || '', qtyKg: kgOf(l) || '', note: l.note || '', ...(money.priceKey ? { [money.priceKey]: priceOf(l) } : {}) })),
  };
  return (
    <SOForm type="SO" draft={draft} onClose={async (id) => {
      if (id) {
        try { await setQuoteStatus(quote.id, 'ordered', { email, name }, { soId: id, ...(quote.prospectId ? { partyCode: code } : {}) }); } catch { /* SO đã lập; trạng thái báo giá cập nhật lỗi không ảnh hưởng */ }
      }
      onClose(id);
    }} />
  );
}

