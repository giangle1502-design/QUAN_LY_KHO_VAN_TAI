import { useEffect, useState } from 'react';
import { signInAnonymously } from 'firebase/auth';
import { collection, doc, getDoc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { txFirebase } from '../firebase';
import { STATUS_META, fmtTime, inYard } from '../lib/trips';
import { TripQrButton } from '../lib/qr';
import { STEPS, compressImage, doStep, nextStep, plateKey, stepBlocked, tripKg } from '../lib/transport';
import { fmtDate, fmtNum, normPlate } from '../lib/utils';
import { navUrl } from '../lib/dispatch';
import { histId } from '../lib/plates';
import { dropKey } from '../lib/jobs';

// ============================================================================
// Link tài xế (gửi vào nhóm Zalo của đơn vị vận tải), không cần tài khoản:
// mở link → nhập số xe → (xe nội bộ nhóm / xe nhà GHA: ghi họ tên, CCCD nếu điều phối chưa nhập)
// → Đến điểm nhận hàng → Lấy hàng xong → Đến điểm giao hàng → Hoàn thành (chụp phiếu giao).
// Link dạng /tx/<mã đơn vị>/<mã bí mật>; quản trị đổi mã là link cũ hết hiệu lực.
// ============================================================================
const n = (v) => Number(v) || 0;
const KEY = 'tx-driver';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const keep = (v) => { try { localStorage.setItem(KEY, JSON.stringify({ ...load(), ...v })); } catch { /* bỏ qua */ } };
// Họ tên bắt buộc với nhóm xe nội bộ và xe nhà GHA; loại khác nhập được nếu muốn (lưu lịch sử số xe → tài xế)
const needsId = (t) => ['Nội bộ', 'GHA'].includes(t.carrierKind);
const big = { width: '100%', marginTop: 8, padding: 14, fontSize: 17 };

export default function LinkDriver() {
  const [, , code = '', token = ''] = window.location.pathname.split('/');
  const { auth, db } = txFirebase();
  const [state, setState] = useState('loading'); // loading | ok | bad | noanon
  const [carrierName, setCarrierName] = useState('');
  const [trips, setTrips] = useState([]);
  const [plate, setPlate] = useState(() => load().plate || '');
  const [me, setMe] = useState(() => ({ driverName: load().driverName || '', idCard: load().idCard || '', driverPhone: load().driverPhone || '' }));
  const [vehicles, setVehicles] = useState([]);
  const [open, setOpen] = useState(null); // { t, st }
  const [photos, setPhotos] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let unsub = () => {};
    (async () => {
      try {
        const cred = auth.currentUser || (await signInAnonymously(auth)).user;
        await setDoc(doc(db, 'txSessions', cred.uid), { carrier: decodeURIComponent(code), token, at: new Date().toISOString() });
        const c = await getDoc(doc(db, 'carriers', decodeURIComponent(code))).catch(() => null);
        setCarrierName(c?.exists() ? c.data().name || code : code);
        unsub = onSnapshot(query(collection(db, 'trips'), where('carrier', '==', decodeURIComponent(code))),
          (s) => { setTrips(s.docs.map((d) => ({ ...d.data(), id: d.id })).filter((t) => t.source === 'plan').sort((a, b) => String(a.plannedDate + a.id).localeCompare(String(b.plannedDate + b.id)))); setState('ok'); },
          () => setState('bad'));
        onSnapshot(query(collection(db, 'vehicles'), where('carrier', '==', decodeURIComponent(code))), (s) => setVehicles(s.docs.map((d) => d.data())), () => {});
      } catch (e) {
        setState(['auth/operation-not-allowed', 'auth/admin-restricted-operation'].includes(e.code) ? 'noanon' : 'bad');
      }
    })();
    return () => unsub();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Số xe → tài xế đã chạy (lịch sử) / tài xế đơn vị khai trong danh mục Xe: tự điền, tài xế khác thì chọn lại / gõ mới
  const [pastDrivers, setPast] = useState([]);
  useEffect(() => {
    const k = plateKey(plate);
    if (state !== 'ok' || k.length < 5) { setPast([]); return undefined; }
    let live = true;
    const tm = setTimeout(async () => {
      const h = await getDoc(doc(db, 'plateHistory', histId(decodeURIComponent(code), plate))).then((x) => (x.exists() ? x.data().drivers || [] : [])).catch(() => []);
      const v = vehicles.find((x) => plateKey(x.plate) === k);
      const list = [...new Map([...h, ...(v && (v.driverName || v.idCard) ? [{ name: v.driverName || '', idCard: v.idCard || '', phone: v.driverPhone || '' }] : [])].map((d) => [d.idCard || d.name, d])).values()];
      if (!live) return;
      setPast(list);
      if (list[0]) setMe((x) => (x.driverName && list.some((d) => d.name === x.driverName) ? x : { driverName: list[0].name || '', idCard: list[0].idCard || '', driverPhone: list[0].phone || x.driverPhone }));
    }, 400);
    return () => { live = false; clearTimeout(tm); };
  }, [plate, state, vehicles]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickName = (v) => { const d = pastDrivers.find((x) => x.name === v); setMe((x) => (d ? { driverName: d.name, idCard: d.idCard || '', driverPhone: d.phone || x.driverPhone } : { ...x, driverName: v })); };

  const pk = plateKey(plate);
  // Job (1 xe nhiều Shipment): các Shipment của Job đứng liền nhau theo thứ tự tài xế đi
  const mine = (pk ? trips.filter((t) => plateKey(t.plate) === pk && !['completed', 'cancelled'].includes(t.status)) : [])
    .sort((a, b) => String(a.jobId || a.id).localeCompare(String(b.jobId || b.id)) || (Number(a.jobSeq) || 0) - (Number(b.jobSeq) || 0));
  // Tài xế chỉ thấy chuyến điều phối đã chỉ định cho biển số xe mình; chuyến chưa gán xe không hiện, không tự nhận
  const done = pk ? trips.filter((t) => plateKey(t.plate) === pk && t.status === 'completed').slice(-3).reverse() : [];
  // Xe nội bộ / xe nhà GHA: điều phối chưa ghi tài xế thì tài xế tự đăng ký họ tên, CCCD trước khi chạy
  // Điều phối chỉ định lại xe (sau khi hủy chỉ định xe cũ): tài xế mới bấm « Xác nhận nhận chuyến » trước khi chạy
  const stepOf = (t) => { if (t.needDriverConfirm && t.plate) return 'reg'; const st = nextStep(t); return st === 'arrive' && needsId(t) && !t.driverName ? 'reg' : st; };
  const setM = (k, v) => setMe((x) => ({ ...x, [k]: v }));

  const go = async () => {
    const { t, st } = open;
    setErr(''); setBusy(true);
    try {
      if (st === 'reg' && needsId(t) && !me.driverName.trim()) throw new Error('Nhập họ tên tài xế.');
      // Chuyến vừa bị điều phối đổi xe khi đang mở: không còn là chuyến của xe này
      const live = trips.find((x) => x.id === t.id);
      if (!live || plateKey(live.plate) !== pk) throw new Error('Điều phối đã đổi xe chuyến này, chuyến không còn của xe bạn.');
      const p = t.plate || plate;
      if (!plateKey(p)) throw new Error('Nhập số xe ở ô trên cùng trước.');
      const info = me;
      const who = { email: `link:${plateKey(p)}`, name: me.driverName || `Tài xế xe ${p}` };
      await doStep(t, st, who, { ...info, plate: p, photos, driverConfirm: st === 'reg' && !!t.needDriverConfirm }, db);
      // Job: đến / giao xong 1 điểm giao là xong luôn các Shipment khác của Job giao cùng điểm đó (1 phiếu giao gộp)
      if (t.jobId && ['atDest', 'delivered'].includes(st)) {
        for (const x of trips.filter((y) => y.id !== t.id && y.jobId === t.jobId && dropKey(y) === dropKey(t) && nextStep(y) === st && !stepBlocked(y, st))) {
          await doStep(x, st, who, { ...info, plate: p, photos, note: `cùng điểm giao với ${t.id} (Job ${t.jobId})` }, db).catch(() => {});
        }
      }
      keep({ plate, ...me });
      setOpen(null); setPhotos([]);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không lưu được: link đã đổi hoặc chuyến này không còn của xe bạn. Báo điều phối.' : e.message); }
    setBusy(false);
  };
  const addPhotos = async (files) => {
    setErr('');
    try { const out = []; for (const f of files) out.push(await compressImage(f)); setPhotos((p) => [...p, ...out].slice(0, 4)); } catch (e) { setErr(e.message); }
  };

  // Job do điều phối xếp thứ tự: tài xế đi theo thứ tự điểm. Khóa riêng bước lấy hàng và bước giao hàng
  // (cho phép lấy A, lấy B rồi mới giao A, giao B). Không gom Job thì tài xế tự chọn đơn làm trước.
  const PICK = ['arrive', 'loaded'];
  const seqBlock = (t, st) => {
    if (!t.jobId || !st || st === 'reg') return '';
    const drop = !PICK.includes(st);
    const prev = trips.filter((y) => y.id !== t.id && y.jobId === t.jobId && (Number(y.jobSeq) || 0) < (Number(t.jobSeq) || 0) && !['completed', 'cancelled'].includes(y.status))
      .filter((y) => { const ns = nextStep(y); if (!ns) return false; return drop ? dropKey(y) !== dropKey(t) : ['reg', ...PICK].includes(ns); })
      .sort((a, b) => (Number(a.jobSeq) || 0) - (Number(b.jobSeq) || 0));
    return prev.length ? `Làm theo thứ tự điều phối: ${drop ? 'giao' : 'lấy hàng'} điểm ${prev[0].jobSeq} (${prev[0].id}) trước` : '';
  };

  const card = (t, claim) => {
    const st = claim ? 'reg' : stepOf(t); const blocked = st && !claim && (seqBlock(t, st) || stepBlocked(t, st));
    const isOpen = open?.t.id === t.id;
    const confirm = !claim && st === 'reg' && t.needDriverConfirm;
    const label = claim ? `✋ Nhận chuyến này cho xe ${plate}` : confirm ? `✋ Xác nhận nhận chuyến (xe ${t.plate})` : st === 'reg' ? (t.plate ? '🪪 Đăng ký tài xế' : STEPS.reg) : STEPS[st];
    return (
      <div key={t.id} className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <b className="mono">{t.id}{t.jobId ? <span className="badge purple" style={{ marginLeft: 6 }}>🔗 Job {t.jobId} · điểm {t.jobSeq}/{(t.jobTrips || []).length}</span> : null}</b><span className={'badge ' + (STATUS_META[t.status]?.tone || '')}>{t.selfPickup && t.status === 'completed' ? 'Đã lấy xong' : STATUS_META[t.status]?.label}</span></div>
        <div>Ngày đi: <b>{fmtDate(t.plannedDate)}</b>{t.plate ? <> · Xe <b>{t.plate}</b></> : null}</div>
        {/* Điều phối đổi điểm giao (LE 17/12/2026): cont đang về kho đổi sang giao thẳng khách */}
        {t.redirect && !t.driverDeliveredAt && <div className="warn-box" style={{ fontSize: 15, margin: '6px 0' }}>⚠ <b>ĐỔI ĐIỂM GIAO</b>: không về {t.redirect.fromWhName || `kho ${t.redirect.fromWh}`}, giao thẳng cho khách <b>{t.redirect.partyName || t.redirect.partyCode}</b> (địa chỉ bên dưới).</div>}
        {t.contNo && <div>Số cont: <b className="mono cont-no">{t.contNo}</b></div>}
        {/* Nơi nhận hàng: điểm nhận (cảng…) hoặc kho; vị trí lấy hàng (cảng SP-ITC, kho mua nội địa…) có địa chỉ riêng thì chỉ đường tới vị trí */}
        {t.pickup ? <div>Điểm nhận hàng: <b>{t.pickupName || t.pickup}</b>
          {t.pickupAddress && <div className="small">Địa chỉ: {t.pickupAddress}</div>}
          {navUrl({ mapLink: t.pickupMap, address: t.pickupAddress }) && <div className="small"><a href={navUrl({ mapLink: t.pickupMap, address: t.pickupAddress })} target="_blank" rel="noreferrer">📍 Chỉ đường đến điểm nhận</a></div>}</div>
          : <div>Điểm nhận hàng: <b>{t.warehouseName || t.warehouse}</b>
          {t.warehouseAddress && <div className="small">Địa chỉ: {t.warehouseAddress}</div>}
          {!t.pickupLocAddress && !t.pickupLocMap && navUrl({ mapLink: t.warehouseMap, address: t.warehouseAddress }) && <div className="small"><a href={navUrl({ mapLink: t.warehouseMap, address: t.warehouseAddress })} target="_blank" rel="noreferrer">📍 Chỉ đường đến kho</a></div>}</div>}
        {(t.pickupContact || t.pickupPhone) && <div className="small">Liên hệ lấy hàng: {t.pickupContact}{t.pickupPhone ? <> · <a href={`tel:${t.pickupPhone}`}>📞 {t.pickupPhone}</a></> : null}</div>}
        {t.external && <div className="small">🧾 Đơn ngoài hệ thống{t.externalRef ? `: ${t.externalRef}` : ''}</div>}
        {t.pickupLocation && <div className="small">Vị trí lấy hàng: <b>{t.pickupLocation}</b>{t.pickupLocAddress ? <> · {t.pickupLocAddress}</> : null}
          {navUrl({ mapLink: t.pickupLocMap, address: t.pickupLocAddress }) && <> · <a href={navUrl({ mapLink: t.pickupLocMap, address: t.pickupLocAddress })} target="_blank" rel="noreferrer">📍 Chỉ đường đến vị trí</a></>}</div>}
        {[...new Map(t.lines.map((l) => [`${l.partyCode}|${l.shipCode}`, l])).values()].map((l) => {
          const nav = navUrl({ mapLink: l.mapLink, address: l.address });
          return (
            <div key={`${l.partyCode}${l.shipCode}`} style={{ marginTop: 4 }}>Giao đến: <b>{l.partyName || l.partyCode}</b>
              {l.shipCode && <div className="small">Mã giao hàng: <b>{l.shipCode}</b></div>}
              {l.toLocation && <div className="small">Vị trí nhận hàng: <b>{l.toLocation}</b></div>}
              {l.address && <div className="small">Địa chỉ giao: {l.address}</div>}
              {(l.contact || l.contactPhone) && <div className="small">Người nhận: {l.contact}{l.contactPhone ? <> · <a href={`tel:${l.contactPhone}`}>📞 {l.contactPhone}</a></> : null}</div>}
              {nav && <a className="btn" href={nav} target="_blank" rel="noreferrer" style={{ display: 'block', textAlign: 'center', marginTop: 6, padding: 10, fontSize: 16 }}>📍 Chỉ đường đến điểm giao</a>}
            </div>
          );
        })}
        <div className="small">{t.lines.map((l) => `${l.item} ${fmtNum(n(l.plannedKg) / 1000, 3)} t`).join(' · ')} · Tổng {fmtNum(tripKg(t) / 1000, 3)} tấn</div>
        {t.driverName && <div className="small">Tài xế: {t.driverName}{t.driverPhone ? ` · ${t.driverPhone}` : ''}</div>}
        <div className="small">{[['driverArrivedAt', 'Đến điểm nhận'], ['driverLoadedAt', 'Lấy hàng xong'], ['driverAtDestAt', 'Đến điểm giao'], ['driverDeliveredAt', 'Hoàn thành']].filter(([k]) => t[k]).map(([k, l]) => `${l} ${fmtTime(t[k])}`).join(' · ')}</div>
        {/* Kho có bảo vệ (Đức Hòa): tài xế đưa mã QR cho bảo vệ quét khi vào / ra cổng */}
        {!claim && inYard(t) && <TripQrButton trip={t} />}
        {st && (blocked ? <p className="small" style={{ marginBottom: 0 }}>⏳ {blocked}</p>
          : !isOpen && <button className="btn primary" style={big} onClick={() => { setErr(''); setPhotos([]); setOpen({ t, st }); }}>{label}</button>)}
        {isOpen && (
          <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
            {st === 'reg' && <>
              {!t.plate && <p style={{ margin: '0 0 6px' }}>Xác nhận nhận chuyến cho xe <b>{plate}</b>?</p>}
              {confirm && <p style={{ margin: '0 0 6px' }}>Điều phối vừa chỉ định chuyến này cho xe <b>{t.plate}</b>. Kiểm tra họ tên, CCCD, điện thoại rồi bấm xác nhận nhận chuyến.</p>}
              <label className="field"><span>Họ tên tài xế{needsId(t) ? ' *' : ''}</span><input list="tx-drv" value={me.driverName} onChange={(e) => pickName(e.target.value)} style={{ fontSize: 17 }} /></label>
              <datalist id="tx-drv">{pastDrivers.map((d) => <option key={d.idCard || d.name} value={d.name}>{d.idCard ? `CCCD ${d.idCard}` : ''}</option>)}</datalist>
              {pastDrivers.length > 1 && <div className="small" style={{ marginBottom: 6 }}>Tài xế từng chạy xe này: {pastDrivers.map((d) => <button key={d.idCard || d.name} type="button" className="btn sm" style={{ margin: 2 }} onClick={() => pickName(d.name)}>{d.name}</button>)}</div>}
              <label className="field"><span>Số CCCD</span><input inputMode="numeric" value={me.idCard} onChange={(e) => setM('idCard', e.target.value)} style={{ fontSize: 17 }} /></label>
              <label className="field"><span>Điện thoại</span><input type="tel" value={me.driverPhone} onChange={(e) => setM('driverPhone', e.target.value)} style={{ fontSize: 17 }} /></label>
            </>}
            {['arrive', 'loaded', 'atDest'].includes(st) && <p style={{ margin: 0 }}>Xác nhận <b>{STEPS[st].toLowerCase()}</b> lúc này?</p>}
            {st === 'delivered' && <div>
              <p style={{ margin: '0 0 6px' }}>{t.selfPickup ? 'Khách tự lấy: không cần chụp ảnh, bấm Hoàn thành là xong.' : 'Chụp phiếu giao hàng có chữ ký khách (tối đa 4 ảnh).'}</p>
              <label className="btn" style={{ display: 'inline-block', padding: 12 }}>📷 Chụp / chọn ảnh
                <input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => addPhotos([...e.target.files])} /></label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {photos.map((p, i) => <div key={i} style={{ position: 'relative' }}><img src={p} alt="" style={{ height: 110, borderRadius: 6, border: '1px solid var(--line)' }} />
                  <button type="button" className="btn ghost sm" style={{ position: 'absolute', top: 2, right: 2 }} onClick={() => setPhotos((x) => x.filter((_, j) => j !== i))}>✕</button></div>)}
              </div>
            </div>}
            {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" style={{ ...big, width: '35%' }} onClick={() => setOpen(null)}>Thôi</button>
              <button className="btn primary" style={big} disabled={busy} onClick={go}>{busy ? 'Đang lưu…' : `✓ ${claim || confirm ? 'Nhận chuyến' : st === 'reg' && t.plate ? 'Lưu tài xế' : STEPS[st]}`}</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (state === 'loading') return <div className="center">Đang mở…</div>;
  if (state !== 'ok') return (
    <div className="center"><div className="card narrow">
      <h2>🧑‍✈️ Link tài xế</h2>
      <p>{state === 'noanon' ? 'Hệ thống chưa bật đăng nhập ẩn danh (quản trị bật trong Firebase: Authentication → Sign-in method → Anonymous).' : 'Link không đúng hoặc đã được đổi. Hỏi điều phối vận tải link mới.'}</p>
    </div></div>
  );
  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 12 }}>
      <h2 style={{ margin: '4px 0' }}>🧑‍✈️ Tài xế · {carrierName}</h2>
      <label className="field" style={{ marginBottom: 8 }}><span>Số xe bạn đang chạy</span>
        <input list="dl-tx-plates" value={plate} onChange={(e) => { setPlate(normPlate(e.target.value)); setOpen(null); }} onBlur={() => keep({ plate })} placeholder="VD: 51C12345 (viết liền)" style={{ fontSize: 20, padding: 12 }} /></label>
      <datalist id="dl-tx-plates">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.vehicleType}</option>)}</datalist>
      {vehicles.length > 0 && !vehicles.some((v) => plateKey(v.plate) === pk) && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        <span className="small" style={{ width: '100%' }}>Xe của nhóm (bấm để chọn):</span>
        {vehicles.map((v) => <button key={v.plate} type="button" className="btn" style={{ fontSize: 18, padding: '8px 12px' }} onClick={() => { setPlate(v.plate); setOpen(null); keep({ plate: v.plate }); }}>{v.plate}</button>)}</div>}
      {!trips.some((t) => !['completed', 'cancelled'].includes(t.status)) && <p className="small" style={{ background: '#fff7e6', padding: 8, borderRadius: 6 }}>
        Hiện chưa có chuyến nào được giao cho <b>{carrierName}</b>. Hàng chỉ định cho đơn vị vận tải chỉ hiện ở đây sau khi quản trị bấm <b>Gửi vận tải</b> (Vận chuyển → DO / STO chờ vận tải).</p>}
      {!pk ? <p>Nhập số xe để thấy chuyến của xe bạn.</p> : <>
        <p className="small">Bấm nút xanh theo thứ tự: Đến điểm nhận hàng → Lấy hàng xong → Đến điểm giao hàng → Hoàn thành (chụp phiếu giao).</p>
        {mine.length ? mine.map((t) => card(t)) : <p>Xe <b>{plate}</b> chưa được điều phối chỉ định chuyến nào.</p>}
        {done.length > 0 && <><h3 style={{ margin: '14px 0 6px' }}>Đã giao gần đây</h3>{done.map((t) => <div key={t.id} className="small">✓ {t.id} · {fmtTime(t.driverDeliveredAt || t.deliveryCompleteTime)} · {t.lines.map((l) => l.partyName).join(', ')}</div>)}</>}
      </>}
    </div>
  );
}
