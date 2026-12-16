import { useApp as useHrApp } from '../hr/context/AppContext';
import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { parsePlateQr, parseScan, parseTripQr, verifyPlateQr, verifyTripQr } from '../../lib/qr';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { arrayUnion, collection, doc, getDoc, getDocs, limit, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection, useMyWarehouses, useOpWarehouse, useTrips } from '../../lib/hooks';
import { ST, STATUS_META, afterExit, afterProcess, destPhase, fmtTime, inYard, isUnloading, matchesTrip, nowISO, tripContList, vnDate, waitingIn, yardWh } from '../../lib/trips';
import { plateKey } from '../../lib/transport';
import { fmtDate, fmtNum, norm, normPlate } from '../../lib/utils';
import { TripCard, WarehousePicker } from '../../components/TripBits';
import { Empty, ErrorBox } from '../../components/ui';
import Select from '../../components/Select';
import { QuickAdd, WithAdd } from '../../components/FormTools';
import { locWh } from '../../lib/whGroups';
import { gateBackfill, gateSync } from '../../lib/gate';

// Cập nhật chuyến xe + ghi lịch sử thao tác
export function useTripAction() {
  const { email, name } = useApp();
  const [err, setErr] = useState('');
  const run = async (trip, patch, action) => {
    setErr('');
    try {
      const at = nowISO();
      await updateDoc(doc(db, 'trips', trip.id), {
        ...patch,
        updatedAt: at, updatedBy: email,
        history: arrayUnion({ at, by: email, byName: name, action, status: patch.status || trip.status }),
      });
      if (patch.status || patch.plate) await gateSync({ ...trip, ...patch }, trip.plate);
    } catch (e) {
      setErr(e.code === 'permission-denied' ? 'Bạn không có quyền thực hiện bước này.' : e.message);
    }
  };
  return [run, err];
}

function Section({ title, count, children }) {
  return (
    <div className="section">
      <div className="section-head">{title} <span className="count">{count}</span></div>
      {children}
    </div>
  );
}

function OpsHead({ title, wh, setWh, q, setQ, ph }) {
  return (
    <>
      <div className="page-head"><h1>{title}</h1></div>
      <div className="toolbar">
        <WarehousePicker value={wh} onChange={setWh} />
        <input type="search" placeholder={ph || 'Tìm biển số, tài xế, khách, mã chuyến…'} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
    </>
  );
}

const byTime = (k) => (a, b) => String(a[k] || '').localeCompare(String(b[k] || ''));

// ---------------------------------------------------------------- Bảo vệ
// Gom các chuyến cùng số xe (Job / nhiều Shipment trên 1 xe) thành 1 thẻ: bảo vệ bấm 1 lần
export function groupByPlate(list) {
  const m = new Map();
  for (const t of list) {
    const k = plateKey(t.plate) || t.id;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m.values()];
}
const minOf = (ts, k) => ts.map((t) => t[k] || '').filter(Boolean).sort()[0] || '';

// Bảo vệ (hoặc quản trị làm thay): xe đã đến kho → ghi giờ đăng ký, thủ kho gọi vào cửa theo thứ tự này
export async function guardArrive(act, trips) {
  const at = nowISO();
  for (const t of trips) {
    // Xe giao hàng vào kho: bảo vệ xác nhận = xe đến điểm giao
    if (destPhase(t)) await act(t, { status: ST.WAITING_GATE, yard: 'dest', gateConfirmTime: at, driverAtDestAt: at }, 'Bảo vệ xác nhận xe đến điểm giao (xếp tài)');
    else await act(t, { status: ST.WAITING_GATE, gateConfirmTime: at, ...(t.arrivalTime ? {} : { arrivalTime: at, arrivalDate: vnDate(at) }) }, 'Bảo vệ xác nhận xe đã đến kho (xếp tài)');
  }
}
// Bảo vệ (hoặc quản trị làm thay): xe ra cổng
export async function guardExit(act, trips) {
  const at = nowISO();
  for (const t of trips) {
    // Chuyến đã hủy khi xe còn trong kho (kế toán / quản trị hủy): ra cổng xong mới thành Đã hủy
    if (t.cancelPending) { await act(t, { status: ST.CANCELLED, gateExitTime: at }, `Bảo vệ cho xe ra cổng (chuyến đã hủy: ${t.cancelReason || ''})`); continue; }
    const status = afterExit(t);
    await act(t, { status, gateExitTime: at, ...(status === ST.COMPLETED && !t.deliveryCompleteTime ? { deliveryCompleteTime: at } : {}) }, 'Bảo vệ xác nhận xe ra cổng');
  }
}
// Hủy chuyến (LE 15/12/2026): xe đã đăng ký vào kho (đang chờ cửa / đang ở cửa) mà không nhập / xuất →
// chuyến sang "Chờ ra cổng" kèm lý do, bảo vệ cho xe ra rồi mới thành Đã hủy. Xe chưa vào kho: hủy luôn.
export const inYardNow = (t) => inYard(t) && [ST.WAITING_GATE, ST.PROCESSING].includes(t.status);
export async function cancelTrips(act, trips, why) {
  const at = nowISO();
  for (const t of trips) {
    if (inYardNow(t)) await act(t, { status: ST.WAITING_EXIT, cancelPending: true, cancelReason: why, cancelTime: at }, `Hủy chuyến (xe chờ ra cổng): ${why}`);
    else await act(t, { status: ST.CANCELLED, cancelReason: why, cancelTime: at }, `Hủy chuyến: ${why}`);
  }
}

