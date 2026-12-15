import { collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { normPlate } from './utils';

// ============================================================================
// Chuẩn hóa số xe đã lưu (LE 15/12/2026): mọi số xe viết liền, chữ hoa, không khoảng trắng / gạch / chấm.
//  - Danh mục Xe: mã bản ghi + trường Biển số → dạng viết liền (bản ghi mã cũ chuyển sang mã mới, gộp nếu đã có)
//  - Chuyến xe, phiếu kho, đơn (Vận tải trên đơn), DO, Job, lịch sử số xe: trường plate / transport.plate
// Chỉ quản trị gốc. Chạy lại được bao nhiêu lần cũng được (bản ghi đã chuẩn thì bỏ qua).
// ============================================================================
const COLLS = ['trips', 'movements', 'orders', 'shipPlans', 'jobs', 'plateHistory'];

async function commitAll(ops, onProgress, label) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((f) => f(b));
    await b.commit();
    onProgress?.(`${label}: ${Math.min(i + 400, ops.length)}/${ops.length}`);
  }
}

export async function fixStoredPlates({ onProgress } = {}) {
  const out = { vehicles: 0, docs: {}, errors: [] };
  // 1) Danh mục Xe
  try {
    const snap = await getDocs(collection(db, 'vehicles'));
    const byId = new Map(snap.docs.map((d) => [d.id, d.data()]));
    const ops = [];
    for (const d of snap.docs) {
      const v = d.data();
      const k = normPlate(v.plate || d.id);
      if (!k) continue;
      if (d.id === k && v.plate === k) continue;
      if (d.id === k) { ops.push((b) => b.update(d.ref, { plate: k })); out.vehicles++; continue; }
      const target = byId.get(k);
      // Đã có bản ghi mã mới: giữ dữ liệu đang có, chỉ bổ sung trường còn trống
      const merged = { ...v, ...Object.fromEntries(Object.entries(target || {}).filter(([, x]) => x !== '' && x != null)), plate: k };
      byId.set(k, merged);
      ops.push((b) => { b.set(doc(db, 'vehicles', k), merged); b.delete(d.ref); });
      out.vehicles++;
    }
    await commitAll(ops, onProgress, 'Xe');
  } catch (e) { out.errors.push(`Xe: ${e.message}`); }
  // 2) Dữ liệu vận hành
  for (const c of COLLS) {
    try {
      const snap = await getDocs(collection(db, c));
      const ops = [];
      for (const d of snap.docs) {
        const x = d.data();
        const upd = {};
        if (typeof x.plate === 'string' && x.plate && x.plate !== normPlate(x.plate)) upd.plate = normPlate(x.plate);
        if (typeof x.transport?.plate === 'string' && x.transport.plate && x.transport.plate !== normPlate(x.transport.plate)) upd['transport.plate'] = normPlate(x.transport.plate);
        if (Object.keys(upd).length) ops.push((b) => b.update(d.ref, upd));
      }
      await commitAll(ops, onProgress, c);
      out.docs[c] = ops.length;
    } catch (e) { out.errors.push(`${c}: ${e.message}`); }
  }
  return out;
}
