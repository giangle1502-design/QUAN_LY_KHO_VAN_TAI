import { collection, deleteDoc, doc, getDoc, getDocs, query, runTransaction, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { notifyUsers } from './chat';
import { compressImage } from './transport';
import { isPortWh } from './whGroups';
import { fmtDate, fmtNum } from './utils';

// ============================================================================
// Khai Hải Quan lấy EIR (LE 15/12/2026) – chỉ hàng ở kho Cảng (kho Ngoại quan khai tổng 1 bộ, không cần cont / EIR)
// Kế hoạch phân bổ → tick cont → "Gửi khai HQ" cho đơn vị khai HQ (Đơn vị vận tải tick "Khai dịch vụ Hải Quan").
// Đơn vị khai HQ mở "Chờ khai Hải Quan": lấy đúng cont → nhập Mã EIR + lệnh hạ rỗng + đính kèm phiếu hạ rỗng;
// lấy cont khác → sửa số cont (tự cập nhật kế hoạch, SO / STO, Shipment); không lấy được → dòng chưa có đơn
// quay về "Tờ khai chưa phân bổ", dòng đã có đơn tô đỏ để kế toán xử lý.
// 1 yêu cầu = 1 cont (cont nhiều mã hàng gom chung, 1 Mã EIR). Collection customsConts, file đính kèm customsFiles.
// ============================================================================

export const CUSTOMS_ST = {
  waiting: { label: 'Chờ khai HQ', tone: 'amber' },
  done: { label: 'Đã có EIR', tone: 'green' },
  failed: { label: 'Không lấy được cont', tone: 'red' },
  recalled: { label: 'Đã thu hồi', tone: '' },
};

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const nowISO = () => new Date().toISOString();
const MAX_FILE = 4200000; // base64 ~ 3 MB file gốc
const CHUNK = 800000; // mỗi tài liệu Firestore < 1 MB: file lớn chia nhiều phần {fid}, {fid}~2, {fid}~3…

// Đơn vị khai Hải Quan: Đơn vị vận tải có tick "Khai dịch vụ Hải Quan"
export const customsAgents = (carriers = []) => carriers.filter((c) => c.customsService === true && c.active !== false);
export const isCustomsAgent = (role, carrierDoc) => role === 'van_tai' && carrierDoc?.customsService === true;

// Dòng kế hoạch có được gửi khai HQ không: chỉ hàng lấy ở kho Cảng, dòng chưa hủy, chưa đang chờ / đã có EIR
export const canSendCustoms = (a) => a.status !== 'cancelled' && isPortWh(a.fromWarehouse) && !['waiting', 'done'].includes(a.customsStatus || '');

// Gom dòng kế hoạch theo cont (cùng công ty + số cont; dòng chưa có số cont đứng riêng)
export function contGroups(rows) {
  const m = new Map();
  for (const a of rows) {
    const k = a.contNo ? `${a.company}|${a.contNo}` : `_${a._id}`;
    if (!m.has(k)) m.set(k, { key: k, contNo: a.contNo || '', company: a.company, rows: [] });
    m.get(k).rows.push(a);
  }
  return [...m.values()];
}

const destText = (a, whName = (x) => x) => (a.destType === 'customer' ? `${a.partyName || a.partyCode}${a.shipCode ? ` (${a.shipCode})` : ''}`
  : a.destType === 'warehouse' ? `Kho ${whName(a.toWarehouse) || a.toWarehouse}` : a.destType === 'keep' ? 'Để tồn tại kho nhận' : '');

// Gửi các cont cho đơn vị khai HQ: mỗi cont 1 yêu cầu; dòng kế hoạch nhớ customsId / trạng thái
// Luồng lấy EIR (LE 20/12/2026): 'agent' = gửi đơn vị khai HQ (Quang Lộc); 'self' = hàng mua lại, bên bán khai HQ và gửi EIR,
// Admin tự nhập EIR + lệnh hạ rỗng (không gửi ai, không phí tờ khai)
export const CUSTOMS_FLOWS = { agent: 'Luồng 1 · Đơn vị khai HQ', self: 'Luồng 2 · Admin tự nhập (bên bán gửi EIR)' };
export const flowOf = (c) => (c?.flow === 'self' ? 'self' : 'agent');
// Công ty xuất hóa đơn hạ rỗng (tên + MST) – mặc định pháp nhân của cont theo danh mục Công ty
export const invOfCompany = (code, companies = []) => {
  const c = companies.find((x) => x.code === code);
  return c ? { invCode: c.code, invName: c.name || c.code, invTax: c.taxCode || '' } : { invCode: '', invName: '', invTax: '' };
};
const invFields = (f) => (f && (f.invName !== undefined || f.invTax !== undefined)
  ? { invCode: String(f.invCode || ''), invName: String(f.invName || '').trim(), invTax: String(f.invTax || '').trim() } : {});

export async function sendToCustoms(groups, agent, note, posMap, whName, user, { flow = 'agent', inv = null, companies = [] } = {}) {
  const self = flow === 'self';
  const out = [];
  const at = nowISO();
  const b = writeBatch(db);
  for (const g of groups) {
    const ref = doc(collection(db, 'customsConts'));
    const a0 = g.rows[0];
    const pos = [...new Set(g.rows.map((a) => a.poId))];
    const lines = g.rows.map((a) => ({ allocId: a._id, poId: a.poId, poLine: a.poLine, bct: a.bct || '', item: a.item, itemName: a.itemName || '', qtyKg: n(a.qtyKg), orderId: a.orderId || '' }));
    const ivc = inv && inv.invName ? invFields(inv) : invOfCompany(a0.company, companies);
    const data = {
      id: ref.id, flow: self ? 'self' : 'agent', ...ivc, company: a0.company || '', contNo: g.contNo || '', contNoSent: g.contNo || '', contType: a0.contType || '',
      allocIds: g.rows.map((a) => a._id), lines, poIds: pos, bcts: [...new Set(g.rows.map((a) => a.bct).filter(Boolean))],
      customsNos: [...new Set(pos.map((p) => posMap.get(p)?.customsNo).filter(Boolean))],
      supplier: a0.supplierName || a0.supplier || '', fromWarehouse: a0.fromWarehouse || '', fromLocation: a0.fromLocation || '',
      dest: [...new Set(g.rows.map((a) => destText(a, whName)).filter(Boolean))].join(', '),
      demurrageDate: a0.demurrageDate || '', detentionDate: a0.detentionDate || '', carrier: a0.carrier || '',
      agent: self ? '' : agent.code, agentName: self ? 'Admin tự nhập' : agent.name || '', status: 'waiting', eir: '', emptyReturn: '', emptyDeadline: '', files: [],
      note: note || '', agentNote: '', failReason: '', synced: true,
      sentAt: at, sentBy: user.email, sentByName: user.name || '',
      history: [{ at, by: user.email, byName: user.name || '', action: `${self ? 'Luồng 2: Admin tự nhập EIR (bên bán gửi)' : `Gửi khai HQ cho ${agent.code}`}${g.contNo ? ` · cont ${g.contNo}` : ''}` }],
    };
    b.set(ref, data);
    out.push(data);
    g.rows.forEach((a) => b.update(doc(db, 'allocations', a._id), { customsId: ref.id, customsAgent: self ? '' : agent.code, customsStatus: 'waiting', eir: '', updatedAt: at, updatedBy: user.email }));
  }
  await b.commit();
  if (self) return out;
  // Nhắn điều phối của đơn vị khai HQ
  try {
    const us = await getDocs(query(collection(db, 'users'), where('carrier', '==', agent.code)));
    const emails = us.docs.filter((d) => d.data().active !== false && d.data().role === 'van_tai').map((d) => d.id);
    const conts = groups.map((g) => g.contNo || '(chưa có số cont)').join(', ');
    if (emails.length) await notifyUsers(emails, `🛃 ${user.name || user.email} gửi ${groups.length} cont chờ khai Hải Quan lấy EIR: ${conts}`, { event: 'customs_sent', link: '/khai-hai-quan' }, user);
  } catch (e) { console.warn('Không nhắn được đơn vị khai HQ', e); }
  return out;
}

// File đính kèm Lệnh hạ rỗng (LE: file PDF của hãng tàu; ảnh chụp cũng được, nén JPEG), lưu thẳng Firestore (customsFiles/{customsId}_{n})
export async function readAttach(file) {
  if (/^image\//.test(file.type)) return { name: file.name, type: 'image/jpeg', data: await compressImage(file, 1600) };
  const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Không đọc được file.')); r.readAsDataURL(file); });
  if (data.length > MAX_FILE) throw new Error(`File ${file.name} quá lớn (tối đa 3 MB).`);
  return { name: file.name, type: file.type || 'application/pdf', data };
}
export async function fileUrl(fid) {
  const d = (await getDoc(doc(db, 'customsFiles', fid))).data();
  if (!d) return '';
  let out = d.data || '';
  for (let i = 2; i <= (d.parts || 1); i++) out += (await getDoc(doc(db, 'customsFiles', `${fid}~${i}`))).data()?.data || '';
  return out;
}

// Đơn vị khai HQ nhập Mã EIR (lấy đúng cont hoặc sửa số cont) + lệnh hạ rỗng + file
// Lưu file (chia phần nếu lớn) dưới mã {baseId}_{n}. shared = 1 file dùng chung cho nhiều cont (không xóa khi 1 cont bỏ file)
async function uploadFiles(c, newFiles, user, shared = false) {
  const at = nowISO();
  const start = (c.files || []).reduce((m, x) => Math.max(m, Number(String(x.id).split('_').pop()) || 0), 0);
  const added = [];
  for (let i = 0; i < newFiles.length; i++) {
    const fid = `${c.id}_${start + i + 1}`;
    const data = newFiles[i].data;
    const parts = Math.max(1, Math.ceil(data.length / CHUNK));
    for (let k = parts; k >= 1; k--) {
      const part = data.slice((k - 1) * CHUNK, k * CHUNK);
      await setDoc(doc(db, 'customsFiles', k === 1 ? fid : `${fid}~${k}`), k === 1
        ? { customsId: c.id, name: newFiles[i].name, type: newFiles[i].type, data: part, parts, by: user.email, at }
        : { customsId: c.id, data: part, part: k, by: user.email, at });
    }
    added.push({ id: fid, name: newFiles[i].name, type: newFiles[i].type, parts, ...(shared ? { shared: true } : {}) });
  }
  return added;
}

export async function saveEir(c, f, newFiles, user, { preAdded, notify = true } = {}) {
  const at = nowISO();
  const contNo = String(f.contNo || '').trim().toUpperCase();
  const changed = contNo !== (c.contNo || '');
  const added = preAdded || await uploadFiles(c, newFiles, user);
  const files = [...(c.files || []).filter((x) => !(f.removeFiles || []).includes(x.id)), ...added];
  const b = writeBatch(db);
  b.update(doc(db, 'customsConts', c.id), {
    status: 'done', contNo, eir: String(f.eir || '').trim(), emptyReturn: String(f.emptyReturn || '').trim(), emptyDeadline: f.emptyDeadline || '',
    agentNote: String(f.agentNote || '').trim(), files, synced: false, failReason: '', ...invFields(f),
    doneAt: at, doneBy: user.email, doneByName: user.name || '', updatedAt: at, updatedBy: user.email,
    history: [...(c.history || []), { at, by: user.email, byName: user.name || '', action: `${c.status === 'done' ? 'Sửa' : 'Nhập'} EIR ${String(f.eir || '').trim()}${changed ? ` · đổi cont ${c.contNo || '(trống)'} → ${contNo}` : ''}` }],
  });
  for (const id of c.allocIds || []) b.update(doc(db, 'allocations', id), { contNo, customsStatus: 'done', eir: String(f.eir || '').trim(), updatedAt: at, updatedBy: user.email });
  await b.commit();
  for (const fid of f.removeFiles || []) {
    const x = (c.files || []).find((y) => y.id === fid);
    if (x && !x.shared) await deleteFile(fid, x.parts || 1);
  }
  if (!notify) return changed ? `${c.contNo || '(trống)'} → ${contNo}` : '';
  if (flowOf(c) === 'self' || c.sentBy === user.email) { await notifyCarriersEir([{ ...c, contNo, eir: String(f.eir || '').trim() }], user); return ''; }
  const msg = changed
    ? `🛃 ${c.agent} lấy cont KHÁC: ${c.contNo || '(trống)'} → ${contNo} · EIR ${f.eir}. Đã cập nhật số cont vào kế hoạch phân bổ, đơn và Shipment.`
    : `🛃 ${c.agent} đã có EIR cont ${contNo}: ${f.eir}`;
  await notifyUsers([c.sentBy], msg, { event: 'customs_done', ref: c.id, link: '/khai-hai-quan?tab=done' }, user);
  await notifyCarriersEir([{ ...c, contNo, eir: String(f.eir || '').trim() }], user);
}
// Đơn vị khai HQ cập nhật 1 lần cho nhiều cont (VD cùng 1 PO, cùng điểm hạ rỗng): 1 file PDF lệnh hạ rỗng,
// nơi / hạn hạ rỗng dùng chung; Mã EIR và số cont từng cont. items: [{ c, contNo, eir }]
export async function saveEirBulk(items, common, newFiles, user) {
  if (!items.length) return;
  const added = await uploadFiles(items[0].c, newFiles, user, items.length > 1);
  const changes = [];
  for (const it of items) {
    const ch = await saveEir(it.c, { ...common, contNo: it.contNo, eir: it.eir, agentNote: common.agentNote ?? it.c.agentNote }, [], user,
      { preAdded: added, notify: false });
    if (ch) changes.push(ch);
  }
  const bySender = new Map();
  for (const it of items) bySender.set(it.c.sentBy, [...(bySender.get(it.c.sentBy) || []), it]);
  for (const [to, list] of bySender) {
    if (to === user.email || flowOf(list[0].c) === 'self') continue;
    await notifyUsers([to], `🛃 ${list[0].c.agent} đã có EIR ${list.length} cont: ${list.map((x) => `${String(x.contNo).toUpperCase()} (${x.eir})`).join(', ')}`
      + (changes.length ? `. Đổi cont: ${changes.join(', ')} – đã cập nhật kế hoạch, đơn và Shipment.` : ''), { event: 'customs_done', link: '/khai-hai-quan?tab=done' }, user);
  }
  await notifyCarriersEir(items.map((it) => ({ ...it.c, contNo: String(it.contNo || '').trim().toUpperCase(), eir: String(it.eir || '').trim() })), user);
}

async function deleteFile(fid, parts = 1) {
  try { for (let k = 1; k <= parts; k++) await deleteDoc(doc(db, 'customsFiles', k === 1 ? fid : `${fid}~${k}`)); } catch (e) { console.warn(e); }
}

// Không lấy được cont: dòng kế hoạch chưa có đơn → hủy (số lượng về "Tờ khai chưa phân bổ"); đã có đơn → đánh dấu để kế toán xử lý
export async function failCont(c, reason, allocMap, user) {
  const at = nowISO();
  const b = writeBatch(db);
  const withOrder = [];
  for (const id of c.allocIds || []) {
    const a = allocMap.get(id);
    if (a?.orderId) { withOrder.push(a); b.update(doc(db, 'allocations', id), { customsStatus: 'failed', eir: '', updatedAt: at, updatedBy: user.email }); }
    else if (a && a.status !== 'cancelled') b.update(doc(db, 'allocations', id), { customsStatus: 'failed', eir: '', status: 'cancelled', updatedAt: at, updatedBy: user.email });
  }
  b.update(doc(db, 'customsConts', c.id), {
    status: 'failed', failReason: reason, eir: '', updatedAt: at, updatedBy: user.email, doneAt: at, doneBy: user.email, doneByName: user.name || '',
    history: [...(c.history || []), { at, by: user.email, byName: user.name || '', action: `Không lấy được cont ${c.contNo || ''}: ${reason}` }],
  });
  await b.commit();
  const extra = withOrder.length ? ` Dòng đã có đơn (${[...new Set(withOrder.map((a) => a.orderId))].join(', ')}) cần sửa / hủy dòng đơn và Shipment.` : ' Số lượng đã quay về "Tờ khai chưa phân bổ".';
  await notifyUsers([c.sentBy], `⚠️ ${c.agent} KHÔNG lấy được cont ${c.contNo || '(trống)'}: ${reason}.${extra}`, { event: 'customs_failed', ref: c.id, link: '/phan-bo' }, user);
}

// Kế toán thu hồi yêu cầu đang chờ (gửi nhầm)
export async function recallCustoms(c, user) {
  const at = nowISO();
  const b = writeBatch(db);
  b.update(doc(db, 'customsConts', c.id), { status: 'recalled', updatedAt: at, updatedBy: user.email,
    history: [...(c.history || []), { at, by: user.email, byName: user.name || '', action: 'Thu hồi yêu cầu khai HQ' }] });
  for (const id of c.allocIds || []) b.update(doc(db, 'allocations', id), { customsId: '', customsAgent: '', customsStatus: '', eir: '', updatedAt: at, updatedBy: user.email });
  await b.commit();
}

// Đơn vị khai HQ lấy cont khác: đổi số cont trên dòng đơn (SO / STO) và Shipment. Mã EIR / lệnh hạ rỗng không ghi lên chuyến:
// điều phối bấm 📋 Copy thông tin cont gửi tài xế qua Zalo (LE 15/12/2026).
// Chạy ở máy quản trị / kế toán (đơn vị khai HQ không có quyền sửa đơn, chuyến). Lỗi bỏ qua, lần mở sau chạy lại.
export async function syncCustomsDoc(c, user, { orders = true, trips = true } = {}) {
  const ids = new Set(c.allocIds || []);
  const old = c.contNoSent || '';
  const changed = old !== (c.contNo || '');
  const at = nowISO();
  if (orders && changed) {
    for (const oid of [...new Set((c.lines || []).map((l) => l.orderId).filter(Boolean))]) {
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'orders', oid);
        const s = await tx.get(ref);
        if (!s.exists()) return;
        const o = s.data();
        let hit = false;
        const lines = (o.lines || []).map((l) => (ids.has(l.allocId) && l.contNo !== c.contNo ? ((hit = true), { ...l, contNo: c.contNo }) : l));
        if (!hit) return;
        tx.update(ref, { lines, ...(o.contNo === old ? { contNo: c.contNo } : {}), updatedAt: at, updatedBy: user.email,
          history: [...(o.history || []), { at, by: user.email, byName: user.name || '', action: `Đổi số cont theo khai HQ: ${old || '(trống)'} → ${c.contNo}` }] });
      });
    }
  }
  if (trips && changed && ids.size) {
    const list = [...ids];
    const found = new Map();
    for (let i = 0; i < list.length; i += 30) {
      const s = await getDocs(query(collection(db, 'trips'), where('allocIds', 'array-contains-any', list.slice(i, i + 30))));
      s.docs.forEach((d) => found.set(d.id, d));
    }
    for (const d of found.values()) {
      const t = d.data();
      if (t.status === 'cancelled') continue;
      await updateDoc(d.ref, {
        contNo: String(t.contNo || '').split(/\s*,\s*/).map((x) => (x === old || !x ? c.contNo : x)).filter(Boolean).join(', ') || c.contNo,
        lines: (t.lines || []).map((l) => (ids.has(l.allocId) ? { ...l, contNo: c.contNo } : l)),
      });
    }
  }
  await updateDoc(doc(db, 'customsConts', c.id), { synced: true, syncedAt: at });
}