// Quản trị hủy chuyến (xe đã đăng ký nhưng không lấy hàng): chọn lý do trong danh mục Lý do (+ thêm nhanh)
export function CancelTrip({ trips, act }) {
  const { hasRole } = useApp();
  const reasons = useCollection('reasons').rows.filter((r) => r.appliesTo === 'Hủy chuyến');
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState('');
  if (!hasRole('ke_toan')) return null;
  if (!open) return <button className="btn ghost sm" title="Xe đã đăng ký nhưng không nhập / xuất: xe chuyển sang chờ ra cổng kèm lý do" onClick={() => setOpen(true)}>✕ Hủy chuyến</button>;
  return (
    <span className="cell-add" style={{ gap: 4 }}>
      <Select value={why} onChange={(e) => setWhy(e.target.value)}>
        <option value="">-- Lý do hủy --</option>
        {reasons.map((r) => <option key={r.code} value={`${r.code} – ${r.name}`}>{r.name}</option>)}
        <option value="Khác">Khác</option>
      </Select>
      <QuickAdd catKey="reasons" preset={{ appliesTo: 'Hủy chuyến' }} onAdded={(id, r) => setWhy(`${id} – ${r?.name || ''}`)} />
      <button className="btn danger sm" disabled={!why} onClick={async () => {
        if (!window.confirm(`Hủy ${trips.length > 1 ? `${trips.length} chuyến của xe` : 'chuyến'} ${trips[0].plate || trips[0].id}?${trips.some(inYardNow) ? '\nXe đang trong kho: chuyển sang chờ ra cổng, bảo vệ thấy lý do hủy.' : ''}`)) return;
        await cancelTrips(act, trips, why);
        setOpen(false);
      }}>Hủy</button>
      <button className="btn ghost sm" onClick={() => setOpen(false)}>Thôi</button>
    </span>
  );
}

// Thẻ xe cho bảo vệ: biển số thật to, ít chữ, 1 nút lớn
function GuardCard({ trips, stt, time, children, note }) {
  const t = trips[0];
  const parties = [...new Set(trips.flatMap((x) => (x.lines || []).map((l) => l.partyName || l.partyCode)).filter(Boolean))];
  return (
    <div className="guard-card">
      <div className="guard-top">
        {stt ? <span className="guard-stt">{stt}</span> : null}
        <span className="guard-plate">{t.plate || '(chưa có số xe)'}</span>
        {tripContList(trips).length ? <span className="guard-cont mono" title="Số cont">📦 {tripContList(trips).join(', ')}</span> : null}
        <span className={'badge ' + (isUnloading(t) || destPhase(t) ? 'teal' : 'blue')}>{isUnloading(t) || destPhase(t) ? '⬇ Giao hàng vào kho' : '⬆ Lấy hàng'}</span>
      </div>
      <div className="guard-info">
        {/* Bảo vệ đối chiếu giấy tờ: tên tài xế, CCCD, đơn vị vận tải */}
        <div>👤 Tài xế: <b>{t.driverName || '—'}</b>{t.driverPhone ? ` · ☎ ${t.driverPhone}` : ''}</div>
        <div>🪪 CCCD: <b>{t.idCard || '—'}</b></div>
        <div>🚚 Vận tải: <b>{t.carrierName || t.carrier || '—'}</b></div>
        {parties.length ? <div>🏢 {parties.join(', ')}</div> : null}
        {time ? <div className="small">🕒 {time}</div> : null}
        {trips.some((x) => x.cancelPending) ? <div className="guard-note">⛔ Chuyến đã hủy, không nhập / xuất: <b>{trips.find((x) => x.cancelPending).cancelReason || '—'}</b>. Cho xe ra cổng.</div> : null}
        {note ? <div className="guard-note">{note}</div> : null}
      </div>
      <div className="guard-acts">{children}</div>
    </div>
  );
}

// Tìm chuyến theo chuỗi quét QR (KVT-<số phiếu>-<số chuyến>, số Job) hoặc số phiếu gõ tay
async function findByScan(raw, all) {
  // QR theo số xe (tài xế quét QR dán ở cổng, gõ số xe): tìm chuyến của xe đó ở kho này
  const pq = parsePlateQr(raw);
  if (pq) {
    const v = await verifyPlateQr(pq);
    if (v !== 'ok') return { codes: [pq.plate], hits: [], err: v === 'expired' ? 'Mã QR đã hết hạn (ảnh chụp cũ?). Bảo tài xế mở lại mã QR trên điện thoại.' : 'Mã QR không đúng. Bảo tài xế quét lại QR ở cổng.' };
    return { codes: [pq.plate], plate: pq.plate, hits: all.filter((t) => plateKey(t.plate) === pq.plate) };
  }
  // QR trên điện thoại tài xế (tự đổi 30 giây): kiểm tra mã còn hạn, đúng chuyến
  const tq = parseTripQr(raw);
  if (tq) {
    const t = all.find((x) => x.id === tq.id);
    if (!t) return { codes: [tq.id], hits: [] };
    const v = await verifyTripQr(tq, t);
    if (v !== 'ok') return { codes: [tq.id], hits: [], err: v === 'expired' ? 'Mã QR đã hết hạn (ảnh chụp cũ?). Bảo tài xế mở lại mã QR trên điện thoại.' : 'Mã QR không đúng. Bảo tài xế mở lại mã QR trên điện thoại.' };
    return { codes: [tq.id], hits: [t] };
  }
  // QR trên phiếu in (dự phòng) hoặc gõ số phiếu / số chuyến
  // Gõ / quét số xe (51C-123.45 hay 51C12345 đều được)
  const pk = plateKey(raw);
  if (pk.length >= 5 && /\d/.test(pk) && /[A-Z]/.test(pk)) {
    const byPlate = all.filter((t) => plateKey(t.plate) === pk);
    if (byPlate.length) return { codes: [pk], plate: pk, hits: byPlate, typed: true };
  }
  const codes = parseScan(raw);
  if (!codes.length) return { codes, hits: [] };
  let hits = all.filter((t) => codes.includes(t.id) || (t.jobId && codes.includes(t.jobId)));
  if (!hits.length) {
    for (const c of codes) {
      const s = await getDoc(doc(db, 'movements', c)).catch(() => null);
      if (!s?.exists()) continue;
      const m = s.data();
      hits = m.tripId ? all.filter((t) => t.id === m.tripId) : [];
      // Phiếu chưa gắn chuyến: tìm theo số xe ghi trên phiếu
      if (!hits.length && m.plate) hits = all.filter((t) => plateKey(t.plate) === plateKey(m.plate));
      if (hits.length) break;
    }
  }
  return { codes, hits };
}

