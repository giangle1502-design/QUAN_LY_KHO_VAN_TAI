import { locWh } from './lib/whGroups';
// ============================================================================
// Định nghĩa các danh mục. Mỗi danh mục = 1 collection Firestore cùng tên `key`.
// Trường có sẵn (system) khai báo ở đây; admin đổi tên, ẩn, bắt buộc, sắp xếp
// và thêm trường mới ở mục "Quản lý hạng mục" (lưu tại settings/fields).
//
// Kiểu trường: text, textarea, number, date, checkbox, select, ref, multiref, email
//  • ref:      chọn 1 bản ghi ở danh mục khác (lưu mã), `fill` tự điền trường khác
//  • computed: hàm tính từ bản ghi, chỉ đọc, được lưu kèm khi bấm Lưu
//  • system:   hệ thống tự cập nhật (vd. tồn kho theo phiếu), không nhập tay
// ============================================================================

export const FIELD_TYPES = [
  ['text', 'Văn bản (1 dòng)'],
  ['textarea', 'Đoạn văn (nhiều dòng)'],
  ['number', 'Số'],
  ['currency', 'Số tiền (VNĐ)'],
  ['percent', 'Phần trăm (%)'],
  ['date', 'Ngày'],
  ['datetime', 'Ngày giờ'],
  ['checkbox', 'Có / Không'],
  ['select', 'Danh sách chọn'],
  ['ref', 'Chọn từ danh mục'],
  ['email', 'Email'],
  ['phone', 'Số điện thoại'],
  ['url', 'Đường link'],
  ['formula', 'Công thức (tự tính)'],
];
// Kết quả trường công thức hiện dạng
export const RESULT_TYPES = [['number', 'Số'], ['currency', 'Tiền (VNĐ)'], ['percent', 'Phần trăm (%)']];
// Kiểu lưu dạng số (căn phải, cộng được, Excel ra số)
export const NUMERIC_TYPES = ['number', 'currency', 'percent'];

export const ROLES = [
  ['admin', 'Quản trị', 'Toàn quyền, sửa mọi danh mục, phân quyền'],
  ['thu_kho', 'Thủ kho', 'Nhập, xuất, chuyển vị trí, điều chỉnh tồn; sửa vị trí lưu trữ và cửa xuất/nhập của kho được giao'],
  ['bao_ve', 'Bảo vệ', 'Xem danh mục (xác nhận xe vào/ra cổng ở bước sau)'],
  ['kinh_doanh', 'Kinh doanh / Mua hàng', 'Lập và theo dõi đơn bán (SO), đơn mua (PO), lệnh chuyển kho (STO); xem tồn kho và chuyến xe'],
  ['ke_toan', 'Kế toán', 'Xem mọi thứ; lập SO/PO; đổi tình trạng thế chấp (KTC, HTC, DGC)'],
  ['van_tai', 'Điều phối vận tải', 'Thấy chuyến admin đã giao cho đơn vị mình, nhập số xe, tài xế, làm thay tài xế, chụp ảnh hoàn thành, nhập cước / chi hộ / bốc xếp / số HĐ; GHA: chỉ định 3PL'],
  ['tai_xe', 'Tài xế', 'Dùng điện thoại: nhập số xe, xác nhận đến điểm nhận hàng, lấy hàng xong, đến điểm giao, hoàn thành (chụp phiếu); xe nội bộ tự nhận chuyến của nhóm'],
  ['tpl', '3PL (thầu phụ GHA)', 'Thấy chuyến GHA chỉ định cho mình: nhập số xe, tài xế, xác nhận các bước, hoàn thành, nhập cước 3PL với GHA, xem bảng kê'],
  ['xem', 'Chỉ xem', 'Chỉ xem danh mục'],
];
export const roleLabel = (r) => ROLES.find((x) => x[0] === r)?.[1] || r || '';

// Loại đơn (gợi ý giống movetype): SO mặc định DBH, PO mặc định PON
// Mượn hàng của khách (LE 16/12/2026): PO loại POM nhập hàng mượn vào kho KHO KHÁCH HÀNG (vị trí theo mã khách) → app tự lập SO loại TMK
// để trả lại khách; không trả được thì Complete SO TMK, PO mượn chuyển thành POK (mua lại). DMH (thiết kế cũ, chưa từng dùng) không còn chọn được
export const SO_KIND_LABELS = { DBH: 'DBH - Bán hàng thông thường', CPN: 'CPN - Chuyển pháp nhân (bán cho công ty cùng chủ)', TMK: 'TMK - Trả hàng mượn của khách (tự lập từ PO mượn)', DMH: 'DMH - Mượn hàng của khách (cũ)', DRT: 'DRT - Khách trả hàng (lập từ SO gốc)' };
export const PO_KIND_LABELS = { PON: 'PON - Mua hàng của nhà cung cấp', POK: 'POK - Mua lại hàng của khách hàng', POM: 'POM - Mượn hàng của khách hàng', RTV: 'RTV - Trả hàng NCC (lập từ PO gốc)' };
export const kindOf = (o) => o?.orderKind || (o?.type === 'PO' ? 'PON' : o?.type === 'SO' ? 'DBH' : o?.type || '');

// Hàng block (không bán được) KHÔNG phải một TTHH: hàng block vẫn có thể là KTC / HTC / DGC.
// Block = hàng nằm ở vị trí "Khu hàng block" (danh mục Vị trí lưu trữ). Muốn block / mở block: chuyển vị trí.
// Tình trạng hàng chỉ còn KTC / HTC / DGC (đã bỏ hẳn BLK 15/12/2026).
// Danh mục trống (chưa tạo / đã xóa dữ liệu thử) → dùng mặc định KTC, HTC, DGC để phiếu nhập theo PO HTC vẫn chọn được HTC
export const statusChoices = (rows) => (rows.length ? rows : (CATALOGS.find((c) => c.key === 'goodsStatus')?.seed || []));
export const blockLocSet = (locations = []) => new Set(locations.filter((l) => l.blockStock).map((l) => `${l.warehouse}__${l.code}`));
// Vị trí của kho pháp nhân thuộc kho chung nằm ở kho chung (locWh)
export const inBlockLoc = (r, set) => !!r && set.has(`${locWh(r.warehouse)}__${r.location}`);

const num = (v) => (v === '' || v == null ? null : Number(v));

