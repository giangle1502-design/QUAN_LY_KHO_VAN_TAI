import { collection, deleteField, doc, getDoc, getDocs, limit, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { createOrder, saveOrder, summarizeLines } from './orders';
import { ecountWarehouse, matchItem, matchParty } from './docScan';
import { customerSales, salesFor, typesOf } from './plasticSales';
import { notifyEcountChange, notifyOrder } from './chat';

// ============================================================================
// Đơn bán Ecount → SO (LE 07/12/2026). Robot (script Tampermonkey chạy trong trình duyệt đang mở Ecount,
// public/ecount-robot.user.js) đọc "Danh sách bán hàng", lọc kho xuất PLA / VAP - KHO ĐỨC HÒA 1, ghi mỗi phiếu bán
// thành 1 bản ghi ecountSales/{EC<yyyymmdd>-<số>} (Ngày-Số của Ecount là khóa duy nhất → không bao giờ tạo trùng).
// Robot chỉ được TẠO bản ghi mới (status 'new'), không sửa / đọc dữ liệu khác.
// Máy quản trị đang mở app tự chuyển bản ghi 'new' thành SO (EcountAutoSO trong Layout), trong cùng giao dịch
// đánh dấu bản ghi 'done' + số SO → 2 máy cùng mở cũng chỉ ra 1 SO. Thiếu mã khách / mã hàng / pháp nhân → 'error',
// quản trị thêm danh mục rồi bấm Thử lại ở trang /don-hang/ecount.
// Không điền giá bán (LE 06/12/2026). Đơn vị vận tải / số xe / tài xế chỉ là tạm, quản trị sửa lại trên SO.
// ============================================================================

export const ECOUNT_COLL = 'ecountSales';
export const ECOUNT_STATUS = {
  new: { label: 'Chờ tạo SO', cls: 'warn' },
  done: { label: 'Đã tạo SO', cls: 'ok' },
  error: { label: 'Thiếu dữ liệu', cls: 'bad' },
  skipped: { label: 'Bỏ qua', cls: '' },
};
export const newEcountQuery = () => query(collection(db, ECOUNT_COLL), where('status', '==', 'new'));

const norm = (s) => String(s ?? '').trim();
const up = (s) => norm(s).toUpperCase();
const num = (v) => {
  if (typeof v === 'number') return v;
  const s = norm(v).replace(/\s/g, '');
  if (!s) return 0;
  // Ecount VN hiển thị 1,950 / 197,500,000 / 71,175.5 → bỏ dấu phẩy ngăn nghìn
  return Number(s.replace(/,/g, '')) || 0;
};

// "BÙI NAM DAN, SỐ CCCD: 080088016776" → { driverName, idCard }; "Tran hữu Gplx 79004623…" → tên + số giấy tờ
export function parseDriver(text) {
  const t = norm(text).replace(/\s+/g, ' ');
  if (!t) return { driverName: '', idCard: '' };
  const id = (t.match(/(\d{9,12})/) || [])[1] || '';
  const name = t.split(/[,;:-]|\b(?:s[oố]\s*)?(?:cccd|cmnd|gplx|cmt)\b/i)[0].replace(/\d+/g, '').replace(/[\s.,;:-]+$/, '').trim();
  return { driverName: name || t, idCard: id };
}

// Số lượng theo đơn vị Ecount → kg
const toKg = (qty, unit) => {
  const u = up(unit);
  if (/^T(AN|ẤN|ON)?$/.test(u) || u === 'TẤN') return qty * 1000;
  return qty;
};

// Pháp nhân: mã Ecount PLA / VAP → mã trong danh mục (PLAC / VAPC), theo mã đúng, mã bắt đầu bằng, rồi theo tên
function matchCompany(rec, companies) {
  const act = companies.filter((c) => c.active !== false);
  const code = up(rec.companyCode);
  if (code) {
    const exact = act.find((c) => up(c.code) === code);
    if (exact) return exact;
    const pre = act.filter((c) => up(c.code).startsWith(code));
    if (pre.length === 1) return pre[0];
  }
  return matchParty({ name: rec.companyName }, act).rec || null;
}

function matchCarrier(rec, carriers) {
  const act = carriers.filter((c) => c.active !== false);
  const code = up(rec.carrier);
  if (!code) return null;
  return act.find((c) => up(c.code) === code) || matchParty({ name: rec.carrierName || rec.carrier }, act).rec || null;
}

// Danh sách bán hàng Ecount chỉ có tên hàng (chưa bật cột Mã mặt hàng): "Hạt nhựa nguyên sinh LLDPE 7420 D1-P [LLDPE FILM -CÓ PG]"
// → bỏ "Hạt nhựa nguyên sinh / tái sinh", phần [..], khoảng trắng → "LLDPE7420D1-P"; mã hàng dài nhất là phần đầu của chuỗi đó (LLDPE7420D) thắng.
// Không ra thì khớp theo tên (matchItem).
const compact = (s) => up(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/Đ/g, 'D')
  .replace(/^HAT NHUA (NGUYEN SINH|TAI SINH)\s*/, '').replace(/\[.*?\]/g, '').replace(/[^A-Z0-9-]/g, '');
export function itemFromName(name, items) {
  const act = items.filter((x) => x.active !== false);
  const c = compact(name);
  if (c) {
    const exact = act.find((x) => compact(x.code) === c);
    if (exact) return { rec: exact, how: 'name' };
    const pre = act.filter((x) => { const k = compact(x.code); return k.length >= 5 && c.startsWith(k); }).sort((a, b) => compact(b.code).length - compact(a.code).length);
    if (pre.length) return { rec: pre[0], how: 'name' };
  }
  const m = matchItem({ code: '', name: norm(name) }, act);
  return m.rec ? { rec: m.rec, how: 'name' } : m;
}

// Bản ghi Ecount → dữ liệu SO + danh sách vấn đề (problems: chặn tạo SO, warnings: vẫn tạo)
// cat: { companies, soldto, items, warehouses, carriers }
export function buildEcountSO(rec, cat) {
  const problems = []; const warnings = [];
  const co = matchCompany(rec, cat.companies || []);
  if (!co) problems.push(`Chưa có pháp nhân "${rec.companyCode || rec.companyName}" trong danh mục Công ty`);
  const custExact = (cat.soldto || []).find((c) => c.active !== false && up(c.code) === up(rec.custCode));
  const cust = custExact || (rec.custName ? matchParty({ name: rec.custName }, cat.soldto || []).rec : null);
  if (!cust) problems.push(`Chưa có khách hàng ${rec.custCode || ''} ${rec.custName ? `(${rec.custName})` : ''} trong danh mục Khách hàng`.replace(/\s+/g, ' '));
  else if (!custExact) warnings.push(`Khách hàng Ecount ${rec.custCode} → ${cust.code} (khớp theo tên)`);
  const whText = rec.whName || rec.whCode || '';
  // "PLA - KHO ĐỨC HÒA 1" → PLAD, "VAP - KHO ĐỨC HÒA 1" → VAPD (như OCR phiếu Ecount)
  const wh = ecountWarehouse(whText, cat.warehouses || []);
  if (!wh) warnings.push(`Không tìm thấy kho "${whText}" — SO để trống kho, chọn khi xuất`);
  const itemMap = new Map((cat.items || []).map((i) => [i.code, i]));
  const lines = [];
  (rec.lines || []).forEach((l, i) => {
    const m = l.item ? matchItem({ code: norm(l.item), name: norm(l.itemName) }, cat.items || []) : itemFromName(l.itemName, cat.items || []);
    const kg = toKg(num(l.qty), l.unit);
    if (!m.rec) { problems.push(`Dòng ${i + 1}: chưa có mã hàng ${l.item || l.itemName} trong danh mục Mã hàng`); return; }
    if (m.how !== 'exact') warnings.push(`Dòng ${i + 1}: ${l.item ? `mã Ecount ${l.item}` : `tên "${l.itemName}"`} → ${m.rec.code} (khớp gần đúng, kiểm tra lại)`);
    if (!(kg > 0)) { problems.push(`Dòng ${i + 1}: số lượng ${l.qty || '(trống)'} không hợp lệ`); return; }
    const lot = norm(l.lot);
    // Lot Ecount dạng "KTC-LLDPE7420D": phần đầu là tình trạng hàng (KTC / DGC)
    const tthh = (lot.match(/^(KTC|DGC)\b/i) || [])[1]?.toUpperCase() || '';
    lines.push({
      item: m.rec.code, itemName: m.rec.name || l.itemName || '', qtyKg: kg, dueDate: rec.ioDate || '',
      warehouse: wh?.code || '', shipCode: '', goodsStatus: tthh, note: lot ? `Lot Ecount: ${lot}` : '',
    });
  });
  if (!lines.length && !problems.length) problems.push('Phiếu Ecount không có dòng hàng');
  const car = matchCarrier(rec, cat.carriers || []);
  if (rec.carrier && !car) warnings.push(`Đơn vị vận tải ${rec.carrier} chưa có trong danh mục — ghi tạm tên`);
  const drv = parseDriver(rec.driver);
  // Sale phụ trách: theo khách hàng + loại hạt nhựa của mã hàng (như form SO)
  const types = typesOf(lines.map((l) => l.item), itemMap);
  const sales = !cust ? '' : types.length === 1 ? salesFor(cust, types[0]) : customerSales(cust).length === 1 ? customerSales(cust)[0] : '';
  if (problems.length) return { problems, warnings, data: null };
  const data = {
    type: 'SO', company: co.code, date: rec.ioDate || new Date().toISOString().slice(0, 10), sales,
    partyCode: cust.code, partyName: cust.name || rec.custName || '',
    refNo: rec.soNo || rec.slipNo || '', tolerancePct: 0,
    note: `Tự tạo từ Ecount (robot) ${rec.ioDate || ''}-${rec.ioNo || ''}. Vận tải / số xe / tài xế là tạm, kiểm tra lại.`.replace(/\s+/g, ' '),
    ecount: {
      doc: 'SALE', robot: true, key: rec.id || '', soNo: rec.soNo || '', slipNo: rec.slipNo || '', ioDate: rec.ioDate || '', ioNo: rec.ioNo || '',
      companyCode: rec.companyCode || '', whName: rec.whName || '', custCode: rec.custCode || '',
      carrier: rec.carrier || '', plate: rec.plate || '', driver: rec.driver || '',
    },
    lines, ...summarizeLines(lines),
    transport: {
      contNo: '', carrier: car?.code || '', carrierName: car?.name || rec.carrierName || rec.carrier || '',
      plate: norm(rec.plate), driverName: drv.driverName, idCard: drv.idCard, driverPhone: '',
    },
  };
  return { problems, warnings, data };
}

// Tạo SO cho 1 bản ghi (chỉ khi còn 'new'); trả về số SO, hoặc null nếu máy khác đã làm / thiếu dữ liệu
export async function convertEcountSale(rec, cat, user) {
  const ref = doc(db, ECOUNT_COLL, rec.id);
  const { problems, warnings, data } = buildEcountSO(rec, cat);
  const at = new Date().toISOString();
  if (!data) {
    await updateDoc(ref, { status: 'error', problems, warnings, checkedAt: at, checkedBy: user.email });
    return null;
  }
  // Phiếu giao hàng (PXK…) đã có SO lập tay / từ ảnh Ecount → không tạo thêm
  if (rec.slipNo) {
    const dup = await getDocs(query(collection(db, 'orders'), where('ecount.slipNo', '==', rec.slipNo), limit(1)));
    if (!dup.empty) {
      await updateDoc(ref, { status: 'skipped', soId: dup.docs[0].id, problems: [], warnings: [`Phiếu ${rec.slipNo} đã có ${dup.docs[0].id} (lập trước đó) — không tạo thêm`], checkedAt: at, checkedBy: user.email });
      return null;
    }
  }
  // SO lập tay (không có ecount.slipNo): trùng Số SO Ecount ở Số tham chiếu → Bỏ qua;
  // cùng khách + ngày + tổng kg → Bỏ qua kèm cảnh báo "có thể trùng". Quản trị bấm ↻ Thử lại để vẫn tạo (force).
  if (!rec.force) {
    const dupNote = await findManualDuplicate(rec, data);
    if (dupNote) {
      await updateDoc(ref, { status: 'skipped', soId: dupNote.id, problems: [], warnings: [dupNote.msg], checkedAt: at, checkedBy: user.email });
      return null;
    }
  }
  let id = null;
  try {
    id = await createOrder(data, user, {}, {
      read: async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists() || s.data().status !== 'new') throw new Error('ECOUNT_SKIP');
        return null;
      },
      write: (tx, soId) => tx.update(ref, { status: 'done', soId, problems: [], warnings, doneAt: at, doneBy: user.email }),
    });
  } catch (e) {
    if (e.message === 'ECOUNT_SKIP') return null;
    throw e;
  }
  notifyOrder(id, data, user);
  return id;
}

