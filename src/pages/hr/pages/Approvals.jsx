import { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBookings, useLeaves } from '../lib/pending';
import { usePayments } from './Payments';
import { myTodo, useAssignments } from './Assign';
import { useAllAttFixes } from './AttFix';
import { useNavigate } from 'react-router-dom';
import { fmtInt } from '../lib/utils';
import { canAct, rider } from '../lib/flow';
import { fmtDate, fmtDT, fmtNum } from '../lib/utils';
import Approval from '../components/Approval';
import { Empty, Modal } from '../components/ui';

// Tất cả việc đang chờ tôi duyệt (đơn nghỉ, đặt xe) ở một chỗ
export default function Approvals() {
  const { email, roles } = useApp();
  const { data: leaves } = useLeaves();
  const { data: bookings } = useBookings();
  const { data: payments } = usePayments();
  const { data: assigns } = useAssignments();
  const { data: fixes } = useAllAttFixes();
  const nav = useNavigate();
  const [view, setView] = useState(null);
  const items = [
    ...leaves.filter((d) => canAct(d, email, roles)).map((d) => ({ coll: 'leaveRequests', d, kind: '🏖️ Nghỉ phép', who: d.ownerName, what: `${d.type} · ${fmtNum(d.days)} ngày`, when: `${fmtDate(d.from)}${d.to !== d.from ? ' → ' + fmtDate(d.to) : ''}`, note: d.reason })),
    ...bookings.filter((d) => canAct(d, email, roles)).map((d) => ({ coll: 'vehicleBookings', d, kind: '🧳 Công tác', who: rider(d), what: `${d.toPlace}${d.plate ? ` · xe ${d.plate}` : d.transport ? ` · ${d.transport}` : ''}${d.needDriver ? ' · cần tài xế' : ''}`, when: `${fmtDT(d.start)} → ${fmtDT(d.end)}`, note: d.purpose })),
    ...payments.filter((d) => canAct(d, email, roles)).map((d) => ({ coll: 'paymentRequests', d, kind: '💳 Thanh toán', who: d.ownerName, what: `${d.code} · ${fmtInt(d.payable)} đ`, when: d.tripLabel || '', note: d.reason })),
    ...fixes.filter((d) => canAct(d, email, roles)).map((d) => ({ coll: 'attRequests', d, kind: '🕘 Bổ sung công', who: d.ownerName, what: `${d.mark} · ${d.kind}${d.in ? ` · ${d.in}–${d.out}` : ''}`, when: fmtDate(d.date), note: d.reason })),
    ...myTodo(assigns, email).review.map((d) => ({ coll: 'assignments', d, kind: '📌 Nghiệm thu việc', who: (d.assigneeNames || []).join(', '), what: d.title, when: `Hạn ${fmtDate(d.dueDate)}`, note: d.result, link: '/nhan-su/giao-viec' })),
  ].sort((a, b) => (a.d.createdAt?.seconds || 0) - (b.d.createdAt?.seconds || 0));
  const cur = view && items.find((x) => x.d.id === view);
  return (
    <>
      <div className="page-head"><h1>✅ Chờ tôi duyệt</h1><span className="small">{items.length} việc</span></div>
      <div className="table-wrap">
        {items.length === 0 ? <Empty text="Không có gì đang chờ bạn duyệt 🎉" /> : (
          <table>
            <thead><tr><th>Loại</th><th>Người gửi</th><th>Nội dung</th><th>Thời gian</th><th>Bước</th><th></th></tr></thead>
            <tbody>{items.map((x) => (
              <tr key={x.coll + x.d.id}>
                <td className="nowrap">{x.kind}</td><td><b>{x.who}</b></td>
                <td>{x.what}{x.note && <div className="small">{x.note}</div>}</td>
                <td className="nowrap">{x.when}</td>
                <td className="small">{x.d.steps?.[x.d.currentStep]?.label}</td>
                <td><button className="btn sm primary" onClick={() => (x.link ? nav(x.link) : setView(x.d.id))}>{x.link ? 'Mở' : 'Duyệt'}</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <p className="small" style={{ marginTop: 8 }}>Ai duyệt bước nào do <b>Phân quyền & luồng duyệt</b> quy định (menu Danh mục).</p>
      {cur && (
        <Modal title={`${cur.kind} · ${cur.who}`} onClose={() => setView(null)}>
          <p><b>{cur.what}</b><br /><span className="small">{cur.when}</span></p>
          {cur.note && <p className="small">{cur.note}</p>}
          <Approval coll={cur.coll} d={cur.d} onDone={() => setView(null)} />
        </Modal>
      )}
    </>
  );
}