export const CATALOGS = [
  // ---------------- Công ty ----------------
  // Công ty sở hữu hàng trong kho: công ty trong nhóm (VAP, DAM, PLA) và công ty khách gửi hàng
  {
    key: 'companies', group: 'Công ty', icon: '🏛️', title: 'Công ty (chủ hàng)', short: 'Công ty', idField: 'code', upperId: true,
    fields: [
      { key: 'code', label: 'Mã công ty', type: 'text', required: true, help: 'VD: VAP, DAM, PLA' },
      { key: 'name', label: 'Tên công ty', type: 'text', required: true },
      { key: 'kind', label: 'Loại', type: 'select', options: ['Công ty trong nhóm', 'Công ty khách'], default: 'Công ty trong nhóm',
        help: 'Công ty khách: khách gửi hàng / thuê kho' },
      { key: 'taxCode', label: 'Mã số thuế / Số ĐKKD', type: 'text' },
      { key: 'color', label: 'Màu nhận diện', type: 'color', help: 'Màu nhãn mã công ty trong các danh sách (Phiếu kho, Đơn hàng…). Để trống: VAP xanh dương, PLA xanh lá, DAM cam' },
      { key: 'logo', label: 'Logo', type: 'image', help: 'In ở góc trái tiêu đề phiếu giao hàng (mẫu khung) và mẫu in có trường {{Công ty: Logo}}. Ảnh PNG/JPG, tự thu nhỏ khi tải lên' },
      { key: 'stamp', label: 'Dấu mộc (ảnh)', type: 'image', help: 'In dưới tên công ty ở cuối Đề nghị nhập kho / Kế hoạch nhập kho gửi kho ngoài (Sotrans, Linh Phát). Ảnh PNG nền trong suốt' },
      { key: 'reqSign', label: 'Chữ ký kế toán (ảnh) trên Phiếu đề nghị xuất kho', type: 'image', help: 'In ở ô KẾ TOÁN của Phiếu đề nghị xuất kho gửi kho ngoài. Ảnh PNG nền trong suốt' },
      { key: 'reqSignName', label: 'Tên kế toán ký Phiếu đề nghị xuất kho', type: 'text', help: 'In dưới chữ ký. Để trống: tên người đang in' },
      { key: 'bizRegInfo', label: 'Nơi cấp, ngày cấp ĐKKD', type: 'textarea',
        help: 'In sau số ĐKKD trên đề nghị giải chấp. VD: do Sở KH&ĐT ... cấp, đăng ký lần đầu ngày ...' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'representative', label: 'Người đại diện', type: 'text' },
      { key: 'repTitle', label: 'Chức vụ người đại diện', type: 'text', default: 'Giám đốc' },
      { key: 'place', label: 'Nơi lập văn bản', type: 'text', default: 'HCM', help: 'In ở dòng "HCM, ngày ... tháng ... năm ..."' },
      { key: 'contact', label: 'Người liên hệ', type: 'text' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'fax', label: 'Fax', type: 'text' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang hoạt động', type: 'checkbox', default: true },
    ],
    seed: [
      { code: 'VAP', name: 'CÔNG TY TNHH VIỆT AN PHA', kind: 'Công ty trong nhóm', active: true, taxCode: '3702210726',
        bizRegInfo: 'do Sở Kế Hoạch và Đầu Tư tỉnh Bình Dương cấp, đăng ký lần đầu ngày 04/09/2013, đăng ký thay đổi lần thứ 4: ngày 16 tháng 02 năm 2022, và các lần đăng ký thay đổi, bổ sung (nếu có)',
        address: 'Số 34 Đường D17A, Khu TĐC Mỹ Phước I mở rộng, Phường Thới Hòa, Thành phố Hồ Chí Minh, Việt Nam',
        representative: 'LÊ THỊ THU HÀ', repTitle: 'Giám đốc', place: 'HCM' },
      { code: 'DAM', name: 'CÔNG TY CỔ PHẦN HÓA CHẤT DIAMOND', kind: 'Công ty trong nhóm', active: true, repTitle: 'Giám đốc', place: 'HCM' },
      { code: 'PLA', name: 'CÔNG TY TNHH PLASTIC VIỆT NAM', kind: 'Công ty trong nhóm', active: true, taxCode: '0316285785',
        bizRegInfo: 'do Sở Kế hoạch và Đầu tư thành phố Hồ Chí Minh cấp, đăng ký lần đầu ngày 28/05/2020, đăng ký thay đổi lần thứ 1 ngày 17/11/2022, và các lần đăng ký thay đổi, bổ sung (nếu có)',
        address: 'Số A7 Khu dân cư ấp Mới 1, đường Liên xã Tân Xuân - Trung Chánh, Xã Hóc Môn, Thành phố Hồ Chí Minh, Việt Nam',
        representative: 'HOÀNG TRẦN HỒNG PHÚC', repTitle: 'Giám đốc', place: 'HCM' },
    ],
  },
  // ---------------- Đối tác (BP) ----------------
  // Mỗi công ty 1 mã đối tác, tích "Là khách hàng" / "Là nhà cung cấp" (được tích cả hai).
  // Dữ liệu cũ giữ nguyên: Soldto và Nhà cung cấp vẫn là nơi SO / PO / phiếu kho đọc; lưu đối tác tự đồng bộ sang hai danh mục đó (cùng mã)
  {
    key: 'partners', group: 'Khách hàng', icon: '🤝', title: 'Khách hàng / Nhà cung cấp', short: 'Khách hàng / NCC', idField: 'code', editRoles: ['kinh_doanh', 'ke_toan'],
    help: 'Một công ty một mã. Tích Là khách hàng / Là nhà cung cấp (được tích cả hai, đổi lúc nào cũng được, mã và lịch sử giữ nguyên). Mỗi khách hàng có nhiều Điểm giao hàng (thẻ Khách hàng · điểm giao).',
    fields: [
      { key: 'code', label: 'Mã đối tác', type: 'text', required: true, help: 'Nên trùng mã trên Ecount. Khách hàng / NCC cũ giữ nguyên mã' },
      { key: 'name', label: 'Tên công ty', type: 'text', required: true },
      { key: 'isCustomer', label: 'Là khách hàng', type: 'checkbox', default: false },
      { key: 'isVendor', label: 'Là nhà cung cấp', type: 'checkbox', default: false },
      { key: 'status', label: 'Tình trạng sử dụng', type: 'select', options: ['active', 'inactive'], labels: { active: 'Sử dụng', inactive: 'Ngừng sử dụng' }, default: 'active', fixedChoices: true },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'billingAddress', label: 'Địa chỉ đăng ký (xuất hóa đơn)', type: 'textarea' },
      { key: 'representativeName', label: 'Người đại diện', type: 'text' },
      { key: 'businessType', label: 'Loại hình doanh nghiệp', type: 'select', options: ['TNHH', 'Cổ phần', 'Tư nhân', 'Hộ kinh doanh', 'Nước ngoài', 'Khác'] },
      { key: 'businessLine', label: 'Ngành hàng / lĩnh vực', type: 'text' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'mobile', label: 'Di động', type: 'text' },
      { key: 'fax', label: 'Fax', type: 'text' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'partnerGroup', label: 'Nhóm / cấp độ', type: 'text', help: 'VD: KH chiến lược, NCC nhập khẩu, NCC nội địa…' },
      { key: 'keywords', label: 'Từ khóa tìm kiếm', type: 'text', help: 'Tên viết tắt, tên gọi khác… cách nhau bởi dấu phẩy' },
      { key: 'creditLimit', label: 'Hạn mức công nợ', type: 'currency' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      // Xem nhanh trên danh sách (sửa ở thẻ "Khách hàng · điểm giao hàng" của hồ sơ, lưu ở Soldto cùng mã)
      { key: '_salesVirgin', label: 'Sale hạt nhựa nguyên sinh', type: 'text', system: true },
      { key: '_salesRecycled', label: 'Sale hạt nhựa tái sinh', type: 'text', system: true },
    ],
  },
  // ---------------- Khách hàng ----------------
  {
    key: 'soldto', group: 'Khách hàng', icon: '🏢', title: 'Soldto (dữ liệu khách hàng cũ, sửa ở Khách hàng / Nhà cung cấp)', menuHidden: true,
    short: 'Soldto', idField: 'code', editRoles: ['kinh_doanh', 'ke_toan'],
    fields: [
      { key: 'code', label: 'Mã khách hàng', type: 'text', required: true, help: 'Nên trùng mã trên Ecount' },
      { key: 'name', label: 'Tên khách hàng', type: 'text', required: true },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'taxAddress', label: 'Địa chỉ đăng ký thuế', type: 'textarea' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'salesVirgin', label: 'Sale phụ trách hạt nhựa nguyên sinh', type: 'ref', ref: 'users', refRole: 'kinh_doanh', noQuickAdd: true,
        help: 'Sale được bán mã hàng loại Nguyên sinh cho khách này. Đã gán sale: chỉ sale được gán mới thấy khách. Chưa gán ai: mọi sale đều thấy' },
      { key: 'salesRecycled', label: 'Sale phụ trách hạt nhựa tái sinh', type: 'ref', ref: 'users', refRole: 'kinh_doanh', noQuickAdd: true,
        help: 'Sale được bán mã hàng loại Tái sinh cho khách này' },
      { key: 'invoiceEntity', label: 'Pháp nhân xuất hóa đơn', type: 'select', options: ['VAP', 'PLA', 'VAP/PLA'],
        labels: { VAP: 'Hóa đơn chỉ xuất pháp nhân VAP', PLA: 'Hóa đơn chỉ xuất pháp nhân PLA', 'VAP/PLA': 'Hóa đơn xuất cả hai pháp nhân VAP/PLA' },
        help: 'Theo hợp đồng đã ký. Nhắc trên phiếu xuất kho (công ty xuất không khớp thì cảnh báo)' },
      { key: 'invoiceInfo', label: 'Thông tin xuất hóa đơn', type: 'textarea',
        help: 'Nơi giao ghi trên hóa đơn / bảng kê cước: "Cước vận chuyển hạt nhựa từ … đến <thông tin này>". VD: Công ty V2G, KCN Tân Đức, Long An. Để trống: lấy địa chỉ mã giao' },
      { key: 'deliveryTitle', label: 'Tiêu đề phiếu giao hàng riêng', type: 'text',
        help: 'Khách cần mẫu riêng, VD World Vina: BIÊN BẢN GIAO NHẬN HÀNG HÓA KIÊM PHIẾU XUẤT KHO. Để trống: BIÊN BẢN GIAO HÀNG. Cần đổi nhiều hơn tiêu đề thì thiết kế ở Mẫu in, chọn khách hàng này' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang giao dịch', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'shipto', group: 'Khách hàng', icon: '📍', title: 'Điểm giao hàng (Shipto)',
    short: 'Điểm giao hàng', idField: 'shipCode', editRoles: ['kinh_doanh', 'ke_toan'],
    fields: [
      { key: 'customerCode', label: 'Mã khách hàng', type: 'ref', ref: 'soldto', required: true,
        fill: { customerName: 'name', taxCode: 'taxCode' } },
      { key: 'customerName', label: 'Tên khách hàng', type: 'text' },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'shipCode', label: 'Mã giao hàng', type: 'text', required: true },
      { key: 'address', label: 'Địa chỉ giao hàng', type: 'textarea', required: true },
      { key: 'contact', label: 'Người nhận', type: 'text' },
      { key: 'phone', label: 'Điện thoại nhận hàng', type: 'text' },
      { key: 'mapLink', label: 'Định vị điểm giao', type: 'text', help: 'Dán link Google Maps (Chia sẻ → Sao chép đường liên kết) hoặc tọa độ, VD 10.7769, 106.7009. Tài xế bấm là mở chỉ đường tới đúng điểm' },
      { key: 'invoiceInfo', label: 'Thông tin xuất hóa đơn', type: 'textarea', help: 'Chỉ cần khi mã giao này ghi khác trên hóa đơn cước. Để trống: lấy theo khách hàng' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },

  // ---------------- Hàng hóa ----------------
  {
    key: 'items', group: 'Hàng hóa', icon: '🏷️', title: 'Mã hàng', short: 'Mã hàng', idField: 'code', editRoles: ['kinh_doanh', 'ke_toan'],
    fields: [
      { key: 'plasticType', label: 'Loại hạt nhựa', type: 'select', options: ['Nguyên sinh', 'Tái sinh'], fixedChoices: true,
        help: 'Quyết định sale nào được bán (theo Sale phụ trách nguyên sinh / tái sinh của khách hàng). Mỗi SO chỉ một loại. Để trống: hàng khác, sale nào cũng chọn được' },
      { key: 'property', label: 'Tính chất', type: 'text' },
      { key: 'code', label: 'Mã hàng', type: 'text', required: true, help: 'Nên trùng mã trên Ecount' },
      { key: 'name', label: 'Tên hàng', type: 'text', required: true },
      // Giá bán hiện tại: cập nhật bằng File mẫu báo giá → Nhập báo giá (chỉ kinh doanh, kế toán, quản trị thấy)
      { key: 'price', label: 'Giá hiện tại', type: 'currency', system: true, priceOnly: true,
        help: 'Giá bán đang áp dụng. Cập nhật: Mã hàng → 💲 File mẫu báo giá, ghi cột Giá mới rồi ⬆ Nhập báo giá' },
      { key: 'priceOld', label: 'Giá trước', type: 'currency', system: true, priceOnly: true },
      { key: 'priceDate', label: 'Ngày cập nhật giá', type: 'date', system: true, priceOnly: true },
      { key: 'unit', label: 'Đơn vị tính', type: 'select', options: ['Bao', 'Kg', 'Tấn', 'Jumbo'], default: 'Bao' },
      { key: 'bagWeight', label: 'Trọng lượng bao (kg)', type: 'number' },
      { key: 'bagsPerLayer', label: 'Số bao/lớp', type: 'number' },
      { key: 'layersPerPallet', label: 'Số lớp/pallet', type: 'number' },
      { key: 'bagsPerPallet', label: 'Số bao/pallet', type: 'number',
        computed: (r) => (num(r.bagsPerLayer) && num(r.layersPerPallet) ? num(r.bagsPerLayer) * num(r.layersPerPallet) : null) },
      { key: 'palletWeight', label: 'Trọng lượng pallet (kg)', type: 'number',
        computed: (r) => {
          const b = num(r.bagsPerLayer) * num(r.layersPerPallet) * num(r.bagWeight);
          return b ? b : null;
        } },
      { key: 'trackDates', label: 'Quản lý NSX / HSD', type: 'checkbox', default: false,
        help: 'Chỉ tích với hàng có hạn dùng (vd. hóa chất). Không tích (vd. hạt nhựa): phiếu nhập, nhận hàng không hiện ô NSX, HSD' },
      { key: 'lotRequired', label: 'Bắt buộc quản lý lot', type: 'checkbox', default: false,
        help: 'Tích với mã cần chính xác lot 100%: nhận hàng bắt buộc ghi lot, phiếu soạn hàng đánh dấu phải lấy đúng lot. Không tích: lot chỉ để tham khảo' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang sử dụng', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'goodsStatus', group: 'Hàng hóa', icon: '🔒', title: 'Tình trạng hàng hóa', short: 'Tình trạng hàng', idField: 'code',
    fields: [
      { key: 'code', label: 'Mã', type: 'text', required: true },
      { key: 'name', label: 'Tên tình trạng', type: 'text', required: true },
      { key: 'allowOutbound', label: 'Được xuất kho', type: 'checkbox', default: true,
        help: 'Bỏ tích thì hàng ở tình trạng này bị khóa xuất kho' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
    seed: [
      { code: 'KTC', name: 'Không thế chấp', allowOutbound: true },
      { code: 'HTC', name: 'Hàng thế chấp', allowOutbound: false, note: 'Chỉ xuất được sau khi giải chấp (DGC)' },
      { code: 'DGC', name: 'Đã giải chấp', allowOutbound: true },
    ],
  },
  {
    key: 'pledgees', group: 'Hàng hóa', icon: '🏦', title: 'Bên nhận thế chấp', short: 'Bên nhận thế chấp', idField: 'code',
    fields: [
      { key: 'code', label: 'Mã', type: 'text', required: true },
      { key: 'name', label: 'Ngân hàng / Bên nhận thế chấp', type: 'text', required: true, help: 'Tên đầy đủ, in ở dòng "Kính gửi"' },
      { key: 'shortName', label: 'Tên gọi tắt', type: 'text', help: 'VD: Techcombank (in trong câu đề nghị)' },
      { key: 'contractNo', label: 'Số hợp đồng thế chấp', type: 'text' },
      { key: 'fromDate', label: 'Hiệu lực từ', type: 'date' },
      { key: 'toDate', label: 'Hiệu lực đến', type: 'date' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
    seed: [
      { code: 'TCB', name: 'NGÂN HÀNG THƯƠNG MẠI CỔ PHẦN KỸ THƯƠNG VIỆT NAM (TECHCOMBANK)', shortName: 'Techcombank' },
    ],
  },
  {
    key: 'suppliers', group: 'Hàng hóa', icon: '🏭', title: 'Nhà cung cấp (dữ liệu cũ, sửa ở Khách hàng / Nhà cung cấp)', menuHidden: true, short: 'Nhà cung cấp', idField: 'code', editRoles: ['kinh_doanh', 'ke_toan'],
    fields: [
      { key: 'code', label: 'Mã nhà cung cấp', type: 'text', required: true },
      { key: 'name', label: 'Tên nhà cung cấp', type: 'text', required: true },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'vendorKind', label: 'Loại nhà cung cấp', type: 'select', options: ['Nhập khẩu', 'Nội địa'] },
      { key: 'country', label: 'Quốc gia', type: 'text' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'active', label: 'Đang giao dịch', type: 'checkbox', default: true },
    ],
  },

  // ---------------- Kho ----------------
  {
    key: 'warehouseGroups', group: 'Kho', icon: '🏭', title: 'Kho chung (kho vật lý)', short: 'Kho chung', idField: 'code', upperId: true,
    help: 'Kho vật lý dùng chung cho nhiều pháp nhân (VD Đức Hòa gồm VAP-Đức Hòa, PLA-Đức Hòa). Vị trí lưu trữ khai báo 1 lần cho kho chung: '
      + 'mọi kho pháp nhân trong nhóm dùng chung vị trí, sức chứa, Empty bin. Một kho pháp nhân chỉ thuộc 1 kho chung.',
    fields: [
      { key: 'code', label: 'Mã kho chung', type: 'text', required: true, help: 'VD: DUCHOA, CANG, MUANOIDIA' },
      { key: 'name', label: 'Tên kho chung', type: 'text', required: true, help: 'VD: Kho Đức Hòa, Kho Cảng, Kho Mua nội địa' },
      { key: 'color', label: 'Màu nhận diện', type: 'color', help: 'Màu nhãn mã kho trong các danh sách, báo cáo cho mọi kho pháp nhân trong nhóm (kho nào đặt màu riêng thì theo màu riêng). Để trống: tự chọn màu theo mã' },
      { key: 'members', label: 'Gồm các kho (pháp nhân)', type: 'multiref', ref: 'warehouses', required: true,
        help: 'Các kho pháp nhân dùng chung vị trí của kho này. VD Kho Cảng: VAP-Cảng, PLA-Cảng, DAM-Cảng' },
      { key: 'noCapacity', label: 'Không cần sức chứa', type: 'checkbox',
        help: 'Tích với cảng, kho mua nội địa…: vị trí không bắt nhập sức chứa, không cảnh báo vượt sức chứa (vẫn hiện Empty bin khi hết hàng)' },
      { key: 'sameItemOnly', label: 'Nhập kho chỉ hiện vị trí trống / cùng mã hàng', type: 'checkbox',
        help: 'Tích với Kho Đức Hòa: ô chọn vị trí trên phiếu nhập / thủ kho nhận hàng chỉ hiện vị trí trống và vị trí đang chứa đúng mã hàng nhập, '
          + 'ẩn vị trí chứa mã khác. Muốn dồn nhiều mã vào 1 vị trí: mở Tồn kho theo vị trí tìm vị trí rồi gõ đúng mã vị trí. Chưa đặt: kho chung có tính sức chứa = có' },
      { key: 'bySupplier', label: 'Vị trí theo mã khách hàng / NCC', type: 'checkbox',
        help: 'Tích với Kho Mua nội địa: mỗi NCC / khách để hàng ở kho riêng họ thuê, nên vị trí đặt tên "Mã NCC - Vị trí" (VD OPEC - KHO1, ADONG - KHO1). '
          + 'Phiếu nhập vào kho này chỉ hiện vị trí của đúng NCC / khách trên phiếu, thêm vị trí mới ngay trên phiếu nhập. Chưa đặt: Kho chung có chữ "nội địa" = có' },
      { key: 'autoPartyLoc', label: 'Mỗi khách / NCC 1 vị trí tự động (Mã kho - Mã KH/NCC)', type: 'checkbox',
        help: 'Tích với KHO KHÁCH HÀNG (hàng mượn của khách, PO loại POM): phiếu nhập không phải chọn / thêm vị trí, app tự dùng vị trí "Mã kho chung - Mã KH/NCC" '
          + '(VD KHOKHACHHANG - BBDD), chưa có thì tự tạo. Chưa đặt: Kho chung có chữ "khách hàng" trong mã / tên = có' },
      { key: 'isPort', label: 'Kho cảng (PO cần phân bổ)', type: 'checkbox',
        help: 'Tích với kho cảng: PO nhập về kho này hiện trạng thái phân bổ (Chưa phân bổ / Phân bổ 1 phần). PO về kho khác (VD kho Đức Hòa) không cần phân bổ → Hoàn thành. Chưa tích kho nào thì tự nhận kho có chữ "Cảng" trong mã / tên' },
      { key: 'poReceive', label: 'Nhận hàng mua (PO)', type: 'checkbox',
        help: 'Tích với Kho Cảng, Kho Mua nội địa, Kho Ngoại quan: hàng mua (PO, nhập trực tiếp từ NCC) chỉ nhập vào kho có tích. Kho khác chỉ nhập bằng chuyển kho (STO) hoặc khách trả hàng' },
      { key: 'hasGuard', label: 'Có bảo vệ & thủ kho điều phối xe', type: 'checkbox',
        help: 'Tích với kho có bảo vệ, thủ kho (VD Kho Đức Hòa): chuyến xe qua bảo vệ cổng; thủ kho chỉ định xe vào cửa nào và xác nhận nhập / xuất xong. '
          + 'Không tích (Cảng, Mua nội địa, Ngoại quan, 3PL…): chuyến xe bỏ các bước đó. Phiếu nhập ở mọi kho đều ghi tồn ngay khi lưu. Áp cho mọi kho pháp nhân trong nhóm' },
      { key: 'guardArrival', label: 'Bảo vệ xác nhận xe đến (tài xế không bấm Đến điểm nhận)', type: 'checkbox',
        help: 'Chỉ tích khi bảo vệ kho này BẮT ĐẦU dùng app: xe đến lấy hàng thì bảo vệ xác nhận, link tài xế không bấm Đến điểm nhận hàng nữa. '
          + 'Chưa tích (mặc định): tài xế tự bấm Đến điểm nhận hàng như kho khác (xe vào thẳng danh sách chờ vào cửa của thủ kho). Bấm Lưu là áp cho cả chuyến đang chạy chưa tới bước đó' },
      { key: 'requestSlip', label: 'Kho ngoài: gửi Phiếu đề nghị xuất / nhập', type: 'checkbox',
        help: 'Kho thuê ngoài không dùng app (VD Sotrans, Linh Phát): phiếu xuất / nhập có nút "📨 Phiếu đề nghị" in theo từng pháp nhân, copy ảnh gửi Zalo cho kho. Chưa đặt: kho tên có Sotrans / Linh Phát = có' },
      { key: 'printLabels', label: 'In nhãn pallet', type: 'checkbox',
        help: 'Tích với kho mình tự quản lý (VD Kho Đức Hòa): có in nhãn pallet / lot khi nhập hàng. Không tích (kho khách: Cảng, Mua nội địa, Ngoại quan, 3PL…): không in nhãn. Chưa đặt: Kho chung có chữ "Đức Hòa" = có. Áp cho mọi kho pháp nhân trong nhóm' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang hoạt động', type: 'checkbox', default: true },
    ],
  },
  {
    // Nhập PO từ file MUA (LE 07/12/2026): cột ĐIỂM LẤY CONT của sheet COST CONT → Kho chung + vị trí nhập PO
    key: 'contPickups', group: 'Kho', icon: '⚓', title: 'Điểm lấy cont → Kho chung / Vị trí (nhập file MUA)', short: 'Điểm lấy cont', idField: 'code', upperId: true,
    help: 'Nhập PO từ file MUA: mỗi cont lấy cột ĐIỂM LẤY CONT (sheet COST CONT) tra bảng này để biết PO nhập vào Kho chung nào, vị trí nào '
      + '(VD CATLAI → Kho Cảng, vị trí CẢNG CÁT LÁI). Kho pháp nhân chọn theo pháp nhân của dòng (VAP → kho VAP trong Kho chung). '
      + 'Nhập xong hệ thống tự ghi nhập kho chung và lập STO chuyển về Kho Đức Hòa. Có thể nhập thẳng file KHO - VANTAI.xlsx (sheet Kho - Vị trí).',
    fields: [
      { key: 'code', label: 'Điểm lấy cont', type: 'text', required: true, help: 'Ghi đúng như cột ĐIỂM LẤY CONT trong file MUA. Bắt buộc. VD: CATLAI, SP-ITC, KHO VĨNH CƯỜNG (khoảng trắng, gạch ngang không phân biệt)' },
      { key: 'group', label: 'Kho chung', type: 'ref', ref: 'warehouseGroups', required: true,
        help: 'Bắt buộc. Mã hoặc tên Kho chung. VD: KHOCANG hoặc KHO CẢNG, KHO NGOẠI QUAN, MUANOIDIA, LINHPHAT, SOTRANS, BÃI XE' },
      { key: 'location', label: 'Vị trí hệ thống', type: 'text',
        help: 'Không bắt buộc. Mã vị trí trong Kho chung. VD: CẢNG CÁT LÁI. Để trống với kho 3PL không quản lý vị trí (Sotrans, Linh Phát): hệ thống dùng vị trí chung của kho đó' },
      { key: 'note', label: 'Ghi chú', type: 'text' },
      { key: 'active', label: 'Đang dùng', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'warehouses', group: 'Kho', icon: '🏬', title: 'Danh sách kho', short: 'Danh sách kho', idField: 'code',
    fields: [
      { key: 'code', label: 'Mã kho', type: 'text', required: true },
      { key: 'name', label: 'Tên kho', type: 'text', required: true },
      { key: 'color', label: 'Màu nhận diện', type: 'color', help: 'Màu nhãn mã kho trong các danh sách, báo cáo (Phiếu kho, DO, Đơn hàng, Tồn kho…). Để trống: theo màu Kho chung chứa kho này, chưa có thì tự chọn màu theo mã' },
      { key: 'company', label: 'Pháp nhân', type: 'ref', ref: 'companies',
        help: 'Công ty sở hữu hàng trong kho này (VD kho VAP-Cảng → VAP): lập phiếu ở kho này tự điền công ty chủ hàng. Để trống: chọn công ty trên phiếu' },
      { key: 'alsoCompanies', label: 'Pháp nhân khác dùng chung kho', type: 'multiref', ref: 'companies',
        help: 'Kho thuộc nhiều pháp nhân (VD VAPD: pháp nhân VAPC, dùng chung cho DAMC): tích thêm các pháp nhân khác. Chọn công ty nào trên đơn / phiếu thì ô chọn kho hiện kho của pháp nhân chính và các kho có tích công ty đó' },
      { key: 'noCapacity', label: 'Không cần sức chứa', type: 'checkbox',
        help: 'Tích với kho cảng, mua nội địa, 3PL (Sotrans, Linh Phát…): vị trí không bắt nhập sức chứa, không cảnh báo vượt sức chứa' },
      { key: 'poReceive', label: 'Nhận hàng mua (PO)', type: 'checkbox',
        help: 'Kho được nhập hàng mua (PO, nhập trực tiếp từ NCC). Kho thuộc Kho chung có tích thì không cần tích riêng. Chưa kho nào tích = kho nào cũng nhập được' },
      { key: 'hasGuard', label: 'Có bảo vệ', type: 'checkbox', default: true,
        help: 'Kho không có bảo vệ = không có thủ kho: chuyến xe bỏ qua bảo vệ, thủ kho chỉ định cửa, ra cổng. Kho thuộc Kho chung: theo ô của Kho chung' },
      { key: 'guardArrival', label: 'Bảo vệ xác nhận xe đến (tài xế không bấm Đến điểm nhận)', type: 'checkbox',
        help: 'Chỉ tích khi bảo vệ kho này bắt đầu dùng app. Chưa tích: tài xế tự bấm Đến điểm nhận hàng. Kho thuộc Kho chung: theo ô của Kho chung' },
      { key: 'requestSlip', label: 'Kho ngoài: gửi Phiếu đề nghị xuất / nhập', type: 'checkbox',
        help: 'Kho thuê ngoài không dùng app (VD Sotrans, Linh Phát): phiếu xuất / nhập có nút "📨 Phiếu đề nghị" in theo từng pháp nhân, copy ảnh gửi Zalo cho kho. Chưa đặt: kho tên có Sotrans / Linh Phát = có' },
      { key: 'printLabels', label: 'In nhãn pallet', type: 'checkbox',
        help: 'Kho mình tự quản lý thì tích để in nhãn pallet / lot khi nhập. Kho khách không tích. Kho thuộc Kho chung: theo ô của Kho chung' },
      { key: 'releaseStatus', label: 'TTHH khi giải chấp', type: 'select', options: ['DGC', 'KTC'],
        help: 'Hàng HTC ở kho này khi giải chấp chuyển sang tình trạng nào. Bỏ trống: kho có chữ "Cảng" → KTC, kho khác → DGC' },
      { key: 'planNoLocation', label: 'Kế hoạch phân bổ chỉ cần kho', type: 'checkbox',
        help: 'Tích: kế hoạch phân bổ không chọn vị trí ở kho này (kho nhiều vị trí nhỏ). Kho tên có chữ Đức Hòa luôn chỉ cần kho; kho khác (cảng, mua nội địa…) chọn vị trí' },
      { key: 'managePallets', label: 'Quản lý pallet', type: 'select', options: ['Có', 'Không'], labels: { 'Có': 'Pallet (đếm số pallet, ghi tồn)', 'Không': 'Kiện (chỉ ghi Kiện / Xá)' },
        help: 'Pallet: nhập / xuất hàng Kiện phải chọn loại pallet (gỗ, nhựa hoặc Kiện chưa rõ loại) và số pallet, cộng / trừ tồn pallet của kho (vd. Đức Hòa, Bãi xe, 3-PL). Kiện hoặc bỏ trống: chỉ ghi Kiện / Xá, không đếm pallet' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'mapLink', label: 'Định vị kho', type: 'text', help: 'Link Google Maps hoặc tọa độ: tài xế bấm là mở chỉ đường tới kho' },
      { key: 'invoiceCommon', label: 'Kho phổ biến, không cần thông tin xuất hóa đơn', type: 'checkbox',
        help: 'Tích với kho quen (VD kho VAP/PLA Đức Hòa, 3PL Sotrans, Đặng Huỳnh): hóa đơn cước ghi địa chỉ kho, không cần vị trí. Không tích: điền Thông tin xuất hóa đơn của kho, hoặc của từng vị trí (cảng, kho mua nội địa)' },
      { key: 'invoiceInfo', label: 'Thông tin xuất hóa đơn', type: 'textarea',
        help: 'Ghi trên hóa đơn / bảng kê cước: "Cước vận chuyển hạt nhựa từ <thông tin này> đến …". Để trống: lấy địa chỉ kho' },
      { key: 'manager', label: 'Người phụ trách', type: 'text' },
      { key: 'keeperName', label: 'Thủ kho (tên in trên phiếu)', type: 'text', help: 'In sẵn dưới ô Thủ kho xuất / Thủ kho nhận của phiếu xuất, phiếu nhập kho này' },
      { key: 'slipMaker', label: 'Người lập phiếu mặc định', type: 'text', help: 'In dưới ô Người lập phiếu. Để trống: lấy tên người lập phiếu trên hệ thống (tên ở Phân quyền)' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'active', label: 'Đang hoạt động', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'locations', group: 'Kho', icon: '🗄️', title: 'Vị trí lưu trữ', short: 'Vị trí lưu trữ',
    idOf: (r) => `${r.warehouse}__${r.code}`, keyFields: ['warehouse', 'code'],
    warehouseField: 'warehouse', editRoles: ['thu_kho'],
    fields: [
      { key: 'warehouse', label: 'Kho / Kho chung', type: 'ref', ref: 'warehouses', refAlso: 'warehouseGroups', required: true,
        help: 'Kho pháp nhân nằm trong một Kho chung: chọn mã Kho chung (VD CANG) để mọi pháp nhân dùng chung vị trí. Kho riêng (không thuộc kho chung): chọn mã kho' },
      { key: 'code', label: 'Vị trí', type: 'text', required: true },
      { key: 'partner', label: 'Mã khách hàng / NCC', type: 'text',
        help: 'Chỉ dùng ở kho tích "Vị trí theo mã khách hàng / NCC" (Kho Mua nội địa): vị trí thuộc NCC / khách nào. Thêm từ phiếu nhập thì tự điền, mã vị trí = "Mã NCC - Vị trí"' },
      { key: 'capacity', label: 'Sức chứa (pallet)', type: 'number',
        help: 'Bỏ trống được với kho / kho chung tích "Không cần sức chứa" (cảng, mua nội địa, 3PL): không cảnh báo vượt sức chứa' },
      { key: 'currentPallets', label: 'Tồn kho hiện tại (pallet)', type: 'number', system: true, default: 0,
        help: 'Hệ thống tự cập nhật từ phiếu nhập/xuất' },
      { key: 'usedPct', label: '% pallet lưu trữ', type: 'number',
        computed: (r) => (num(r.capacity) ? Math.round((num(r.currentPallets) || 0) / num(r.capacity) * 1000) / 10 : null) },
      { key: 'emptyBin', label: 'Empty bin', type: 'checkbox', computed: (r) => !num(r.currentPallets) },
      { key: 'locked', label: 'Khóa vị trí', type: 'checkbox', help: 'Không cho xếp hàng vào vị trí này' },
      { key: 'blockStock', label: 'Khu hàng block (không bán)', type: 'checkbox',
        help: 'Hàng nằm ở vị trí này không xuất bán được (hư hỏng, chờ kiểm tra, không đạt), TTHH vẫn giữ KTC / HTC / DGC. Vẫn chuyển kho, chuyển vị trí được. Hết block: chuyển hàng sang vị trí thường' },
      { key: 'needInvoice', label: 'Cần thông tin xuất hóa đơn', type: 'checkbox',
        help: 'Tích với vị trí ở nơi riêng: cảng (Cát Lái SP-ITC…), kho mua nội địa (Plastic Đất Đỏ Đồng Nai, Vĩnh Cường Bình Tân…). Vị trí lưu trữ thường (A01, A02…) không tích: lấy theo kho' },
      { key: 'invoiceInfo', label: 'Thông tin xuất hóa đơn', type: 'textarea', help: 'VD: Cảng Cát Lái SP-ITC, TP Thủ Đức. In trên hóa đơn / bảng kê cước khi xe nhận hàng ở vị trí này' },
      { key: 'address', label: 'Địa chỉ vị trí', type: 'textarea', help: 'Chỉ cần khi vị trí ở nơi khác địa chỉ kho (cảng, kho mua nội địa): tài xế mở link thấy địa chỉ này' },
      { key: 'mapLink', label: 'Định vị vị trí', type: 'text', help: 'Link Google Maps hoặc tọa độ, chỉ cần khi vị trí ở nơi khác kho' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },
  {
    key: 'docks', group: 'Kho', icon: '🚪', title: 'Cửa xuất/nhập (dock)', short: 'Cửa xuất/nhập',
    idOf: (r) => `${r.warehouse}__${r.code}`, keyFields: ['warehouse', 'code'],
    warehouseField: 'warehouse', editRoles: ['thu_kho'],
    fields: [
      // Kho thuộc Kho chung (VD Đức Hòa = VAPD + PLAD): khai báo cửa 1 lần ở Kho chung, mọi kho pháp nhân dùng chung
      { key: 'warehouse', label: 'Kho / Kho chung', type: 'ref', ref: 'warehouses', refAlso: 'warehouseGroups', required: true,
        help: 'Kho thuộc Kho chung: chọn Kho chung (VD DUCHOA) để VAPD, PLAD dùng chung 1 bộ cửa' },
      { key: 'code', label: 'Mã cửa', type: 'text', required: true },
      { key: 'name', label: 'Tên cửa', type: 'text' },
      { key: 'usage', label: 'Dùng cho', type: 'select', options: ['Nhập và xuất', 'Chỉ nhập', 'Chỉ xuất'], default: 'Nhập và xuất' },
      { key: 'active', label: 'Đang dùng', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'pallets', group: 'Kho', icon: '🪵', title: 'Mã pallet (gỗ / nhựa)', short: 'Mã pallet', idField: 'code',
    fields: [
      { key: 'code', label: 'Mã pallet', type: 'text', required: true },
      { key: 'name', label: 'Tên pallet', type: 'text', required: true },
      { key: 'material', label: 'Loại', type: 'select', options: ['Pallet nhựa', 'Pallet gỗ', 'Kiện'], labels: { 'Pallet nhựa': 'Pallet nhựa', 'Pallet gỗ': 'Pallet gỗ', 'Kiện': 'Kiện (chưa rõ gỗ hay nhựa)' }, required: true, default: 'Pallet nhựa' },
      { key: 'size', label: 'Kích thước', type: 'text' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang dùng', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'reasons', group: 'Kho', icon: '📝', title: 'Lý do', short: 'Lý do', idField: 'code', editRoles: ['thu_kho', 'ke_toan', 'kinh_doanh'],
    fields: [
      { key: 'code', label: 'Mã lý do', type: 'text', required: true },
      { key: 'name', label: 'Lý do', type: 'text', required: true },
      { key: 'appliesTo', label: 'Áp dụng cho', type: 'select',
        options: ['Nhập kho', 'Xuất kho', 'Điều chỉnh tồn', 'Trả hàng', 'Hàng lỗi', 'Hủy chuyến'] },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
    seed: [
      { code: 'DC01', name: 'Kiểm kê chênh lệch', appliesTo: 'Điều chỉnh tồn' },
      { code: 'TH01', name: 'Khách trả hàng', appliesTo: 'Trả hàng' },
      { code: 'HL01', name: 'Bao rách / hàng hỏng', appliesTo: 'Hàng lỗi' },
      { code: 'HC01', name: 'Xe không đến', appliesTo: 'Hủy chuyến' },
    ],
  },
  {
    key: 'handlers', group: 'Kho', icon: '🏗️', title: 'Đơn vị bốc xếp', short: 'Đơn vị bốc xếp', idField: 'code', upperId: true, editRoles: ['thu_kho', 'ke_toan'],
    help: 'Tổ / đội / công ty bốc xếp hàng khi nhập, xuất kho. Chọn ở phiếu nhập, phiếu xuất (mục 🏗️ Bốc xếp); lên Báo cáo → Bảng kê bốc xếp để đối chiếu, thanh toán.',
    fields: [
      { key: 'code', label: 'Mã đơn vị bốc xếp', type: 'text', required: true, example: 'BX01', help: 'Tự đặt, viết liền không dấu' },
      { key: 'name', label: 'Tên đơn vị bốc xếp', type: 'text', required: true, example: 'Tổ bốc xếp Đức Hòa' },
      { key: 'kind', label: 'Loại', type: 'select', options: ['Tổ bốc xếp nội bộ', 'Thuê ngoài'], default: 'Thuê ngoài' },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'contact', label: 'Người liên hệ', type: 'text', example: 'Nguyễn Văn B' },
      { key: 'phone', label: 'Điện thoại', type: 'phone' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'warehouse', label: 'Kho làm việc', type: 'ref', ref: 'warehouses', help: 'Để trống: làm ở mọi kho' },
      { key: 'uom', label: 'Đơn vị tính mặc định', type: 'select', options: ['Tấn', 'Kg', 'Bao', 'Pallet', 'Chuyến', 'Container'], default: 'Tấn',
        help: 'Phiếu chọn đơn vị bốc xếp này thì tự điền đơn vị tính, số lượng theo phiếu' },
      { key: 'price', label: 'Đơn giá mặc định (đ)', type: 'currency', example: '35,000', help: 'Theo đơn vị tính mặc định; sửa được trên từng phiếu' },
      { key: 'bankAccount', label: 'Số tài khoản, ngân hàng', type: 'text', example: '0123456789 - Vietcombank' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang dùng', type: 'checkbox', default: true },
    ],
  },

  // ---------------- Vận tải ----------------
  {
    key: 'carriers', group: 'Vận tải', icon: '🚛', title: 'Đơn vị vận tải', short: 'Đơn vị vận tải', idField: 'code',
    fields: [
      { key: 'code', label: 'Mã đơn vị', type: 'text', required: true },
      { key: 'name', label: 'Tên đơn vị vận tải', type: 'text', required: true },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'contact', label: 'Người liên hệ', type: 'text' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'kind', label: 'Loại', type: 'select', options: ['Thuê ngoài', 'Nội bộ', 'GHA', 'Khách tự lấy', 'Admin tự hoàn thành'],
        labels: { 'Thuê ngoài': 'Dịch vụ vận tải (tự nhập xe, tài xế, cước)', 'Nội bộ': 'Nhóm xe nội bộ (tài xế tự nhận chuyến)', GHA: 'GHA (xe nhà GHA + thuê 3PL)', 'Khách tự lấy': 'Khách tự lấy hàng', 'Admin tự hoàn thành': 'Admin tự hoàn thành (Grab, Lalamove…)' },
        labelsNo3PL: { GHA: 'GHA' }, helpNo3PL: 'Nội bộ: mỗi nhóm xe (VD nhóm xe Sơn, Hậu, Quân) là 1 đơn vị, tài xế của nhóm tự nhận chuyến. Dịch vụ vận tải: tự nhập số xe, tài xế, cước. Khách tự lấy: admin nhập xe, không có bước hoàn thành. Admin tự hoàn thành (Grab, Lalamove…): không có link tài xế, admin / điều phối tự bấm mọi bước. Ngoài xe nội bộ, điều phối làm thay tài xế được',
        default: 'Thuê ngoài', help: 'Nội bộ: mỗi nhóm xe (VD nhóm xe Sơn, Hậu, Quân) là 1 đơn vị, tài xế của nhóm tự nhận chuyến, cước nhập sau. GHA: xe nhà + 3PL. Dịch vụ vận tải: tự nhập số xe, tài xế, cước. Khách tự lấy: admin nhập xe, không có bước hoàn thành. Admin tự hoàn thành (Grab, Lalamove…): không có link tài xế, admin / điều phối tự bấm mọi bước. Ngoài xe nội bộ, điều phối làm thay tài xế được' },
      { key: 'customsService', label: 'Khai dịch vụ Hải Quan', type: 'checkbox', default: false,
        help: 'Tick nếu đơn vị này khai Hải Quan lấy EIR (VD Quang Lộc vừa vận chuyển vừa khai HQ). Đơn vị chỉ khai HQ (không chạy xe) cũng tạo ở đây và tick ô này. Điều phối của đơn vị thấy mục 🛃 Chờ khai Hải Quan' },
      { key: 'uses3PL', label: 'Được dùng 3PL (GHA)', type: 'checkbox', default: false, only3PL: true, help: 'Loại GHA tự được dùng 3PL. Điều phối của đơn vị này thấy danh mục 3PL và chỉ định 3PL cho chuyến; admin khách không thấy' },
      { key: 'jobPricing', label: 'Cách tính cước Job (xe nhiều điểm)', type: 'select', options: ['A', 'B', 'C'], default: 'A',
        labels: { A: 'A. Giá điểm giao đắt nhất × tổng tấn + phí mỗi điểm thêm', B: 'B. Cộng cước từng Shipment theo bảng giá', C: 'C. Giá khoán cả Job (nhập tay)' },
        help: 'Job = 1 xe lấy / giao nhiều điểm. Cước Job tính theo cách này rồi phân bổ về từng Shipment theo tấn' },
      { key: 'extraStopFee', label: 'Phí mỗi điểm lấy / giao thêm (đ)', type: 'number', help: 'Cách A: cộng phí này cho mỗi điểm ngoài 1 điểm lấy + 1 điểm giao' },
      { key: 'active', label: 'Đang hợp tác', type: 'checkbox', default: true },
    ],
  },
  {
    // Nhập PO từ file MUA (LE 07/12/2026): cột NHÀ VẬN CHUYỂN của sheet COST CONT → Đơn vị vận tải của STO về Đức Hòa
    key: 'carrierAliases', group: 'Vận tải', icon: '🔁', title: 'Nhà vận chuyển (file MUA) → Đơn vị vận tải', short: 'Tên nhà vận chuyển', idField: 'code', upperId: true,
    help: 'Nhập PO từ file MUA: cột NHÀ VẬN CHUYỂN (sheet COST CONT) tra bảng này để ghi Đơn vị vận tải vào STO chuyển về Kho Đức Hòa (VD ANHGIAP → LEPHAT). '
      + 'Tên trùng mã đơn vị vận tải thì không cần khai. Có thể nhập thẳng file KHO - VANTAI.xlsx (sheet Vận tải).',
    fields: [
      { key: 'code', label: 'Nhà vận chuyển', type: 'text', required: true, help: 'Bắt buộc. Ghi đúng như cột NHÀ VẬN CHUYỂN trong file MUA. VD: ANHGIAP, GHA-GP TOÀN CẦU' },
      { key: 'carrier', label: 'Vận chuyển hệ thống', type: 'ref', ref: 'carriers', required: true, help: 'Bắt buộc. Mã đơn vị vận tải trong danh mục Đơn vị vận tải. VD: LEPHAT, GHA, QUANGLOC' },
      { key: 'note', label: 'Ghi chú', type: 'text' },
    ],
  },
  {
    key: 'vehicles', group: 'Vận tải', icon: '🚚', title: 'Xe của đơn vị vận tải (khai trước để tìm nhanh)', short: 'Xe vận tải',
    help: 'Mỗi đơn vị vận tải tự khai trước các xe thường chạy (số xe, tải trọng, tài xế, CCCD): gõ số xe ở Shipment / link tài xế là tự hiện. Xe 3PL / xe thuê thỉnh thoảng mới chạy không cần khai: gõ số xe khi chạy, hệ thống tự lưu lịch sử. Nhập cả tài xế lẫn xe từ 1 file: 📄 Mẫu DS tài xế & xe → ⬆ Nhập DS tài xế & xe.', idField: 'plate', upperId: true, plateId: true, editRoles: ['van_tai'], carrierField: 'carrier',
    fields: [
      { key: 'plate', label: 'Biển số xe', type: 'text', required: true, plate: true, help: 'Viết liền, không dấu gạch / chấm / khoảng trắng (gõ 51C-123.45 tự thành 51C12345)' },
      { key: 'carrier', label: 'Đơn vị vận tải', type: 'ref', ref: 'carriers', required: true },
      { key: 'vehicleType', label: 'Loại xe', type: 'select', options: ['Xe tải', 'Container 20', 'Container 40', 'Đầu kéo + mooc'] },
      { key: 'payload', label: 'Tải trọng (tấn)', type: 'number' },
      { key: 'idCard', label: 'CCCD tài xế', type: 'ref', ref: 'drivers', fill: { driverName: 'name', driverPhone: 'phone', driverLicense: 'license' },
        help: 'Chọn tài xế trong danh mục Tài xế (bấm + để thêm mới): tự điền họ tên, điện thoại, GPLX' },
      { key: 'driverName', label: 'Tài xế thường chạy', type: 'text' },
      { key: 'driverPhone', label: 'Điện thoại tài xế', type: 'text' },
      { key: 'driverLicense', label: 'GPLX tài xế', type: 'text', help: 'Số giấy phép lái xe của tài xế thường chạy (tự điền khi chọn CCCD tài xế)' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },
  {
    key: 'drivers', group: 'Vận tải', icon: '🧑‍✈️', title: 'Tài xế', short: 'Tài xế',
    help: 'Đơn vị vận tải gửi danh sách tài xế (Họ tên, CCCD, SĐT, GPLX) và số xe thường chạy: bấm 📄 Mẫu DS tài xế & xe, điền rồi ⬆ Nhập DS tài xế & xe (ghi cả danh mục Tài xế và Xe vận tải). Xe 3PL / xe thuê khác không cần có trong danh sách: vẫn gõ số xe tự do khi chạy.',
    idField: 'idCard', editRoles: ['van_tai'], carrierField: 'carrier',
    fields: [
      { key: 'idCard', label: 'Số CCCD', type: 'text', required: true },
      { key: 'name', label: 'Họ tên tài xế', type: 'text', required: true },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'license', label: 'Số GPLX (bằng lái)', type: 'text' },
      { key: 'carrier', label: 'Đơn vị vận tải', type: 'ref', ref: 'carriers' },
    ],
  },  {
    key: 'pickupPoints', group: 'Vận tải', icon: '⚓', title: 'Điểm nhận hàng / hạ rỗng (cảng, ICD, depot…)', short: 'Điểm nhận / hạ rỗng', idField: 'code', upperId: true, editRoles: ['van_tai', 'ke_toan'],
    help: 'Điểm nhận hàng = nơi xe đến nhận hàng rồi đi giao chỗ khác. Kho của mình (Kho VAP/PLA/DAM Đức Hòa…) lấy từ Danh sách kho, khách hàng khi thu hồi hàng lấy từ Shipto: không cần khai lại ở đây. Danh mục này chỉ khai nơi nhận khác: cảng Cát Lái, Hiệp Phước, ICD, kho ngoại quan… Chọn ở Vận tải → DO / STO chờ vận tải (cột Điểm nhận hàng) hoặc Chi phí chuyến. Điểm hạ rỗng cont (depot / ICD) cũng khai ở đây, ghi Khu vực để ô Nơi hạ rỗng (Khai Hải Quan, Chi phí chuyến) chia nhóm theo khu vực.',
    fields: [
      { key: 'code', label: 'Mã điểm nhận', type: 'text', required: true, help: 'VD CATLAI' },
      { key: 'name', label: 'Tên điểm nhận', type: 'text', required: true, help: 'VD Cảng Cát Lái' },
      { key: 'kind', label: 'Loại', type: 'select', options: ['Cảng', 'ICD / depot', 'Kho ngoài', 'Nhà máy', 'Khác'], default: 'Cảng' },
      { key: 'area', label: 'Khu vực', type: 'text', help: 'VD Dĩ An, Thuận An, Thủ Đức, Cát Lái, Quận 7, Long Bình & Đồng Nai: ô Nơi hạ rỗng chia nhóm theo khu vực' },
      { key: 'ports', label: 'Phục vụ tuyến cảng', type: 'text', help: 'Điểm hạ rỗng phục vụ cont của cảng nào, VD Cát Lái / SP-ITC / VICT' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'mapLink', label: 'Định vị', type: 'text', help: 'Link Google Maps hoặc tọa độ: tài xế bấm là mở chỉ đường' },
      { key: 'invoiceInfo', label: 'Thông tin xuất hóa đơn', type: 'textarea', help: 'Ghi trên hóa đơn / bảng kê cước khi xe nhận ở điểm này. Để trống: lấy tên điểm nhận' },
      { key: 'active', label: 'Đang dùng', type: 'checkbox', default: true },
    ],
  },
  {
    key: 'freightRates', group: 'Vận tải', icon: '💰', title: 'Bảng giá cước vận chuyển', short: 'Bảng giá cước', idField: 'code', upperId: true, editRoles: ['ke_toan'],
    help: 'Để trống một điều kiện = áp dụng cho mọi giá trị. Phiếu xuất lấy dòng giá khớp cụ thể nhất (địa chỉ giao > đơn vị vận tải > khách hàng / kho nhận > loại xe > kho đi).',
    fields: [
      { key: 'code', label: 'Mã giá', type: 'text', required: true, help: 'VD: K1-BD-T (tự đặt)' },
      { key: 'basis', label: 'Cách tính', type: 'select', options: ['Theo tấn', 'Theo chuyến'], default: 'Theo tấn', required: true },
      { key: 'price', label: 'Đơn giá (đ/tấn hoặc đ/chuyến)', type: 'currency', required: true },
      { key: 'minAmount', label: 'Cước tối thiểu mỗi chuyến (đ)', type: 'currency', help: 'Tính theo tấn mà thấp hơn mức này thì lấy mức này' },
      { key: 'carrier', label: 'Đơn vị vận tải', type: 'ref', ref: 'carriers' },
      { key: 'fromPoint', label: 'Điểm nhận (cảng…)', type: 'ref', ref: 'pickupPoints', help: 'VD Cảng Cát Lái: mỗi cảng một giá' },
      { key: 'fromWarehouse', label: 'Kho đi', type: 'ref', ref: 'warehouses' },
      { key: 'toCustomer', label: 'Khách hàng', type: 'ref', ref: 'soldto' },
      { key: 'toShipCode', label: 'Địa chỉ giao (mã giao)', type: 'ref', ref: 'shipto' },
      { key: 'toWarehouse', label: 'Kho nhận (chuyển kho)', type: 'ref', ref: 'warehouses' },
      { key: 'vehicleType', label: 'Loại xe', type: 'select', options: ['', 'Xe tải', 'Container 20', 'Container 40', 'Đầu kéo + mooc'] },
      { key: 'fromDate', label: 'Hiệu lực từ', type: 'date' },
      { key: 'toDate', label: 'Hiệu lực đến', type: 'date' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      { key: 'active', label: 'Đang áp dụng', type: 'checkbox', default: true },
    ],
  },

  {
    key: 'threepl', group: 'Vận tải', icon: '🤝', title: 'Danh sách 3-PL', short: 'Danh sách 3-PL', idField: 'code', only3PL: true, editRoles: ['van_tai'],
    fields: [
      { key: 'code', label: 'Mã 3-PL', type: 'text', required: true },
      { key: 'name', label: 'Tên 3-PL', type: 'text', required: true },
      { key: 'contact', label: 'Người liên hệ', type: 'text' },
      { key: 'phone', label: 'Điện thoại', type: 'text' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },

  // ---------------- Hệ thống ----------------
  {
    key: 'codeRules', group: 'Hệ thống', icon: '#️⃣', title: 'Quy tắc mã tự sinh', short: 'Mã tự sinh', idField: 'code', adminOnly: true,
    fields: [
      { key: 'code', label: 'Loại chứng từ', type: 'text', required: true },
      { key: 'name', label: 'Tên', type: 'text', required: true },
      { key: 'prefix', label: 'Tiền tố', type: 'text' },
      { key: 'digits', label: 'Số chữ số', type: 'number', default: 5 },
      { key: 'next', label: 'Số tiếp theo', type: 'number', default: 1 },
      { key: 'example', label: 'Ví dụ', type: 'text',
        computed: (r) => `${r.prefix || ''}${String(num(r.next) || 1).padStart(num(r.digits) || 5, '0')}` },
    ],
    seed: [
      { code: 'SO', name: 'Đơn bán', prefix: 'SO', digits: 6, next: 1 },
      { code: 'PO', name: 'Đơn mua', prefix: 'PO', digits: 6, next: 1 },
      { code: 'STO', name: 'Lệnh chuyển kho', prefix: 'STO', digits: 6, next: 1 },
      { code: 'DRT', name: 'SO trả hàng (khách trả về)', prefix: 'DRT', digits: 6, next: 1 },
      { code: 'RTV', name: 'PO trả hàng nhà cung cấp', prefix: 'RTV', digits: 6, next: 1 },
      { code: 'PN', name: 'Phiếu nhập kho', prefix: 'PN', digits: 6, next: 1 },
      { code: 'PX', name: 'Phiếu xuất kho', prefix: 'PX', digits: 6, next: 1 },
      { code: 'CV', name: 'Phiếu chuyển vị trí', prefix: 'CV', digits: 6, next: 1 },
      { code: 'TC', name: 'Phiếu đổi tình trạng thế chấp', prefix: 'TC', digits: 6, next: 1 },
      { code: 'DC', name: 'Phiếu điều chỉnh tồn', prefix: 'DC', digits: 6, next: 1 },
      { code: 'HSGC', name: 'Đề nghị giải chấp (số = HSGC + yymmdd + số thứ tự trong ngày)', prefix: 'HSGC', digits: 2, next: 1 },
      { code: 'GRP', name: 'Chuyến xe (đăng ký cổng)', prefix: 'GRP', digits: 5, next: 1 },
      { code: 'SP', name: 'Lô vận chuyển', prefix: 'SP', digits: 5, next: 1 },
      { code: 'KH', name: 'Mã khách hàng mới', prefix: 'KH', digits: 6, next: 1 },
      { code: 'LOT', name: 'Lô hàng (khi nhập không có Lot)', prefix: 'LOT', digits: 6, next: 1 },
    ],
  },
  {
    key: 'users', group: 'Hệ thống', icon: '🔑', title: 'Phân quyền', short: 'Phân quyền', idField: 'email', lowerId: true, adminOnly: true,
    help: 'Bấm vào một dòng để sửa họ tên, vai trò, kho, quyền… Email nhập sai / đổi email: mở dòng đó → ✏ Đổi email (giữ nguyên quyền và dữ liệu đang phụ trách).',
    fields: [
      { key: 'email', label: 'Email đăng nhập', type: 'email', required: true },
      { key: 'name', label: 'Họ tên', type: 'text', required: true },
      { key: 'viName', label: 'Tên báo giá (tiếng Việt có dấu)', type: 'text', help: 'Tên in trên Báo giá và các bản in cần tên nhân viên, vd. NGUYỄN VĂN ANH. Để trống = dùng Họ tên' },
      { key: 'phone', label: 'SĐT nhân viên', type: 'text', help: 'In trên Báo giá (dưới tên Sale) và các bản in cần số điện thoại nhân viên' },
      { key: 'role', label: 'Vai trò', type: 'select', options: ROLES.map((r) => r[0]), options3PL: ['tpl'], labels: Object.fromEntries(ROLES.map((r) => [r[0], r[1]])), required: true, default: 'xem' },
      { key: 'warehouses', label: 'Kho được thao tác', type: 'multiref', ref: 'warehouses', help: 'Để trống = tất cả kho' },
      { key: 'carrier', label: 'Thuộc đơn vị vận tải', type: 'ref', ref: 'carriers', help: 'Bắt buộc với vai trò Điều phối vận tải / Tài xế / 3PL (3PL chọn GHA): chỉ thấy dữ liệu của đơn vị này', helpNo3PL: 'Bắt buộc với vai trò Điều phối vận tải / Tài xế: chỉ thấy dữ liệu của đơn vị này' },
      { key: 'threepl', label: 'Mã 3PL (vai trò 3PL)', type: 'ref', ref: 'threepl', only3PL: true, help: 'Vai trò 3PL: mã 3PL trong Danh sách 3-PL của GHA' },
      { key: 'idCard', label: 'CCCD (tài xế)', type: 'text', help: 'Vai trò Tài xế: số CCCD để nhận chuyến' },
      { key: 'isSale', label: 'Cũng là Sale (vai trò khác vẫn bán hàng)', type: 'checkbox', default: false, help: 'Dùng cho người vừa là Quản trị vừa là Sale (chọn Vai trò = Quản trị rồi tích ô này): có tên trong danh sách Sale phụ trách (khách hàng, SO, phân bổ), có thư mục 💼 Sale control. Quyền vẫn theo vai trò chính (Quản trị thấy tất cả)' },
      { key: 'seeAllOrders', label: 'Sale quản trị: xem dữ liệu của mọi sale', type: 'checkbox', default: false, help: 'Dành cho vai trò Kinh doanh. Tích: thấy đơn SO, khách hàng, hoạt động, báo cáo, giá mua (trường 🔒 có "Sale quản trị") của mọi sale và sửa được khách / sale phụ trách. Không tích: chỉ thấy dữ liệu có Sale phụ trách là mình' },
      { key: 'planner', label: 'Kế hoạch (mua – bán – phân bổ, xem giá mua)', type: 'checkbox', default: false, help: 'Chức vụ Kế hoạch (LE 20/12/2026): chọn Vai trò = Kinh doanh / Mua hàng rồi tích ô này. Thấy mọi đơn SO / PO / STO và phân bổ như Sale quản trị, xem được giá mua (trường 🔒 có "Kế hoạch" trong Người được xem). 2 người Kế hoạch (mua nội địa, nhập khẩu) cùng quyền, làm thay được cho nhau' },
      { key: 'plannerAreas', label: 'Kế hoạch phụ trách', type: 'multiref', options: ['Mua nội địa', 'Nhập khẩu'], help: 'Bấm chọn một hoặc cả hai. Chỉ để ghi nhận, 2 vị trí Kế hoạch có quyền như nhau' },
      { key: 'plannerArea', label: 'Kế hoạch phụ trách mặc định', type: 'select', options: ['Mua nội địa', 'Nhập khẩu'], help: 'Mảng chính khi người này phụ trách cả hai' },
      { key: 'formDesigner', label: 'Được thiết lập biểu mẫu', type: 'checkbox', default: false, help: 'Tự thêm / sửa / ẩn trường của danh mục và biểu mẫu đơn hàng (Quản lý trường, nút + Thêm trường) và tự thiết kế mẫu in (phiếu xuất, phiếu nhập, nhãn, đề nghị giải chấp…)' },
      { key: 'active', label: 'Đang hoạt động', type: 'checkbox', default: true },
    ],
  },
];

export const GROUPS = [...new Set(CATALOGS.map((c) => c.group))];
// Biểu mẫu đơn hàng (không phải danh mục): cấu hình trường ở "Quản lý trường" như danh mục.
// Trường "liên kết" (link: { via, field }) tự lấy giá trị từ bản ghi đã chọn ở trường via (vd. khách hàng → điều khoản thanh toán)
export const FORM_DEFS = [
  {
    key: 'soHead', group: 'Biểu mẫu đơn hàng', icon: '🧾', title: 'Đơn bán (SO) – phần chung', short: 'SO phần chung', form: true,
    fields: [
      { key: 'orderKind', label: 'Loại SO', type: 'select', options: ['DBH', 'CPN', 'TMK'], labels: SO_KIND_LABELS, default: 'DBH', fixedChoices: true, listCol: true,
        help: 'DBH: bán hàng thông thường. TMK: trả hàng mượn của khách, app tự lập khi nhập kho PO mượn (POM), không lập tay. CPN: chuyển pháp nhân (VD PLA bán cho VAP): Công ty mua thay cho khách hàng, lưu đơn là lập DO + phiếu xuất ngay, hàng giữ nguyên kho / vị trí, tồn đổi sang công ty mua. Khách trả hàng (DRT) lập từ SO gốc: mở SO → ↩ Tạo đơn trả hàng'},
      { key: 'date', label: 'Ngày tạo đơn', type: 'date', required: true },
      { key: 'company', label: 'Công ty xuất', type: 'ref', ref: 'companies', required: true },
      { key: 'partyCode', label: 'Khách hàng', type: 'ref', ref: 'soldto', required: true },
      { key: 'sales', label: 'Sale phụ trách', type: 'email', help: 'Sale chỉ thấy đơn của mình (trừ người được cho xem đơn của mọi sale)' },
      { key: 'tolerancePct', label: 'Dung sai cho phép (%)', type: 'percent', help: 'Được giao vượt số đặt tối đa bao nhiêu %' },
      { key: 'currency', label: 'Đơn vị tiền tệ', type: 'select', options: ['VNĐ', 'USD'], labels: { 'VNĐ': 'VNĐ', USD: 'USD' }, default: 'VNĐ', fx: true, help: 'Đơn USD: đơn giá nhập theo USD, hiện thêm ô Tỷ giá' },
      { key: 'fxRate', label: 'Tỷ giá (VNĐ/USD)', type: 'number', fx: true, help: 'Chỉ hiện khi đơn là USD. Công thức Thành tiền nhân với trường này (đơn VNĐ tự = 1)' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },
  {
    key: 'soLine', group: 'Biểu mẫu đơn hàng', icon: '📦', title: 'Đơn bán (SO) – dòng hàng', short: 'SO dòng hàng', form: true,
    fields: [
      { key: 'dueDate', label: 'Ngày giao', type: 'date' },
      { key: 'warehouse', label: 'Kho xuất', type: 'ref', ref: 'warehouses' },
      { key: 'item', label: 'Mã hàng', type: 'ref', ref: 'items', required: true },
      { key: 'itemName', label: 'Tên hàng', type: 'text', system: true },
      { key: 'qtyKg', label: 'Số lượng (kg)', type: 'number', required: true },
      { key: 'qtyT', label: 'Số lượng (tấn)', type: 'number', system: true, help: 'Tự quy đổi từ số kg; dùng được trong công thức (vd. đơn giá theo tấn)' },
      { key: 'shipCode', label: 'Mã giao', type: 'ref', ref: 'shipto' },
      { key: 'goodsStatus', label: 'TTHH', type: 'select', options: ['KTC', 'DGC'], help: 'Bỏ trống = KTC hoặc DGC đều được' },
      { key: 'packing', label: 'Kiện / Xá', type: 'select', options: ['Kiện', 'Xá'], help: 'Kiện = hàng có pallet (thủ kho kiểm tra pallet gỗ hay nhựa khi nhập, xuất); Xá = hàng rời không pallet' },
      { key: 'note', label: 'Ghi chú', type: 'text' },
    ],
  },
];
// Trường thông tin nhập khẩu của PO (cột sheet MUA): hidden = ẩn trên form lập đơn; grid = hiện sẵn ở Dạng bảng
const muaF = (key, label, type, more = {}) => ({ key, label, type, hidden: true, grid: true, ...more });
export const PO_IMPORT_FIELDS = [
  // Thứ tự theo LE 15/12/2026: LC (Ngày mở → Số → Tình trạng), tờ khai (Ngày khai → Số → Luồng → Tình trạng).
  // Xuất xứ, Cảng nhập, Cầm hàng (= TTHH) chuyển xuống dòng hàng; bỏ Hãng tàu
  muaF('importKind', 'Hình thức', 'select', { options: ['Nhập khẩu', 'Nội địa'], addable: true }),
  muaF('contractDate', 'Ngày hợp đồng', 'date'),
  muaF('contractNo', 'Số hợp đồng (Mã HĐ)', 'text'),
  muaF('bank', 'Ngân hàng giao dịch', 'select', { options: [], addable: true }),
  muaF('lcDate', 'Ngày mở LC', 'date'),
  muaF('lcNo', 'Số LC', 'text'),
  muaF('lcStatus', 'Tình trạng LC', 'select', { options: ['Chưa mở', 'Đã mở', 'Đã thanh toán'], addable: true, help: 'Tự điền: có Số LC = Đã mở, chưa có = Chưa mở (chọn Đã thanh toán khi đã thanh toán)' }),
  muaF('customsDate', 'Ngày khai HQ', 'date'),
  muaF('customsNo', 'Số tờ khai', 'text'),
  muaF('customsLane', 'Luồng tờ khai', 'select', { options: ['Xanh', 'Vàng', 'Đỏ'], addable: true }),
  muaF('customsStatus', 'Tình trạng tờ khai', 'select', { options: ['Chưa khai', 'Đã khai', 'Đã thông quan'], addable: true, help: 'Tự điền: có Số tờ khai = Đã khai, chưa có = Chưa khai (chọn Đã thông quan khi hàng đã thông quan)' }),
  muaF('bookingNo', 'Số Booking / Bill', 'text'),
  muaF('bctNote', 'Ghi chú BCT', 'text'),
  muaF('paymentDue', 'Hạn thanh toán', 'date'),
  muaF('paymentTerm', 'Điều kiện thanh toán (Payment term)', 'select', { options: ['LC AT SIGHT', 'LC30', 'LC60', 'LC90', 'TT', 'DP'], addable: true }),
  muaF('incoterm', 'Incoterm', 'select', { options: ['CIF', 'CFR', 'FOB', 'EXW', 'DAP', 'DAT', 'DDP'], addable: true }),
  muaF('localFee', 'Phí local', 'currency'),
  muaF('localFeeInvoice', 'Hóa đơn phí local', 'text'),
  muaF('insuranceFee', 'Phí bảo hiểm', 'currency'),
  muaF('insuranceInvoice', 'Hóa đơn phí bảo hiểm', 'text'),
];
// Trường tự thêm (custom) ở phần chung PO trùng tên trường có sẵn, hoặc trùng trường đã chuyển xuống dòng hàng / đã bỏ → không hiện
export const PO_HEAD_DROP_LABELS = ['xuat xu', 'xuat xu (orig)', 'orig', 'cang nhap', 'hang tau', 'cam hang'];
FORM_DEFS.push(
  {
    key: 'poHead', group: 'Biểu mẫu đơn hàng', icon: '🧾', title: 'Đơn mua (PO) – phần chung', short: 'PO phần chung', form: true, dedupeLabels: true,
    fields: [
      { key: 'date', label: 'Ngày tạo đơn', type: 'date', required: true },
      { key: 'company', label: 'Công ty mua', type: 'ref', ref: 'companies', required: true },
      { key: 'orderKind', label: 'Loại PO', type: 'select', options: ['PON', 'POK', 'POM'], labels: PO_KIND_LABELS, default: 'PON', fixedChoices: true, listCol: true,
        help: 'PON: mua của nhà cung cấp (thông thường). POK: mua lại hàng của khách hàng (chọn thẳng mã khách, không cần tích vai trò NCC). POM: mượn hàng của khách, nhập vào kho KHO KHÁCH HÀNG; nhập kho xong app tự lập SO trả (TMK), không trả được thì Complete SO trả → PO thành POK' },
      { key: 'partyCode', label: 'Nhà cung cấp', type: 'ref', ref: 'suppliers', required: true },
      { key: 'sales', label: 'Sale phụ trách', type: 'email', help: 'Sale chỉ thấy đơn của mình (trừ người được cho xem đơn của mọi sale)' },
      { key: 'tolerancePct', label: 'Dung sai cho phép (%)', type: 'percent', help: 'Được nhận vượt số đặt tối đa bao nhiêu %' },
      { key: 'currency', label: 'Đơn vị tiền tệ', type: 'select', options: ['VNĐ', 'USD'], labels: { 'VNĐ': 'VNĐ', USD: 'USD' }, default: 'VNĐ', fx: true, help: 'Đơn USD: đơn giá nhập theo USD, hiện thêm ô Tỷ giá' },
      { key: 'fxRate', label: 'Tỷ giá (VNĐ/USD)', type: 'number', fx: true, help: 'Chỉ hiện khi đơn là USD. Công thức Thành tiền nhân với trường này (đơn VNĐ tự = 1)' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
      // Thông tin nhập khẩu theo sheet MUA (MUA 2026.xlsm): mặc định ẩn trên form lập đơn, nhập ở "Dạng bảng" của danh sách PO
      // (quản trị bỏ ẩn ở Quản lý trường nếu muốn nhập trên form)
      ...PO_IMPORT_FIELDS,
    ],
  },
  {
    key: 'poLine', group: 'Biểu mẫu đơn hàng', icon: '📦', title: 'Đơn mua (PO) – dòng hàng', short: 'PO dòng hàng', form: true,
    fields: [
      { key: 'dueDate', label: 'Ngày hàng về (ETA)', type: 'date' },
      { key: 'warehouse', label: 'Kho nhập', type: 'ref', ref: 'warehouses' },
      { key: 'item', label: 'Mã hàng', type: 'ref', ref: 'items', required: true },
      { key: 'itemName', label: 'Tên hàng', type: 'text', system: true },
      { key: 'qtyKg', label: 'Số lượng (kg)', type: 'number', required: true },
      { key: 'qtyT', label: 'Số lượng (tấn)', type: 'number', system: true, help: 'Tự quy đổi từ số kg; dùng được trong công thức (vd. đơn giá theo tấn)' },
      { key: 'origin', label: 'Xuất xứ (ORIG)', type: 'text' },
      { key: 'goodsStatus', label: 'TTHH (cầm hàng)', type: 'select', options: ['KTC', 'HTC', 'DGC'], help: 'KTC = không thế chấp, HTC = hàng thế chấp (cột Cầm hàng sheet MUA). Điền sẵn tình trạng trên phiếu nhập kho' },
      { key: 'port', label: 'Cảng nhập', type: 'text', help: 'Chọn vị trí của Kho chung cảng (bấm + để thêm cảng mới). Chọn cảng thì Kho nhập tự điền kho cảng của công ty mua' },
      { key: 'packing', label: 'Kiện / Xá', type: 'select', options: ['Kiện', 'Xá'], help: 'Kiện = hàng có pallet (thủ kho kiểm tra pallet gỗ hay nhựa khi nhập, xuất); Xá = hàng rời không pallet' },
      { key: 'note', label: 'Ghi chú', type: 'text' },
    ],
  },
  {
    key: 'stoHead', group: 'Biểu mẫu đơn hàng', icon: '🧾', title: 'Lệnh chuyển kho (STO) – phần chung', short: 'STO phần chung', form: true,
    fields: [
      { key: 'date', label: 'Ngày tạo đơn', type: 'date', required: true },
      { key: 'company', label: 'Công ty chủ hàng', type: 'ref', ref: 'companies', required: true },
      { key: 'tolerancePct', label: 'Dung sai cho phép (%)', type: 'percent', help: 'Được xuất vượt số lệnh tối đa bao nhiêu %' },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },
  {
    key: 'stoLine', group: 'Biểu mẫu đơn hàng', icon: '📦', title: 'Lệnh chuyển kho (STO) – dòng hàng', short: 'STO dòng hàng', form: true,
    fields: [
      { key: 'dueDate', label: 'Ngày chuyển', type: 'date' },
      { key: 'fromWarehouse', label: 'Kho xuất', type: 'ref', ref: 'warehouses', required: true },
      { key: 'toWarehouse', label: 'Kho nhập', type: 'ref', ref: 'warehouses', required: true },
      { key: 'item', label: 'Mã hàng', type: 'ref', ref: 'items', required: true },
      { key: 'itemName', label: 'Tên hàng', type: 'text', system: true },
      { key: 'qtyKg', label: 'Số lượng (kg)', type: 'number', required: true },
      { key: 'qtyT', label: 'Số lượng (tấn)', type: 'number', system: true, help: 'Tự quy đổi từ số kg; dùng được trong công thức (vd. đơn giá theo tấn)' },
      { key: 'goodsStatus', label: 'TTHH', type: 'select', options: ['KTC', 'HTC', 'DGC'], help: 'Bỏ trống = tình trạng nào cũng được' },
      { key: 'packing', label: 'Kiện / Xá', type: 'select', options: ['Kiện', 'Xá'], help: 'Kiện = hàng có pallet (thủ kho kiểm tra pallet gỗ hay nhựa khi nhập, xuất); Xá = hàng rời không pallet' },
      { key: 'note', label: 'Ghi chú', type: 'text' },
    ],
  },
);
// Biểu mẫu nghiệp vụ (phiếu kho, chuyến xe, dự kiến xuất…): chưa có trường có sẵn nào cấu hình được,
// người thiết kế biểu mẫu bấm "+ Thêm trường" ngay trên form để thêm trường bổ sung (lưu kèm bản ghi)
const OPS = 'Biểu mẫu nghiệp vụ';
FORM_DEFS.push(
  { key: 'mvIn', group: OPS, icon: '📥', title: 'Phiếu nhập kho (PN)', short: 'Phiếu nhập kho', form: true, ops: true, fields: [] },
  { key: 'mvOut', group: OPS, icon: '📤', title: 'Phiếu xuất kho (PX)', short: 'Phiếu xuất kho', form: true, ops: true, fields: [] },
  { key: 'mvMove', group: OPS, icon: '🔀', title: 'Phiếu chuyển vị trí (CV)', short: 'Phiếu chuyển vị trí', form: true, ops: true, fields: [] },
  { key: 'mvStatus', group: OPS, icon: '🔒', title: 'Phiếu đổi tình trạng (TC)', short: 'Phiếu đổi tình trạng', form: true, ops: true, fields: [] },
  { key: 'mvAdjust', group: OPS, icon: '⚖️', title: 'Phiếu điều chỉnh tồn (DC)', short: 'Phiếu điều chỉnh', form: true, ops: true, fields: [] },
  { key: 'tripReg', group: OPS, icon: '🚚', title: 'Đăng ký xe vào cổng', short: 'Đăng ký xe', form: true, ops: true, fields: [] },
  { key: 'tripExt', group: OPS, icon: '🧾', title: 'Đơn vận tải ngoài hệ thống', short: 'Đơn vận tải ngoài HT', form: true, ops: true, fields: [] },
  { key: 'tripPlan', group: OPS, icon: '🚛', title: 'Chia xe / chuyến điều phối', short: 'Chuyến điều phối', form: true, ops: true, fields: [] },
  { key: 'shipPlan', group: OPS, icon: '🗓️', title: 'Dự kiến xuất kho', short: 'Dự kiến xuất', form: true, ops: true, fields: [] },
  { key: 'stockCount', group: OPS, icon: '📋', title: 'Phiếu kiểm kê / cycle count', short: 'Phiếu kiểm kê', form: true, ops: true, fields: [] },
  { key: 'releaseReq', group: OPS, icon: '🏦', title: 'Đề nghị giải chấp', short: 'Đề nghị giải chấp', form: true, ops: true, fields: [] },
  { key: 'drtForm', group: OPS, icon: '↩', title: 'Đơn khách trả hàng (DRT)', short: 'Đơn trả hàng DRT', form: true, ops: true, fields: [] },
  { key: 'rtvForm', group: OPS, icon: '↩', title: 'Trả hàng nhà cung cấp (RTV)', short: 'Trả hàng NCC', form: true, ops: true, fields: [] },
  { key: 'palletMove', group: OPS, icon: '🪵', title: 'Nhập / điều chỉnh / trả pallet', short: 'Phiếu pallet', form: true, ops: true, fields: [] },
);
// Biểu mẫu thư mục Sale control: khách đang tiếp cận (chưa có mã) và hoạt động chăm sóc khách.
// Trường có sẵn đổi tên / ẩn / bắt buộc ở Quản lý trường; danh sách chọn có `addable` thì sale bấm (+) thêm lựa chọn ngay trên form
const SALE = 'Biểu mẫu Sale';
export const PROSPECT_STAGES = ['Mới tiếp cận', 'Đang chăm sóc', 'Đã báo giá', 'Đang thử hàng', 'Ngừng theo dõi'];
export const ACTIVITY_TYPES = ['Gọi điện', 'Gặp khách', 'Gửi mẫu', 'Báo giá', 'Zalo / Email', 'Khác'];
FORM_DEFS.push(
  {
    key: 'prospect', group: SALE, icon: '🎯', title: 'Khách hàng đang tiếp cận', short: 'Khách đang tiếp cận', form: true,
    fields: [
      { key: 'name', label: 'Tên khách hàng', type: 'text', required: true, help: 'Ghi tạm cũng được. Đúng tên theo giấy phép thì sửa khi Tạo mã khách hàng' },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text' },
      { key: 'contact', label: 'Người liên hệ', type: 'text' },
      { key: 'phone', label: 'Điện thoại', type: 'phone' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'address', label: 'Địa chỉ', type: 'textarea' },
      { key: 'plasticType', label: 'Loại hạt quan tâm', type: 'select', options: ['Nguyên sinh', 'Tái sinh', 'Cả hai'] },
      { key: 'productsUsed', label: 'Loại hạt khách đang dùng', type: 'text' },
      { key: 'monthlyVolume', label: 'Sản lượng (tấn/tháng)', type: 'number' },
      { key: 'source', label: 'Nguồn khách', type: 'select', options: ['Giới thiệu', 'Online', 'Hội chợ', 'Tự tìm', 'Khác'], addable: true },
      { key: 'stage', label: 'Giai đoạn', type: 'select', options: PROSPECT_STAGES, default: 'Mới tiếp cận', addable: true },
      { key: 'note', label: 'Ghi chú', type: 'textarea' },
    ],
  },
  {
    key: 'activity', group: SALE, icon: '📞', title: 'Hoạt động chăm sóc khách hàng', short: 'Hoạt động KH', form: true,
    fields: [
      { key: 'date', label: 'Ngày', type: 'date', required: true, default: 'today' },
      { key: 'type', label: 'Loại hoạt động', type: 'select', options: ACTIVITY_TYPES, required: true, addable: true },
      { key: 'content', label: 'Nội dung', type: 'textarea' },
      { key: 'result', label: 'Kết quả', type: 'textarea' },
      { key: 'nextAction', label: 'Việc tiếp theo', type: 'text' },
      { key: 'nextDate', label: 'Hẹn ngày', type: 'date' },
    ],
  },
);
// Báo giá cho Sale (LE 20/12/2026): /sale/bao-gia. Danh sách chọn có addable → Sale bấm (+) thêm lựa chọn ngay trên form,
// quản trị bấm ☆ đặt mặc định chung; Sale lưu mặc định riêng của mình bằng nút 📌 trên form báo giá
export const QUOTE_COND_LABELS = ['Giá', 'Giao hàng', 'Thanh toán', 'Đóng gói', 'Chứng từ', 'Ghi chú'];
FORM_DEFS.push(
  {
    key: 'quote', group: SALE, icon: '📄', title: 'Báo giá – phần chung', short: 'Báo giá', form: true,
    fields: [
      { key: 'date', label: 'Ngày báo giá', type: 'date', required: true, default: 'today' },
      { key: 'validDays', label: 'Hiệu lực (số ngày)', type: 'number', options: [3, 7, 15, 30], addable: true, default: 7,
        help: 'Báo giá hết hiệu lực sau số ngày này (in thành dòng Hiệu lực trong khung Điều kiện)' },
      { key: 'currency', label: 'Đơn vị tiền tệ', type: 'select', options: ['VNĐ', 'USD'], default: 'VNĐ' },
      { key: 'vat', label: 'VAT', type: 'percent', options: [0, 5, 8, 10], addable: true, default: 8,
        help: '0% = đơn giá đã gồm VAT (in câu "Đơn giá đã bao gồm VAT", không tính thêm thuế)' },
      { key: 'contact', label: 'Người liên hệ', type: 'text' },
      { key: 'contactPhone', label: 'Điện thoại liên hệ', type: 'phone' },
      { key: 'note', label: 'Lời ngỏ / ghi chú đầu báo giá', type: 'textarea',
        help: 'Để trống = "<Công ty> trân trọng gửi Quý khách bảng báo giá như sau:"' },
    ],
  },
  {
    key: 'quoteLine', group: SALE, icon: '📦', title: 'Báo giá – dòng hàng', short: 'Báo giá dòng hàng', form: true,
    fields: [
      { key: 'item', label: 'Mã hàng', type: 'ref', ref: 'items', required: true },
      { key: 'itemName', label: 'Tên hàng', type: 'text' },
      { key: 'origin', label: 'Xuất xứ', type: 'text', options: ['Thái Lan', 'Hàn Quốc', 'Đài Loan', 'Trung Quốc', 'Singapore', 'Ả Rập Xê Út', 'Việt Nam'], addable: true,
        help: 'Có dòng nào chọn xuất xứ thì bản in có cột Xuất xứ (sau Tên hàng); không dòng nào chọn thì không in cột này' },
      { key: 'unit', label: 'ĐVT', type: 'text', options: ['KG', 'Tấn'], addable: true, default: 'KG' },
      { key: 'qty', label: 'Số lượng', type: 'number',
        help: 'Không bắt buộc. Không dòng nào có số lượng → bản in chỉ có STT, Mã hàng, Tên hàng, ĐVT, Đơn giá, Ghi chú' },
      { key: 'price', label: 'Đơn giá', type: 'currency', required: true },
      { key: 'note', label: 'Ghi chú', type: 'text' },
    ],
  },
  {
    key: 'quoteCond', group: SALE, icon: '📝', title: 'Báo giá – điều kiện', short: 'Điều kiện báo giá', form: true,
    fields: [
      { key: 'label', label: 'Điều kiện', type: 'text', options: QUOTE_COND_LABELS, addable: true },
      { key: 'content', label: 'Nội dung', type: 'text', options: ['Giao tại kho khách', 'Giao tại kho bên bán', 'Chuyển khoản trước khi giao hàng', 'Chuyển khoản 30 ngày kể từ ngày giao hàng', 'Bao 25 kg, pallet gỗ', 'Có COA / MSDS'], addable: true },
    ],
  },
);
// Mã biểu mẫu trường bổ sung của phiếu kho theo loại phiếu
export const MV_FORM = { in: 'mvIn', out: 'mvOut', move: 'mvMove', status: 'mvStatus', adjust: 'mvAdjust' };
export const catalogByKey = (k) => CATALOGS.find((c) => c.key === k) || FORM_DEFS.find((c) => c.key === k);
// Tên hiển thị của 1 bản ghi khi được chọn ở trường ref
export const refLabel = (row) => (row ? [row.code || row.plate || row.idCard || row.email, row.name].filter(Boolean).join(' – ') : '');
export const refValue = (catalog, row) => {
  const c = catalogByKey(catalog);
  return c.idOf ? c.idOf(row) : row[c.idField];
};
