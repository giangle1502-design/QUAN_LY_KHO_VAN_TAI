// Logo công ty trên bản in (báo giá, phiếu nhập kho, phiếu xuất kho…): ảnh Logo trong danh mục Công ty (chủ hàng);
// chưa tải ảnh lên danh mục thì dùng logo có sẵn trong app (LE gửi 20/12/2026: Việt An Pha, Plastic Việt Nam)
const BUILTIN = { VAP: '/logo/VAP.png', PLA: '/logo/PLA.png' };
export const logoOf = (co) => (co ? co.logo || BUILTIN[String(co.code || co._id || '').toUpperCase()] || '' : '');
