import { useRef, useState } from 'react';
import { arrayRemove, arrayUnion, doc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { useApp } from '../context/AppContext';
import { compressImage } from '../lib/transport';
import { Modal, ErrorBox } from './ui';

// ============================================================================
// 📎 Thông số sản phẩm / Hình ảnh sản phẩm của mã hàng (LE 20/12/2026):
// sale tải file thẳng từ app lên Google Drive công ty (thư mục "Thông số sản phẩm" / "Hình ảnh sản phẩm"),
// không cần đăng nhập Google. Máy chủ /api/drive giữ quyền Drive; mã hàng lưu link file (specFiles / imageFiles).
// ============================================================================

const KINDS = [
  { kind: 'spec', key: 'specFiles', title: '📄 Thông số sản phẩm', accept: '.pdf,.doc,.docx,.xls,.xlsx,image/*' },
  { kind: 'image', key: 'imageFiles', title: '🖼️ Hình ảnh sản phẩm', accept: 'image/*' },
];
const MAX = 3 * 1024 * 1024;

const toB64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('Không đọc được file.'));
  r.readAsDataURL(file);
});

async function callDrive(body) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch('/api/drive', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Lỗi máy chủ (${r.status})`);
  return j;
}

export const driveCount = (it) => (it?.specFiles?.length || 0) + (it?.imageFiles?.length || 0);

export function ItemDriveButton({ item, canEdit }) {
  const [open, setOpen] = useState(false);
  const k = driveCount(item);
  return (
    <>
      <button type="button" className={`btn sm${k ? '' : ' ghost'}`} title="Thông số / hình ảnh sản phẩm trên Google Drive" onClick={() => setOpen(true)}>📎{k ? ` ${k}` : ''}</button>
      {open && <ItemDriveModal item={item} canEdit={canEdit} onClose={() => setOpen(false)} />}
    </>
  );
}

function ItemDriveModal({ item, canEdit, onClose }) {
  const { email, name } = useApp();
  const code = item.code || item._id;
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState(null);
  const refs = { spec: useRef(), image: useRef() };

  const upload = async (k, files) => {
    setErr(null);
    try {
      for (const f0 of files) {
        setBusy(`Đang tải ${f0.name}…`);
        let mime = f0.type || 'application/octet-stream';
        let data;
        let fileName = f0.name;
        if (f0.size > MAX && mime.startsWith('image/')) {
          data = (await compressImage(f0, 2400)).split(',')[1];
          mime = 'image/jpeg'; fileName = fileName.replace(/\.\w+$/, '') + '.jpg';
        } else {
          if (f0.size > MAX) throw new Error(`${f0.name} lớn hơn 3 MB: nén nhỏ lại rồi tải lên.`);
          data = await toB64(f0);
        }
        const res = await callDrive({ action: 'upload', kind: k.kind, item: code, fileName, mimeType: mime, data });
        await updateDoc(doc(db, 'items', item._id || code), {
          [k.key]: arrayUnion({ id: res.id, name: res.name, url: res.url, at: new Date().toISOString(), by: email, byName: name || '' }),
        });
      }
    } catch (e) { setErr(e); }
    setBusy('');
    if (refs[k.kind].current) refs[k.kind].current.value = '';
  };
  const remove = async (k, f) => {
    if (!window.confirm(`Xóa ${f.name}? File chuyển vào thùng rác Google Drive.`)) return;
    setErr(null); setBusy('Đang xóa…');
    try {
      await callDrive({ action: 'delete', id: f.id }).catch((e) => { if (!/not ?found|404/i.test(e.message)) throw e; });
      await updateDoc(doc(db, 'items', item._id || code), { [k.key]: arrayRemove(f) });
    } catch (e) { setErr(e); }
    setBusy('');
  };

  return (
    <Modal title={`📎 ${code} – ${item.name || ''}`} onClose={onClose} wide>
      <p className="muted small">File lưu trên Google Drive công ty. Ai có link đều mở xem được (gửi khách qua Zalo / email).</p>
      {KINDS.map((k) => {
        const list = item[k.key] || [];
        return (
          <div key={k.kind} style={{ marginBottom: 14 }}>
            <div className="row gap" style={{ alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>{k.title}</h3>
              {canEdit && <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => refs[k.kind].current.click()}>⬆ Tải lên</button>}
              <input ref={refs[k.kind]} type="file" multiple accept={k.accept} hidden onChange={(e) => e.target.files.length && upload(k, [...e.target.files])} />
            </div>
            {!list.length ? <p className="muted small">Chưa có file.</p> : (
              <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
                {list.map((f) => (
                  <li key={f.id}>
                    <a href={f.url} target="_blank" rel="noreferrer">{f.name}</a>
                    <span className="muted small"> · {f.byName || f.by} · {String(f.at || '').slice(0, 10).split('-').reverse().join('/')}</span>
                    {' '}<button type="button" className="btn sm ghost" title="Copy link gửi khách" onClick={() => navigator.clipboard?.writeText(f.url)}>📋</button>
                    {canEdit && <button type="button" className="btn sm ghost" disabled={!!busy} title="Xóa file" onClick={() => remove(k, f)}>🗑</button>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {busy && <p className="small">{busy}</p>}
      <ErrorBox error={err} />
    </Modal>
  );
}
