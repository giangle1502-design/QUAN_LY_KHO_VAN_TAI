import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { ErrorBox, Modal } from '../../components/ui';
import { STATUS_META, ST } from '../../lib/trips';
import { completeDO, completeSTO, planOpenKg, reopenCompletedDO } from '../../lib/completeShort';
import { orderTotals } from '../../lib/orders';
import { fmtNum } from '../../lib/utils';

const t = (v) => fmtNum(Number(v) || 0, 2);
// Kế toán kho / quản trị (quyền sửa đơn + DO theo rules)
export const canCompleteShort = ({ isAdmin, hasRole }) => isAdmin || hasRole('ke_toan');

// Chuyến xe còn chạy của đơn (chưa hoàn thành / hủy): nhắc hủy ở Vận tải sau khi Complete
function useOpenTrips(orderId, on) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!on || !orderId) return;
    getDocs(query(collection(db, 'trips'), where('orderIds', 'array-contains', orderId)))
      .then((s) => setRows(s.docs.map((d) => ({ ...d.data(), id: d.id })).filter((x) => ![ST.COMPLETED, ST.CANCELLED].includes(x.status))))
      .catch(() => setRows([]));
  }, [orderId, on]);
  return rows;
}

// ✔ Complete DO / ✔ Complete STO: không còn tồn để xuất (LE 20/12/2026)
// kind 'DO': plan = DO (shipPlans), o = SO; kind 'STO': o = STO
export default function CompleteShortButton({ kind, plan, o, sm = true }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  if (!canCompleteShort(app)) return null;
  const left = kind === 'DO' ? planOpenKg(plan) : orderTotals(o || {}).left;
  if (!(left > 0.001)) return null;
  return (
    <>
      <button type="button" className={'btn' + (sm ? ' sm' : '')} title={kind === 'DO'
        ? 'Hết tồn, không xuất tiếp: phần còn lại của DO trả về SO (hoặc đóng luôn SO), DO hoàn tất'
        : 'Hết tồn, không xuất tiếp: đóng phần chưa xuất của STO; hàng đã xuất đang đi đường vẫn nhập kho đến được'}
      onClick={(e) => { e.stopPropagation(); setOpen(true); }}>✔ Complete {kind}</button>
      {open && <CompleteModal kind={kind} plan={plan} o={o} left={left} onClose={() => setOpen(false)} />}
    </>
  );
}

function CompleteModal({ kind, plan, o, left, onClose }) {
  const { email, name } = useApp();
  const isDO = kind === 'DO';
  const id = isDO ? plan.id : o.id;
  const orderId = isDO ? plan.orderId : o.id;
  const [reason, setReason] = useState('Hết tồn kho');
  const [closeSO, setCloseSO] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const trips = useOpenTrips(orderId, true);
  const done = isDO ? (plan.lines || []).reduce((a, l) => a + (Number(l.doneKg) || 0), 0) : orderTotals(o).done;
  const transit = isDO ? 0 : orderTotals(o).transit;
  const run = async () => {
    setErr(''); setBusy(true);
    try {
      if (isDO) {
        const r = await completeDO(plan.id, { reason, closeSO }, { email, name });
        setMsg(`Đã Complete ${plan.id}: ${t(r.cutKg)} kg chưa xuất ${r.soClosed ? `bỏ, SO ${r.orderId} đã đóng.` : `trả về SO ${r.orderId}.`}`);
      } else {
        const r = await completeSTO(o.id, reason, { email, name });
        setMsg(`Đã Complete ${o.id}: bỏ ${t(r.leftKg)} kg chưa xuất.${r.transitKg > 0.001 ? ` Còn ${t(r.transitKg)} kg đang đi đường: kho đến vẫn lập phiếu nhập.` : ''}`);
      }
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Bạn không có quyền Complete đơn này.' : e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`✔ Complete ${kind} ${id}`} onClose={onClose}>
      {msg ? <>
        <p className="badge green" style={{ whiteSpace: 'normal' }}>{msg}</p>
        {trips.length > 0 && <TripWarn trips={trips} orderId={orderId} />}
        <div className="form-actions"><button className="btn primary" onClick={onClose}>Xong</button></div>
      </> : <>
        <p>Dùng khi <b>không còn tồn</b> để xuất tiếp {isDO ? 'DO' : 'STO'} này.</p>
        <table style={{ marginBottom: 8 }}><tbody>
          <tr><td>Đã xuất</td><td className="num">{t(done)} kg</td></tr>
          <tr><td><b>Chưa xuất (sẽ bỏ)</b></td><td className="num"><b>{t(left)} kg</b></td></tr>
          {!isDO && transit > 0.001 && <tr><td>Đang đi đường (vẫn nhập kho đến được)</td><td className="num">{t(transit)} kg</td></tr>}
        </tbody></table>
        {isDO ? <>
          <label className="row" style={{ gap: 6, display: 'flex' }}><input type="radio" checked={!closeSO} onChange={() => setCloseSO(false)} />
            Trả phần chưa xuất về SO {plan.orderId} (lập DO khác khi có hàng)</label>
          <label className="row" style={{ gap: 6, display: 'flex' }}><input type="radio" checked={closeSO} onChange={() => setCloseSO(true)} />
            Đóng luôn SO {plan.orderId} (không giao tiếp phần còn lại)</label>
        </> : <p className="small">STO chuyển sang <b>Đã đóng</b>, hết hiện ở Danh sách DO / Đơn chờ xuất / DO-STO chờ vận tải. Mở lại được ở chi tiết STO (Mở lại đơn).</p>}
        <label className="small" style={{ display: 'block', marginTop: 8 }}>Lý do
          <input value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: '100%' }} /></label>
        {trips.length > 0 && <TripWarn trips={trips} orderId={orderId} />}
        <ErrorBox error={err} />
        <div className="form-actions">
          <button className="btn" onClick={onClose}>Thôi</button>
          <button className="btn primary" disabled={busy || !reason.trim()} onClick={run}>✔ Complete {kind}</button>
        </div>
      </>}
    </Modal>
  );
}

function TripWarn({ trips, orderId }) {
  return (
    <div className="card" style={{ padding: 8, margin: '8px 0', borderColor: 'var(--amber)' }}>
      ⚠ Đơn còn {trips.length} chuyến xe chưa xong: {trips.map((x) => <span key={x.id} className="mono" style={{ marginRight: 6 }}>{x.id} ({STATUS_META[x.status]?.label || x.status})</span>)}
      <div className="small">Xe không cần chạy nữa thì hủy chuyến ở <Link to={`/van-tai?q=${encodeURIComponent(orderId)}`}>Vận tải</Link>.</div>
    </div>
  );
}

// ↩ Mở lại DO đã Complete
export function ReopenDOButton({ plan }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!plan?.completeShort || !canCompleteShort(app)) return null;
  const go = async () => {
    if (!window.confirm(`Mở lại ${plan.id}? Phần đã trả về SO khi Complete sẽ quay lại DO.`)) return;
    setErr(''); setBusy(true);
    try { await reopenCompletedDO(plan.id, { email: app.email, name: app.name }); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return <>{<button type="button" className="btn sm" disabled={busy} onClick={go}>↩ Mở lại DO</button>}<ErrorBox error={err} /></>;
}
