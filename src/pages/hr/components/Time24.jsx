import Select from '../../../components/Select';
// Ô nhập giờ dạng 24 giờ (00–23), không phụ thuộc cài đặt SA/CH của máy
const HH = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MM = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

export function T24({ value = '', onChange, disabled, allowEmpty }) {
  const [h, m] = String(value || '').split(':');
  const set = (nh, nm) => onChange(nh === '' ? '' : `${nh}:${nm || '00'}`);
  return (
    <span className="t24">
      <Select value={h || ''} disabled={disabled} onChange={(e) => set(e.target.value, m)} aria-label="Giờ">
        {(allowEmpty || !h) && <option value="">--</option>}{HH.map((x) => <option key={x} value={x}>{x}</option>)}
      </Select>
      <b>:</b>
      <Select value={m || '00'} disabled={disabled || !h} onChange={(e) => set(h, e.target.value)} aria-label="Phút">
        {MM.map((x) => <option key={x} value={x}>{x}</option>)}
      </Select>
      <span className="small">giờ</span>
    </span>
  );
}
// Ngày + giờ 24h, giá trị dạng 'YYYY-MM-DDTHH:mm'
export function DT24({ value = '', onChange, min, disabled }) {
  const d = String(value || '').slice(0, 10), t = String(value || '').slice(11, 16);
  return (
    <span className="dt24">
      <input type="date" value={d} min={min ? String(min).slice(0, 10) : undefined} disabled={disabled} onChange={(e) => onChange(e.target.value ? `${e.target.value}T${t || '08:00'}` : '')} />
      <T24 value={t} disabled={disabled || !d} onChange={(nt) => onChange(d ? `${d}T${nt || '00:00'}` : '')} />
    </span>
  );
}