// Xe quét QR cổng mà không có chuyến đang chờ ở kho này: tìm chuyến gần nhất của số xe để báo bảo vệ lý do
async function plateWhy(pk, wh) {
  const list = await getDocs(query(collection(db, 'trips'), where('plate', '==', pk), limit(30)))
    .then((q) => q.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []);
  const t = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
  if (!t) return 'Chưa có Shipment nào ghi số xe này: đơn vị vận tải chưa nhập số xe vào chuyến (số xe chỉ ghi trên đơn chưa đủ), hoặc chuyến ghi số xe khác.';
  const st = STATUS_META[t.status]?.label || t.status;
  const when = fmtTime(t.deliveryCompleteTime || t.driverDeliveredAt || t.updatedAt || t.createdAt);
  if (t.status === ST.COMPLETED) return `Chuyến ${t.id} của xe này đã hoàn thành lúc ${when} (tài xế đã bấm giao xong).`;
  if (t.status === ST.CANCELLED) return `Chuyến ${t.id} của xe này đã hủy.`;
  const here = (c) => !!wh && !!c && locWh(c) === locWh(wh);
  const intoHere = !t.destGuard && (t.lines || []).some((l) => here(String(l.partyCode || '').split(',')[0].trim()));
  const at = t.destWarehouse || t.warehouse;
  if (!intoHere && wh && at && !here(at)) return `Chuyến ${t.id} của xe này thuộc kho ${at} (${st}), không phải kho này.`;
  if (intoHere) return `Chuyến ${t.id} (${st}) giao vào kho này nhưng không qua bảo vệ: Kho chung chưa tích « Có bảo vệ & thủ kho điều phối xe ». Báo quản trị.`;
  return `Chuyến ${t.id} đang ở bước ${st}: tài xế chưa bấm « Lấy hàng xong » ở điểm nhận.`;
}

// Quét QR bằng camera điện thoại (máy scan cầm tay gõ thẳng vào ô quét, không cần mở camera)
function CameraScan({ onCode, onClose }) {
  const videoRef = useRef(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream; let raf; let stop = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        const v = videoRef.current; if (!v) return;
        v.srcObject = stream; await v.play();
        const tick = () => {
          if (stop) return;
          if (v.videoWidth) {
            const w = 480; const h = Math.round((v.videoHeight / v.videoWidth) * w);
            canvas.width = w; canvas.height = h; ctx.drawImage(v, 0, 0, w, h);
            const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
            if (code?.data) { stop = true; onCode(code.data); return; }
          }
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch (e) { setErr('Không mở được camera: ' + (e.message || e.name) + '. Cho phép trình duyệt dùng camera rồi thử lại.'); }
    })();
    return () => { stop = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="guard-cam">
      {err ? <div className="error-box">{err}</div> : <video ref={videoRef} playsInline muted />}
      <button className="btn guard-btn ghost-dark" onClick={onClose}>✕ Đóng camera</button>
    </div>
  );
}

