import { useMemo, useState } from 'react';
import { Modal, noSel } from '../../components/ui';
import { fmtDate, fmtNum } from '../../lib/utils';
import { useApp } from '../../context/AppContext';
import { useCollection, useStock } from '../../lib/hooks';
import { planLeft } from '../../lib/shipPlans';
import { swapDoItem } from '../../lib/itemSwap';
import NumInput from '../../components/NumInput';

const num = (v) => Number(v) || 0;

// 🔁 Đổi mã: kho của DO hết tồn mã đặt → hiện tồn các mã khác trong kho để chọn mã thay thế.
// Xác nhận: DO đổi sang mã mới, SO thêm dòng mã mới và trừ số lượng dòng mã cũ (ghi lịch sử).
export default function SwapItemModal({ item, itemName, orderId, planId, maxKg, whName, rows, items, onClose, onSwap }) {
  const [q, setQ] = useState('');
  const [pick, setPick] = useState('');
  const [typed, setTyped] = useState('');
  const [kg, setKg] = useState(String(Math.round(maxKg * 1000) / 1000));
  const [reason, setReason] = useState('Kho hết tồn mã đặt, khách đồng ý mã thay thế');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const itemMap = useMemo(() => new Map(items.map((x) => [x.code, x])), [items]);
  // Tồn xuất được của các mã khác trong kho, gộp theo mã hàng
  const list = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      if (r.item === item) continue;
      const cur = m.get(r.item) || { item: r.item, name: r.itemName || itemMap.get(r.item)?.name || '', kg: 0, locs: new Set(), lots: new Set(), first: r.inDate, cos: new Set() };
      cur.kg += num(r.kg); cur.locs.add(r.location); cur.lots.add(r.lot || '-'); if (r.company) cur.cos.add(r.company);
      if (String(r.inDate || '') < String(cur.first || '')) cur.first = r.inDate;
      m.set(r.item, cur);
    }
    const f = q.trim().toLowerCase();
    return [...m.values()].filter((x) => x.kg > 0.001 && (!f || `${x.item} ${x.name}`.toLowerCase().includes(f))).sort((a, b) => a.item.localeCompare(b.item));
  }, [rows, item, q, itemMap]);
  const chosen = typed.trim() || pick;
  const chosenName = itemMap.get(chosen)?.name || list.find((x) => x.item === chosen)?.name || '';
  const avail = list.find((x) => x.item === chosen)?.kg || 0;
  const go = async () => {
    setErr('');
    if (!chosen) return setErr('Chọn mã thay thế trong bảng, hoặc gõ mã hàng khác.');
    if (!itemMap.has(chosen)) return setErr(`Mã ${chosen} chưa có trong danh mục Mã hàng.`);
    if (chosen === item) return setErr('Mã thay thế trùng mã đang xuất.');
    const k = num(kg);
    if (!(k > 0)) return setErr('Nhập số kg đổi sang mã mới.');
    if (k > maxKg + 0.001) return setErr(`DO chỉ còn ${fmtNum(maxKg, 2)} kg ${item} chưa xuất.`);
    setBusy(true);
    try { await onSwap({ newItem: chosen, newItemName: chosenName, kg: k, reason }); }
    catch (e) { setErr(/permission/i.test(e.message) ? 'Chưa có quyền đổi mã (quản trị cần dán lại Rules Firestore mới).' : e.message); setBusy(false); }
  };
  return (
    <Modal title={`🔁 Đổi mã ${item} (DO ${planId} · ${orderId})`} onClose={onClose} wide dirty={!!chosen}>
      <div className="hint" style={{ marginBottom: 8 }}>
        Kho <b>{whName}</b> không đủ tồn mã <b>{item}</b>{itemName ? ` – ${itemName}` : ''}. Chọn mã thay thế: DO đổi sang mã mới; trên {orderId} dòng {item} giảm đúng số kg đổi
        và thêm 1 dòng mã mới (giá bán dòng mới để trống, Sale / kế toán bổ sung). Có ghi lịch sử trên SO và DO.
      </div>
      <input type="search" placeholder="Lọc mã hàng, tên hàng…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 8 }} autoFocus />
      <div className="table-wrap" style={{ maxHeight: '45vh', overflow: 'auto' }}>
        <table className="picker">
          <thead><tr><th></th><th>Mã hàng</th><th>Tên hàng</th><th className="num">Tồn xuất được (kg)</th><th className="num">Số vị trí</th><th className="num">Số lot</th><th>Pháp nhân</th><th>Nhập sớm nhất</th></tr></thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.item} className={pick === x.item && !typed ? 'picked' : ''} style={{ cursor: 'pointer' }} onClick={noSel(() => { setPick(x.item); setTyped(''); })}>
                <td><input type="radio" checked={pick === x.item && !typed} onChange={() => { setPick(x.item); setTyped(''); }} /></td>
                <td className="mono"><b>{x.item}</b></td><td>{x.name}</td><td className="num"><b>{fmtNum(x.kg, 2)}</b></td>
                <td className="num">{x.locs.size}</td><td className="num">{x.lots.size}</td><td>{[...x.cos].join(', ')}</td><td>{fmtDate(x.first)}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={8} className="small">Kho {whName} không có tồn mã nào khác{q ? ' khớp bộ lọc' : ''}. Gõ mã hàng thay thế ở ô bên dưới rồi chọn kho có tồn sau khi đổi.</td></tr>}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
        <label className="small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>Hoặc gõ mã khác (chưa có tồn ở kho này)
          <input list="dl-swap-item" value={typed} placeholder="Mã hàng…" onChange={(e) => setTyped(e.target.value.trim())} style={{ width: 200 }} />
        </label>
        <label className="small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>Số kg đổi (tối đa {fmtNum(maxKg, 2)})
          <NumInput step="any" min="0" value={kg} onChange={(e) => setKg(e.target.value)} style={{ width: 140 }} />
        </label>
        <label className="small" style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 260 }}>Lý do (ghi lịch sử)
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      {chosen && <div className="small" style={{ marginTop: 8 }}>
        Đổi <b>{fmtNum(num(kg), 2)} kg</b> {item} → <b>{chosen}</b>{chosenName ? ` – ${chosenName}` : ''}{avail ? ` (kho đang có ${fmtNum(avail, 2)} kg)` : ' (kho này chưa có tồn: sau khi đổi chọn kho có tồn ở ô Kho cạnh mã hàng)'}.
        {avail > 0 && num(kg) > avail + 0.001 && <b style={{ color: 'var(--amber)' }}> Tồn kho này chưa đủ, phần thiếu xử lý như xuất thiếu.</b>}
      </div>}
      <datalist id="dl-swap-item">{items.filter((x) => x.code !== item).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</datalist>
      {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
        <button type="button" className="btn" onClick={onClose}>Hủy</button>
        <button type="button" className="btn primary" disabled={busy || !chosen} onClick={go}>{busy ? 'Đang đổi…' : '🔁 Đổi mã, cập nhật DO và SO'}</button>
      </div>
    </Modal>
  );
}

// Đổi mã ngay trên Dự kiến xuất / DO (Sale đổi ở dự kiến của mình, kế toán kho ở DO): cùng logic với phiếu xuất
export function PlanSwapModal({ plan, line, order, onClose, onDone }) {
  const { email, name } = useApp();
  const wh = line.warehouse || '';
  const { rows } = useStock(wh);
  const items = useCollection('items').rows;
  const ol = order?.lines?.find((x) => x.no === line.orderLine);
  const maxKg = Math.min(planLeft(line), ol ? (Number(ol.qtyKg) || 0) - (Number(ol.doneKg) || 0) : planLeft(line));
  return (
    <SwapItemModal item={line.item} itemName={line.itemName} orderId={plan.orderId} planId={plan.id} maxKg={Math.max(0, maxKg)}
      whName={wh || 'mọi kho'} rows={rows} items={items.filter((x) => x.active !== false)} onClose={onClose}
      onSwap={async (x) => { const r = await swapDoItem({ planId: plan.id, orderId: plan.orderId, oldNo: line.orderLine, ship: line.shipCode || '', ...x }, { email, name }); onDone?.(r, x); }} />
  );
}
