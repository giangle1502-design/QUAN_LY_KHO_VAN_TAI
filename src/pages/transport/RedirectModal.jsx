import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { ErrorBox, Modal } from '../../components/ui';
import Select from '../../components/Select';
import { fmtDate, fmtNum } from '../../lib/utils';
import { lineShip } from '../../lib/orders';
import { plansOf, redirectTripToSO, soLineChoices, stoMovesOfTrip } from '../../lib/redirect';

// 🔁 Giao thẳng khách (LE 17/12/2026): Shipment STO về kho mình, tài xế đã nhận, đổi sang giao thẳng cho khách theo SO.
// Giữ xe / tài xế / trạng thái chuyến; app tự lập DO cho SO (cùng cont), giảm dòng STO, đổi điểm giao, báo tài xế trên link.
const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const kgText = (v) => `${fmtNum(Math.round(n(v)))} kg`;

export default function RedirectModal({ t, orders, onClose }) {
  const { isAdmin, email, name } = useApp();
  const shipto = useCollection('shipto').rows;
  const whs = useCollection('warehouses').rows;
  const oMap = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);
  const company = t.company || oMap.get(t.lines[0]?.orderId)?.company || '';
  const items = [...new Set(t.lines.map((l) => l.item))];
  // SO đang mở, cùng công ty (chủ hàng), có ít nhất 1 mã hàng của chuyến
  const sos = useMemo(() => orders.filter((o) => o.type === 'SO' && o.orderKind !== 'CPN' && (!company || !o.company || o.company === company)
    && (o.lines || []).some((l) => items.includes(l.item))).sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || ''))), [orders, company]); // eslint-disable-line react-hooks/exhaustive-deps
  const [soId, setSoId] = useState('');
  const so = sos.find((o) => o.id === soId);
  const [plans, setPlans] = useState([]);
  const [map, setMap] = useState({});
  const [ship, setShip] = useState('');
  const [reason, setReason] = useState('');
  const [px, setPx] = useState(null);
  const [cancelPx, setCancelPx] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);

  useEffect(() => { stoMovesOfTrip(t).then(setPx).catch((e) => { setPx([]); setErr(e.message); }); }, [t.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!so) { setPlans([]); setMap({}); setShip(''); return; }
    plansOf(so.id).then((ps) => {
      setPlans(ps);
      // Gợi ý dòng SO: cùng mã hàng, đủ phần chưa có DO
      const m = {};
      t.lines.forEach((l, i) => { const cs = soLineChoices(so, l.item, ps); m[i] = (cs.find((c) => c.free >= n(l.plannedKg) - 0.5) || cs[0])?.l.no ?? null; });
      setMap(m);
    }).catch((e) => setErr(e.message));
    setShip(so.shipCode || (so.lines || []).map((l) => lineShip(so, l)).find(Boolean) || '');
  }, [soId]); // eslint-disable-line react-hooks/exhaustive-deps

  const ships = shipto.filter((s) => so && s.customerCode === so.partyCode);
  const pxBlock = px?.length && !isAdmin;
  const submit = async () => {
    setErr('');
    if (!so) return setErr('Chọn SO của khách nhận hàng.');
    if (t.lines.some((_, i) => map[i] == null)) return setErr('Chọn dòng SO cho mọi mã hàng của chuyến.');
    if (px?.length && !cancelPx) return setErr('Tick ô hủy phiếu xuất STO (hàng phải về lại tồn kho cảng để xuất theo DO mới).');
    if (!window.confirm(`Đổi Shipment ${t.id}${t.plate ? ` (xe ${t.plate})` : ''} sang giao thẳng ${so.partyName || so.partyCode} theo ${so.id}?`)) return;
    setBusy(true);
    try {
      const r = await redirectTripToSO({ trip: t, so, map: t.lines.map((_, i) => ({ idx: i, soLine: map[i] })), shipCode: ship, reason, cancelPx: cancelPx ? px : [], shipto, whs }, { email, name });
      setDone(r);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền đổi Shipment này (quản trị dán lại firestore.rules mới).' : e.message); }
    setBusy(false);
  };

  if (done) return (
    <Modal title={`🔁 Đã đổi giao thẳng khách · ${t.id}`} onClose={() => onClose(true)}>
      <div className="ok-box"><ul style={{ margin: 0 }}>{done.msgs.map((m) => <li key={m}>{m}</li>)}</ul></div>
      <p className="hint">Tài xế mở link thấy ngay điểm giao mới (có dòng cảnh báo đổi điểm giao). Kho lập phiếu xuất theo DO <b>{done.doId}</b> như bình thường.</p>
      <div className="form-actions"><a className="btn" href={`/don-hang?tab=DO&q=${done.doId}`} target="_blank" rel="noreferrer">📦 Xem DO {done.doId}</a> <button className="btn primary" onClick={() => onClose(true)}>Đóng</button></div>
    </Modal>
  );
  return (
    <Modal title={`🔁 Giao thẳng khách · Shipment ${t.id}`} onClose={() => onClose(false)} wide>
      <p className="hint" style={{ marginTop: 0 }}>
        Cont đang chỉ định <b>về {t.destWarehouseName || [...new Set(t.lines.map((l) => l.partyName || l.partyCode))].join(', ')}</b> nay giao thẳng cho khách.
        Giữ nguyên xe <b>{t.plate || '(chưa có xe)'}</b>{t.driverName ? `, tài xế ${t.driverName}` : ''}; app tự lập DO cho SO đã chọn (cùng cont, cùng kho {t.warehouse}),
        giảm số lượng STO {[...new Set(t.lines.map((l) => l.orderId))].join(', ')} và đổi điểm giao trên link tài xế. Không cần hủy STO, không lập DO tay.
      </p>
      {px === null ? <p className="small">Đang kiểm tra phiếu xuất STO…</p> : px.length > 0 && (
        <div className={pxBlock ? 'error-box' : 'warn-box'} style={{ marginBottom: 10 }}>
          Kho {t.warehouse} đã lập phiếu xuất STO cho chuyến này: <b>{px.map((m) => m.id).join(', ')}</b>.
          {pxBlock ? ' Cần quản trị làm thao tác này (phải hủy phiếu xuất STO).' : (
            <label style={{ display: 'block', marginTop: 6 }}><input type="checkbox" checked={cancelPx} onChange={(e) => setCancelPx(e.target.checked)} /> Hủy phiếu xuất STO này (hàng về lại tồn {t.warehouse}), rồi lập phiếu xuất theo DO mới</label>)}
        </div>)}
      <div className="form-grid">
        <label className="field"><span>SO của khách nhận hàng *</span>
          <span style={{ display: 'flex', gap: 6 }}>
            <Select searchable value={soId} onChange={(e) => setSoId(e.target.value)} placeholder="Tìm SO, khách, mã hàng…" style={{ flex: 1 }}>
              <option value="">— chọn SO —</option>
              {sos.map((o) => <option key={o.id} value={o.id} data-search={`${o.partyCode} ${o.refNo || ''} ${(o.lines || []).map((l) => l.item).join(' ')}`}>{o.id} · {o.partyCode} {o.partyName} · {fmtDate(o.date || o.dueDate)}</option>)}
            </Select>
            <a className="btn" href="/don-hang?tab=SO&new=1" target="_blank" rel="noreferrer" title="Khách chưa có SO: lập SO mới (tab mới), lưu xong quay lại chọn">+</a>
          </span>
          {!sos.length && <small className="hint">Chưa có SO đang mở nào của {company || 'công ty này'} có mã {items.join(', ')}. Bấm + để lập SO.</small>}
        </label>
        <label className="field"><span>Mã giao (nơi giao)</span>
          <span style={{ display: 'flex', gap: 6 }}>
            <Select searchable value={ship} onChange={(e) => setShip(e.target.value)} disabled={!so} style={{ flex: 1 }}>
              <option value="">— theo SO —</option>
              {ships.map((s) => <option key={s.shipCode} value={s.shipCode} data-search={s.address}>{s.shipCode} · {s.address}</option>)}
            </Select>
            <a className="btn" href="/dm/shipto" target="_blank" rel="noreferrer" title="Thêm mã giao mới (tab mới)">+</a>
          </span>
        </label>
      </div>
      {so && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table>
            <thead><tr><th>Mã hàng</th><th>Cont</th><th className="num">Trên chuyến</th><th>Dòng SO nhận</th></tr></thead>
            <tbody>{t.lines.map((l, i) => {
              const cs = soLineChoices(so, l.item, plans);
              const c = cs.find((x) => x.l.no === map[i]);
              return (
                <tr key={l.id || i}>
                  <td>{l.item} <span className="small">{l.itemName}</span><div className="small">{l.orderId} dòng {l.orderLine}</div></td>
                  <td className="mono">{l.contNo || t.contNo || ''}</td>
                  <td className="num">{kgText(l.plannedKg)}</td>
                  <td>
                    <Select value={map[i] ?? ''} onChange={(e) => setMap((m) => ({ ...m, [i]: e.target.value === '' ? null : Number(e.target.value) }))}>
                      <option value="">— chọn —</option>
                      {cs.map((x) => <option key={x.l.no} value={x.l.no}>Dòng {x.l.no} · {x.l.item} · còn {kgText(x.free)} chưa có DO</option>)}
                    </Select>
                    {!cs.length && <div className="small" style={{ color: 'var(--red, #c00)' }}>SO này không có mã {l.item}</div>}
                    {c && c.free < n(l.plannedKg) - 0.5 && <div className="small" style={{ color: 'var(--red, #c00)' }}>Dòng SO chỉ còn {kgText(c.free)}: sửa số lượng SO trước</div>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>)}
      <label className="field" style={{ marginTop: 10 }}><span>Lý do (không bắt buộc)</span><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="VD: khách lấy luôn cont này" /></label>
      <ErrorBox error={err} />
      <div className="form-actions">
        <button className="btn" onClick={() => onClose(false)}>Thôi</button>{' '}
        <button className="btn primary" disabled={busy || !so || pxBlock || px === null} onClick={submit}>{busy ? 'Đang đổi…' : '🔁 Đổi giao thẳng khách'}</button>
      </div>
    </Modal>
  );
}
