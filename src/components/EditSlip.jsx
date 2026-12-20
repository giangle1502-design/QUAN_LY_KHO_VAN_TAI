import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useCollection, useOrders, usePendingIn, useStock } from '../lib/hooks';
import { openKg, orderLineChoices } from '../lib/orders';
import { lineDiff, stockId, suggestPallets } from '../lib/stock';
import { saveSlipEdit } from '../lib/slips';
import { locWh } from '../lib/whGroups';
import { fmtNum, norm } from '../lib/utils';
import { Empty, ErrorBox, Modal } from './ui';
import Select from './Select';
import { QuickAdd } from './FormTools';
import NumInput from './NumInput';

const n = (v) => Number(v) || 0;
const r3 = (x) => Math.round(x * 1000) / 1000;

// Ai sửa được phiếu: quản trị (mọi phiếu chưa hủy); thủ kho: phiếu xuất chờ giải chấp ở kho mình (chưa trừ tồn)
export function canEditSlip(m, { isAdmin, hasRole, inMyWarehouses }) {
  if (!m || m.status === 'cancelled' || !['in', 'out'].includes(m.type)) return false;
  if (isAdmin) return true;
  return hasRole('thu_kho') && m.type === 'out' && m.status === 'wait_release' && inMyWarehouses(m.warehouse);
}

