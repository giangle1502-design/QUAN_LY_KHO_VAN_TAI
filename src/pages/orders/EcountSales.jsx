import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { useShared } from '../../lib/live';
import { usePref } from '../../lib/prefs';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { exportSheets } from '../../lib/excel';
import { fmtDate, fmtDateTime, fmtNum, matchQ } from '../../lib/utils';
import { applyEcountChange, buildEcountSO, changedEcountQuery, convertEcountSale, ECOUNT_COLL, ECOUNT_STATUS, newEcountQuery, retryEcountSale, skipEcountSale } from '../../lib/ecountSales';
import { ColumnPicker, QuickAdd } from '../../components/FormTools';
import { ViewPresets, useTableTools } from '../../components/TableTools';
import { CloseButton, Empty, ErrorBox } from '../../components/ui';

// ============================================================================
// 🤖 Đơn bán từ Ecount (robot): danh sách phiếu bán Ecount robot đã gửi, SO đã tạo, phiếu thiếu dữ liệu,
// cài đặt robot (mã bí mật + file script Tampermonkey). Xem lib/ecountSales.js.
// ============================================================================

const useCats = () => ({
  companies: useCollection('companies').rows, soldto: useCollection('soldto').rows, items: useCollection('items').rows,
  warehouses: useCollection('warehouses').rows, carriers: useCollection('carriers').rows,
});

// Máy quản trị đang mở app: tự chuyển phiếu Ecount mới thành SO (chỉ nạp danh mục khi có phiếu mới)
export function EcountAutoSO() {
  const { isAdmin } = useApp();
  const st = useShared(isAdmin ? 'ecount|new' : '', newEcountQuery);
  const recs = useMemo(() => (st.snap ? st.snap.docs.map((d) => ({ id: d.id, ...d.data() })) : []), [st.snap]);
  // Phiếu Ecount đã gửi bị sửa (robot báo)
  const ch = useShared(isAdmin ? 'ecount|changed' : '', changedEcountQuery);
  const changed = useMemo(() => (ch.snap ? ch.snap.docs.map((d) => ({ id: d.id, ...d.data() })) : []), [ch.snap]);
  return recs.length || changed.length ? <EcountConverter recs={recs} changed={changed} /> : null;
}

