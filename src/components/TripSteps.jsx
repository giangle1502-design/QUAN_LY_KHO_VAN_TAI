import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useCollection } from '../lib/hooks';
import { STEPS, compressImage, doStep, photoOptional } from '../lib/transport';
import { ErrorBox, Modal } from './ui';
import { WithAdd } from './FormTools';
import { driverLink, isAdminDone, isGHA, isSelfPickup, newLinkToken } from '../lib/dispatch';
import Select from './Select';
import PlateDriver from './PlateDriver';
import { fmtDateTime } from '../lib/utils';

// Thực hiện 1 bước của chuyến (tài xế, hoặc điều phối làm thay)
export function StepModal({ t, step, onClose, plate = '', threepl: cur3pl = '' }) {
  const { email, name, myIdCard, userDoc, role, can3PL } = useApp();
  const carriers = useCollection('carriers').rows;
  const car = carriers.find((c) => c.code === t.carrier) || { code: t.carrier, kind: t.carrierKind };
  // GHA chỉ định ngay khi đăng ký xe: xe nhà GHA hoặc giao cho 3PL (3PL tự đăng ký xe, hoặc GHA đăng ký hộ)
  const pick3 = step === 'reg' && can3PL && isGHA(car);
  const selfPick = t.selfPickup || isSelfPickup(car);
  // LE 15/12/2026: điều phối / quản trị / kế toán làm thay thì không cần ảnh (tài xế gửi qua Zalo); tài xế tự bấm thì bắt buộc ảnh
  const proxy = role !== 'tai_xe' && !myIdCard;
  const noPhotoOk = proxy || photoOptional(t, car.kind);
  const tpls = useCollection(pick3 ? 'threepl' : '').rows;
  const [tp, setTp] = useState(cur3pl);
  // Họ tên, CCCD và danh mục xe chỉ cho xe nội bộ nhóm (Sơn, Hậu, Quân…) và xe nhà GHA; xe dịch vụ, 3PL, khách tự lấy chỉ nhập số xe
  const [f, setF] = useState(() => ({ plate: t.plate || plate || '', vehicleType: t.vehicleType || '', idCard: t.idCard || myIdCard || '',
    driverName: t.driverName || (myIdCard || role === 'tai_xe' ? userDoc?.name || name : ''), driverPhone: t.driverPhone || (myIdCard || role === 'tai_xe' ? userDoc?.phone || '' : ''), adhoc3pl: !!t.adhoc3pl, note: '', noPhotoReason: '' }));
  const [photos, setPhotos] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const addPhotos = async (files) => {
    setErr('');
    try { const out = []; for (const fl of files) out.push(await compressImage(fl)); setPhotos((p) => [...p, ...out].slice(0, 4)); } catch (e) { setErr(e.message); }
  };
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      if (pick3 && tp !== cur3pl) {
        await setDoc(doc(db, 'tripPrivate', t.id), { tripId: t.id, carrier: t.carrier, threepl: tp, threeplName: tpls.find((x) => x.code === tp)?.name || '', by: email, at: new Date().toISOString() }, { merge: true });
      }
      // Giao cho 3PL, chưa có số xe: để 3PL tự đăng ký xe
      if (pick3 && tp && !f.plate.trim()) { onClose(true); setBusy(false); return; }
      // Tài xế chỉ xác nhận giao nhận; cước do điều phối / kế toán nhập sau (kể cả xe nội bộ)
      await doStep(t, step, role === 'tpl' ? { email, name, as: t.carrierName || t.carrier || 'GHA' } : { email, name }, { ...f, adhoc3pl: proxy && step === 'reg' ? !!f.adhoc3pl : undefined, photos, carrierKind: car.kind || '', proxy, driverConfirm: step === 'reg' && !proxy && !!t.needDriverConfirm });
      onClose(true);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Bạn không có quyền thực hiện bước này cho chuyến này.' : e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`${step === 'reg' && !proxy && t.needDriverConfirm ? 'Xác nhận nhận chuyến' : STEPS[step]} · ${t.id}`} onClose={() => onClose(false)}>
      {step === 'reg' && (
        <div className="form-grid">
          {pick3 && <label className="field full"><span>Xe chạy chuyến này</span><WithAdd cat="threepl" onAdded={(id) => setTp(id)}><Select value={tp} onChange={(e) => setTp(e.target.value)}>
            <option value="">Xe nhà GHA</option>{tpls.map((x) => <option key={x.code} value={x.code}>Thuê 3PL: {x.code} – {x.name}</option>)}</Select></WithAdd>
            {tp && <small className="small">Để trống số xe rồi lưu: 3PL tự đăng ký xe, tài xế. Biết xe rồi thì nhập luôn (đăng ký hộ).</small>}</label>}
          <p className="small full" style={{ margin: 0 }}>Gõ số xe: xe đơn vị đã khai hoặc đã chạy trước tự hiện tài xế, CCCD (đổi được). Xe mới gõ thẳng, hệ thống tự lưu lịch sử. Biển số không có trong danh sách xe đã khai = xe 3PL: tự tick « Xe 3PL ngoài, không lưu », gõ tự do.{pick3 && tp ? ' Để trống số xe nếu 3PL tự đăng ký.' : ''}</p>
          <div className="full"><PlateDriver carrier={t.carrier} value={f} onChange={(p) => setF((x) => ({ ...x, ...p }))} required={!(pick3 && tp)} allowAdhoc={proxy} /></div>
          <label className="field"><span>Loại xe</span><Select value={f.vehicleType} onChange={(e) => set('vehicleType', e.target.value)}>
            {['', 'Xe tải', 'Container 20', 'Container 40', 'Đầu kéo + mooc'].map((x) => <option key={x} value={x}>{x || '--'}</option>)}</Select></label>
        </div>
      )}
      {step === 'delivered' && (
        <div>
          <p>{selfPick ? 'Khách tự lấy: khách nhận hàng là đã bàn giao xong, không cần chụp ảnh (có ảnh thì thêm, tối đa 4 ảnh).' : proxy ? 'Điều phối hoàn thành thay tài xế: không cần ảnh (ảnh biên bản tài xế gửi qua Zalo). Có ảnh thì thêm, tối đa 4 ảnh.' : noPhotoOk ? 'Ảnh phiếu giao hàng (không bắt buộc với xe Admin tự hoàn thành: Grab, Lalamove…), tối đa 4 ảnh.' : 'Chụp phiếu giao hàng có chữ ký khách (bắt buộc, tối đa 4 ảnh).'}</p>
          <label className="btn primary" style={{ display: 'inline-block' }}>📷 Chụp / chọn ảnh
            <input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => addPhotos([...e.target.files])} /></label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            {photos.map((p, i) => <div key={i} style={{ position: 'relative' }}><img src={p} alt="" style={{ height: 110, borderRadius: 6, border: '1px solid var(--line)' }} />
              <button type="button" className="btn ghost sm" style={{ position: 'absolute', top: 2, right: 2 }} onClick={() => setPhotos((x) => x.filter((_, j) => j !== i))}>✕</button></div>)}
          </div>
        </div>
      )}
      {['arrive', 'loaded', 'atDest'].includes(step) && <p>Xác nhận <b>{STEPS[step].toLowerCase()}</b> lúc này?</p>}
      {step !== 'reg' && <label className="field"><span>Ghi chú</span><input value={f.note} onChange={(e) => set('note', e.target.value)} /></label>}
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose(false)}>Thôi</button>
        <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Đang lưu…' : pick3 && tp && !f.plate.trim() ? '✓ Giao cho 3PL' : `✓ ${STEPS[step]}`}</button></div>
    </Modal>
  );
}

