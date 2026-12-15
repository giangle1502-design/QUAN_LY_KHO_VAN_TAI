import { STATUS_META, fmtTime, purposeLabel, stagesOf, tripContList } from '../lib/trips';
import { useCompanies, useMyWarehouses } from '../lib/hooks';
import { fmtNum } from '../lib/utils';
import { hasKeeper } from '../lib/whGroups';
import { WithAdd } from './FormTools';
import Select from './Select';

export function StatusBadge({ status }) {
  const m = STATUS_META[status] || { label: status };
  return <span className={'badge ' + (m.tone || '')}>{m.label}</span>;
}

export function Pipeline({ trip }) {
  const stages = stagesOf(trip);
  const idx = stages.indexOf(trip.status);
  return (
    <div className="pipeline" title={stages.map((s) => STATUS_META[s].label).join(' → ')}>
      {stages.map((s, i) => <span key={s} className={i <= idx ? 'on ' + (STATUS_META[s].tone || '') : ''} />)}
    </div>
  );
}

// Chọn kho đang thao tác (chỉ các kho được giao)
export function WarehousePicker({ value, onChange, allowAll = true }) {
  const list = useMyWarehouses();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {allowAll && <option value="">Tất cả kho</option>}
      {list.map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}{!hasKeeper(w.code) ? ' (không bảo vệ)' : ''}</option>)}
    </Select>
  );
}

// Chọn công ty chủ hàng
export function CompanyPicker({ value, onChange, allowAll = true, required, noAdd }) {
  const list = useCompanies();
  const sel = (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {allowAll ? <option value="">Tất cả công ty</option> : <option value="">{required ? '-- Chọn công ty --' : '-- Không ghi công ty --'}</option>}
      {list.map((c) => <option key={c.code} value={c.code}>{c.code}{c.name && c.name !== c.code ? ` – ${c.name}` : ''}{c.kind === 'Công ty khách' ? ' (khách)' : ''}</option>)}
    </Select>
  );
  // Ô chọn trên form (không phải bộ lọc): có nút (+) thêm công ty
  return allowAll || noAdd ? sel : <WithAdd cat="companies" onAdded={(id) => onChange(id)}>{sel}</WithAdd>;
}

export const totalPayload = (t) => (t.lines || []).reduce((s, l) => s + (Number(l.payload) || 0), 0);

// Thẻ 1 chuyến xe: thông tin xe + danh sách khách/lô, phần thao tác truyền qua children
export function TripCard({ trip: t, timeLabel, timeValue, children, onOpen }) {
  return (
    <div className="trip-card">
      <div className="trip-head">
        <div className="trip-main" onClick={onOpen} style={onOpen ? { cursor: 'pointer' } : undefined}>
          <span className="plate">{t.plate}</span>
          {tripContList(t).length ? <span className="mono cont-no" title="Số cont">📦 {tripContList(t).join(', ')}</span> : null}
          <span className="small mono">{t.id}</span>
          <span className="badge">{t.yard === 'dest' ? 'Giao hàng vào kho' : purposeLabel(t.purpose)}</span>
          <span className="badge blue">{t.yard === 'dest' ? `Từ ${t.pickupName || t.warehouse}` : `Kho ${t.warehouse}`}</span>
          {t.dock && <span className="badge purple">Cửa {t.dock}</span>}
          <StatusBadge status={t.status} />
        </div>
        <div className="trip-actions">{children}</div>
      </div>
      <div className="trip-sub small">
        {t.driverName}{t.idCard ? ` · CCCD ${t.idCard}` : ''}{t.driverPhone ? ` · ${t.driverPhone}` : ''}
        {t.carrierName ? ` · ${t.carrierName}` : ''}
        {timeLabel && ` · ${timeLabel}: ${fmtTime(timeValue)}`}
        {totalPayload(t) ? ` · ${fmtNum(totalPayload(t), 2)} tấn` : ''}
      </div>
      <ul className="trip-lines">
        {(t.lines || []).map((l) => (
          <li key={l.id}>
            <span className="mono small">{l.id}</span> <b>{l.partyName || l.partyCode}</b>
            {l.shipCode ? <span className="small"> · {l.shipCode}</span> : ''}
            {l.payload ? <span className="small"> · {fmtNum(l.payload, 2)} tấn</span> : ''}
            {l.delivered && <span className="badge green" style={{ marginLeft: 6 }}>Đã giao</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
