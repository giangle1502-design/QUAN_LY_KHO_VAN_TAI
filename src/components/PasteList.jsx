import { useMemo, useState } from 'react';
import { norm } from '../lib/utils';
import { Modal } from './ui';

// ============================================================================
// Chọn nhiều kiểu SAP (Multiple selection): dán 1 cột mã (khách hàng, mã hàng, số đơn…) copy từ Excel
// để lọc theo cả danh sách, có chế độ Loại trừ (lấy mọi giá trị trừ danh sách dán).
// - parseList: tách theo xuống dòng, Tab, dấu phẩy, chấm phẩy; bỏ khoảng trắng 2 đầu, bỏ ô trống, bỏ trùng.
// - PastePanel: khung dán đặt ngay trong ô lọc (MultiPick, menu cột kiểu Excel).
// - PasteListModal: hộp thoại dán (ô tìm kiếm nâng cao dạng chữ).
// - PasteField: ô chữ có nút 📋 + nhận dán nhiều dòng → giá trị { list, ex }.
// known: [{ value, label?, alt?: [] }] các giá trị có thật để báo mã nào không khớp (không truyền = không kiểm).
// ============================================================================

export function parseList(text) {
  const seen = new Set();
  const out = [];
  String(text || '').split(/[\r\n\t,;]+/).forEach((s) => {
    const v = s.trim();
    const k = norm(v);
    if (v && !seen.has(k)) { seen.add(k); out.push(v); }
  });
  return out;
}

// Dán có nhiều giá trị (nhiều dòng / nhiều ô) → nên mở khung dán thay vì dán vào ô tìm
export const isMultiPaste = (text) => parseList(text).length > 1;

// Khớp danh sách dán với các giá trị có thật (không phân biệt hoa thường, có dấu / không dấu)
export function matchList(list, known) {
  if (!known) return { matched: list, missing: [] };
  // 1 chữ có thể khớp nhiều giá trị (VD mã vị trí A01 có ở nhiều kho) → lấy hết
  const idx = new Map();
  known.forEach((o) => [o.value, o.label, o.short, ...(o.alt || [])].forEach((s) => {
    const k = norm(s);
    if (!k) return;
    if (!idx.has(k)) idx.set(k, new Set());
    idx.get(k).add(o.value);
  }));
  const matched = new Set();
  const missing = [];
  list.forEach((s) => {
    const vs = idx.get(norm(s));
    if (!vs) missing.push(s);
    else vs.forEach((v) => matched.add(v));
  });
  return { matched: [...matched], missing };
}

async function readClipboard() {
  try { return await navigator.clipboard.readText(); } catch { return null; }
}

