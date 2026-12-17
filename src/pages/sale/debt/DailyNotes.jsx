import { useEffect, useMemo, useState } from 'react';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { addDays, confirmDelete, CustomFieldInputs, customValue, db, Empty, ErrorBox, exportSheets, Field, fmtDate, removeDoc, scopedQuery, today, useApp, useQuery } from './shim';
import { autoOf, CopyImageButton, MANUAL, mergeStats, ReportCard, statsSnapshot, useCardRef, usePeriodStats } from './PeriodReport';

// ===== Kỳ báo cáo: tuần (Thứ 2 → Chủ nhật) và tháng =====
const dow = (ymd) => new Date(ymd + 'T00:00:00Z').getUTCDay(); // 0 = CN
export const weekStart = (ymd) => addDays(ymd, -((dow(ymd) + 6) % 7));
const monthFirst = (ymd) => ymd.slice(0, 8) + '01';
const monthLast = (ymd) => {
  const [y, m] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const isoWeekNo = (monday) => {
  const thu = new Date(addDays(monday, 3) + 'T00:00:00Z');
  const jan1 = new Date(Date.UTC(thu.getUTCFullYear(), 0, 1));
  return Math.floor((thu - jan1) / 86400000 / 7) + 1;
};

// Mã kỳ dùng làm khóa lưu (trường "date"). Tháng = ngày 01; tuần = thứ 2 đầu tuần
// (nếu thứ 2 trùng ngày 01 của tháng thì dùng thứ 3 để không đè lên báo cáo tháng).
export function periodOf(type, anyDay) {
  if (type === 'month') {
    const from = monthFirst(anyDay);
    const [y, m] = from.split('-');
    return { type, key: from, from, to: monthLast(from), label: `Tháng ${m}/${y}` };
  }
  const from = weekStart(anyDay);
  const to = addDays(from, 6);
  const key = from.endsWith('-01') ? addDays(from, 1) : from;
  return { type, key, from, to, label: `Tuần ${isoWeekNo(from)} (${fmtDate(from).slice(0, 5)} – ${fmtDate(to)})` };
}

function periodOptions(type) {
  const t = today();
  const list = [];
  if (type === 'month') {
    let d = monthFirst(t);
    for (let i = 0; i < 6; i++) { list.push(periodOf('month', d)); d = monthFirst(addDays(d, -1)); }
  } else {
    let d = weekStart(t);
    for (let i = 0; i < 8; i++) { list.push(periodOf('week', d)); d = addDays(d, -7); }
  }
  return list;
}

// Nhãn kỳ cho một bản ghi (bản ghi cũ theo ngày vẫn hiển thị được)
export const noteLabel = (n) => n.periodLabel || `Ngày ${fmtDate(n.date)}`;
const TYPE_NAME = { week: 'Báo cáo tuần', month: 'Báo cáo tháng' };

export default function DailyNotes() {
  const { isAdmin } = useApp();
  const [tab, setTab] = useState(isAdmin ? 'list' : 'write');
  return (
    <>
      <div className="page-head">
        <h1>📊 Báo cáo tuần / tháng</h1>
        <div className="presets">
          <button className={'chip' + (tab === 'write' ? ' on' : '')} onClick={() => setTab('write')}>Viết báo cáo của tôi</button>
          <button className={'chip' + (tab === 'list' ? ' on' : '')} onClick={() => setTab('list')}>{isAdmin ? 'Báo cáo của nhân viên' : 'Báo cáo đã gửi'}</button>
        </div>
      </div>
      {tab === 'write' ? <WriteNote /> : <NoteList />}
    </>
  );
}

const ALL = 'ALL';
// Nhớ tên các mục sale tự thêm để kỳ sau tự hiện lại
const lastLabels = (who) => { try { return JSON.parse(localStorage.getItem('rep.labels.' + who) || '[]'); } catch { return []; } };
const saveLabels = (who, l) => { try { localStorage.setItem('rep.labels.' + who, JSON.stringify([...new Set(l)])); } catch { /* bỏ qua */ } };
const whoName = (e, staffName) => (e === ALL ? 'Toàn công ty' : staffName(e) || e);

function WriteNote() {
  const { email, isAdmin, profile, config, staffList, staffName } = useApp();
  const fields = config.customFields.dailyNotes || [];
  const [type, setType] = useState('week');
  const options = useMemo(() => periodOptions(type), [type]);
  const [key, setKey] = useState(options[0].key);
  const base = options.find((p) => p.key === key) || options[0];
  // Khoảng ngày tính số liệu: mặc định theo kỳ, sửa được (VD: tuần tính từ thứ 7 tuần trước, hoặc dữ liệu nhập trễ)
  const [rng, setRng] = useState(null);
  const period = { ...base, from: rng?.from || base.from, to: rng?.to || base.to };
  const custom = period.from !== base.from || period.to !== base.to;
  const [who, setWho] = useState(email); // quản trị xem được báo cáo của từng sale hoặc toàn công ty
  const [f, setF] = useState({ summary: '', custom: {}, manual: {}, extraLong: [], newNames: '', extraOrders: [], extras: [] });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  // Sale sửa báo cáo của mình; quản trị sửa được báo cáo của mọi sale (khi dữ liệu sale nhập chưa đúng)
  const mine = who === email || isAdmin;
  const id = `${period.key}_${who}`;
  const card = useCardRef();

  useEffect(() => { setKey(periodOptions(type)[0].key); }, [type]);
  useEffect(() => {
    setMsg(''); setErr(''); setRng(null);
    getDoc(doc(db, 'dailyNotes', id)).then((s) => {
      const d = s.exists() && s.data().period === period.type ? s.data() : {};
      setSaved(!!d.period);
      setRng(d.periodFrom && d.periodTo && (d.periodFrom !== base.from || d.periodTo !== base.to) ? { from: d.periodFrom, to: d.periodTo } : null);
      // báo cáo cũ (3 ô) gộp vào ghi chú
      const old = [d.summary, d.issues && 'Khó khăn / Đề xuất: ' + d.issues, d.plan && 'Kế hoạch kỳ tới: ' + d.plan].filter(Boolean).join('\n');
      setF({ summary: d.note ?? old, custom: d.custom || {}, manual: d.manual || {}, extraLong: d.extraLong || [], newNames: d.newNames || '', extraOrders: d.extraOrders || [],
        extras: d.extras || (d.period ? [] : lastLabels(who).map((label) => ({ label, value: '' }))) });
    }).catch((e) => setErr(e.message));
  }, [id]);

  const auto = usePeriodStats(who === ALL ? '' : who, period);
  const stats = useMemo(() => mergeStats(auto, f.manual, f.extraLong, f.newNames, f.extraOrders), [auto, f.manual, f.extraLong, f.newNames, f.extraOrders]);
  const setO = (i, p) => setF((o) => ({ ...o, extraOrders: o.extraOrders.map((r, j) => (j === i ? { ...r, ...p } : r)) }));
  const setE = (i, p) => setF((o) => ({ ...o, extras: o.extras.map((r, j) => (j === i ? { ...r, ...p } : r)) }));
  // Thông tin thêm hiển thị trên bảng: trường do quản trị thêm (cố định) + mục sale tự thêm
  const extrasView = [...fields.map((x) => ({ label: x.label, value: customValue(x, f.custom?.[x.key]) })), ...f.extras];
  const setM = (k, v) => setF((o) => ({ ...o, manual: { ...o.manual, [k]: v } }));
  const setX = (i, p) => setF((o) => ({ ...o, extraLong: o.extraLong.map((r, j) => (j === i ? { ...r, ...p } : r)) }));
  const unit = type === 'week' ? 'tuần' : 'tháng';
  const title = `${TYPE_NAME[period.type].toUpperCase()} – ${period.label}`;
  const setDate = (k, v) => { if (!v) return; const n = { from: period.from, to: period.to, [k]: v }; if (n.from > n.to) return setErr('Từ ngày phải trước Đến ngày'); setErr(''); setRng(n); };
  const whoLabel = who === ALL ? 'Toàn công ty' : `Sale: ${whoName(who, staffName)}`;

  const save = async (e) => {
    e.preventDefault();
    setErr(''); setMsg('');
    if (auto.loading) return setErr('Đang tải số liệu, đợi vài giây rồi lưu lại');
    try {
      await setDoc(doc(db, 'dailyNotes', id), {
        note: f.summary, summary: f.summary, custom: f.custom, manual: f.manual, extraLong: f.extraLong, newNames: f.newNames, extraOrders: f.extraOrders, extras: f.extras, extrasView, stats: statsSnapshot(stats),
        date: period.key, period: period.type, periodFrom: period.from, periodTo: period.to, periodLabel: period.label,
        submittedDate: today(), ownerEmail: who, ownerName: who === ALL ? 'Toàn công ty' : who === email ? profile.name : staffName(who), updatedAt: serverTimestamp(), updatedBy: email,
      }, { merge: true });
      setSaved(true);
      saveLabels(who, f.extras.map((x) => x.label).filter(Boolean));
      setMsg(`Đã lưu ${TYPE_NAME[period.type].toLowerCase()} – ${period.label}`);
    } catch (e2) { setErr(e2.message); }
  };

  return (
    <>
      <div className="filters">
        <span className="small">Loại báo cáo:</span>
        <div className="presets">
          <button type="button" className={'chip' + (type === 'week' ? ' on' : '')} onClick={() => setType('week')}>Tuần</button>
          <button type="button" className={'chip' + (type === 'month' ? ' on' : '')} onClick={() => setType('month')}>Tháng</button>
        </div>
        <select value={period.key} onChange={(e) => setKey(e.target.value)}>
          {options.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        {isAdmin && (
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value={email}>Của tôi</option>
            <option value={ALL}>Toàn công ty</option>
            {staffList.filter((x) => x.email !== email).map((x) => <option key={x.email} value={x.email}>{x.name || x.email}</option>)}
          </select>
        )}
        <span className="small">Từ ngày</span>
        <input type="date" value={period.from} onChange={(e) => setDate('from', e.target.value)} disabled={!mine} />
        <span className="small">đến</span>
        <input type="date" value={period.to} onChange={(e) => setDate('to', e.target.value)} disabled={!mine} />
        {custom && <button type="button" className="btn sm" onClick={() => setRng(null)} title={`Về ${fmtDate(base.from)} – ${fmtDate(base.to)}`}>↺ Về ngày mặc định</button>}
        {saved && <span className="badge green">Đã nộp – có thể sửa lại</span>}
      </div>
      <ErrorBox error={auto.error} />
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <div ref={card} style={{ display: 'inline-block' }}>
            <ReportCard title={title} who={`${whoLabel} · ${fmtDate(period.from)} – ${fmtDate(period.to)}`} s={stats} note={f.summary} showOwner={who === ALL} staffName={staffName} extras={extrasView} />
          </div>
          <div style={{ marginTop: 8 }}><CopyImageButton target={card} fileName={`BaoCao_${period.key}_${whoName(who, staffName)}`} /></div>
          {auto.loading && <p className="small">Đang tải số liệu…</p>}
        </div>
        <form className="card" onSubmit={save} style={{ flex: '1 1 300px', minWidth: 280 }}>
          <p className="small" style={{ marginTop: 0 }}>Số liệu tự lấy từ Hoạt động, Ghi nhận công nợ, Đơn hàng (đã chốt), Thu tiền trong {unit} ({fmtDate(period.from)} – {fmtDate(period.to)}); nợ quá hạn lấy từ file công nợ theo hóa đơn mới nhất.</p>
          <h3 className="section-title" style={{ marginTop: 0 }}>Số liệu <span className="small">(ô để trống = dùng số tự động; số nào chưa đúng thì gõ số đúng vào ô đó)</span></h3>
          {who !== email && isAdmin && <div className="warn-box" style={{ marginBottom: 8 }}>Đang sửa báo cáo của <b>{whoName(who, staffName)}</b> — bấm Lưu để ghi đè báo cáo của người này.</div>}
          <div className="form-grid">
            {MANUAL.map(([k, l, u]) => {
              const a = autoOf(auto, k);
              const fmt = (x) => (x === '' || x == null ? '' : Number(x).toLocaleString('en-US', { maximumFractionDigits: 3 }));
              const raw = f.manual?.[k] ?? '';
              return (
                <Field key={k} label={`${l} (${u})`}>
                  <input inputMode="decimal" disabled={!mine} value={raw === '' ? '' : (String(raw).endsWith('.') ? fmt(String(raw).slice(0, -1)) + '.' : fmt(raw))}
                    placeholder={mine ? `Tự động: ${fmt(a || 0)} — gõ số để sửa` : `Tự động: ${fmt(a || 0)}`} onChange={(e) => setM(k, e.target.value.replace(/,/g, '').replace(/[^\d.]/g, ''))} />
                </Field>
              );
            })}
            <Field label="Đơn đã chốt nhưng chưa tạo trên app (cộng thêm vào số tự động)" full>
              <div>
                {f.extraOrders.map((r, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                    <input disabled={!mine} placeholder="Tên khách" value={r.name || ''} onChange={(e) => setO(i, { name: e.target.value })} style={{ flex: 2 }} />
                    <input disabled={!mine} inputMode="decimal" placeholder="Số tấn" value={r.tons ?? ''} onChange={(e) => setO(i, { tons: e.target.value.replace(/,/g, '.').replace(/[^\d.]/g, '') })} style={{ width: 90 }} />
                    <label className="nowrap small"><input type="checkbox" disabled={!mine} checked={!!r.isNew} onChange={(e) => setO(i, { isNew: e.target.checked })} /> Khách mới</label>
                    {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extraOrders: o.extraOrders.filter((_, j) => j !== i) }))}>✕</button>}
                  </div>
                ))}
                {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extraOrders: [...o.extraOrders, { name: '', tons: '', isNew: false }] }))}>+ Thêm đơn chốt</button>}
              </div>
            </Field>
            <Field label="Tên khách mới chốt đơn (nếu muốn ghi lại toàn bộ)" full>
              <input disabled={!mine} value={f.newNames} onChange={(e) => setF({ ...f, newNames: e.target.value })} placeholder={(auto.newCust || []).length ? `Tự động: ${auto.newCust.join(', ')}` : 'Ghi tên khách, cách nhau dấu phẩy'} />
            </Field>
            <Field label="Bổ sung khách nợ lâu > 14 ngày (app chưa có)" full>
              <div>
                {f.extraLong.map((r, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <input disabled={!mine} placeholder="Tên khách" value={r.name || ''} onChange={(e) => setX(i, { name: e.target.value })} style={{ flex: 2 }} />
                    <input disabled={!mine} inputMode="numeric" placeholder="Số tiền" value={r.amount ? Number(r.amount).toLocaleString('en-US') : ''} onChange={(e) => setX(i, { amount: e.target.value.replace(/[^\d]/g, '') })} style={{ flex: 1 }} />
                    <input disabled={!mine} inputMode="numeric" placeholder="Số ngày" value={r.days || ''} onChange={(e) => setX(i, { days: e.target.value.replace(/[^\d]/g, '') })} style={{ width: 80 }} />
                    {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extraLong: o.extraLong.filter((_, j) => j !== i) }))}>✕</button>}
                  </div>
                ))}
                {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extraLong: [...o.extraLong, { name: '', amount: '', days: '' }] }))}>+ Thêm khách</button>}
              </div>
            </Field>
            <Field label="Mục thêm của sale (tự đặt tên mục, lần sau tự hiện lại)" full>
              <div>
                {f.extras.map((r, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <input disabled={!mine} placeholder="Tên mục (VD: Số mẫu đã gửi)" value={r.label || ''} onChange={(e) => setE(i, { label: e.target.value })} style={{ flex: 1 }} />
                    <input disabled={!mine} placeholder="Nội dung / số liệu" value={r.value || ''} onChange={(e) => setE(i, { value: e.target.value })} style={{ flex: 1.4 }} />
                    {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extras: o.extras.filter((_, j) => j !== i) }))}>✕</button>}
                  </div>
                ))}
                {mine && <button type="button" className="btn sm" onClick={() => setF((o) => ({ ...o, extras: [...o.extras, { label: '', value: '' }] }))}>+ Thêm mục</button>}
              </div>
            </Field>
            <Field label="Ghi chú từ Sale" full>
              <textarea rows={8} value={f.summary} disabled={!mine} onChange={(e) => setF({ ...f, summary: e.target.value })} placeholder={`Kết quả nổi bật, khó khăn, đề xuất, kế hoạch ${unit} tới…`} />
            </Field>
            <CustomFieldInputs fields={fields} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
          </div>
          {err && <div className="error-box">{err}</div>}
          {msg && <div className="ok-box">{msg}</div>}
          <div className="form-actions">
            {mine ? <button className="btn primary">Lưu {TYPE_NAME[type].toLowerCase()}</button> : <span className="small">Chỉ xem</span>}
          </div>
        </form>
      </div>
    </>
  );
}

