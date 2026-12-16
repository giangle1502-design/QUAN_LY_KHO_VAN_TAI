import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { exportSheets } from '../lib/excel';
import { showValue } from './Fields';
import { Empty } from './ui';
import Select from '../../../components/Select';

const COND_OPS = [['has', 'chứa'], ['eq', '='], ['ne', '≠'], ['gt', '>'], ['ge', '≥'], ['lt', '<'], ['le', '≤'], ['empty', 'trống'], ['notEmpty', 'không trống']];
const plain = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
// Số hoặc ngày (dd/mm/yyyy, yyyy-mm-dd) → giá trị so sánh được; còn lại null
function cmpVal(v) {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return Number(`${m[3]}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}`);
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return Number(`${m[1]}${m[2]}${m[3]}`);
  const n = Number(t.replace(/,/g, ''));
  return t !== '' && Number.isFinite(n) ? n : null;
}
function condOk(c, r, { op, val }) {
  const raw = c.value ? c.value(r) : '';
  const s = plain(Array.isArray(raw) ? raw.join(', ') : raw);
  const v = plain(val);
  if (op === 'empty') return s === '';
  if (op === 'notEmpty') return s !== '';
  if (op === 'has') return v.split(/\s+/).every((w) => s.includes(w));
  if (op === 'eq') return s === v || (cmpVal(raw) !== null && cmpVal(raw) === cmpVal(val));
  if (op === 'ne') return !(s === v || (cmpVal(raw) !== null && cmpVal(raw) === cmpVal(val)));
  const a = cmpVal(raw); const b = cmpVal(val);
  const [x, y] = a !== null && b !== null ? [a, b] : [s, v];
  return op === 'gt' ? x > y : op === 'ge' ? x >= y : op === 'lt' ? x < y : x <= y;
}

// ===== Bảng dữ liệu cấu hình được =====
// Người dùng chọn cột hiển thị, kéo thả đổi thứ tự cột; lưu cho riêng mình (tự động) hoặc lưu làm mặc định cho mọi người.
// Ưu tiên: cấu hình riêng của người dùng → mặc định công ty → mặc định trong code.
// columns: [{ key, label, render(row), value(row) (cho Excel/sắp xếp), num, nowrap, hidden (ẩn mặc định), sort }]

function useViewDocs() {
  const { email } = useApp();
  const [mine, setMine] = useState({});
  const [company, setCompany] = useState({});
  useEffect(() => {
    if (!email) return undefined;
    const u1 = onSnapshot(doc(db, 'hrUserPrefs', email), (s) => setMine((s.exists() && s.data().views) || {}), () => {});
    const u2 = onSnapshot(doc(db, 'hrSettings', 'views'), (s) => setCompany((s.exists() && s.data().views) || {}), () => {});
    return () => { u1(); u2(); };
  }, [email]);
  return { mine, company };
}

// Cột của trường dữ liệu tùy chỉnh
export const fieldColumns = (cf, empName) => cf.map((f) => ({
  key: 'cf_' + f.key, label: f.label, hidden: f.inList === false, num: ['int', 'number', 'money'].includes(f.type),
  value: (r) => showValue(f, r.custom?.[f.key], empName), render: (r) => showValue(f, r.custom?.[f.key], empName),
}));

