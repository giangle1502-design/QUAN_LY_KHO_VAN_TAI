import { useEffect, useMemo, useState } from 'react';
import { addDoc, arrayUnion, collection, deleteDoc, doc, increment, onSnapshot, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from './shim';
import { useApp } from './shim';
import { useQuery } from './shim';
import { addDays, fmtDate, norm, num, today } from './shim';
import { ColumnTable } from './shim';
import { confirmDelete, CustomFieldInputs, customValue, Empty, ErrorBox, Field, FilterBar, Modal, Stat, useRange } from './shim';
import DebtProgress, { toNoteCustomer } from './DebtProgress';

// ============================================================================
// Ghi nhận công nợ của sale: sale báo khách thanh toán / khách phản hồi gì.
// Thời gian ghi nhận = thời điểm lưu (máy chủ ghi), không sửa được → báo cáo theo sale, theo ngày.
// Nội dung sửa được (người ghi hoặc quản trị); mỗi lần sửa lưu lại bản cũ + người sửa, giờ sửa.
// ============================================================================

export const DEFAULT_ACTIONS = ['Báo khách hàng thanh toán', 'Gửi bảng đối chiếu công nợ', 'Nhắc hóa đơn quá hạn', 'Khách hẹn thanh toán', 'Khách đã chuyển khoản', 'Khách khiếu nại / chưa đồng ý số liệu', 'Khác'];
const money = (v) => Math.round(num(v)).toLocaleString('en-US');
export const noteTime = (n) => (n ? +(atOf(n) || 0) : 0);
const atOf = (n) => (n.at?.toDate ? n.at.toDate() : n.atLocal ? new Date(n.atLocal) : null);
const hm = (d) => (d ? d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '');
const dayOf = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 6e4); return z.toISOString().slice(0, 10); };
const dt = (d) => (d ? `${fmtDate(dayOf(d))} ${hm(d)}` : '');
const editAt = (n) => (n.editedAt?.toDate ? n.editedAt.toDate() : null);
const EDIT_KEYS = ['action', 'content', 'response', 'promiseDate', 'promiseAmount', 'invoices', 'custom'];
const blankNote = () => ({ action: 'Báo khách hàng thanh toán', content: '', response: '', promiseDate: '', promiseAmount: '', invoices: [], custom: {} });
const noteToForm = (n) => ({ ...blankNote(), ...Object.fromEntries(EDIT_KEYS.map((k) => [k, n[k] ?? blankNote()[k]])), promiseAmount: num(n.promiseAmount) ? String(num(n.promiseAmount)) : '' });
export const canEditNote = (n, email, isAdmin) => isAdmin || n.by === email;

// Kiểm tra + lưu: tạo mới hoặc sửa (giữ nguyên thời gian ghi nhận gốc, lưu lịch sử sửa)
function checkNote(f, fields) {
  if (!f.action) return 'Chọn hành động';
  if (!f.content.trim() && !f.response.trim()) return 'Nhập nội dung đã làm hoặc phản hồi của khách';
  const miss = fields.find((x) => x.required && !customValue(x, f.custom?.[x.key]));
  return miss ? 'Nhập ' + miss.label : '';
}
const noteBody = (f) => ({ action: f.action, content: f.content.trim(), response: f.response.trim(), promiseDate: f.promiseDate, promiseAmount: num(f.promiseAmount), invoices: f.invoices || [], custom: f.custom || {} });
async function updateNote(n, f, email, name) {
  const body = noteBody(f);
  const old = noteBody(noteToForm(n));
  if (JSON.stringify(old) === JSON.stringify(body)) return false;
  await updateDoc(doc(db, 'debtNotes', n.id), {
    ...body, editedAt: serverTimestamp(), editedBy: email, editedByName: name, editCount: increment(1),
    edits: arrayUnion({ at: new Date().toISOString(), by: email, byName: name, prev: old }),
  });
  return true;
}

