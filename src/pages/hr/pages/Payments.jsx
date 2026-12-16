import Select from '../../../components/Select';
import { useState } from 'react';
import Attachments, { LineFiles } from '../components/Attachments';
import { collection, query, where } from 'firebase/firestore';
import { db, SUPER_ADMINS } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { addRecord, patchRecord } from '../lib/data';
import { buildSteps, canAct, firstLog, OPEN, resubmit, stepWho, supplement, watchersOf } from '../lib/flow';
import { notify } from '../lib/notify';
import { moneyToWords } from '../lib/money';
import { roleLabel } from '../lib/roles';
import { fmtDate, fmtDT, fmtInt, norm, num, today } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import Approval from '../components/Approval';
import { CustomInputs, customCols, SelectAdd, useFieldDefs } from '../components/Fields';
import { Empty, ErrorBox, Field, Modal, StatusBadge, Tabs } from '../components/ui';
import DataTable, { fieldColumns } from '../components/DataTable';

export const COST_TYPES = ['Thuê xe ngoài', 'Xăng dầu', 'Cầu đường / phí BOT', 'Gửi xe', 'Vé máy bay / tàu / xe', 'Lưu trú', 'Ăn uống', 'Tiếp khách', 'Khác'];
export const PAY_METHODS = ['Chuyển khoản', 'Tiền mặt'];

export function usePayments() {
  const { email, can } = useApp();
  const all = can('viewAllPayments') || can('payPayments');
  return useQuery(() => (all ? collection(db, 'paymentRequests') : query(collection(db, 'paymentRequests'), where('watchers', 'array-contains', email))), [email, all]);
}

