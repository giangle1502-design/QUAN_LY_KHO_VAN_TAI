import Select from '../../../components/Select';
import { useState } from 'react';
import { deleteDoc, doc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { addRecord, patchRecord } from '../lib/data';
import { confirmDelete, Field, Modal } from '../components/ui';
import { CustomInputs, useFieldDefs } from '../components/Fields';
import DataTable, { fieldColumns } from '../components/DataTable';
import CatalogExcel from '../components/CatalogExcel';
import { norm, today } from '../lib/utils';

const XCOLS = (config, employees) => [
  { key: 'company', label: 'Công ty', note: `Chọn 1, không bắt buộc: ${config.companies.join(' / ')}.`, sample: config.companies[0] },
  { key: 'name', label: 'Tên phòng ban', note: 'Chữ, BẮT BUỘC. Trùng Công ty + Tên thì cập nhật. VD Kinh doanh.', sample: 'Kinh doanh' },
  { key: 'headEmail', label: 'Trưởng phòng (email)', note: 'Email hoặc họ tên, không bắt buộc. Phải có trong danh sách Nhân viên.', sample: employees[0]?.email || '' },
  { key: 'n', label: 'Số nhân sự', type: 'number', note: 'Chỉ để xem khi xuất, khi nhập bỏ qua cột này.', sample: '' },
];

export default function Departments() {
  const { departments, employees, config, empName, profile } = useApp();
  const [edit, setEdit] = useState(null);
  const cf = useFieldDefs('departments');
  const [err, setErr] = useState('');
  const count = (id) => employees.filter((e) => e.departmentId === id && e.status !== 'Đã nghỉ việc').length;
  const save = async (e) => {
    e.preventDefault();
    const { id, ...rest } = edit;
    try {
      if (id) await patchRecord('hrDepartments', id, { name: rest.name.trim(), company: rest.company, headEmail: rest.headEmail || '', custom: rest.custom || {} }, profile);
      else await addRecord('hrDepartments', { name: rest.name.trim(), company: rest.company, headEmail: rest.headEmail || '', custom: rest.custom || {} }, profile);
      setEdit(null);
    } catch (e2) { setErr(e2.message); }
  };
  // Nhập Excel: trùng Công ty + Tên phòng ban thì cập nhật Trưởng phòng, chưa có thì thêm mới
  const importRows = async (items) => {
    let add = 0; let upd = 0; const bad = [];
    for (const [i, it] of items.entries()) {
      if (!it.name) { bad.push(`dòng ${i + 2}: thiếu Tên phòng ban`); continue; }
      const company = config.companies.find((c) => norm(c) === norm(it.company)) || '';
      if (it.company && !company) { bad.push(`dòng ${i + 2}: công ty ${it.company} không có`); continue; }
      const head = it.headEmail ? employees.find((x) => x.email === it.headEmail.toLowerCase() || norm(x.name) === norm(it.headEmail)) : null;
      const data = { name: it.name, company, headEmail: head?.email || '' };
      const cur = departments.find((d) => norm(d.name) === norm(it.name) && (d.company || '') === company);
      if (cur) { await patchRecord('hrDepartments', cur.id, data, profile); upd++; } else { await addRecord('hrDepartments', { ...data, custom: {} }, profile); add++; }
    }
    return `Đã thêm ${add}, cập nhật ${upd} phòng ban.${bad.length ? ` Bỏ qua: ${bad.join('; ')}.` : ''}`;
  };
  return (
    <>
      <div className="page-head"><h1>🏢 Phòng ban</h1>
        <div className="actions">
          <CatalogExcel name={`PhongBan_${today()}`} cols={XCOLS(config, employees)} rows={departments.map((d) => ({ ...d, headEmail: d.headEmail || '', n: count(d.id) }))} onImport={importRows} />
          <button className="btn primary" onClick={() => setEdit({ name: '', company: config.companies[0], headEmail: '' })}>+ Thêm phòng ban</button>
        </div>
      </div>
      <DataTable id="departments" rows={departments} exportName={`PhongBan_${today()}`} empty="Chưa có phòng ban. Thêm tay, nhập Excel phòng ban hoặc nhập Excel nhân viên (app tự tạo phòng ban)."
        columns={[
          { key: 'company', label: 'Công ty', value: (d) => d.company || '' },
          { key: 'name', label: 'Phòng ban', value: (d) => d.name, render: (d) => <b>{d.name}</b> },
          { key: 'head', label: 'Trưởng phòng', value: (d) => (d.headEmail ? empName(d.headEmail) : '') },
          { key: 'n', label: 'Nhân sự', num: true, value: (d) => count(d.id) },
          ...fieldColumns(cf, empName),
        ]}
        actions={(d) => <><button className="btn sm" onClick={() => setEdit(d)}>Sửa</button>{' '}
          <button className="btn sm danger" disabled={count(d.id) > 0} title={count(d.id) ? 'Còn nhân viên trong phòng' : ''} onClick={() => confirmDelete() && deleteDoc(doc(db, 'hrDepartments', d.id))}>Xóa</button></>} />
      {edit && (
        <Modal title={edit.id ? 'Sửa phòng ban' : 'Thêm phòng ban'} onClose={() => setEdit(null)}>
          <form onSubmit={save}>
            <div className="form-grid">
              <Field label="Công ty"><Select value={edit.company} onChange={(e) => setEdit({ ...edit, company: e.target.value })}>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
              <Field label="Tên phòng ban" required><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></Field>
              <Field label="Trưởng phòng"><Select value={edit.headEmail} onChange={(e) => setEdit({ ...edit, headEmail: e.target.value })}><option value="">-- Chọn --</option>{employees.map((x) => <option key={x.email} value={x.email}>{x.name}</option>)}</Select></Field>
              <CustomInputs entity="departments" fields={cf} value={edit.custom || {}} onChange={(custom) => setEdit({ ...edit, custom })} />
            </div>
            {err && <div className="error-box">{err}</div>}
            <div className="form-actions"><button type="button" className="btn" onClick={() => setEdit(null)}>Hủy</button><button className="btn primary">Lưu</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