const liveSO = (d) => d.type === 'SO' && d.status !== 'cancelled';
const totalKg = (lines) => Math.round((lines || []).reduce((s, l) => s + (Number(l.qtyKg) || 0), 0) * 1000) / 1000;

// Tìm SO đã lập tay cho cùng phiếu Ecount: { id, msg } hoặc null
export async function findManualDuplicate(rec, data) {
  const soNo = norm(rec.soNo);
  if (soNo) {
    const byRef = await getDocs(query(collection(db, 'orders'), where('refNo', '==', soNo), limit(5)));
    // Bỏ qua SO do robot tạo: 1 SO Ecount có thể tách nhiều phiếu giao (VAP + PLA) — mỗi phiếu 1 SO, đã chống trùng theo Ngày-Số
    const hit = byRef.docs.find((d) => liveSO(d.data()) && !d.data().ecount?.robot);
    if (hit) return { id: hit.id, msg: `Số SO Ecount ${soNo} đã có ${hit.id} (lập tay) — không tạo thêm` };
  }
  const same = await getDocs(query(collection(db, 'orders'), where('partyCode', '==', data.partyCode), where('date', '==', data.date), limit(50)));
  const kg = totalKg(data.lines);
  const hit = same.docs.find((d) => liveSO(d.data()) && !d.data().ecount?.robot && totalKg(d.data().lines) === kg);
  if (hit) return { id: hit.id, msg: `Có thể trùng ${hit.id} (cùng khách ${data.partyCode}, ngày ${data.date}, ${kg} kg) — nếu không trùng bấm ↻ Thử lại để vẫn tạo SO` };
  return null;
}