// Yêu cầu khai HQ của 1 Shipment (theo dòng kế hoạch của chuyến)
export function customsOfTrip(t, byAlloc) {
  const ids = [...(t.allocIds || []), ...(t.lines || []).map((l) => l.allocId)].filter(Boolean);
  const seen = new Map();
  for (const id of ids) { const c = byAlloc.get(id); if (c) seen.set(c.id, c); }
  return [...seen.values()];
}
export const byAllocMap = (list) => {
  const m = new Map();
  for (const c of list) {
    if (c.status === 'recalled') continue;
    for (const id of c.allocIds || []) { const cur = m.get(id); if (!cur || (cur.status !== 'done' && c.status === 'done') || (cur.status === c.status && String(c.sentAt) > String(cur.sentAt))) m.set(id, c); }
  }
  return m;
};

// Nội dung gửi tài xế (dán vào Zalo)
export function contText(c, { plate, carrier, whName = (x) => x } = {}) {
  const items = new Map();
  for (const l of c.lines || []) items.set(l.item, (items.get(l.item) || 0) + n(l.qtyKg));
  return [
    `🚛 THÔNG TIN CONT${plate ? ` – xe ${plate}` : ''}`,
    `📦 Số cont: ${c.contNo || '(chưa có)'}${c.contType ? ` (${c.contType})` : ''}`,
    `🧾 Mã EIR: ${c.eir || '(chưa có)'}`,
    `↩ Lệnh hạ rỗng: ${(c.files || []).length ? 'file PDF gửi kèm' : '(chưa có)'}${c.emptyReturn ? ` · ${c.emptyReturn}` : ''}${c.emptyDeadline ? ` · hạn hạ rỗng ${fmtDate(c.emptyDeadline)}` : ''}`,
    c.fromWarehouse ? `📍 Lấy cont: ${whName(c.fromWarehouse) || c.fromWarehouse}${c.fromLocation ? ` · ${c.fromLocation}` : ''}` : '',
    c.dest ? `🏁 Giao: ${c.dest}` : '',
    c.invName ? `🧾 Đơn vị xuất hóa đơn hạ rỗng: ${c.invName}${c.invTax ? ` – MST: ${c.invTax}` : ''}` : '',
    c.demurrageDate ? `⏰ Hạn lưu bãi: ${fmtDate(c.demurrageDate)}` : '',
    c.detentionDate ? `⏰ Hạn lưu cont: ${fmtDate(c.detentionDate)}` : '',
    items.size ? `Hàng: ${[...items].map(([i, k]) => `${i} ${fmtNum(k, 0)} kg`).join(', ')}` : '',
    carrier ? `Vận tải: ${carrier}` : '',
  ].filter(Boolean).join('\n');
}