// Sửa phiếu xuất / phiếu nhập: ngày, số chứng từ, ghi chú, mã giao và từng dòng hàng: số lượng, MÃ HÀNG, LOT, VỊ TRÍ, tình trạng;
// thêm / bỏ dòng. Lập nhầm mã hàng sửa thẳng trên phiếu (không phải hủy rồi lập lại).
// Lưu là cập nhật lại tồn kho (phiếu đã ghi tồn) và số đã giao / đã nhận của SO, PO, STO trong cùng 1 lần; lịch sử ghi rõ đổi gì.
export default function EditSlip({ m, onClose, onSaved }) {
  const { email, name } = useApp();
  const items = useCollection('items').rows;
  const allLocs = useCollection('locations').rows;
  const statuses = useCollection('goodsStatus').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const { rows: orders } = useOrders(m.orderId ? '' : '__none__');
  const order = orders.find((o) => o.id === m.orderId);
  const pendIn = usePendingIn();
  const posted = m.status === 'posted';
  const isOut = m.type === 'out';
  const locs = useMemo(() => allLocs.filter((l) => [m.warehouse, locWh(m.warehouse)].includes(l.warehouse)).sort((a, b) => String(a.code).localeCompare(String(b.code))), [allLocs, m.warehouse]);
  const [h, setH] = useState({ date: m.date || '', refNo: m.refNo || '', shipCode: m.shipCode || '', note: m.note || '' });
  const [lines, setLines] = useState(() => (m.lines || []).map((l) => ({ ...l })));
  // Đơn cũng ghi nhầm mã hàng: tích để đổi luôn mã hàng dòng đơn { số dòng đơn: true }
  const [retagOn, setRetagOn] = useState({});
  const [picking, setPicking] = useState(null); // phiếu xuất: chọn dòng tồn cho dòng i (i = lines.length: thêm dòng)
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const qtyFrom = (it, x, k, v) => {
    // Nhập theo kg (đơn vị chính) → tự tính số bao, pallet theo quy cách mã hàng
    if (k === 'kg' && n(it?.bagWeight)) {
      x.bags = r3(n(v) / n(it.bagWeight));
      const p = suggestPallets(it, x.bags);
      if (p !== '') x.pallets = p;
    }
    if (k === 'bags' && n(it?.bagWeight)) {
      x.kg = r3(n(v) * n(it.bagWeight));
      const p = suggestPallets(it, v);
      if (p !== '') x.pallets = p;
    }
    return x;
  };
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, j) => (j !== i ? l : qtyFrom(itemMap.get(l.item), { ...l, [k]: v }, k, v))));
  // Dòng đơn của 1 dòng phiếu sau khi đổi mã hàng: giữ dòng cũ nếu cùng mã, không thì dòng đơn đầu tiên cùng mã
  const relink = (l, item) => {
    if (!order) return {};
    const cur = order.lines.find((x) => x.no === l.orderLine);
    if (cur?.item === item) return {};
    const ch = orderLineChoices(order, item, m.type);
    return ch.length ? { orderLine: ch[0].no } : {};
  };
  // Phiếu nhập: đổi mã hàng
  const setItem = (i, code) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const it = itemMap.get(code);
    return qtyFrom(it, { ...l, item: code, itemName: it?.name || '', ...relink(l, code) }, 'kg', l.kg);
  }));
  // Phiếu xuất: chọn dòng tồn khác (mã hàng / lot / vị trí / tình trạng / công ty) cho dòng i, hoặc thêm dòng mới
  const pickStock = (i, r) => {
    const base = { item: r.item, itemName: r.itemName || '', lot: r.lot || '', mfgDate: r.mfgDate || '', expDate: r.expDate || '', inDate: r.inDate || '',
      location: r.location, goodsStatus: r.goodsStatus || 'KTC', pledgee: r.pledgee || '', company: r.company || '' };
    setLines((ls) => {
      if (i >= ls.length) {
        const ol = order ? orderLineChoices(order, r.item, m.type)[0] : null;
        return [...ls, { ...base, kg: '', bags: '', pallets: '', ...(ol ? { orderLine: ol.no } : ls[0]?.orderLine != null ? { orderLine: ls[0].orderLine } : {}) }];
      }
      return ls.map((l, j) => (j !== i ? l : { ...l, ...base, ...relink(l, r.item) }));
    });
    setPicking(null);
  };
  const addInLine = () => setLines((ls) => [...ls, { ...(ls[ls.length - 1] || {}), lot: '', kg: '', bags: '', pallets: '' }]);
  const total0 = (m.lines || []).reduce((a, l) => a + n(l.kg), 0);
  const total1 = lines.reduce((a, l) => a + n(l.kg), 0);
  // Dòng phiếu mà mã hàng không khớp dòng đơn đang gắn → cần tích "đổi mã hàng dòng đơn" hoặc chọn dòng đơn khác
  const olOf = (l) => order?.lines.find((x) => x.no === l.orderLine);
  const mismatch = (l) => order && n(l.kg) > 0 && olOf(l) && olOf(l).item !== l.item;
  const retag = useMemo(() => {
    const o = {};
    for (const l of lines) if (mismatch(l) && retagOn[l.orderLine]) o[l.orderLine] = { item: l.item, itemName: itemMap.get(l.item)?.name || l.itemName || '' };
    return o;
  }, [lines, retagOn, order, itemMap]); // eslint-disable-line react-hooks/exhaustive-deps
  const changes = lineDiff(m.lines || [], lines.filter((l) => n(l.kg) > 0 || n(l.bags) > 0));

  // Kiểm tra trước khi lưu (phiếu đã ghi tồn: giao dịch kiểm tra thêm tồn kho, số lượng đơn)
  const check = () => {
    for (const [i, l] of lines.entries()) {
      if (n(l.kg) < 0 || n(l.bags) < 0 || n(l.pallets) < 0) return `Dòng ${i + 1}: số lượng không được âm.`;
      if (!(n(l.kg) > 0)) continue;
      if (!l.item || !itemMap.has(l.item)) return `Dòng ${i + 1}: chọn mã hàng có trong danh mục.`;
      if (!l.location) return `Dòng ${i + 1}: chọn vị trí.`;
      if (!isOut && l.goodsStatus === 'HTC' && !l.pledgee) return `Dòng ${i + 1}: hàng HTC cần bên nhận thế chấp.`;
      if (mismatch(l) && !retagOn[l.orderLine]) return `Dòng ${i + 1}: mã hàng ${l.item} khác dòng đơn ${m.orderId} #${l.orderLine} (${olOf(l).item}). Chọn dòng đơn đúng, hoặc tích "Đổi luôn mã hàng dòng đơn" nếu đơn cũng ghi nhầm.`;
      if (order && l.orderLine != null && !olOf(l)) return `Dòng ${i + 1}: dòng đơn #${l.orderLine} không còn trong ${m.orderId}.`;
    }
    if (!lines.some((l) => n(l.kg) > 0)) return 'Phiếu phải còn ít nhất 1 dòng có số lượng. Muốn bỏ cả phiếu thì dùng Hủy phiếu.';
    // Phiếu xuất chờ giải chấp: dòng giữ nguyên hàng chỉ được giảm (hàng đã giữ chỗ theo số cũ)
    if (isOut && m.status === 'wait_release') {
      const same = (a, b) => a && b && a.item === b.item && (a.lot || '') === (b.lot || '') && a.location === b.location;
      const bad = lines.find((l, i) => same(l, m.lines[i]) && n(l.kg) > n(m.lines[i]?.kg) + 0.001);
      if (bad) return `Phiếu chờ giải chấp chỉ được giảm số lượng (${bad.item}). Cần xuất thêm thì lập phiếu xuất mới.`;
    }
    // Phiếu nhập chờ thủ kho nhận: không vượt phần đơn còn phải nhập (trừ các phiếu chờ khác)
    if (m.type === 'in' && m.status === 'pending' && order && order.type !== 'SO') {
      const mine = {};
      for (const l of m.lines) mine[l.orderLine] = (mine[l.orderLine] || 0) + n(l.kg);
      const want = {};
      for (const l of lines) want[l.orderLine] = (want[l.orderLine] || 0) + n(l.kg);
      const tol = 1 + n(order.tolerancePct) / 100;
      for (const [no, kg] of Object.entries(want)) {
        const ol = order.lines.find((x) => String(x.no) === String(no));
        if (!ol) continue;
        const others = (pendIn.get(order.id)?.byLine?.[no] || 0) - (mine[no] || 0);
        const cap = (order.type === 'PO' ? openKg(order, ol, 'in') * tol : openKg(order, ol, 'in')) - others;
        if (kg > cap + 0.001) return `${ol.item}: đơn ${order.id} chỉ còn ${fmtNum(Math.max(0, cap), 2)} kg chưa lập phiếu nhập, phiếu đang ghi ${fmtNum(kg, 2)} kg.`;
      }
    }
    if (posted && !reason.trim()) return 'Ghi lý do sửa (phiếu đã ghi tồn kho).';
    return '';
  };
  const save = async () => {
    const e = check();
    if (e) return setErr(e);
    setErr(''); setBusy(true);
    try {
      const patch = { date: h.date, note: h.note.trim(), lines: lines.filter((l) => n(l.kg) > 0 || n(l.bags) > 0).map((l) => ({ ...l, kg: r3(n(l.kg)), bags: r3(n(l.bags)), pallets: r3(n(l.pallets)),
        itemName: itemMap.get(l.item)?.name || l.itemName || '', pledgee: l.goodsStatus === 'HTC' ? l.pledgee || '' : '' })) };
      if (m.type === 'in') patch.refNo = h.refNo.trim();
      if (isOut && orderIsSO(m)) patch.shipCode = h.shipCode.trim();
      const next = await saveSlipEdit(m, patch, reason.trim(), { email, name }, { retag });
      onSaved?.(next);
      onClose();
    } catch (e2) {
      setErr(e2.code === 'permission-denied' ? 'Bạn không có quyền sửa phiếu này.' : e2.message);
    }
    setBusy(false);
  };

  const olOpts = (l) => (order ? order.lines.filter((x) => x.item === l.item || x.no === l.orderLine) : []);
  return (
    <Modal title={`✏️ Sửa ${isOut ? 'phiếu xuất' : 'phiếu nhập'} ${m.id}`} onClose={onClose} wide>
      <p className="small" style={{ marginTop: 0 }}>
        Sửa được <b>mã hàng, lot, vị trí, tình trạng, số lượng</b>, thêm / bỏ dòng.{' '}
        {posted ? <>Phiếu <b>đã ghi tồn kho</b>: lưu sẽ đảo số cũ và ghi số mới vào tồn kho, pallet vị trí và số {isOut ? 'đã giao' : 'đã nhận'} của đơn <b>{m.orderId || '–'}</b> trong cùng 1 lần.</>
          : <>Phiếu <b>chưa ghi tồn</b> ({m.status === 'pending' ? 'chờ thủ kho nhận' : 'chờ giải chấp'}): lưu chỉ sửa phiếu; phần còn phải {isOut ? 'xuất' : 'nhập'} của đơn <b>{m.orderId || '–'}</b> tự tính lại.</>}
        {' '}Mọi thay đổi ghi vào lịch sử phiếu{m.orderId ? ' và lịch sử đơn' : ''}.
      </p>
      <div className="form-grid">
        <label className="field"><span>Ngày phiếu</span><input type="date" value={h.date} onChange={(e) => setH({ ...h, date: e.target.value })} /></label>
        {m.type === 'in' && <label className="field"><span>Số chứng từ</span><input value={h.refNo} onChange={(e) => setH({ ...h, refNo: e.target.value })} /></label>}
        {isOut && orderIsSO(m) && <label className="field"><span>Giao đến (mã giao)</span><input value={h.shipCode} onChange={(e) => setH({ ...h, shipCode: e.target.value })} /></label>}
        <label className="field full"><span>Ghi chú</span><input value={h.note} onChange={(e) => setH({ ...h, note: e.target.value })} /></label>
      </div>
      <div className="table-wrap" style={{ margin: '10px 0' }}>
        <table>
          <thead><tr><th>#</th><th>Mã hàng</th>{order && <th>Dòng đơn</th>}<th>Lot</th><th>Vị trí</th><th>TTHH</th>{isOut && <th>Công ty</th>}<th className="num">Kg cũ</th><th className="num">Số kg</th><th className="num">Pallet</th><th className="num">Số bao</th><th></th></tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const off = !(n(l.kg) > 0);
              const o = m.lines[i];
              const chg = (k) => (o && String(o[k] || '') !== String(l[k] || '') ? { background: 'var(--amber-soft, #fff7e6)' } : undefined);
              return (
                <tr key={i} style={off ? { opacity: 0.5 } : undefined}>
                  <td className="small">{i + 1}</td>
                  <td style={chg('item')}>
                    {isOut ? <><b>{l.item}</b><div className="small">{itemMap.get(l.item)?.name || l.itemName}</div></>
                      : <div className="cell-add" style={{ minWidth: 200 }}>
                        <Select searchable value={l.item} onChange={(e) => setItem(i, e.target.value)}>
                          <option value="">-- Chọn mã hàng --</option>
                          {l.item && !itemMap.has(l.item) && <option value={l.item}>{l.item}</option>}
                          {items.filter((x) => x.active !== false || x.code === l.item).map((x) => <option key={x.code} value={x.code}>{x.code} – {x.name}</option>)}
                        </Select>
                        <QuickAdd catKey="items" value={l.item} onAdded={(id) => setItem(i, id)} />
                      </div>}
                    {mismatch(l) && (
                      <label className="small req" style={{ display: 'block', marginTop: 4 }}>
                        <input type="checkbox" checked={!!retagOn[l.orderLine]} onChange={(e) => setRetagOn((x) => ({ ...x, [l.orderLine]: e.target.checked }))} />
                        {' '}Đổi luôn mã hàng dòng đơn #{l.orderLine}: {olOf(l).item} → {l.item}
                      </label>
                    )}
                  </td>
                  {order && <td>
                    <Select value={l.orderLine ?? ''} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, orderLine: Number(e.target.value) } : x)))}>
                      {olOpts(l).map((x) => <option key={x.no} value={x.no}>#{x.no} {x.item} · {fmtNum(n(x.qtyKg), 2)} kg</option>)}
                    </Select>
                  </td>}
                  <td style={chg('lot')}>{isOut ? l.lot : <input value={l.lot || ''} style={{ width: 110 }} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, lot: e.target.value } : x)))} />}</td>
                  <td style={chg('location')}>{isOut ? l.location : (
                    <div className="cell-add" style={{ minWidth: 130 }}>
                      <Select searchable value={l.location || ''} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, location: e.target.value } : x)))}>
                        <option value="">-- Vị trí --</option>
                        {l.location && !locs.some((x) => x.code === l.location) && <option value={l.location}>{l.location}</option>}
                        {locs.map((x) => <option key={x.code} value={x.code}>{x.code}{x.zone ? ` · ${x.zone}` : ''}</option>)}
                      </Select>
                      <QuickAdd catKey="locations" value={l.location} preset={{ warehouse: m.warehouse }} onAdded={(id, r) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, location: r?.code || id } : x)))} />
                    </div>)}</td>
                  <td style={chg('goodsStatus')}>{isOut ? <>{l.goodsStatus}{l.pledgee ? ` (${l.pledgee})` : ''}</> : <>
                    <Select value={l.goodsStatus || 'KTC'} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, goodsStatus: e.target.value } : x)))}>
                      {(statuses.length ? statuses : [{ code: 'KTC' }, { code: 'HTC' }, { code: 'DGC' }]).map((x) => <option key={x.code} value={x.code}>{x.code}</option>)}
                    </Select>
                    {l.goodsStatus === 'HTC' && <input value={l.pledgee || ''} placeholder="Bên nhận TC" style={{ width: 90, marginTop: 2 }} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, pledgee: e.target.value } : x)))} />}</>}</td>
                  {isOut && <td className="small">{l.company}</td>}
                  <td className="num small">{o ? fmtNum(o.kg, 2) : <span className="badge blue">mới</span>}</td>
                  <td className="num"><NumInput min="0" step="any" style={{ width: 110 }} value={l.kg} onChange={(e) => setLine(i, 'kg', e.target.value)} /></td>
                  <td className="num"><NumInput min="0" step="any" style={{ width: 80 }} value={l.pallets} onChange={(e) => setLine(i, 'pallets', e.target.value)} /></td>
                  <td className="num"><NumInput min="0" step="any" style={{ width: 90 }} value={l.bags} onChange={(e) => setLine(i, 'bags', e.target.value)} /></td>
                  <td className="nowrap">
                    {isOut && <button type="button" className="btn sm" title="Chọn dòng tồn khác: đổi mã hàng, lot, vị trí, tình trạng" onClick={() => setPicking(i)}>🔁 Đổi hàng / lot / vị trí</button>}
                    <button type="button" className="btn ghost sm" title="Bỏ dòng này (số lượng 0)" onClick={() => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, kg: 0, bags: 0, pallets: 0 } : x)))}>✕</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot><tr><td colSpan={5 + (order ? 1 : 0) + (isOut ? 1 : 0)}><b>Tổng</b></td><td className="num small">{fmtNum(total0, 2)}</td><td className="num"><b>{fmtNum(total1, 2)}</b></td><td colSpan={3} className="small">{Math.abs(total1 - total0) > 0.001 ? `${total1 > total0 ? '+' : '−'}${fmtNum(Math.abs(total1 - total0), 2)} kg so với phiếu cũ` : ''}</td></tr></tfoot>
        </table>
      </div>
      <button type="button" className="btn sm" onClick={() => (isOut ? setPicking(lines.length) : addInLine())}>+ Thêm dòng</button>
      {changes.length > 0 && <div className="hint" style={{ margin: '8px 0' }}><b>Sẽ thay đổi:</b><ul style={{ margin: '4px 0 0 18px' }}>{changes.map((c) => <li key={c}>{c}</li>)}</ul></div>}
      <label className="field"><span>Lý do sửa{posted && <b className="req"> *</b>}</span><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="VD: lập nhầm mã hàng, cân lại thực tế, khách lấy thiếu…" /></label>
      <ErrorBox error={err} />
      <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Thôi</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : posted ? 'Lưu & cập nhật tồn, đơn' : 'Lưu phiếu'}</button></div>
      {picking != null && <StockPick m={m} line={lines[picking]} onClose={() => setPicking(null)} onPick={(r) => pickStock(picking, r)} />}
    </Modal>
  );
}

