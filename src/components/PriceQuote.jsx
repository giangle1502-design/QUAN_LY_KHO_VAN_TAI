import { useRef, useState } from 'react';
import { collection, doc, getDocs, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { exportTemplate, readFirstSheet, toNumber } from '../lib/excel';
import { norm, today } from '../lib/utils';
import { OPEN_STATUSES, leftKg } from '../lib/orders';

// ============================================================================
// Báo giá trên danh mục Mã hàng:
//  • 💲 File mẫu cập nhật giá: Mã hàng, Tên hàng, Tồn kho, Hàng đang về, Giá hiện tại, Giá mới
//    chỉ các mã đang có tồn kho HOẶC hàng đang về (PO chưa nhập hết) – LE 20/12/2026
//  • ⬆ Nhập giá: đọc cột Giá mới → ghi Giá hiện tại của mã hàng (giữ Giá trước, ngày, người cập nhật)
//    Mã KHÔNG có tồn và KHÔNG có hàng về → Giá bán = 0 (LE 20/12/2026). Giá bán đã gồm VAT.
// ============================================================================

const HEADS = ['Mã hàng', 'Tên hàng', 'Tồn kho (kg)', 'Hàng đang về (kg)', 'Giá hiện tại', 'Giá mới'];
const NOTES = [
  'Kiểu: Chữ.\nBẮT BUỘC (dùng để nhận diện mã hàng). Không sửa cột này.\nVí dụ: PP-1102K',
  'Kiểu: Chữ.\nChỉ để xem, nhập lại không đổi tên hàng.',
  'Kiểu: Số (kg).\nTồn kho mọi kho lúc tải file, chỉ để xem.',
  'Kiểu: Số (kg).\nSố lượng PO chưa nhập kho (hàng đang về) lúc tải file, chỉ để xem.',
  'Kiểu: Số.\nGiá bán đang lưu trên mã hàng, chỉ để xem (nhập lại không đọc cột này). Trống = chưa có giá.',
  'Kiểu: Số.\nKhông bắt buộc. Giá bán ĐÃ GỒM VAT. Ghi giá mới cần cập nhật. Để trống = giữ giá hiện tại.\nMã không có trong file (không tồn, không hàng về) sẽ về giá 0 khi nhập.\nDấu phẩy ngăn hàng nghìn, dấu chấm thập phân.\nVí dụ: 32,500.000',
];
const n = (v) => Number(v) || 0;

// Mã hàng đang có tồn kho / hàng đang về (đọc 1 lần khi bấm, không giữ kết nối)
async function loadLiveItems() {
  const stock = new Map();
  const inbound = new Map();
  const [st, po] = await Promise.all([getDocs(collection(db, 'stock')),
    getDocs(query(collection(db, 'orders'), where('type', '==', 'PO'), where('status', 'in', OPEN_STATUSES)))]);
  st.docs.forEach((d) => {
    const s = d.data();
    if (n(s.kg) > 0.001 || n(s.bags) > 0 || n(s.pallets) > 0) stock.set(s.item, (stock.get(s.item) || 0) + Math.max(n(s.kg), 0));
  });
  po.docs.forEach((d) => (d.data().lines || []).forEach((l) => { const k = leftKg(l); if (l.item && k > 0.001) inbound.set(l.item, (inbound.get(l.item) || 0) + k); }));
  return { stock, inbound, codes: new Set([...stock.keys(), ...inbound.keys()].filter(Boolean)) };
}

export function PriceQuoteButtons({ items, onMsg }) {
  const { email } = useApp();
  const fileRef = useRef();
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      const live = await loadLiveItems();
      const byCode = new Map(items.map((it) => [it.code || it._id, it]));
      const codes = [...live.codes].sort((a, b) => String(a).localeCompare(String(b), 'vi', { numeric: true }));
      if (!codes.length) return onMsg('', 'Không có mã hàng nào đang có tồn kho hoặc hàng đang về.');
      const r3 = (x) => Math.round(x * 1000) / 1000;
      const rows = codes.map((c) => {
        const it = byCode.get(c);
        const p = it?.price;
        return [c, it?.name || '', r3(live.stock.get(c) || 0), r3(live.inbound.get(c) || 0), p === '' || p == null ? '' : n(p), ''];
      });
      exportTemplate(`Mau_cap_nhat_gia_${today()}`, HEADS, NOTES, rows, [2, 3, 4, 5]);
      onMsg(`Đã tải file mẫu cập nhật giá: ${rows.length} mã hàng có tồn kho hoặc hàng đang về. Ghi cột Giá mới rồi bấm ⬆ Nhập giá.`);
    } catch (e) {
      onMsg('', e.message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file) => {
    setBusy(true);
    try {
      const sheet = await readFirstSheet(file);
      const header = (sheet[0] || []).map(norm);
      const ci = header.indexOf(norm('Mã hàng'));
      const pi = header.indexOf(norm('Giá mới'));
      if (ci < 0 || pi < 0) throw new Error('File thiếu cột Mã hàng hoặc Giá mới. Hãy dùng File mẫu báo giá.');
      const byCode = new Map(items.map((it) => [String(it.code || it._id), it]));
      const notes = [];
      const updates = new Map();
      let same = 0;
      sheet.slice(1).forEach((cells, idx) => {
        const line = idx + 2;
        const code = String(cells[ci] ?? '').trim();
        const raw = cells[pi];
        if (!code || String(raw ?? '').trim() === '') return;
        const price = toNumber(raw);
        const it = byCode.get(code);
        if (!it) return notes.push(`Dòng ${line}: mã hàng ${code} không có trong danh mục`);
        if (price == null || price < 0) return notes.push(`Dòng ${line}: Giá mới "${String(raw).trim()}" không phải số hợp lệ`);
        if (it.price !== '' && it.price != null && Math.abs(n(it.price) - price) < 1e-9) { same += 1; return; }
        updates.set(code, { price, priceOld: it.price === '' || it.price == null ? null : n(it.price) });
      });
      // Mã không có tồn kho, không có hàng đang về → giá 0
      const [live, allItems] = await Promise.all([loadLiveItems(), getDocs(collection(db, 'items'))]);
      let zero = 0;
      allItems.docs.forEach((d) => {
        const it = d.data();
        const code = String(it.code || d.id);
        if (d.id !== code) return;
        if (live.codes.has(code) || updates.has(code) || it.price === '' || it.price == null || n(it.price) === 0) return;
        updates.set(code, { price: 0, priceOld: n(it.price) });
        zero += 1;
      });
      const changed = updates.size - zero;
      if (!updates.size) {
        onMsg(same ? `Không có giá nào thay đổi (${same} mã giữ nguyên giá).` : '', notes.length ? notes.join('\n') : same ? '' : 'Cột Giá mới đang trống: chưa có giá nào để cập nhật.');
        return;
      }
      if (!window.confirm(`Cập nhật giá mới cho ${changed} mã hàng${zero ? ` và đưa về giá 0 cho ${zero} mã không còn tồn kho / hàng đang về` : ''}?`)) return;
      const list = [...updates.entries()];
      const date = today();
      for (let i = 0; i < list.length; i += 400) {
        const batch = writeBatch(db);
        list.slice(i, i + 400).forEach(([code, u]) => {
          batch.set(doc(db, 'items', code), { ...u, priceDate: date, priceBy: email, updatedAt: serverTimestamp(), updatedBy: email }, { merge: true });
        });
        await batch.commit();
      }
      onMsg(`Đã cập nhật giá mới cho ${changed} mã hàng${zero ? `, ${zero} mã không tồn / không hàng về về giá 0` : ''}${same ? `, ${same} mã giữ nguyên giá` : ''}.`, notes.slice(0, 15).join('\n') + (notes.length > 15 ? `\n… và ${notes.length - 15} dòng khác` : ''));
    } catch (e) {
      onMsg('', e.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <>
      <button className="btn ghost" disabled={busy} onClick={download} title="Tải Excel: chỉ các mã đang có tồn kho hoặc hàng đang về (Tồn, Hàng về, Giá hiện tại, Giá mới). Ghi cột Giá mới rồi Nhập giá">💲 Tải mẫu cập nhật giá</button>
      <button className="btn" disabled={busy} onClick={() => fileRef.current.click()} title="Nhập file đã ghi cột Giá mới: cập nhật Giá bán (đã gồm VAT) của mã hàng, giữ Giá trước. Mã không tồn kho, không hàng về → giá 0">⬆ Nhập giá</button>
      <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => e.target.files[0] && upload(e.target.files[0])} />
    </>
  );
}