// Xem ảnh phiếu giao hàng của chuyến; quản trị, điều phối vận tải, 3PL xóa ảnh chụp sai và thêm ảnh thay thế
export function PhotoModal({ t, onClose }) {
  const { isAdmin, role, email, name } = useApp();
  const canEdit = isAdmin || role === 'van_tai' || role === 'tpl';
  const [imgs, setImgs] = useState(null);
  const [count, setCount] = useState(t.photoCount || 0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const loadImgs = (k) => Promise.all(Array.from({ length: k }, (_, i) => getDoc(doc(db, 'tripPhotos', `${t.id}_${i + 1}`))))
    .then((ss) => setImgs(ss.filter((s) => s.exists()).map((s) => ({ id: s.id, src: s.data().data })))).catch(() => setImgs([]));
  useEffect(() => { loadImgs(t.photoCount || 0); }, [t]); // eslint-disable-line react-hooks/exhaustive-deps
  // 3PL: lịch sử ghi tên đơn vị (GHA), admin công ty không thấy tên 3PL
  const who = role === 'tpl' ? t.carrierName || t.carrier || 'GHA' : null;
  const log = (action, k) => updateDoc(doc(db, 'trips', t.id), { photoCount: k, updatedAt: new Date().toISOString(), updatedBy: who || email,
    history: [...(t.history || []), { at: new Date().toISOString(), by: who || email, byName: who || name || email, action }] });
  const del = async (im) => {
    if (!window.confirm('Xóa ảnh này?')) return;
    setErr(''); setBusy(true);
    try { await deleteDoc(doc(db, 'tripPhotos', im.id)); await log('Xóa ảnh phiếu giao', count); setImgs((x) => x.filter((y) => y.id !== im.id)); } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền xóa ảnh (dán lại firestore.rules mới).' : e.message); }
    setBusy(false);
  };
  const add = async (files) => {
    setErr(''); setBusy(true);
    try {
      let k = count;
      for (const f of files) { k += 1; await setDoc(doc(db, 'tripPhotos', `${t.id}_${k}`), { tripId: t.id, carrier: t.carrier || '', data: await compressImage(f), by: email, at: new Date().toISOString() }); }
      await log(`Thêm ảnh phiếu giao (${files.length})`, k); setCount(k); await loadImgs(k);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền thêm ảnh.' : e.message); }
    setBusy(false);
  };
  return (
    <Modal title={`Ảnh phiếu giao · ${t.id}`} onClose={onClose} wide>
      {canEdit && <div style={{ marginBottom: 8 }}><label className="btn primary" style={{ display: 'inline-block' }}>{busy ? 'Đang lưu…' : '📷 Thêm ảnh thay thế'}
        <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={(e) => add([...e.target.files])} /></label>
        <span className="small"> Tài xế chụp sai: xóa ảnh sai rồi thêm ảnh đúng.</span></div>}
      <ErrorBox error={err} />
      {t.photosPurgedAt && <div className="warn-box">📦 {t.photosPurgedCount || ''} ảnh phiếu giao của chuyến đã được xóa ngày {fmtDateTime(t.photosPurgedAt)} do hết thời hạn lưu (quản trị tải về máy trước khi xóa).</div>}
      {!imgs ? <p>Đang tải…</p> : !imgs.length ? <p>{t.photosPurgedAt ? 'Không còn ảnh trên hệ thống.' : 'Chưa có ảnh.'}</p>
        : imgs.map((im) => <div key={im.id} style={{ position: 'relative', marginBottom: 8 }}><a href={im.src} target="_blank" rel="noreferrer"><img src={im.src} alt="" style={{ maxWidth: '100%', borderRadius: 6 }} /></a>
          {canEdit && <button type="button" className="btn sm" style={{ position: 'absolute', top: 6, right: 6, background: 'var(--red)', color: '#fff' }} disabled={busy} onClick={() => del(im)}>🗑 Xóa ảnh</button>}</div>)}
    </Modal>
  );
}

// Link tài xế của từng đơn vị vận tải: gửi vào nhóm Zalo của đơn vị, tài xế mở là dùng (không cần tài khoản).
// Mỗi đơn vị 1 link; tài xế chạy cho nhiều đơn vị thì dùng link của đơn vị đang chạy. Đổi link: link cũ hết hiệu lực.
export function DriverLinkBox({ compact = false }) {
  const { isAdmin, role, myCarrier, email } = useApp();
  const carriers = useCollection('carriers').rows.filter((c) => !isSelfPickup(c) && !isAdminDone(c) && c.active !== false && (isAdmin || c.code === myCarrier));
  const [links, setLinks] = useState({});
  const [ok, setOk] = useState('');
  const [err, setErr] = useState('');
  const canMake = isAdmin || role === 'van_tai';
  useEffect(() => {
    if (isAdmin) return onSnapshot(collection(db, 'carrierLinks'), (s) => setLinks(Object.fromEntries(s.docs.map((d) => [d.id, d.data().token]))), () => {});
    if (!myCarrier) return undefined;
    return onSnapshot(doc(db, 'carrierLinks', myCarrier), (d) => setLinks(d.exists() ? { [myCarrier]: d.data().token } : {}), () => {});
  }, [isAdmin, myCarrier]);
  const copy = async (code) => {
    const url = driverLink(code, links[code]);
    try { await navigator.clipboard.writeText(url); setOk(code); setTimeout(() => setOk(''), 2000); } catch { window.prompt('Copy link này gửi nhóm Zalo:', url); }
  };
  const make = async (code) => {
    if (links[code] && !window.confirm(`Đổi link của ${code}? Link cũ sẽ không dùng được nữa, phải gửi lại link mới vào nhóm Zalo.`)) return;
    setErr('');
    try { await setDoc(doc(db, 'carrierLinks', code), { token: newLinkToken(), at: new Date().toISOString(), by: email }); } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền tạo link (dán lại firestore.rules mới).' : e.message); }
  };
  if (compact) {
    const code = myCarrier;
    return code && links[code] ? <button type="button" className="btn sm" onClick={() => copy(code)}>🔗 {ok === code ? 'Đã copy' : 'Copy link tài xế'}</button> : null;
  }
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="section-head">🔗 Link tài xế (gửi nhóm Zalo của đơn vị vận tải)</div>
      <p className="small" style={{ marginTop: 0 }}>Tài xế bấm link → nhập <b>số xe</b> → (nhóm xe nội bộ, xe nhà GHA: ghi họ tên, CCCD nếu điều phối chưa nhập) → Đến điểm nhận hàng → Lấy hàng xong → Đến điểm giao hàng → Hoàn thành (chụp phiếu giao). <b>Không cần tài khoản, không cần đăng nhập.</b> Tài xế chạy cho nhiều đơn vị thì mở link của đơn vị đang chạy.</p>
      <ErrorBox error={err} />
      <div className="table-wrap"><table><tbody>{carriers.map((c) => (
        <tr key={c.code}><td><b>{c.code}</b> – {c.name}</td>
          <td className="small" style={{ wordBreak: 'break-all' }}>{links[c.code] ? driverLink(c.code, links[c.code]) : 'chưa có link'}</td>
          <td className="nowrap">{links[c.code] && <button type="button" className="btn primary sm" onClick={() => copy(c.code)}>{ok === c.code ? 'Đã copy' : '📋 Copy link'}</button>}{' '}
            {canMake && <button type="button" className="btn sm" onClick={() => make(c.code)}>{links[c.code] ? 'Đổi link' : 'Tạo link'}</button>}</td></tr>))}</tbody></table></div>
    </div>
  );
}