// dataURL → File (để chia sẻ qua Zalo trên điện thoại)
export function dataUrlFile(url, name) {
  const [head, body] = String(url).split(',');
  const type = /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream';
  const bin = atob(body || '');
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new File([arr], name, { type });
}

// Phí tờ khai (LE 15/12/2026): đơn vị khai HQ nhập luồng khai + phí khai ngay ở 🛃 Khai Hải Quan.
// Chỉ đơn vị khai HQ của cont + kế toán / quản trị thấy (đơn vị vận tải khác không thấy, không nằm trong chi phí chuyến)
export const CUSTOMS_LANES = { green: { label: 'Xanh', color: '#1a7f37' }, yellow: { label: 'Vàng', color: '#b58100' }, red: { label: 'Đỏ', color: '#c62828' } };
export async function saveCustomsFee(c, { lane, fee, feeNote }, user) {
  const at = new Date().toISOString();
  const amount = Number(fee) || 0;
  await updateDoc(doc(db, 'customsConts', c.id), {
    customsLane: lane || '', customsFee: amount, customsFeeNote: String(feeNote || '').trim(), feeAt: at, feeBy: user.email, feeByName: user.name || '',
    updatedAt: at, updatedBy: user.email,
    history: [...(c.history || []), { at, by: user.email, byName: user.name || '', action: `Phí tờ khai: luồng ${CUSTOMS_LANES[lane]?.label || '–'} · ${fmtNum(amount, 0)} đ` }],
  });
}