const newCode = () => {
  const d = today().replace(/-/g, '');
  return `TT-${d}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
};
export const itemsTotal = (items) => (items || []).reduce((s, it) => s + num(it.amount), 0);

// Tạo đề nghị thanh toán (dùng chung cho trang này và khi kết thúc chuyến công tác)
export async function createPayment({ items, reason, advance, method, bank, trip, profile, me, email, employees, perms, custom, attachments }) {
  const total = itemsTotal(items);
  const code = newCode();
  const steps = buildSteps(perms.flows.payment, { ...me, email }, { days: total, employees, superAdmins: SUPER_ADMINS, roleLabel });
  const id = await addRecord('paymentRequests', {
    code, ownerEmail: email, ownerName: profile.name, company: me?.company || '', departmentId: me?.departmentId || '',
    reason, items: items.filter((it) => num(it.amount) > 0).map((it) => ({ type: it.type || 'Khác', content: (it.content || '').trim(), invoice: (it.invoice || '').trim(), amount: num(it.amount), files: it.files || [] })),
    total, advance: num(advance), payable: total - num(advance), method: method || 'Chuyển khoản', bank: (bank || '').trim(),
    custom: custom || {}, attachments: attachments || [], tripId: trip?.id || '', tripLabel: trip ? `${trip.toPlace} · ${fmtDate(trip.start)}` : '',
    steps, currentStep: 0, status: 'Chờ duyệt', round: 1, watchers: watchersOf(email, steps), history: firstLog(profile),
  }, profile);
  return { id, code };
}

// Bảng nhập các khoản chi
export function CostLines({ items, onChange }) {
  const set = (i, p) => onChange(items.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="table-wrap">
      <table className="cost-lines">
        <thead><tr><th>Loại chi phí</th><th>Nội dung</th><th>Số HĐ / chứng từ · ảnh</th><th className="num">Số tiền (VND)</th><th></th></tr></thead>
        <tbody>
          {items.map((it, i) => (
            <tr key={i}>
              <td style={{ minWidth: 170 }}><SelectAdd listKey="costTypes" defaults={COST_TYPES} value={it.type} onChange={(v) => set(i, { type: v })} /></td>
              <td><input value={it.content || ''} onChange={(e) => set(i, { content: e.target.value })} placeholder="VD: Thuê xe 7 chỗ Nhà xe Phương Nam" /></td>
              <td style={{ minWidth: 170 }}><input value={it.invoice || ''} onChange={(e) => set(i, { invoice: e.target.value })} style={{ width: 120 }} />
                <LineFiles value={it.files || []} onChange={(files) => set(i, { files })} /></td>
              <td><input className="money-cell" inputMode="numeric" value={it.amount ? fmtInt(it.amount) : ''} placeholder="0" onChange={(e) => set(i, { amount: num(e.target.value.replace(/[^\d,]/g, '')) })} /></td>
              <td><button type="button" className="btn sm ghost" onClick={() => onChange(items.filter((_, j) => j !== i))}>✕</button></td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={3}><button type="button" className="btn sm" onClick={() => onChange([...items, { type: 'Khác', content: '', invoice: '', amount: 0 }])}>+ Thêm khoản chi</button></td>
          <td className="num"><b>{fmtInt(itemsTotal(items))}</b></td><td></td></tr></tfoot>
      </table>
    </div>
  );
}

export default function Payments() {
  const { email, roles, can, empName } = useApp();
  const { data, error } = usePayments();
  const cfP = useFieldDefs('payments');
  const canPay = can('payPayments');
  const seeAll = can('viewAllPayments') || canPay;
  const [tab, setTab] = useState('mine');
  const [q, setQ] = useState('');
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);
  const todo = data.filter((d) => canAct(d, email, roles));
  const toPay = data.filter((d) => d.status === 'Đã duyệt');
  const base = tab === 'mine' ? data.filter((d) => d.ownerEmail === email) : tab === 'todo' ? todo : tab === 'pay' ? toPay : data;
  const rows = base.filter((d) => !q || norm(`${d.code} ${d.ownerName} ${d.reason} ${d.tripLabel}`).includes(norm(q)))
    .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const viewing = view && data.find((d) => d.id === view);
  const doExport = () => exportSheets(`DeNghiThanhToan_${today()}`, {
    'Đề nghị thanh toán': rows.map((d) => ({ Số: d.code, 'Người đề nghị': d.ownerName, 'Công ty': d.company, 'Nội dung': d.reason, 'Chuyến công tác': d.tripLabel || '', 'Tổng chi': d.total, 'Đã tạm ứng': d.advance, 'Còn thanh toán': d.payable, 'Hình thức': d.method, 'Tài khoản': d.bank, 'Trạng thái': d.status, 'Ngày thanh toán': fmtDate(d.paidDate) })),
    'Chi tiết': rows.flatMap((d) => (d.items || []).map((it) => ({ Số: d.code, 'Người đề nghị': d.ownerName, Loại: it.type, 'Nội dung': it.content, 'Chứng từ': it.invoice, 'Số tiền': it.amount }))),
  });
  return (
    <>
      <div className="page-head">
        <h1>💳 Đề nghị thanh toán</h1>
        <div className="actions"><button className="btn" onClick={doExport} title="Xuất kèm chi tiết từng khoản chi">⬇ Excel chi tiết</button><button className="btn primary" onClick={() => setForm({})}>+ Đề nghị thanh toán</button></div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['mine', 'Của tôi'], ['todo', 'Chờ tôi duyệt', todo.length], ...(canPay ? [['pay', 'Chờ thanh toán', toPay.length]] : []), ...(seeAll ? [['all', 'Tất cả']] : [])]} />
      <ErrorBox error={error} />
      <div className="filters"><input placeholder="Tìm số, người đề nghị, nội dung…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <DataTable id="payments" rows={rows} exportName={`DeNghiThanhToan_${today()}`} empty="Chưa có đề nghị thanh toán"
        columns={[
          { key: 'code', label: 'Số', nowrap: true, value: (d) => d.code, render: (d) => <><b>{d.code}</b><div className="small">{fmtDT(d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : '')}</div></>, sort: (d) => d.createdAt?.seconds || 0 },
          { key: 'owner', label: 'Người đề nghị', value: (d) => d.ownerName, render: (d) => <>{d.ownerName}<div className="small">{d.company}</div></> },
          { key: 'company', label: 'Công ty', hidden: true, value: (d) => d.company || '' },
          { key: 'reason', label: 'Nội dung', value: (d) => d.reason, render: (d) => <>{d.reason}{d.tripLabel && <div className="small">🧳 {d.tripLabel}</div>}</> },
          { key: 'trip', label: 'Chuyến công tác', hidden: true, value: (d) => d.tripLabel || '' },
          { key: 'total', label: 'Tổng chi', num: true, value: (d) => d.total || 0, render: (d) => fmtInt(d.total) },
          { key: 'advance', label: 'Tạm ứng', num: true, value: (d) => d.advance || 0, render: (d) => (d.advance ? fmtInt(d.advance) : '') },
          { key: 'payable', label: 'Còn thanh toán', num: true, value: (d) => d.payable || 0, render: (d) => <><b style={{ color: d.payable < 0 ? 'var(--red)' : undefined }}>{fmtInt(d.payable)}</b>{d.payable < 0 && <div className="small">NV hoàn ứng</div>}</> },
          { key: 'method', label: 'Hình thức', hidden: true, value: (d) => d.method || '' },
          { key: 'bank', label: 'Tài khoản nhận', hidden: true, value: (d) => d.bank || '' },
          { key: 'att', label: 'Chứng từ', num: true, value: (d) => (d.attachments || []).length, render: (d) => ((d.attachments || []).length ? `📎 ${d.attachments.length}` : '') },
          { key: 'status', label: 'Trạng thái', value: (d) => d.status, render: (d) => <><StatusBadge s={d.status} />{OPEN.includes(d.status) && <div className="small">{stepWho(d.steps?.[d.currentStep], empName)}</div>}</> },
          { key: 'paid', label: 'Ngày thanh toán', hidden: true, value: (d) => fmtDate(d.paidDate), sort: (d) => d.paidDate || '' },
          ...fieldColumns(cfP, empName),
        ]}
        actions={(d) => <>
          {canAct(d, email, roles) ? <button className="btn sm primary" onClick={() => setView(d.id)}>Duyệt</button> : <button className="btn sm" onClick={() => setView(d.id)}>Xem</button>}
          {d.ownerEmail === email && d.status === 'Chờ bổ sung' && <>{' '}<button className="btn sm primary" onClick={() => setForm(d)}>Sửa & gửi lại</button></>}
          {d.ownerEmail === email && ['Chờ duyệt', 'Đang duyệt', 'Đã duyệt'].includes(d.status) && <>{' '}<button className="btn sm" title="Sửa số tiền, thêm khoản chi và gửi lại cho sếp duyệt (không cần chờ sếp trả lại)" onClick={() => setForm(d)}>✏️ Sửa / bổ sung</button></>}
          {d.ownerEmail === email && d.status !== 'Đã thanh toán' && d.status !== 'Đã hủy' && <>{' '}<button className="btn sm" title="Bổ sung chứng từ (ảnh / PDF) bất cứ lúc nào trước khi thanh toán" onClick={() => setView(d.id)}>📎 Chứng từ</button></>}
        </>} />
      {form && <PaymentForm initial={form} onClose={() => setForm(null)} />}
      {viewing && <PaymentView d={viewing} onClose={() => setView(null)} />}
    </>
  );
}

// Tóm tắt thay đổi khi bổ sung để sếp duyệt nhanh
function diffSummary(o, n) {
  const out = [];
  if ((o.total || 0) !== n.total) out.push(`Tổng chi ${fmtInt(o.total)} → ${fmtInt(n.total)} (${n.total - (o.total || 0) > 0 ? '+' : ''}${fmtInt(n.total - (o.total || 0))})`);
  if ((o.advance || 0) !== n.advance) out.push(`Tạm ứng ${fmtInt(o.advance)} → ${fmtInt(n.advance)}`);
  const key = (it) => `${it.type}|${(it.content || '').trim()}|${(it.invoice || '').trim()}|${num(it.amount)}`;
  const ok = new Set((o.items || []).map(key)), nk = new Set(n.items.map(key));
  const add = n.items.filter((it) => !ok.has(key(it))), del = (o.items || []).filter((it) => !nk.has(key(it)));
  if (add.length) out.push('Thêm/sửa: ' + add.map((it) => `${it.content || it.type} ${fmtInt(it.amount)}`).join('; '));
  if (del.length) out.push('Bỏ/thay: ' + del.map((it) => `${it.content || it.type} ${fmtInt(it.amount)}`).join('; '));
  if ((o.reason || '') !== n.reason) out.push('Đổi nội dung thanh toán');
  const na = (n.attachments || []).length - (o.attachments || []).length;
  if (na) out.push(`${na > 0 ? 'Thêm' : 'Bớt'} ${Math.abs(na)} chứng từ`);
  if ((o.method || '') !== n.method || (o.bank || '') !== n.bank) out.push('Đổi hình thức / tài khoản nhận');
  return out.join(' · ') || 'Không đổi số liệu';
}

function PaymentForm({ initial, onClose }) {
  const { email, me, profile, employees, perms } = useApp();
  const isResubmit = !!initial.id;
  // Bổ sung khi đang duyệt / đã duyệt (sếp chưa trả lại): gửi thẳng cho người duyệt, kèm tóm tắt thay đổi
  const isSupp = isResubmit && initial.status !== 'Chờ bổ sung';
  const [suppNote, setSuppNote] = useState('');
  const cf = useFieldDefs('payments');
  const [f, setF] = useState({ reason: '', items: [{ type: 'Khác', content: '', invoice: '', amount: 0 }], advance: 0, method: 'Chuyển khoản', bank: '', custom: {}, attachments: [], ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const total = itemsTotal(f.items);
  const submit = async (e) => {
    e.preventDefault();
    if (!total) return setErr('Nhập ít nhất một khoản chi có số tiền.');
    setBusy(true); setErr('');
    try {
      if (isSupp) {
        const items = f.items.filter((it) => num(it.amount) > 0).map((it) => ({ ...it, amount: num(it.amount) }));
        const next = { reason: f.reason.trim(), items, total, advance: num(f.advance), payable: total - num(f.advance), method: f.method, bank: f.bank.trim(), custom: f.custom || {}, attachments: f.attachments || [] };
        const summary = diffSummary(initial, next);
        const prev = { reason: initial.reason || '', items: initial.items || [], total: initial.total || 0, advance: initial.advance || 0, payable: initial.payable || 0, attachments: (initial.attachments || []).length, status: initial.status };
        const step = await supplement('paymentRequests', initial, next, suppNote.trim(), summary, prev, profile);
        await notify([...(step?.approvers || []), step?.approver].filter(Boolean), { title: `${profile.name} bổ sung đề nghị thanh toán ${initial.code}`, body: summary, link: '/nhan-su/thanh-toan' }, profile).catch(() => {});
      } else if (isResubmit) {
        await resubmit('paymentRequests', initial, { reason: f.reason.trim(), items: f.items.filter((it) => num(it.amount) > 0), total, advance: num(f.advance), payable: total - num(f.advance), method: f.method, bank: f.bank.trim(), custom: f.custom || {}, attachments: f.attachments || [] }, 'Đã bổ sung', profile);
      } else await createPayment({ items: f.items, reason: f.reason.trim(), advance: f.advance, method: f.method, bank: f.bank, profile, me, email, employees, perms, custom: f.custom, attachments: f.attachments });
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={isSupp ? `Bổ sung đề nghị ${initial.code}` : isResubmit ? `Sửa & gửi lại ${initial.code}` : 'Đề nghị thanh toán'} onClose={onClose} wide>
      <form onSubmit={submit}>
        {isResubmit && initial.returnNote && <div className="warn-box">Người duyệt yêu cầu: {initial.returnNote}</div>}
        {isSupp && <div className="warn-box">Sửa / bổ sung rồi bấm <b>Gửi bổ sung</b>: {initial.status === 'Đã duyệt' ? 'đề nghị đã duyệt sẽ quay lại người duyệt cuối (sếp)' : 'người đang duyệt'} duyệt lại theo nội dung bổ sung. Người duyệt thấy rõ phần thay đổi (tổng tiền cũ → mới, khoản thêm / bỏ).</div>}
        <div className="form-grid">
          <Field label="Nội dung thanh toán" required full><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required placeholder="VD: Thanh toán chi phí công tác Bình Dương 06/11" /></Field>
        </div>
        <CostLines items={f.items} onChange={(items) => setF({ ...f, items })} />
        <div className="attach-panel">
          <b>📎 Chứng từ đính kèm</b> <span className="small">hóa đơn, biên nhận… chọn nhiều ảnh / PDF một lần · chưa có thì gửi trước, bổ sung sau</span>
          <Attachments value={f.attachments || []} onChange={(attachments) => setF({ ...f, attachments })} profile={profile} refInfo={{ refColl: 'paymentRequests' }} />
        </div>
        <div className="form-grid" style={{ marginTop: 10 }}>
          <Field label="Đã tạm ứng (VND)"><input inputMode="numeric" value={f.advance ? fmtInt(f.advance) : ''} placeholder="0" onChange={(e) => setF({ ...f, advance: num(e.target.value.replace(/[^\d,]/g, '')) })} /></Field>
          <Field label="Còn đề nghị thanh toán"><input readOnly value={fmtInt(total - num(f.advance))} /></Field>
          <Field label="Hình thức nhận"><SelectAdd listKey="payMethods" defaults={PAY_METHODS} value={f.method} onChange={(v) => setF({ ...f, method: v })} /></Field>
          <Field label="Tài khoản nhận (nếu chuyển khoản)"><input value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })} placeholder="Ngân hàng – số tài khoản – tên" /></Field>
          <CustomInputs entity="payments" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
        </div>
        <p className="small">Bằng chữ: <i>{moneyToWords(total - num(f.advance))}</i>{total - num(f.advance) < 0 ? ' (nhân viên hoàn lại tạm ứng)' : ''}. Chứng từ gốc nộp cho Kế toán.</p>

        {isSupp && <Field label="Ghi chú bổ sung (gửi kèm cho sếp)" full><input value={suppNote} onChange={(e) => setSuppNote(e.target.value)} placeholder="VD: Bổ sung hóa đơn xăng ngày 08/11, phát sinh phí cầu đường" /></Field>}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>{isSupp ? 'Gửi bổ sung' : isResubmit ? 'Gửi lại' : 'Gửi duyệt'}</button></div>
      </form>
    </Modal>
  );
}

function PaymentView({ d, onClose }) {
  const { can, profile, config, empName, deptName } = useApp();
  const [paidDate, setPaidDate] = useState(today());
  const [err, setErr] = useState('');
  const pay = async () => {
    try { await patchRecord('paymentRequests', d.id, { status: 'Đã thanh toán', paidDate, paidBy: profile.email, paidByName: profile.name }, profile); onClose(); } catch (e) { setErr(e.message); }
  };
  const { email } = useApp();
  const canAttach = d.status !== 'Đã thanh toán' && (d.ownerEmail === email || can('payPayments'));
  const setAtt = async (attachments) => { try { await patchRecord('paymentRequests', d.id, { attachments }, profile); } catch (e) { setErr(e.message); } };
  const lastBy = (key) => (d.steps || []).filter((s) => s.status === 'Đã duyệt').slice(key === 'last' ? -1 : 0, key === 'last' ? undefined : 1)[0];
  return (
    <Modal title={`${d.code} · ${d.ownerName}`} onClose={onClose} wide>
      {d.lastSupplement && OPEN.includes(d.status) && (
        <div className="warn-box" style={{ marginBottom: 10 }}>
          <b>✏️ Đã bổ sung</b> bởi {d.lastSupplement.byName} lúc {fmtDT(d.lastSupplement.at)}{d.lastSupplement.prevStatus === 'Đã duyệt' ? ' (sau khi đã duyệt)' : ''}:
          <div>{d.lastSupplement.summary}</div>
          {d.lastSupplement.note && <div className="small">Ghi chú: {d.lastSupplement.note}</div>}
        </div>
      )}
      <div className="print-doc" id="print-doc">
        <div className="doc-head"><b>{config.companyNames?.[d.company] || d.company}</b></div>
        <h2 className="doc-title">GIẤY ĐỀ NGHỊ THANH TOÁN</h2>
        <div className="doc-sub">Số: {d.code}</div>
        <p>Họ tên người đề nghị: <b>{d.ownerName}</b>{d.departmentId ? ` — Bộ phận: ${deptName(d.departmentId)}` : ''}</p>
        <p>Nội dung thanh toán: {d.reason}{d.tripLabel ? ` (Công tác ${d.tripLabel})` : ''}</p>
        <table className="doc-table">
          <thead><tr><th>STT</th><th>Loại chi phí</th><th>Nội dung</th><th>Chứng từ</th><th className="num">Số tiền</th></tr></thead>
          <tbody>{(d.items || []).map((it, i) => <tr key={i}><td>{i + 1}</td><td>{it.type}</td><td>{it.content}</td><td>{it.invoice}{(it.files || []).length > 0 && <LineFiles value={it.files} readOnly />}</td><td className="num">{fmtInt(it.amount)}</td></tr>)}</tbody>
          <tfoot>
            <tr><td colSpan={4}>Tổng chi</td><td className="num"><b>{fmtInt(d.total)}</b></td></tr>
            <tr><td colSpan={4}>Đã tạm ứng</td><td className="num">{fmtInt(d.advance)}</td></tr>
            <tr><td colSpan={4}><b>{d.payable < 0 ? 'Nhân viên hoàn lại' : 'Số tiền đề nghị thanh toán'}</b></td><td className="num"><b>{fmtInt(Math.abs(d.payable))}</b></td></tr>
          </tfoot>
        </table>
        <p>Bằng chữ: <i>{moneyToWords(Math.abs(d.payable))}</i></p>
        <p>Hình thức: {d.method}{d.bank ? ` — ${d.bank}` : ''}</p>
        <div className="sign-row">
          <div><b>Người đề nghị</b><span>{d.ownerName}</span></div>
          <div><b>Người duyệt</b><span>{lastBy('first')?.byName || ''}</span></div>
          <div><b>Kế toán</b><span>{d.paidByName || ''}</span></div>
          <div><b>Giám đốc</b><span>{(d.steps || []).find((s) => (s.roles || []).includes('giam_doc') && s.status === 'Đã duyệt')?.byName || ''}</span></div>
        </div>
      </div>
      <div className="actions" style={{ margin: '10px 0' }}><button className="btn sm" onClick={() => window.print()}>🖨 In giấy đề nghị</button></div>
      <b className="small">Chứng từ đính kèm ({(d.attachments || []).length}){canAttach ? ' — bổ sung được đến khi Kế toán xác nhận thanh toán' : ''}</b>
      <Attachments value={d.attachments || []} onChange={setAtt} profile={profile} refInfo={{ refColl: 'paymentRequests', refId: d.id }} readOnly={!canAttach} />
      {d.status === 'Đã duyệt' && can('payPayments') && (
        <div className="approve-box" style={{ marginBottom: 10 }}>
          <b>Kế toán xác nhận đã thanh toán {fmtInt(Math.abs(d.payable))} đ{d.payable < 0 ? ' (nhân viên hoàn ứng)' : ''}</b>
          <div className="inline-add"><input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} /><button className="btn primary" onClick={pay}>✓ Đã thanh toán</button></div>
        </div>
      )}
      {d.status === 'Đã thanh toán' && <div className="ok-box">Đã thanh toán ngày {fmtDate(d.paidDate)} bởi {d.paidByName || empName(d.paidBy)}</div>}
      {err && <div className="error-box">{err}</div>}
      <Approval coll="paymentRequests" d={d} onDone={onClose} />
    </Modal>
  );
}
