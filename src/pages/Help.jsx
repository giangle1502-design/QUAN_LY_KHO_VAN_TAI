import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { auth } from '../firebase';
import { HELP_FIELDS, cleanGuide, guideTarget, linkParts, saveHelpItems, searchGuides, useHelpGuides } from '../lib/help';
import { HELP_GROUPS } from '../lib/helpGuides';
import { tcodeOf } from '../lib/tcodes';
import { exportSheets, exportTemplate, readFirstSheet } from '../lib/excel';
import { matchQ, norm } from '../lib/utils';
import { usePref } from '../lib/prefs';
import { orderCols, dragHeadProps } from '../lib/colOrder';
import { ColumnPicker } from '../components/FormTools';
import Select from '../components/Select';
import { CloseButton, Empty, ErrorBox, Field, Modal, RowOpen } from '../components/ui';

// ❓ Trợ giúp: người dùng gõ câu hỏi tự do (VD "Tôi mượn khách 500 tấn để giao khách khác rồi trả sau thì làm bước nào?"),
// app tìm hướng dẫn phù hợp nhất trong kho hướng dẫn và hiện từng bước, có nút mở đúng chức năng.
// Quản trị: thẻ "Quản lý hướng dẫn" thêm / sửa / ẩn hướng dẫn, nhập / xuất Excel, tải file mẫu.

const SAMPLES = [
  'Tôi mượn khách hàng 500 tấn để giao cho khách khác và sẽ trả lại sau thì cần làm bước nào?',
  'Xuất hàng đang thế chấp ngân hàng',
  'Chuyển hàng từ PLA sang VAP',
  'Kho hết mã trên DO, đổi mã khác thế nào?',
  'Khách trả lại hàng',
];

export default function Help() {
  const { isAdmin } = useApp();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'quan-ly' && isAdmin ? 'quan-ly' : 'hoi';
  const { loading, guides, custom } = useHelpGuides();
  return (
    <div className="help-page">
      <div className="page-head">
        <h1>❓ Trợ giúp · Hỏi đáp</h1>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {isAdmin && (
            <span className="seg">
              <button type="button" className={tab === 'hoi' ? 'on' : ''} onClick={() => setParams({})}>💬 Hỏi đáp</button>
              <button type="button" className={tab === 'quan-ly' ? 'on' : ''} onClick={() => setParams({ tab: 'quan-ly' })}>🛠 Quản lý hướng dẫn</button>
            </span>
          )}
          <CloseButton />
        </span>
      </div>
      {loading ? <Empty text="Đang tải…" /> : tab === 'quan-ly' ? <Manage guides={guides} custom={custom} /> : <Ask guides={guides} />}
    </div>
  );
}