// force: bỏ qua kiểm tra trùng SO lập tay (dùng khi quản trị bấm ↻ Thử lại trên phiếu Bỏ qua)
export const retryEcountSale = (id, user, force = false) => updateDoc(doc(db, ECOUNT_COLL, id), { status: 'new', force, retryAt: new Date().toISOString(), retryBy: user.email });
export const skipEcountSale = (id, user) => updateDoc(doc(db, ECOUNT_COLL, id), { status: 'skipped', skippedAt: new Date().toISOString(), skippedBy: user.email });

// ============================================================================
// Phiếu Ecount đã gửi bị sửa (robot ghi bản mới vào 'pending', pendingState 'new') — máy quản trị xử lý:
// - chưa tạo SO: cập nhật bản ghi (Thiếu dữ liệu thì thử tạo lại)
// - đã có SO, kho chưa lập phiếu xuất: tự sửa SO + ghi lịch sử
// - kho đã lập phiếu xuất / in phiếu soạn: không tự sửa — chuông + tin nhắn + dải đỏ trên SO và phiếu xuất
// ============================================================================
export const changedEcountQuery = () => query(collection(db, ECOUNT_COLL), where('pendingState', '==', 'new'));

const qtyText = (v) => norm(v) || '(trống)';
export function ecountDiffText(a, b) {
  const out = [];
  const la = a.lines || []; const lb = b.lines || [];
  for (let i = 0; i < Math.max(la.length, lb.length); i += 1) {
    const x = la[i] || {}; const y = lb[i] || {};
    const pre = Math.max(la.length, lb.length) > 1 ? `Dòng ${i + 1}: ` : '';
    if (norm(x.item) !== norm(y.item) || norm(x.itemName) !== norm(y.itemName)) out.push(`${pre}mã hàng ${norm(x.item || x.itemName) || '(trống)'} → ${norm(y.item || y.itemName) || '(trống)'}`);
    if (num(x.qty) !== num(y.qty) || norm(x.unit) !== norm(y.unit)) out.push(`${pre}số lượng ${qtyText(x.qty)} ${norm(x.unit)} → ${qtyText(y.qty)} ${norm(y.unit)}`.replace(/\s+/g, ' '));
    if (norm(x.lot) !== norm(y.lot)) out.push(`${pre}lot ${norm(x.lot) || '(trống)'} → ${norm(y.lot) || '(trống)'}`);
  }
  if (norm(a.whName) !== norm(b.whName)) out.push(`kho ${norm(a.whName)} → ${norm(b.whName)}`);
  if (norm(a.custCode) !== norm(b.custCode)) out.push(`khách ${norm(a.custCode)} → ${norm(b.custCode)}`);
  if (norm(a.soNo) !== norm(b.soNo)) out.push(`số SO Ecount ${norm(a.soNo)} → ${norm(b.soNo)}`);
  return out.join('; ');
}
// Vận tải (đơn vị vận tải, số xe, tài xế) đổi trên Ecount
const TR_LABEL = { carrier: 'đơn vị vận tải', plate: 'số xe', driver: 'tài xế' };
const plateKey = (s) => up(s).replace(/[\s.-]/g, '');
const sameTr = (k, x, y) => (k === 'plate' ? plateKey(x) === plateKey(y) : up(x).replace(/\s+/g, ' ') === up(y).replace(/\s+/g, ' '));
export function ecountTransportDiff(a, b) {
  return ['carrier', 'plate', 'driver'].filter((k) => !sameTr(k, a[k], b[k]))
    .map((k) => `${TR_LABEL[k]} ${norm(a[k]) || '(trống)'} → ${norm(b[k]) || '(trống)'}`).join('; ');
}

