import Select from '../../../components/Select';
import { useEffect, useRef, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, onSnapshot, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { app, db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useLeaves } from '../lib/pending';
import { applyFaceLogs, dupIds, makeMatcher } from '../lib/faceApply';
import { audit } from '../lib/data';
import { fmtDate } from '../lib/utils';

// ===== Đồng bộ tự động từ phần mềm chấm công MITA Pro =====
// Chương trình MitaSync.ps1 chạy trên máy tính cài MITA Pro, đọc giờ chấm và gửi vào attInbox (kèm mã kết nối).
// App (khi người có quyền xem chấm công toàn công ty đang mở app) tự xử lý: ghép nhân viên theo "Mã máy chấm công",
// ghi faceLogs và xác nhận vào bảng công như nhập Excel, rồi xóa bản tin đã xử lý.

const STATUS = doc(db, 'attSync', 'mita');
const ts = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const dt = (v) => { const d = ts(v); return d ? d.toLocaleString('vi-VN', { hour12: false }) : '—'; };

export function AttSyncRunner() {
  const { can, employees, config, profile, email } = useApp();
  const ok = can('attendanceAll');
  const { data: leaves } = useLeaves();
  const busy = useRef(false);
  const ctx = useRef({});
  ctx.current = { employees, config, profile, email, leaves, canUnlock: can('lockAttendance') };
  useEffect(() => {
    if (!ok) return undefined;
    return onSnapshot(collection(db, 'attInbox'), (s) => {
      if (busy.current || !s.size || !ctx.current.employees.length) return;
      busy.current = true;
      setTimeout(() => processInbox(s.docs, ctx.current).catch((e) => console.warn('MITA sync', e)).finally(() => { busy.current = false; }), 1500 + Math.random() * 3000);
    }, () => {});
  }, [ok]);
  return null;
}

async function processInbox(docs, c) {
  const st = (await getDoc(STATUS)).data() || {};
  if (st.paused) return;
  const match = makeMatcher(c.employees.filter((e) => e.status !== 'Đã nghỉ việc'));
  const logs = []; const unmatched = { ...(st.unmatched || {}) }; let ping = null;
  docs.forEach((d) => {
    const x = d.data();
    if (x.date === 'ping') { if (!ping || ts(x.sentAt) > ts(ping.sentAt)) ping = x; return; }
    (x.rows || []).forEach((r) => {
      const e = match(String(r.id || ''), r.name || '');
      if (!e) { const k = String(r.id || r.name); unmatched[k] = { id: String(r.id || ''), name: r.name || '', last: x.date }; return; }
      delete unmatched[String(r.id)];
      logs.push({ e, date: x.date, punches: (r.times || []).filter(Boolean) });
    });
  });
  // gộp các bản tin trùng người-ngày
  const m = new Map();
  logs.forEach((l) => { const k = l.date + '_' + l.e.email; if (!m.has(k)) m.set(k, { ...l, punches: [] }); m.get(k).punches.push(...l.punches); });
  const res = await applyFaceLogs({ logs: [...m.values()], config: c.config, leaves: c.leaves, profile: c.profile, email: c.email, confirmToo: st.autoConfirm !== false, merge: true, source: 'MITA Pro', canUnlock: c.canUnlock });
  for (let k = 0; k < docs.length; k += 400) { const b = writeBatch(db); docs.slice(k, k + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
  const upd = { unmatched, processedAt: serverTimestamp(), processedBy: c.email, lastResult: { ...res, days: [...new Set(logs.map((l) => l.date))].sort() } };
  if (ping) Object.assign(upd, { lastPing: ping.sentAt || null, host: ping.host || '', info: ping.info || '', error: ping.error || '', count: ping.count || 0, agent: ping.agent || '' });
  await setDoc(STATUS, upd, { merge: true });
  if (res.n) audit('Đồng bộ MITA Pro', 'Máy chấm công', `${res.n} ngày công; xác nhận ${res.conf}`, c.profile);
}

const randKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24))).map((b) => b.toString(16).padStart(2, '0')).join('');
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

