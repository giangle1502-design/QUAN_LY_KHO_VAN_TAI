// Trạng thái PO theo tiến độ hàng về + kế hoạch phân bổ (giống cột trạng thái sheet MUA):
//  - Chưa thực hiện (đỏ): PO đã lập, hàng chưa về cảng / kho mua nội địa (chưa nhận kg nào)
//  - Chưa phân bổ (vàng): hàng đã về (đã nhận) nhưng chưa phân bổ cont / kg nào ở Kế hoạch phân bổ
//  - Phân bổ 1 phần (xanh dương): đã phân bổ một phần
//  - Chỉ áp dụng cho PO về kho cảng; PO về kho khác hiện Hoàn thành
//  - Hoàn thành (xanh lá): đã phân bổ hết (hết số đặt, hoặc hết số đã nhận khi PO đã nhận xong), hoặc PO đã đóng
//  - Đã hủy
// Trạng thái lưu trên đơn (open / partial / done / closed / cancelled) giữ nguyên cho phiếu nhập; đây là trạng thái hiển thị.
import { useMemo } from 'react';
import { useCollection } from './hooks';
import { isPortWh } from './whGroups';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const EPS = 0.001;

export const PO_STAGE = {
  todo: { label: 'Chưa thực hiện', tone: 'red', help: 'Hàng chưa về cảng / kho mua nội địa' },
  unalloc: { label: 'Chưa phân bổ', tone: 'amber', help: 'Hàng đã về nhưng chưa phân bổ cont nào' },
  part: { label: 'Phân bổ 1 phần', tone: 'blue', help: 'Đã phân bổ một phần' },
  full: { label: 'Hoàn thành', tone: 'green', help: 'Đã phân bổ hết' },
  cancelled: { label: 'Đã hủy', tone: 'grey', help: 'PO đã hủy' },
};
export const PO_STAGE_KEYS = Object.keys(PO_STAGE);

// PO có cần phân bổ không: có dòng về kho cảng, hoặc chưa chỉ định kho nào
export function poNeedsAlloc(o) {
  const whs = [...new Set((o.lines || []).map((l) => l.warehouse || o.warehouse).filter(Boolean))];
  return !whs.length || whs.some(isPortWh);
}

export function poStage(o, allocKg = 0) {
  if (o.status === 'cancelled') return 'cancelled';
  if (o.status === 'closed') return 'full';
  const lines = o.lines || [];
  // Chỉ PO về kho cảng mới cần phân bổ; PO về kho khác (kho Đức Hòa, kho khách…): hàng đã về = Hoàn thành (LE 06/12/2026)
  if (!poNeedsAlloc(o)) return lines.some((l) => n(l.doneKg) > EPS) ? 'full' : 'todo';
  const qty = lines.reduce((s, l) => s + n(l.qtyKg), 0);
  const done = lines.reduce((s, l) => s + n(l.doneKg), 0);
  const a = n(allocKg);
  if (a > EPS && (a >= qty - EPS || (o.status === 'done' && a >= done - EPS))) return 'full';
  if (a > EPS) return 'part';
  if (done > EPS) return 'unalloc';
  return 'todo';
}

// Số kg đã phân bổ theo PO (các dòng kế hoạch chưa hủy)
export function usePoAllocKg(enabled = true) {
  const { rows } = useCollection(enabled ? 'allocations' : '');
  return useMemo(() => {
    const m = new Map();
    for (const a of rows) if (a.poId && a.status !== 'cancelled') m.set(a.poId, (m.get(a.poId) || 0) + n(a.qtyKg));
    return m;
  }, [rows]);
}

export function PoStageBadge({ stage }) {
  const m = PO_STAGE[stage] || { label: stage };
  return <span className={'badge ' + (m.tone || '')} title={m.help}>{m.label}</span>;
}