// Các ô nhập của 1 ghi nhận (dùng chung cho tạo mới và sửa)
function NoteFields({ f, set, actions, fields, open }) {
  const tog = (no) => set({ invoices: f.invoices.includes(no) ? f.invoices.filter((x) => x !== no) : [...f.invoices, no] });
  const invs = [...new Set([...(open || []).map((r) => r.invoiceNo || r.voucher), ...(f.invoices || [])])].filter(Boolean);
  const remain = new Map((open || []).map((r) => [r.invoiceNo || r.voucher, r.remaining]));
  return (
    <div className="form-grid">
      <Field label="Hành động" required full><ActionPicker value={f.action} onChange={(v) => set({ action: v })} actions={actions} /></Field>
      <Field label="Khách hẹn thanh toán ngày"><input type="date" value={f.promiseDate} onChange={(e) => set({ promiseDate: e.target.value })} /></Field>
      <Field label="Số tiền khách hẹn trả"><input inputMode="numeric" value={f.promiseAmount ? Number(String(f.promiseAmount).replace(/,/g, '')).toLocaleString('en-US') : ''} onChange={(e) => set({ promiseAmount: e.target.value.replace(/[^\d]/g, '') })} placeholder="0" /></Field>
      <Field label="Sale đã làm gì" full><textarea rows={2} value={f.content} onChange={(e) => set({ content: e.target.value })} placeholder="VD: Gọi điện chị Lan kế toán, gửi bảng đối chiếu qua Zalo, nhắc HĐ 1023 quá hạn…" /></Field>
      <Field label="Phản hồi của khách hàng" full><textarea rows={2} value={f.response} onChange={(e) => set({ response: e.target.value })} placeholder="VD: Khách hẹn chuyển khoản thứ 6, đang chờ sếp duyệt…" /></Field>
      {invs.length > 0 && <Field label="Hóa đơn liên quan" full><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{invs.map((no) => <label key={no} className="nowrap"><input type="checkbox" checked={f.invoices.includes(no)} onChange={() => tog(no)} /> {no} {remain.has(no) && <span className="small">({money(remain.get(no))})</span>}</label>)}</div></Field>}
      <CustomFieldInputs fields={fields} value={f.custom} onChange={(custom) => set({ custom })} />
    </div>
  );
}