// Chọn dòng tồn trong kho của phiếu xuất (tìm theo mã hàng, tên, lot, vị trí). Phiếu đã ghi tồn: số "có thể xuất"
// cộng lại phần chính phiếu này đang lấy ở dòng tồn đó (vì lưu sẽ trả lại trước rồi mới lấy mới)
function StockPick({ m, line, onClose, onPick }) {
  const { rows, loading } = useStock(m.warehouse);
  const [q, setQ] = useState('');
  const back = useMemo(() => {
    const b = new Map();
    if (m.status !== 'posted') return b;
    for (const l of m.lines || []) {
      const id = stockId({ ...l, warehouse: m.warehouse, company: l.company ?? m.company ?? '' });
      b.set(id, (b.get(id) || 0) + n(l.kg));
    }
    return b;
  }, [m]);
  const list = useMemo(() => {
    const all = [...rows];
    // Dòng tồn đã hết vì chính phiếu này lấy: vẫn cho chọn lại
    for (const l of m.lines || []) {
      const id = stockId({ ...l, warehouse: m.warehouse, company: l.company ?? m.company ?? '' });
      if (m.status === 'posted' && !all.some((r) => r._id === id)) all.push({ _id: id, warehouse: m.warehouse, ...l, kg: 0, bags: 0, pallets: 0 });
    }
    const words = norm(q).split(' ').filter(Boolean);
    return all.map((r) => ({ ...r, avail: n(r.kg) + (back.get(r._id) || 0) }))
      .filter((r) => r.avail > 0.0005 && words.every((w) => norm([r.item, r.itemName, r.lot, r.location, r.goodsStatus, r.company].join(' ')).includes(w)))
      .sort((a, b) => String(a.item).localeCompare(String(b.item)) || String(a.location).localeCompare(String(b.location)) || String(a.lot).localeCompare(String(b.lot)));
  }, [rows, q, back, m]);
  return (
    <Modal title={`Chọn hàng trong kho ${m.warehouse}`} onClose={onClose} wide>
      <p className="small" style={{ marginTop: 0 }}>{line ? <>Đang là <b>{line.item}</b> lot {line.lot || '-'} ở {line.location} ({line.goodsStatus}). Chọn dòng tồn đúng: số lượng giữ nguyên, sửa lại ở bảng nếu cần.</> : 'Chọn dòng tồn để thêm vào phiếu.'}</p>
      <input type="search" autoFocus placeholder="Tìm mã hàng, tên, lot, vị trí…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
      <div className="table-wrap" style={{ maxHeight: '60vh' }}>
        {loading ? <p className="small">Đang tải tồn…</p> : !list.length ? <Empty text="Không có tồn khớp" /> : (
          <table>
            <thead><tr><th></th><th>Mã hàng</th><th>Tên hàng</th><th>Lot</th><th>Vị trí</th><th>TTHH</th><th>Công ty</th><th className="num">Có thể xuất (kg)</th><th className="num">Bao</th></tr></thead>
            <tbody>{list.slice(0, 300).map((r) => (
              <tr key={r._id}><td><button type="button" className="btn primary sm" onClick={() => onPick(r)}>Chọn</button></td>
                <td><b>{r.item}</b></td><td className="small">{r.itemName}</td><td>{r.lot || '-'}</td><td>{r.location}</td><td>{r.goodsStatus}{r.pledgee ? ` (${r.pledgee})` : ''}</td><td>{r.company}</td>
                <td className="num">{fmtNum(r.avail, 2)}</td><td className="num">{fmtNum(r.bags)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {list.length > 300 && <p className="small">Hiện 300 dòng đầu, gõ thêm để lọc.</p>}
    </Modal>
  );
}

const orderIsSO = (m) => (m.orderType || String(m.orderId || '').slice(0, 2)) === 'SO';