export function PastePanel({ known, initial = [], exclude = false, allowExclude = true, keepOld, onOk, onCancel, okLabel = 'Áp dụng' }) {
  const [text, setText] = useState(initial.join('\n'));
  const [ex, setEx] = useState(!!exclude);
  const [keep, setKeep] = useState(false);
  const [msg, setMsg] = useState('');
  const list = useMemo(() => parseList(text), [text]);
  const { matched, missing } = useMemo(() => matchList(list, known), [list, known]);
  const fromClip = async () => {
    const t = await readClipboard();
    if (t == null) { setMsg('Trình duyệt chặn đọc bộ nhớ: bấm vào ô bên dưới rồi nhấn Ctrl+V.'); return; }
    setMsg('');
    setText((old) => (old.trim() ? `${old.trim()}\n${t}` : t));
  };
  const copyMissing = () => navigator.clipboard?.writeText(missing.join('\n')).then(() => setMsg('Đã copy các giá trị không khớp.'), () => {});
  return (
    <div className="paste-panel" onKeyDown={(e) => { if (e.key === 'Enter') e.stopPropagation(); }}>
      {allowExclude && (
        <div className="seg" style={{ marginBottom: 6 }}>
          <button type="button" className={!ex ? 'on' : ''} onClick={() => setEx(false)} title="Chỉ lấy các giá trị trong danh sách">✔ Chọn các giá trị</button>
          <button type="button" className={ex ? 'on paste-ex' : ''} onClick={() => setEx(true)} title="Lấy tất cả, trừ các giá trị trong danh sách">⛔ Loại trừ các giá trị</button>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
        <button type="button" className="btn sm" onClick={fromClip} title="Lấy nội dung đã copy (VD 1 cột trong Excel)">📋 Dán từ bộ nhớ</button>
        <button type="button" className="btn sm ghost" onClick={() => setText('')} disabled={!text}>🗑 Xóa hết</button>
        <span className="small">Copy 1 cột trong Excel rồi Ctrl+V vào ô dưới. Mỗi dòng 1 giá trị (phân cách bằng xuống dòng, Tab, dấu , hoặc ;).</span>
      </div>
      <textarea autoFocus className="paste-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={'VD:\nKH001\nKH002\nKH003'} rows={8} />
      <div className="small" style={{ margin: '4px 0' }}>
        <b>{list.length}</b> giá trị
        {known && <> · <span className="paste-ok">khớp {matched.length}</span>{missing.length > 0 && <> · <span className="paste-miss">không khớp {missing.length}</span></>}</>}
        {msg && <> · {msg}</>}
      </div>
      {missing.length > 0 && (
        <div className="paste-missing">
          <div className="small"><b>Không tìm thấy</b> (sẽ bỏ qua): <button type="button" className="btn sm ghost" onClick={copyMissing} title="Copy các mã không khớp để kiểm tra lại">⧉ Copy</button></div>
          <div className="paste-chips">{missing.slice(0, 200).map((s) => <span key={s} className="paste-chip">{s}</span>)}{missing.length > 200 && <span className="small">… còn {missing.length - 200}</span>}</div>
        </div>
      )}
      <div className="actions" style={{ marginTop: 6, justifyContent: 'flex-end', gap: 6, display: 'flex', alignItems: 'center' }}>
        {keepOld && !ex && <label className="small" style={{ marginRight: 'auto' }}><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Giữ các mục đang chọn (thêm vào)</label>}
        <button type="button" className="btn sm ghost" onClick={onCancel}>Hủy</button>
        <button type="button" className="btn sm primary" disabled={!list.length && !initial.length}
          onClick={() => onOk(known ? matched : list, ex, { keep, missing })}>{okLabel}{list.length ? ` (${known ? matched.length : list.length}${ex ? ' loại trừ' : ''})` : ''}</button>
      </div>
    </div>
  );
}

export function PasteListModal({ title = 'Dán danh sách để lọc', onClose, ...rest }) {
  return (
    <Modal title={`📋 ${title}`} onClose={onClose}>
      <PastePanel {...rest} onCancel={onClose} />
    </Modal>
  );
}

// Giá trị lọc dạng danh sách: { list: [...], ex: true/false }
export const isListVal = (v) => !!v && typeof v === 'object' && Array.isArray(v.list);

// Ô chữ dùng trong bảng tìm kiếm: gõ để tìm "chứa", hoặc 📋 dán danh sách (tự mở khi dán nhiều dòng)
export function PasteField({ value, onChange, onKeyDown, placeholder, known, label, style }) {
  const [open, setOpen] = useState(null); // null | { initial }
  const lv = isListVal(value) ? value : null;
  return (
    <span className="paste-field" style={style}>
      {lv ? (
        <button type="button" className={'paste-summary' + (lv.ex ? ' ex' : '')} onClick={() => setOpen({ initial: lv.list })} title={lv.list.join('\n')}>
          {lv.ex ? '⛔ Loại trừ' : '✔'} {lv.list.length} giá trị: {lv.list.slice(0, 3).join(', ')}{lv.list.length > 3 ? '…' : ''}
        </button>
      ) : (
        <input value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown}
          onPaste={(e) => {
            const t = e.clipboardData?.getData('text') || '';
            if (isMultiPaste(t)) { e.preventDefault(); setOpen({ initial: parseList(t) }); }
          }} />
      )}
      {lv && <button type="button" className="btn sm ghost" title="Bỏ danh sách" onClick={() => onChange('')}>✕</button>}
      <button type="button" className={'btn sm' + (lv ? ' primary' : '')} title="Dán danh sách nhiều giá trị (copy 1 cột từ Excel), chọn hoặc loại trừ" onClick={() => setOpen({ initial: lv?.list || [] })}>📋</button>
      {open && (
        <PasteListModal title={label ? `Dán danh sách: ${label}` : undefined} known={typeof known === 'function' ? known() : known} initial={open.initial} exclude={lv?.ex}
          onClose={() => setOpen(null)} onOk={(vals, ex) => { onChange(vals.length ? { list: vals, ex } : ''); setOpen(null); }} />
      )}
    </span>
  );
}
