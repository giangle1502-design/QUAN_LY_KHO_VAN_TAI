// Danh sách / báo cáo vận tải chỉ hiện MÃ đơn vị vận tải (tên xem khi rê chuột).
// Dữ liệu cũ chỉ có tên (không có mã) thì hiện tên để không bị trống.
export const carrierCodeOf = (x) => (x ? x.carrier || x.carrierName || '' : '');