// ============================================================================
// Đơn vị vận tải được chỉ định chở cont cần EIR (LE 16/12/2026): tự vào 🛃 lấy Mã EIR, PDF lệnh hạ rỗng, nơi / hạn hạ rỗng,
// hạn lưu bãi rồi gửi tài xế của mình (📋 Copy / ⬇ Tải PDF / 📤 Gửi tài xế). Chỉ thấy cont của mình, chỉ xem.
// Cont là "của mình" khi: dòng kế hoạch phân bổ giao cho mình (Giao đơn vị vận tải), dòng đơn SO / STO giao cho mình,
// chuyến (Shipment) của mình chở dòng kế hoạch đó hoặc ghi đúng số cont (gần ngày gửi khai HQ).
// EIR vẫn KHÔNG hiện trên link tài xế (LE 15/12/2026).
// ============================================================================
const normCont = (x) => String(x || '').trim().toUpperCase();
const splitConts = (x) => String(x || '').split(/[,;\n]+/).map(normCont).filter(Boolean);
const dayNum = (s) => { const t = Date.parse(String(s || '').slice(0, 10)); return Number.isNaN(t) ? null : t / 86400000; };
// Số cont được dùng lại cho lô hàng khác: chỉ khớp theo số cont khi chuyến / đơn trong ±60 ngày quanh ngày gửi khai HQ
const nearSent = (c, day) => { const a = dayNum(c.sentAt); const b = dayNum(day); return a == null || b == null || Math.abs(a - b) <= 60; };

