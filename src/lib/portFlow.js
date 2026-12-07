// ============================================================================
// Luồng hàng mua từ file MUA (LE 07/12/2026):
//  1. PO nhập vào Kho chung theo cột ĐIỂM LẤY CONT (bảng contPickups: điểm lấy cont → Kho chung + vị trí),
//     kho pháp nhân trong Kho chung chọn theo pháp nhân của dòng (VAP → kho VAP của Kho Cảng…).
//  2. Lập PO xong: hệ thống tự ghi phiếu nhập PO tại kho chung / vị trí đó, lập STO về Kho Đức Hòa cùng pháp nhân
//     và ghi luôn phiếu xuất STO khỏi kho chung → hàng nằm ở "IB chờ nhập" của Kho Đức Hòa, thủ kho nhập theo STO như thường.
//  3. Chưa có điểm lấy cont / kho chung / vị trí: vẫn lập PO, ghi cảnh báo trên đơn (portFlow.warn) để người dùng bổ sung
//     rồi bấm "▶ Chạy tiếp" (runPortFlow chạy lại được, bước nào xong rồi thì bỏ qua).
// Trạng thái lưu ở đơn PO: portFlow = { pickup, groupName, carrier, carrierName, state: 'pending' | 'warn' | 'done', warn: [..],
//   lines: { l<số dòng>: { wh, loc, to, autoLoc, kg, pn, sto, stoLine, px } }, stos: [...] }
// ============================================================================
import { collection, doc, getDoc, getDocs, runTransaction, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { norm } from './utils';
import { db } from '../firebase';
import { createOrder, summarizeLines } from './orders';
import { postMovement } from './stock';
import { allGroups, companiesOfWh, locWh } from './whGroups';
import { destKey, MUA_WH } from './muaImport';
import { today } from './utils';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const round3 = (x) => Math.round(x * 1000) / 1000;
// Khóa so khớp tên: bỏ dấu, hoa / thường, khoảng trắng, gạch ("SP - ITC" = "SP-ITC" = "SPITC")
export const ck = (v) => destKey(v).replace(/ /g, '');
const noKho = (k) => k.replace(/^kho/, '');
export const lineKey = (no) => `l${no}`;

// Kho chung theo mã hoặc tên ("KHO CẢNG" → KHOCANG, "KHO SOTRANS CHỢ ĐỆM" → SOTRANS)
export function findGroup(text, groups = allGroups()) {
  const k = ck(text);
  if (!k) return null;
  const keys = (g) => [ck(g.code || g._id), ck(g.name)].filter(Boolean);
  const live = groups.filter((g) => g.active !== false);
  const hit = live.find((g) => keys(g).includes(k)) || live.find((g) => keys(g).some((x) => noKho(x) === noKho(k)));
  if (hit) return hit;
  let best = null; let bl = 0;
  for (const g of live) {
    for (const x of keys(g)) {
      const y = noKho(x);
      if (y.length >= 4 && (noKho(k).includes(y) || y.includes(noKho(k))) && y.length > bl) { best = g; bl = y.length; }
    }
  }
  return best;
}

// Kho pháp nhân của công ty trong Kho chung (ưu tiên kho có pháp nhân chính = công ty)
export function memberFor(group, co, warehouses) {
  const ms = (group?.members || []).map((c) => warehouses.find((w) => (w.code || w._id) === c)).filter((w) => w && w.active !== false);
  return ms.find((w) => String(w.company || '').trim() === co) || ms.find((w) => companiesOfWh(w).includes(co)) || null;
}

// Kho Đức Hòa nhận STO theo pháp nhân: VAP → VAPD, PLA → PLAD, DAM → DKDH (nếu có), không thì kho của công ty trong Kho chung Đức Hòa
export function duchoaFor(companyRead, co, warehouses, groups = allGroups()) {
  const pre = MUA_WH[companyRead] ? companyRead : Object.keys(MUA_WH).find((k) => String(co || '').toUpperCase().startsWith(k));
  const fixed = pre && MUA_WH[pre];
  if (fixed && warehouses.some((w) => (w.code || w._id) === fixed && w.active !== false)) return fixed;
  const g = groups.find((x) => /duchoa/.test(ck(x.code || x._id) + ck(x.name)));
  return (g && memberFor(g, co, warehouses)?.code) || '';
}

// Bảng tra: điểm lấy cont / nhà vận chuyển (khóa ck)
export const pickupMap = (rows) => new Map((rows || []).filter((r) => r.active !== false).map((r) => [ck(r.code || r._id), r]));
export const carrierAliasMap = (rows) => new Map((rows || []).map((r) => [ck(r.code || r._id), r]));

// Nhà vận chuyển trong file → đơn vị vận tải hệ thống
export function resolveCarrier(text, aliases, carriers) {
  const k = ck(text);
  if (!k || k === 'x') return null;
  const a = aliases.get(k);
  const code = a?.carrier || '';
  const c = carriers.find((x) => (x.code || x._id) === code) || carriers.find((x) => ck(x.code || x._id) === k) || carriers.find((x) => ck(x.name) === k);
  if (c) return { carrier: c.code || c._id, carrierName: c.name || '' };
  return code ? { carrier: code, carrierName: '' } : { missing: text };
}

// Kho chung không quản lý vị trí (3PL Sotrans, Linh Phát…): chưa có vị trí nào, hoặc chỉ có vị trí chung mang mã kho chung
export const noLocGroup = (locs, groupCode) => !locs.length || locs.every((l) => ck(l.code) === ck(groupCode));
// Điểm lấy cont của 1 dòng → { group, wh, loc, autoLoc, to, warn[] }
export function resolvePickup({ pickup, companyRead, company }, { pickups, groups = allGroups(), warehouses, locations }) {
  const warn = [];
  const out = { pickup: pickup || '', group: '', groupName: '', wh: '', loc: '', autoLoc: false, want: '', to: duchoaFor(companyRead, company, warehouses, groups), warn };
  if (!out.to) warn.push(`Chưa có kho Đức Hòa của pháp nhân ${company || companyRead || '?'} để lập STO`);
  if (!pickup) { warn.push('Dòng không ghi ĐIỂM LẤY CONT'); return out; }
  const m = pickups.get(ck(pickup));
  if (!m) { warn.push(`Điểm lấy cont "${pickup}" chưa có trong bảng Điểm lấy cont`); return out; }
  const g = findGroup(m.group, groups);
  if (!g) { warn.push(`Kho chung "${m.group}" (điểm ${pickup}) chưa có trong danh mục Kho chung`); return out; }
  out.group = g.code || g._id; out.groupName = g.name || out.group;
  const w = company ? memberFor(g, company, warehouses) : null;
  if (!w) warn.push(`${out.groupName} chưa có kho của pháp nhân ${company || companyRead || '?'}`);
  else out.wh = w.code || w._id;
  const locs = (locations || []).filter((l) => l.warehouse === out.group || (g.members || []).includes(l.warehouse));
  const want = String(m.location || '').trim();
  if (want) {
    const hit = locs.find((l) => ck(l.code) === ck(want));
    if (hit) out.loc = hit.code;
    else { out.want = want; warn.push(`Vị trí "${want}" chưa có trong ${out.groupName}`); }
  } else if (noLocGroup(locs, out.group)) { out.loc = out.group; out.autoLoc = true; } // kho 3PL không quản lý vị trí: 1 vị trí chung mang mã kho chung (tự tạo)
  else warn.push(`Bảng Điểm lấy cont chưa ghi vị trí cho ${pickup}: chọn vị trí ở ${out.groupName}`);
  return out;
}

const pledgeeOf = async () => {
  try {
    const s = await getDocs(collection(db, 'pledgees'));
    return s.docs.map((d) => ({ code: d.id, ...d.data() })).find((p) => /tech|\btcb\b/i.test(`${p.code} ${p.name || ''}`))?.code || '';
  } catch { return ''; }
};
const bagsOf = (item, kg) => (n(item?.bagWeight) ? round3(kg / n(item.bagWeight)) : 0);

// Chạy (hoặc chạy tiếp) luồng của 1 PO: nhập kho chung → lập STO → xuất STO. Trả về { pn: [], sto: [], px: [] } các số phiếu / lệnh mới.
export async function runPortFlow(poId, user) {
  const ref = doc(db, 'orders', poId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error(`Không tìm thấy ${poId}.`);
  const po = { ...snap.data(), id: poId };
  if (po.type !== 'PO') throw new Error(`${poId} không phải đơn mua.`);
  if (po.status === 'cancelled') throw new Error(`${poId} đã hủy.`);
  const pf = po.portFlow || {};
  const L = { ...(pf.lines || {}) };
  const made = { pn: [], sto: [], px: [] };
  const setLine = async (no, patch) => {
    L[lineKey(no)] = { ...(L[lineKey(no)] || {}), ...patch };
    await updateDoc(ref, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`portFlow.lines.${lineKey(no)}.${k}`, v])));
  };
  const todo = (po.lines || []).filter((l) => !L[lineKey(l.no)]?.px);
  if (!todo.length) { await updateDoc(ref, { 'portFlow.state': 'done', 'portFlow.warn': [] }); return made; }

  // Kiểm tra đủ kho / vị trí / kho Đức Hòa
  const problems = [];
  const locIds = new Map();
  for (const l of todo) {
    const p = L[lineKey(l.no)] || {};
    const wh = p.wh || l.warehouse || '';
    const no = `Dòng ${l.no} (${l.item})`;
    if (!wh) { problems.push(`${no}: chưa có kho nhập trong kho chung`); continue; }
    if (!p.to) problems.push(`${no}: chưa có kho Đức Hòa nhận STO`);
    if (!p.loc) { problems.push(`${no}: chưa có vị trí nhập`); continue; }
    if (p.pn) continue;
    if (wh !== l.warehouse && n(l.doneKg) > 0) problems.push(`${no}: đã nhập ${l.doneKg} kg ở kho ${l.warehouse}, không chuyển luồng được`);
    const ids = [...new Set([`${locWh(wh)}__${p.loc}`, `${wh}__${p.loc}`])];
    let found = null;
    for (const id of ids) { if (!found && (await getDoc(doc(db, 'locations', id))).exists()) found = id; }
    if (!found && p.autoLoc) {
      const id = `${locWh(wh)}__${p.loc}`;
      await setDoc(doc(db, 'locations', id), { warehouse: locWh(wh), code: p.loc, currentPallets: 0, emptyBin: true, note: 'Vị trí chung tự tạo khi nhập PO từ file MUA (kho không quản lý vị trí)', createdAt: new Date().toISOString(), createdBy: user.email });
      found = id;
    }
    if (!found) problems.push(`${no}: vị trí "${p.loc}" chưa có trong kho chung ${locWh(wh)}`);
    else locIds.set(l.no, found);
  }
  if (problems.length) {
    await updateDoc(ref, { 'portFlow.state': 'warn', 'portFlow.warn': problems });
    throw new Error(problems.join('. '));
  }

  const date = today();
  const items = new Map();
  for (const l of todo) if (!items.has(l.item)) items.set(l.item, (await getDoc(doc(db, 'items', l.item))).data() || {});
  const needPledgee = todo.some((l) => l.goodsStatus === 'HTC');
  const pledgee = needPledgee ? await pledgeeOf() : '';
  const groupBy = (ls, key) => { const m = new Map(); for (const l of ls) { const k = key(l); if (!m.has(k)) m.set(k, []); m.get(k).push(l); } return m; };
  const st = (l) => l.goodsStatus || 'KTC';
  const conts = (ls) => [...new Set(ls.map((l) => l.contNo).filter(Boolean))].join(', ');
  const where0 = pf.groupName || 'kho chung';

  // 1. Phiếu nhập PO tại kho chung (mỗi kho 1 phiếu)
  const needPn = todo.filter((l) => !L[lineKey(l.no)]?.pn);
  for (const [wh, ls] of groupBy(needPn, (l) => L[lineKey(l.no)].wh || l.warehouse)) {
    // PO còn ghi kho cũ (Đức Hòa) mà chưa nhập: đổi kho dòng đơn sang kho chung trước khi ghi phiếu
    const fix = ls.filter((l) => l.warehouse !== wh);
    if (fix.length) await setLineWarehouse(poId, Object.fromEntries(fix.map((l) => [l.no, wh])), user, 'Chuyển sang luồng Kho chung (nhập file MUA)');
    const lines = ls.map((l) => {
      const kg = round3(Math.max(0, n(l.qtyKg) - n(l.doneKg)));
      return { orderLine: l.no, item: l.item, itemName: l.itemName || '', lot: '', mfgDate: '', expDate: '', inDate: date, location: L[lineKey(l.no)].loc,
        goodsStatus: st(l), pledgee: st(l) === 'HTC' ? pledgee : '', company: po.company || '', bags: bagsOf(items.get(l.item), kg), pallets: 0, kg };
    }).filter((x) => x.kg > 0);
    if (!lines.length) continue;
    const id = await postMovement({
      type: 'in', source: 'PO', warehouse: wh, company: po.company || '', date, tripId: '', partyCode: po.partyCode || '', partyName: po.partyName || '', shipCode: '', reason: '',
      note: `Tự ghi nhập ${where0} theo luồng file MUA (PO → STO về Kho Đức Hòa)`, orderId: po.id, orderRef: po.refNo || '', autoFlow: true,
      plate: '', carrier: '', carrierName: '', idCard: '', driverName: '', driverPhone: '', contNo: conts(ls), lines,
    }, user);
    made.pn.push(id);
    for (const x of lines) await setLine(x.orderLine, { pn: id, kg: x.kg, wh });
  }

  // 2. STO từ kho chung về Kho Đức Hòa (mỗi cặp kho 1 lệnh)
  const needSto = todo.filter((l) => L[lineKey(l.no)]?.pn && !L[lineKey(l.no)]?.sto);
  for (const [, ls] of groupBy(needSto, (l) => `${L[lineKey(l.no)].wh}>${L[lineKey(l.no)].to}`)) {
    const p0 = L[lineKey(ls[0].no)];
    const lines = ls.map((l) => ({ dueDate: l.dueDate || date, fromWarehouse: p0.wh, toWarehouse: p0.to, item: l.item, itemName: l.itemName || '',
      qtyKg: n(L[lineKey(l.no)].kg) || n(l.qtyKg), goodsStatus: l.goodsStatus || '', packing: l.packing || '', contNo: l.contNo || '',
      note: [`Từ ${po.id}`, l.contNo && `Cont ${l.contNo}`].filter(Boolean).join(' · ') }));
    const id = await createOrder({
      type: 'STO', company: po.company || '', date, tolerancePct: 0, partyCode: p0.to, partyName: `Chuyển đến kho ${p0.to}`, refNo: po.refNo || '',
      note: `Tự lập từ ${po.id} (file MUA): ${where0} → Kho Đức Hòa`, fromPo: po.id, autoFlow: true,
      lines, ...summarizeLines(lines, true), transport: { contNo: conts(ls), carrier: pf.carrier || '', carrierName: pf.carrierName || '' },
    }, user);
    made.sto.push(id);
    for (const [i, l] of ls.entries()) await setLine(l.no, { sto: id, stoLine: i + 1 });
  }

  // 3. Phiếu xuất STO khỏi kho chung → hàng đang chuyển, chờ Kho Đức Hòa nhập
  const needPx = todo.filter((l) => L[lineKey(l.no)]?.sto && !L[lineKey(l.no)]?.px);
  for (const [sto, ls] of groupBy(needPx, (l) => L[lineKey(l.no)].sto)) {
    const p0 = L[lineKey(ls[0].no)];
    const lines = ls.map((l) => {
      const p = L[lineKey(l.no)];
      const kg = n(p.kg) || n(l.qtyKg);
      return { orderLine: p.stoLine, item: l.item, itemName: l.itemName || '', lot: '', mfgDate: '', expDate: '', inDate: date, location: p.loc,
        goodsStatus: st(l), pledgee: st(l) === 'HTC' ? pledgee : '', company: po.company || '', bags: bagsOf(items.get(l.item), kg), pallets: 0, kg };
    });
    const id = await postMovement({
      type: 'out', warehouse: p0.wh, company: po.company || '', date, tripId: '', partyCode: p0.to, partyName: `Chuyển đến kho ${p0.to}`, shipCode: '', reason: '',
      note: `Tự xuất ${where0} theo ${sto} (từ ${po.id}, file MUA)`, orderId: sto, orderRef: po.refNo || '', autoFlow: true,
      plate: '', carrier: pf.carrier || '', carrierName: pf.carrierName || '', idCard: '', driverName: '', driverPhone: '', contNo: conts(ls), lines,
    }, user);
    made.px.push(id);
    for (const l of ls) await setLine(l.no, { px: id });
  }
  const at = new Date().toISOString();
  const stos = [...new Set(Object.values(L).map((x) => x.sto).filter(Boolean))];
  await updateDoc(ref, { 'portFlow.state': 'done', 'portFlow.warn': [], 'portFlow.stos': stos, 'portFlow.doneAt': at });
  return made;
}

