import Select from '../../../components/Select';
import { useEffect, useState } from 'react';
import { DT24, T24 } from './Time24';
import { arrayUnion, doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { fmtDate, fmtDT, fmtInt, num } from '../lib/utils';
import { Field } from './ui';
import NumInput from '../../../components/NumInput';

// ===== Công cụ quản lý trường dữ liệu =====
export const ENTITIES = [
  ['employees', 'Nhân viên'], ['leave', 'Đơn nghỉ phép'], ['bookings', 'Đề nghị công tác'], ['vehicles', 'Xe công ty'], ['tasks', 'Kế hoạch công việc'], ['assign', 'Giao việc'], ['payments', 'Đề nghị thanh toán'], ['departments', 'Phòng ban'], ['payroll', 'Hồ sơ lương'], ['gifts', 'Quà tặng khách hàng'],
];
export const FIELD_TYPES = [
  ['text', 'Văn bản ngắn'], ['textarea', 'Văn bản dài'], ['int', 'Số nguyên'], ['number', 'Số thập phân'], ['money', 'Tiền tệ (VND)'],
  ['date', 'Ngày'], ['datetime', 'Ngày giờ'], ['time', 'Giờ'], ['checkbox', 'Có / Không'],
  ['select', 'Danh sách chọn 1'], ['multiselect', 'Danh sách chọn nhiều'], ['employee', 'Liên kết nhân viên'],
];
export const typeLabel = (t) => FIELD_TYPES.find((x) => x[0] === t)?.[1] || t;

// Định nghĩa trường: hrFields/{entity} = { fields: [{ key, label, type, required, placeholder, inList, active, listKey }] }
export function useFieldDefs(entity) {
  const [fields, setFields] = useState([]);
  useEffect(() => onSnapshot(doc(db, 'hrFields', entity), (s) => setFields((s.exists() ? s.data().fields : []) || []), () => setFields([])), [entity]);
  return fields.filter((f) => f.active !== false);
}
export const saveFieldDefs = (entity, fields, profile) =>
  setDoc(doc(db, 'hrFields', entity), { fields, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });

// Danh sách chọn dùng chung, ai cũng thêm được giá trị mới: hrOptions/{listKey} = { values: [] }
export function useOptions(listKey, defaults = []) {
  const [values, setValues] = useState([]);
  useEffect(() => {
    if (!listKey) return undefined;
    return onSnapshot(doc(db, 'hrOptions', listKey), (s) => setValues((s.exists() ? s.data().values : []) || []), () => setValues([]));
  }, [listKey]);
  return [...new Set([...defaults, ...values])];
}
export const addOption = (listKey, value, profile) =>
  setDoc(doc(db, 'hrOptions', listKey), { values: arrayUnion(value), updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });

// Ô chọn + nút ＋ để thêm ngay giá trị mới vào danh sách
export function SelectAdd({ listKey, defaults, value, onChange, required, placeholder = '-- Chọn --', multiple, extra = [] }) {
  const { profile } = useApp();
  const opts = [...new Set([...useOptions(listKey, defaults), ...extra])];
  const add = async () => {
    const v = window.prompt('Thêm lựa chọn mới:', '');
    if (!v || !v.trim()) return;
    const t = v.trim();
    try { await addOption(listKey, t, profile); } catch (e) { window.alert(e.message); return; }
    onChange(multiple ? [...new Set([...(value || []), t])] : t);
  };
  if (multiple) {
    const cur = value || [];
    return (
      <div className="select-add">
        <div className="multi">
          {opts.map((o) => <label key={o} className={'chip' + (cur.includes(o) ? ' on' : '')}><input type="checkbox" hidden checked={cur.includes(o)} onChange={() => onChange(cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o])} />{o}</label>)}
        </div>
        <button type="button" className="btn sm plus" title="Thêm lựa chọn mới" onClick={add}>＋</button>
      </div>
    );
  }
  return (
    <div className="select-add">
      <Select value={value || ''} onChange={(e) => onChange(e.target.value)} required={required}>
        <option value="">{placeholder}</option>
        {opts.map((o) => <option key={o}>{o}</option>)}
        {value && !opts.includes(value) && <option>{value}</option>}
      </Select>
      <button type="button" className="btn sm plus" title="Thêm lựa chọn mới" onClick={add}>＋</button>
    </div>
  );
}