// Ecount đổi xe / tài xế / đơn vị vận tải: cập nhật SO, phiếu xuất, chuyến chưa đăng ký — chỉ ô còn đúng giá trị Ecount cũ
// (hoặc trống). Ô quản trị đã tự sửa, chuyến xe đã đăng ký / vào cổng, chuyến của đơn vị vận tải khác: không ghi đè, báo lại.
const TR_DONE = ['completed', 'cancelled'];
async function applyTransport(order, oldRec, newRec, cat, user, reason) {
  const car = (r) => matchCarrier(r, cat.carriers || []);
  const oc = car(oldRec); const nc = car(newRec);
  const od = parseDriver(oldRec.driver); const nd = parseDriver(newRec.driver);
  const old = { carrier: oc?.code || norm(oldRec.carrier), plate: norm(oldRec.plate), driverName: od.driverName, idCard: od.idCard };
  const nw = { carrier: nc?.code || '', carrierName: nc?.name || norm(newRec.carrier), plate: norm(newRec.plate), driverName: nd.driverName, idCard: nd.idCard };
  const carChanged = !sameTr('carrier', oldRec.carrier, newRec.carrier);
  const keys = ['plate', 'driverName', 'idCard', ...(carChanged ? ['carrier'] : [])];
  const eq = (k, v) => (k === 'plate' ? plateKey(v) === plateKey(old[k]) : up(v) === up(old[k]));
  // Từng ô: trống hoặc còn giá trị Ecount cũ → ghi giá trị mới; khác → giữ, báo lại
  const plan = (cur) => {
    const patch = {}; const kept = [];
    for (const k of keys) {
      const v = norm(cur?.[k]);
      if (!v || eq(k, v)) { if (v !== nw[k]) patch[k] = nw[k]; if (k === 'carrier') patch.carrierName = nw.carrierName; } else if (v !== nw[k]) kept.push(`${k === 'carrier' ? 'đơn vị vận tải' : k === 'plate' ? 'số xe' : k === 'idCard' ? 'CCCD' : 'tài xế'} đang là ${v}`);
    }
    return { patch, kept };
  };
  const done = []; const warn = [];
  // SO
  const so = plan(order.transport || {});
  if (Object.keys(so.patch).length) {
    await saveOrder(order.id, { lines: order.lines, transport: { ...(order.transport || {}), ...so.patch } }, user, undefined, { reason, changes: Object.entries(so.patch).filter(([k]) => k !== 'carrierName').map(([k, v]) => `${k}: ${v || '(trống)'}`) });
    done.push(order.id);
  }
  if (so.kept.length) warn.push(`${order.id} quản trị đã sửa (${so.kept.join(', ')}) — giữ nguyên`);
  // Chuyến xe của SO
  const trips = (await getDocs(query(collection(db, 'trips'), where('orderIds', 'array-contains', order.id)))).docs
    .map((d) => ({ ...d.data(), id: d.id })).filter((t) => !TR_DONE.includes(t.status));
  const tripOf = new Map(trips.map((t) => [t.id, t]));
  const at = new Date().toISOString();
  for (const t of trips) {
    const tp = plan(t);
    delete tp.patch.carrier; delete tp.patch.carrierName; // chuyến thuộc 1 đơn vị vận tải: không đổi đơn vị
    if (carChanged && up(t.carrier) !== up(nw.carrier)) { warn.push(`chuyến ${t.id} đang giao ${t.carrier || '(chưa có)'}, Ecount đổi sang ${newRec.carrier || '(trống)'}`); continue; }
    if (!Object.keys(tp.patch).length) { if (tp.kept.length) warn.push(`chuyến ${t.id}: ${tp.kept.join(', ')} — giữ nguyên`); continue; }
    if (t.status !== 'planned') { warn.push(`chuyến ${t.id} xe đã đăng ký / vào cổng (${t.plate || 'chưa có số xe'}) — không tự đổi`); continue; }
    await updateDoc(doc(db, 'trips', t.id), { ...tp.patch, updatedAt: at, updatedBy: user.email,
      history: [...(t.history || []), { at, by: user.email, byName: user.name, action: reason }] });
    done.push(t.id);
    if (tp.kept.length) warn.push(`chuyến ${t.id}: ${tp.kept.join(', ')} — giữ nguyên`);
  }
  // Phiếu xuất của SO
  const slips = (await getDocs(query(collection(db, 'movements'), where('orderId', '==', order.id)))).docs
    .map((d) => ({ ...d.data(), id: d.id })).filter((m) => m.type === 'out' && m.status !== 'cancelled');
  for (const m of slips) {
    const t = m.tripId ? tripOf.get(m.tripId) : null;
    if (t && t.status !== 'planned') continue; // đã báo ở chuyến
    const mp = plan(m);
    if (t) { delete mp.patch.carrier; delete mp.patch.carrierName; }
    if (Object.keys(mp.patch).length) { await updateDoc(doc(db, 'movements', m.id), { ...mp.patch, updatedAt: at, updatedBy: user.email }); done.push(m.id); }
    if (mp.kept.length) warn.push(`phiếu ${m.id}: ${mp.kept.join(', ')} — giữ nguyên`);
  }
  return { done, warn, slips };
}