// Đổi kho nhập của dòng PO chưa nhập (ghi lịch sử). lineWh = { số dòng: mã kho }
export async function setLineWarehouse(poId, lineWh, user, why) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, 'orders', poId);
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error(`Không tìm thấy ${poId}.`);
    const o = s.data();
    const ch = [];
    const lines = (o.lines || []).map((l) => {
      const to = lineWh[l.no];
      if (!to || to === l.warehouse) return l;
      if (n(l.doneKg) > 0) throw new Error(`${poId} dòng ${l.no} đã nhập ${l.doneKg} kg, không đổi kho được.`);
      ch.push(`Dòng ${l.no} (${l.item}): kho nhập ${l.warehouse || '–'} → ${to}`);
      const { whFromSlip, ...rest } = l;
      return { ...rest, warehouse: to };
    });
    if (!ch.length) return false;
    const at = new Date().toISOString();
    tx.update(ref, { lines, ...summarizeLines(lines), updatedAt: at, updatedBy: user.email,
      history: [...(o.history || []), { at, by: user.email, byName: user.name, action: why, changes: ch }] });
    return true;
  });
}

// Ghi kế hoạch luồng vào PO (sau khi lập / khi chuyển PO cũ / khi người dùng chọn lại kho, vị trí)
export async function savePortPlan(poId, plan, user) {
  const ref = doc(db, 'orders', poId);
  const s = await getDoc(ref);
  const cur = s.data()?.portFlow || {};
  const lines = { ...(cur.lines || {}) };
  for (const [k, v] of Object.entries(plan.lines || {})) lines[k] = { ...(lines[k] || {}), ...v };
  await updateDoc(ref, { portFlow: { ...cur, ...plan, lines, state: cur.state === 'done' ? 'done' : plan.warn?.length ? 'warn' : 'pending', warn: plan.warn || [],
    updatedAt: new Date().toISOString(), updatedBy: user.email } });
}