// ---------------- Hỏi đáp ----------------
function Ask({ guides }) {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [asked, setAsked] = useState(params.get('q') || '');
  const from = params.get('from') || '';
  const inputRef = useRef();
  const results = useMemo(() => searchGuides(guides, asked), [guides, asked]);
  const ask = (text = q) => {
    setQ(text); setAsked(text);
    const p = new URLSearchParams(params); if (text) p.set('q', text); else p.delete('q');
    setParams(p, { replace: true });
  };
  // Hướng dẫn của màn hình người dùng vừa mở (bấm ❓ trên thanh trên cùng)
  const fromPath = from.split('?')[0];
  const here = from ? guides.filter((x) => !x.hidden && x.to && (() => {
    const t = guideTarget(x.to); return t && (t === from || (fromPath !== '/' && t.split('?')[0] === fromPath));
  })()) : [];
  const [best, ...others] = results;
  return (
    <div>
      <div className="card help-ask">
        <label className="help-label" htmlFor="help-q">Bạn cần làm gì? Gõ câu hỏi như đang hỏi đồng nghiệp:</label>
        <div className="help-input">
          <textarea id="help-q" ref={inputRef} rows={2} autoFocus value={q} placeholder="VD: Tôi mượn khách hàng 500 tấn để giao cho khách khác, sau đó trả lại thì làm bước nào?"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
          <button type="button" className="btn primary" onClick={() => ask()}>🔍 Hỏi</button>
          {asked && <button type="button" className="btn ghost" onClick={() => { ask(''); inputRef.current?.focus(); }}>✕</button>}
        </div>
        {!asked && (
          <div className="help-samples">
            <span className="small">Thử hỏi:</span>
            {SAMPLES.map((s) => <button key={s} type="button" className="chip" onClick={() => ask(s)}>{s}</button>)}
          </div>
        )}
      </div>

      {asked && !results.length && (
        <div className="card help-none">
          <b>Chưa có hướng dẫn cho câu hỏi này.</b>
          <p className="small">Thử gõ ngắn hơn, dùng tên chức năng (VD "phiếu xuất", "chuyển kho", "giải chấp"), hoặc xem danh sách hướng dẫn bên dưới.
            Vẫn chưa thấy: nhắn quản trị ở <Link to="/tro-chuyen">💬 Trò chuyện</Link> để được bổ sung hướng dẫn.</p>
        </div>
      )}
      {asked && HELP_AI && <AiAnswer key={asked} question={asked} guides={results.map((r) => r.guide)} />}
      {best && (
        <>
          <div className="small help-tag">{best.sure ? '✅ Câu trả lời phù hợp nhất' : '🤔 Có thể bạn cần (chưa chắc chắn, xem thêm các hướng dẫn bên dưới)'}</div>
          <GuideCard g={best.guide} open />
        </>
      )}
      {others.length > 0 && (
        <>
          <h3 className="help-h">Hướng dẫn liên quan</h3>
          {others.map((r) => <GuideCard key={r.guide.id} g={r.guide} />)}
        </>
      )}
      {!asked && here.length > 0 && (
        <>
          <h3 className="help-h">📍 Hướng dẫn cho màn hình bạn vừa mở</h3>
          {here.map((x) => <GuideCard key={x.id} g={x} />)}
        </>
      )}
      <Browse guides={guides} title={asked ? 'Tất cả hướng dẫn' : '📚 Tất cả hướng dẫn theo nhóm'} closed={!!asked} />
    </div>
  );
}

// 🤖 Trợ lý AI: gửi câu hỏi + các hướng dẫn tìm được lên máy chủ (/api/help-ask), AI ghép thành câu trả lời theo đúng tình huống
// Tạm tắt (LE 16/12/2026: chỉ trả lời theo hướng dẫn đã viết). Bật lại: biến môi trường Vercel VITE_HELP_AI=1 + ANTHROPIC_API_KEY, rồi Redeploy
const HELP_AI = import.meta.env.VITE_HELP_AI === '1';
const AI_FIELDS = ['title', 'summary', 'steps', 'notes', 'to'];
function AiAnswer({ question, guides }) {
  const [st, setSt] = useState({ busy: false, answer: '', error: '' });
  const ask = async () => {
    setSt({ busy: true, answer: '', error: '' });
    try {
      const token = await auth.currentUser.getIdToken();
      const r = await fetch('/api/help-ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ question, guides: guides.slice(0, 6).map((g) => Object.fromEntries(AI_FIELDS.map((k) => [k, g[k] || '']))) }),
      });
      const j = await r.json().catch(() => ({ error: r.status === 404 ? 'Máy chủ chưa có trợ lý AI (chạy trên máy tính / bản cũ).' : `Lỗi ${r.status}` }));
      if (!r.ok) throw new Error(j.error || `Lỗi ${r.status}`);
      setSt({ busy: false, answer: j.answer, error: '' });
    } catch (e) { setSt({ busy: false, answer: '', error: e.message }); }
  };
  const lines = st.answer.split('\n').map((x) => x.trim()).filter(Boolean);
  return (
    <div className="card help-ai">
      {!st.answer && (
        <div className="help-ai-row">
          <span>🤖 Muốn trợ lý AI đọc các hướng dẫn và trả lời đúng tình huống của bạn?</span>
          <button type="button" className="btn sm primary" disabled={st.busy} onClick={ask}>{st.busy ? 'Trợ lý đang soạn…' : '🤖 Hỏi trợ lý AI'}</button>
        </div>
      )}
      {st.error && <div className="error-box" style={{ marginTop: 8 }}>{st.error}</div>}
      {st.answer && (
        <div>
          <div className="help-ai-head"><b>🤖 Trợ lý AI trả lời</b><span className="small"> · dựa trên hướng dẫn trong app, hãy kiểm tra lại trước khi làm</span></div>
          {lines.map((l, i) => {
            const m = l.match(/^(\d+)[.)]\s+(.*)$/);
            if (m) return <div key={i} className="help-ai-step"><span className="help-ai-no">{m[1]}</span><span><Linked text={m[2]} /></span></div>;
            if (/^lưu ý/i.test(l)) return <div key={i} className="help-notes">💡 <Linked text={l} /></div>;
            return <p key={i} className="help-summary"><Linked text={l} /></p>;
          })}
          <button type="button" className="btn sm ghost" onClick={ask} disabled={st.busy}>↻ Hỏi lại</button>
        </div>
      )}
    </div>
  );
}

