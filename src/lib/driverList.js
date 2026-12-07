import { collection, doc, getDocs, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { catalogByKey } from '../catalogs';
import { docIdOf } from './fields';
import { exportTemplate, readFirstSheet, toNumber } from './excel';
import { norm, today } from './utils';

// ============================================================================
// Danh sách tài xế & xe thường chạy do đơn vị vận tải gửi (LE 07/12/2026)
// 1 file Excel, mỗi dòng 1 tài xế: Họ tên, CCCD, SĐT, GPLX + các số xe tài xế đó thường chạy.
// Nhập 1 lần ghi vào 2 danh mục: Tài xế (mã = CCCD) và Xe vận tải (mã = biển số, gắn CCCD tài xế thường chạy).
// Xe khác (3PL, xe thuê thỉnh thoảng) KHÔNG cần có trong danh sách: vẫn gõ số xe tự do trên Shipment / link tài xế.
// ============================================================================

const plateKey = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const VEH_TYPES = catalogByKey('vehicles')?.fields.find((f) => f.key === 'vehicleType')?.options || [];

// Cột của file: [khóa, tiêu đề, ghi chú]
export const DL_COLS = [
  ['carrier', 'Đơn vị vận tải', 'Kiểu: Chữ. Ghi MÃ hoặc TÊN đơn vị vận tải trong danh mục Đơn vị vận tải (VD QL hoặc Quang Lộc).\nBắt buộc với quản trị. Tài khoản đơn vị vận tải: để trống, hệ thống tự ghi đơn vị của mình.'],
  ['name', 'Họ tên tài xế', 'Kiểu: Chữ. Bắt buộc (để trống vẫn nhập được, dòng được đánh dấu ⚠ để bổ sung sau).\nVD: Nguyễn Văn An'],
  ['idCard', 'Số CCCD', 'Kiểu: Chữ (giữ số 0 đầu, nên định dạng ô là Text). Mã nhận diện tài xế: trùng CCCD đã có thì cập nhật tài xế đó.\nThiếu CCCD: chỉ nhập xe (kèm tên, SĐT tài xế trên xe), không tạo tài xế.\nVD: 079123456789'],
  ['phone', 'Số điện thoại', 'Kiểu: Chữ. Không bắt buộc.\nVD: 0909123456'],
  ['license', 'Số GPLX', 'Kiểu: Chữ. Số giấy phép lái xe. Không bắt buộc.\nVD: 790123456789'],
  ['plates', 'Số xe thường chạy', 'Kiểu: Chữ. Biển số các xe tài xế này thường chạy, nhiều xe cách nhau dấu phẩy hoặc chấm phẩy.\nGõ 51C-123.45 hay 51C12345 đều được. Trùng biển số đã có thì cập nhật xe đó.\nXe 3PL / xe thuê thỉnh thoảng mới chạy: KHÔNG cần ghi, khi chạy gõ số xe tự do.\nVD: 51C-123.45, 51D-678.90'],
  ['vehicleType', 'Loại xe', `Kiểu: Danh sách. Không bắt buộc. Áp cho mọi xe trên dòng.\nGõ một trong: ${VEH_TYPES.filter(Boolean).join(' | ')} (gõ loại khác vẫn nhận).`],
  ['payload', 'Tải trọng (tấn)', 'Kiểu: Số. Không bắt buộc. Áp cho mọi xe trên dòng. Dấu chấm thập phân.\nVD: 15'],
  ['note', 'Ghi chú', 'Kiểu: Chữ. Không bắt buộc. Ghi vào xe.'],
];

// File mẫu trống (ví dụ nằm trong ghi chú từng cột và sheet Huong dan)
export function downloadDriverListTemplate() {
  exportTemplate('Mau_danh_sach_tai_xe_xe', DL_COLS.map((c) => c[1]), DL_COLS.map((c) => c[2]));
}

// Xuất danh sách hiện có theo đúng mẫu (sửa rồi nhập lại được)
export function exportDriverList(drivers, vehicles, carrierCode) {
  const ds = drivers.filter((d) => !carrierCode || d.carrier === carrierCode);
  const vs = vehicles.filter((v) => !carrierCode || v.carrier === carrierCode);
  const rows = ds.map((d) => {
    const mine = vs.filter((v) => v.idCard && v.idCard === d.idCard);
    return [d.carrier || '', d.name || '', d.idCard || '', d.phone || '', d.license || '', mine.map((v) => v.plate).join(', '), mine[0]?.vehicleType || '', mine[0]?.payload ?? '', ''];
  });
  // Xe chưa gắn tài xế trong danh mục
  vs.filter((v) => !v.idCard || !ds.some((d) => d.idCard === v.idCard))
    .forEach((v) => rows.push([v.carrier || '', v.driverName || '', '', v.driverPhone || '', '', v.plate, v.vehicleType || '', v.payload ?? '', v.note || '']));
  exportTemplate(`Danh_sach_tai_xe_xe_${today()}`, DL_COLS.map((c) => c[1]), DL_COLS.map((c) => c[2]), rows);
}

// Nhập file. app: { email, isAdmin, myCarrier }. Trả về số liệu + ghi chú từng dòng
export async function importDriverList(file, app) {
  const sheet = await readFirstSheet(file);
  if (sheet.length < 2) throw new Error('File không có dữ liệu (dòng 1 là tiêu đề, dữ liệu từ dòng 2).');
  const header = sheet[0].map(norm);
  const col = Object.fromEntries(DL_COLS.map(([k, label]) => [k, header.findIndex((h) => h && (h === norm(label) || h === norm(k)))]));
  // Nhận vài tên cột hay gặp trong file đơn vị vận tải gửi
  const alias = { name: ['ten tai xe', 'ho ten', 'ten'], idCard: ['cccd', 'so cccd/cmnd', 'cmnd'], phone: ['sdt', 'dien thoai'], license: ['gplx', 'bang lai', 'so bang lai'], plates: ['so xe', 'bien so', 'bien so xe'] };
  Object.entries(alias).forEach(([k, names]) => { if (col[k] < 0) col[k] = header.findIndex((h) => names.includes(h)); });
  if (col.idCard < 0 && col.plates < 0) throw new Error('Thiếu cột Số CCCD và Số xe thường chạy. Hãy dùng File mẫu.');

  const [carriers, drivers, vehicles] = await Promise.all(['carriers', 'drivers', 'vehicles'].map((c) => getDocs(collection(db, c)).then((s) => s.docs.map((d) => ({ _id: d.id, ...d.data() })))));
  const findCarrier = (raw) => {
    const t = norm(raw);
    if (!t) return null;
    return carriers.find((c) => norm(c.code) === t) || carriers.find((c) => norm(c.name) === t) || null;
  };
  const drvById = new Map(drivers.map((d) => [d._id, d]));
  const vehByKey = new Map(vehicles.map((v) => [plateKey(v.plate || v._id), v]));
  const cell = (cells, k) => (col[k] >= 0 ? cells[col[k]] : '');
  const txt = (cells, k) => String(cell(cells, k) ?? '').trim();

  const notes = [];
  const skipped = [];
  const dWrites = new Map();
  const vWrites = new Map();
  sheet.slice(1).forEach((cells, idx) => {
    const line = idx + 2;
    if (cells.every((c) => String(c ?? '').trim() === '')) return;
    // Đơn vị vận tải: tài khoản đơn vị vận tải luôn là đơn vị của mình
    let carrier = app.myCarrier || '';
    if (!carrier) {
      const c = findCarrier(txt(cells, 'carrier'));
      if (!c) return skipped.push(`Dòng ${line}: đơn vị vận tải "${txt(cells, 'carrier')}" chưa có trong danh mục (ghi mã hoặc tên đơn vị)`);
      carrier = c.code || c._id;
    }
    const idCard = txt(cells, 'idCard').replace(/\s+/g, '');
    const name = txt(cells, 'name');
    const phone = txt(cells, 'phone');
    const license = txt(cells, 'license');
    const plates = txt(cells, 'plates').split(/[,;\n]+/).map((p) => p.trim().toUpperCase()).filter(Boolean);
    if (!idCard && !plates.length) return skipped.push(`Dòng ${line}: thiếu cả Số CCCD và Số xe (cần ít nhất 1)`);
    const miss = [];
    if (!name) miss.push('họ tên');
    if (idCard) {
      const old = drvById.get(docIdOf(catalogByKey('drivers'), { idCard }));
      if (old && old.carrier && old.carrier !== carrier && !app.isAdmin) {
        skipped.push(`Dòng ${line}: CCCD ${idCard} đang thuộc đơn vị ${old.carrier}, báo quản trị chuyển`);
      } else {
        if (old && old.carrier && old.carrier !== carrier) notes.push(`Dòng ${line}: tài xế CCCD ${idCard} chuyển từ ${old.carrier} sang ${carrier}`);
        // Ô trống không xóa dữ liệu cũ
        dWrites.set(idCard, { isNew: !old, data: { idCard, carrier, ...(name ? { name } : {}), ...(phone ? { phone } : {}), ...(license ? { license } : {}) } });
      }
    }
    const vehicleType = txt(cells, 'vehicleType');
    const vtMatch = VEH_TYPES.find((o) => norm(o) === norm(vehicleType)) || vehicleType;
    const payload = col.payload >= 0 && String(cell(cells, 'payload') ?? '').trim() !== '' ? toNumber(cell(cells, 'payload')) : null;
    const note = txt(cells, 'note');
    for (const plate of plates) {
      const old = vehByKey.get(plateKey(plate));
      if (old && old.carrier && old.carrier !== carrier) {
        skipped.push(`Dòng ${line}: xe ${plate} đã có trong danh sách của đơn vị ${old.carrier}, không ghi đè`);
        continue;
      }
      const keepPlate = old?.plate || plate;
      vWrites.set(plateKey(plate), { id: old?._id || docIdOf(catalogByKey('vehicles'), { plate }), isNew: !old, data: {
        plate: keepPlate, carrier,
        ...(idCard ? { idCard } : {}), ...(name ? { driverName: name } : {}), ...(phone ? { driverPhone: phone } : {}),
        ...(vtMatch ? { vehicleType: vtMatch } : {}), ...(payload != null ? { payload } : {}), ...(note ? { note } : {}),
      } });
    }
    if (miss.length) notes.push(`Dòng ${line}: còn thiếu ${miss.join(', ')} ⚠`);
  });

  const all = [
    ...[...dWrites.values()].map((w) => ({ coll: 'drivers', id: docIdOf(catalogByKey('drivers'), w.data), ...w })),
    ...[...vWrites.values()].map((w) => ({ coll: 'vehicles', ...w })),
  ];
  for (let i = 0; i < all.length; i += 400) {
    const batch = writeBatch(db);
    all.slice(i, i + 400).forEach((w) => batch.set(doc(db, w.coll, w.id), {
      ...w.data, updatedAt: serverTimestamp(), updatedBy: app.email,
      ...(w.isNew ? { createdAt: serverTimestamp(), createdBy: app.email } : {}),
    }, { merge: true }));
    await batch.commit();
  }
  const cnt = (coll, isNew) => all.filter((w) => w.coll === coll && w.isNew === isNew).length;
  return { drvNew: cnt('drivers', true), drvUpd: cnt('drivers', false), vehNew: cnt('vehicles', true), vehUpd: cnt('vehicles', false), skipped, notes };
}