// PO lập từ file MUA đang ghi kho Đức Hòa (luồng cũ)
export const isMuaPo = (o) => o.type === 'PO' && /file MUA/i.test(String(o.note || ''));
export const inDuchoa = (o) => (o.lines || []).some((l) => /duchoa/.test(ck(locWh(l.warehouse || o.warehouse))) || ['VAPD', 'PLAD', 'DKDH'].includes(l.warehouse));

// Danh sách PO cần xem để chuyển luồng: { po, kind: 'received' | 'move' | 'other-day' }
export function legacyPlan(orders, dueDate) {
  return orders.filter((o) => isMuaPo(o) && o.status !== 'cancelled' && !o.portFlow?.lines && !o.portFlow?.keep && inDuchoa(o)).map((o) => {
    const got = (o.lines || []).reduce((a, l) => a + n(l.doneKg), 0);
    const due = (o.lines || []).map((l) => l.dueDate || o.dueDate || '').find(Boolean) || '';
    const kind = got > 0 ? 'received' : dueDate && due && due !== dueDate ? 'other-day' : 'move';
    return { po: o, got, due, kind };
  }).sort((a, b) => String(a.po.id).localeCompare(String(b.po.id)));
}


// Nạp file KHO - VANTAI.xlsx: sheet có cột ĐIỂM LẤY CONT / KHO CHUNG / VỊ TRÍ HỆ THỐNG → contPickups,
// sheet có cột NHÀ VẬN CHUYỂN / Vận chuyển hệ thống → carrierAliases. Kho chung ghi tên (KHO CẢNG) được đổi sang mã (KHOCANG).
export async function importMappingFile(file, { groups, carriers, email }) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const docId = (v) => String(v ?? '').trim().replace(/\//g, '_').toUpperCase();
  const warn = [];
  const writes = [];
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, defval: '' });
    const h = (rows[0] || []).map((x) => norm(x));
    const iP = h.indexOf('diem lay cont'); const iG = h.indexOf('kho chung'); const iL = h.findIndex((x) => x.startsWith('vi tri'));
    const iC = h.indexOf('nha van chuyen'); const iS = h.findIndex((x) => x.includes('he thong'));
    if (iP >= 0 && iG >= 0) {
      for (const r of rows.slice(1)) {
        const code = String(r[iP] || '').trim(); if (!code) continue;
        const g = findGroup(r[iG], groups);
        if (!g) warn.push(`Kho chung "${String(r[iG] || '').trim()}" chưa có`);
        writes.push(['contPickups', docId(code), { code: docId(code), group: g ? g.code || g._id : String(r[iG] || '').trim(), location: iL >= 0 ? String(r[iL] || '').trim() : '', active: true }]);
      }
    } else if (iC >= 0 && iS >= 0) {
      for (const r of rows.slice(1)) {
        const code = String(r[iC] || '').trim(); if (!code) continue;
        const want = String(r[iS] || '').trim();
        const c = carriers.find((x) => ck(x.code) === ck(want)) || carriers.find((x) => ck(x.name) === ck(want));
        if (!c) warn.push(`Đơn vị vận tải "${want}" chưa có`);
        writes.push(['carrierAliases', docId(code), { code: docId(code), carrier: c ? c.code : want }]);
      }
    }
  }
  if (!writes.length) throw new Error('File không có sheet nào có cột ĐIỂM LẤY CONT + KHO CHUNG hoặc NHÀ VẬN CHUYỂN + Vận chuyển hệ thống.');
  const at = new Date().toISOString();
  for (let i = 0; i < writes.length; i += 400) {
    const b = writeBatch(db);
    for (const [c, id, d] of writes.slice(i, i + 400)) b.set(doc(db, c, id), { ...d, updatedAt: at, updatedBy: email }, { merge: true });
    await b.commit();
  }
  const cnt = warn.reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map());
  return { pickups: writes.filter((w) => w[0] === 'contPickups').length, carriers: writes.filter((w) => w[0] === 'carrierAliases').length,
    warn: [...cnt].map(([w, c]) => (c > 1 ? `${w} (${c} dòng)` : w)) };
}