// Nhập các trường tùy chỉnh của một thực thể
// Nút ＋ Thêm trường ngay trên form (người có quyền "Sửa Cài đặt chung, trường dữ liệu tùy chỉnh")
export function QuickAddField({ entity }) {
  const { can, profile } = useApp();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [type, setType] = useState('text');
  const [err, setErr] = useState('');
  if (!entity || !can('manageSettings')) return null;
  const add = async () => {
    if (!label.trim()) return;
    try {
      const snap = await getDoc(doc(db, 'hrFields', entity));
      const cur = (snap.exists() ? snap.data().fields : []) || [];
      const key = 'f_' + label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) + '_' + Math.random().toString(36).slice(2, 5);
      await saveFieldDefs(entity, [...cur, { key, label: label.trim(), type, required: false, inList: true, active: true, options: [] }], profile);
      setLabel(''); setOpen(false); setErr('');
    } catch (e) { setErr(e.message); }
  };
  if (!open) return <div className="full"><button type="button" className="btn sm ghost add-field" onClick={() => setOpen(true)}>＋ Thêm trường cho form này</button></div>;
  return (
    <div className="full quick-field">
      <input autoFocus placeholder="Tên trường mới" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
      <Select value={type} onChange={(e) => setType(e.target.value)}>{FIELD_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
      <button type="button" className="btn sm primary" disabled={!label.trim()} onClick={add}>Thêm</button>
      <button type="button" className="btn sm" onClick={() => setOpen(false)}>Đóng</button>
      <span className="small">Sửa, ẩn, sắp xếp trường: Cài đặt → Trường dữ liệu tùy chỉnh.</span>
      {err && <span className="error-box">{err}</span>}
    </div>
  );
}

export function CustomInputs({ fields, value = {}, onChange, entity }) {
  const { employees } = useApp();
  const set = (k, v) => onChange({ ...value, [k]: v });
  return [...fields.map((f) => {
    const v = value[f.key];
    let input;
    switch (f.type) {
      case 'textarea': input = <textarea rows={2} value={v ?? ''} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} required={f.required} />; break;
      case 'int': input = <NumInput step="1" value={v ?? ''} onChange={(e) => set(f.key, e.target.value === '' ? '' : Math.round(Number(e.target.value)))} required={f.required} />; break;
      case 'number': input = <NumInput step="any" value={v ?? ''} onChange={(e) => set(f.key, e.target.value === '' ? '' : Number(e.target.value))} required={f.required} />; break;
      case 'money': input = <MoneyInput value={v} onChange={(x) => set(f.key, x)} required={f.required} />; break;
      case 'date': input = <input type="date" value={v ?? ''} onChange={(e) => set(f.key, e.target.value)} required={f.required} />; break;
      case 'datetime': input = <DT24 value={v ?? ''} onChange={(x) => set(f.key, x)} required={f.required} />; break;
      case 'time': input = <T24 allowEmpty value={v ?? ''} onChange={(x) => set(f.key, x)} required={f.required} />; break;
      case 'checkbox': input = <label><input type="checkbox" checked={!!v} onChange={(e) => set(f.key, e.target.checked)} /> Có</label>; break;
      case 'select': input = <SelectAdd listKey={f.listKey || `field_${f.key}`} defaults={f.options || []} value={v} onChange={(x) => set(f.key, x)} required={f.required} />; break;
      case 'multiselect': input = <SelectAdd multiple listKey={f.listKey || `field_${f.key}`} defaults={f.options || []} value={v || []} onChange={(x) => set(f.key, x)} />; break;
      case 'employee': input = (
        <Select value={v ?? ''} onChange={(e) => set(f.key, e.target.value)} required={f.required}>
          <option value="">-- Chọn --</option>{employees.map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}
        </Select>); break;
      default: input = <input value={v ?? ''} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} required={f.required} />;
    }
    return <Field key={f.key} label={f.label} required={f.required} full={f.type === 'textarea' || f.type === 'multiselect'}>{input}</Field>;
  }), <QuickAddField key="__add" entity={entity} />];
}

function MoneyInput({ value, onChange, required }) {
  const [txt, setTxt] = useState(value === '' || value == null ? '' : fmtInt(value));
  useEffect(() => { setTxt(value === '' || value == null ? '' : fmtInt(value)); }, [value]);
  return <input inputMode="numeric" value={txt} required={required} placeholder="0"
    onChange={(e) => setTxt(e.target.value.replace(/[^\d,]/g, ''))} onBlur={() => onChange(txt === '' ? '' : num(txt))} />;
}

// Hiển thị giá trị trường tùy chỉnh (bảng, Excel)
export function showValue(f, v, empName) {
  if (v === '' || v == null) return '';
  switch (f.type) {
    case 'date': return fmtDate(v);
    case 'datetime': return fmtDT(v);
    case 'checkbox': return v ? 'Có' : 'Không';
    case 'money': return fmtInt(v);
    case 'multiselect': return (v || []).join(', ');
    case 'employee': return empName ? empName(v) : v;
    default: return String(v);
  }
}
export const customCols = (fields, obj, empName) => Object.fromEntries(fields.map((f) => [f.label, showValue(f, obj?.custom?.[f.key], empName)]));
