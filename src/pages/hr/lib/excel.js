import * as XLSX from 'xlsx';

// sheets: { 'Tên sheet': [ {cột: giá trị}, ... ] }
export function exportSheets(fileName, sheets) {
  const wb = XLSX.utils.book_new();
  Object.entries(sheets).forEach(([name, rows]) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '': 'Không có dữ liệu' }]);
    const cols = Object.keys(rows[0] || { '': '' });
    ws['!cols'] = cols.map((c) => ({
      wch: Math.min(50, Math.max(c.length, ...rows.slice(0, 200).map((r) => String(r[c] ?? '').length)) + 2),
    }));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  });
  XLSX.writeFile(wb, `${fileName}.xlsx`);
}

// File mẫu có ghi chú (comment) trên từng ô tiêu đề + sheet "Huong dan" (theo quy tắc dự án), dùng hàm chung của app kho.
// sample: mảng dòng ví dụ {Tiêu đề: giá trị}; notes: {Tiêu đề: 'Kiểu dữ liệu. Bắt buộc/không. Ví dụ …'}
import { exportTemplate } from '../../../lib/excel';
export function sampleTemplate(fileName, sample, notes = {}) {
  const headers = Object.keys(sample[0] || notes);
  exportTemplate(fileName, headers, headers.map((h) => notes[h] || ''), sample.map((r) => headers.map((h) => r[h] ?? '')));
}
