import { useMemo, useState } from 'react';
import { shiptoPreset } from '../../lib/partners';
import { vehicleFill } from '../../lib/plates';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection, useMyWarehouses, useOpWarehouse, useOrders } from '../../lib/hooks';
import { OPEN_STATUSES, ORDER_FOR_MOVE, lineFrom, lineTo, lineWh, openKg, orderInWarehouse, stoRoute } from '../../lib/orders';
import { fmtNum, normPlate } from '../../lib/utils';
import { hasKeeper } from '../../lib/whGroups';
import { gateSync } from '../../lib/gate';
import { PURPOSES, firstStatus, nowISO, reserveCodes, vnDate, STATUS_META } from '../../lib/trips';
import { ErrorBox, Field } from '../../components/ui';
import { WithAdd } from '../../components/FormTools';
import Select from '../../components/Select';
import { ExtraFields, useExtraFields } from '../../components/ExtraFields';
import NumInput from '../../components/NumInput';

const emptyLine = () => ({ partyCode: '', partyName: '', shipCode: '', address: '', payload: '', orderId: '' });
const emptyForm = () => ({ purpose: 'export', plate: '', carrier: '', carrierName: '', vehicleType: '', idCard: '', driverName: '', driverPhone: '', note: '' });

// Đăng ký xe tại cổng: chọn xe, tài xế, khách từ danh mục (vẫn gõ tay được nếu chưa có)
export default function Register() {
  const { email, name } = useApp();
  const warehouses = useMyWarehouses();
  const [opWh, setOpWh] = useOpWarehouse();
  const wh = warehouses.find((w) => w.code === opWh) || (warehouses.length === 1 ? warehouses[0] : null);
  const vehicles = useCollection('vehicles').rows;
  const drivers = useCollection('drivers').rows;
  const carriers = useCollection('carriers').rows;
  const soldto = useCollection('soldto').rows;
  const shipto = useCollection('shipto').rows;
  const suppliers = useCollection('suppliers').rows;
  const [form, setForm] = useState(emptyForm);
  const [lines, setLines] = useState([emptyLine()]);
  const [errs, setErrs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const ex = useExtraFields('tripReg');

  const parties = form.purpose === 'import' ? suppliers : soldto.filter((c) => c.active !== false);
  // SO/PO của khách / nhà cung cấp, và lệnh chuyển kho (STO) đi từ / về kho này
  const moveType = form.purpose === 'import' ? 'in' : 'out';
  const { rows: allOrders } = useOrders('', false);
  const orders = allOrders.filter((o) => ORDER_FOR_MOVE[moveType].includes(o.type)
    && (OPEN_STATUSES.includes(o.status) || (o.type === 'STO' && moveType === 'in' && o.status === 'closed')));
  // Chỉ tính các dòng đơn làm ở kho này (dòng không ghi kho = kho nào cũng được)
  const hereLines = (o) => o.lines.filter((l) => !wh?.code || !lineWh(o, l, moveType) || lineWh(o, l, moveType) === wh.code);
  const orderLeft = (o) => hereLines(o).reduce((s, l) => s + openKg(o, l, moveType), 0) / 1000;
  const ordersOf = (code) => orders.filter((o) => orderLeft(o) > 0 && (o.type === 'STO'
    ? !!wh?.code && orderInWarehouse(o, moveType, wh.code)
    : o.partyCode === code && orderInWarehouse(o, moveType, wh?.code)));
  // Chọn đơn SO/PO: khối lượng mặc định = phần còn lại của đơn
  const pickOrder = (i, id) => {
    const o = orders.find((x) => x.id === id);
    const sc = o && (o.shipCode || (o.shipCodes?.length === 1 ? o.shipCodes[0] : ''));
    const s = sc && shipto.find((x) => x.shipCode === sc);
    const ml = o?.type === 'STO' ? hereLines(o).find((l) => openKg(o, l, moveType) > 0) : null;
    const other = ml ? (moveType === 'out' ? lineTo(o, ml) : lineFrom(o, ml)) : '';
    const sto = o?.type === 'STO' ? (moveType === 'out'
      ? { partyCode: other, partyName: `Chuyển đến kho ${other}`, shipCode: '', address: '' }
      : { partyCode: other, partyName: `Chuyển từ kho ${other}` }) : {};
    setLine(i, { orderId: id, ...(o ? { payload: Math.round(orderLeft(o) * 1000) / 1000 } : {}), ...(s ? { shipCode: s.shipCode, address: s.address } : {}), ...sto });
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setLine = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const pickPlate = (v) => {
    const plate = normPlate(v);
    const vf = vehicleFill(plate, vehicles, drivers, carriers);
    setForm((f) => ({ ...f, plate, ...(vf ? { carrier: vf.carrier, carrierName: vf.carrierName || f.carrierName, vehicleType: vf.vehicleType, ...(vf.driver || {}) } : {}) }));
  };
  const pickDriver = (v) => {
    const d = drivers.find((x) => x.idCard === v);
    setForm((f) => ({ ...f, idCard: v, ...(d ? { driverName: d.name || '', driverPhone: d.phone || '' } : {}) }));
  };
  const pickCarrier = (v) => {
    const c = carriers.find((x) => x.code === v);
    setForm((f) => ({ ...f, carrier: v, carrierName: c ? c.name : f.carrierName }));
  };
  const pickParty = (i, v) => {
    const p = parties.find((x) => x.code === v);
    const ships = shipto.filter((s) => s.customerCode === v);
    setLine(i, {
      partyCode: v,
      partyName: p ? p.name : lines[i].partyName, orderId: '',
      ...(ships.length === 1 ? { shipCode: ships[0].shipCode, address: ships[0].address } : { shipCode: '', address: '' }),
    });
  };
  const pickShip = (i, v) => {
    const s = shipto.find((x) => x.shipCode === v);
    setLine(i, { shipCode: v, address: s?.address || '' });
  };

  const submit = async (e) => {
    e.preventDefault();
    const er = [];
    if (!wh) er.push('Chọn kho.');
    if (!form.plate.trim()) er.push('Nhập biển số xe.');
    if (!form.driverName.trim()) er.push('Nhập tên tài xế.');
    if (!form.idCard.trim()) er.push('Nhập số CCCD.');
    if (ex.missing()) er.push(`Nhập: ${ex.missing()}.`);
    lines.forEach((l, i) => { if (!l.partyCode.trim() && !l.partyName.trim()) er.push(`Dòng ${i + 1}: chọn ${form.purpose === 'import' ? 'nhà cung cấp' : 'khách hàng'}.`); });
    setErrs(er);
    if (er.length) return;
    setBusy(true);
    try {
      const [gid] = await reserveCodes('GRP', 1);
      const sids = await reserveCodes('SP', lines.length);
      const at = nowISO();
      const status = firstStatus(hasKeeper(wh.code));
      const trip = {
        warehouse: wh.code, warehouseName: wh.name, hasGuard: hasKeeper(wh.code),
        purpose: form.purpose,
        plate: normPlate(form.plate), vehicleType: form.vehicleType,
        carrier: form.carrier.trim(), carrierName: form.carrierName.trim(),
        idCard: form.idCard.trim(), driverName: form.driverName.trim(), driverPhone: form.driverPhone.trim(),
        note: form.note.trim(), ...ex.values(),
        lines: lines.map((l, i) => ({
          id: sids[i], partyCode: l.partyCode.trim(), partyName: l.partyName.trim(),
          shipCode: l.shipCode, address: l.address, payload: l.payload === '' ? null : Number(l.payload),
          orderId: l.orderId || '', delivered: false, deliveredTime: null,
        })),
        orderIds: [...new Set(lines.map((l) => l.orderId).filter(Boolean))],
        status,
        arrivalTime: at, arrivalDate: vnDate(at),
        // Kho không có bảo vệ: coi như đã xác nhận vào cổng ngay khi đăng ký
        gateConfirmTime: status === 'waiting_gate' ? at : null,
        dock: null, dockAssignTime: null, processDoneTime: null, gateExitTime: null, deliveryCompleteTime: null,
        createdBy: email,
        history: [{ at, by: email, byName: name, action: 'Đăng ký xe', status }],
      };
      await setDoc(doc(db, 'trips', gid), trip);
      await gateSync({ ...trip, id: gid });
      setDone({ id: gid, plate: trip.plate, sids, status });
      setForm(emptyForm()); setLines([emptyLine()]); ex.reset();
    } catch (e2) {
      setErrs([e2.code === 'permission-denied' ? 'Bạn không có quyền đăng ký xe cho kho này.' : e2.message]);
    }
    setBusy(false);
  };

  const shipsOf = useMemo(() => (code) => shipto.filter((s) => s.customerCode === code), [shipto]);

  if (done)
    return (
      <div className="success-card">
        <h2>Đăng ký thành công</h2>
        <p>Xe <span className="plate">{done.plate}</span> · chuyến <b className="mono">{done.id}</b></p>
        <p className="small">Trạng thái: {STATUS_META[done.status].label}</p>
        <div className="tags" style={{ justifyContent: 'center' }}>{done.sids.map((s) => <span key={s} className="tag mono">{s}</span>)}</div>
        <button className="btn primary" style={{ marginTop: 14 }} onClick={() => setDone(null)}>Đăng ký xe khác</button>
      </div>
    );

  return (
    <form onSubmit={submit} style={{ maxWidth: 900 }}>
      <div className="page-head"><h1>🚚 Đăng ký xe vào kho</h1></div>
      <ErrorBox error={errs.join(' ')} />
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="form-grid">
          <Field label="Kho" required>
            <WithAdd cat="warehouses" onAdded={(id) => setOpWh(id)}>
              <Select value={wh?.code || ''} onChange={(e) => setOpWh(e.target.value)}>
                <option value="">-- Chọn kho --</option>
                {warehouses.map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}{!hasKeeper(w.code) ? ' (không bảo vệ)' : ''}</option>)}
              </Select>
            </WithAdd>
          </Field>
          <Field label="Mục đích" required>
            <div className="seg">
              {PURPOSES.map(([k, l]) => (
                <button type="button" key={k} className={form.purpose === k ? 'on' : ''}
                  onClick={() => { set('purpose', k); setLines([emptyLine()]); }}>{l}</button>
              ))}
            </div>
          </Field>
        </div>
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">Xe và tài xế</div>
        <div className="form-grid">
          <Field label="Biển số xe" required help={vehicles.some((v) => normPlate(v.plate) === normPlate(form.plate)) ? 'Đã có trong danh mục Xe' : ''}>
            <WithAdd cat="vehicles" preset={{ plate: form.plate, carrier: form.carrier }} onAdded={(id, r) => pickPlate(r?.plate || id)}><input list="dl-plate" value={form.plate} onChange={(e) => pickPlate(e.target.value)} /></WithAdd>
          </Field>
          <Field label="Đơn vị vận tải">
            <WithAdd cat="carriers" onAdded={(id, r) => { pickCarrier(id); if (r?.name) set('carrierName', r.name); }}><input list="dl-carrier" value={form.carrier} onChange={(e) => pickCarrier(e.target.value)} placeholder="Mã đơn vị" /></WithAdd>
          </Field>
          <Field label="Tên đơn vị vận tải">
            <input value={form.carrierName} onChange={(e) => set('carrierName', e.target.value)} />
          </Field>
          <Field label="Số CCCD" required>
            <WithAdd cat="drivers" preset={{ idCard: form.idCard, name: form.driverName, phone: form.driverPhone, carrier: form.carrier }} onAdded={(id, r) => { pickDriver(r?.idCard || id); if (r?.name) set('driverName', r.name); }}><input list="dl-driver" value={form.idCard} onChange={(e) => pickDriver(e.target.value)} /></WithAdd>
          </Field>
          <Field label="Tên tài xế" required>
            <input value={form.driverName} onChange={(e) => set('driverName', e.target.value)} />
          </Field>
          <Field label="Điện thoại tài xế">
            <input value={form.driverPhone} onChange={(e) => set('driverPhone', e.target.value)} />
          </Field>
        </div>
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">{form.purpose === 'import' ? 'Nhà cung cấp' : 'Khách hàng'} ({lines.length})</div>
        {lines.map((l, i) => (
          <div key={i} className="line-row">
            <Field label={`${i + 1}. ${form.purpose === 'import' ? 'Nhà cung cấp' : 'Khách hàng'}`} required>
              <WithAdd cat={form.purpose === 'import' ? 'suppliers' : 'soldto'} onAdded={(id, r) => { pickParty(i, r?.code || id); if (r?.name) setLine(i, { partyName: r.name }); }}><input list="dl-party" value={l.partyCode} onChange={(e) => pickParty(i, e.target.value)} placeholder="Mã" /></WithAdd>
              <input value={l.partyName} onChange={(e) => setLine(i, { partyName: e.target.value })} placeholder="Tên" style={{ marginTop: 4 }} />
            </Field>
            {form.purpose === 'export' ? (
              <Field label="Điểm giao hàng">
                <WithAdd cat="shipto" preset={shiptoPreset(l.partyCode, l.partyName, shipto)} onAdded={(id, r) => pickShip(i, r?.shipCode || id)}>
                  <Select value={l.shipCode} onChange={(e) => pickShip(i, e.target.value)}>
                    <option value="">-- Chọn --</option>
                    {shipsOf(l.partyCode).map((s) => <option key={s.shipCode} value={s.shipCode}>{s.shipCode} – {s.address}</option>)}
                  </Select>
                </WithAdd>
                {l.address && <small className="small">{l.address}</small>}
              </Field>
            ) : <div />}
            <Field label={form.purpose === 'import' ? 'Đơn mua (PO) / chuyển kho (STO)' : 'Đơn bán (SO) / chuyển kho (STO)'}>
              <Select searchable value={l.orderId} onChange={(e) => pickOrder(i, e.target.value)}>
                <option value="">-- Không theo đơn --</option>
                {ordersOf(l.partyCode).map((o) => <option key={o.id} value={o.id} data-search={[o.partyCode, o.partyName, o.salesName, o.note, ...(o.lines || []).flatMap((l) => [l.item, l.itemName, l.shipCode, l.warehouse, l.fromWarehouse, l.toWarehouse])].join(' ')}>{o.id}{o.refNo ? ` (${o.refNo})` : ''}{o.type === 'STO' ? ` · ${stoRoute(o)}` : ''} · {o.type === 'STO' && moveType === 'in' ? 'đang đi đường' : 'còn'} {fmtNum(orderLeft(o), 3)} tấn</option>)}
              </Select>
            </Field>
            <Field label="Khối lượng (tấn)">
              <NumInput step="any" value={l.payload} onChange={(e) => setLine(i, { payload: e.target.value })} />
            </Field>
            <button type="button" className="btn ghost" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        {lines.length < 10 && <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, emptyLine()])}>+ Thêm {form.purpose === 'import' ? 'nhà cung cấp' : 'khách hàng'}</button>}
        <Field label="Ghi chú" full><textarea rows={2} value={form.note} onChange={(e) => set('note', e.target.value)} /></Field>
        <ExtraFields ex={ex} />
      </div>
      {wh && !hasKeeper(wh.code) && <p className="hint">Kho {wh.code} không có bảo vệ: xe vào thẳng bước Chờ vào cửa, không qua bước ra cổng.</p>}
      <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Đăng ký'}</button></div>
      <datalist id="dl-plate">{vehicles.map((v) => <option key={v.plate} value={v.plate}>{v.carrier}</option>)}</datalist>
      <datalist id="dl-carrier">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
      <datalist id="dl-driver">{drivers.map((d) => <option key={d.idCard} value={d.idCard}>{d.name}</option>)}</datalist>
      <datalist id="dl-party">{parties.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</datalist>
    </form>
  );
}
