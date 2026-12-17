import { useMemo } from 'react';
import { addDoc, collection, doc, getDocs, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useQuery } from './hooks';
import { today } from './utils';
import { useApp as useWhApp } from '../../../context/AppContext';
import { useApp } from '../context/AppContext';

// ============================================================================
// 🎁 Quà tặng khách hàng (thư mục 👥 Nhân sự) — chép từ app Sale control (trang Quà tặng) + app Nhân sự (Dịp & gói quà).
//  • giftCampaigns/{id}: danh mục Dịp tặng quà, mỗi dịp có các gói quà { id, name, items: [{ name, qty, unit, price }] }.
//    Phòng Giám đốc (quyền manageGifts) khai báo nội dung + giá trị; sale thêm nhanh tên dịp / gói bằng nút ＋.
//  • gifts/{id}: 1 khách trong danh sách tặng quà của 1 dịp. Khách lấy từ danh mục Khách hàng của app kho (đã có mã)
//    hoặc khách đang tiếp cận (Sale control). customerKey 'C:<mã>' | 'P:<id prospect>' để không tạo trùng trong 1 dịp.
//    ownerEmail = sale phụ trách. Sale thường chỉ thấy khách của mình; sale quản lý, quản trị, người có quyền xem quà tặng thấy tất cả.
// ============================================================================

export const GIFT_STATUSES = ['Chưa tặng', 'Đã tặng', 'Hủy'];
export const isOverdue = (g, ref = today()) => g.status === 'Chưa tặng' && g.planDate && g.planDate < ref;
// Lịch tặng (schedDate): ngày sale tự hẹn đi tặng. Trễ hẹn = đã qua ngày hẹn mà chưa tặng.
export const isLate = (g, ref = today()) => g.status === 'Chưa tặng' && g.schedDate && g.schedDate < ref;
export const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : '–');
// Khóa khách: bản ghi chuyển từ app cũ chưa có customerKey → theo mã KH
export const giftKey = (g) => g.customerKey || (g.customerCode ? `C:${g.customerCode}` : `X:${g.customerId || g.customerName || ''}`);

export const packageValue = (p) => (p?.items || []).reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.price) || 0), 0);
export const packageText = (p) => (p?.items || []).map((it) => `${it.name}${it.qty ? ` x${it.qty}${it.unit ? ' ' + it.unit : ''}` : ''}`).join(', ');
export const rid = () => Math.random().toString(36).slice(2, 9);

// Quyền trên trang Quà tặng (khớp firestore.rules: gifts / giftCampaigns)
export function useGiftAccess() {
  const wh = useWhApp();
  const { can, email } = useApp();
  const whOk = !!wh.allowed;
  const sale = whOk && (wh.isAdmin || wh.role === 'kinh_doanh');
  const saleAll = whOk && (wh.isAdmin || wh.role === 'ke_toan' || (wh.role === 'kinh_doanh' && !wh.salesOnly));
  const manage = can('manageGifts');
  const viewAll = saleAll || manage || can('viewGifts');
  return {
    email, sale, manage, viewAll,
    show: sale || viewAll,
    // Sale quản lý / quản trị / phòng Giám đốc sửa được mọi khách; sale thường chỉ khách của mình
    editAll: manage || (whOk && (wh.isAdmin || (wh.role === 'kinh_doanh' && !wh.salesOnly))),
    canCreate: sale || manage,
  };
}

export function useCampaigns() {
  const q = useQuery(() => collection(db, 'giftCampaigns'), []);
  const all = q.data;
  const list = useMemo(() => [...all].filter((c) => c.active !== false)
    .sort((a, b) => String(b.planDate || '').localeCompare(String(a.planDate || '')) || String(a.name).localeCompare(String(b.name))), [all]);
  return { ...q, list, all };
}

// Danh sách tặng quà: sale thường chỉ đọc bản ghi của mình (rules yêu cầu truy vấn có điều kiện ownerEmail)
export function useGifts(acc, staff) {
  const own = !acc.viewAll;
  return useQuery(() => {
    if (!acc.show) return null;
    if (own) return query(collection(db, 'gifts'), where('ownerEmail', '==', acc.email || '-'));
    return staff ? query(collection(db, 'gifts'), where('ownerEmail', '==', staff)) : collection(db, 'gifts');
  }, [acc.show, own, acc.email, staff]);
}

// ---- Đổi tên dịp / gói quà → đồng bộ cho mọi khách trong danh sách tặng quà ----
async function patchGifts(conds, patch, email) {
  const snap = await getDocs(query(collection(db, 'gifts'), ...conds.map(([k, v]) => where(k, '==', v))));
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const b = writeBatch(db);
    docs.slice(i, i + 400).forEach((d) => b.update(d.ref, { ...patch, updatedAt: serverTimestamp(), updatedBy: email }));
    await b.commit();
  }
  return docs.length;
}

// target: tên mới trùng 1 dịp khác → gộp khách sang dịp đó (dịp cũ chuyển "ngừng dùng")
export async function renameCampaign({ campaign, oldName, newName, email, extra = {}, target }) {
  newName = newName.trim();
  let id = campaign?.id;
  if (target && target.id !== id) {
    if (id) await updateDoc(doc(db, 'giftCampaigns', id), { active: false, updatedAt: serverTimestamp(), updatedBy: email });
    const count = oldName ? await patchGifts([['campaign', oldName]], { campaign: target.name, campaignId: target.id }, email) : 0;
    return { id: target.id, count, merged: true };
  }
  if (id) await updateDoc(doc(db, 'giftCampaigns', id), { name: newName, ...extra, updatedAt: serverTimestamp(), updatedBy: email });
  else {
    const ref = await addDoc(collection(db, 'giftCampaigns'), { name: newName, active: true, planDate: '', note: '', packages: [], ...extra, createdAt: serverTimestamp(), createdBy: email, updatedAt: serverTimestamp(), updatedBy: email });
    id = ref.id;
  }
  const count = oldName ? await patchGifts([['campaign', oldName]], { campaign: newName, campaignId: id }, email) : 0;
  return { id, count };
}

export const renamePackage = ({ campaignName, oldName, newName, email }) =>
  patchGifts([['campaign', campaignName], ['giftName', oldName]], { giftName: newName.trim() }, email);