export default function MitaSyncPanel() {
  const { employees, email } = useApp();
  const [st, setSt] = useState({});
  const [key, setKey] = useState('');
  const [times, setTimes] = useState('09:00, 13:00, 18:30');
  const [pair, setPair] = useState({});
  const [msg, setMsg] = useState('');
  useEffect(() => onSnapshot(STATUS, (s) => setSt(s.data() || {}), () => {}), []);
  useEffect(() => { getDoc(doc(db, 'hrSecrets', 'attSync')).then((s) => setKey(s.data()?.key || '')).catch(() => {}); }, []);
  const age = ts(st.lastPing) ? (Date.now() - ts(st.lastPing)) / 36e5 : null;
  const health = !st.lastPing ? ['Chưa kết nối', 'var(--muted)'] : st.error ? ['Lỗi', 'var(--red)'] : age > 26 ? ['Mất kết nối', 'var(--amber)'] : ['Đang hoạt động', 'var(--green)'];

  const makeKey = async () => {
    if (key && !window.confirm('Tạo mã mới thì chương trình đang cài trên máy MITA Pro sẽ ngừng gửi được, phải tải và cài lại. Tiếp tục?')) return;
    const k = randKey();
    try { await setDoc(doc(db, 'hrSecrets', 'attSync'), { key: k, createdAt: serverTimestamp(), createdBy: email }); setKey(k); setMsg('Đã tạo mã kết nối. Bấm "Tải chương trình" để lấy file cài đặt.'); }
    catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const getAgent = async () => {
    try {
      const base = import.meta.env.BASE_URL || '/';
      const ps = await (await fetch(base + 'mita/MitaSync.ps1')).text();
      const bat = await (await fetch(base + 'mita/CaiDat-MitaSync.bat')).text();
      const tl = times.split(/[,;\s]+/).map((t) => t.trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0'));
      if (!tl.length) return setMsg('Lỗi: nhập giờ chạy dạng 09:00, 13:00');
      const out = ps.replace('__PROJECT__', app.options.projectId).replace('__APIKEY__', app.options.apiKey).replace('__KEY__', key)
        .replace('__TIMES__', tl.map((t) => `'${t}'`).join(', ')).replace(/\r?\n/g, '\r\n');
      download('MitaSync.ps1', out, 'text/plain');
      setTimeout(() => download('CaiDat-MitaSync.bat', bat.replace(/\r?\n/g, '\r\n'), 'text/plain'), 600);
      setMsg('Đã tải 2 file. Chép cả 2 vào cùng một thư mục trên máy cài MITA Pro (VD C:\\MitaSync) rồi bấm đúp CaiDat-MitaSync.bat.');
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const toggle = (k, v) => setDoc(STATUS, { [k]: v }, { merge: true });
  const savePairs = async () => {
    try {
      const b = writeBatch(db); let n = 0; const um = { ...(st.unmatched || {}) };
      Object.entries(pair).forEach(([k, em]) => { const u = um[k]; if (em && u?.id) { b.update(doc(db, 'hrEmployees', em), { faceId: u.id, updatedAt: serverTimestamp(), updatedBy: email }); delete um[k]; n++; } });
      await b.commit(); await updateDoc(STATUS, { unmatched: um }); setPair({});
      setMsg(`Đã ghép ${n} mã. Giờ chấm của họ sẽ vào bảng công ở lần đồng bộ tới (chương trình gửi lại 3 ngày gần nhất mỗi lần).`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const clearUnmatched = async (k) => { const um = { ...(st.unmatched || {}) }; delete um[k]; await updateDoc(STATUS, { unmatched: um }); };
  const um = Object.entries(st.unmatched || {});
  const r = st.lastResult;

  return (
    <div className="card settings-card">
      <h3>🔄 Đồng bộ tự động từ MITA Pro</h3>
      <p className="small">Chương trình nhỏ chạy trên <b>máy tính cài MITA Pro</b>, đọc giờ chấm trong dữ liệu của MITA Pro theo giờ đã hẹn (mặc định 09:00, 13:00, 18:30) và gửi lên app. App tự ghép nhân viên theo <b>Mã máy chấm công</b> và đưa vào bảng công như khi nhập Excel. MITA Pro vẫn dùng bình thường.</p>
      <div className="form-grid">
        <div><span className="small">Trạng thái</span><div><b style={{ color: health[1] }}>● {health[0]}</b>{st.host && <span className="small"> · máy {st.host}</span>}</div></div>
        <div><span className="small">Lần gửi gần nhất</span><div><b>{dt(st.lastPing)}</b>{st.count ? <span className="small"> · {Number(st.count).toLocaleString('en-US')} lần chấm</span> : ''}</div></div>
        <div><span className="small">Lần xử lý gần nhất</span><div><b>{dt(st.processedAt)}</b>{r && <span className="small"> · {r.n} ngày công, xác nhận {r.conf}{r.days?.length ? ` (${fmtDate(r.days[0])} – ${fmtDate(r.days[r.days.length - 1])})` : ''}</span>}</div></div>
        {st.info && <div className="full small">Nguồn dữ liệu: {st.info}</div>}
      </div>
      {dupIds(employees).length > 0 && <div className="warn-box" style={{ marginTop: 8 }}>⚠ Mã trùng giữa nhiều nhân viên: {dupIds(employees).join(' · ')} — sửa ở hồ sơ nhân viên.</div>}
      {st.error && <div className="error-box" style={{ marginTop: 8 }}>Máy MITA Pro báo lỗi: {st.error}</div>}
      {age > 26 && !st.error && <div className="warn-box" style={{ marginTop: 8 }}>Hơn 1 ngày chưa nhận dữ liệu. Kiểm tra máy tính cài MITA Pro có bật và có Internet không.</div>}
      {r && (r.locked > 0 || r.skipped > 0 || r.appOnly > 0) && <p className="small">Lần trước: {r.locked ? `${r.locked} ngày thuộc tháng đã khóa sổ (bỏ qua). ` : ''}{r.skipped ? `${r.skipped} ngày đã được xác nhận trên app (giữ nguyên). ` : ''}{r.appOnly ? `${r.appOnly} ngày của người tự chấm trên app (chỉ lưu đối chiếu).` : ''}</p>}

      <div style={{ marginTop: 8 }}>
        <label><input type="checkbox" checked={st.autoConfirm !== false} onChange={(e) => toggle('autoConfirm', e.target.checked)} /> Xác nhận luôn vào bảng công (vào trước giờ "đủ công" → X, vào trễ hoặc về trước 12:30 → ½; bỏ qua ngày có đơn nghỉ đã duyệt và ngày cấp trên đã xác nhận tay)</label><br />
        <label><input type="checkbox" checked={!!st.paused} onChange={(e) => toggle('paused', e.target.checked)} /> Tạm dừng xử lý (dữ liệu gửi lên được giữ lại, bỏ tạm dừng thì xử lý tiếp)</label>
      </div>

      {um.length > 0 && (
        <div className="warn-box" style={{ marginTop: 10 }}>
          <b>{um.length} mã trên máy chấm công chưa ghép với nhân viên</b> — chọn nhân viên rồi bấm Lưu ghép mã:
          <table className="pair-table"><thead><tr><th>Mã máy</th><th>Tên trên máy</th><th>Ngày gần nhất</th><th>Là nhân viên</th><th /></tr></thead>
            <tbody>{um.map(([k, u]) => (
              <tr key={k}><td><b>{u.id}</b></td><td>{u.name}</td><td>{fmtDate(u.last)}</td>
                <td><Select value={pair[k] || ''} onChange={(e) => setPair({ ...pair, [k]: e.target.value })}><option value="">-- Chọn --</option>
                  {employees.filter((e) => e.status !== 'Đã nghỉ việc').map((e) => <option key={e.email} value={e.email}>{e.name}{e.code ? ` (${e.code})` : ''}{e.faceId ? ` · mã máy ${e.faceId}` : ''}</option>)}</Select></td>
                <td><button className="btn sm" title="Không phải nhân viên — bỏ khỏi danh sách" onClick={() => clearUnmatched(k)}>Bỏ qua</button></td></tr>
            ))}</tbody></table>
          <div className="actions" style={{ marginTop: 6 }}><button className="btn sm primary" disabled={!Object.values(pair).some(Boolean)} onClick={savePairs}>Lưu ghép mã</button></div>
        </div>
      )}

      <h4 className="section-title">Cài đặt trên máy tính cài MITA Pro</h4>
      <ol className="small" style={{ paddingLeft: 18, margin: 0 }}>
        <li>{key ? <>Đã có mã kết nối. <button className="btn sm" onClick={makeKey}>Tạo mã mới</button></> : <button className="btn sm primary" onClick={makeKey}>1. Tạo mã kết nối</button>}</li>
        <li>Giờ tự chạy hằng ngày: <input value={times} onChange={(e) => setTimes(e.target.value)} style={{ width: 170 }} /> <button className="btn sm primary" disabled={!key} onClick={getAgent}>2. Tải chương trình</button></li>
        <li>Chép 2 file <b>MitaSync.ps1</b> và <b>CaiDat-MitaSync.bat</b> vào một thư mục trên máy cài MITA Pro (VD <code>C:\MitaSync</code>), bấm đúp <b>CaiDat-MitaSync.bat</b>. Chương trình tự tìm dữ liệu MITA Pro, cài lịch chạy và gửi thử lần đầu (7 ngày gần nhất).</li>
        <li>Sau vài phút, trạng thái ở trên chuyển <b>Đang hoạt động</b>. Ghép các mã máy chưa nhận (nếu có).</li>
      </ol>
      <p className="small" style={{ marginTop: 6 }}>Lưu ý: chương trình đọc dữ liệu <b>MITA Pro đã tải từ máy chấm công về</b> — bật chế độ tự tải dữ liệu trong MITA Pro (hoặc tải trước giờ hẹn). Máy tính phải bật, đăng nhập Windows và có Internet vào giờ hẹn. Nếu báo lỗi không tìm thấy dữ liệu: mở cửa sổ lệnh trong thư mục và chạy <code>powershell -ExecutionPolicy Bypass -File MitaSync.ps1 -Discover</code>, gửi file <b>MitaSync-cautruc.txt</b> cho bộ phận kỹ thuật.</p>
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginTop: 10 }}>{msg}</div>}
    </div>
  );
}

// dùng khi cần xóa thủ công 1 bản tin lỗi
export const dropInbox = (id) => deleteDoc(doc(db, 'attInbox', id));
