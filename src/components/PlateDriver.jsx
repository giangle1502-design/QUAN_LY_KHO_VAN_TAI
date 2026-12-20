import { useId, useMemo } from 'react';
import { useCollection } from '../lib/hooks';
import { findPlate, plateKey, plateOptions, usePlateHistory, vehicleFill } from '../lib/plates';
import { WithAdd } from './FormTools';
import Select from './Select';
import { normPlate } from '../lib/utils';

// Ô Số xe + Tài xế + CCCD + điện thoại dùng chung (Shipment, đăng ký xe, chia xe):
// gõ số xe → tìm trong danh sách xe đơn vị đã khai, rồi lịch sử → tự điền loại xe, tải trọng, tài xế chạy gần nhất.
// Tài xế đổi xe: chọn tài xế khác trong danh sách gợi ý hoặc gõ mới (lưu lịch sử khi chạy).
// Xe 3PL ngoài (LE 17/12/2026): xe thuê ngoài thay đổi liên tục → tick « Xe 3PL ngoài, không lưu »: gõ thẳng số xe / tài xế,
// không gợi ý, không thêm vào danh mục xe, không lưu lịch sử số xe (value.adhoc3pl = true, chuyến ghi adhoc3pl).
// LE 20/12/2026: biển số KHÔNG có trong danh sách xe đơn vị đã khai = xe 3PL, tự tick (gõ tự do, không lưu).
// Chọn biển số → tự điền tài xế của xe. Ô Tài xế chỉ hiện tài xế của đơn vị đó (đổi được), kèm GPLX.
export default function PlateDriver({ carrier, value, onChange, showDriver = true, layout = 'grid', required = false, allowAdhoc = true }) {
  const id = useId().replace(/:/g, '');
  const vehicles = useCollection('vehicles').rows;
  const drivers = useCollection('drivers').rows;
  const hist = usePlateHistory();
  const opts = useMemo(() => plateOptions(carrier, vehicles, hist), [carrier, vehicles, hist]);
  const cur = findPlate(opts, value.plate);
  // Tài xế gợi ý: người đã chạy xe này trước, rồi tài xế đơn vị đã khai
  const drvOpts = useMemo(() => [...new Map([...(cur?.drivers || []), ...drivers.filter((d) => !carrier || d.carrier === carrier).map((d) => ({ name: d.name, idCard: d.idCard, phone: d.phone }))]
    .filter((d) => d.name || d.idCard).map((d) => [d.idCard || d.name, d])).values()], [cur, drivers, carrier]);
  const adhoc = allowAdhoc && !!value.adhoc3pl;
  // Tài xế trong danh mục của đơn vị vận tải này (chưa chọn đơn vị: mọi tài xế)
  const carrierDrivers = useMemo(() => drivers.filter((d) => (!carrier || d.carrier === carrier) && (d.name || d.idCard)), [drivers, carrier]);
  const drvOf = (idCard) => (idCard ? drivers.find((x) => String(x.idCard || '').trim() === String(idCard).trim()) : null);
  const license = value.license || drvOf(value.idCard)?.license || '';
  const listed = (p) => opts.some((o) => o.listed && plateKey(o.plate) === plateKey(p));
  const pickPlate = (v) => {
    const p = normPlate(v);
    // Biển số không có trong danh sách xe đã khai (đủ số) → xe 3PL, gõ tự do, không lưu
    const auto = allowAdhoc && p.length >= 7 ? !listed(p) : adhoc;
    if (auto) return onChange({ plate: p, adhoc3pl: true });
    const o = findPlate(opts, p);
    // Xe đã khai: tài xế thường chạy của xe (họ tên / ĐT theo danh mục Tài xế); xe đã chạy trước: tài xế chạy gần nhất.
    // Đổi sang xe khác là điền lại tài xế của xe đó (tài xế khác thì chọn lại ở ô Tên tài xế / CCCD).
    const vf = vehicleFill(p, vehicles.filter((x) => !carrier || x.carrier === carrier), drivers);
    const d0 = o?.drivers?.[0];
    const d = vf?.driver || (d0 ? { driverName: d0.name || '', idCard: d0.idCard || '', driverPhone: d0.phone || '' } : null);
    const changed = plateKey(p) !== plateKey(value.plate);
    if (d && !d.driverPhone && d.idCard) d.driverPhone = drivers.find((x) => x.idCard === d.idCard)?.phone || '';
    if (d && d.idCard) d.license = drvOf(d.idCard)?.license || '';
    onChange({ plate: p, ...(allowAdhoc ? { adhoc3pl: false } : {}), ...(o ? { vehicleType: o.vehicleType || value.vehicleType || '', ...(o.payload ? { payload: o.payload } : {}) } : {}),
      ...(o && d && (changed || (!value.driverName && !value.idCard)) ? d : {}) });
  };
  const pickName = (v) => {
    if (adhoc) return onChange({ driverName: v });
    const d = drvOpts.find((x) => x.name === v || `${x.name} · ${x.idCard}` === v);
    onChange(d ? { driverName: d.name || '', idCard: d.idCard || value.idCard || '', driverPhone: d.phone || value.driverPhone || '', license: drvOf(d.idCard)?.license || '' } : { driverName: v });
  };
  const pickCard = (v) => { if (adhoc) return onChange({ idCard: v }); const d = drvOpts.find((x) => x.idCard && x.idCard === v.trim()); onChange(d ? { idCard: v, driverName: d.name || value.driverName, driverPhone: d.phone || value.driverPhone || '', license: drvOf(v)?.license || '' } : { idCard: v, license: '' }); };
  // Chọn tài xế từ danh sách của đơn vị
  const pickDriver = (idc) => {
    const d = carrierDrivers.find((x) => (x.idCard || x.name) === idc);
    onChange(d ? { driverName: d.name || '', idCard: d.idCard || '', driverPhone: d.phone || '', license: d.license || '' } : { driverName: '', idCard: '', driverPhone: '', license: '' });
  };
  const drvKey = carrierDrivers.find((x) => (value.idCard && x.idCard === value.idCard) || (!value.idCard && value.driverName && x.name === value.driverName));
  const st = layout === 'grid' ? { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 } : { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' };
  return (
    <div style={st}>
      <label className="field"><span>Số xe{required ? ' *' : ''}</span>
        {adhoc
          ? <input value={value.plate || ''} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" />
          : <WithAdd cat="vehicles" preset={{ plate: value.plate, carrier, vehicleType: value.vehicleType || '', driverName: value.driverName || '', idCard: value.idCard || '' }} onAdded={(x, r) => pickPlate(r?.plate || x)}>
            <input list={`pl-${id}`} value={value.plate || ''} onChange={(e) => pickPlate(e.target.value)} placeholder="VD: 51C12345 (viết liền)" /></WithAdd>}
        <span className="small">{adhoc ? '🚛 xe 3PL ngoài: chỉ ghi vào chuyến, không lưu' : cur ? `${cur.listed ? '✓ xe đã khai' : '↺ đã chạy trước'}${cur.vehicleType ? ` · ${cur.vehicleType}` : ''}${cur.payload ? ` · ${cur.payload} tấn` : ''}` : value.plate ? 'xe mới: tự lưu lịch sử' : ''}</span>
        {allowAdhoc && <label className="small" style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 2, cursor: 'pointer' }} title="Xe thuê ngoài thay đổi liên tục: gõ thẳng số xe, tài xế; không thêm vào danh mục xe, không lưu lịch sử số xe">
          <input type="checkbox" checked={adhoc} onChange={(e) => onChange({ adhoc3pl: e.target.checked })} /> Xe 3PL ngoài, không lưu (biển số ngoài danh sách tự tick)</label>}</label>
      {showDriver && <>
        {!adhoc && carrierDrivers.length > 0
          ? <label className="field"><span>Tài xế (của đơn vị)</span>
            <WithAdd cat="drivers" preset={{ carrier }} onAdded={(x, r) => onChange({ driverName: r?.name || '', idCard: r?.idCard || x, driverPhone: r?.phone || '', license: r?.license || '' })}>
              <Select value={drvKey ? drvKey.idCard || drvKey.name : ''} onChange={(e) => pickDriver(e.target.value)}>
                <option value="">{value.driverName && !drvKey ? `${value.driverName} (ngoài danh sách)` : '-- Chọn tài xế --'}</option>
                {carrierDrivers.map((d) => <option key={d.idCard || d.name} value={d.idCard || d.name} data-search={`${d.name} ${d.idCard || ''} ${d.phone || ''} ${d.license || ''}`}>{d.name}{d.idCard ? ` · CCCD ${d.idCard}` : ''}{d.license ? ` · GPLX ${d.license}` : ''}</option>)}
              </Select></WithAdd></label>
          : <label className="field"><span>Tên tài xế</span><input list={adhoc ? undefined : `dr-${id}`} value={value.driverName || ''} onChange={(e) => pickName(e.target.value)} /></label>}
        <label className="field"><span>CCCD</span><input list={adhoc ? undefined : `cc-${id}`} inputMode="numeric" value={value.idCard || ''} onChange={(e) => pickCard(e.target.value)} /></label>
        <label className="field"><span>Điện thoại</span><input type="tel" value={value.driverPhone || ''} onChange={(e) => onChange({ driverPhone: e.target.value })} /></label>
        {!adhoc && <label className="field"><span>GPLX</span><input value={license} readOnly placeholder="theo danh mục Tài xế" title="Số GPLX lấy từ danh mục Tài xế (sửa ở danh mục Tài xế)" /></label>}
      </>}
      <datalist id={`pl-${id}`}>{opts.map((o) => <option key={o.plate} value={o.plate}>{[o.listed ? 'xe đã khai' : 'đã chạy', o.vehicleType, o.payload && `${o.payload} tấn`, o.drivers?.[0]?.name].filter(Boolean).join(' · ')}</option>)}</datalist>
      <datalist id={`dr-${id}`}>{drvOpts.map((d) => <option key={d.idCard || d.name} value={d.name}>{d.idCard ? `CCCD ${d.idCard}` : ''}</option>)}</datalist>
      <datalist id={`cc-${id}`}>{drvOpts.filter((d) => d.idCard).map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
    </div>
  );
}
