import { useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { createPlannedTrips } from '../../lib/transport';
import { SHIP_PICKUP, kindText } from '../../lib/dispatch';
import PlateDriver from '../../components/PlateDriver';
import Select from '../../components/Select';
import { WithAdd } from '../../components/FormTools';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import { ErrorBox, Modal } from '../../components/ui';
import { fmtNum, today } from '../../lib/utils';
import NumInput from '../../components/NumInput';

// ============================================================================
// Tạo đơn và giao vận tải ngoài hệ thống (LE 17/12/2026): chuyển mẫu, chứng từ, hàng không qua SO / PO / STO / tồn kho.
// Quản trị / kế toán nhập điểm nhận, điểm giao, hàng (mô tả + kg), ngày, chọn đơn vị vận tải → tạo 1 Shipment (trips, source 'plan',
// external: true). Đơn vị vận tải / tài xế chạy các bước như chuyến thường, nhập cước, lên bảng kê; không đụng tồn kho, không đụng đơn hàng.
// Không qua bảo vệ / thủ kho (hasGuard false) vì không có phiếu nhập / xuất.
// ============================================================================
const n = (v) => (v === '' || v == null ? 0 : Number(v) || 0);
const MANUAL = '__manual';
const emptyLine = () => ({ item: '', itemName: '', kg: '' });
const emptyPlace = () => ({ pick: MANUAL, code: '', name: '', address: '', contact: '', phone: '', mapLink: '', shipCode: '' });

// Một danh sách chọn dùng cho cả điểm nhận và điểm giao: kho · điểm nhận (cảng, ICD…) · điểm giao của khách · nhập tay
function PlaceSelect({ value, onChange, warehouses, points, shipto, addCat }) {
  return (
    <WithAdd cat={addCat} value={value.startsWith(addCat === 'shipto' ? 'S:' : 'P:') ? value.slice(2) : ''} onAdded={(id) => onChange(`${addCat === 'shipto' ? 'S' : 'P'}:${id}`)}>
      <Select searchable value={value} onChange={(e) => onChange(e.target.value)} placeholder="Gõ tìm kho, cảng, khách, mã giao…">
        <option value={MANUAL}>✎ Nhập tay (không có trong danh mục)</option>
        <optgroup label="Kho">{warehouses.map((w) => <option key={w.code} value={`W:${w.code}`} data-search={w.address || ''}>🏬 {w.code} – {w.name}</option>)}</optgroup>
        <optgroup label="Điểm nhận / hạ rỗng (cảng, ICD…)">{points.filter((x) => x.active !== false).map((x) => <option key={x.code} value={`P:${x.code}`} data-search={x.address || ''}>⚓ {x.code} – {x.name}</option>)}</optgroup>
        <optgroup label="Điểm giao của khách">{shipto.map((s) => <option key={s.shipCode} value={`S:${s.shipCode}`} data-search={`${s.customerCode} ${s.address || ''}`}>📍 {s.customerName || s.customerCode} ({s.shipCode})</option>)}</optgroup>
      </Select>
    </WithAdd>
  );
}
// Chọn từ danh mục → điền sẵn tên, địa chỉ, người liên hệ (sửa lại được)
function fillPlace(v, { warehouses, points, shipto }) {
  if (v === MANUAL) return { pick: MANUAL };
  const [k, ...rest] = v.split(':'); const code = rest.join(':');
  if (k === 'W') { const w = warehouses.find((x) => x.code === code) || {}; return { pick: v, code, name: `Kho ${w.name || code}`, address: w.address || '', contact: w.manager || '', phone: w.phone || '', mapLink: w.mapLink || '', shipCode: '' }; }
  if (k === 'P') { const p = points.find((x) => x.code === code) || {}; return { pick: v, code, name: p.name || code, address: p.address || '', contact: p.contact || '', phone: p.phone || '', mapLink: p.mapLink || '', shipCode: '' }; }
  const s = shipto.find((x) => x.shipCode === code) || {};
  return { pick: v, code: s.customerCode || '', name: s.customerName || s.customerCode || code, address: s.address || '', contact: s.contact || '', phone: s.phone || '', mapLink: s.mapLink || '', shipCode: code };
}

function PlaceBox({ title, place, setPlace, cats, addCat }) {
  const set = (k, v) => setPlace((x) => ({ ...x, [k]: v }));
  return (
    <fieldset className="card" style={{ padding: 10, margin: 0 }}>
      <legend><b>{title}</b></legend>
      <label className="field"><span>Chọn nhanh từ danh mục</span>
        <PlaceSelect value={place.pick} onChange={(v) => setPlace((x) => ({ ...x, ...fillPlace(v, cats) }))} {...cats} addCat={addCat} /></label>
      <div className="form-grid">
        <label className="field"><span>Tên điểm <b style={{ color: 'var(--red)' }}>*</b></span><input value={place.name} onChange={(e) => set('name', e.target.value)} placeholder="VD: Công ty ABC / Văn phòng Q.1" /></label>
        <label className="field"><span>Địa chỉ <b style={{ color: 'var(--red)' }}>*</b></span><input value={place.address} onChange={(e) => set('address', e.target.value)} /></label>
        <label className="field"><span>Người liên hệ</span><input value={place.contact} onChange={(e) => set('contact', e.target.value)} /></label>
        <label className="field"><span>Điện thoại</span><input value={place.phone} onChange={(e) => set('phone', e.target.value)} /></label>
        <label className="field"><span>Định vị (link Google Maps / tọa độ)</span><input value={place.mapLink} onChange={(e) => set('mapLink', e.target.value)} /></label>
      </div>
    </fieldset>
  );
}

export default function ExternalTrip({ onClose }) {
  const { email, name } = useApp();
  const carriers = useCollection('carriers').rows;
  const companies = useCollection('companies').rows;
  const warehouses = useCollection('warehouses').rows;
  const points = useCollection('pickupPoints').rows;
  const shipto = useCollection('shipto').rows;
  const items = useCollection('items').rows;
  const cats = { warehouses, points, shipto };
  const [date, setDate] = useState(today());
  const [carrierCode, setCarrierCode] = useState('');
  const [company, setCompany] = useState('');
  const [ref, setRef] = useState('');
  const [from, setFrom] = useState(emptyPlace);
  const [to, setTo] = useState(emptyPlace);
  const [lines, setLines] = useState([emptyLine()]);
  const [v, setV] = useState({ plate: '', vehicleType: '', payload: '', driverName: '', idCard: '', driverPhone: '' });
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ex = useExtraFields('tripExt');
  const carrier = carriers.find((c) => c.code === carrierCode);
  const total = lines.reduce((s, l) => s + n(l.kg), 0);
  const setLine = (i, p) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const itemOpts = useMemo(() => items.filter((x) => x.active !== false), [items]);

  const save = async () => {
    setErr('');
    const ls = lines.map((l) => ({ ...l, item: l.item.trim(), itemName: l.itemName.trim() })).filter((l) => l.item || n(l.kg));
    if (!carrier) return setErr('Chọn đơn vị vận tải.');
    if (!from.name.trim() || !from.address.trim()) return setErr('Nhập tên và địa chỉ điểm nhận hàng.');
    if (!to.name.trim() || !to.address.trim()) return setErr('Nhập tên và địa chỉ điểm giao hàng.');
    if (!ls.length) return setErr('Nhập ít nhất 1 dòng hàng (mô tả hàng).');
    if (ls.some((l) => !l.item)) return setErr('Dòng hàng nào cũng cần mô tả hàng.');
    if (ls.some((l) => n(l.kg) < 0)) return setErr('Khối lượng không được âm.');
    const miss = ex.missing(); if (miss) return setErr(`Nhập: ${miss}`);
    setBusy(true);
    try {
      // Lấy ở kho của mình: ghi kho (tài xế thấy tên / địa chỉ kho); nơi khác: ghi điểm nhận hàng
      const whPick = from.pick.startsWith('W:') ? warehouses.find((w) => w.code === from.code) : null;
      const wh = whPick ? { ...whPick, address: from.address.trim(), mapLink: from.mapLink.trim() } : { code: '', name: '' };
      const pickup = whPick ? null : { code: from.pick.startsWith('P:') ? from.code : from.pick.startsWith('S:') ? SHIP_PICKUP + from.shipCode : 'NGOAI',
        name: from.name.trim(), address: from.address.trim(), mapLink: from.mapLink.trim() };
      const dest = { partyCode: to.pick.startsWith('S:') ? to.code : '', partyName: to.name.trim(), shipCode: to.shipCode || '', address: to.address.trim(),
        contact: to.contact.trim(), contactPhone: to.phone.trim(), mapLink: to.mapLink.trim() };
      const [id] = await createPlannedTrips({ wh, carrier, trips: [{ date, company, pickup, note: note.trim(),
        plate: v.plate, vehicleType: v.vehicleType, driverName: v.driverName, idCard: v.idCard, driverPhone: v.driverPhone, adhoc3pl: !!v.adhoc3pl, cap: n(v.payload) || '',
        lines: ls.map((l, i) => ({ orderId: '', no: i + 1, item: l.item, itemName: l.itemName, kg: Math.round(n(l.kg)), ...dest })),
        extra: { external: true, externalRef: ref.trim(), orderIds: [], hasGuard: false, guardArrival: false,
          pickupContact: from.contact.trim(), pickupPhone: from.phone.trim(), ...ex.values() } }] }, { email, name }, 'Tạo đơn vận tải ngoài hệ thống');
      onClose(`Đã tạo Shipment ${id} (ngoài hệ thống, ${fmtNum(total)} kg) và gửi ${carrier.name || carrier.code}.`);
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền tạo Shipment.' : e.message); }
    setBusy(false);
  };

  return (
    <Modal title="🧾 Tạo đơn và giao vận tải ngoài hệ thống" onClose={() => onClose()} wide>
      <p className="small">Dùng cho hàng không qua đơn hàng / tồn kho (chuyển mẫu, chứng từ, vật tư…). Tạo 1 Shipment gửi thẳng đơn vị vận tải:
        tài xế chạy các bước như chuyến thường, điều phối nhập cước, lên bảng kê. <b>Không trừ tồn, không đụng SO / PO / STO</b>, không qua bảo vệ / thủ kho.</p>
      <div className="form-grid">
        <label className="field"><span>Ngày đi <b style={{ color: 'var(--red)' }}>*</b></span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field"><span>Đơn vị vận tải <b style={{ color: 'var(--red)' }}>*</b></span>
          <WithAdd cat="carriers" onAdded={setCarrierCode}>
            <Select searchable value={carrierCode} onChange={(e) => setCarrierCode(e.target.value)}>
              <option value="">— Chọn —</option>
              {carriers.filter((c) => c.active !== false).map((c) => <option key={c.code} value={c.code} data-search={kindText(c)}>{c.code} – {c.name} ({kindText(c)})</option>)}
            </Select>
          </WithAdd></label>
        <label className="field"><span>Công ty (tính cước cho)</span>
          <WithAdd cat="companies" onAdded={setCompany}>
            <Select searchable value={company} onChange={(e) => setCompany(e.target.value)}>
              <option value="">— Không chọn —</option>
              {companies.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
            </Select>
          </WithAdd></label>
        <label className="field"><span>Số tham chiếu / nội dung</span><input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="VD: Gửi mẫu cho KH ABC" /></label>
      </div>
      <div className="form-grid" style={{ marginTop: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        <PlaceBox title="📤 Điểm nhận hàng" place={from} setPlace={setFrom} cats={cats} addCat="pickupPoints" />
        <PlaceBox title="📥 Điểm giao hàng" place={to} setPlace={setTo} cats={cats} addCat="shipto" />
      </div>
      <div className="section-head" style={{ marginTop: 10 }}><span className="grow"><b>📦 Hàng hóa</b> (tổng {fmtNum(total)} kg)</span>
        <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, emptyLine()])}>+ Thêm dòng</button></div>
      <div className="table-wrap"><table>
        <thead><tr><th>#</th><th>Mô tả hàng *</th><th>Chọn mã hàng (nếu có)</th><th>Quy cách / ghi chú</th><th className="num">Khối lượng (kg)</th><th></th></tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            <td><input value={l.item} onChange={(e) => setLine(i, { item: e.target.value })} placeholder="VD: Mẫu hạt nhựa PP" /></td>
            <td style={{ minWidth: 200 }}><WithAdd cat="items" onAdded={(code) => setLine(i, { item: code })}>
              <Select searchable value={itemOpts.some((x) => x.code === l.item) ? l.item : ''} onChange={(e) => { const it = items.find((x) => x.code === e.target.value); if (it) setLine(i, { item: it.code, itemName: l.itemName || it.name || '' }); }}>
                <option value="">— Không chọn —</option>
                {itemOpts.map((x) => <option key={x.code} value={x.code}>{x.code} – {x.name}</option>)}
              </Select></WithAdd></td>
            <td><input value={l.itemName} onChange={(e) => setLine(i, { itemName: e.target.value })} placeholder="VD: 3 bao × 25 kg" /></td>
            <td><NumInput min="0" style={{ width: 110 }} value={l.kg} onChange={(e) => setLine(i, { kg: e.target.value })} /></td>
            <td>{lines.length > 1 && <button type="button" className="btn sm" title="Xóa dòng" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}>✕</button>}</td>
          </tr>))}</tbody>
      </table></div>
      <label className="field" style={{ marginTop: 10 }}><span>Ghi chú cho vận tải</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <p className="small" style={{ margin: '8px 0 4px' }}>Xe, tài xế (nếu biết; để trống thì vận tải / tài xế tự nhập):</p>
      <PlateDriver carrier={carrierCode} value={v} onChange={(p) => setV((x) => ({ ...x, ...p }))} />
      <ExtraFields ex={ex} />
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose()}>Thôi</button>
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang tạo…' : '🚚 Tạo đơn & gửi vận tải'}</button></div>
    </Modal>
  );
}
