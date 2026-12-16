// Phiếu giao hàng theo Shipment khi kho chưa lập phiếu xuất: dựng "phiếu xuất tạm" từ dòng Shipment (số lượng DO)
// để in đúng mẫu phiếu giao hàng của kho (mẫu gốc / mẫu tự thiết kế theo công ty, khách). Không lưu vào phiếu kho.
const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);

export function tripDeliveryNote(t) {
  const lines = (t.lines || []).filter((l) => n(l.plannedKg) > 0);
  const l0 = lines[0] || {};
  const orderIds = [...new Set(lines.map((l) => l.orderId).filter(Boolean))];
  const sto = orderIds.length > 0 && orderIds.every((o) => String(o).startsWith('STO'));
  return {
    id: t.id, fromTrip: true, type: 'out', status: 'draft',
    date: t.plannedDate || t.arrivalDate || '', company: t.company || l0.company || '', warehouse: t.warehouse || '',
    partyCode: l0.partyCode || '', partyName: l0.partyName || '', shipCode: l0.shipCode || '',
    orderId: orderIds.join(', '), ...(orderIds.length > 1 ? { orderIds } : {}), ...(sto ? { orderType: 'STO' } : {}),
    carrier: t.carrier || '', ...(t.carrierName ? { carrierName: t.carrierName } : {}),
    plate: t.plate || '', driverName: t.driverName || '', idCard: t.idCard || '', driverPhone: t.driverPhone || '',
    ...(t.contNo ? { contNo: t.contNo } : {}), tripId: t.id, palletMode: '',
    note: 'Số lượng dự kiến theo DO; số thực giao theo phiếu xuất kho.',
    lines: lines.map((l) => ({ item: l.item, itemName: l.itemName || '', kg: n(l.plannedKg), bags: 0, orderId: l.orderId || '', company: l.company || t.company || '' })),
  };
}