export function Guard() {
  const { isAdmin } = useApp();
  const [wh, setWh] = useOpWarehouse();
  const myWhs = useMyWarehouses();
  const [tab, setTab] = useState('in');
  const [q, setQ] = useState('');
  const [cam, setCam] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }
  const [picked, setPicked] = useState(null); // xe vừa quét QR ở tab Đăng ký xe
  const [busy, setBusy] = useState('');
  const scanRef = useRef(null);
  const { rows, error } = useTrips([ST.PLANNED, ST.ARRIVED, ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT, ST.WAITING_DELIVERY], wh, true);
  const [act, err] = useTripAction();
  // Chỉ chuyến chưa hoàn thành cần bảo vệ kho này: xe đến lấy hàng, xe giao hàng vào kho; chuyến kế hoạch phải có số xe
  const all = rows.filter(inYard);
  useEffect(() => { gateBackfill(rows); }, [rows]);
  const k = plateKey(q);
  const hit = (t) => !q || (k && plateKey(t.plate).includes(k)) || matchesTrip(t, q);
  const toIn = groupByPlate(all.filter((t) => waitingIn(t) && (picked ? picked.includes(t.id) : hit(t))))
    .sort((a, b) => (minOf(a, 'arrivalTime') ? 0 : 1) - (minOf(b, 'arrivalTime') ? 0 : 1)
      || (minOf(a, 'arrivalTime') || minOf(a, 'plannedDate')).localeCompare(minOf(b, 'arrivalTime') || minOf(b, 'plannedDate')));
  const queue = groupByPlate(all.filter((t) => t.status === ST.WAITING_GATE))
    .sort((a, b) => minOf(a, 'gateConfirmTime').localeCompare(minOf(b, 'gateConfirmTime')));
  const outAll = all.filter((t) => t.status === ST.WAITING_EXIT);
  const toOut = groupByPlate(outAll.filter(hit)).sort((a, b) => minOf(a, 'processDoneTime').localeCompare(minOf(b, 'processDoneTime')));
  const stillIn = (g) => all.filter((t) => plateKey(t.plate) && plateKey(t.plate) === plateKey(g[0].plate) && [ST.WAITING_GATE, ST.PROCESSING].includes(t.status)).length;
  const run = async (key, fn) => { setBusy(key); try { await fn(); setQ(''); } finally { setBusy(''); } };
  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 50);
  useEffect(() => { focusScan(); }, [tab]);

  // Quét QR (điện thoại tài xế / phiếu in) — 1 ô quét chung (LE 15/12/2026): app tự biết xe VÀO hay RA theo tình trạng chuyến,
  // không cần chọn thẻ / tìm xe (xe xong trước chưa chắc ra trước):
  //  • xe đã xuất / nhập xong (hoặc chuyến đã hủy) → xác nhận RA CỔNG luôn
  //  • xe chờ đăng ký → hiện đúng xe đó để đối chiếu giấy tờ rồi bấm ĐĂNG KÝ
  const onScan = async (raw) => {
    const text = String(raw || '').trim();
    setCam(false);
    if (!text) return;
    setBusy('scan');
    try {
      const { codes, hits, plate: qp, err: bad, typed } = await findByScan(text, all);
      if (bad) return setResult({ ok: false, text: bad });
      if (!codes.length) return setResult({ ok: false, text: 'Không đọc được mã. Quét lại mã QR.' });
      if (qp && !hits.length) return setResult({ ok: false, text: `Xe ${qp} không có chuyến đang chờ ở kho này.`, sub: `${await plateWhy(qp, wh)} Đối chiếu giấy tờ rồi báo điều phối / đăng ký tay.` });
      if (!hits.length) return setResult({ ok: false, text: `Mã ${codes.join(' ')} không có xe đang chờ ở kho này (xe đã ra cổng, chuyến đã hủy, hoặc của kho khác).` });
      const t0 = hits[0];
      const pk = plateKey(t0.plate);
      const samePlate = (t) => hits.some((h) => h.id === t.id) || (pk && plateKey(t.plate) === pk);
      const ready = all.filter((t) => t.status === ST.WAITING_EXIT && samePlate(t));
      const inside = all.filter((t) => [ST.WAITING_GATE, ST.PROCESSING].includes(t.status) && samePlate(t));
      const wait = hits.filter(waitingIn);
      // RA CỔNG: xe đã xong hết việc trong kho
      if (ready.length && !inside.length) {
        setTab('out');
        // Gõ tay số xe (không quét QR): hỏi lại trước khi cho ra
        if (typed && !window.confirm(`Cho xe ${t0.plate} ra cổng?`)) return setResult(null);
        await guardExit(act, ready);
        const cx = ready.find((t) => t.cancelPending);
        return setResult({ ok: true, text: `🚪 Xe ${t0.plate} đã ra cổng lúc ${fmtTime(nowISO())}.`, sub: cx ? `Chuyến đã hủy: ${cx.cancelReason || ''}` : `Mã ${codes.join(' ')} hợp lệ` });
      }
      // ĐĂNG KÝ VÀO: xe đang chờ bảo vệ xác nhận
      if (wait.length) {
        setTab('in'); setQ('');
        setPicked(wait.map((x) => x.id));
        return setResult({ ok: true, text: `📝 Xe ${t0.plate} chờ VÀO kho.`, sub: 'Đối chiếu tên tài xế, CCCD, đơn vị vận tải với giấy tờ rồi bấm ĐĂNG KÝ.' });
      }
      if (inside.length) {
        const stt = queue.findIndex((g) => g.some((x) => samePlate(x)));
        const busyAt = inside.find((t) => t.status === ST.PROCESSING);
        return setResult({ ok: false, text: `Xe ${t0.plate} CHƯA được ra: ${busyAt ? `đang làm hàng ở cửa ${busyAt.dock || ''}` : `đã đăng ký, chờ vào cửa${stt >= 0 ? ` (số thứ tự ${stt + 1})` : ''}`}.`, sub: 'Chờ thủ kho xác nhận xuất / nhập xong.' });
      }
      return setResult({ ok: false, text: `Xe ${t0.plate}: ${STATUS_META[t0.status]?.label || t0.status}.` });
    } finally { setBusy(''); focusScan(); }
  };
  // Ô quét: máy scan cầm tay gõ mã + Enter; gõ tay số xe thì lọc danh sách (tab Đăng ký xe)
  const scanBox = (
    <div className="guard-scan">
      {!cam && <button className="btn guard-btn blue" onClick={() => { setResult(null); setCam(true); }}>📷 Quét mã QR trên điện thoại tài xế</button>}
      {cam && <CameraScan onCode={onScan} onClose={() => { setCam(false); focusScan(); }} />}
      <input ref={scanRef} className="guard-search" type="search" placeholder="Máy scan: bấm vào đây rồi quét · hoặc gõ số xe (vd 51C12345) rồi Enter"
        value={q} disabled={busy === 'scan'}
        onChange={(e) => { setResult(null); setPicked(null); setQ(/^KVT/i.test(e.target.value) ? e.target.value : normPlate(e.target.value)); }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !q.trim()) return;
          e.preventDefault(); const v = q; setQ(''); onScan(v);
        }} />
      {busy === 'scan' && <div className="guard-result">Đang kiểm tra…</div>}
      {result && (
        <div className={'guard-result ' + (result.ok ? 'ok' : 'bad')}>
          <div className="guard-result-icon">{result.ok ? '✅' : '❌'}</div>
          <div><b>{result.text}</b>{result.sub ? <div className="small">{result.sub}</div> : null}</div>
        </div>
      )}
    </div>
  );

  return (
    <div className="guard-page">
      {(isAdmin || myWhs.length > 1) && <div style={{ marginBottom: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><WarehousePicker value={wh} onChange={setWh} />{isAdmin && <Link className="btn sm" to="/xe/qr-cong">🔳 In QR dán cổng</Link>}</div>}
      {/* 1 ô quét chung cho cả xe vào và xe ra: app tự biết theo tình trạng chuyến */}
      {scanBox}
      <div className="guard-tabs">
        <button className={tab === 'in' ? 'on' : ''} onClick={() => { setTab('in'); setResult(null); setPicked(null); setCam(false); }}>📝 Đăng ký xe <span className="count">{toIn.length}</span></button>
        <button className={tab === 'out' ? 'on' : ''} onClick={() => { setTab('out'); setResult(null); setCam(false); }}>🚪 Xác nhận xe ra cổng <span className="count">{toOut.length}</span></button>
      </div>
      <ErrorBox error={error || err} />
      {tab === 'in' ? (
        <>
          {picked && <button className="btn ghost" style={{ marginBottom: 8 }} onClick={() => { setPicked(null); setResult(null); }}>← Xem tất cả xe chờ đăng ký</button>}
          {toIn.length ? toIn.map((g) => (
            <GuardCard key={g[0].id} trips={g}
              time={destPhase(g[0]) ? (minOf(g, 'driverLoadedAt') ? `Tài xế lấy hàng lúc ${fmtTime(minOf(g, 'driverLoadedAt'))} tại ${g[0].pickupName || g[0].warehouseName || g[0].warehouse}` : `Xe giao hàng vào kho, lấy tại ${g[0].pickupName || g[0].warehouseName || g[0].warehouse}${g[0].plannedDate ? ` · ngày dự kiến ${fmtDate(g[0].plannedDate)}` : ''}`)
                : g.some((t) => t.status === ST.ARRIVED) ? `Tài xế báo đến lúc ${fmtTime(minOf(g, 'arrivalTime'))}` : g[0].plannedDate ? `Ngày dự kiến ${fmtDate(g[0].plannedDate)}` : ''}>
              <button className="btn guard-btn" disabled={!!busy} onClick={() => window.confirm(`Đăng ký xe ${g[0].plate} vào kho?\nĐã đối chiếu tên tài xế, CCCD, đơn vị vận tải.`) && run(g[0].id, async () => { await guardArrive(act, g); setPicked(null); setResult({ ok: true, text: `Đã đăng ký xe ${g[0].plate}.` }); })}>
                {busy === g[0].id ? 'Đang lưu…' : '✅ ĐĂNG KÝ'}
              </button>
              <CancelTrip trips={g} act={act} />
            </GuardCard>
          )) : <Empty text={q ? `Không thấy xe "${q}". Xe chưa có số xe hoặc chưa được giao chuyến: báo quản trị / điều phối.` : 'Không có xe chờ đăng ký.'} />}
          <div className="section-head" style={{ marginTop: 16 }}>Thứ tự xe đã đăng ký (thủ kho gọi vào cửa theo số này) <span className="count">{queue.length}</span></div>
          {queue.length ? (
            <div className="guard-queue">
              {queue.map((g, i) => <div key={g[0].id}><span className="guard-stt sm">{i + 1}</span><b className="plate">{g[0].plate}</b>{tripContList(g).length ? <> <span className="mono cont-no">📦 {tripContList(g).join(', ')}</span></> : null} <span className="small">{fmtTime(minOf(g, 'gateConfirmTime'))}</span></div>)}
            </div>
          ) : <Empty text="Chưa có xe nào đang chờ thủ kho." />}
          {isAdmin ? <div className="small" style={{ marginTop: 12 }}>Xe không có trong danh sách (xe nhập hàng, khách đến không báo trước): <Link to="/xe/dang-ky">+ Đăng ký xe tại cổng</Link></div> : null}
        </>
      ) : (
        <>
          <div className="section-head" style={{ marginTop: 16 }}>Xe đã xuất/nhập xong, chờ ra cổng <span className="count">{toOut.length}</span></div>
          {toOut.length ? toOut.map((g) => {
            const left = stillIn(g);
            return (
              <GuardCard key={g[0].id} trips={g} time={g.every((x) => x.cancelPending) ? `Hủy lúc ${fmtTime(minOf(g, 'cancelTime'))}` : `Thủ kho báo xong lúc ${fmtTime(minOf(g, 'processDoneTime'))}${g[0].dock ? ` · cửa ${g[0].dock}` : ''}`}
                note={left ? `⚠ Xe này còn ${left} chuyến chưa xuất/nhập xong` : ''}>
                {/* Quét QR là nhanh nhất; không quét được thì bảo vệ / quản trị bấm nút (LE 15/12/2026: bảo vệ phải thấy nút) */}
                <button className="btn guard-btn" disabled={!!busy || !!left} title={left ? 'Xe còn chuyến chưa xuất / nhập xong' : ''} onClick={() => window.confirm(`Cho xe ${g[0].plate} ra cổng?`) && run(g[0].id, () => guardExit(act, g))}>
                  {busy === g[0].id ? 'Đang lưu…' : '🚪 XÁC NHẬN XE RA CỔNG'}
                </button>
              </GuardCard>
            );
          }) : <Empty text="Không có xe chờ ra cổng." />}
        </>
      )}
    </div>
  );
}

// Nút 👥 Nhân sự (nghỉ phép, chấm công…) cho bảo vệ / thủ kho có hồ sơ nhân viên
function HrLink() {
  const hr = useHrApp();
  return hr.allowed ? <Link className="btn sm" to="/nhan-su">👥 Nhân sự</Link> : null;
}

// Bảo vệ đăng nhập: chỉ có màn hình Bảo vệ cổng (không menu, không trang khác)
export function GuardApp() {
  const { name, email, logout } = useApp();
  return (
    <div className="guard-app">
      <div className="guard-appbar">
        <b>🛡️ Bảo vệ cổng</b>
        <span className="small">{name || email}</span>
        <HrLink />
        <button className="btn sm" onClick={logout}>Đăng xuất</button>
      </div>
      <Guard />
    </div>
  );
}

// Thủ kho: chỉ 2 màn hình (Xe & cửa: chờ vào cửa, chỉ định cửa, xuất/nhập xong · Kiểm kê), không menu
// 4 thẻ: xe chờ nhập (chỉ định cửa) · xe chờ xuất (chỉ định cửa) · xác nhận xe xuất / nhập xong (ghi giờ xong) · kiểm kê
const KEEPER_TABS = [
  ['/xe/thu-kho?tab=nhap', '📥 Xe chờ nhập', (p, t) => p === '/xe/thu-kho' && t === 'nhap'],
  ['/xe/thu-kho?tab=lay', '📤 Xe chờ xuất', (p, t) => p === '/xe/thu-kho' && t === 'lay'],
  ['/xe/thu-kho?tab=xong', '✅ Xác nhận xe xong', (p, t) => p === '/xe/thu-kho' && t === 'xong'],
  ['/kho/kiem-ke', '🧮 Kiểm kê', (p) => p.startsWith('/kho/kiem-ke')],
];
export function KeeperApp({ children }) {
  const { name, email, logout } = useApp();
  const { pathname, search } = useLocation();
  const tab = new URLSearchParams(search).get('tab') || 'nhap';
  return (
    <div className="guard-app keeper-app">
      <div className="guard-appbar">
        <b>📦 Thủ kho</b>
        <span className="small">{name || email}</span>
        <HrLink />
        <button className="btn sm" onClick={logout}>Đăng xuất</button>
      </div>
      <div className="guard-tabs keeper-tabs">
        {KEEPER_TABS.map(([to, label, on]) => (
          <Link key={to} to={to} className={`guard-tab${on(pathname, tab) ? ' on' : ''}`}>{label}</Link>
        ))}
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- Thủ kho
// 2 thẻ, app tự xếp xe theo chuyến: Xe chờ nhập kho (giao hàng vào kho: PO, STO đến, trả hàng) và
// Xe chờ xuất kho (lấy hàng SO, STO đi). Thứ tự theo giờ bảo vệ đăng ký.
// Mỗi thẻ: bảng cửa trống / đang có xe · ① Đang làm hàng ở cửa → Nhập xong / Xuất xong · ② Chờ vào cửa → chỉ định cửa.
// Xe vừa giao vừa lấy hàng (cùng số xe): nằm ở thẻ Nhập trước, nhập xong tự sang thẻ Xuất.
const DOCK_TABS = [
  { key: 'nhap', icon: '📥', label: 'Xe chờ nhập kho', busyVerb: 'nhập hàng', doneLabel: '✅ Nhập xong', usage: 'Chỉ xuất' },
  { key: 'lay', icon: '📤', label: 'Xe chờ xuất kho', busyVerb: 'lấy hàng', doneLabel: '✅ Xuất xong', usage: 'Chỉ nhập' },
];
const tabOf = (t) => (isUnloading(t) ? 'nhap' : 'lay');
// Mã hàng trên xe (cộng kg theo mã) để thủ kho ưu tiên mã gấp khi chỉ định cửa, không cần mở đơn / phiếu
const tripItems = (t) => {
  const m = new Map();
  for (const l of t.lines || []) {
    if (!l.item) continue;
    const x = m.get(l.item) || { item: l.item, name: l.itemName || '', kg: 0, locs: new Set() };
    x.kg += Number(l.plannedKg) || (Number(l.payload) || 0) * 1000;
    if (l.location) x.locs.add(l.location);
    m.set(l.item, x);
  }
  return [...m.values()];
};
function TripItems({ trip }) {
  const xs = tripItems(trip);
  if (!xs.length) return null;
  return (
    <div className="trip-items">
      {xs.map((x) => (
        <span key={x.item} className="trip-item" title={x.name}>
          <b>{x.item}</b>{x.kg ? ` · ${fmtNum(x.kg)} kg` : ''}{x.locs.size ? <span className="small"> · {[...x.locs].join(', ')}</span> : null}
        </span>
      ))}
    </div>
  );
}

export function Dock() {
  const { role } = useApp();
  const [wh, setWh] = useOpWarehouse();
  const [q, setQ] = useState('');
  const [sp, setSp] = useSearchParams();
  const { rows, error } = useTrips([ST.WAITING_GATE, ST.PROCESSING, ST.WAITING_EXIT], wh, true);
  const docks = useCollection('docks').rows;
  const [act, err] = useTripAction();
  const [pick, setPick] = useState({});
  const yardAll = rows.filter(inYard);
  const yard = yardAll.filter((t) => t.status !== ST.WAITING_EXIT);
  // Đã xuất / nhập xong, chờ bảo vệ cho ra cổng (thẻ Xác nhận xe xong: thấy giờ xong đã ghi)
  const finished = yardAll.filter((t) => t.status === ST.WAITING_EXIT && matchesTrip(t, q)).sort((a, b) => byTime('processDoneTime')(b, a));
  // Số xe còn chuyến nhập chưa xong: chuyến lấy hàng của xe đó chờ ở thẻ Nhập (nhập xong mới sang thẻ Xuất)
  const unloadingPlates = new Set(yard.filter((t) => isUnloading(t) && plateKey(t.plate)).map((t) => plateKey(t.plate)));
  const laterOut = (t) => !isUnloading(t) && unloadingPlates.has(plateKey(t.plate));
  const hitItem = (t) => !!q && tripItems(t).some((x) => norm(`${x.item} ${x.name}`).includes(norm(q)));
  const list = yard.filter((t) => !laterOut(t) && (matchesTrip(t, q) || hitItem(t)));
  const allWaiting = list.filter((t) => t.status === ST.WAITING_GATE).sort(byTime('gateConfirmTime'));
  const allProcessing = list.filter((t) => t.status === ST.PROCESSING).sort(byTime('dockAssignTime'));
  const countOf = (k) => ({ waiting: allWaiting.filter((t) => tabOf(t) === k).length, processing: allProcessing.filter((t) => tabOf(t) === k).length });
  // Tab: theo đường dẫn ?tab=, chưa chọn thì mở tab đang có xe chờ cửa
  const keeper = role === 'thu_kho';
  const tab = sp.get('tab') || (!keeper && countOf('nhap').waiting === 0 && countOf('lay').waiting > 0 ? 'lay' : 'nhap');
  const T = DOCK_TABS.find((x) => x.key === tab) || DOCK_TABS[0];
  const setTab = (k) => { const n = new URLSearchParams(sp); n.set('tab', k); setSp(n, { replace: true }); };
  const waiting = allWaiting.filter((t) => tabOf(t) === tab);
  const processingOf = (k) => allProcessing.filter((t) => tabOf(t) === k);
  // Cửa đang có xe (cả lấy và nhập, để cảnh báo trùng)
  const busy = new Map(yard.filter((t) => t.status === ST.PROCESSING).map((t) => [`${locWh(yardWh(t))}__${t.dock}`, t]));
  const thenOut = (t) => (isUnloading(t) && plateKey(t.plate) ? yard.filter((x) => laterOut(x) && plateKey(x.plate) === plateKey(t.plate)) : []);
  const docksOf = (t) => docks.filter((d) => (d.warehouse === yardWh(t) || d.warehouse === locWh(yardWh(t))) && d.active !== false
    && (d.usage !== (isUnloading(t) ? 'Chỉ xuất' : 'Chỉ nhập')));
  // Bảng cửa của tab đang mở (kho đang chọn hoặc kho có xe)
  const whs = [...new Set([wh, ...list.map((t) => yardWh(t))].filter(Boolean).map(locWh))];
  const tabDocks = docks.filter((d) => d.active !== false && (tab === 'xong' || d.usage !== T.usage) && whs.includes(locWh(d.warehouse)))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));

  const done = (t) => {
    const status = afterProcess(t);
    const at = nowISO();
    // Xe giao hàng vào kho: thủ kho nhập xong = chuyến hoàn thành (giao xong); bảo vệ chỉ còn cho ra cổng
    const fin = isUnloading(t) || status === ST.COMPLETED;
    act(t, { status, processDoneTime: at, ...(fin ? { deliveryCompleteTime: at } : {}),
      ...(t.yard === 'dest' ? { lines: (t.lines || []).map((l) => ({ ...l, delivered: true, deliveredTime: l.deliveredTime || at })) } : {}) },
    t.yard === 'dest' ? 'Thủ kho xác nhận nhập xong (hoàn thành)' : (isUnloading(t) ? 'Thủ kho xác nhận nhập xong' : 'Thủ kho xác nhận xuất xong'));
  };

  return (
    <div>
      <OpsHead title="📦 Thủ kho điều phối cửa" wh={wh} setWh={setWh} q={q} setQ={setQ} ph="Tìm biển số, cont, mã hàng, khách…" />
      {!keeper && (
        <div className="guard-tabs dock-tabs">
          {DOCK_TABS.map((x) => {
            const c = countOf(x.key);
            return (
              <button key={x.key} className={tab === x.key ? 'on' : ''} onClick={() => setTab(x.key)}>
                {x.icon} {x.label}
                <span className="dock-tab-sub">Chờ cửa <span className="count">{c.waiting}</span> · Đang {x.busyVerb} <span className="count">{c.processing}</span></span>
              </button>
            );
          })}
          <button className={tab === 'xong' ? 'on' : ''} onClick={() => setTab('xong')}>
            ✅ Xác nhận xe xong
            <span className="dock-tab-sub">Đang ở cửa <span className="count">{allProcessing.length}</span></span>
          </button>
        </div>
      )}
      <div className="small" style={{ margin: '0 0 10px' }}>
        {tab === 'xong'
          ? <>Xe <b>đang làm hàng ở cửa</b>: xuất / nhập xong thì bấm <b>Xuất xong</b> / <b>Nhập xong</b>, app ghi lại giờ xong; bảo vệ cho xe ra cổng.</>
          : tab === 'lay'
            ? <>Xe đến <b>lấy hàng</b> (SO, STO đi), xếp theo thứ tự bảo vệ đăng ký: chọn cửa trống rồi bấm <b>Xác nhận cửa</b>. Xe vào cửa sẽ sang thẻ <b>✅ Xác nhận xe xong</b>.</>
            : <>Xe <b>giao hàng vào kho</b> (PO, STO đến, trả hàng), xếp theo thứ tự bảo vệ đăng ký: chọn cửa trống rồi bấm <b>Xác nhận cửa</b>. Xe còn lấy hàng thì nhập xong tự sang thẻ Xe chờ xuất.</>}
        {!keeper && <> · <Link to="/kho/kiem-ke">🧮 Kiểm kê / cycle count</Link></>}
      </div>
      <ErrorBox error={error || err} />
      {!!tabDocks.length && (
        <div className="dock-board">
          {tabDocks.map((d) => {
            const by = busy.get(`${locWh(d.warehouse)}__${d.code}`);
            return (
              <div key={`${d.warehouse}__${d.code}`} className={`dock-cell${by ? ' busy' : ''}`} title={d.name || ''}>
                <b>Cửa {d.code}</b>
                <span className="small">{by ? `${by.plate} · ${tabOf(by) === 'nhap' ? 'nhập' : 'lấy'}` : 'Trống'}</span>
                {by && tripContList(by).length ? <span className="small mono cont-no">📦 {tripContList(by).join(', ')}</span> : null}
              </div>
            );
          })}
        </div>
      )}
      {tab === 'xong' && (
        <>
          {DOCK_TABS.slice().reverse().map((x) => {
            const list = processingOf(x.key);
            return (
              <Section key={x.key} title={`${x.icon} Đang ${x.busyVerb} ở cửa`} count={list.length}>
                {list.length ? list.map((t) => (
                  <TripCard key={t.id} trip={t} timeLabel="Vào cửa" timeValue={t.dockAssignTime}>
                    <TripItems trip={t} />
                    {!!thenOut(t).length && <span className="badge amber">Nhập xong còn lấy hàng: {thenOut(t).map((y) => y.id).join(', ')}</span>}
                    {t.yard !== 'dest' && !keeper && <Link className="btn" to={`/kho/${t.purpose === 'import' ? 'in' : 'out'}?trip=${t.id}`}>Lập phiếu {t.purpose === 'import' ? 'nhập' : 'xuất'}</Link>}
                    <button className="btn primary dock-done" onClick={() => done(t)}>{x.doneLabel}</button>
                  </TripCard>
                )) : <Empty text={`Không có xe đang ${x.busyVerb}.`} />}
              </Section>
            );
          })}
          <Section title="Đã xong, chờ ra cổng (giờ xong đã ghi)" count={finished.length}>
            {finished.length ? finished.map((t) => (
              <TripCard key={t.id} trip={t} timeLabel={t.cancelPending ? 'Hủy' : isUnloading(t) ? 'Nhập xong' : 'Xuất xong'} timeValue={t.cancelPending ? t.cancelTime : t.processDoneTime}>
                <TripItems trip={t} />
                {t.cancelPending && <span className="badge red">⛔ Đã hủy, chờ ra cổng: {t.cancelReason}</span>}
              </TripCard>
            )) : <Empty text="Chưa có xe nào xong đang chờ ra cổng." />}
          </Section>
        </>
      )}
      {tab !== 'xong' && !!processingOf(tab).length && (
        <div className="hint">🚚 {processingOf(tab).length} xe đang {T.busyVerb} ở cửa: {processingOf(tab).map((t) => `${t.plate} (cửa ${t.dock})`).join(', ')}.
          {' '}{keeper ? <Link to="/xe/thu-kho?tab=xong">Xác nhận {T.doneLabel.replace('✅ ', '')} →</Link> : <a href="#" onClick={(e) => { e.preventDefault(); setTab('xong'); }}>Xác nhận {T.doneLabel.replace('✅ ', '')} →</a>}</div>
      )}
      {tab !== 'xong' && <Section title={`${T.icon} Chờ vào cửa (theo thứ tự xếp tài)`} count={waiting.length}>
        {waiting.length ? waiting.map((t, i) => {
          const opts = docksOf(t);
          const v = pick[t.id] || '';
          return (
            <TripCard key={t.id} trip={t} timeLabel={`STT ${i + 1} · đăng ký`} timeValue={t.gateConfirmTime}>
              <TripItems trip={t} />
              {!!thenOut(t).length && <span className="badge amber">Nhập xong còn lấy hàng: {thenOut(t).map((x) => x.id).join(', ')}</span>}
              {opts.length ? (
                <WithAdd cat="docks" preset={{ warehouse: locWh(yardWh(t)) }} onAdded={(id, r) => setPick({ ...pick, [t.id]: r?.code || String(id).split('__').pop() })}>
                <Select value={v} onChange={(e) => setPick({ ...pick, [t.id]: e.target.value })}>
                  <option value="">-- Chọn cửa --</option>
                  {[...opts].sort((a, b) => Number(!!busy.get(`${locWh(yardWh(t))}__${a.code}`)) - Number(!!busy.get(`${locWh(yardWh(t))}__${b.code}`))).map((d) => {
                    const by = busy.get(`${locWh(yardWh(t))}__${d.code}`);
                    return <option key={d.code} value={d.code}>{d.code}{d.name ? ` – ${d.name}` : ''}{by ? ` (đang có xe ${by.plate})` : ' (trống)'}</option>;
                  })}
                </Select>
                </WithAdd>
              ) : (
                <WithAdd cat="docks" preset={{ warehouse: locWh(yardWh(t)) }} onAdded={(id, r) => setPick({ ...pick, [t.id]: r?.code || String(id).split('__').pop() })}>
                  <input placeholder="Số cửa" value={v} onChange={(e) => setPick({ ...pick, [t.id]: e.target.value })} style={{ width: 110 }} />
                </WithAdd>
              )}
              <button className="btn primary" disabled={!v} onClick={async () => {
                // Cùng xe (Job / nhiều Shipment): vào chung 1 cửa
                const at = nowISO();
                const same = allWaiting.filter((x) => x.id === t.id || (plateKey(t.plate) && plateKey(x.plate) === plateKey(t.plate) && tabOf(x) === tabOf(t)));
                for (const x of same) await act(x, { status: ST.PROCESSING, dock: v, dockAssignTime: at }, `Vào cửa ${v}`);
              }}>Xác nhận cửa</button>
              <CancelTrip trips={[t]} act={act} />
            </TripCard>
          );
        }) : <Empty text={tab === 'lay' ? 'Không có xe lấy hàng chờ vào cửa.' : 'Không có xe giao hàng chờ vào cửa.'} />}
      </Section>}
    </div>
  );
}

// ---------------------------------------------------------------- Giao hàng
// Admin và điều phối vận tải (chỉ chuyến của đơn vị mình) xác nhận chuyến đã giao khi tài xế chưa bấm trên link
export function Delivery() {
  const { isAdmin, myCarrier } = useApp();
  const [wh, setWh] = useOpWarehouse();
  const [q, setQ] = useState('');
  const { rows: all, error } = useTrips([ST.WAITING_DELIVERY], wh);
  const rows = isAdmin ? all : all.filter((t) => myCarrier && t.carrier === myCarrier && t.source === 'plan');
  const [act, err] = useTripAction();
  const list = rows.filter((t) => matchesTrip(t, q)).sort(byTime('gateExitTime'));

  const deliver = (t, lineIds) => {
    const at = nowISO();
    const fresh = t.lines.filter((l) => lineIds.includes(l.id) && !l.delivered).map((l) => l.id);
    const lines = t.lines.map((l) => (lineIds.includes(l.id) && !l.delivered ? { ...l, delivered: true, deliveredTime: at } : l));
    const all = lines.every((l) => l.delivered);
    act(t, { lines, ...(all ? { status: ST.COMPLETED, deliveryCompleteTime: at } : {}) },
      `Đã giao ${fresh.join(', ')}`);
  };

  return (
    <div>
      <OpsHead title="✅ Xác nhận giao hàng" wh={wh} setWh={setWh} q={q} setQ={setQ} />
      <ErrorBox error={error || err} />
      <Section title={STATUS_META[ST.WAITING_DELIVERY].label} count={list.length}>
        {list.length ? list.map((t) => (
          <TripCard key={t.id} trip={t} timeLabel="Ra cổng" timeValue={t.gateExitTime || t.processDoneTime}>
            {t.lines.filter((l) => !l.delivered).length > 1 && t.lines.filter((l) => !l.delivered).map((l) => (
              <button key={l.id} className="btn sm" onClick={() => deliver(t, [l.id])}>Đã giao {l.partyCode || l.partyName}</button>
            ))}
            <button className="btn primary" onClick={() => deliver(t, t.lines.map((l) => l.id))}>Giao xong tất cả</button>
          </TripCard>
        )) : <Empty text="Không có chuyến chờ giao hàng." />}
      </Section>
    </div>
  );
}
