import Select from '../../../components/Select';
import { useState } from 'react';
import { arrayUnion, deleteDoc, doc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useBookings, useVehicles } from '../lib/pending';
import { addRecord, audit, patchRecord } from '../lib/data';
import { dueTone } from '../lib/flow';
import { fmtDate, fmtDT, fmtInt, norm, num, today } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import { confirmDelete, Empty, ErrorBox, Field, Modal } from '../components/ui';
import DataTable, { fieldColumns } from '../components/DataTable';
import CatalogExcel from '../components/CatalogExcel';
import { CustomInputs, customCols, SelectAdd, showValue, useFieldDefs } from '../components/Fields';


export const VEHICLE_STATUSES = ['Hoạt động', 'Đang bảo dưỡng', 'Ngưng sử dụng'];
const TYPES = ['4 chỗ', '5 chỗ', '7 chỗ', '16 chỗ', 'Bán tải', 'Xe tải', 'Khác'];
const LOG_KINDS = ['Bảo dưỡng', 'Sửa chữa', 'Đổ xăng', 'Đăng kiểm', 'Bảo hiểm', 'Phạt nguội / Tai nạn'];

// Cột file Excel nhập / xuất danh sách xe (ghi chú từng cột trong file mẫu)
const XCOLS = [
  { key: 'plate', label: 'Biển số', note: 'Chữ, BẮT BUỘC, không trùng (trùng thì cập nhật xe đó). VD 51K-123.45.', sample: '51K-123.45' },
  { key: 'brand', label: 'Hãng xe', note: 'Chữ, không bắt buộc. VD Toyota.', sample: 'Toyota' },
  { key: 'model', label: 'Dòng xe', note: 'Chữ, không bắt buộc. VD Innova.', sample: 'Innova' },
  { key: 'type', label: 'Loại xe', note: `Chữ, không bắt buộc. VD ${TYPES.join(' / ')}.`, sample: '7 chỗ' },
  { key: 'year', label: 'Năm sản xuất', type: 'number', note: 'Số, không bắt buộc. VD 2021.', sample: 2021 },
  { key: 'seats', label: 'Số chỗ', type: 'number', note: 'Số, không bắt buộc. VD 7.', sample: 7 },
  { key: 'fuel', label: 'Nhiên liệu', note: 'Chọn 1, không bắt buộc: Xăng / Dầu / Điện / Hybrid.', sample: 'Xăng' },
  { key: 'vin', label: 'Số khung', note: 'Chữ/số, không bắt buộc.', sample: '' },
  { key: 'engineNo', label: 'Số máy', note: 'Chữ/số, không bắt buộc.', sample: '' },
  { key: 'lastInspection', label: 'Đăng kiểm gần nhất', type: 'date', note: 'Ngày dd/mm/yyyy, không bắt buộc.', sample: '15/06/2026' },
  { key: 'inspectionCycle', label: 'Chu kỳ đăng kiểm (tháng)', type: 'number', note: 'Số tháng, không bắt buộc (mặc định 12). Đăng kiểm tiếp theo = gần nhất + chu kỳ nếu để trống.', sample: 12 },
  { key: 'nextInspection', label: 'Đăng kiểm tiếp theo', type: 'date', note: 'Ngày dd/mm/yyyy, không bắt buộc.', sample: '' },
  { key: 'insuranceDate', label: 'Mua bảo hiểm', type: 'date', note: 'Ngày dd/mm/yyyy, không bắt buộc.', sample: '' },
  { key: 'insuranceExpiry', label: 'Hết hạn bảo hiểm', type: 'date', note: 'Ngày dd/mm/yyyy, không bắt buộc.', sample: '' },
  { key: 'nextMaintenance', label: 'Bảo dưỡng tiếp theo', type: 'date', note: 'Ngày dd/mm/yyyy, không bắt buộc.', sample: '' },
  { key: 'nextMaintenanceKm', label: 'Bảo dưỡng tiếp theo (km)', type: 'number', note: 'Số km, không bắt buộc.', sample: '' },
  { key: 'km', label: 'Km hiện tại', type: 'number', note: 'Số km, không bắt buộc.', sample: 45000 },
  { key: 'driverEmail', label: 'Tài xế phụ trách (email)', note: 'Email hoặc họ tên, không bắt buộc. Phải có trong danh sách Nhân viên.', sample: '' },
  { key: 'status', label: 'Tình trạng', note: `Chọn 1, không bắt buộc (mặc định Hoạt động): ${VEHICLE_STATUSES.join(' / ')}.`, sample: 'Hoạt động' },
  { key: 'note', label: 'Ghi chú', note: 'Chữ, không bắt buộc.', sample: '' },
];

