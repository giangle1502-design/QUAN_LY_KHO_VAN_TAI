import { doc, getDoc, runTransaction, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { printsLabels } from './whGroups';

// ============================================================================
// Mã pallet hàng hóa (PL0000001, PL0000002…): mỗi pallet nhập vào kho có in nhãn (Kho Đức Hòa) được cấp 1 mã tăng dần,
// không bao giờ cấp lại. Dòng tồn `stock/{…}` giữ danh sách pallet đang nằm trong dòng đó:
//   pids    = [{ id: 'PL0000001', kg: 1000 }, …]   (tổng kg ≤ kg của dòng tồn)
//   pidList = ['PL0000001', …]                     (để tra 1 mã pallet bằng array-contains, dùng khi quét mã sau này)
// Mọi phiếu nhập / xuất / chuyển vị trí / đổi tình trạng / điều chỉnh đi qua applyEffects (lib/stock.js) và tự cập nhật pids:
//   - Phiếu nhập: mỗi nhãn = 1 mã (cấp khi in nhãn ở màn Nhận hàng, hoặc khi lưu phiếu).
//   - Xuất / chuyển: hệ thống tự chỉ định pallet (pallet nhỏ trước). Xuất lẻ: pallet giữ mã, chỉ trừ kg.
//   - Chuyển vị trí / đổi tình trạng: pallet nguyên giữ mã sang dòng mới; phần lẻ tách ra được cấp mã mới.
// Hiện mã pallet chỉ ghi trên hệ thống (không cần khớp pallet thực tế). Khi dùng máy quét, ô quét chỉ việc tra pidList.
// Bật / tắt: tính năng chạy khi có `counters/PALLET` (quản trị bấm "Bật mã pallet" ở trang Mã pallet hàng hóa
// sau khi dán quy tắc Firestore mới). Chưa bật: mọi phiếu chạy như cũ, không ghi pids.
// ============================================================================

export const PID_COUNTER = 'PALLET';
const EPS = 1e-6;
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;

export const fmtPid = (n) => `PL${String(n).padStart(7, '0')}`;
export const isPid = (s) => /^PL\d{7,}$/.test(String(s || '').trim().toUpperCase());
// Kho dùng mã pallet hàng hóa: kho có in nhãn pallet (Kho Đức Hòa)
export const usesPalletIds = (wh) => printsLabels(wh);

const counterRef = () => doc(db, 'counters', PID_COUNTER);

// Bộ cấp mã trong 1 giao dịch: đọc bộ đếm (phần đọc), cấp mã trong bộ nhớ, ghi bộ đếm ở cuối (phần ghi). null = chưa bật.
export async function palletAllocator(tx) {
  const snap = await tx.get(counterRef());
  if (!snap.exists()) return null;
  const start = Math.max(1, Number(snap.data().next) || 1);
  let next = start;
  return {
    take(k = 1) { const ids = []; for (let i = 0; i < k; i += 1) ids.push(fmtPid(next++)); return ids; },
    flush() { if (next !== start) tx.update(counterRef(), { next }); },
    get used() { return next - start; },
  };
}

// Giữ trước k mã (màn Nhận hàng in nhãn trước khi xác nhận: mã in trên nhãn = mã ghi vào tồn khi xác nhận)
export async function reservePalletIds(k) {
  if (!(k > 0)) return [];
  return runTransaction(db, async (tx) => {
    const a = await palletAllocator(tx);
    if (!a) return null;
    const ids = a.take(k);
    a.flush();
    return ids;
  });
}

export async function palletIdsOn() {
  try { return (await getDoc(counterRef())).exists(); } catch { return false; }
}
// Bật tính năng (quản trị). Quy tắc Firestore cũ không cho tạo bộ đếm với next = 1 → báo dán lại quy tắc.
export async function enablePalletIds(user) {
  try {
    await setDoc(counterRef(), { next: 1, on: true, createdAt: new Date().toISOString(), createdBy: user.email });
  } catch (e) {
    if (e.code === 'permission-denied') throw new Error('Firestore chưa cho phép bộ đếm mã pallet. Dán lại quy tắc Firestore mới (firestore.rules) ở Firebase Console → Firestore → Rules rồi bấm lại.');
    throw e;
  }
}

// ---------- Quy cách riêng của dòng nhập ----------
// Cùng mã hàng nhưng NCC giao / kho chất lại khác quy cách (VD hàng xá chất 8 lớp thay vì 12): dòng phiếu nhập ghi
// pack = { bagsPerLayer, layersPerPallet } (nút Fix ở ô Pallet). Chỉ dùng cho dòng đó, không đổi quy cách mã hàng.
export const hasPack = (line) => !!(num(line?.pack?.bagsPerLayer) && num(line?.pack?.layersPerPallet));
export function withPack(item, line) {
  if (!item || !hasPack(line)) return item;
  const { bagsPerLayer, layersPerPallet } = line.pack;
  const pw = num(bagsPerLayer) * num(layersPerPallet) * num(item.bagWeight);
  return { ...item, bagsPerLayer: num(bagsPerLayer), layersPerPallet: num(layersPerPallet), palletWeight: pw || null };
}

// ---------- Chia kg thành pallet ----------
// Kg của 1 pallet full theo quy cách mã hàng
export function fullPalletKg(item) {
  if (!item) return 0;
  return num(item.palletWeight) || num(item.bagsPerLayer) * num(item.layersPerPallet) * num(item.bagWeight);
}

// Chia 1 dòng phiếu nhập thành các pallet: mỗi pallet full 1 nhãn, phần lẻ 1 nhãn riêng
export function splitPallets(line, item0) {
  const item = withPack(item0, line);
  const kg = Math.abs(num(line.kg));
  const bags = Math.abs(num(line.bags));
  const per = fullPalletKg(item);
  const bagW = num(item?.bagWeight) || (bags ? kg / bags : 0);
  if (per > 0 && kg > 0) {
    const out = [];
    let left = kg;
    while (left > 0.001) {
      const k = Math.min(per, left);
      out.push({ kg: r3(k), bags: bagW ? Math.round(k / bagW) : '', full: k >= per - 0.001 });
      left -= k;
    }
    return out;
  }
  // Mã hàng chưa khai quy cách pallet: chia đều theo số pallet trên phiếu
  const n = Math.max(1, Math.ceil(Math.abs(num(line.pallets)) - 1e-9));
  return Array.from({ length: n }, () => ({ kg: r3(kg / n), bags: bags ? r3(bags / n) : '', full: true }));
}

// Chia kg thành các pallet `per` kg (pallet cuối là phần lẻ); per = 0 → đúng `count` pallet bằng nhau
export function splitKg(kg, per, count = 1) {
  if (!(kg > EPS)) return [];
  if (per > EPS) {
    const out = [];
    let left = kg;
    while (left > 0.001) { const k = Math.min(per, left); out.push(r3(k)); left -= k; }
    return out;
  }
  const c = Math.max(1, Math.round(count) || 1);
  return Array.from({ length: c }, () => r3(kg / c));
}

// Tồn hiện có chưa có mã: số pallet theo số pallet đang ghi ở dòng tồn (hoặc ước theo quy cách mã hàng)
export function migrateSplit(row, item) {
  const kg = num(row.kg) - sumKg(row.pids);
  if (kg <= 0.001) return [];
  const per = fullPalletKg(item);
  const cnt = Math.max(1, Math.ceil(num(row.pallets) - 0.05));
  // Quy cách khớp số pallet đang ghi: chia theo quy cách (pallet lẻ đúng kg); không khớp: chia đều theo số pallet
  if (per > 0 && Math.ceil(kg / per - 1e-6) === cnt) return splitKg(kg, per);
  if (!(num(row.pallets) > 0) && per > 0) return splitKg(kg, per);
  return splitKg(kg, 0, cnt);
}

export const sumKg = (pids) => (pids || []).reduce((a, p) => a + num(p.kg), 0);

// Lấy `kg` ra khỏi danh sách pallet của 1 dòng tồn. Hệ thống tự chỉ định: pallet nhỏ (lẻ) trước.
// Trả về pallet còn lại (giữ thứ tự cũ), pallet lấy nguyên (giữ mã) và phần cắt lẻ từ 1 pallet (pallet đó giữ mã, trừ kg).
export function takeFromPids(pids, kg) {
  const list = (pids || []).map((p, i) => ({ ...p, kg: num(p.kg), _i: i }));
  const order = [...list].sort((a, b) => a.kg - b.kg || a._i - b._i);
  let rem = num(kg);
  const taken = []; const cut = []; const gone = new Set();
  for (const p of order) {
    if (rem <= 0.001) break;
    if (p.kg <= rem + 0.001) { taken.push({ id: p.id, kg: r3(p.kg) }); gone.add(p._i); rem -= p.kg; }
    else { cut.push({ from: p.id, kg: r3(rem) }); p.kg = r3(p.kg - rem); rem = 0; }
  }
  const left = list.filter((p) => !gone.has(p._i)).map(({ _i, ...p }) => p); // eslint-disable-line no-unused-vars
  return { left, taken, cut };
}

// Danh sách pallet không được nhiều kg hơn dòng tồn: bớt từ pallet nhỏ
export function fitPids(pids, kg) {
  const over = sumKg(pids) - num(kg);
  if (over <= 0.001) return pids;
  return takeFromPids(pids, over).left;
}

// Cấp mã cho tồn đang có (chưa có mã): mỗi dòng tồn chia theo số pallet đang ghi ở vị trí (migrateSplit).
// Chạy từng gói dòng tồn trong giao dịch (đọc lại dòng tồn mới nhất). Trả về { rows, pallets }.
export async function assignExistingPids(stockIds, itemMap, user, onProgress) {
  const CHUNK = 60;
  let rows = 0; let pallets = 0;
  for (let i = 0; i < stockIds.length; i += CHUNK) {
    const chunk = stockIds.slice(i, i + CHUNK);
    const r = await runTransaction(db, async (tx) => {
      const a = await palletAllocator(tx);
      if (!a) throw new Error('Chưa bật mã pallet hàng hóa.');
      const snaps = [];
      for (const id of chunk) snaps.push(await tx.get(doc(db, 'stock', id)));
      const at = new Date().toISOString();
      const writes = [];
      for (const s of snaps) {
        if (!s.exists()) continue;
        const row = s.data();
        if (!usesPalletIds(row.warehouse)) continue;
        const parts = migrateSplit(row, itemMap.get(row.item));
        if (!parts.length) continue;
        const ids = a.take(parts.length);
        const pids = [...(Array.isArray(row.pids) ? row.pids : []), ...parts.map((kg, k) => ({ id: ids[k], kg }))];
        writes.push([s.ref, pids, parts.length]);
      }
      a.flush();
      for (const [ref, pids] of writes) tx.update(ref, { pids, pidList: pids.map((p) => p.id), pidsAssignedAt: at, updatedAt: at, updatedBy: user.email });
      return { rows: writes.length, pallets: writes.reduce((x, w) => x + w[2], 0) };
    });
    rows += r.rows; pallets += r.pallets;
    onProgress?.({ done: Math.min(stockIds.length, i + CHUNK), total: stockIds.length, rows, pallets });
  }
  return { rows, pallets };
}
