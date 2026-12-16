import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useBookings } from '../lib/pending';
import { usePayments } from '../pages/Payments';
import { fmtInt, num, today } from '../lib/utils';
import { Stat } from './ui';

const LIVE = ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung', 'Đã duyệt', 'Đã thanh toán'];
const UNPAID = ['Chờ duyệt', 'Đang duyệt', 'Chờ bổ sung', 'Đã duyệt'];

// Tạm ứng & chi phí nhân viên chi trước
// - Tạm ứng chưa quyết toán: đề nghị công tác đã duyệt có tạm ứng, chưa có đề nghị thanh toán trừ tạm ứng
// - Đã chi trước: tổng chi phí trong các đề nghị thanh toán (trừ đơn hủy / từ chối)
// - Chờ công ty trả: số còn phải trả nhân viên ở các đề nghị chưa chi
export function summarize(trips, payments) {
  const m = new Map();
  const row = (em, name) => { if (!m.has(em)) m.set(em, { email: em, name: name || em, advance: 0, spent: 0, spentMonth: 0, waiting: 0, paid: 0, refund: 0 }); return m.get(em); };
  const month = today().slice(0, 7);
  const settled = new Set(payments.filter((p) => LIVE.includes(p.status) && p.tripId).map((p) => p.tripId));
  trips.filter((t) => num(t.advance) > 0 && ['Đã duyệt', 'Hoàn tất'].includes(t.status) && !settled.has(t.id))
    .forEach((t) => { row(t.ownerEmail, t.ownerName).advance += num(t.advance); });
  payments.filter((p) => LIVE.includes(p.status)).forEach((p) => {
    const r = row(p.ownerEmail, p.ownerName);
    r.spent += num(p.total);
    const created = p.createdAt?.toDate ? p.createdAt.toDate().toISOString().slice(0, 7) : '';
    if (created === month) r.spentMonth += num(p.total);
    if (UNPAID.includes(p.status)) { if (num(p.payable) >= 0) r.waiting += num(p.payable); else r.refund += -num(p.payable); }
    if (p.status === 'Đã thanh toán') r.paid += Math.max(0, num(p.payable));
  });
  const rows = [...m.values()].sort((a, b) => (b.waiting + b.advance) - (a.waiting + a.advance));
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  return { rows, total: { advance: sum('advance'), spent: sum('spent'), spentMonth: sum('spentMonth'), waiting: sum('waiting'), paid: sum('paid'), refund: sum('refund') } };
}

export default function MoneySummary() {
  const nav = useNavigate();
  const { email, can } = useApp();
  const { data: trips } = useBookings();
  const { data: payments } = usePayments();
  const all = can('viewAllPayments') || can('payPayments');
  const { rows, total } = useMemo(() => summarize(trips, payments), [trips, payments]);
  const mine = rows.find((r) => r.email === email) || { advance: 0, spent: 0, spentMonth: 0, waiting: 0, paid: 0, refund: 0 };
  return (
    <div className="card money-card">
      <div className="row-between"><b>💳 Tạm ứng & chi phí của tôi</b><button className="btn sm" onClick={() => nav('/nhan-su/thanh-toan')}>Đề nghị thanh toán →</button></div>
      <div className="stats">
        <Stat label="Tạm ứng chưa quyết toán" value={fmtInt(mine.advance)} tone={mine.advance ? 'amber' : ''} sub="Cần làm đề nghị thanh toán để trừ" onClick={() => nav('/nhan-su/dat-xe')} />
        <Stat label="Tôi đã chi trước" value={fmtInt(mine.spent)} sub={`Tháng này ${fmtInt(mine.spentMonth)}`} onClick={() => nav('/nhan-su/thanh-toan')} />
        <Stat label="Công ty còn phải trả tôi" value={fmtInt(mine.waiting)} tone={mine.waiting ? 'red' : 'green'} sub={mine.refund ? `Tôi phải hoàn ứng ${fmtInt(mine.refund)}` : 'Đang chờ duyệt / chờ chi'} onClick={() => nav('/nhan-su/thanh-toan')} />
        <Stat label="Đã được thanh toán" value={fmtInt(mine.paid)} tone="green" />
      </div>
      {all && (
        <>
          <div className="section-title">Toàn công ty</div>
          <div className="stats">
            <Stat label="Tạm ứng chưa quyết toán" value={fmtInt(total.advance)} tone={total.advance ? 'amber' : ''} />
            <Stat label="Nhân viên đã chi trước" value={fmtInt(total.spent)} sub={`Tháng này ${fmtInt(total.spentMonth)}`} />
            <Stat label="Còn phải trả nhân viên" value={fmtInt(total.waiting)} tone={total.waiting ? 'red' : 'green'} sub={total.refund ? `NV phải hoàn ứng ${fmtInt(total.refund)}` : ''} onClick={() => nav('/nhan-su/thanh-toan')} />
            <Stat label="Đã thanh toán" value={fmtInt(total.paid)} tone="green" />
          </div>
          {rows.some((r) => r.advance || r.waiting || r.refund) && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Nhân viên</th><th className="num">Tạm ứng chưa quyết toán</th><th className="num">Đã chi trước</th><th className="num">Còn phải trả</th><th className="num">Phải hoàn ứng</th></tr></thead>
                <tbody>{rows.filter((r) => r.advance || r.waiting || r.refund).map((r) => (
                  <tr key={r.email}><td>{r.name}</td><td className="num">{r.advance ? fmtInt(r.advance) : ''}</td><td className="num">{fmtInt(r.spent)}</td>
                    <td className="num"><b style={{ color: r.waiting ? 'var(--red)' : undefined }}>{r.waiting ? fmtInt(r.waiting) : ''}</b></td><td className="num">{r.refund ? fmtInt(r.refund) : ''}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