function addMonths(ymd, n) {
  if (!ymd || !n) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + Number(n), d)).toISOString().slice(0, 10);
}
const Due = ({ d }) => { const t = dueTone(d); return d ? <span className={'badge ' + t.tone}>{fmtDate(d)}</span> : <span className="small">—</span>; };

export default function Vehicles() {
  const { profile, empName, employees } = useApp();
  const { data, error } = useVehicles();
  const { data: bookings } = useBookings();
  const [edit, setEdit] = useState(null);
  const [log, setLog] = useState(null);
  const cf = useFieldDefs('vehicles');
  const rows = [...data].sort((a, b) => String(a.plate).localeCompare(String(b.plate)));

  // Nhập Excel: trùng biển số thì cập nhật, chưa có thì thêm
  const importRows = async (items) => {
    let add = 0; let upd = 0; const bad = [];
    const key = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    for (const [i, it] of items.entries()) {
      if (!it.plate) { bad.push(`dòng ${i + 2}: thiếu biển số`); continue; }
      const drv = it.driverEmail ? employees.find((x) => x.email === it.driverEmail.toLowerCase() || norm(x.name) === norm(it.driverEmail)) : null;
      const data = Object.fromEntries(Object.entries({ ...it, plate: it.plate.toUpperCase(), driverEmail: drv?.email || '' }).filter(([, v]) => v !== ''));
      if (it.lastInspection && !it.nextInspection) data.nextInspection = addMonths(it.lastInspection, it.inspectionCycle || 12);
      const cur = rows.find((v) => key(v.plate) === key(it.plate));
      if (cur) { await patchRecord('hrVehicles', cur.id, data, profile); upd++; } else { await addRecord('hrVehicles', { status: 'Hoạt động', inspectionCycle: 12, ...data, logs: [] }, profile); add++; }
    }
    audit('Nhập Excel xe', `${add + upd} dòng`, '', profile);
    return `Đã thêm ${add}, cập nhật ${upd} xe.${bad.length ? ` Bỏ qua: ${bad.join('; ')}.` : ''}`;
  };

  const doExport = () => exportSheets(`DanhSachXe_${today()}`, {
    Xe: rows.map((v) => ({
      'Biển số': v.plate, Hãng: v.brand, Dòng: v.model, Loại: v.type, 'Năm SX': v.year, 'Số chỗ': v.seats, 'Nhiên liệu': v.fuel,
      'Số khung': v.vin, 'Số máy': v.engineNo, 'Đăng kiểm gần nhất': fmtDate(v.lastInspection), 'Đăng kiểm tiếp theo': fmtDate(v.nextInspection),
      'Mua bảo hiểm': fmtDate(v.insuranceDate), 'Hết hạn bảo hiểm': fmtDate(v.insuranceExpiry), 'Bảo dưỡng tiếp theo': fmtDate(v.nextMaintenance),
      'Km hiện tại': v.km, 'Tài xế phụ trách': empName(v.driverEmail) || v.driverName || '', 'Tình trạng': v.status, 'Ghi chú': v.note, ...customCols(cf, v, empName),
    })),
    'Lịch sử': rows.flatMap((v) => (v.logs || []).map((l) => ({ Xe: v.plate, Ngày: fmtDate(l.date), Loại: l.kind, 'Nội dung': l.content, 'Chi phí': l.cost, Gara: l.garage, Km: l.km }))),
  });

  return (
    <>
      <div className="page-head">
        <h1>🛻 Danh sách xe công ty</h1>
        <div className="actions"><CatalogExcel name={`DanhSachXe_${today()}`} cols={XCOLS} rows={rows} onImport={importRows} /><button className="btn" onClick={doExport} title="Xuất kèm lịch sử bảo dưỡng">⬇ Excel đầy đủ</button><button className="btn primary" onClick={() => setEdit({})}>+ Thêm xe</button></div>
      </div>
      <div className="small" style={{ marginBottom: 8 }}>
        <span className="badge red">Đỏ</span> quá hạn · <span className="badge amber">Cam</span> còn ≤ 30 ngày · <span className="badge green">Xanh</span> còn hạn. Xe Đang bảo dưỡng / Ngưng sử dụng sẽ không hiện khi đặt xe.
      </div>
      <ErrorBox error={error} />
      <DataTable id="vehicles" rows={rows} exportName={`DanhSachXe_${today()}`} empty="Chưa có xe. Bấm + Thêm xe."
        columns={[
          { key: 'plate', label: 'Biển số', nowrap: true, value: (v) => v.plate, render: (v) => <b>{v.plate}</b> },
          { key: 'car', label: 'Xe', value: (v) => [v.brand, v.model].filter(Boolean).join(' '), render: (v) => <>{[v.brand, v.model].filter(Boolean).join(' ')}<div className="small">{[v.type, v.seats && `${v.seats} chỗ`, v.fuel, v.year].filter(Boolean).join(' · ')}</div></> },
          { key: 'type', label: 'Loại xe', hidden: true, value: (v) => v.type || '' },
          { key: 'vin', label: 'Số khung', hidden: true, value: (v) => v.vin || '' },
          { key: 'engine', label: 'Số máy', hidden: true, value: (v) => v.engineNo || '' },
          { key: 'insp', label: 'Đăng kiểm tiếp theo', value: (v) => fmtDate(v.nextInspection), sort: (v) => v.nextInspection || '', render: (v) => <Due d={v.nextInspection} /> },
          { key: 'ins', label: 'Hết hạn bảo hiểm', value: (v) => fmtDate(v.insuranceExpiry), sort: (v) => v.insuranceExpiry || '', render: (v) => <Due d={v.insuranceExpiry} /> },
          { key: 'maint', label: 'Bảo dưỡng tiếp theo', value: (v) => fmtDate(v.nextMaintenance), sort: (v) => v.nextMaintenance || '', render: (v) => <><Due d={v.nextMaintenance} />{v.nextMaintenanceKm ? <div className="small">hoặc {fmtInt(v.nextMaintenanceKm)} km{num(v.km) >= num(v.nextMaintenanceKm) && <b style={{ color: 'var(--red)' }}> · đã đến km</b>}</div> : null}</> },
          { key: 'km', label: 'Km', num: true, value: (v) => num(v.km), render: (v) => (v.km ? fmtInt(v.km) : '') },
          { key: 'driver', label: 'Tài xế phụ trách', value: (v) => empName(v.driverEmail) || v.driverName || '' },
          { key: 'status', label: 'Tình trạng', value: (v) => v.status || 'Hoạt động', render: (v) => <span className={'badge ' + ((v.status || 'Hoạt động') === 'Hoạt động' ? 'green' : v.status === 'Đang bảo dưỡng' ? 'amber' : 'red')}>{v.status || 'Hoạt động'}</span> },
          { key: 'cost', label: 'Tổng chi phí xe', num: true, hidden: true, value: (v) => (v.logs || []).reduce((s, l) => s + num(l.cost), 0), render: (v) => fmtInt((v.logs || []).reduce((s, l) => s + num(l.cost), 0)) },
          { key: 'uses', label: 'Lượt dùng', num: true, value: (v) => bookings.filter((b) => b.vehicleId === v.id && ['Đã duyệt', 'Hoàn tất'].includes(b.status)).length },
          { key: 'note', label: 'Ghi chú', hidden: true, value: (v) => v.note || '' },
          ...fieldColumns(cf, empName),
        ]}
        actions={(v) => <>
          <button className="btn sm" onClick={() => setLog(v)}>Lịch sử ({(v.logs || []).length})</button>{' '}
          <button className="btn sm" onClick={() => setEdit(v)}>Sửa</button>{' '}
          <button className="btn sm danger" onClick={async () => { if (confirmDelete(`Xóa xe ${v.plate}? Nên chuyển "Ngưng sử dụng" nếu xe đã có lịch sử.`)) { await deleteDoc(doc(db, 'hrVehicles', v.id)); audit('Xóa xe', v.plate, '', profile); } }}>Xóa</button>
        </>} />
      {edit && <VehicleForm initial={edit} employees={employees} onClose={() => setEdit(null)} />}
      {log && <VehicleLog v={data.find((x) => x.id === log.id) || log} bookings={bookings.filter((b) => b.vehicleId === log.id)} onClose={() => setLog(null)} />}
    </>
  );
}