export function carrierConts(list, carrier, { allocMap = new Map(), trips = [], orders = [] } = {}) {
  if (!carrier) return [];
  const tripAlloc = new Set();
  const tripCont = [];
  for (const t of trips) {
    if (t.carrier !== carrier || t.status === 'cancelled') continue;
    for (const id of [...(t.allocIds || []), ...(t.lines || []).map((l) => l.allocId)]) if (id) tripAlloc.add(id);
    const day = t.plannedDate || t.createdAt || '';
    for (const k of [...splitConts(t.contNo), ...(t.lines || []).flatMap((l) => splitConts(l.contNo))]) tripCont.push([k, day]);
  }
  const ordAlloc = new Set();
  const ordCont = [];
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    for (const l of o.lines || []) {
      if (l.carrier !== carrier) continue;
      if (l.allocId) ordAlloc.add(l.allocId);
      for (const k of splitConts(l.contNo || l.container || o.transport?.contNo || o.contNo)) ordCont.push([k, o.date || o.createdAt || '']);
    }
  }
  return list.filter((c) => {
    if (c.status === 'recalled') return false;
    const ids = c.allocIds || [];
    const allocCarriers = ids.map((id) => allocMap.get(id)?.carrier).filter(Boolean);
    if (allocCarriers.includes(carrier)) return true;
    // Lúc gửi khai HQ đã có nhà vận chuyển và kế hoạch chưa đổi sang đơn vị khác
    if (!allocCarriers.length && c.carrier === carrier) return true;
    if (ids.some((id) => tripAlloc.has(id) || ordAlloc.has(id))) return true;
    const k = normCont(c.contNo);
    return !!k && [...tripCont, ...ordCont].some(([x, day]) => x === k && nearSent(c, day));
  });
}