function Browse({ guides, title, closed }) {
  const [open, setOpen] = useState(!closed);
  const list = guides.filter((x) => !x.hidden);
  const groups = [...HELP_GROUPS, ...new Set(list.map((x) => x.group || 'Khác'))].filter((v, i, a) => a.indexOf(v) === i);
  return (
    <div className="help-browse">
      <h3 className="help-h" role="button" tabIndex={0} onClick={() => setOpen(!open)} style={{ cursor: 'pointer' }}>{open ? '▾' : '▸'} {title} <span className="small">({list.length})</span></h3>
      {open && groups.map((gr) => {
        const items = list.filter((x) => (x.group || 'Khác') === gr);
        if (!items.length) return null;
        return (
          <div key={gr} className="help-group">
            <div className="help-group-title">{gr}</div>
            {items.map((x) => <GuideCard key={x.id} g={x} />)}
          </div>
        );
      })}
    </div>
  );
}

// Chữ có mã lệnh /MÃ → nút mở chức năng
function Linked({ text }) {
  return linkParts(text).map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span>
    : <Link key={i} className="tcode-link" to={p.to} title={`Mở chức năng (mã lệnh /${p.code})`}>/{p.code}</Link>));
}

export function GuideCard({ g, open: open0 = false }) {
  const [open, setOpen] = useState(open0);
  const nav = useNavigate();
  const steps = String(g.steps || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const target = guideTarget(g.to);
  return (
    <div className={'card help-card' + (open ? ' open' : '')}>
      <div className="help-card-head" role="button" tabIndex={0} onClick={() => setOpen(!open)} onKeyDown={(e) => e.key === 'Enter' && setOpen(!open)}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <b>{g.title}</b>
        {g.group && <span className="badge">{g.group}</span>}
      </div>
      {open && (
        <div className="help-card-body">
          {g.summary && <p className="help-summary"><Linked text={g.summary} /></p>}
          {steps.length > 0 && <ol className="help-steps">{steps.map((s, i) => <li key={i}><Linked text={s.replace(/^\d+[.)]\s*/, '')} /></li>)}</ol>}
          {g.notes && <div className="help-notes">💡 <Linked text={g.notes} /></div>}
          {target && (
            <button type="button" className="btn primary sm" onClick={() => nav(target)}>
              ➜ Mở chức năng{tcodeOf(target) ? ` (/${tcodeOf(target)})` : ''}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------- Quản lý hướng dẫn (quản trị) ----------------
const COLS = [
  { key: 'id', label: 'Mã', locked: true },
  { key: 'group', label: 'Nhóm' },
  { key: 'title', label: 'Tiêu đề' },
  { key: 'questions', label: 'Câu hỏi mẫu' },
  { key: 'keywords', label: 'Từ khóa' },
  { key: 'steps', label: 'Số bước' },
  { key: 'to', label: 'Chức năng' },
  { key: 'src', label: 'Nguồn' },
  { key: 'state', label: 'Trạng thái' },
];
// Cột Excel (tiêu đề, khóa, ghi chú hướng dẫn nhập)
const XL = [
  ['Mã', 'id', 'Chữ + số, không dấu, không trùng (VD MUON-KH). BẮT BUỘC. Trùng mã có sẵn = sửa hướng dẫn đó.'],
  ['Nhóm', 'group', `Chữ. Không bắt buộc. Nên dùng: ${HELP_GROUPS.join(', ')} (hoặc nhóm mới).`],
  ['Tiêu đề', 'title', 'Chữ. BẮT BUỘC. VD: Mượn hàng của khách hàng để giao cho khách khác'],
  ['Câu hỏi mẫu', 'questions', 'Chữ, mỗi câu 1 dòng (Alt+Enter xuống dòng). Không bắt buộc nhưng nên có: cách người dùng hay hỏi. VD: Vay hàng của khách rồi trả sau'],
  ['Từ khóa', 'keywords', 'Chữ, cách nhau dấu phẩy: tên gọi khác, mã viết tắt. VD: mượn hàng, vay hàng, POM, TMK'],
  ['Tóm tắt', 'summary', 'Chữ. Không bắt buộc. 1–2 câu trả lời ngắn gọn.'],
  ['Các bước', 'steps', 'Chữ, mỗi bước 1 dòng (Alt+Enter). BẮT BUỘC. Gõ mã lệnh như /PON, /SO để thành nút mở chức năng. VD: Lập PO mới (/PON), Loại PO chọn POM'],
  ['Lưu ý', 'notes', 'Chữ. Không bắt buộc.'],
  ['Chức năng', 'to', 'Mã lệnh (VD /PON) hoặc đường dẫn (VD /don-hang?tab=PO). Không bắt buộc: nút "Mở chức năng".'],
  ['Ẩn', 'hidden', 'Có / Không. Không bắt buộc (mặc định Không). Có = không hiện cho người dùng.'],
];
const yes = (v) => /^(c|co|x|1|true|yes|an)$/.test(norm(v));

function Manage({ guides, custom }) {
  const { email, name } = useApp();
  const [q, setQ] = useState('');
  const [grp, setGrp] = useState('');
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = usePref('help-cols-hidden', ['keywords']);
  const [order, setOrder] = usePref('help-cols-order', []);
  const fileRef = useRef();
  const cols = orderCols(COLS, order).filter((c) => c.locked || !hidden.includes(c.key));
  const keys = orderCols(COLS, order).map((c) => c.key);
  const groups = [...new Set([...HELP_GROUPS, ...guides.map((x) => x.group).filter(Boolean)])];
  const list = guides.filter((x) => (!grp || x.group === grp) && matchQ(q, HELP_FIELDS.map((k) => x[k])));
  const write = async (next, ok) => {
    setBusy(true); setErr(''); setMsg('');
    try { await saveHelpItems(next, { email, name }); setMsg(ok); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const save = (g) => write({ ...custom, [g.id]: cleanGuide(g) }, `Đã lưu hướng dẫn ${g.id}.`);
  const hide = (g, on) => {
    const next = { ...custom };
    if (g.builtin) next[g.id] = on ? { id: g.id, deleted: true } : undefined;
    else next[g.id] = { ...cleanGuide(g), hidden: on };
    if (next[g.id] === undefined) delete next[g.id];
    return write(next, on ? `Đã ẩn ${g.id}.` : `Đã hiện lại ${g.id}.`);
  };
  const restore = (g) => { const next = { ...custom }; delete next[g.id]; return write(next, `Đã khôi phục bản gốc ${g.id}.`); };
  const remove = (g) => {
    if (!window.confirm(`Xóa hẳn hướng dẫn "${g.title}"?`)) return;
    const next = { ...custom }; delete next[g.id]; write(next, `Đã xóa ${g.id}.`);
  };
  const exportAll = () => exportSheets('Huong-dan-tro-giup', {
    'Huong dan': guides.map((g) => Object.fromEntries(XL.map(([h, k]) => [h, k === 'hidden' ? (g.hidden ? 'Có' : '') : g[k] || '']))),
  });
  const template = () => exportTemplate('Mau-huong-dan-tro-giup', XL.map((x) => x[0]), XL.map((x) => x[2]), [
    ['VD-MUON', 'Mượn / trả hàng', 'Mượn hàng của khách hàng để giao cho khách khác', 'Vay hàng của khách rồi trả sau\nMượn khách A giao khách B',
      'mượn hàng, vay hàng, POM', 'Lập PO loại POM, nhập kho, app tự lập SO trả TMK.', 'Lập PO mới (/PON), Loại PO chọn POM\nLập phiếu nhập (/IB)', '', '/PON', ''],
  ]);
  const importExcel = async (file) => {
    setErr(''); setMsg('');
    try {
      const rows = await readFirstSheet(file);
      const head = (rows[0] || []).map((h) => norm(h));
      const col = Object.fromEntries(XL.map(([h, k]) => [k, head.indexOf(norm(h))]));
      if (col.id < 0 || col.title < 0) throw new Error('File thiếu cột "Mã" hoặc "Tiêu đề". Dùng nút 📄 Tải file mẫu.');
      const next = { ...custom };
      const bad = [];
      let n = 0;
      rows.slice(1).forEach((r, i) => {
        const v = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
        const id = v('id').toUpperCase().replace(/\s+/g, '-');
        if (!id && !v('title')) return;
        if (!id || !v('title') || !v('steps')) { bad.push(`Dòng ${i + 2}: thiếu Mã / Tiêu đề / Các bước`); return; }
        const base = guides.find((x) => x.id === id);
        const g = cleanGuide({ ...(base || {}), ...Object.fromEntries(HELP_FIELDS.filter((k) => col[k] >= 0).map((k) => [k, v(k)])), id });
        const hid = col.hidden >= 0 && yes(v('hidden'));
        next[id] = hid && base?.builtin ? { id, deleted: true } : { ...g, ...(hid ? { hidden: true } : {}) };
        n++;
      });
      if (!n) throw new Error(bad.length ? bad.join('\n') : 'File không có dòng dữ liệu.');
      await saveHelpItems(next, { email, name });
      setMsg(`Đã nhập ${n} hướng dẫn.${bad.length ? ` Bỏ qua ${bad.length} dòng lỗi.` : ''}`);
      if (bad.length) setErr(bad.join('\n'));
    } catch (e) { setErr(e.message); }
    if (fileRef.current) fileRef.current.value = '';
  };
  const cell = (g, k) => {
    if (k === 'src') return g.builtin ? (g.edited ? 'Có sẵn · đã sửa' : 'Có sẵn') : 'Tự thêm';
    if (k === 'state') return g.hidden ? <span className="badge">Ẩn</span> : <span className="badge green">Đang dùng</span>;
    if (k === 'steps') return String(g.steps || '').split('\n').filter((s) => s.trim()).length;
    if (k === 'questions') return <span className="help-clip">{String(g.questions || '').split('\n')[0]}</span>;
    if (k === 'to') return g.to ? <span className="mono">{g.to}</span> : '';
    return g[k] || '';
  };
  return (
    <div>
      <p className="hint">Mỗi hướng dẫn là 1 câu trả lời. App so câu hỏi người dùng với Tiêu đề, Câu hỏi mẫu, Từ khóa (không dấu, gần đúng, từ đồng nghĩa).
        Thêm nhiều <b>câu hỏi mẫu</b> và <b>từ khóa</b> theo cách nhân viên hay nói để app trả lời trúng hơn. Hướng dẫn có sẵn sửa được; ↺ để trở về bản gốc.</p>
      <div className="toolbar">
        <button type="button" className="btn primary" onClick={() => setEditing({ id: '', group: grp || '', title: '', questions: '', keywords: '', summary: '', steps: '', notes: '', to: '' })}>+ Thêm hướng dẫn</button>
        <input type="search" placeholder="Tìm: mã, tiêu đề, câu hỏi, từ khóa…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={grp} onChange={(e) => setGrp(e.target.value)} searchable style={{ minWidth: 180 }}>
          <option value="">Tất cả nhóm</option>
          {groups.map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
        <span className="small">{list.length} / {guides.length} hướng dẫn</span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={template}>📄 Tải file mẫu</button>
          <button type="button" className="btn sm" disabled={busy} onClick={() => fileRef.current?.click()}>📥 Nhập Excel</button>
          <button type="button" className="btn sm" onClick={exportAll}>📤 Xuất Excel</button>
          <ColumnPicker cols={COLS} hidden={hidden} setHidden={setHidden} order={order} setOrder={setOrder} />
          <input ref={fileRef} type="file" accept=".xlsx,.xls" hidden onChange={(e) => e.target.files[0] && importExcel(e.target.files[0])} />
        </span>
      </div>
      {msg && <div className="ok-box" style={{ marginBottom: 10 }}>{msg}</div>}
      {err && <div className="error-box" style={{ whiteSpace: 'pre-line' }}>{err}</div>}
      <div className="table-wrap">
        <table className="help-table">
          <thead>
            <tr>
              <th className="stt">STT</th>
              <th className="row-act"></th>
              {cols.map((c) => <th key={c.key} className="col-drag" {...dragHeadProps(c.key, keys, setOrder)}>{c.label}</th>)}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {!list.length && <tr><td colSpan={cols.length + 3}><Empty text="Không có hướng dẫn nào khớp." /></td></tr>}
            {list.map((g, i) => (
              <tr key={g.id} className={g.hidden ? 'muted' : ''}>
                <td className="stt">{i + 1}</td>
                <td className="row-act"><RowOpen onClick={() => setEditing(g)} /></td>
                {cols.map((c) => <td key={c.key} className={c.key === 'title' ? 'help-title' : c.key === 'questions' ? 'help-q' : 'nowrap'}>{cell(g, c.key)}</td>)}
                <td className="nowrap">
                  <button type="button" className="btn sm ghost" disabled={busy} onClick={() => hide(g, !g.hidden)}>{g.hidden ? '👁 Hiện' : '🙈 Ẩn'}</button>
                  {g.builtin && g.edited && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => restore(g)} title="Bỏ bản sửa, dùng lại hướng dẫn gốc">↺ Bản gốc</button>}
                  {!g.builtin && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => remove(g)}>🗑</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <GuideForm g={editing} guides={guides} groups={groups} onClose={() => setEditing(null)}
        onSave={async (g) => { await save(g); setEditing(null); }} />}
    </div>
  );
}

function GuideForm({ g: g0, guides, groups, onClose, onSave }) {
  const isNew = !g0.id;
  const [g, setG] = useState(() => cleanGuide(g0));
  const [extraGroups, setExtraGroups] = useState([]);
  const [err, setErr] = useState('');
  const [tryQ, setTryQ] = useState('');
  const set = (k) => (e) => setG({ ...g, [k]: e.target.value });
  const submit = async () => {
    const id = g.id.trim().toUpperCase().replace(/\s+/g, '-');
    if (!id || !/^[A-Z0-9_-]+$/.test(id)) return setErr('Mã chỉ gồm chữ không dấu, số, "-" hoặc "_".');
    if (isNew && guides.some((x) => x.id === id)) return setErr(`Mã ${id} đã có.`);
    if (!g.title.trim()) return setErr('Nhập Tiêu đề.');
    if (!g.steps.trim()) return setErr('Nhập ít nhất 1 bước.');
    setErr('');
    try { await onSave({ ...g, id }); } catch (e) { setErr(e.message); }
  };
  // Thử hỏi: hướng dẫn đang sửa xếp hạng thứ mấy
  const tryRes = useMemo(() => {
    if (!tryQ.trim()) return null;
    const id = g.id || '__new__';
    const all = [...guides.filter((x) => x.id !== id), { ...g, id }];
    const r = searchGuides(all, tryQ, 50);
    return { rank: r.findIndex((x) => x.guide.id === id) + 1, top: r[0]?.guide };
  }, [tryQ, g, guides]);
  const allGroups = [...new Set([...groups, ...extraGroups, g.group].filter(Boolean))];
  return (
    <Modal title={isNew ? '+ Thêm hướng dẫn' : `✏ Sửa hướng dẫn ${g.id}`} onClose={onClose} wide dirty={JSON.stringify(g) !== JSON.stringify(cleanGuide(g0))}>
      <div className="form-grid">
        <Field label="Mã" required help="VD MUON-KH. Không đổi được sau khi lưu.">
          <input value={g.id} disabled={!isNew} onChange={(e) => setG({ ...g, id: e.target.value.toUpperCase() })} />
        </Field>
        <Field label="Nhóm" help="Gõ tên mới rồi Enter để thêm nhóm.">
          <Select value={g.group} onChange={set('group')} allowNew={(t) => { setExtraGroups([...extraGroups, t]); setG({ ...g, group: t }); }}>
            <option value="">—</option>
            {allGroups.map((x) => <option key={x} value={x}>{x}</option>)}
          </Select>
        </Field>
        <Field label="Tiêu đề" required full><input value={g.title} onChange={set('title')} /></Field>
        <Field label="Câu hỏi mẫu (mỗi câu 1 dòng)" full help="Cách nhân viên hay hỏi. Càng nhiều cách hỏi, app trả lời càng trúng.">
          <textarea rows={3} value={g.questions} onChange={set('questions')} />
        </Field>
        <Field label="Từ khóa (cách nhau dấu phẩy)" full><input value={g.keywords} onChange={set('keywords')} placeholder="mượn hàng, vay hàng, POM…" /></Field>
        <Field label="Tóm tắt" full><textarea rows={2} value={g.summary} onChange={set('summary')} /></Field>
        <Field label="Các bước (mỗi bước 1 dòng)" required full help="Gõ mã lệnh như /PON, /SO, /DO để thành nút mở chức năng.">
          <textarea rows={7} value={g.steps} onChange={set('steps')} />
        </Field>
        <Field label="Lưu ý" full><textarea rows={2} value={g.notes} onChange={set('notes')} /></Field>
        <Field label="Chức năng mở nhanh" help="Mã lệnh (/PON) hoặc đường dẫn (/don-hang?tab=PO).">
          <input value={g.to} onChange={set('to')} placeholder="/PON" />
          {g.to && !guideTarget(g.to) && <small className="error">Không nhận ra mã / đường dẫn này.</small>}
        </Field>
        <Field label="🧪 Thử hỏi" help="Gõ thử 1 câu hỏi để xem hướng dẫn này có được chọn không.">
          <input value={tryQ} onChange={(e) => setTryQ(e.target.value)} placeholder="VD: vay hàng khách rồi trả sau" />
          {tryRes && (tryRes.rank === 1 ? <small className="ok">✅ Hướng dẫn này đứng đầu.</small>
            : <small className="warn">{tryRes.rank ? `Đứng thứ ${tryRes.rank}` : 'Không được chọn'}{tryRes.top ? `; đứng đầu là "${tryRes.top.title}"` : ''}. Thêm câu hỏi mẫu / từ khóa.</small>)}
        </Field>
      </div>
      <h4 style={{ margin: '12px 0 6px' }}>Xem trước</h4>
      <GuideCard key={JSON.stringify(g)} g={g} open />
      <ErrorBox error={err} />
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>Hủy</button>
        <button type="button" className="btn primary" onClick={submit}>💾 Lưu</button>
      </div>
    </Modal>
  );
}
