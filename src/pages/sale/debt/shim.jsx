import { useEffect, useMemo, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc, addDoc, where } from 'firebase/firestore';
import { db } from '../../../firebase';
import { useApp as useWhApp } from '../../../context/AppContext';
import { useCollection } from '../../../lib/hooks';
import { usePref } from '../../../lib/prefs';
import { customerSales, isSaleUser } from '../../../lib/plasticSales';
import { exportSheets, exportTemplate } from '../../../lib/excel';
import { usePartnerRows } from '../../Partners';
import { Empty, ErrorBox, Field, Modal } from '../../../components/ui';

// ============================================================================
// Lớp nối để chạy các màn hình Công nợ chép nguyên từ app Sale control trong app kho:
//  • Người dùng = users của app kho (sale = vai trò Kinh doanh / "Cũng là Sale"); kế toán = vai trò Kế toán (ke_toan).
//  • Xem tất cả công nợ: quản trị, kế toán, sale quản lý (Kinh doanh xem đơn của mọi sale). Sale thường chỉ thấy khách của mình.
//  • Nhập file công nợ MISA: quản trị và kế toán.
//  • Khách hàng = danh mục Khách hàng / NCC của app kho (mã khách = mã đối tác), sale phụ trách = sale gán trên khách.
// ============================================================================

export { db, Empty, ErrorBox, Field, Modal, exportSheets, exportTemplate };

export const toYmdVN = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
export const today = () => toYmdVN();
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).split('-');
  return d ? `${d}/${m}/${y}` : ymd;
}
export const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
export const fmtMoney = (v) => Math.round(num(v)).toLocaleString('en-US');
export const fmtNum = (v, digits = 2) => num(v).toLocaleString('en-US', { maximumFractionDigits: digits });
export function norm(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const dow = (ymd) => new Date(ymd + 'T00:00:00Z').getUTCDay();
export const weekStart = (ymd) => addDays(ymd, -((dow(ymd) + 6) % 7));

// Quyền + danh sách nhân viên theo kiểu app Sale control
export function useApp() {
  const app = useWhApp();
  const { email, role, isAdmin: realAdmin, salesOnly, userDoc } = app;
  const users = useCollection('users').rows;
  return useMemo(() => {
    const isAccountant = role === 'ke_toan';
    const saleManager = role === 'kinh_doanh' && !salesOnly;
    const staffList = users.filter((u) => u.active !== false && (isSaleUser(u) || u.role === 'ke_toan' || u.role === 'admin'))
      .map((u) => ({ email: u._id, name: u.name || u._id, role: isSaleUser(u) ? 'sale' : u.role === 'ke_toan' ? 'accountant' : u.role, active: u.active }));
    const names = new Map(users.map((u) => [u._id, u.name || u._id]));
    return {
      email,
      // "isAdmin" trong mã Sale control = được xem công nợ của mọi sale
      isAdmin: realAdmin || saleManager,
      realAdmin,
      isAccountant,
      canImport: realAdmin || isAccountant,
      staffList: staffList.filter((s) => s.role === 'sale' || s.role === 'accountant'),
      staffName: (e) => (e ? names.get(String(e).toLowerCase()) || e : ''),
      profile: { email, name: userDoc?.name || app.name || email },
      config: { customFields: {} },
    };
  }, [email, role, realAdmin, salesOnly, userDoc, users, app.name]);
}

// Nghe realtime 1 truy vấn Firestore (như app Sale control)
export function useQuery(makeQuery, deps) {
  const [st, setSt] = useState({ data: [], loading: true, error: null });
  useEffect(() => {
    const q = makeQuery();
    if (!q) { setSt({ data: [], loading: false, error: null }); return undefined; }
    setSt((s) => ({ ...s, loading: true }));
    return onSnapshot(q, (snap) => {
      let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const f = q.__clientFilter;
      if (f) rows = rows.filter((r) => r[f.dateField] && (!f.from || r[f.dateField] >= f.from) && (!f.to || r[f.dateField] <= f.to))
        .sort((a, b) => String(b[f.dateField]).localeCompare(String(a[f.dateField])));
      setSt({ data: rows, loading: false, error: null });
    }, (err) => { console.error(err); setSt({ data: [], loading: false, error: err.message }); });
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}

// Truy vấn theo quyền: sale chỉ dữ liệu của mình (ownerEmail); người xem tất cả lọc theo 1 sale hoặc theo ngày
export function scopedQuery(coll, { me, isAdmin, staffFilter, from, to, dateField = 'date', order = true }) {
  const owner = isAdmin ? staffFilter : me;
  let q;
  if (owner) q = query(collection(db, coll), where('ownerEmail', '==', owner));
  else {
    const conds = [];
    if (from) conds.push(where(dateField, '>=', from));
    if (to) conds.push(where(dateField, '<=', to));
    if (order && (from || to)) conds.push(orderBy(dateField, 'desc'));
    q = query(collection(db, coll), ...conds);
  }
  q.__clientFilter = owner && (from || to) ? { dateField, from, to } : null;
  return q;
}

export async function saveDoc(coll, id, data, profile) {
  const payload = { ...data, updatedAt: serverTimestamp(), updatedBy: profile.email };
  if (id) { await updateDoc(doc(db, coll, id), payload); return id; }
  const ref = await addDoc(collection(db, coll), { ownerEmail: profile.email, ownerName: profile.name, ...payload, createdAt: serverTimestamp(), createdBy: profile.email });
  return ref.id;
}
export const removeDoc = (coll, id) => deleteDoc(doc(db, coll, id));

// Khách hàng = danh mục Khách hàng / NCC của app kho. id = mã khách; ownerEmail = sale phụ trách (chỉ khi khách có đúng 1 sale)
export function useCustomers() {
  const { rows, loading, error } = usePartnerRows();
  const data = useMemo(() => rows.filter((r) => r.isCustomer).map((r) => {
    const sales = [...new Set(customerSales(r._soldto || {}))];
    return { id: r.code, code: r.code, name: r.name || r.code, taxCode: r.taxCode || '', ownerEmail: sales.length === 1 ? sales[0] : '', sales };
  }), [rows]);
  return { data, loading, error };
}

// Chọn khách hàng có ô tìm (tìm theo mã / tên / MST), danh sách lớn chỉ hiện 50 dòng khớp
export function CustomerPicker({ value, onChange, required }) {
  const { data } = useCustomers();
  const [q, setQ] = useState('');
  const k = norm(q);
  const list = useMemo(() => (k ? data.filter((c) => norm(`${c.code} ${c.name} ${c.taxCode}`).includes(k)) : data).slice(0, 50), [data, k]);
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      <input placeholder="🔍 Tìm mã / tên / MST" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 170 }} />
      <select value={value.customerId || ''} required={required} style={{ flex: 1 }}
        onChange={(e) => { const c = data.find((x) => x.id === e.target.value); onChange({ customerId: c?.id || '', customerCode: c?.code || '', customerName: c?.name || '' }); }}>
        <option value="">-- Chọn khách hàng --</option>
        {value.customerId && !list.some((c) => c.id === value.customerId) && <option value={value.customerId}>{value.customerId} – {value.customerName}</option>}
        {list.map((c) => <option key={c.id} value={c.id}>{c.code} – {c.name}</option>)}
      </select>
    </div>
  );
}