export default function DataTable({ id, columns, rows, rowKey = (r) => r.id, rowClass, actions, empty = 'Chưa có dữ liệu', exportName, toolbar, footer }) {
  const { email, can, profile } = useApp();
  const { mine, company } = useViewDocs();
  const saved = mine[id] || company[id] || null;
  const [local, setLocal] = useState(null); // thay đổi chưa đồng bộ
  const view = local || saved;
  const [panel, setPanel] = useState(false);
  const [sort, setSort] = useState(null); // { key, dir }
  // Tìm kiếm nâng cao: nhiều điều kiện kết hợp (VÀ) trên mọi cột của bảng
  const [adv, setAdv] = useState(false);
  const [conds, setConds] = useState([]);
  const [msg, setMsg] = useState('');
  const dragKey = useRef(null);
  const timer = useRef(null);

  const all = columns;
  const order = useMemo(() => {
    const keys = all.map((c) => c.key);
    const o = (view?.order || []).filter((k) => keys.includes(k));
    return [...o, ...keys.filter((k) => !o.includes(k))];
  }, [all, view]);
  const hiddenSet = useMemo(() => new Set(view?.hidden ?? all.filter((c) => c.hidden).map((c) => c.key)), [view, all]);
  // cột mới thêm sau khi người dùng đã lưu → theo mặc định của cột
  const isHidden = (c) => (view?.known && !view.known.includes(c.key) ? !!c.hidden : hiddenSet.has(c.key));
  const visible = order.map((k) => all.find((c) => c.key === k)).filter((c) => c && !isHidden(c));

  const persist = (next) => {
    const v = { order: next.order, hidden: next.hidden, known: all.map((c) => c.key) };
    setLocal(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setDoc(doc(db, 'hrUserPrefs', email), { views: { [id]: v }, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
    }, 600);
  };
  const curHidden = () => all.filter((c) => isHidden(c)).map((c) => c.key);
  const toggle = (k) => { const h = new Set(curHidden()); h.has(k) ? h.delete(k) : h.add(k); persist({ order, hidden: [...h] }); };
  const move = (from, to) => {
    if (!from || from === to) return;
    const o = order.filter((k) => k !== from);
    o.splice(o.indexOf(to) < 0 ? o.length : o.indexOf(to), 0, from);
    persist({ order: o, hidden: curHidden() });
  };
  const saveDefault = async () => {
    try {
      await setDoc(doc(db, 'hrSettings', 'views'), { views: { [id]: { order, hidden: curHidden(), known: all.map((c) => c.key) } }, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });
      setMsg('Đã lưu làm mặc định cho mọi người (ai chưa tự chỉnh sẽ thấy cách sắp xếp này).');
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const resetMine = async () => {
    setLocal(null);
    await setDoc(doc(db, 'hrUserPrefs', email), { views: { [id]: null } }, { merge: true }).catch(() => {});
    setMsg('Đã về mặc định.');
  };

  const filtered = useMemo(() => {
    const act = conds.filter((x) => x.key && (['empty', 'notEmpty'].includes(x.op) || String(x.val ?? '').trim() !== ''));
    if (!act.length) return rows;
    return rows.filter((r) => act.every((x) => {
      const c = all.find((y) => y.key === x.key);
      return c ? condOk(c, r, x) : true;
    }));
  }, [rows, conds, all]);
  const nCond = conds.filter((x) => x.key && (['empty', 'notEmpty'].includes(x.op) || String(x.val ?? '').trim() !== '')).length;

  const sorted = useMemo(() => {
    const rows = filtered;
    if (!sort) return rows;
    const c = all.find((x) => x.key === sort.key);
    if (!c) return rows;
    const val = (r) => (c.sort ? c.sort(r) : c.value ? c.value(r) : '');
    return [...rows].sort((a, b) => {
      const x = val(a); const y = val(b);
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'vi', { numeric: true });
      return sort.dir === 'asc' ? r : -r;
    });
  }, [filtered, sort, all]);

  const doExport = () => exportSheets(exportName || id, {
    'Dữ liệu': sorted.map((r) => Object.fromEntries(visible.map((c) => [c.label, c.value ? c.value(r) : '']))),
  });

  return (
    <div className="dt">
      <div className="dt-bar">
        {toolbar}
        <span className="dt-spacer" />
        <button className={'btn sm' + (adv || nCond ? ' primary' : '')} onClick={() => { setAdv(!adv); if (!conds.length) setConds([{ key: '', op: 'has', val: '' }]); }} title="Lọc theo nhiều điều kiện kết hợp">🔍 Tìm kiếm nâng cao{nCond ? ` (${nCond})` : ''}</button>
        <button className={'btn sm' + (panel ? ' primary' : '')} onClick={() => setPanel(!panel)} title="Chọn cột hiển thị, kéo để đổi thứ tự">⚙ Cột ({visible.length}/{all.length})</button>
        {exportName && <button className="btn sm" onClick={doExport} title="Xuất đúng các cột đang hiển thị">⬇ Excel</button>}
      </div>
      {adv && (
        <div className="dt-panel">
          <div className="small">Lọc theo nhiều điều kiện cùng lúc (dòng phải thỏa <b>tất cả</b> điều kiện).{nCond ? ` Đang lọc: ${filtered.length}/${rows.length} dòng.` : ''}</div>
          {conds.map((x, i) => {
            const set = (k, v) => setConds(conds.map((y, j) => (j === i ? { ...y, [k]: v } : y)));
            return (
              <div key={i} className="dt-cond">
                <Select value={x.key} onChange={(e) => set('key', e.target.value)} searchable>
                  <option value="">-- Chọn cột --</option>
                  {all.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
                <Select value={x.op} onChange={(e) => set('op', e.target.value)}>
                  {COND_OPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
                {!['empty', 'notEmpty'].includes(x.op) && <input value={x.val} onChange={(e) => set('val', e.target.value)} placeholder="Giá trị (ngày: dd/mm/yyyy)" />}
                <button className="btn sm" onClick={() => setConds(conds.filter((_, j) => j !== i))} title="Bỏ điều kiện">✕</button>
              </div>
            );
          })}
          <div className="actions">
            <button className="btn sm" onClick={() => setConds([...conds, { key: '', op: 'has', val: '' }])}>+ Thêm điều kiện</button>
            <button className="btn sm" onClick={() => setConds([])}>↺ Xóa điều kiện</button>
            <button className="btn sm" onClick={() => setAdv(false)}>Đóng</button>
          </div>
        </div>
      )}
      {panel && (
        <div className="dt-panel">
          <div className="small">Tích để hiện / ẩn cột. <b>Kéo thả</b> các ô bên dưới (hoặc kéo tiêu đề cột trong bảng) để đổi thứ tự. Thay đổi tự lưu cho riêng bạn.</div>
          <div className="dt-cols">
            {order.map((k) => {
              const c = all.find((x) => x.key === k); if (!c) return null;
              return (
                <label key={k} className={'dt-col' + (isHidden(c) ? '' : ' on')} draggable
                  onDragStart={() => { dragKey.current = k; }} onDragOver={(e) => e.preventDefault()} onDrop={() => move(dragKey.current, k)}>
                  <span className="grip">⋮⋮</span><input type="checkbox" checked={!isHidden(c)} onChange={() => toggle(k)} />{c.label}
                </label>
              );
            })}
          </div>
          <div className="actions">
            <button className="btn sm" onClick={resetMine}>↺ Về mặc định</button>
            {can('tableDefaults') && <button className="btn sm primary" onClick={saveDefault}>💾 Lưu làm mặc định cho mọi người</button>}
            <button className="btn sm" onClick={() => setPanel(false)}>Đóng</button>
          </div>
          {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'}>{msg}</div>}
        </div>
      )}
      <div className="table-wrap">
        {sorted.length === 0 ? <Empty text={empty} /> : (
          <table>
            <thead><tr>
              {visible.map((c) => (
                <th key={c.key} className={(c.num ? 'num ' : '') + 'dt-th'} draggable
                  onDragStart={() => { dragKey.current = c.key; }} onDragOver={(e) => e.preventDefault()} onDrop={() => move(dragKey.current, c.key)}
                  onClick={() => setSort(sort?.key === c.key ? (sort.dir === 'asc' ? { key: c.key, dir: 'desc' } : null) : { key: c.key, dir: 'asc' })}
                  title="Bấm để sắp xếp · kéo để đổi vị trí">
                  {c.label}{sort?.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
              {actions && <th className="dt-act"></th>}
            </tr></thead>
            <tbody>{sorted.map((r) => (
              <tr key={rowKey(r)} className={rowClass ? rowClass(r) : ''}>
                {visible.map((c) => <td key={c.key} className={(c.num ? 'num ' : '') + (c.nowrap ? 'nowrap' : '')}>{c.render ? c.render(r) : c.value ? c.value(r) : ''}</td>)}
                {actions && <td className="nowrap dt-act">{actions(r)}</td>}
              </tr>
            ))}</tbody>
            {footer && <tfoot>{footer(visible)}</tfoot>}
          </table>
        )}
      </div>
    </div>
  );
}