// Yêu cầu khai HQ của chuyến theo số cont (chuyến STO / chuyến không gắn dòng kế hoạch)
export function customsOfConts(conts, list, day = '') {
  const ks = new Set(conts.map(normCont).filter(Boolean));
  if (!ks.size) return [];
  return list.filter((c) => c.status !== 'recalled' && ks.has(normCont(c.contNo)) && nearSent(c, day));
}

// Có EIR → nhắn điều phối của đơn vị vận tải được chỉ định chở cont (trừ chính đơn vị khai HQ)
export async function notifyCarriersEir(cs, user) {
  try {
    const byCarrier = new Map();
    for (const c of cs) {
      const codes = new Set();
      for (const id of c.allocIds || []) {
        const a = (await getDoc(doc(db, 'allocations', id))).data();
        if (a?.carrier) codes.add(a.carrier);
      }
      if (!codes.size && c.carrier) codes.add(c.carrier);
      codes.delete(c.agent);
      for (const k of codes) byCarrier.set(k, [...(byCarrier.get(k) || []), c]);
    }
    let sent = 0;
    for (const [code, list] of byCarrier) sent += await notifyCarrierEir(code, list, user);
    return sent;
  } catch (e) { console.warn('Không nhắn được đơn vị vận tải', e); return 0; }
}
// Nhắn điều phối 1 đơn vị vận tải các cont đã có EIR (giao vận tải sau khi đã có EIR, 🔔 Báo lại vận tải ở phân bổ)
export async function notifyCarrierEir(code, list, user) {
  if (!code || !list.length) return 0;
  const us = await getDocs(query(collection(db, 'users'), where('carrier', '==', code)));
  const emails = us.docs.filter((d) => d.data().active !== false && d.data().role === 'van_tai').map((d) => d.id);
  if (!emails.length) return 0;
  await notifyUsers(emails, `🛃 Đã có EIR ${list.length} cont bạn được giao chở: ${list.map((c) => `${c.contNo} (${c.eir})`).join(', ')}. Vào 🛃 EIR cont được giao để tải PDF lệnh hạ rỗng và gửi tài xế.`,
    { event: 'customs_carrier', link: '/khai-hai-quan?tab=done' }, user);
  return emails.length;
}

// Luồng tờ khai đơn vị khai HQ nhập (Xanh / Vàng / Đỏ) → ghi vào ô "Luồng tờ khai" của các PO của cont (LE 20/12/2026).
// Chạy ở máy quản trị / kế toán (đơn vị khai HQ không có quyền sửa đơn); PO đã đúng luồng thì bỏ qua.
export const LANE_PO = { green: 'Xanh', yellow: 'Vàng', red: 'Đỏ' };
export async function syncCustomsLane(c, user) {
  const label = LANE_PO[c.customsLane];
  if (!label) return;
  const at = nowISO();
  for (const pid of c.poIds || []) {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'orders', pid);
      const s = await tx.get(ref);
      if (!s.exists()) return;
      const o = s.data();
      if (o.customsLane === label) return;
      tx.update(ref, { customsLane: label, updatedAt: at, updatedBy: user.email,
        history: [...(o.history || []), { at, by: user.email, byName: user.name || '', action: `Luồng tờ khai ${o.customsLane || '(trống)'} → ${label} (theo khai HQ cont ${c.contNo || ''}${c.agent ? `, ${c.agent}` : ''})` }] });
    });
  }
  await updateDoc(doc(db, 'customsConts', c.id), { laneSynced: c.customsLane });
}