const PENDING_KEYS = ['lines', 'whName', 'companyCode', 'companyName', 'custCode', 'custName', 'soNo', 'slipNo', 'carrier', 'plate', 'driver'];

// Dòng SO mới: giữ số dòng + các trường đã nhập thêm, thay mã hàng / số lượng / TTHH (và kho nếu Ecount đổi kho)
function mergeOrderLines(cur, next, whChanged) {
  return next.map((l, i) => {
    const o = cur[i];
    if (!o) return l;
    return { ...o, item: l.item, itemName: l.itemName, qtyKg: l.qtyKg, goodsStatus: l.goodsStatus || o.goodsStatus || '', note: l.note || o.note || '',
      ...(whChanged ? { warehouse: l.warehouse || '' } : {}) };
  });
}

export async function applyEcountChange(rec, cat, user) {
  const ref = doc(db, ECOUNT_COLL, rec.id);
  const p = rec.pending || {};
  const merged = { ...rec, ...Object.fromEntries(PENDING_KEYS.filter((k) => k in p).map((k) => [k, p[k]])) };
  const mainText = ecountDiffText(rec, merged);
  const trText = ecountTransportDiff(rec, merged);
  const text = [mainText, trText].filter(Boolean).join('; ');
  const at = new Date().toISOString();
  const newData = Object.fromEntries(PENDING_KEYS.map((k) => [k, merged[k] ?? '']));
  const base = { ...newData, pending: deleteField(), changedAt: rec.changedAt || at, appliedAt: at, appliedBy: user.email };
  const logOf = (how) => ({ changeLog: [...(rec.changeLog || []), { at, text: text || '(không đổi nội dung chính)', how, by: user.email }].slice(-20) });
  if (!text) { await updateDoc(ref, { ...base, pendingState: 'same' }); return 'same'; }
  // Chưa có SO: chỉ cập nhật bản ghi
  if (rec.status !== 'done' || !rec.soId) {
    await updateDoc(ref, { ...base, ...logOf('Cập nhật phiếu (chưa có SO)'), pendingState: 'applied', ...(rec.status === 'error' ? { status: 'new', retryAt: at } : {}) });
    return 'record';
  }
  const oSnap = await getDoc(doc(db, 'orders', rec.soId));
  const order = oSnap.exists() ? { ...oSnap.data(), id: oSnap.id } : null;
  if (!order || order.status === 'cancelled') {
    await updateDoc(ref, { ...base, ...logOf(`SO ${rec.soId} ${order ? 'đã hủy' : 'không còn'} — không sửa`), pendingState: 'applied' });
    return 'record';
  }
  // Vận tải đổi: cập nhật SO / chuyến / phiếu xuất (không ghi đè ô quản trị đã sửa)
  let tr = { done: [], warn: [] };
  if (trText) {
    try { tr = await applyTransport(order, rec, merged, cat, user, `Ecount đổi vận tải phiếu ${rec.id}: ${trText}`); } catch (e) { tr.warn.push(`không cập nhật được vận tải: ${e.message}`); }
  }
  const trNote = tr.done.length ? ` · đã cập nhật vận tải ${tr.done.join(', ')}` : '';
  if (!mainText) {
    if (!tr.warn.length) { await updateDoc(ref, { ...base, ...logOf(`Tự cập nhật vận tải${trNote}`), pendingState: 'applied' }); return 'transport'; }
  }
  const freshSnap = await getDoc(doc(db, 'orders', order.id));
  if (freshSnap.exists()) Object.assign(order, freshSnap.data(), { id: order.id });
  const slips = (await getDocs(query(collection(db, 'movements'), where('orderId', '==', order.id)))).docs
    .map((d) => ({ ...d.data(), id: d.id })).filter((m) => m.type === 'out' && m.status !== 'cancelled');
  const { problems, data } = buildEcountSO(merged, cat);
  let failed = '';
  let fixed = '';
  if (mainText && !slips.length && data) {
    const lines = mergeOrderLines(order.lines || [], data.lines, norm(rec.whName) !== norm(merged.whName));
    try {
      await saveOrder(order.id, { lines, ...summarizeLines(lines), refNo: data.refNo || order.refNo || '' }, user, undefined,
        { reason: `Ecount sửa phiếu ${rec.id}: ${text}` });
      if (!tr.warn.length) {
        await updateDoc(ref, { ...base, ...logOf(`Tự sửa ${order.id}${trNote}`), pendingState: 'applied' });
        return 'order';
      }
      fixed = `đã tự sửa hàng / số lượng trên ${order.id}`;
    } catch (e) { failed = e.message; }
  }
  // Đã lập phiếu xuất (tồn đã trừ) / đã in phiếu soạn / không tự sửa được: cảnh báo, quản trị xử lý tay
  const printed = slips.filter((m) => m.pickPrintedAt);
  const why = [
    fixed,
    !mainText || fixed ? '' : printed.length ? `kho đã in phiếu soạn ${printed.map((m) => `${m.id} lúc ${m.pickPrintedAt.slice(11, 16)} ${m.pickPrintedAt.slice(8, 10)}/${m.pickPrintedAt.slice(5, 7)}${m.pickPrintedByName || m.pickPrintedBy ? ` (${m.pickPrintedByName || m.pickPrintedBy})` : ''}`).join(', ')}`
      : slips.length ? `đã lập phiếu xuất ${slips.map((m) => m.id).join(', ')} (chưa in phiếu soạn)` : '',
    failed ? `không tự sửa được SO: ${failed}` : '',
    tr.warn.length ? `vận tải: ${tr.warn.join('; ')}` : '',
    trNote ? trNote.slice(3) : '',
    problems.length ? problems.join('; ') : '',
  ].filter(Boolean).join(' · ');
  const change = { key: rec.id, text, why, at, slips: slips.map((m) => m.id), printed: printed.map((m) => m.id) };
  await updateDoc(doc(db, 'orders', order.id), { ecountChange: change });
  for (const m of slips) await updateDoc(doc(db, 'movements', m.id), { ecountChange: { ...change, orderId: order.id } }).catch(() => {});
  await updateDoc(ref, { ...base, ...logOf(`Cảnh báo — chờ xử lý tay${trNote}`), pendingState: 'warn', warnText: `${text} · ${why}` });
  await notifyEcountChange({
    id: rec.id, orderId: order.id, partyName: order.partyName, warehouse: slips[0]?.warehouse || order.warehouse || '', warehouses: [...new Set(slips.map((m) => m.warehouse).filter(Boolean))],
    detail: `${text}. ${why ? `${why[0].toUpperCase()}${why.slice(1)}. ` : ''}Kiểm tra lại trước khi soạn / xuất hàng.`,
    link: slips[0] ? `/kho/phieu/${slips[0].id}/soan` : `/don-hang?tab=SO&q=${order.id}`,
  }, user);
  return 'warn';
}

// Quản trị bấm "Đã xử lý" trên dải đỏ: tắt cảnh báo ở SO và các phiếu xuất
export async function resolveEcountChange(orderId, change, user) {
  const done = { ...change, resolvedAt: new Date().toISOString(), resolvedBy: user.email };
  if (orderId) await updateDoc(doc(db, 'orders', orderId), { ecountChange: done });
  for (const id of change.slips || []) await updateDoc(doc(db, 'movements', id), { ecountChange: { ...done, orderId } }).catch(() => {});
  if (change.key) await updateDoc(doc(db, ECOUNT_COLL, change.key), { pendingState: 'resolved', resolvedAt: done.resolvedAt, resolvedBy: user.email }).catch(() => {});
}
