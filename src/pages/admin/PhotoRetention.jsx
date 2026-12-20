import { useEffect, useState } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { CloseButton, ErrorBox } from '../../components/ui';
import { checkPhotoRetention } from '../../components/PhotoRetentionBanner';
import { DEFAULT_KEEP_DAYS, DEFAULT_WARN_DAYS, countBefore, cutoffs, downloadZip, purgeBefore, retentionOf } from '../../lib/photoRetention';
import { fmtDate, fmtDateTime, fmtInt } from '../../lib/utils';
import NumInput from '../../components/NumInput';

// Quản trị: thời hạn lưu ảnh phiếu giao hàng, tải ảnh về máy (zip) theo khoảng ngày, xóa ảnh quá hạn ngay
export default function PhotoRetention() {
  const { settings, email, name } = useApp();
  const r = retentionOf(settings);
  const [f, setF] = useState({ keep: r.keep, warn: r.warn, auto: r.auto });
  useEffect(() => { setF({ keep: r.keep, warn: r.warn, auto: r.auto }); }, [r.keep, r.warn, r.auto]);
  const c = cutoffs(settings);
  const [cnt, setCnt] = useState(null);
  const [range, setRange] = useState({ from: '', to: c.warnBefore.slice(0, 10) });
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const recount = () => Promise.all([countBefore(c.warnBefore), countBefore(c.deleteBefore)])
    .then(([w, o]) => setCnt({ w, o })).catch((e) => setErr(e.message));
  useEffect(() => { recount(); }, [c.warnBefore.slice(0, 10), c.deleteBefore.slice(0, 10)]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label, fn) => {
    setErr(''); setMsg(''); setBusy(label);
    try { await fn(); } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (chỉ quản trị).' : e.message); }
    setBusy('');
  };
  const save = () => run('Đang lưu…', async () => {
    const keep = Math.round(Number(f.keep)); const warn = Math.round(Number(f.warn));
    if (!(keep >= 7)) throw new Error('Thời hạn lưu tối thiểu 7 ngày.');
    if (!(warn >= 1 && warn < keep)) throw new Error('Số ngày nhắc trước phải từ 1 đến nhỏ hơn thời hạn lưu.');
    await setDoc(doc(db, 'settings', 'general'), { photoKeepDays: keep, photoWarnDays: warn, photoAutoDelete: !!f.auto, photoSetBy: email }, { merge: true });
    localStorage.removeItem(`photo-retention-check:${email}`);
    setMsg('Đã lưu thiết lập.');
  });
  const dl = () => run('Đang tải…', async () => {
    if (!range.to) throw new Error('Chọn Đến ngày.');
    const to = new Date(new Date(range.to + 'T00:00:00').getTime() + 86400000).toISOString();
    const from = range.from ? new Date(range.from + 'T00:00:00').toISOString() : '';
    const n = await downloadZip({ from, to, onProgress: setBusy });
    setMsg(n ? `Đã tải ${fmtInt(n)} ảnh về máy (file zip, kèm danh-sach.csv).` : 'Không có ảnh trong khoảng ngày này.');
  });
  const purgeNow = () => run('Đang xóa…', async () => {
    if (!window.confirm(`Xóa ngay ${fmtInt(cnt?.o || 0)} ảnh chụp trước ${fmtDate(c.deleteBefore.slice(0, 10))} (quá ${r.keep} ngày)? Ảnh đã xóa không lấy lại được — nên tải về (zip) trước.`)) return;
    let total = 0; let x;
    do { x = await purgeBefore(c.deleteBefore, { email, name }); total += x.photos; setBusy(`Đã xóa ${total} ảnh…`); } while (x.more);
    localStorage.removeItem(`photo-retention-check:${email}`);
    setMsg(`Đã xóa ${fmtInt(total)} ảnh quá hạn. Chuyến vẫn ghi lại lịch sử đã xóa ảnh.`);
    await recount();
  });

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2>📷 Lưu trữ ảnh phiếu giao hàng</h2><CloseButton />
      </div>
      <p className="small">Ảnh phiếu giao hàng tài xế chụp được lưu trên hệ thống trong thời hạn dưới đây. Trước khi hết hạn, quản trị thấy băng nhắc trên đầu trang
        với nút <b>⬇ Tải về (zip)</b>. Ảnh quá hạn được tự xóa khi quản trị mở app (chỉ xóa ảnh đã được nhắc ít nhất {r.warn} ngày trước). Chuyến xe vẫn giữ lịch sử “đã xóa ảnh”.</p>

      <h3>Thiết lập</h3>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label className="field"><span>Thời hạn lưu ảnh (ngày) — mặc định {DEFAULT_KEEP_DAYS} (2 tháng)</span>
          <NumInput min="7" value={f.keep} onChange={(e) => setF({ ...f, keep: e.target.value })} /></label>
        <label className="field"><span>Nhắc tải về trước (ngày) — mặc định {DEFAULT_WARN_DAYS}</span>
          <NumInput min="1" value={f.warn} onChange={(e) => setF({ ...f, warn: e.target.value })} /></label>
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} /> <span>Tự động xóa ảnh quá hạn</span></label>
        <button type="button" className="btn primary" disabled={!!busy} onClick={save}>💾 Lưu</button>
      </div>

      <h3>Tình trạng</h3>
      {!cnt ? <p>Đang đếm…</p> : (
        <ul>
          <li>Ảnh sắp hết hạn (chụp trước {fmtDate(c.warnBefore.slice(0, 10))}): <b>{fmtInt(cnt.w)}</b></li>
          <li>Ảnh đã quá hạn {r.keep} ngày (chụp trước {fmtDate(c.deleteBefore.slice(0, 10))}): <b>{fmtInt(cnt.o)}</b></li>
          {settings.photoLastPurge && <li>Lần xóa gần nhất: {fmtDateTime(settings.photoLastPurge)} · {fmtInt(settings.photoLastPurgeCount || 0)} ảnh · {settings.photoLastPurgeBy}</li>}
        </ul>
      )}

      <h3>Tải ảnh về máy (zip)</h3>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label className="field"><span>Từ ngày (để trống = từ đầu)</span><input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label className="field"><span>Đến ngày</span><input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        <button type="button" className="btn primary" disabled={!!busy} onClick={dl}>⬇ Tải về (zip)</button>
      </div>
      <p className="small">Trong file zip ảnh xếp theo thư mục ngày chụp, tên ảnh = số chuyến + số xe; file danh-sach.csv ghi số đơn, đơn vị vận tải, khách hàng của từng ảnh.</p>

      <h3>Xóa ngay</h3>
      <button type="button" className="btn" style={{ background: 'var(--red)', color: '#fff' }} disabled={!!busy || !cnt?.o} onClick={purgeNow}>🗑 Xóa {fmtInt(cnt?.o || 0)} ảnh quá hạn ngay</button>
      <button type="button" className="btn ghost" style={{ marginLeft: 8 }} disabled={!!busy}
        onClick={() => run('Đang kiểm tra…', async () => { const x = await checkPhotoRetention({ email, name }, { force: true }); setMsg(`Đã kiểm tra: ${fmtInt(x.nWarn)} ảnh sắp hết hạn${x.purged ? `, đã tự xóa ${fmtInt(x.purged)} ảnh` : ''}.`); await recount(); })}>
        🔄 Kiểm tra lại</button>
      {busy && <p className="small">{busy}</p>}
      {msg && <div className="ok-box">{msg}</div>}
      <ErrorBox error={err} />
    </div>
  );
}