function VehicleForm({ initial, employees, onClose }) {
  const { profile } = useApp();
  const cf = useFieldDefs('vehicles');
  const [f, setF] = useState({ plate: '', brand: '', model: '', type: '7 chỗ', year: '', seats: '', fuel: 'Xăng', vin: '', engineNo: '', lastInspection: '', inspectionCycle: 12, nextInspection: '', insuranceDate: '', insuranceExpiry: '', nextMaintenance: '', nextMaintenanceKm: '', km: '', driverEmail: '', status: 'Hoạt động', note: '', custom: {}, ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setInspect = (patch) => {
    const n = { ...f, ...patch };
    n.nextInspection = addMonths(n.lastInspection, n.inspectionCycle) || n.nextInspection;
    setF(n);
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    const { id, createdAt, createdBy, updatedAt, updatedBy, logs, ...rest } = f;
    const payload = { ...rest, plate: rest.plate.trim().toUpperCase(), km: num(rest.km) || '', seats: num(rest.seats) || '', nextMaintenanceKm: num(rest.nextMaintenanceKm) || '' };
    try {
      if (id) await patchRecord('hrVehicles', id, payload, profile);
      else await addRecord('hrVehicles', { ...payload, logs: [] }, profile);
      audit(id ? 'Sửa xe' : 'Thêm xe', payload.plate, '', profile);
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={f.id ? `Sửa xe ${f.plate}` : 'Thêm xe'} onClose={onClose} wide>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Biển số" required><input value={f.plate} onChange={set('plate')} required placeholder="51K-123.45" /></Field>
          <Field label="Hãng xe"><SelectAdd listKey="vehicleBrands" defaults={['Toyota', 'Ford', 'Mitsubishi', 'Hyundai', 'Kia', 'Mazda', 'Honda', 'VinFast', 'Isuzu']} value={f.brand} onChange={(v) => setF({ ...f, brand: v })} /></Field>
          <Field label="Dòng xe"><input value={f.model} onChange={set('model')} placeholder="Innova" /></Field>
          <Field label="Loại xe"><SelectAdd listKey="vehicleTypes" defaults={TYPES} value={f.type} onChange={(v) => setF({ ...f, type: v })} /></Field>
          <Field label="Năm sản xuất"><input type="number" value={f.year} onChange={set('year')} /></Field>
          <Field label="Số chỗ"><input type="number" value={f.seats} onChange={set('seats')} /></Field>
          <Field label="Nhiên liệu"><Select value={f.fuel} onChange={set('fuel')}>{['Xăng', 'Dầu', 'Điện', 'Hybrid'].map((t) => <option key={t}>{t}</option>)}</Select></Field>
          <Field label="Số khung"><input value={f.vin} onChange={set('vin')} /></Field>
          <Field label="Số máy"><input value={f.engineNo} onChange={set('engineNo')} /></Field>
          <Field label="Ngày đăng kiểm gần nhất"><input type="date" value={f.lastInspection} onChange={(e) => setInspect({ lastInspection: e.target.value })} /></Field>
          <Field label="Chu kỳ đăng kiểm (tháng)"><input type="number" value={f.inspectionCycle} onChange={(e) => setInspect({ inspectionCycle: e.target.value })} /></Field>
          <Field label="Ngày đăng kiểm tiếp theo" hint="Tự tính từ ngày gần nhất + chu kỳ; sửa được"><input type="date" value={f.nextInspection} onChange={set('nextInspection')} /></Field>
          <Field label="Ngày mua bảo hiểm gần nhất"><input type="date" value={f.insuranceDate} onChange={(e) => setF({ ...f, insuranceDate: e.target.value, insuranceExpiry: f.insuranceExpiry || addMonths(e.target.value, 12) })} /></Field>
          <Field label="Ngày hết hạn bảo hiểm"><input type="date" value={f.insuranceExpiry} onChange={set('insuranceExpiry')} /></Field>
          <Field label="Bảo dưỡng tiếp theo (ngày)"><input type="date" value={f.nextMaintenance} onChange={set('nextMaintenance')} /></Field>
          <Field label="Bảo dưỡng tiếp theo (km)"><input type="number" value={f.nextMaintenanceKm} onChange={set('nextMaintenanceKm')} /></Field>
          <Field label="Số km hiện tại"><input type="number" value={f.km} onChange={set('km')} /></Field>
          <Field label="Tài xế phụ trách">
            <Select value={f.driverEmail} onChange={set('driverEmail')}><option value="">-- Chọn --</option>{employees.map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}</Select>
          </Field>
          <Field label="Tình trạng"><Select value={f.status} onChange={set('status')}>{VEHICLE_STATUSES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
          <CustomInputs entity="vehicles" fields={cf} value={f.custom} onChange={(custom) => setF({ ...f, custom })} />
          <Field label="Ghi chú" full><textarea rows={2} value={f.note} onChange={set('note')} /></Field>
        </div>
        <div className="small" style={{ marginTop: 8 }}>Ảnh xe và giấy tờ (cà vẹt, đăng kiểm, bảo hiểm) sẽ tải lên được khi bật Firebase Storage.</div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>Lưu</button></div>
      </form>
    </Modal>
  );
}

function VehicleLog({ v, bookings, onClose }) {
  const { profile } = useApp();
  const [f, setF] = useState({ date: today(), kind: 'Bảo dưỡng', content: '', cost: '', garage: '', km: '' });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const add = async (e) => {
    e.preventDefault();
    try {
      const item = { ...f, cost: num(f.cost), km: num(f.km), by: profile.email, at: new Date().toISOString() };
      await patchRecord('hrVehicles', v.id, { logs: arrayUnion(item), ...(item.km > num(v.km) ? { km: item.km } : {}) }, profile);
      setF({ ...f, content: '', cost: '', garage: '', km: '' });
    } catch (e2) { setErr(e2.message); }
  };
  const logs = [...(v.logs || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const total = logs.reduce((s, l) => s + num(l.cost), 0);
  const trips = [...bookings].filter((b) => ['Đã duyệt', 'Hoàn tất'].includes(b.status)).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  return (
    <Modal title={`Lịch sử xe ${v.plate}`} onClose={onClose} wide>
      <form onSubmit={add} className="form-grid">
        <Field label="Ngày"><input type="date" value={f.date} onChange={set('date')} required /></Field>
        <Field label="Loại"><Select value={f.kind} onChange={set('kind')}>{LOG_KINDS.map((k) => <option key={k}>{k}</option>)}</Select></Field>
        <Field label="Nội dung / Hạng mục"><input value={f.content} onChange={set('content')} required /></Field>
        <Field label="Chi phí (VND)"><input type="number" value={f.cost} onChange={set('cost')} /></Field>
        <Field label="Gara / Nơi thực hiện"><input value={f.garage} onChange={set('garage')} /></Field>
        <Field label="Km lúc đó"><input type="number" value={f.km} onChange={set('km')} /></Field>
        <div className="field" style={{ justifyContent: 'flex-end' }}><button className="btn primary">+ Ghi lịch sử</button></div>
      </form>
      {err && <div className="error-box">{err}</div>}
      <h4 className="section-title">Bảo dưỡng · sửa chữa · chi phí (tổng {fmtInt(total)} đ)</h4>
      <div className="table-wrap">
        {logs.length === 0 ? <Empty /> : (
          <table><thead><tr><th>Ngày</th><th>Loại</th><th>Nội dung</th><th className="num">Chi phí</th><th>Gara</th><th className="num">Km</th></tr></thead>
            <tbody>{logs.map((l, i) => <tr key={i}><td>{fmtDate(l.date)}</td><td>{l.kind}</td><td>{l.content}</td><td className="num">{fmtInt(l.cost)}</td><td>{l.garage}</td><td className="num">{l.km ? fmtInt(l.km) : ''}</td></tr>)}</tbody></table>
        )}
      </div>
      <h4 className="section-title">Các lần sử dụng ({trips.length})</h4>
      <div className="table-wrap">
        {trips.length === 0 ? <Empty /> : (
          <table><thead><tr><th>Người dùng</th><th>Thời gian</th><th>Điểm đến</th><th className="num">Km</th><th>Trạng thái</th></tr></thead>
            <tbody>{trips.map((b) => <tr key={b.id}><td>{b.ownerName}</td><td className="nowrap">{fmtDT(b.start)} → {fmtDT(b.actualEnd || b.end)}{b.late && <span className="badge red">trả trễ</span>}</td><td>{b.toPlace}</td><td className="num">{b.kmEnd ? fmtInt(b.kmEnd - b.kmStart) : ''}</td><td>{b.status}</td></tr>)}</tbody></table>
        )}
      </div>
    </Modal>
  );
}
