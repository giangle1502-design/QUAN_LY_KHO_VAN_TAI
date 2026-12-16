import { useRef, useState } from 'react';
import { exportSheets, sampleTemplate } from '../lib/excel';
import { readFirstSheet, toNumber, toYmd } from '../../../lib/excel';
import { fmtDate } from '../lib/utils';

// Nút Excel của danh mục nhân sự: 📄 File mẫu (ghi chú từng cột) · ⬆ Nhập Excel · ⬇ Xuất Excel
// cols: [{ key, label, note, type: 'text' | 'number' | 'date', sample }]
// onImport(items) nhận mảng object theo key (ngày đã đổi về yyyy-mm-dd), trả về chuỗi kết quả
export default function CatalogExcel({ name, cols, rows, onImport, canImport = true }) {
  const ref = useRef(null);
  const [msg, setMsg] = useState('');
  const template = () => sampleTemplate(`Mau${name}`, [Object.fromEntries(cols.map((c) => [c.label, c.sample ?? '']))],
    Object.fromEntries(cols.map((c) => [c.label, c.note || ''])));
  const doExport = () => exportSheets(`${name}`, {
    [name]: rows.map((r) => Object.fromEntries(cols.map((c) => [c.label, c.type === 'date' ? fmtDate(r[c.key]) : r[c.key] ?? '']))),
  });
  const importFile = async (file) => {
    setMsg('');
    try {
      const [head = [], ...body] = await readFirstSheet(file);
      const idx = Object.fromEntries(cols.map((c) => [c.key, head.findIndex((h) => String(h).trim().toLowerCase() === c.label.toLowerCase())]));
      const items = body.map((r) => Object.fromEntries(cols.map((c) => {
        const v = idx[c.key] >= 0 ? r[idx[c.key]] : '';
        return [c.key, c.type === 'date' ? toYmd(v) : c.type === 'number' ? (v === '' || v == null ? '' : toNumber(v)) : String(v ?? '').trim()];
      }))).filter((x) => Object.values(x).some((v) => v !== '' && v != null));
      if (!items.length) return setMsg('Lỗi: file không có dòng dữ liệu (sheet đầu tiên, dòng 1 là tiêu đề).');
      setMsg(await onImport(items));
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  return (
    <>
      <button className="btn" onClick={template}>📄 File mẫu</button>
      {canImport && <button className="btn" onClick={() => ref.current.click()}>⬆ Nhập Excel</button>}
      <button className="btn" onClick={doExport}>⬇ Xuất Excel</button>
      <input ref={ref} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; }} />
      {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ flexBasis: '100%' }}>{msg}</div>}
    </>
  );
}