export function Stat({ label, value, sub, tone, onClick, active }) {
  return (
    <div className={'stat ' + (tone || '')} onClick={onClick}
      style={onClick ? { cursor: 'pointer', outline: active ? '2px solid var(--primary)' : 'none' } : undefined}
      title={onClick ? 'Bấm để lọc danh sách' : undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
export const confirmDelete = (msg = 'Xóa bản ghi này?') => window.confirm(msg);

// Khoảng ngày nhanh
const mStart = (ymd) => ymd.slice(0, 8) + '01';
export const RANGE_PRESETS = [
  ['Hôm nay', () => [today(), today()]],
  ['7 ngày', () => [addDays(today(), -6), today()]],
  ['Tuần này', () => [weekStart(today()), today()]],
  ['Tháng này', () => [mStart(today()), today()]],
  ['Tháng trước', () => { const e = addDays(mStart(today()), -1); return [mStart(e), e]; }],
  ['30 ngày', () => [addDays(today(), -29), today()]],
];
export function useRange(initial = 'Tháng này') {
  const p = (RANGE_PRESETS.find((x) => x[0] === initial) || RANGE_PRESETS[3])[1]();
  const [range, setRange] = useState({ from: p[0], to: p[1] });
  return [range, setRange];
}
export function FilterBar({ range, setRange, staff, setStaff, children }) {
  const { isAdmin } = useApp();
  return (
    <div className="filters">
      <div className="presets">
        {RANGE_PRESETS.map(([label, fn]) => {
          const [f, t] = fn();
          return <button key={label} className={'chip' + (range.from === f && range.to === t ? ' on' : '')} onClick={() => setRange({ from: f, to: t })}>{label}</button>;
        })}
      </div>
      <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
      <span>→</span>
      <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
      {isAdmin && setStaff && <SaleSelect value={staff} onChange={setStaff} />}
      {children}
    </div>
  );
}
// Ô chọn sale có tìm nhanh
export function SaleSelect({ value, onChange, all = 'Tất cả nhân viên sale' }) {
  const { staffList } = useApp();
  const [q, setQ] = useState('');
  const list = staffList.filter((s) => s.role === 'sale' && (!q || norm(s.name + ' ' + s.email).includes(norm(q))));
  return (
    <span className="nowrap" style={{ display: 'inline-flex', gap: 4 }}>
      <input placeholder="🔍 Sale" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 90 }} />
      <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{all}</option>
        {list.map((s) => <option key={s.email} value={s.email}>{s.name || s.email}</option>)}
      </select>
    </span>
  );
}

// Trường tự thêm (chưa dùng trong app kho: giữ để mã Sale control chạy nguyên)
export function CustomFieldInputs() { return null; }
export const customValue = (f, v) => (v == null ? '' : String(v));

// ============================================================================
// Bảng báo cáo dùng chung (như app Sale control): chọn cột hiện/ẩn, kéo thả đổi thứ tự (lưu theo từng người dùng),
// tìm kiếm nâng cao nhiều điều kiện (và / hoặc), xuất Excel đúng cột đang hiện.
// Cột: { k, l, v: (row) => giá trị, render?, num?, cls?, hide? (ẩn mặc định) }
// ============================================================================
const OPS = [['has', 'chứa'], ['not', 'không chứa'], ['eq', '='], ['ne', '≠'], ['ge', '≥'], ['le', '≤'], ['empty', 'trống'], ['filled', 'có dữ liệu']];
function test(val, op, q) {
  const s = val == null ? '' : String(val);
  if (op === 'empty') return !s.trim();
  if (op === 'filled') return !!s.trim();
  const isNum = typeof val === 'number' && q !== '' && !isNaN(Number(String(q).replace(/,/g, '')));
  const a = isNum ? val : norm(s); const b = isNum ? Number(String(q).replace(/,/g, '')) : norm(q);
  if (op === 'has') return String(a).includes(String(b));
  if (op === 'not') return !String(a).includes(String(b));
  if (op === 'eq') return a === b;
  if (op === 'ne') return a !== b;
  if (op === 'ge') return a >= b;
  if (op === 'le') return a <= b;
  return true;
}

export function ColumnTable({ id, columns, rows, exportName, empty, rowKey, actions, noExport, foot, rowStyle, toolbar, defaultHidden = [], extraButtons }) {
  const hidden0 = [...defaultHidden, ...columns.filter((c) => c.hide).map((c) => c.k)];
  const [order0, setOrder] = usePref(`rpOrder:debt.${id}`, []);
  const [hidden, setHidden] = usePref(`rpHidden:debt.${id}`, hidden0);
  const [pick, setPick] = useState(false);
  const [adv, setAdv] = useState(false);
  const [conds, setConds] = useState([]);
  const [logic, setLogic] = useState('and');
  const [drag, setDrag] = useState(null);
  const all = columns.map((c) => c.k);
  const order = [...(order0 || []).filter((k) => all.includes(k)), ...all.filter((k) => !(order0 || []).includes(k))];
  const shown = order.filter((k) => !(hidden || []).includes(k)).map((k) => columns.find((c) => c.k === k));
  const active = conds.filter((c) => c.k && (['empty', 'filled'].includes(c.op) || String(c.q).trim() !== ''));
  const list = useMemo(() => (active.length ? rows.filter((r) => {
    const hit = (c) => test(columns.find((x) => x.k === c.k)?.v(r), c.op, c.q);
    return logic === 'or' ? active.some(hit) : active.every(hit);
  }) : rows), [rows, active, logic, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const doExport = () => exportSheets(exportName || id, { 'Báo cáo': list.map((r) => Object.fromEntries(shown.map((c) => [c.l, c.v(r) ?? '']))) });
  const move = (from, to) => { if (from === to) return; const o = order.filter((k) => k !== from); o.splice(o.indexOf(to) + (order.indexOf(from) < order.indexOf(to) ? 1 : 0), 0, from); setOrder(o); };
  const cell = (c, r) => (c.render ? c.render(r) : c.num ? num(c.v(r)).toLocaleString('en-US') : c.v(r));
  return (
    <>
      <div className="filters" style={{ marginBottom: 8 }}>
        <button className="btn sm" onClick={() => setPick(true)} title="Chọn cột hiện / ẩn, kéo thả đổi thứ tự (lưu theo tài khoản của bạn)">☰ Chọn / sắp xếp cột</button>
        <button className={'btn sm' + (adv ? ' primary' : '')} onClick={() => { setAdv(!adv); if (!conds.length) setConds([{ k: shown[0]?.k || '', op: 'has', q: '' }]); }}>
          🔎 Tìm kiếm nâng cao{active.length ? ` (${active.length})` : ''}
        </button>
        {!noExport && <button className="btn sm" onClick={doExport} disabled={!list.length}>⬇ Excel</button>}
        {extraButtons && extraButtons(list, shown)}
        <span className="small">{list.length.toLocaleString('en-US')} dòng</span>
        {toolbar}
      </div>
      {adv && (
        <div className="card" style={{ marginBottom: 8, padding: 10 }}>
          <div className="filters" style={{ marginBottom: 6 }}>
            <b>Tìm kiếm nâng cao</b>
            <label className="nowrap"><input type="radio" checked={logic === 'and'} onChange={() => setLogic('and')} /> Thỏa tất cả điều kiện</label>
            <label className="nowrap"><input type="radio" checked={logic === 'or'} onChange={() => setLogic('or')} /> Thỏa 1 trong các điều kiện</label>
          </div>
          {conds.map((c, i) => {
            const set = (p) => setConds(conds.map((x, j) => (j === i ? { ...x, ...p } : x)));
            return (
              <div key={i} className="filters" style={{ marginBottom: 6 }}>
                <span className="small" style={{ width: 40 }}>{i ? (logic === 'or' ? 'hoặc' : 'và') : 'Lọc:'}</span>
                <select value={c.k} onChange={(e) => set({ k: e.target.value })}>{columns.map((x) => <option key={x.k} value={x.k}>{x.l}</option>)}</select>
                <select value={c.op} onChange={(e) => set({ op: e.target.value })}>{OPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {!['empty', 'filled'].includes(c.op) && <input value={c.q} onChange={(e) => set({ q: e.target.value })} placeholder="giá trị" />}
                <button className="btn sm" onClick={() => setConds(conds.filter((_, j) => j !== i))}>✕</button>
              </div>
            );
          })}
          <button className="btn sm" onClick={() => setConds([...conds, { k: shown[0]?.k || '', op: 'has', q: '' }])}>＋ Thêm điều kiện</button>{' '}
          <button className="btn sm" onClick={() => setConds([])}>Xóa lọc</button>
        </div>
      )}
      {!list.length ? <Empty text={empty} /> : (
        <div className="table-wrap">
          <table className="ct-grid">
            <thead><tr>{shown.map((c) => (
              <th key={c.k} className={c.num ? 'num' : ''} draggable onDragStart={() => setDrag(c.k)} onDragOver={(e) => e.preventDefault()}
                onDrop={() => { if (drag) move(drag, c.k); setDrag(null); }} style={{ cursor: 'grab' }} title="Kéo thả để đổi thứ tự cột">{c.l}</th>
            ))}{actions && <th />}</tr></thead>
            <tbody>{list.map((r, i) => (
              <tr key={rowKey ? rowKey(r) : r.id || i} style={rowStyle ? rowStyle(r) : undefined}>
                {shown.map((c) => <td key={c.k} className={(c.num ? 'num ' : '') + (c.cls || '')}>{cell(c, r)}</td>)}
                {actions && <td className="nowrap">{actions(r)}</td>}
              </tr>
            ))}</tbody>
            {foot && <tfoot><tr>{shown.map((c) => <td key={c.k} className={c.num ? 'num' : ''}>{foot(c, list)}</td>)}{actions && <td />}</tr></tfoot>}
          </table>
        </div>
      )}
      {pick && (
        <Modal title="Chọn cột hiển thị và thứ tự" onClose={() => setPick(false)}>
          <p className="small">Tích để hiện / bỏ tích để ẩn. Kéo thả từng dòng để đổi thứ tự. Lưu theo tài khoản của bạn.</p>
          {order.map((k) => {
            const c = columns.find((x) => x.k === k);
            return (
              <div key={k} draggable onDragStart={() => setDrag(k)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag) move(drag, k); setDrag(null); }}
                style={{ padding: '4px 6px', border: '1px solid var(--line)', borderRadius: 6, marginBottom: 4, cursor: 'grab', background: '#fff' }}>
                ⋮⋮ <label><input type="checkbox" checked={!(hidden || []).includes(k)} onChange={(e) => setHidden(e.target.checked ? hidden.filter((x) => x !== k) : [...hidden, k])} /> {c.l}</label>
              </div>
            );
          })}
          <div className="form-actions">
            <button className="btn" onClick={() => { setOrder([]); setHidden(hidden0); }}>Về mặc định</button>
            <button className="btn primary" onClick={() => setPick(false)}>Xong</button>
          </div>
        </Modal>
      )}
    </>
  );
}

// Đọc realtime tài liệu cấu hình công nợ (collection debtSettings, thay cho settings/<id> của app Sale control)
export const settingsRef = (id) => doc(db, 'debtSettings', id);
export function useSetting(id, empty = null) {
  const [v, setV] = useState(null);
  useEffect(() => onSnapshot(settingsRef(id), (s) => setV(s.exists() ? s.data() : empty), () => setV(empty)), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
}
export { setDoc };
