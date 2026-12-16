import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ColumnTable, confirmDelete, ErrorBox, fmtDate, fmtMoney, FilterBar, num, removeDoc, SaleSelect, scopedQuery, Stat, useApp, useQuery, useRange } from './shim';
import Receivables from './Receivables';
import DebtAnalysis from './DebtAnalysis';
import InvoiceDebts from './InvoiceDebts';
import DebtNoteReport from './DebtNotes';
import PaymentForm, { blankPayment } from './PaymentForm';

// ============================================================================
// 💼 Sale control › Công nợ & Thu tiền (chép từ app Sale control, giữ nguyên cách làm):
//  • Kế toán nhập file MISA (tuổi nợ hoặc chi tiết theo hóa đơn) cho từng pháp nhân VAP / PLA.
//  • Sale thấy công nợ khách của mình, ghi nhận đã báo khách / phản hồi / ngày khách hẹn trả, gửi bảng đối chiếu, ghi thu tiền.
//  • Quản trị, kế toán, sale quản lý thấy mọi sale + Phân tích tuần (so sánh 2 ngày số liệu, xuất Excel).
// ============================================================================

const TABS = [
  ['acc', 'Công nợ (số liệu kế toán)'],
  ['inv', '🧾 Theo hóa đơn'],
  ['notes', '📝 Nhật ký công nợ'],
  ['ana', '📈 Phân tích công nợ', 'all'],
  ['pay', '💰 Phiếu thu', 'pay'],
];

export default function Debts() {
  const { isAdmin, isAccountant } = useApp();
  const seeAll = isAdmin || isAccountant;
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') || 'acc';
  const setTab = (k) => { const p = new URLSearchParams(sp); p.set('tab', k); setSp(p, { replace: true }); };
  const [staff, setStaff] = useState('');
  const [edit, setEdit] = useState(null);
  const [outstanding, setOutstanding] = useState(0);
  // Kế toán chỉ nhập & xem số liệu, không ghi thu tiền
  const tabs = TABS.filter(([, , need]) => !need || (need === 'all' && seeAll) || (need === 'pay' && !isAccountant));
  const cur = tabs.some(([k]) => k === tab) ? tab : 'acc';
  return (
    <div>
      <div className="page-head">
        <h1>💰 Công nợ & Thu tiền</h1>
        <div className="actions">
          {!isAccountant && <button className="btn primary" onClick={() => setEdit(blankPayment())}>＋ Ghi thu tiền</button>}
        </div>
      </div>
      <div className="presets" style={{ marginBottom: 10 }}>
        {tabs.map(([k, l]) => <button key={k} className={'chip' + (cur === k ? ' on' : '')} onClick={() => setTab(k)}>{l}</button>)}
        {seeAll && <span style={{ marginLeft: 8 }}><SaleSelect value={staff} onChange={setStaff} /></span>}
      </div>
      {cur === 'ana' ? <DebtAnalysis staffFilter={staff} />
        : cur === 'inv' ? <InvoiceDebts staffFilter={staff} />
          : cur === 'notes' ? <DebtNoteReport staffFilter={staff} />
            : cur === 'pay' ? <Payments staff={staff} onEdit={setEdit} />
              : <Receivables staffFilter={staff} setStaffFilter={setStaff}
                onCollect={isAccountant ? undefined : (c, amt) => { setOutstanding(amt); setEdit({ ...blankPayment(), ...c }); }} />}
      {edit && <PaymentForm initial={edit} outstanding={outstanding} onClose={() => { setEdit(null); setOutstanding(0); }} />}
    </div>
  );
}

// Phiếu thu sale ghi trên app (trừ vào công nợ còn lại cho đến lần nhập số liệu kế toán sau)
function Payments({ staff, onEdit }) {
  const { email, isAdmin, staffName } = useApp();
  const [range, setRange] = useRange('Tháng này');
  const pays = useQuery(() => scopedQuery('payments', { me: email, isAdmin, staffFilter: staff, from: range.from, to: range.to }), [email, isAdmin, staff, range.from, range.to]);
  const rows = pays.data.filter((p) => p.date >= range.from && p.date <= range.to);
  const total = rows.reduce((s, p) => s + num(p.amount), 0);
  const cols = [
    { k: 'date', l: 'Ngày', v: (p) => fmtDate(p.date), cls: 'nowrap' },
    ...(isAdmin ? [{ k: 'sale', l: 'Nhân viên', v: (p) => staffName(p.ownerEmail) }] : []),
    { k: 'code', l: 'Mã KH', v: (p) => p.customerCode || p.customerId || '' },
    { k: 'cust', l: 'Khách hàng', v: (p) => p.customerName },
    { k: 'entity', l: 'Pháp nhân', v: (p) => p.entity || '', render: (p) => (p.entity ? <span className={'badge ' + (p.entity === 'PLA' ? 'amber' : 'blue')}>{p.entity}</span> : '') },
    { k: 'amount', l: 'Số tiền', v: (p) => num(p.amount), num: true },
    { k: 'method', l: 'Hình thức', v: (p) => p.method || '' },
    { k: 'orderNo', l: 'Số HĐ / đơn', v: (p) => p.orderNo || '' },
    { k: 'note', l: 'Ghi chú', v: (p) => p.note || '' },
  ];
  return (
    <>
      <FilterBar range={range} setRange={setRange} />
      <ErrorBox error={pays.error} />
      <div className="stats">
        <Stat label="Đã thu trong kỳ" value={fmtMoney(total) + ' đ'} tone="green" sub={`${rows.length} phiếu thu`} />
      </div>
      <ColumnTable id="payments" columns={cols} rows={rows} exportName={`PhieuThu_${range.from}_${range.to}`} empty="Chưa có phiếu thu trong khoảng ngày này"
        foot={(c, list) => (c.k === 'amount' ? <b>{fmtMoney(list.reduce((s, p) => s + num(p.amount), 0))}</b> : c.k === 'cust' ? <b>Tổng</b> : '')}
        actions={(p) => ((isAdmin || p.ownerEmail === email) && (
          <>
            <button className="btn sm" onClick={() => onEdit(p)}>✏ Sửa</button>{' '}
            <button className="btn sm danger" onClick={() => confirmDelete('Xóa phiếu thu này?') && removeDoc('payments', p.id)}>Xóa</button>
          </>
        ))} />
    </>
  );
}