function EcountConverter({ recs, changed = [] }) {
  const { email, name } = useApp();
  const cat = useCats();
  const busy = useRef(false);
  const tried = useRef(new Map()); // id → lần thử gần nhất (tránh thử lại liên tục khi lỗi mạng / quyền)
  const ready = cat.companies.length && cat.soldto.length && cat.items.length && cat.warehouses.length;
  useEffect(() => {
    if (!ready || busy.current) return;
    const now = Date.now();
    const todo = recs.filter((r) => now - (tried.current.get(r.id + (r.retryAt || '')) || 0) > 60000);
    const todoCh = changed.filter((r) => now - (tried.current.get(`ch|${r.id}|${r.changedAt || ''}`) || 0) > 60000);
    if (!todo.length && !todoCh.length) return;
    busy.current = true;
    (async () => {
      // Phiếu bị sửa xử lý trước (để phiếu chưa tạo SO dùng bản mới)
      for (const r of todoCh) {
        tried.current.set(`ch|${r.id}|${r.changedAt || ''}`, Date.now());
        try { await applyEcountChange(r, cat, { email, name }); } catch (e) { console.warn('Ecount sửa phiếu', r.id, e); } // eslint-disable-line no-console
      }
      for (const r of todo) {
        if (todoCh.some((c) => c.id === r.id)) continue; // lần sau với dữ liệu mới
        tried.current.set(r.id + (r.retryAt || ''), Date.now());
        try { await convertEcountSale(r, cat, { email, name }); } catch (e) { console.warn('Ecount → SO', r.id, e); } // eslint-disable-line no-console
      }
      busy.current = false;
    })();
  }, [recs, changed, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

const STATUS_TABS = [['', 'Tất cả'], ['new', 'Chờ tạo SO'], ['error', 'Thiếu dữ liệu'], ['done', 'Đã tạo SO'], ['skipped', 'Bỏ qua']];
const sumQty = (r) => (r.lines || []).reduce((s, l) => s + (Number(String(l.qty ?? '').replace(/,/g, '')) || 0), 0);

export default function EcountSales() {
  const { isAdmin, email, name } = useApp();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [tab, setTab] = usePref('ec:tab', '');
  const [q, setQ] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const cat = useCats();
  useEffect(() => onSnapshot(collection(db, ECOUNT_COLL), (s) => { setRows(s.docs.map((d) => ({ id: d.id, ...d.data() }))); setLoading(false); },
    (e) => { setErr(e.message); setLoading(false); }), []);

  const cols = useMemo(() => [
    { key: 'ioDate', label: 'Ngày Ecount', locked: true, render: (r) => `${fmtDate(r.ioDate)}-${r.ioNo || ''}`, sortVal: (r) => `${r.ioDate || ''}-${String(r.ioNo || '').padStart(5, '0')}` },
    { key: 'status', label: 'Tình trạng', sortVal: (r) => ECOUNT_STATUS[r.status]?.label || r.status, render: (r) => <span className={'badge ' + (ECOUNT_STATUS[r.status]?.cls || '')}>{ECOUNT_STATUS[r.status]?.label || r.status}</span> },
    { key: 'soId', label: 'SO hệ thống', render: (r) => (r.soId ? <Link to={`/don-hang?tab=SO&q=${r.soId}`}>{r.soId}</Link> : '') , sortVal: (r) => r.soId || '' },
    { key: 'soNo', label: 'Số SO Ecount' },
    { key: 'slipNo', label: 'Số phiếu giao hàng' },
    { key: 'companyCode', label: 'Công ty', render: (r) => r.companyCode || r.companyName || '' },
    { key: 'whName', label: 'Kho xuất' },
    { key: 'custCode', label: 'Mã khách' },
    { key: 'custName', label: 'Khách hàng' },
    { key: 'items', label: 'Mã hàng', sortVal: (r) => (r.lines || []).map((l) => l.item || l.itemName).join(', ') },
    { key: 'lots', label: 'Batch / Lot', hideDefault: true, sortVal: (r) => (r.lines || []).map((l) => l.lot).filter(Boolean).join(', ') },
    { key: 'qty', label: 'Số lượng', num: true, sortVal: sumQty, render: (r) => fmtNum(sumQty(r), 3) },
    { key: 'carrier', label: 'Đơn vị vận tải' },
    { key: 'plate', label: 'Số xe' },
    { key: 'driver', label: 'Tài xế' },
    { key: 'problems', label: 'Cần xử lý', sortVal: (r) => [...(r.problems || []), ...(r.warnings || [])].join('; '),
      render: (r) => (
        <div className="small">
          {(r.problems || []).map((p) => <div key={p} className="req">• {p}</div>)}
          {(r.warnings || []).map((p) => <div key={p}>• {p}</div>)}
          {r.pendingState === 'warn' && <div className="req">⚠️ Ecount sửa phiếu: {r.warnText}</div>}
          {r.pendingState === 'new' && <div className="req">⏳ Ecount sửa phiếu, đang chờ máy quản trị xử lý</div>}
          {(r.changeLog || []).slice(-3).map((c) => <div key={c.at} className="small">✎ {fmtDateTime(c.at)} Ecount sửa: {c.text} → {c.how}</div>)}
        </div>
      ) },
    { key: 'at', label: 'Robot gửi lúc', hideDefault: true, sortVal: (r) => r.at || '', render: (r) => fmtDateTime(r.at) },
  ], []);
  const [hidden, setHidden] = usePref('ec:hidden', cols.filter((c) => c.hideDefault).map((c) => c.key));
  const [colOrder, setColOrder] = usePref('ec:cols', []);
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hidden.includes(c.key));
  const list = useMemo(() => rows.filter((r) => (!tab || r.status === tab)
    && matchQ(q, r.soId, r.soNo, r.slipNo, r.custCode, r.custName, r.companyCode, r.whName, r.carrier, r.plate, r.driver, ...(r.lines || []).flatMap((l) => [l.item, l.itemName, l.lot]))), [rows, tab, q]);
  const tools = useTableTools('ec', cols, list, { defaultSort: [{ key: 'ioDate', dir: 'desc' }] });
  const view = tools.rows;
  const count = (s) => rows.filter((r) => !s || r.status === s).length;

  const act = async (fn, okText) => {
    setErr(''); setMsg('');
    try { await fn(); if (okText) setMsg(okText); } catch (e) { setErr(e.code === 'permission-denied' ? 'Chỉ quản trị được thao tác.' : e.message); }
  };
  const errorRows = rows.filter((r) => r.status === 'error');
  const exportExcel = () => exportSheets(`Don_ban_Ecount_${new Date().toISOString().slice(0, 10)}`, {
    'Đơn bán Ecount': view.flatMap((r) => (r.lines?.length ? r.lines : [{}]).map((l) => ({
      'Ngày Ecount': r.ioDate || '', 'Số': r.ioNo || '', 'Tình trạng': ECOUNT_STATUS[r.status]?.label || r.status, 'SO hệ thống': r.soId || '',
      'Số SO Ecount': r.soNo || '', 'Số phiếu giao hàng': r.slipNo || '', 'Công ty': r.companyCode || '', 'Kho xuất': r.whName || '',
      'Mã khách': r.custCode || '', 'Khách hàng': r.custName || '', 'Mã hàng': l.item || '', 'Tên hàng': l.itemName || '', 'Batch / Lot': l.lot || '',
      'Số lượng': l.qty ?? '', 'Đơn vị': l.unit || '', 'Đơn vị vận tải': r.carrier || '', 'Số xe': r.plate || '', 'Tài xế': r.driver || '',
      'Cần xử lý': [...(r.problems || []), ...(r.warnings || [])].join('; '),
    }))).concat(view.length ? [] : [{ 'Ngày Ecount': '' }]),
  });

  return (
    <div className="page">
      <div className="page-head">
        <h2>🤖 Đơn bán từ Ecount (robot)</h2>
        <div className="actions">
          {isAdmin && <button type="button" className="btn" onClick={() => setShowSetup(!showSetup)}>⚙ Cài đặt robot</button>}
          <CloseButton to="/don-hang?tab=SO" />
        </div>
      </div>
      <p className="small">
        Robot chạy trong trình duyệt đang đăng nhập Ecount (máy văn phòng), vài phút đọc <b>Danh sách bán hàng</b> một lần, lấy các phiếu có
        Kho xuất <b>PLA - KHO ĐỨC HÒA 1</b> / <b>VAP - KHO ĐỨC HÒA 1</b> gửi về đây. Máy quản trị đang mở app tự tạo SO (mỗi phiếu Ecount 1 SO, không trùng).
        Đơn vị vận tải, số xe, tài xế chỉ là tạm: quản trị sửa lại trên SO. Không điền giá bán.
      </p>
      {isAdmin && showSetup && <RobotSetup />}
      <ErrorBox error={err} />
      {msg && <div className="ok-box">{msg}</div>}
      {isAdmin && errorRows.length > 0 && (
        <div className="warn-box">
          {errorRows.length} phiếu Ecount thiếu dữ liệu (thường là chưa có mã khách / mã hàng trong danh mục). Thêm danh mục bằng nút + ở cột Thao tác, rồi bấm
          {' '}<button type="button" className="btn sm" onClick={() => act(() => Promise.all(errorRows.map((r) => retryEcountSale(r.id, { email, name }))), 'Đã đưa các phiếu thiếu dữ liệu về Chờ tạo SO.')}>↻ Thử lại tất cả</button>
        </div>
      )}
      <div className="filters">
        <div className="seg">
          {STATUS_TABS.map(([k, l]) => <button type="button" key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l} <span className="dp-n">{count(k)}</span></button>)}
        </div>
        <input type="search" placeholder="Tìm số SO, số phiếu, khách, mã hàng, lot, số xe, tài xế…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240, flex: 1 }} />
        <div className="actions">
          {tools.toolbar}
          <ColumnPicker cols={cols.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))} hidden={hidden} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
          <ViewPresets pid="ec" snapshot={() => ({ ...tools.snapshot(), hidden, colOrder, tab })}
            restore={(v) => { tools.restore(v); if (v?.hidden) setHidden(v.hidden); setColOrder(v?.colOrder || []); if (v?.tab != null) setTab(v.tab); }} />
          <button type="button" className="btn sm" onClick={exportExcel}>⬇ Excel</button>
        </div>
      </div>
      {tools.advPanel}
      {tools.popup}
      <div className="table-wrap">
        {!view.length ? <Empty text={loading ? 'Đang tải…' : 'Chưa có phiếu bán Ecount nào khớp điều kiện.'} /> : (
          <table>
            <thead><tr>
              {shown.map((c) => <th key={c.key} className={c.num ? 'num' : undefined} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(c)}>{c.label}{tools.headMark(c)}</th>)}
              {isAdmin && <th>Thao tác</th>}
            </tr></thead>
            <tbody>
              {view.map((r) => (
                <tr key={r.id}>
                  {shown.map((c) => <td key={c.key} className={c.num ? 'num' : undefined}>{c.render ? c.render(r) : c.key === 'items' ? (r.lines || []).map((l) => l.item || l.itemName).join(', ') : c.key === 'lots' ? (r.lines || []).map((l) => l.lot).filter(Boolean).join(', ') : r[c.key] ?? ''}</td>)}
                  {isAdmin && (
                    <td className="nowrap">
                      {r.status === 'error' && <MissingAdds r={r} cat={cat} />}
                      {['error', 'skipped'].includes(r.status) && <button type="button" className="btn sm" onClick={() => act(() => retryEcountSale(r.id, { email, name }, r.status === 'skipped'), `Đã đưa ${r.id} về Chờ tạo SO.`)}>↻ Thử lại</button>}
                      {['error', 'new'].includes(r.status) && <button type="button" className="btn sm ghost" title="Không tạo SO cho phiếu này" onClick={() => act(() => skipEcountSale(r.id, { email, name }))}>Bỏ qua</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// Nút + thêm nhanh khách hàng / mã hàng còn thiếu (điền sẵn mã + tên theo Ecount)
function MissingAdds({ r, cat }) {
  const { problems } = buildEcountSO(r, cat);
  const custMissing = problems.some((p) => p.startsWith('Chưa có khách hàng'));
  const itemsMissing = (r.lines || []).filter((l, i) => problems.some((p) => p.startsWith(`Dòng ${i + 1}: chưa có mã hàng`)));
  return (
    <>
      {custMissing && <span title={`Thêm khách hàng ${r.custCode}`}>KH <QuickAdd catKey="soldto" value={r.custCode} preset={{ code: r.custCode, name: r.custName }} onAdded={() => {}} /></span>}
      {itemsMissing.map((l) => <span key={l.item} title={`Thêm mã hàng ${l.item}`}>{l.item} <QuickAdd catKey="items" value={l.item} preset={{ code: l.item, name: l.itemName }} onAdded={() => {}} /></span>)}
    </>
  );
}

// ⚙ Cài đặt robot: mã bí mật (robotKeys/ecount) + tải script Tampermonkey đã điền sẵn cấu hình + nhịp chạy gần nhất của robot
function RobotSetup() {
  const { email } = useApp();
  const [key, setKey] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => onSnapshot(doc(db, 'robotKeys', 'ecount'), (s) => setKey(s.exists() ? s.data() : {}), (e) => setErr(e.message)), []);
  useEffect(() => onSnapshot(collection(db, 'robotSessions'), (s) => setSessions(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))), () => {}), []);
  const newToken = async () => {
    if (key?.token && !window.confirm('Đổi mã: robot đang chạy sẽ dừng cho tới khi cài lại script mới. Tiếp tục?')) return;
    const a = new Uint8Array(24); crypto.getRandomValues(a);
    const token = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    try { await setDoc(doc(db, 'robotKeys', 'ecount'), { token, createdAt: new Date().toISOString(), createdBy: email }); } catch (e) { setErr(e.message); }
  };
  const script = async () => {
    const tpl = await (await fetch('/ecount-robot.user.js', { cache: 'no-store' })).text();
    const env = import.meta.env;
    return tpl.replace('__API_KEY__', env.VITE_FIREBASE_API_KEY || '').replace('__PROJECT_ID__', env.VITE_FIREBASE_PROJECT_ID || '').replace('__TOKEN__', key.token);
  };
  const download = async () => {
    const blob = new Blob([await script()], { type: 'text/javascript' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ecount-robot.user.js'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const copy = async () => { await navigator.clipboard.writeText(await script()); setCopied('Đã chép script.'); setTimeout(() => setCopied(''), 3000); };
  return (
    <div className="card">
      <h3>⚙ Cài đặt robot Ecount</h3>
      <ErrorBox error={err} />
      <ol className="small">
        <li>Trên máy văn phòng luôn mở Ecount: cài tiện ích <b>Tampermonkey</b> cho Chrome / Edge (Chrome Web Store), bật <b>Cho phép tập lệnh người dùng</b> nếu Chrome hỏi.</li>
        <li>Bấm <b>Tạo mã robot</b> (1 lần), rồi <b>📋 Chép script</b> → Tampermonkey → <b>Tạo tập lệnh mới</b> → xóa hết, dán, Lưu (Ctrl+S).</li>
        <li>Mở Ecount → Kiểm kê I → Bán hàng → <b>Danh sách bán hàng</b> và để nguyên tab đó. Góc dưới phải hiện ô 🤖 Robot kho: robot bấm Tìm kiếm mỗi 5 phút và gửi phiếu kho Đức Hòa về đây.</li>
      </ol>
      <div className="actions">
        <button type="button" className="btn" onClick={newToken}>{key?.token ? '🔑 Đổi mã robot' : '🔑 Tạo mã robot'}</button>
        {key?.token && <button type="button" className="btn primary" onClick={copy}>📋 Chép script</button>}
        {key?.token && <button type="button" className="btn" onClick={download}>⬇ Tải file script</button>}
        {copied && <span className="small">{copied}</span>}
      </div>
      {key?.token && <p className="small">Mã tạo lúc {fmtDateTime(key.createdAt)} bởi {key.createdBy}. Không gửi script cho người ngoài (có mã bí mật).</p>}
      <h4>Robot đang chạy</h4>
      {!sessions.length ? <Empty text="Chưa có robot nào kết nối." /> : (
        <table className="small">
          <thead><tr><th>Máy</th><th>Lần chạy gần nhất</th><th>Số phiếu đọc / gửi mới</th><th>Lỗi</th></tr></thead>
          <tbody>{sessions.map((s) => (
            <tr key={s.id}><td>{s.info?.agent || s.id.slice(0, 8)}</td><td>{fmtDateTime(s.at)}</td><td>{s.info ? `${s.info.seen ?? 0} / ${s.info.sent ?? 0}` : ''}</td><td className="req">{s.info?.error || ''}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}
