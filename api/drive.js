// Tải Thông số sản phẩm / Hình ảnh sản phẩm của mã hàng lên Google Drive công ty (LE 20/12/2026).
// Vercel serverless function: POST /api/drive
//   { action: 'upload', kind: 'spec' | 'image', item, fileName, mimeType, data (base64) } → { id, name, url, thumb }
//   { action: 'delete', id } → chuyển file vào thùng rác Drive
// Sale không cần đăng nhập Google: máy chủ dùng 1 tài khoản Drive của công ty (OAuth refresh token) đặt ở biến môi trường Vercel:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN (bắt buộc)
//   DRIVE_SPEC_FOLDER_ID, DRIVE_IMAGE_FOLDER_ID (không bắt buộc: thiếu thì tìm thư mục tên "Thông số sản phẩm" / "Hình ảnh sản phẩm")
//   DRIVE_PUBLIC_LINK = 'false' nếu không muốn ai có link cũng xem được file (mặc định: ai có link đều xem)
// Chặn người lạ: bắt buộc mã đăng nhập Firebase của tài khoản có trong Phân quyền, đang hoạt động.
import { readFileSync } from 'node:fs';

function envFile() {
  try {
    const txt = readFileSync(new URL('../.env.production', import.meta.url), 'utf8');
    return Object.fromEntries(txt.split('\n').map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  } catch { return {}; }
}
const FILE = envFile();
const env = (k) => process.env[k] || FILE[k] || '';
const fail = (status, message) => Object.assign(new Error(message), { status });

const FOLDER_NAME = { spec: 'Thông số sản phẩm', image: 'Hình ảnh sản phẩm' };
const MAX_BYTES = 3.2 * 1024 * 1024; // Vercel nhận tối đa ~4,5 MB mỗi yêu cầu (base64 lớn hơn file ~33%)

async function verifyUser(idToken) {
  const key = env('VITE_FIREBASE_API_KEY');
  const project = env('VITE_FIREBASE_PROJECT_ID');
  if (!key || !project) throw fail(500, 'Máy chủ chưa có cấu hình Firebase.');
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  const u = r.ok ? (await r.json()).users?.[0] : null;
  if (!u?.email || !u.emailVerified) throw fail(401, 'Phiên đăng nhập không hợp lệ, hãy tải lại trang.');
  const email = u.email.toLowerCase();
  const p = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/users/${encodeURIComponent(email)}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const supers = env('VITE_SUPER_ADMINS').toLowerCase().split(',').map((s) => s.trim());
  if (!p.ok && !supers.includes(email)) throw fail(403, 'Tài khoản chưa được cấp quyền.');
  if (p.ok && (await p.json()).fields?.active?.booleanValue === false) throw fail(403, 'Tài khoản đang bị khóa.');
  return email;
}

// Mã truy cập Drive (đổi từ refresh token, giữ ~50 phút mỗi máy chủ)
let tok = { v: '', exp: 0 };
async function accessToken() {
  if (tok.v && Date.now() < tok.exp) return tok.v;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), refresh_token: env('GOOGLE_REFRESH_TOKEN'), grant_type: 'refresh_token' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw fail(502, `Không đăng nhập được Google Drive (${j.error || r.status}). Quản trị kiểm tra GOOGLE_REFRESH_TOKEN trên Vercel.`);
  tok = { v: j.access_token, exp: Date.now() + (Number(j.expires_in || 3600) - 600) * 1000 };
  return tok.v;
}
const drive = async (url, init = {}) => {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${await accessToken()}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(502, `Google Drive báo lỗi: ${j.error?.message || r.status}`);
  return j;
};

const folders = {};
async function folderId(kind) {
  const fromEnv = env(kind === 'spec' ? 'DRIVE_SPEC_FOLDER_ID' : 'DRIVE_IMAGE_FOLDER_ID');
  if (fromEnv) return fromEnv;
  if (folders[kind]) return folders[kind];
  const q = `name = '${FOLDER_NAME[kind]}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const j = await drive(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`);
  if (!j.files?.length) throw fail(500, `Không tìm thấy thư mục "${FOLDER_NAME[kind]}" trên Google Drive.`);
  folders[kind] = j.files[0].id;
  return folders[kind];
}

async function upload({ kind, item, fileName, mimeType, data }) {
  if (!FOLDER_NAME[kind]) throw fail(400, 'Loại file không hợp lệ.');
  const bytes = Buffer.from(String(data || ''), 'base64');
  if (!bytes.length) throw fail(400, 'File trống.');
  if (bytes.length > MAX_BYTES) throw fail(413, 'File lớn hơn 3 MB: nén nhỏ lại rồi tải lên.');
  const name = `${String(item || '').trim()} - ${String(fileName || 'file').trim()}`.slice(0, 200);
  const meta = { name, parents: [await folderId(kind)], description: `Mã hàng ${item}` };
  const boundary = `b${Date.now().toString(36)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`),
    bytes, Buffer.from(`\r\n--${boundary}--`),
  ]);
  const f = await drive('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,thumbnailLink', {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  if (env('DRIVE_PUBLIC_LINK') !== 'false') {
    await drive(`https://www.googleapis.com/drive/v3/files/${f.id}/permissions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'reader', type: 'anyone' }),
    }).catch(() => null);
  }
  return { id: f.id, name: f.name, url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`, thumb: f.thumbnailLink || '' };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Chỉ nhận POST' });
  if (!env('GOOGLE_REFRESH_TOKEN') || !env('GOOGLE_CLIENT_ID') || !env('GOOGLE_CLIENT_SECRET')) {
    return res.status(503).json({ error: 'Chưa kết nối Google Drive: quản trị thêm GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN trên Vercel.', code: 'no_drive' });
  }
  try {
    const auth = String(req.headers.authorization || '');
    const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!idToken) return res.status(401).json({ error: 'Chưa đăng nhập.' });
    await verifyUser(idToken);
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (b.action === 'upload') return res.status(200).json(await upload(b));
    if (b.action === 'delete') {
      if (!/^[\w-]{10,}$/.test(String(b.id || ''))) throw fail(400, 'Mã file không hợp lệ.');
      await drive(`https://www.googleapis.com/drive/v3/files/${b.id}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Yêu cầu không hợp lệ.' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message || 'Lỗi máy chủ' });
  }
}
