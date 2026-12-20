// Logo công ty trên bản in (báo giá, phiếu nhập kho, phiếu xuất kho…): ảnh Logo trong danh mục Công ty (chủ hàng);
// chưa tải ảnh lên danh mục thì dùng logo có sẵn trong app (LE gửi 20/12/2026: Việt An Pha, Plastic Việt Nam).
// Mã pháp nhân có thể là VAP, VAPC, VAPD…, PLA, PLAD… nên so theo đầu mã, rồi theo tên công ty.
const BUILTIN = { VAP: '/logo/VAP.png', PLA: '/logo/PLA.png' };
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toUpperCase();
export const logoOf = (co) => {
  if (!co) return '';
  if (co.logo) return co.logo;
  const code = norm(co.code || co._id);
  for (const k of Object.keys(BUILTIN)) if (code.startsWith(k)) return BUILTIN[k];
  const name = norm(co.name);
  if (name.includes('VIET AN PHA')) return BUILTIN.VAP;
  if (name.includes('PLASTIC')) return BUILTIN.PLA;
  return '';
};
