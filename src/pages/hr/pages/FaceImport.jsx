import Select from '../../../components/Select';
import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { collection, doc, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { useLeaves } from '../lib/pending';
import { audit } from '../lib/data';
import { attMethod, attMethodLabel, dayPlan } from '../lib/shifts';
import { fmtDate, norm, WD, weekday } from '../lib/utils';
import { exportSheets, sampleTemplate } from '../lib/excel';
import { Field } from '../components/ui';
import { applyFaceLogs, dupIds, faceMark, makeMatcher } from '../lib/faceApply';

export { faceMark };

// ===== Nhập dữ liệu máy chấm công khuôn mặt từ Excel =====
// Lưu ở faceLogs/{ngày}_{email}: giờ vào (sớm nhất), giờ ra (muộn nhất) của từng người từng ngày.

export function useFaceLogs(month) {
  const { email, can } = useApp();
  const all = can('attendanceAll');
  return useQuery(() => (all ? query(collection(db, 'faceLogs'), where('month', '==', month)) : query(collection(db, 'faceLogs'), where('watchers', 'array-contains', email))), [email, all, month]);
}

const pad = (n) => String(n).padStart(2, '0');
const mm = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
function parseDate(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d && d.y > 1990 ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : ''; }
  if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  const s = String(v).trim();
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return '';
}
// Trả về danh sách giờ 'HH:mm' trong ô (ô có thể chứa nhiều lần chấm)
function parseTimes(v) {
  if (v === '' || v == null) return [];
  if (typeof v === 'number') {
    const frac = v % 1;
    if (v > 1 && frac === 0) return [];
    const mins = Math.round(frac * 1440);
    return [`${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`];
  }
  if (v instanceof Date) return [`${pad(v.getHours())}:${pad(v.getMinutes())}`];
  return [...String(v).matchAll(/(\d{1,2}):(\d{2})(?::\d{2})?/g)].map((m) => `${pad(m[1])}:${m[2]}`);
}

const GUESS = {
  id: /^(ma|mnv|ma nv|manv|ma nhan vien|ma cham cong|ma may|id|user id|userid|ac no|acno|no|so the|ma the|enroll ?no|employee id|emp ?id|person id|pin)$|ma cham cong|ma nhan vien|user id|employee id/,
  name: /(^| )(ho ten|ho va ten|ten|name|full name|ten nhan vien)( |$)/,
  date: /(^| )(ngay|date|ngay cham cong|work date)( |$)/,
  in: /(gio vao|vao|check ?in|in time|time in|gio den|vao ca|^in$)/,
  out: /(gio ra|^ra$| ra$|check ?out|out time|time out|gio ve|ra ca|^out$)/,
  time: /(thoi gian|date ?time|datetime|time|gio cham|thoi diem)/,
};

