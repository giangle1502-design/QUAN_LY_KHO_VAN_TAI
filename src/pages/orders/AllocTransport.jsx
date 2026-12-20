import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { isAdminDone, pendingDispatch, pointOf, pointText, kindText } from '../../lib/dispatch';
import { createPlannedTrips } from '../../lib/transport';
import { STATUS_META } from '../../lib/trips';
import { fmtDate, fmtNum, today } from '../../lib/utils';
import { ErrorBox, Modal } from '../../components/ui';
import { carrierCodeOf } from '../../lib/carrierCode';
import { isPortWh } from '../../lib/whGroups';
import { CustomsBadge } from '../../components/CustomsBits';
import { notifyCarrierEir } from '../../lib/customs';

// ============================================================================
// Kế hoạch phân bổ → "Giao đơn vị vận tải" (sheet Cost cont: mỗi cont 1 xe)
// Dòng kế hoạch đã tạo đơn (SO / STO) và đã chọn nhà vận chuyển: bấm Giao đơn vị vận tải để lập Shipment (chuyến)
// cho đơn vị đó ngay trên trang này, không phải sang Vận chuyển → DO / STO chờ vận tải. Các mã hàng cùng số cont,
// cùng nhà vận chuyển, cùng nơi lấy và điểm giao đi chung 1 Shipment (1 cont = 1 xe).
// Đơn vị vận tải thấy Shipment ở trang Vận chuyển / link tài xế như mọi chuyến khác.
// ============================================================================

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const kg = (v) => fmtNum(n(v), 2);

// Chuyến đã lập từ các dòng kế hoạch (theo số đơn của dòng kế hoạch, mỗi lần đọc tối đa 30 đơn)
export function useAllocTrips(allocs) {
  const ids = useMemo(() => [...new Set(allocs.filter((a) => a.orderId && a.carrier && a.status !== 'cancelled').map((a) => a.orderId))].sort().join(','), [allocs]);
  const [map, setMap] = useState({});
  useEffect(() => {
    const list = ids ? ids.split(',') : [];
    const parts = {};
    const offs = [];
    for (let i = 0; i < list.length; i += 30) {
      const k = i;
      offs.push(onSnapshot(query(collection(db, 'trips'), where('orderIds', 'array-contains-any', list.slice(i, i + 30))), (s) => {
        parts[k] = s.docs.map((d) => ({ ...d.data(), id: d.id }));
        setMap({ ...parts });
      }, () => { parts[k] = []; setMap({ ...parts }); }));
    }
    if (!list.length) setMap({});
    return () => offs.forEach((off) => off());
  }, [ids]);
  return useMemo(() => {
    const seen = new Map();
    Object.values(map).flat().forEach((t) => seen.set(t.id, t));
    return [...seen.values()];
  }, [map]);
}

// Theo từng dòng kế hoạch: các chuyến đã giao (trừ chuyến hủy) + phần còn chờ giao vận tải
export function useAllocTransport(allocs, orderMap) {
  const trips = useAllocTrips(allocs);
  return useMemo(() => {
    const byAlloc = new Map();
    for (const t of trips) {
      if (t.status === 'cancelled') continue;
      for (const l of t.lines || []) if (l.allocId) byAlloc.set(l.allocId, [...(byAlloc.get(l.allocId) || []).filter((x) => x.id !== t.id), t]);
    }
    const live = allocs.filter((a) => a.orderId && a.status !== 'cancelled');
    const orders = [...new Set(live.map((a) => a.orderId))].map((id) => orderMap.get(id)).filter(Boolean);
    const pending = new Map(pendingDispatch({ orders, plans: [], allocs: live, moves: [], trips }).filter((r) => r.src === 'alloc').map((r) => [r.srcId, r]));
    return { trips: byAlloc, pending };
  }, [trips, allocs, orderMap]);
}

// Ô "Vận tải" của dòng kế hoạch: chuyến đã giao / nút giao
export function TransportCell({ a, tr, canGive, onGive, hideBtn }) {
  const ts = tr.trips.get(a._id) || [];
  const p = tr.pending.get(a._id);
  return (
    <div className="small">
      {ts.map((t) => (
        <div key={t.id}>🚚 <Link to="/van-tai?tab=chuyen" className="mono">{t.id}</Link> <span title={t.carrierName || ''}>{carrierCodeOf(t)}</span>
          {t.plate ? ` · ${t.plate}` : ''} <span className={'badge ' + (STATUS_META[t.status]?.tone || '')}>{STATUS_META[t.status]?.label || t.status}</span></div>
      ))}
      {p && hideBtn && <span>Chờ giao (giao cả cont ở dòng cont)</span>}
      {p && !hideBtn && <button type="button" className="btn sm primary" disabled={!canGive} title={canGive ? `Giao ${kg(p.kg)} kg cho ${a.carrier}` : 'Chỉ quản trị giao vận tải'} onClick={onGive}>🚚 Giao đơn vị vận tải</button>}
      {!p && !ts.length && a.orderId && !a.carrier && ['ordered', 'partial'].includes(a.st) && <span style={{ color: 'var(--amber)' }}>Chọn nhà vận chuyển để giao</span>}
    </div>
  );
}

