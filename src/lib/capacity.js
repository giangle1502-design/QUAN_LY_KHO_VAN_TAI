import { noCapacity } from './whGroups';
import { estPallets } from './stock';
// Sức chứa vị trí khi nhập hàng: cảnh báo dòng nhập vượt số pallet còn trống của vị trí
// và chia 1 dòng thành nhiều dòng, mỗi dòng không quá sức chứa vị trí để nhân viên chọn vị trí
const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
const EPS = 1e-6;

export const OVER_CAP_MSG = 'Số lượng nhập vượt quá giới hạn vị trí';
export const OVER_CAP_CONFIRM = 'Xác nhận nhập vượt giới hạn';

// Mỗi dòng → { location, capacity, free (còn trống cho dòng này, đã trừ các dòng phía trên cùng vị trí), need, over }
// Kho / kho chung tích "Không cần sức chứa" (cảng, mua nội địa, 3PL): không kiểm tra
// itemMap (tùy chọn): dòng chưa ghi pallet thì quy đổi từ kg / bao theo quy cách mã hàng.
// Dòng người dùng đã trả lời "Có" ở câu hỏi vượt vị trí (overAck = vị trí|số pallet lúc hỏi): không tính là vượt.
export const overAckKey = (l, need) => `${l.location}|${r3(need)}`;
export function capacityCheck(lines, locations, itemMap) {
  if (locations.length && noCapacity(locations[0].warehouse)) return lines.map(() => null);
  const byCode = new Map(locations.map((x) => [x.code, x]));
  const used = new Map();
  return lines.map((l) => {
    const loc = l.location && byCode.get(l.location);
    const need = itemMap ? estPallets(itemMap.get(l.item), l) : n(l.pallets);
    if (!loc || !n(loc.capacity) || need <= 0) return null;
    const before = used.get(loc.code) || 0;
    used.set(loc.code, before + need);
    const free = Math.max(0, r3(n(loc.capacity) - n(loc.currentPallets) - before));
    const over = need > free + EPS;
    const acked = over && l.overAck === overAckKey(l, need);
    return { location: loc.code, capacity: n(loc.capacity), free, need, over: over && !acked, acked };
  });
}

export const OVER_LOC_ASK = 'Vượt quá vị trí, bạn có tiếp tục nhập không?';

// Trả lời "Không": vị trí đã chọn nhận đúng số pallet còn trống (làm tròn xuống), phần còn lại sang 1 dòng mới
// để trống vị trí cho người dùng chọn tiếp (chọn vị trí dòng mới lại hỏi như trên, đến khi hết số lượng).
// Vị trí không còn chỗ cho 1 pallet: bỏ chọn vị trí, giữ nguyên dòng.
export function fillToLocation(line, info) {
  const total = n(info?.need);
  const first = Math.floor(n(info?.free) + EPS);
  if (!info || total <= 0) return [line];
  const { overAck, ...base } = line; // eslint-disable-line no-unused-vars
  if (first <= 0) return [{ ...base, location: '' }];
  const kg = n(line.kg), bags = n(line.bags);
  const k = first / total;
  const pk = r3(kg * k), pb = r3(bags * k);
  const { plannedKg, kgTxt, ...rest } = base; // eslint-disable-line no-unused-vars
  const head = { ...rest, ...(plannedKg != null ? { plannedKg } : {}), pallets: first,
    kg: line.kg === '' ? '' : pk, bags: line.bags === '' ? '' : pb };
  const tail = { ...rest, location: '', pallets: r3(total - first),
    kg: line.kg === '' ? '' : r3(kg - pk), bags: line.bags === '' ? '' : r3(bags - pb) };
  return [head, tail];
}

// Chọn vị trí cho dòng i: vượt chỗ trống thì hỏi OVER_LOC_ASK. ask(msg) → true (Có: giữ nguyên) / false (Không: tự chia dòng)
export function chooseLocationAt(lines, i, location, locations, itemMap, ask) {
  const next = lines.map((l, j) => (j === i ? { ...l, location } : l));
  const info = location ? capacityCheck(next, locations, itemMap)[i] : null;
  if (!info?.over) return next;
  const line = next[i];
  const msg = `${OVER_LOC_ASK}\n\nVị trí ${location} còn trống ${r3(info.free)}/${info.capacity} pallet, dòng này ${r3(info.need)} pallet.\n\n`
    + `OK = vẫn nhập hết vào ${location}\n`
    + (Math.floor(info.free + EPS) > 0 ? `Cancel = nhập ${Math.floor(info.free + EPS)} pallet vào ${location}, phần còn lại sang dòng mới để chọn vị trí khác` : `Cancel = bỏ chọn ${location} (đã đầy), chọn vị trí khác`);
  if (ask(msg)) return next.map((l, j) => (j === i ? { ...l, overAck: overAckKey(line, info.need) } : l));
  return [...next.slice(0, i), ...fillToLocation(line, info), ...next.slice(i + 1)];
}