export default function FaceImport({ onReport }) {
  const { employees, config, profile, email } = useApp();
  const { data: leaves } = useLeaves();
  const [sheet, setSheet] = useState(null); // { name, header, rows }
  const [map, setMap] = useState({ id: '', name: '', date: '', in: '', out: '', time: '', punch: [] });
  const [pair, setPair] = useState({});
  const [confirmToo, setConfirmToo] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const readFile = async (file) => {
    setMsg('');
    const wb = XLSX.read(await file.arrayBuffer());
    const ws = wb.Sheets[wb.SheetNames[0]];
    const all = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    // dòng tiêu đề: dòng đầu tiên (trong 15 dòng) có ít nhất 2 ô chữ khớp từ khóa
    let h = 0;
    for (let i = 0; i < Math.min(15, all.length); i++) {
      const cells = all[i].map((c) => norm(c));
      if (cells.filter((c) => c && Object.values(GUESS).some((re) => re.test(c))).length >= 2) { h = i; break; }
    }
    const header = all[h].map((c, i) => String(c || `Cột ${i + 1}`).trim());
    const rows = all.slice(h + 1).filter((r) => r.some((c) => c !== ''));
    const g = { id: '', name: '', date: '', in: '', out: '', time: '', punch: [] };
    // Cột giờ chấm đánh số 1, 2, 3… (mỗi cột 1 lần chấm) — dạng xuất của máy chấm công
    header.forEach((c, i) => { if (/^\d{1,2}$/.test(String(c).trim())) g.punch.push(i); });
    header.forEach((c, i) => {
      const n = norm(c);
      if (g.punch.includes(i)) return;
      if (!g.id && GUESS.id.test(n)) g.id = String(i);
      else if (!g.name && GUESS.name.test(n)) g.name = String(i);
      else if (!g.in && GUESS.in.test(n)) g.in = String(i);
      else if (!g.out && GUESS.out.test(n)) g.out = String(i);
      else if (!g.date && GUESS.date.test(n)) g.date = String(i);
      else if (!g.time && GUESS.time.test(n)) g.time = String(i);
    });
    if (!g.date && g.time) g.date = g.time;
    setSheet({ name: file.name, header, rows });
    setMap(g);
  };

  const matcher = useMemo(() => makeMatcher(employees), [employees]);

  const parsed = useMemo(() => {
    if (!sheet || map.date === '') return null;
    const col = (r, k) => (map[k] === '' ? '' : r[Number(map[k])]);
    const groups = new Map(); const unmatched = new Map(); let bad = 0;
    sheet.rows.forEach((r) => {
      const id = String(col(r, 'id') ?? '').trim(); const name = String(col(r, 'name') ?? '').trim();
      const date = parseDate(col(r, 'date'));
      if (!date) { bad++; return; }
      const times = [...(map.punch || []).flatMap((i) => parseTimes(r[i])), ...parseTimes(col(r, 'in')), ...parseTimes(col(r, 'out')), ...(map.time !== '' && map.time !== map.date ? parseTimes(col(r, 'time')) : []), ...(map.time !== '' && map.time === map.date ? parseTimes(col(r, 'date')) : [])];
      const e = matcher(id, name);
      if (!e) { const k = id || name || '(trống)'; if (!unmatched.has(k)) unmatched.set(k, { id, name, days: 0, withData: 0 }); const u = unmatched.get(k); u.days++; if (times.length) u.withData++; return; }
      const key = `${date}_${e.email}`;
      if (!groups.has(key)) groups.set(key, { e, date, times: [] });
      groups.get(key).times.push(...times);
    });
    const logs = [...groups.values()].filter((g) => g.times.length).map((g) => {
      const t = [...new Set(g.times)].sort();
      return { e: g.e, date: g.date, in: t[0] || '', out: t.length > 1 ? t[t.length - 1] : '', punches: t };
    }).sort((a, b) => a.date.localeCompare(b.date) || a.e.name.localeCompare(b.e.name));
    const dates = logs.map((l) => l.date);
    return { logs, unmatched: [...unmatched.entries()], bad, from: dates[0], to: dates[dates.length - 1], people: new Set(logs.map((l) => l.e.email)).size };
  }, [sheet, map, matcher]);

  const savePairs = async () => {
    try {
      const b = writeBatch(db); let k = 0;
      parsed.unmatched.forEach(([key, u]) => { const em = pair[key]; if (em && u.id) { b.update(doc(db, 'hrEmployees', em), { faceId: String(u.id), updatedAt: serverTimestamp(), updatedBy: email }); k++; } });
      await b.commit(); setPair({});
      setMsg(`Đã ghép ${k} mã máy chấm công. Bảng bên trên đã cập nhật.`);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };

  const run = async () => {
    if (!parsed?.logs.length) return;
    setBusy(true); setMsg('');
    try {
      const { n, conf, skipLeave, skipped, appOnly } = await applyFaceLogs({ logs: parsed.logs, config, leaves, profile, email, confirmToo, overwrite, source: sheet.name, canUnlock: true });
      audit('Nhập Excel máy chấm công', sheet.name, `${n} ngày; xác nhận ${conf}`, profile);
      setMsg(`Đã nhập ${n} ngày công máy chấm công của ${parsed.people} người.${confirmToo ? ` Đã xác nhận vào bảng công: ${conf}.` : ''}${skipped ? ` Giữ nguyên ${skipped} ngày đã được xác nhận trên app.` : ''}${skipLeave ? ` Bỏ qua ${skipLeave} ngày đang có đơn nghỉ đã duyệt.` : ''}${appOnly ? ` ${appOnly} ngày của người tự chấm trên app chỉ lưu để đối chiếu.` : ''}`);
    } catch (e) { setMsg('Lỗi: ' + (/permission/i.test(e.message) ? 'Không có quyền, hoặc có tháng đã khóa sổ công.' : e.message)); }
    setBusy(false);
  };

  const template = () => sampleTemplate('Mau_MayChamCong', [
    { 'Mã chấm công': '1001', 'Họ tên': 'Nguyễn Văn A', Ngày: '03/11/2026', 'Giờ vào': '07:52', 'Giờ ra': '17:06' },
    { 'Mã chấm công': '1002', 'Họ tên': 'Trần Thị B', Ngày: '03/11/2026', 'Giờ vào': '08:31', 'Giờ ra': '16:58' },
  ], {
    'Mã chấm công': 'Chữ/số, BẮT BUỘC (hoặc Họ tên). Ghép theo "Mã máy chấm công" ở hồ sơ nhân viên, không có thì theo Mã NV.',
    'Họ tên': 'Chữ, dùng ghép khi không có mã. VD Nguyễn Văn A.',
    Ngày: 'Ngày dd/mm/yyyy, BẮT BUỘC. Có thể dùng thẳng file xuất từ máy chấm công (cột Thời gian "03/11/2026 07:52:10": lấy lần sớm nhất làm giờ vào, muộn nhất làm giờ ra).',
    'Giờ vào': 'Giờ HH:mm, không bắt buộc. VD 07:52.',
    'Giờ ra': 'Giờ HH:mm, không bắt buộc. VD 17:06.',
  });

  const opt = (k, label) => (
    <Field label={label}>
      <Select value={map[k]} onChange={(e) => setMap({ ...map, [k]: e.target.value })}>
        <option value="">-- Không có --</option>
        {sheet.header.map((h, i) => <option key={i} value={String(i)}>{h}</option>)}
      </Select>
    </Field>
  );

  return (
    <div className="card settings-card">
      <h3>📥 Nhập dữ liệu máy chấm công khuôn mặt</h3>
      {dupIds(employees).length > 0 && <div className="warn-box">⚠ Có mã bị trùng giữa nhiều nhân viên — sửa ở hồ sơ nhân viên để giờ chấm không bị ghép nhầm người: {dupIds(employees).join(' · ')}</div>}
      <p className="small">Dùng để <b>đối chiếu</b> với chấm công trên app (cột "Máy chấm công" ở tab Xác nhận công và trong bảng công), hoặc <b>xác nhận luôn vào bảng công</b>: vào trước giờ "đủ công" của ca làm việc → X, vào sau hoặc về trước 12:30 → ½.</p>
      <div className="inline-add">
        <label className="btn primary">1. Chọn file Excel<input type="file" hidden accept=".xlsx,.xls,.csv" onChange={(e) => { if (e.target.files[0]) readFile(e.target.files[0]); e.target.value = ''; }} /></label>
        <button className="btn sm" onClick={template}>📄 File mẫu</button>
        {sheet && <span className="small">{sheet.name} · {sheet.rows.length} dòng</span>}
      </div>
      {sheet && <>
        <h4 className="section-title">2. Kiểm tra cột (app đã tự nhận, sửa nếu sai)</h4>
        <div className="form-grid">
          {opt('id', 'Mã chấm công / Mã NV')}{opt('name', 'Họ tên')}{opt('date', 'Ngày')}
          {opt('in', 'Giờ vào')}{opt('out', 'Giờ ra')}{opt('time', 'Thời gian chấm (mỗi dòng 1 lần chấm)')}
          {(map.punch || []).length > 0 && <label className="full small"><input type="checkbox" checked readOnly /> Lấy giờ từ <b>{map.punch.length} cột lần chấm</b> ({sheet.header[map.punch[0]]} … {sheet.header[map.punch[map.punch.length - 1]]}): lần sớm nhất = giờ vào, muộn nhất = giờ ra</label>}
        </div>
        {parsed && <>
          <h4 className="section-title">3. Kết quả đọc file</h4>
          <p className="small">{parsed.logs.length} ngày công của {parsed.people} nhân viên · từ {fmtDate(parsed.from)} đến {fmtDate(parsed.to)}{parsed.bad ? ` · ${parsed.bad} dòng không đọc được ngày` : ''}</p>
          {parsed.unmatched.length > 0 && (
            <div className="warn-box">
              <b>{parsed.unmatched.length} mã trên máy chưa ghép với nhân viên.</b> Chọn nhân viên tương ứng rồi bấm Lưu ghép mã (app ghi "Mã máy chấm công" vào hồ sơ, lần sau tự nhận):
              <table className="pair-table"><thead><tr><th>Mã máy</th><th>Tên trên máy</th><th className="num">Ngày có dữ liệu</th><th>Là nhân viên</th></tr></thead>
                <tbody>{parsed.unmatched.map(([k, u]) => (
                  <tr key={k}><td><b>{u.id}</b></td><td>{u.name}</td><td className="num">{u.withData}/{u.days}</td>
                    <td><Select value={pair[k] || ''} onChange={(e) => setPair({ ...pair, [k]: e.target.value })}><option value="">-- Bỏ qua --</option>
                      {employees.filter((e) => e.status !== 'Đã nghỉ việc').map((e) => <option key={e.email} value={e.email}>{e.name}{e.code ? ` (${e.code})` : ''}{e.faceId ? ` · mã máy ${e.faceId}` : ''}</option>)}</Select></td></tr>
                ))}</tbody></table>
              <div className="actions" style={{ marginTop: 6 }}><button className="btn sm primary" disabled={!Object.values(pair).some(Boolean)} onClick={savePairs}>Lưu ghép mã</button></div>
            </div>
          )}
          <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto', marginTop: 8 }}>
            <table><thead><tr><th>Nhân viên</th><th>Chấm công</th><th>Ngày</th><th>Vào</th><th>Ra</th><th>Ca</th><th className="num">Trễ</th><th className="num">Về sớm</th><th>Đề xuất</th></tr></thead>
              <tbody>{parsed.logs.slice(0, 200).map((l) => { const p = dayPlan(l.e, l.date, config); return (
                <tr key={l.date + l.e.email}><td>{l.e.name}</td><td className="small">{attMethodLabel(attMethod(l.e, config))}</td><td>{WD[weekday(l.date)]} {fmtDate(l.date)}</td><td>{l.in}</td><td>{l.out}</td>
                  <td className="small">{p.off ? 'Ngày nghỉ' : `${p.shift?.start}–${p.shift?.end}`}</td>{(() => { const lt = !p.off && l.in ? mm(l.in) - mm(p.shift.start) : 0; const er = !p.off && l.out ? mm(p.shift.end) - mm(l.out) : 0; return <><td className="num" style={{ color: 'var(--red)' }}>{lt > (config.lateGraceMin ?? 5) ? `${lt}'` : ''}</td><td className="num" style={{ color: 'var(--amber)' }}>{er > (config.earlyGraceMin ?? 0) ? `${er}'` : !p.off && !l.out ? 'thiếu giờ ra' : ''}</td></>; })()}<td><b>{faceMark(l, p, config)}</b></td></tr>); })}</tbody></table>
          </div>
          <div style={{ marginTop: 10 }}>
            <label><input type="checkbox" checked={confirmToo} onChange={(e) => setConfirmToo(e.target.checked)} /> Xác nhận luôn vào bảng công theo đề xuất cho người chấm bằng máy (bỏ qua ngày có đơn nghỉ cả ngày đã duyệt; người tự chấm trên app chỉ lưu để đối chiếu)</label><br />
            {confirmToo && <label><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Ghi đè cả những ngày cấp trên đã xác nhận trên app</label>}
          </div>
          <div className="form-actions"><button className="btn primary" disabled={busy || !parsed.logs.length} onClick={run}>{busy ? 'Đang nhập…' : `4. Nhập ${parsed.logs.length} ngày công`}</button></div>
        </>}
        {!parsed && <div className="warn-box">Chọn cột Ngày để đọc dữ liệu.</div>}
      </>}
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginTop: 10 }}>{msg}{!msg.startsWith('Lỗi') && msg.startsWith('Đã nhập') && onReport && <> <button className="btn sm primary" onClick={onReport}>📊 Xem báo cáo đi trễ / về sớm</button></>}</div>}
    </div>
  );
}
