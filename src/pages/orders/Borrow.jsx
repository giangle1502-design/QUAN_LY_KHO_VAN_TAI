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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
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
        <div className="small">Hàng mượn nằm ở KHO KHÁCH HÀNG, vị trí "Mã kho - Mã khách". Nhập kho xong app tự lập SO trả + DO trả (kho để trống) ở <Link to="/don-hang?tab=DO&loai=TMK">Danh sách DO chờ trả khách</Link>. Không trả được: bấm ✔ Complete, PO này chuyển thành mua lại (POK).</div>
        <ErrorBox error={err} />
      </div>
    );
  }
  const x = orderTotals(o);
  return (
    <div className="card" style={{ padding: 10, marginBottom: 10 }}>
      <b>🤝 SO trả hàng mượn của khách</b> · PO mượn: <Link className="mono" to={`/don-hang?tab=PO&q=${o.borrowPoId}`}>{o.borrowPoId}</Link>
      {' · '}đã trả {t(x.done)} / {t(x.qty)} kg
      <div className="small">DO trả nằm ở <Link to="/don-hang?tab=DO&loai=TMK">Danh sách DO chờ trả khách</Link>. Có tồn thì lập phiếu xuất từ DO (trả đúng mã, hoặc 🔁 Đổi mã trên phiếu xuất). Đổi giá / số lượng: ✏️ Sửa đơn.</div>
      {canManage && <CompleteBorrow so={o} />}
      <ErrorBox error={err} />
    </div>
  );
}

// ✔ Complete SO / DO trả hàng mượn: không trả nữa → đóng SO trả + DO trả, PO mượn thành POK, mở form PO để nhập giá mua lại
export function CompleteBorrow({ so, sm = true }) {
  const { email, name } = useApp();
  const navigate = useNavigate();
  const [ask, setAsk] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!isBorrowReturnSO(so) || !['open', 'partial'].includes(so.status)) return null;
  const x = orderTotals(so);
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      const poId = await completeBorrowReturn(so.id, reason, { email, name });
      navigate(`/don-hang?tab=PO&q=${encodeURIComponent(poId)}&edit=${encodeURIComponent(poId)}&kind=POK`);
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  if (!ask) return <button type="button" className={'btn' + (sm ? ' sm' : '')} style={{ marginTop: 4 }} onClick={() => setAsk(true)}
    title="Không trả được hàng: đóng SO / DO trả, PO mượn chuyển thành mua lại của khách (POK)">✔ Complete (chuyển mua lại)</button>;
  return (
    <div className="form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
      <span className="small">Đóng {so.id} và DO trả (còn {t(x.left)} kg không trả), <b>{so.borrowPoId}</b> chuyển thành <b>POK - Mua lại của khách</b>, rồi mở PO để nhập giá.</span>
      <input placeholder="Lý do (không bắt buộc)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button type="button" className="btn primary sm" disabled={busy} onClick={go}>Xác nhận Complete</button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => setAsk(false)}>Thôi</button>
      <ErrorBox error={err} />
    </div>
  );
}