// Gom dòng chờ giao thành Shipment: cùng cont (hoặc dòng lẻ), cùng nhà vận chuyển, nơi lấy, công ty, điểm giao
function groupRows(rows, allocMap) {
  const m = new Map();
  for (const r of rows) {
    const a = allocMap.get(r.srcId) || {};
    const k = [a.contNo ? `c:${a.contNo}` : `a:${r.srcId}`, r.carrier, r.warehouse, r.company, pointOf(r)].join('|');
    const g = m.get(k) || { key: k, contNo: a.contNo || '', contType: a.contType || '', rows: [], allocs: [] };
    g.rows.push(r); g.allocs.push(a);
    m.set(k, g);
  }
  return [...m.values()].map((g) => {
    const f = g.rows[0];
    const date = g.rows.map((r) => r.date).filter(Boolean).sort()[0] || '';
    return { ...g, carrier: f.carrier, warehouse: f.warehouse, company: f.company, point: pointText(f), date: date > today() ? date : today(),
      kg: g.rows.reduce((s, r) => s + r.kg, 0), items: g.rows.flatMap((r) => r.items) };
  });
}

export function GiveCarrierModal({ rows, allocs, cats, user, onClose, customs = new Map() }) {
  const allocMap = useMemo(() => new Map(allocs.map((a) => [a._id, a])), [allocs]);
  const groups = useMemo(() => groupRows(rows, allocMap), [rows, allocMap]);
  const [on, setOn] = useState(() => Object.fromEntries(groups.map((g) => [g.key, true])));
  const [dates, setDates] = useState(() => Object.fromEntries(groups.map((g) => [g.key, g.date])));
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const car = (c) => (cats.carriers || []).find((x) => x.code === c);
  const wh = (c) => (cats.warehouses || []).find((x) => x.code === c);
  // Admin tự hoàn thành (Grab, Lalamove…): admin tự lo, không tạo Shipment / không chuyển qua vận tải
  const pick = groups.filter((g) => on[g.key] && !isAdminDone(car(g.carrier)));
  // Cont lấy ở kho Cảng: nên có Mã EIR (đơn vị khai HQ đã lấy đúng cont) trước khi giao vận tải
  const hqOf = (g) => customs.get(g.allocs.find((a) => a.customsId)?.customsId);
  const noEir = (g) => isPortWh(g.warehouse) && hqOf(g)?.status !== 'done';
  const nNoEir = pick.filter(noEir).length;
  const go = async () => {
    setErr('');
    const bad = pick.find((g) => !car(g.carrier));
    if (bad) { setErr(`Nhà vận chuyển ${bad.carrier} không có trong danh mục Đơn vị vận tải.`); return; }
    if (!pick.length) { setErr('Tick ít nhất 1 Shipment.'); return; }
    setBusy(true);
    const made = [];
    try {
      for (const g of pick) {
        const a0 = g.allocs[0] || {};
        const contTxt = g.contNo ? `Cont ${g.contNo}${g.contType ? ` (${g.contType})` : ''}` : '';
        const dl = [a0.demurrageDate ? `hạn lưu bãi ${fmtDate(a0.demurrageDate)}` : '', a0.detentionDate ? `hạn lưu cont ${fmtDate(a0.detentionDate)}` : ''].filter(Boolean).join(', ');
        const [id] = await createPlannedTrips({ wh: wh(g.warehouse) || { code: g.warehouse }, carrier: car(g.carrier), trips: [{
          date: dates[g.key] || today(), company: g.company, lines: g.items,
          note: [contTxt, dl, note.trim()].filter(Boolean).join(' · '),
          extra: { allocIds: g.rows.map((r) => r.srcId), ...(g.contNo ? { contNo: g.contNo } : {}), ...(g.contType ? { contType: g.contType } : {}),
            ...(a0.demurrageDate ? { demurrageDate: a0.demurrageDate } : {}), ...(a0.detentionDate ? { detentionDate: a0.detentionDate } : {}) },
        }] }, user, 'Giao vận tải từ kế hoạch phân bổ');
        made.push(id);
        // Cont đã có EIR trước khi giao vận tải: báo ngay đơn vị vận tải vào lấy EIR + lệnh hạ rỗng gửi tài xế
        if (hqOf(g)?.status === 'done') { try { await notifyCarrierEir(g.carrier, [hqOf(g)], user); } catch { /* bỏ qua */ } }
      }
      onClose(`Đã giao ${made.length} Shipment cho đơn vị vận tải: ${made.join(', ')}. Đơn vị vận tải thấy ngay ở trang Vận chuyển / link tài xế.`);
    } catch (e) {
      setErr(`${made.length ? `Đã giao ${made.join(', ')}. ` : ''}${e.code === 'permission-denied' ? 'Không có quyền lập chuyến (chỉ quản trị).' : e.message}`);
      setBusy(false);
    }
  };
  return (
    <Modal title="🚚 Giao đơn vị vận tải" onClose={() => onClose('')} wide>
      <p className="hint">Mỗi dòng dưới đây thành 1 Shipment (1 xe) gửi cho nhà vận chuyển đã chọn. Các mã hàng cùng số cont đi chung 1 xe. Sau khi giao, đơn vị vận tải nhập số xe, tài xế và chạy chuyến như bình thường.</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th><input type="checkbox" checked={pick.length === groups.length} onChange={(e) => setOn(Object.fromEntries(groups.map((g) => [g.key, e.target.checked])))} /></th>
            <th>Cont</th><th>Khai HQ / EIR</th><th>Nhà vận chuyển</th><th>Lấy hàng tại</th><th>Giao đến</th><th>Mã hàng</th><th className="num">Số lượng (kg)</th><th>Ngày đi</th><th>Đơn</th></tr></thead>
          <tbody>{groups.map((g) => (
            <tr key={g.key}>
              <td><input type="checkbox" checked={!!on[g.key]} onChange={(e) => setOn((m) => ({ ...m, [g.key]: e.target.checked }))} /></td>
              <td className="mono">{g.contNo || '–'}{g.contType ? <div className="small">{g.contType}</div> : null}</td>
              <td className="small">{!isPortWh(g.warehouse) ? '–' : hqOf(g) ? <><CustomsBadge st={hqOf(g).status} />{hqOf(g).eir ? <div>EIR <b className="mono">{hqOf(g).eir}</b></div> : null}</> : <span style={{ color: 'var(--amber)' }}>Chưa gửi khai HQ</span>}</td>
              <td><b>{g.carrier}</b><div className="small">{car(g.carrier)?.name || ''}{car(g.carrier) ? ` · ${kindText(car(g.carrier))}` : ' · không có trong danh mục'}</div></td>
              <td>{g.warehouse}<div className="small">{wh(g.warehouse)?.name || ''}{g.items[0]?.location ? ` · vị trí ${g.items[0].location}` : ''}</div></td>
              <td>{g.point}</td>
              <td>{[...new Set(g.items.map((i) => i.item))].join(', ')}</td>
              <td className="num"><b>{kg(g.kg)}</b><div className="small">= {fmtNum(g.kg / 1000, 3)} tấn</div></td>
              <td><input type="date" value={dates[g.key] || ''} onChange={(e) => setDates((m) => ({ ...m, [g.key]: e.target.value }))} /></td>
              <td className="mono small">{[...new Set(g.items.map((i) => i.orderId))].join(', ')}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="form-grid" style={{ marginTop: 10 }}>
        <label className="field full"><span>Ghi chú cho đơn vị vận tải (không bắt buộc)</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: lấy cont trước 10h, hạ rỗng tại ICD Phước Long" /></label>
      </div>
      {nNoEir > 0 && <div className="warn-box" style={{ marginTop: 8 }}>⚠ {nNoEir} cont lấy ở kho Cảng <b>chưa có Mã EIR</b>: đơn vị vận tải có thể lấy sai cont. Nên gửi khai HQ và chờ có EIR rồi mới giao (vẫn giao được; khi có EIR, bấm 📋 Copy thông tin cont gửi tài xế qua Zalo).</div>}
      <ErrorBox error={err} />
      <div className="actions" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
        <button type="button" className="btn" onClick={() => onClose('')}>Hủy</button>
        <button type="button" className="btn primary" disabled={busy || !pick.length} onClick={go}>{busy ? 'Đang giao…' : `🚚 Giao ${pick.length} Shipment`}</button>
      </div>
    </Modal>
  );
}
