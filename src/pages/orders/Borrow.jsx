import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { ErrorBox } from '../../components/ui';
import { borrowNeedsSync, completeBorrowReturn, isBorrowPO, isBorrowReturnSO, syncBorrowReturn } from '../../lib/borrow';
import { orderTotals } from '../../lib/orders';
import { fmtNum } from '../../lib/utils';

const t = (v) => fmtNum(Number(v) || 0);

// Mượn hàng của khách (LE 16/12/2026), hiện trong chi tiết đơn:
// - PO mượn (POM): SO trả đã lập, nút lập / cập nhật SO trả (tự chạy khi còn chênh, vd. thủ kho nhập kho mà không lập được SO)
// - SO trả (TMK): PO mượn gốc, nút ✔ Complete → đóng SO trả, PO mượn thành POK và mở form PO để nhập giá mua lại
export default function BorrowBox({ o, canManage }) {
  const { email, name } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState(false);
  const [reason, setReason] = useState('');
  const tried = useRef('');
  const po = isBorrowPO(o);
  const tmk = isBorrowReturnSO(o);
  const need = po && borrowNeedsSync(o);
  const sync = async () => {
    setErr(''); setBusy(true);
    try { await syncBorrowReturn(o.id, { email, name }); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  // Mở PO mượn còn chênh (đã nhận mà chưa đưa sang SO trả): tự đồng bộ 1 lần
  const key = `${o.id}|${o.updatedAt}`;
  useEffect(() => { if (need && canManage && tried.current !== key) { tried.current = key; sync(); } }, [need, canManage, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!po && !tmk && !o.borrowConverted) return null;

  if (o.borrowConverted && !po) {
    const b = o.borrowConverted;
    return <p className="small">🔁 Trước là <b>PO mượn hàng của khách (POM)</b>, chuyển thành mua lại khi Complete SO trả <Link className="mono" to={`/don-hang?tab=SO&q=${b.soId}`}>{b.soId}</Link>: đã trả {t(b.returnedKg)} kg, mua lại {t(b.keptKg)} kg.</p>;
  }
  if (po) {
    return (
      <div className="card" style={{ padding: 10, marginBottom: 10 }}>
        <b>🤝 PO mượn hàng của khách</b>{' '}
        {o.returnSoId ? <>· SO trả hàng: <Link className="mono" to={`/don-hang?tab=SO&q=${o.returnSoId}`}>{o.returnSoId}</Link></> : <span className="small">· chưa có SO trả (app tự lập khi nhập kho xong)</span>}
        {need && <span className="small" style={{ color: 'var(--amber)' }}> · số đã nhận chưa khớp SO trả</span>}
        {canManage && need && <button type="button" className="btn sm" style={{ marginLeft: 8 }} disabled={busy} onClick={sync}>↩ {o.returnSoId ? 'Cập nhật' : 'Lập'} SO trả hàng</button>}
        <div className="small">Hàng mượn nằm ở kho KHO KHÁCH HÀNG, vị trí theo mã khách. Trả hàng: mở SO trả, lập DO → phiếu xuất. Không trả được: bấm ✔ Complete trên SO trả, PO này chuyển thành mua lại (POK).</div>
        <ErrorBox error={err} />
      </div>
    );
  }
  const x = orderTotals(o);
  const open = ['open', 'partial'].includes(o.status);
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      const poId = await completeBorrowReturn(o.id, reason, { email, name });
      navigate(`/don-hang?tab=PO&q=${encodeURIComponent(poId)}&edit=${encodeURIComponent(poId)}&kind=POK`);
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="card" style={{ padding: 10, marginBottom: 10 }}>
      <b>🤝 SO trả hàng mượn của khách</b> · PO mượn: <Link className="mono" to={`/don-hang?tab=PO&q=${o.borrowPoId}`}>{o.borrowPoId}</Link>
      {' · '}đã trả {t(x.done)} / {t(x.qty)} kg
      <div className="small">Đổi mã, đổi giá, đổi số lượng: bấm ✏️ Sửa đơn. Có hàng thì lập DO → phiếu xuất như SO thường.</div>
      {canManage && open && !ask && <button type="button" className="btn sm" style={{ marginTop: 6 }} onClick={() => setAsk(true)}
        title="Không trả được hàng: đóng SO trả, PO mượn chuyển thành mua lại của khách (POK)">✔ Complete: không trả nữa, chuyển thành mua lại</button>}
      {ask && (
        <div className="form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', marginTop: 6 }}>
          <span className="small">Đóng SO trả (còn {t(x.left)} kg không trả), <b>{o.borrowPoId}</b> chuyển thành <b>POK - Mua lại của khách</b>, rồi mở PO để nhập giá.</span>
          <input placeholder="Lý do (không bắt buộc)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="btn primary sm" disabled={busy} onClick={go}>Xác nhận Complete</button>
          <button type="button" className="btn sm" disabled={busy} onClick={() => setAsk(false)}>Thôi</button>
        </div>
      )}
      <ErrorBox error={err} />
    </div>
  );
}
