import Select from '../../../components/Select';
import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { audit } from '../lib/data';
import { ENTITIES, FIELD_TYPES, saveFieldDefs, typeLabel, useOptions } from '../components/Fields';
import { Empty, Tabs } from '../components/ui';

const slug = (label) => 'f_' + label.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase()
  .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) + '_' + Math.random().toString(36).slice(2, 5);

// Quản lý trường dữ liệu tùy chỉnh cho từng mục
export default function FieldManager() {
  const { profile } = useApp();
  const [entity, setEntity] = useState(ENTITIES[0][0]);
  const [fields, setFields] = useState([]);
  const [label, setLabel] = useState('');
  const [type, setType] = useState('text');
  const [msg, setMsg] = useState('');
  useEffect(() => onSnapshot(doc(db, 'hrFields', entity), (s) => setFields((s.exists() ? s.data().fields : []) || []), () => setFields([])), [entity]);

  const save = async (next, note) => {
    setMsg('');
    try { await saveFieldDefs(entity, next, profile); audit('Sửa trường dữ liệu', entity, note, profile); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const add = () => {
    if (!label.trim()) return;
    const f = { key: slug(label), label: label.trim(), type, required: false, inList: true, active: true, options: [] };
    save([...fields, f], `Thêm ${f.label}`);
    setLabel('');
  };
  const patch = (i, p) => save(fields.map((f, j) => (j === i ? { ...f, ...p } : f)), `Sửa ${fields[i].label}`);
  const move = (i, d) => { const n = [...fields]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); save(n, 'Đổi thứ tự'); };

  return (
    <div className="card settings-card">
      <h3>🧩 Trường dữ liệu tùy chỉnh</h3>
      <p className="small">Thêm trường riêng cho từng mục (ví dụ "Số CCCD" cho Nhân viên, "Mã dự án" cho Đặt xe). Trường hiện ngay trên form, bảng danh sách và file Excel xuất ra. Với kiểu <b>Danh sách chọn</b>, người nhập bấm nút <b>＋</b> bên cạnh ô chọn để thêm lựa chọn mới ngay lúc nhập.</p>
      <Tabs value={entity} onChange={setEntity} tabs={ENTITIES} />
      {msg && <div className="error-box">{msg}</div>}
      <div className="table-wrap">
        {fields.length === 0 ? <Empty text="Chưa có trường tùy chỉnh cho mục này" /> : (
          <table>
            <thead><tr><th>Thứ tự</th><th>Tên trường</th><th>Kiểu dữ liệu</th><th>Bắt buộc</th><th>Hiện ở bảng</th><th>Đang dùng</th><th>Lựa chọn / gợi ý</th></tr></thead>
            <tbody>{fields.map((f, i) => (
              <tr key={f.key} className={f.active === false ? 'muted' : ''}>
                <td className="nowrap"><button className="btn sm" disabled={i === 0} onClick={() => move(i, -1)}>↑</button> <button className="btn sm" disabled={i === fields.length - 1} onClick={() => move(i, 1)}>↓</button></td>
                <td><input defaultValue={f.label} onBlur={(e) => e.target.value.trim() && e.target.value !== f.label && patch(i, { label: e.target.value.trim() })} /></td>
                <td>
                  <Select value={f.type} onChange={(e) => patch(i, { type: e.target.value })}>{FIELD_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
                </td>
                <td><input type="checkbox" checked={!!f.required} onChange={(e) => patch(i, { required: e.target.checked })} /></td>
                <td><input type="checkbox" checked={f.inList !== false} onChange={(e) => patch(i, { inList: e.target.checked })} /></td>
                <td><input type="checkbox" checked={f.active !== false} onChange={(e) => patch(i, { active: e.target.checked })} title="Bỏ tích để ẩn trường, dữ liệu cũ vẫn giữ" /></td>
                <td>{['select', 'multiselect'].includes(f.type) ? <OptionList f={f} /> : ['text', 'textarea'].includes(f.type)
                  ? <input defaultValue={f.placeholder || ''} placeholder="Gợi ý nhập" onBlur={(e) => e.target.value !== (f.placeholder || '') && patch(i, { placeholder: e.target.value })} /> : <span className="small">{typeLabel(f.type)}</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <div className="inline-add">
        <input placeholder="Tên trường mới" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Select value={type} onChange={(e) => setType(e.target.value)}>{FIELD_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <button className="btn primary" disabled={!label.trim()} onClick={add}>+ Thêm trường</button>
      </div>
      <p className="small">Không xóa hẳn trường để giữ dữ liệu đã nhập; muốn bỏ thì bỏ tích "Đang dùng".</p>
    </div>
  );
}

function OptionList({ f }) {
  const opts = useOptions(f.listKey || `field_${f.key}`, f.options || []);
  return <span className="small">{opts.length ? opts.join(' · ') : 'Chưa có — thêm bằng nút ＋ khi nhập liệu'}</span>;
}
