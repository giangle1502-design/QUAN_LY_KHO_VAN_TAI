import { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fmtSize, MAX_MB, openFile, uploadFile } from '../lib/files';

// Nút đính kèm hình ảnh / PDF (chọn được nhiều file một lần) + danh sách chứng từ đã đính kèm
export default function Attachments({ value = [], onChange, profile, refInfo, readOnly }) {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const pick = async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    await upload(files);
  };
  const upload = async (files) => {
    if (!files.length) return;
    setErr(''); const done = [];
    for (let i = 0; i < files.length; i++) {
      setBusy(`Đang tải lên ${i + 1}/${files.length}: ${files[i].name}`);
      try { done.push(await uploadFile(files[i], profile, refInfo)); } catch (e2) { setErr((x) => (x ? x + ' · ' : '') + e2.message); }
    }
    setBusy('');
    if (done.length) onChange([...valRef.current, ...done]);
  };
  const valRef = useRef(value); valRef.current = value;
  // Dán ảnh đã copy (Ctrl+V / ⌘V, hoặc giữ tay → Dán trên điện thoại): ảnh chụp màn hình, ảnh copy từ Zalo, web…
  const fromClipboard = (dt) => [...(dt?.items || [])].filter((it) => it.kind === 'file').map((it, i) => {
    const f = it.getAsFile(); if (!f) return null;
    const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    return f.name && f.name !== 'image.png' ? f : new File([f], `anh-dan-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${i + 1}.${ext}`, { type: f.type });
  }).filter((f) => f && (/^image\//.test(f.type) || f.type === 'application/pdf'));
  useEffect(() => {
    if (readOnly) return undefined;
    const onPaste = (e) => { const files = fromClipboard(e.clipboardData); if (files.length) { e.preventDefault(); upload(files); } };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [readOnly]);
  const pasteBtn = async () => {
    try {
      const items = await navigator.clipboard.read(); const files = [];
      for (const it of items) { const t = it.types.find((x) => x.startsWith('image/')); if (t) { const b = await it.getType(t); files.push(new File([b], `anh-dan-${Date.now()}.${t.split('/')[1].replace('jpeg', 'jpg')}`, { type: t })); } }
      if (!files.length) return setErr('Trong bộ nhớ tạm chưa có ảnh — copy ảnh trước rồi bấm Dán.');
      upload(files);
    } catch { setErr('Trình duyệt không cho đọc bộ nhớ tạm — bấm vào ô "Dán ảnh vào đây" rồi nhấn Ctrl+V (điện thoại: giữ tay → Dán).'); }
  };
  return (
    <div className="attach-box">
      {!readOnly && (
        <div className="attach-btns">
          <label className="btn sm">📷 Đính kèm hình ảnh<input type="file" accept="image/*" multiple hidden onChange={pick} disabled={!!busy} /></label>
          <label className="btn sm">📄 Đính kèm PDF<input type="file" accept="application/pdf,.pdf" multiple hidden onChange={pick} disabled={!!busy} /></label>
          <button type="button" className="btn sm" onClick={pasteBtn} disabled={!!busy} title="Dán ảnh vừa copy">📋 Dán ảnh</button>
          <div className="paste-zone" contentEditable suppressContentEditableWarning tabIndex={0} onInput={(e) => { e.currentTarget.textContent = ''; }}
            onKeyDown={(e) => { if (!(e.ctrlKey || e.metaKey) && e.key.length === 1) e.preventDefault(); }}>Dán ảnh vào đây (Ctrl+V)</div>
          <span className="small">Chọn / dán được nhiều file một lần · tối đa {MAX_MB} MB / file · ảnh được tự thu nhỏ</span>
        </div>
      )}
      {busy && <div className="small">⏳ {busy}</div>}
      {err && <div className="error-box">{err}</div>}
      {value.length > 0 ? (
        <div className="attach-list">
          {value.map((a, i) => (
            <span key={a.id} className="attach-chip">
              <button type="button" className="linkbtn" onClick={() => openFile(a)} title="Bấm để xem">{/pdf/.test(a.type) ? '📄' : '🖼️'} {a.name}</button>
              <span className="small">{fmtSize(a.size)}</span>
              {!readOnly && <button type="button" className="x" title="Bỏ file này" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>}
            </span>
          ))}
        </div>
      ) : readOnly && <span className="small">Chưa có chứng từ đính kèm</span>}
    </div>
  );
}

// Nút 📷 nhỏ trên từng dòng chi phí: chụp / chọn nhiều ảnh hoặc PDF cho đúng khoản chi đó
export function LineFiles({ value = [], onChange, readOnly }) {
  const { profile } = useApp();
  const [busy, setBusy] = useState(false);
  const pick = async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    setBusy(true); const done = [];
    for (const f of files) { try { done.push(await uploadFile(f, profile, { refColl: 'paymentRequests' })); } catch (e2) { window.alert(e2.message); } }
    setBusy(false);
    if (done.length) onChange([...value, ...done]);
  };
  return (
    <div className="line-files">
      {!readOnly && <label className="btn sm" title="Đính kèm ảnh / PDF chứng từ cho khoản chi này (chọn được nhiều)">{busy ? '⏳' : '📷 Ảnh/PDF'}<input type="file" accept="image/*,application/pdf,.pdf" multiple hidden onChange={pick} disabled={busy} /></label>}
      {value.map((a, i) => (
        <span key={a.id} className="attach-chip sm">
          <button type="button" className="linkbtn" onClick={() => openFile(a)} title={a.name}>{/pdf/.test(a.type) ? '📄' : '🖼️'}{i + 1}</button>
          {!readOnly && <button type="button" className="x" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>}
        </span>
      ))}
    </div>
  );
}