function SavedReport({ n }) {
  const { staffName } = useApp();
  const ref = useCardRef();
  const who = n.ownerEmail === ALL ? 'Toàn công ty' : `Sale: ${staffName(n.ownerEmail) || n.ownerName || n.ownerEmail}`;
  return (
    <div style={{ marginTop: 8 }}>
      <div ref={ref} style={{ display: 'inline-block' }}>
        <ReportCard title={`${(TYPE_NAME[n.period] || 'Báo cáo').toUpperCase()} – ${noteLabel(n)}`} who={`${who} · ${fmtDate(n.periodFrom)} – ${fmtDate(n.periodTo)}`} s={n.stats} note={n.note ?? n.summary} showOwner={n.ownerEmail === ALL} staffName={staffName} extras={n.extrasView || []} />
      </div>
      <div style={{ marginTop: 6 }}><CopyImageButton target={ref} fileName={`BaoCao_${n.date}_${staffName(n.ownerEmail) || n.ownerEmail}`} /></div>
    </div>
  );
}

export function summarizeTypes(acts) {
  const m = {};
  acts.forEach((a) => { m[a.type] = (m[a.type] || 0) + 1; });
  return Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(' · ');
}

function NoteList() {
  const { email, isAdmin, config, staffList, staffName } = useApp();
  const fields = config.customFields.dailyNotes || [];
  const [type, setType] = useState('');
  const [staff, setStaff] = useState('');
  const [from, setFrom] = useState(monthFirst(addDays(monthFirst(addDays(monthFirst(today()), -1)), -1)));
  const { data, error } = useQuery(
    () => scopedQuery('dailyNotes', { me: email, isAdmin, staffFilter: staff, from, to: addDays(today(), 7) }),
    [email, isAdmin, staff, from]
  );
  const rows = data
    .filter((n) => !type || n.period === type)
    .sort((a, b) => (b.periodFrom || b.date).localeCompare(a.periodFrom || a.date) || String(staffName(a.ownerEmail) || '').localeCompare(String(staffName(b.ownerEmail) || '')));

  // Nhắc nộp: tuần trước và tháng trước
  const lastWeek = periodOf('week', addDays(weekStart(today()), -7));
  const lastMonth = periodOf('month', addDays(monthFirst(today()), -1));
  const sales = staffList.filter((s) => s.active !== false && s.role !== 'admin' && s.role !== 'accountant');
  const hasNote = (p, e) => data.some((n) => n.ownerEmail === e && n.period === p.type && n.date === p.key);
  const missWeek = from <= lastWeek.key && !staff ? sales.filter((s) => !hasNote(lastWeek, s.email)) : [];
  const missMonth = from <= lastMonth.key && !staff ? sales.filter((s) => !hasNote(lastMonth, s.email)) : [];

  const doExport = () => exportSheets(`BaoCao_Tuan_Thang_${today()}`, {
    'Báo cáo': rows.map((n) => ({
      Loại: TYPE_NAME[n.period] || 'Báo cáo ngày', Kỳ: noteLabel(n), 'Nhân viên': staffName(n.ownerEmail), 'Ngày nộp': fmtDate(n.submittedDate),
      'Khách đã liên hệ': n.stats?.contacts ?? '', 'Lượt liên hệ': n.stats?.contactTimes ?? '', 'Số đơn chốt': n.stats?.orders ?? '', 'Sản lượng chốt (tấn)': n.stats ? +(n.stats.kg / 1000).toFixed(3) : '',
      'Khách mới chốt đơn': n.stats ? (n.stats.newCount ?? (n.stats.newCust || []).length) : '', 'Tên khách mới': (n.stats?.newCust || []).join(', '), 'Đã thu nợ': n.stats?.collected ?? '', 'Đã nhắc nợ (khách)': n.stats?.remindCount ?? '', 'Số tiền đã nhắc nợ': n.stats?.remindAmount ?? '', 'Khách hẹn trả': n.stats?.remindPromise ?? '', 'Tổng số tiền khách còn nợ cần thu': n.stats?.debtTotal ?? '',
      'Quá hạn ≤7 ngày': n.stats?.late?.w1 ?? '', 'Quá hạn 8-14 ngày': n.stats?.late?.w2 ?? '', 'Quá hạn >14 ngày': n.stats?.late?.more ?? '',
      'Khách nợ >14 ngày': (n.stats?.longList || []).map((r) => `${r.name} (${Math.round(r.amount).toLocaleString('en-US')})`).join('; '),
      'Nguồn số thu nợ': n.stats?.collectedSrc || '', 'Thông tin thêm': (n.extrasView || []).filter((x) => x.label && x.value).map((x) => `${x.label}: ${x.value}`).join('; '),
      'Ghi chú từ Sale': n.note ?? n.summary, 'Khó khăn/Đề xuất': n.issues, 'Kế hoạch kỳ tới': n.plan,
      ...Object.fromEntries(fields.map((f) => [f.label, customValue(f, n.custom?.[f.key])])),
    })),
  });

  return (
    <>
      <div className="filters">
        <div className="presets">
          {[['', 'Tất cả'], ['week', 'Báo cáo tuần'], ['month', 'Báo cáo tháng']].map(([k, l]) => (
            <button key={k} className={'chip' + (type === k ? ' on' : '')} onClick={() => setType(k)}>{l}</button>
          ))}
        </div>
        <span>Từ ngày</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value || from)} />
        {isAdmin && (
          <select value={staff} onChange={(e) => setStaff(e.target.value)}>
            <option value="">Tất cả nhân viên</option>
            {staffList.map((s) => <option key={s.email} value={s.email}>{s.name || s.email}</option>)}
          </select>
        )}
        <button className="btn" onClick={doExport}>⬇ Excel</button>
      </div>
      {isAdmin && missWeek.length > 0 && (
        <div className="error-box">Chưa nộp báo cáo {lastWeek.label}: {missWeek.map((s) => s.name || s.email).join(', ')}</div>
      )}
      {isAdmin && missMonth.length > 0 && (
        <div className="error-box">Chưa nộp báo cáo {lastMonth.label}: {missMonth.map((s) => s.name || s.email).join(', ')}</div>
      )}
      <ErrorBox error={error} />
      {rows.length === 0 ? <div className="table-wrap"><Empty /></div> : rows.map((n) => (
        <div key={n.id} className="card" style={{ marginBottom: 10 }}>
          <div className="row-between">
            <b>{n.ownerEmail === ALL ? 'Toàn công ty' : staffName(n.ownerEmail)}</b>
            <span>
              <span className={'badge ' + (n.period === 'month' ? 'green' : n.period === 'week' ? 'blue' : '')}>{noteLabel(n)}</span>
              {n.submittedDate && <span className="small"> · nộp {fmtDate(n.submittedDate)}</span>}
              {isAdmin && (
                <>{' '}<button className="btn sm danger" onClick={() => confirmDelete(`Xóa báo cáo "${noteLabel(n)}" của ${staffName(n.ownerEmail)}?`) && removeDoc('dailyNotes', n.id).catch((e) => alert(e.message))}>Xóa</button></>
              )}
            </span>
          </div>
          {n.stats ? <SavedReport n={n} /> : n.summary && <p><b>Đã làm:</b> {n.summary}</p>}
          {n.issues && <p><b>Khó khăn / Đề xuất:</b> {n.issues}</p>}
          {n.plan && <p><b>Kế hoạch kỳ tới:</b> {n.plan}</p>}
          {fields.map((f) => n.custom?.[f.key] !== undefined && n.custom?.[f.key] !== '' && (
            <p key={f.key}><b>{f.label}:</b> {String(customValue(f, n.custom[f.key]))}</p>
          ))}
        </div>
      ))}
    </>
  );
}