// Sửa 1 ghi nhận (mở từ báo cáo Nhật ký công nợ)
export function EditNoteModal({ n, onClose }) {
  const { email, profile, staffName, config } = useApp();
  const actions = useActions();
  const fields = config.customFields.debtNotes || [];
  const [f, setF] = useState(() => noteToForm(n));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((o) => ({ ...o, ...p }));
  const save = async () => {
    const e = checkNote(f, fields); if (e) return setErr(e);
    setBusy(true); setErr('');
    try { await updateNote(n, f, email, profile.name || staffName(email)); onClose(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={`✎ Sửa ghi nhận – ${n.customerName}`} onClose={onClose} wide>
      <p className="small">Ghi nhận lúc <b>{dt(atOf(n))}</b> bởi {n.byName}. Thời gian ghi nhận giữ nguyên; lần sửa được lưu lại (người sửa, giờ sửa, nội dung cũ).</p>
      <NoteFields f={f} set={set} actions={actions} fields={fields} />
      <EditHistory n={n} />
      <div className="form-actions" style={{ marginTop: 8 }}>
        {err && <span className="error-box" style={{ padding: '4px 8px' }}>{err}</span>}
        <button className="btn" onClick={onClose}>Hủy</button>
        <button className="btn primary" disabled={busy} onClick={save}>Lưu thay đổi</button>
      </div>
    </Modal>
  );
}

// Lịch sử các lần sửa của 1 ghi nhận
function EditHistory({ n }) {
  const list = [...(n.edits || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!list.length) return null;
  return (
    <details style={{ marginTop: 8 }}>
      <summary className="small">Đã sửa {list.length} lần — xem nội dung trước khi sửa</summary>
      <div className="table-wrap"><table className="ct-grid">
        <thead><tr><th>Giờ sửa</th><th>Người sửa</th><th>Hành động (cũ)</th><th>Sale đã làm (cũ)</th><th>Phản hồi khách (cũ)</th><th>Hẹn TT (cũ)</th><th className="num">Số tiền hẹn (cũ)</th></tr></thead>
        <tbody>{list.map((e, i) => <tr key={i}><td className="nowrap">{dt(new Date(e.at))}</td><td>{e.byName || e.by}</td><td>{e.prev?.action}</td><td>{e.prev?.content}</td><td>{e.prev?.response}</td><td>{fmtDate(e.prev?.promiseDate)}</td><td className="num">{num(e.prev?.promiseAmount) ? money(e.prev.promiseAmount) : ''}</td></tr>)}</tbody>
      </table></div>
    </details>
  );
}
const EditedMark = ({ n }) => (editAt(n) || n.editCount ? <div className="small" style={{ color: 'var(--muted)' }}>✎ đã sửa{editAt(n) ? ` ${dt(editAt(n))}` : ''}{n.editedByName && n.editedBy !== n.by ? ` (${n.editedByName})` : ''}</div> : null);

// Danh sách "Hành động": mặc định + do mọi người thêm (nút +)
export function useActions() {
  const [extra, setExtra] = useState([]);
  useEffect(() => onSnapshot(doc(db, 'debtSettings', 'debtNoteActions'), (s) => setExtra(s.data()?.list || []), () => {}), []);
  return [...new Set([...DEFAULT_ACTIONS, ...extra])];
}

// Ghi nhận trong phạm vi người dùng: sale → khách của mình; quản trị / kế toán → 90 ngày gần nhất
export function useDebtNotes() {
  const { email, isAdmin, isAccountant } = useApp();
  const all = isAdmin || isAccountant;
  return useQuery(() => (all ? query(collection(db, 'debtNotes'), where('day', '>=', addDays(today(), -90))) : query(collection(db, 'debtNotes'), where('custOwner', '==', email))), [email, all]);
}

// Hành động có ô tìm nhanh + nút "+" thêm lựa chọn mới
function ActionPicker({ value, onChange, actions }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [nv, setNv] = useState('');
  const list = actions.filter((a) => !q || norm(a).includes(norm(q)));
  const add = async () => {
    const v = nv.trim(); if (!v) return;
    await setDoc(doc(db, 'debtSettings', 'debtNoteActions'), { list: arrayUnion(v) }, { merge: true }).catch(() => {});
    onChange(v); setNv(''); setAdding(false);
  };
  return (
    <div>
      <div style={{ display: 'flex', gap: 6 }}>
        <input placeholder="🔍 Tìm nhanh" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 130 }} />
        <select value={value} onChange={(e) => onChange(e.target.value)} style={{ flex: 1 }}>
          <option value="">-- Chọn --</option>
          {list.map((a) => <option key={a} value={a}>{a}</option>)}
          {value && !list.includes(value) && <option value={value}>{value}</option>}
        </select>
        <button type="button" className="btn sm" title="Thêm lựa chọn mới" onClick={() => setAdding(!adding)}>+</button>
      </div>
      {adding && <div style={{ display: 'flex', gap: 6, marginTop: 6 }}><input autoFocus value={nv} onChange={(e) => setNv(e.target.value)} placeholder="Hành động mới" onKeyDown={(e) => e.key === 'Enter' && add()} style={{ flex: 1 }} /><button type="button" className="btn sm primary" onClick={add}>Thêm</button></div>}
    </div>
  );
}

// Ghi nhận cho 1 khách (mở từ thẻ khách ở tab Theo hóa đơn)
export function NoteModal({ c, notes, onClose }) {
  const { email, profile, staffName, config, isAdmin } = useApp();
  const actions = useActions();
  const fields = config.customFields.debtNotes || [];
  const open = c.list.filter((r) => num(r.remaining) > 0);
  const [f, setF] = useState(blankNote);
  const [editing, setEditing] = useState(null); // ghi nhận đang sửa
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((o) => ({ ...o, ...p }));
  const ck = c.list[0]?.customerKey || '';
  const hist = notes.filter((n) => n.entity === c.entity && n.customerKey === ck).sort((a, b) => (atOf(b) || 0) - (atOf(a) || 0));
  const name = profile.name || staffName(email);
  const startEdit = (n) => { setEditing(n); setF(noteToForm(n)); setErr(''); };
  const cancelEdit = () => { setEditing(null); setF(blankNote()); setErr(''); };
  const save = async () => {
    const e = checkNote(f, fields); if (e) return setErr(e);
    setBusy(true); setErr('');
    try {
      if (editing) { await updateNote(editing, f, email, name); cancelEdit(); setBusy(false); return; }
      const now = new Date();
      await addDoc(collection(db, 'debtNotes'), {
        entity: c.entity, customerKey: ck, customerName: c.customerName, custOwner: c.ownerEmail || email,
        by: email, byName: name, at: serverTimestamp(), atLocal: now.toISOString(), day: dayOf(now),
        ...noteBody(f), debtAtNote: c.remaining, lateAtNote: c.late,
      });
      onClose();
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={`📝 Ghi nhận công nợ – ${c.customerName}`} onClose={onClose} wide>
      <p className="small">Còn nợ <b>{money(c.remaining)}</b>{c.late > 0 && <> · quá hạn <b style={{ color: 'var(--red)' }}>{money(c.late)}</b></>}. Thời gian ghi nhận là lúc bấm Lưu (không đổi khi sửa) — dùng cho báo cáo theo sale, theo ngày.</p>
      {editing && <div className="warn-box" style={{ marginBottom: 8 }}>✎ Đang sửa ghi nhận lúc <b>{dt(atOf(editing))}</b> của {editing.byName}. <button type="button" className="btn sm" onClick={cancelEdit}>Hủy sửa – tạo ghi nhận mới</button></div>}
      <NoteFields f={f} set={set} actions={actions} fields={fields} open={open} />
      {editing && <EditHistory n={editing} />}
      <div className="form-actions" style={{ marginTop: 8 }}>
        {err && <span className="error-box" style={{ padding: '4px 8px' }}>{err}</span>}
        <button className="btn primary" disabled={busy} onClick={save}>{editing ? 'Lưu thay đổi' : 'Lưu ghi nhận'}</button>
      </div>
      <h3 className="section-title" style={{ marginTop: 14 }}>Lịch sử ghi nhận ({hist.length})</h3>
      {!hist.length ? <p className="small">Chưa có ghi nhận nào.</p> : (
        <div className="table-wrap"><table className="ct-grid">
          <thead><tr><th>Thời gian</th><th>Người ghi</th><th>Hành động</th><th>Sale đã làm</th><th>Phản hồi khách</th><th>Hẹn TT</th><th className="num">Số tiền hẹn</th><th /></tr></thead>
          <tbody>{hist.map((n) => (
            <tr key={n.id} style={editing?.id === n.id ? { background: 'var(--primary-soft)' } : undefined}><td className="nowrap">{dt(atOf(n))}<EditedMark n={n} /></td><td>{n.byName}</td><td>{n.action}</td><td>{n.content}{n.invoices?.length ? <div className="small">HĐ: {n.invoices.join(', ')}</div> : null}</td><td>{n.response}</td><td>{fmtDate(n.promiseDate)}</td><td className="num">{n.promiseAmount ? money(n.promiseAmount) : ''}</td>
              <td className="nowrap">
                {canEditNote(n, email, isAdmin) && <button className="btn sm" onClick={() => startEdit(n)}>✎ Sửa</button>}{' '}
                {isAdmin && <button className="btn sm danger" onClick={async () => { if (await confirmDelete('Xóa ghi nhận này?')) deleteDoc(doc(db, 'debtNotes', n.id)); }}>Xóa</button>}
              </td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}

// Dòng tóm tắt ghi nhận mới nhất trên thẻ khách
export function LastNote({ notes }) {
  if (!notes.length) return null;
  const n = notes.reduce((a, b) => ((atOf(b) || 0) > (atOf(a) || 0) ? b : a));
  return <div className="small" style={{ marginTop: 4 }}>📝 <b>{dt(atOf(n))}</b> · {n.byName}: {n.action}{n.response ? <> — <i>KH: {n.response}</i></> : n.content ? ` — ${n.content}` : ''}{n.promiseDate ? ` · hẹn TT ${fmtDate(n.promiseDate)}` : ''}</div>;
}

// ----------------------------------------------------------------------------
// Báo cáo: sale đã làm gì, khách phản hồi gì — theo sale, theo ngày
export default function DebtNoteReport({ staffFilter }) {
  const { email, isAdmin, isAccountant, staffName, config } = useApp();
  const all = isAdmin || isAccountant;
  const [range, setRange] = useRange('7 ngày');
  const [staff, setStaff] = useState(staffFilter || '');
  useEffect(() => setStaff(staffFilter || ''), [staffFilter]);
  const fields = config.customFields.debtNotes || [];
  const [edit, setEdit] = useState(null);
  const [view, setView] = useState('cust'); // cust = theo khách hàng, notes = theo lần ghi nhận
  const [openCust, setOpenCust] = useState(null);
  // lấy thêm 6 tháng trước kỳ để đếm tổng số lần nhắc của từng khách
  const { data, loading, error } = useQuery(
    () => (all ? query(collection(db, 'debtNotes'), where('day', '>=', addDays(range.from, -180))) : query(collection(db, 'debtNotes'), where('by', '==', email))),
    [all, email, range.from]
  );
  const rows = useMemo(() => data.filter((n) => n.day >= range.from && n.day <= range.to && (!staff || n.by === staff)).sort((a, b) => (atOf(b) || 0) - (atOf(a) || 0)), [data, range, staff]);
  // Tổng hợp theo sale × ngày
  const sum = useMemo(() => {
    const m = new Map();
    rows.forEach((n) => {
      const k = n.by + '|' + n.day;
      if (!m.has(k)) m.set(k, { k, by: n.by, byName: n.byName, day: n.day, n: 0, cust: new Set(), promised: 0, debt: 0, resp: 0 });
      const x = m.get(k); x.n++; x.cust.add(n.entity + n.customerKey); x.promised += num(n.promiseAmount); if (n.response) x.resp++;
    });
    return [...m.values()].map((x) => ({ ...x, cust: x.cust.size })).sort((a, b) => b.day.localeCompare(a.day) || String(a.byName).localeCompare(String(b.byName)));
  }, [rows]);
  const promised = rows.reduce((t, n) => t + num(n.promiseAmount), 0);

  const cols = [
    { k: 'at', l: 'Thời gian ghi nhận', v: (n) => dt(atOf(n)) },
    { k: 'day', l: 'Ngày', v: (n) => fmtDate(n.day) },
    { k: 'by', l: 'Sale', v: (n) => n.byName || staffName(n.by) },
    { k: 'entity', l: 'Pháp nhân', v: (n) => n.entity },
    { k: 'cust', l: 'Khách hàng', v: (n) => n.customerName },
    { k: 'action', l: 'Hành động', v: (n) => n.action },
    { k: 'content', l: 'Sale đã làm', v: (n) => n.content },
    { k: 'response', l: 'Phản hồi khách hàng', v: (n) => n.response },
    { k: 'inv', l: 'Hóa đơn', v: (n) => (n.invoices || []).join(', ') },
    { k: 'pdate', l: 'Hẹn thanh toán', v: (n) => fmtDate(n.promiseDate) },
    { k: 'pamt', l: 'Số tiền hẹn', v: (n) => num(n.promiseAmount), num: true, render: (n) => (num(n.promiseAmount) ? money(n.promiseAmount) : '') },
    { k: 'debt', l: 'Còn nợ lúc ghi', v: (n) => num(n.debtAtNote), num: true },
    { k: 'late', l: 'Quá hạn lúc ghi', v: (n) => num(n.lateAtNote), num: true },
    { k: 'edited', l: 'Sửa lần cuối', v: (n) => (editAt(n) ? `${dt(editAt(n))} – ${n.editedByName || n.editedBy || ''}` : '') },
    ...fields.map((f) => ({ k: 'cf_' + f.key, l: f.label, v: (n) => customValue(f, n.custom?.[f.key]) })),
  ];
  return (
    <>
      <FilterBar range={range} setRange={setRange} staff={staff} setStaff={all ? setStaff : undefined} />
      <ErrorBox error={error} />
      <div className="stats">
        <Stat label="Số lần ghi nhận" value={rows.length.toLocaleString('en-US')} />
        <Stat label="Số khách đã liên hệ" value={new Set(rows.map((n) => n.entity + n.customerKey)).size.toLocaleString('en-US')} />
        <Stat label="Có phản hồi của khách" value={rows.filter((n) => n.response).length.toLocaleString('en-US')} tone="green" />
        <Stat label="Tiền khách hẹn trả" value={money(promised)} tone="amber" />
      </div>
      <div className="presets" style={{ margin: '4px 0 10px' }}>
        <button className={'chip' + (view === 'cust' ? ' on' : '')} onClick={() => setView('cust')}>👥 Theo khách hàng</button>
        <button className={'chip' + (view === 'notes' ? ' on' : '')} onClick={() => setView('notes')}>🗒 Theo lần ghi nhận</button>
      </div>
      {view === 'cust' ? (loading ? <p className="small">Đang tải…</p> : <DebtProgress notes={data} range={range} staff={staff} onOpen={setOpenCust} />)
        : loading ? <p className="small">Đang tải…</p> : !rows.length ? <Empty text="Chưa có ghi nhận trong khoảng ngày này" /> : (
        <>
          <h3 className="section-title">Tổng hợp theo sale, theo ngày</h3>
          <div className="table-wrap" style={{ marginBottom: 14 }}><table className="ct-grid">
            <thead><tr><th>Ngày</th><th>Sale</th><th className="num">Số ghi nhận</th><th className="num">Số khách</th><th className="num">Có phản hồi</th><th className="num">Tiền hẹn trả</th></tr></thead>
            <tbody>{sum.map((x) => <tr key={x.k}><td>{fmtDate(x.day)}</td><td>{x.byName || staffName(x.by)}</td><td className="num">{x.n}</td><td className="num">{x.cust}</td><td className="num">{x.resp}</td><td className="num">{money(x.promised)}</td></tr>)}</tbody>
          </table></div>
          <h3 className="section-title">Chi tiết ghi nhận</h3>
          <ColumnTable id="debtNotes" columns={cols} rows={rows} exportName="NhatKy_CongNo" empty="Không có dòng phù hợp"
            actions={(n) => (canEditNote(n, email, isAdmin) ? <button className="btn sm" onClick={() => setEdit(n)}>✎ Sửa</button> : null)} />
        </>
      )}
      {edit && <EditNoteModal n={edit} onClose={() => setEdit(null)} />}
      {openCust && <NoteModal c={toNoteCustomer(openCust)} notes={data.filter((n) => (n.entity || '') + '|' + (n.customerKey || '') === openCust.key)} onClose={() => setOpenCust(null)} />}
    </>
  );
}