// Chia dòng: dòng đầu giữ vị trí đã chọn với số pallet còn trống, phần còn lại chia thành
// các dòng ≤ sức chứa vị trí, để trống vị trí cho nhân viên chọn. Kg, số bao chia theo tỷ lệ pallet.
export function splitByCapacity(line, info) {
  const total = n(info?.need) || n(line.pallets);
  if (!info || !info.over || total <= 0 || info.capacity <= 0) return [line];
  const parts = [];
  const first = Math.floor(info.free + EPS);
  if (first > 0) parts.push({ pallets: first, location: line.location });
  let left = r3(total - first);
  while (left > EPS) {
    const p = Math.min(info.capacity, left);
    parts.push({ pallets: r3(p), location: '' });
    left = r3(left - p);
  }
  const kg = n(line.kg), bags = n(line.bags);
  let kgLeft = kg, bagsLeft = bags;
  return parts.map((p, i) => {
    const last = i === parts.length - 1;
    const k = p.pallets / total;
    const pk = last ? r3(kgLeft) : r3(kg * k);
    const pb = last ? r3(bagsLeft) : r3(bags * k);
    kgLeft -= pk; bagsLeft -= pb;
    const { plannedKg, kgTxt, ...rest } = line;
    return { ...rest, ...(i === 0 && plannedKg != null ? { plannedKg } : {}), location: p.location,
      pallets: p.pallets, kg: line.kg === '' ? '' : pk, bags: line.bags === '' ? '' : pb };
  });
}

// Vị trí đang có hàng nhưng số pallet ghi trên vị trí thấp hơn tồn thực tế (VD phiếu nhập cũ chỉ ghi kg, không ghi pallet):
// lấy số pallet theo tồn (quy đổi kg / bao theo quy cách mã hàng) để danh sách chọn vị trí, cảnh báo sức chứa không báo "trống" sai.
// stockRows: tồn của kho đang thao tác (kho thuộc kho chung: tồn mọi kho pháp nhân dùng chung vị trí); itemMap: mã hàng → bản ghi
export function withStockOccupancy(locations, stockRows, itemMap) {
  const occ = new Map();
  for (const r of stockRows || []) {
    if (!r.location || (n(r.kg) <= EPS && n(r.bags) <= EPS && n(r.pallets) <= EPS)) continue;
    const o = occ.get(r.location) || { pallets: 0, kg: 0, items: new Map() };
    o.pallets = r3(o.pallets + estPallets(itemMap?.get(r.item), r));
    o.kg = r3(o.kg + Math.max(0, n(r.kg)));
    if (r.item) o.items.set(r.item, r3((o.items.get(r.item) || 0) + Math.max(0, n(r.kg))));
    occ.set(r.location, o);
  }
  if (!occ.size) return locations;
  return locations.map((l) => {
    const o = occ.get(l.code);
    if (!o) return l;
    // items: mã hàng đang chứa ở vị trí (nhiều kg trước) — hiện trong ô chọn vị trí, tìm theo mã hàng, cảnh báo khác mã
    const items = [...o.items.entries()].sort((a, b) => b[1] - a[1]).map(([code]) => code);
    return { ...l, currentPallets: Math.max(n(l.currentPallets), o.pallets), stockKg: o.kg, items };
  });
}

export const DIFF_ITEM_MSG = 'Vị trí này không cùng mã hàng, bạn có muốn nhập vào không';
// Vị trí đang chứa mã hàng khác với mã của dòng (vị trí trống hoặc chưa chọn mã: không tính)
export const otherItemsAt = (loc, item) => (!loc || !item || !loc.items?.length || loc.items.includes(item) ? null : loc.items);

// Vị trí có tính sức chứa (khai báo sức chứa, kho không tích "Không cần sức chứa")
export const hasCapacity = (loc) => !!loc && n(loc.capacity) > 0 && !noCapacity(loc.warehouse);
