// ===== Phân quyền theo chức năng =====
// Mặc định của từng quyền (vai trò được phép). '*' = mọi nhân viên. Quản trị gốc luôn có mọi quyền.
// QUAN TRỌNG: mặc định ở đây phải khớp với hàm hasPerm() trong firestore.rules.
export const PERM_GROUPS = [
  ['Menu hiển thị', [
    ['m_leave', 'Menu Nghỉ phép', ['*']],
    ['m_booking', 'Menu Đề nghị công tác & Lịch xe trống', ['*']],
    ['m_assign', 'Menu Giao việc', ['*']],
    ['m_tasks', 'Menu Kế hoạch công việc', ['*']],
    ['m_attendance', 'Menu Chấm công', ['*']],
    ['m_payments', 'Menu Đề nghị thanh toán', ['*']],
    ['viewDriverOT', 'Xem tăng ca của tất cả tài xế (tài xế luôn xem được phần của mình)', ['hanh_chinh', 'nhan_su', 'ke_toan_truong', 'giam_doc', 'admin']],
  ]],
  ['Nghỉ phép', [
    ['viewAllLeave', 'Xem tất cả đơn nghỉ & số dư phép của mọi người', ['nhan_su', 'giam_doc', 'pho_giam_doc', 'admin']],
    ['editLeaveBalance', 'Nhập số dư phép đầu kỳ, điều chỉnh phép', ['nhan_su', 'admin']],
  ]],
  ['Công tác & xe công ty', [
    ['manageFleet', 'Quản lý xe, phân công tài xế, xác nhận về thay người khác', ['hanh_chinh', 'admin']],
    ['noApprovalBooking', 'Đề nghị công tác không cần duyệt', ['giam_doc']],
    ['bookForDirector', 'Tạo chuyến công tác cho Giám đốc (không cần duyệt)', ['tai_xe', 'hanh_chinh', 'admin']],
  ]],
  ['Đề nghị thanh toán', [
    ['viewAllPayments', 'Xem tất cả đề nghị thanh toán', ['ke_toan_truong', 'giam_doc', 'admin']],
    ['payPayments', 'Xác nhận đã thanh toán (kế toán chi tiền)', ['ke_toan_truong', 'admin']],
  ]],
  ['Chấm công', [
    ['attendanceAll', 'Xem & xác nhận chấm công của mọi người', ['nhan_su', 'giam_doc', 'pho_giam_doc', 'admin']],
    ['lockAttendance', 'Khóa / mở sổ công tháng', ['nhan_su', 'admin']],
  ]],
  ['Giao việc', [
    ['assignAll', 'Giao việc cho mọi người', ['giam_doc', 'pho_giam_doc', 'ke_toan_truong', 'nhan_su', 'admin']],
    ['assignTeam', 'Giao việc cho nhân viên dưới quyền', ['truong_phong']],
    ['viewAllAssign', 'Xem tất cả việc đã giao trong công ty', ['giam_doc', 'pho_giam_doc', 'admin']],
  ]],
  ['Kế hoạch công việc', [
    ['tasksAll', 'Xem tất cả, giao việc cho mọi người', ['giam_doc', 'pho_giam_doc', 'ke_toan_truong', 'admin']],
    ['tasksAssignTeam', 'Giao việc cho nhân viên dưới quyền', ['truong_phong']],
  ]],
  ['Quà tặng khách hàng', [
    ['viewGifts', 'Menu Quà tặng khách hàng: xem danh sách tặng quà của mọi sale', ['ke_toan_truong', 'giam_doc', 'admin']],
    ['manageGifts', 'Quản lý dịp tặng quà & nội dung gói quà, sửa danh sách tặng quà (phòng Giám đốc)', ['giam_doc', 'admin']],
  ]],
  ['Nhân sự & hệ thống', [
    ['manageEmployees', 'Thêm / sửa nhân viên, phòng ban', ['nhan_su', 'admin']],
    ['payroll', 'Xem & làm bảng lương', ['giam_doc']],
    ['manageSettings', 'Sửa Cài đặt chung, thêm trường dữ liệu tùy chỉnh trên form', ['nhan_su', 'admin']],
    ['tableDefaults', 'Lưu cách hiển thị cột của bảng làm mặc định cho mọi người', ['nhan_su', 'giam_doc', 'admin']],
    ['managePerms', 'Sửa Phân quyền & luồng duyệt', ['admin', 'giam_doc']],
  ]],
];
export const PERMS = PERM_GROUPS.flatMap(([, list]) => list);
export const permDefault = (key) => PERMS.find((p) => p[0] === key)?.[2] || [];

// ===== Luồng duyệt mặc định =====
// step: { id, label, type: 'manager' | 'roles' | 'people', roles, people, minDays, companies }
export const DEFAULT_FLOWS = {
  leave: [
    { id: 's1', label: 'Cấp trên trực tiếp', type: 'manager', roles: [], people: [], minDays: 0, companies: [] },
    { id: 's2', label: 'Nhân sự xác nhận', type: 'roles', roles: ['nhan_su'], people: [], minDays: 0, companies: [] },
    { id: 's3', label: 'Giám đốc duyệt', type: 'roles', roles: ['giam_doc'], people: [], minDays: 3, companies: [] },
  ],
  payment: [
    { id: 'p1', label: 'Cấp trên trực tiếp', type: 'manager', roles: [], people: [], minDays: 0, companies: [] },
    { id: 'p2', label: 'Kế toán trưởng kiểm tra', type: 'roles', roles: ['ke_toan_truong'], people: [], minDays: 0, companies: [] },
    { id: 'p3', label: 'Giám đốc duyệt', type: 'roles', roles: ['giam_doc'], people: [], minDays: 0, companies: [] },
  ],
  attfix: [
    { id: 'f1', label: 'Cấp trên trực tiếp duyệt', type: 'manager', roles: [], people: [], minDays: 0, companies: [] },
  ],
  booking: [
    { id: 'b1', label: 'Duyệt đặt xe', type: 'roles', roles: ['giam_doc'], people: [], minDays: 0, companies: [] },
  ],
};
export const FLOW_NAMES = [['leave', 'Đơn nghỉ phép'], ['booking', 'Đề nghị công tác'], ['payment', 'Đề nghị thanh toán'], ['attfix', 'Bổ sung / giải trình công']];
