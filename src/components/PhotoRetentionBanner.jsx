import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { countBefore, cutoffs, downloadZip, markWarned, purgeBefore, retentionOf, warnedLimit } from '../lib/photoRetention';
import { fmtDate, fmtInt } from '../lib/utils';

// Băng nhắc cho quản trị: ảnh phiếu giao sắp hết thời hạn lưu (mặc định 2 tháng) → tải về máy (zip) trước khi app tự xóa.
// Mỗi quản trị kiểm tra tối đa 1 lần / ngày (kết quả lưu trên trình duyệt) để đỡ tốn lượt đọc Firestore.
const KEY = 'photo-retention-check';
const todayKey = () => new Date().toISOString().slice(0, 10);

export async function checkPhotoRetention(user, { force = false } = {}) {
  const cacheKey = `${KEY}:${user.email}`;
  if (!force) {
    try { const c = JSON.parse(localStorage.getItem(cacheKey) || 'null'); if (c?.day === todayKey()) return c; } catch { /* bỏ qua */ }
  }
  const s = (await getDoc(doc(db, 'settings', 'general'))).data() || {};
  const { keep, warn, auto } = retentionOf(s);
  const { warnBefore, deleteBefore } = cutoffs(s);
  let purged = 0;
  // Chỉ tự xóa ảnh đã quá hạn VÀ đã được nhắc từ ít nhất `warn` ngày trước
  const warnedBefore = warnedLimit(s);
  const delLimit = warnedBefore && warnedBefore < deleteBefore ? warnedBefore : deleteBefore;
  if (auto && warnedBefore && (await countBefore(delLimit)) > 0) {
    let r;
    do { r = await purgeBefore(delLimit, user, { auto: true }); purged += r.photos; } while (r.more && purged < 1500);
  }
  const nWarn = await countBefore(warnBefore);
  const nOver = nWarn ? await countBefore(deleteBefore) : 0;
  if (nWarn) await markWarned(s, warnBefore);
  const out = { day: todayKey(), nWarn, nOver, purged, keep, warn, auto, warnBefore, deleteBefore };
  try { localStorage.setItem(cacheKey, JSON.stringify(out)); } catch { /* bỏ qua */ }
  return out;
}

export default function PhotoRetentionBanner() {
  const { isAdmin, email, name } = useApp();
  const [st, setSt] = useState(null);
  const [hide, setHide] = useState(() => sessionStorage.getItem(KEY + ':hide') === todayKey());
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!isAdmin || !email) return;
    checkPhotoRetention({ email, name }).then(setSt).catch(() => {});
  }, [isAdmin, email]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!isAdmin || !st || hide || (!st.nWarn && !st.purged)) return null;
  const dl = async () => {
    setErr(''); setBusy('Đang tải ảnh…');
    try { await downloadZip({ to: st.warnBefore, onProgress: setBusy }); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const close = () => { sessionStorage.setItem(KEY + ':hide', todayKey()); setHide(true); };
  return (
    <div className="warn-box" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '8px 12px' }}>
      <span>📷 {st.nWarn > 0 && <>Có <b>{fmtInt(st.nWarn)}</b> ảnh phiếu giao hàng chụp trước {fmtDate(st.warnBefore.slice(0, 10))} sắp hết thời hạn lưu {st.keep} ngày
        {st.auto ? <> và sẽ được <b>tự xóa</b> khi đủ {st.keep} ngày</> : null}{st.nOver ? ` (${fmtInt(st.nOver)} ảnh đã quá hạn)` : ''}. Tải về máy nếu cần giữ lại.</>}
        {st.purged > 0 && <> Hôm nay đã tự xóa {fmtInt(st.purged)} ảnh quá hạn (chuyến vẫn ghi lại lịch sử).</>}</span>
      {st.nWarn > 0 && <button type="button" className="btn primary sm" disabled={!!busy} onClick={dl}>{busy || '⬇ Tải về (zip)'}</button>}
      <Link className="btn sm" to="/quan-tri/anh-phieu-giao">⚙ Thiết lập lưu ảnh</Link>
      <button type="button" className="btn ghost sm" title="Ẩn đến hết hôm nay" onClick={close}>✕</button>
      {err && <span className="error-box">{err}</span>}
    </div>
  );
}
