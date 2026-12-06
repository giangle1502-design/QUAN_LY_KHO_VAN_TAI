import { useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { useMovesRange } from '../lib/slips';
import { MOVE_TYPES } from '../lib/stock';
import { addDays, asOfPresets } from '../lib/stockAsOf';
import { vnDate } from '../lib/trips';
import { fmtDate } from '../lib/utils';

// ============================================================================
// Ô "Tồn đến ngày" cho báo cáo tồn kho: chọn ngày + nút chọn nhanh (Hôm nay, Ngày mai, Cuối tuần / tháng).
// Hiện số phiếu có ngày sau ngày đang xem (đã ghi tồn nhưng chưa tính vào tồn của ngày này).
// Dùng chung kết nối phiếu kho với useStockAsOf nên không tốn thêm lượt đọc.
// ============================================================================

export default function AsOfPicker({ value, onChange }) {
  const { inMyWarehouses } = useApp();
  const today = vnDate();
  const day = value || today;
  const presets = asOfPresets(today);
  const { rows } = useMovesRange(addDays(day, 1), '9999');
  const later = useMemo(() => rows.filter((m) => m.status === 'posted' && m.date > day && inMyWarehouses(m.warehouse))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id))), [rows, day, inMyWarehouses]);
  const tip = later.slice(0, 30).map((m) => `${m.id} · ${MOVE_TYPES[m.type]?.label || m.type} · ngày ${fmtDate(m.date)}${m.orderId ? ` · ${m.orderId}` : ''}`).join('\n')
    + (later.length > 30 ? `\n… và ${later.length - 30} phiếu khác` : '');
  return (
    <div className="as-of no-print" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <label className="small" style={{ fontWeight: 600 }} htmlFor="as-of-date">Tồn đến ngày</label>
      <input id="as-of-date" type="date" value={day} onChange={(e) => onChange(e.target.value || today)} style={{ width: 150 }}
        title="Tồn kho tính đến hết ngày này: phiếu nhập / xuất có ngày sau ngày này chưa được tính" />
      <div className="seg seg-wrap" title="Chọn nhanh ngày xem tồn">
        {presets.map(([k, label, d]) => <button key={k} type="button" className={d === day ? 'on' : ''} onClick={() => onChange(d)}>{label}</button>)}
      </div>
      {later.length > 0 && (
        <span className="small" style={{ color: 'var(--amber)' }} title={tip}>
          ⓘ {later.length} phiếu có ngày sau {fmtDate(day)} chưa tính vào tồn
        </span>
      )}
    </div>
  );
}
