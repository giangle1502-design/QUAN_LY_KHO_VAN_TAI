// Vai trò có sẵn (một nhân viên có thể có nhiều vai trò). Quản trị thêm vai trò riêng ở Phân quyền.
export const BUILTIN_ROLES = [
  ['giam_doc', 'Giám đốc'],
  ['pho_giam_doc', 'Phó giám đốc'],
  ['ke_toan_truong', 'Kế toán trưởng'],
  ['nhan_su', 'Nhân sự (HR)'],
  ['hanh_chinh', 'Hành chính'],
  ['truong_phong', 'Trưởng phòng / Cấp trên'],
  ['tai_xe', 'Tài xế'],
  ['nhan_vien', 'Nhân viên'],
  ['admin', 'Quản trị hệ thống'],
];
let custom = [];
export function setCustomRoles(list) { custom = (list || []).filter((r) => r?.key && r?.label).map((r) => [r.key, r.label]); }
export const allRoles = () => [...BUILTIN_ROLES, ...custom];
// Giữ tên cũ cho các chỗ đang dùng
export const ROLES = BUILTIN_ROLES;
export const roleLabel = (r) => allRoles().find((x) => x[0] === r)?.[1] || r;
export const EMP_STATUSES = ['Đang làm việc', 'Thử việc', 'Tạm nghỉ', 'Đã nghỉ việc'];
export const CONTRACT_TYPES = ['Thử việc', 'Xác định thời hạn', 'Không xác định thời hạn', 'Thời vụ', 'Cộng tác viên'];
