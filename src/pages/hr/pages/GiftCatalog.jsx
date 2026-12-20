import { useMemo, useState } from 'react';
import { addDoc, collection, deleteDoc, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { fmtDate, fmtNum, norm } from '../lib/utils';
import { confirmDelete, Field, Modal } from '../components/ui';
import CatalogExcel from '../components/CatalogExcel';
import { packageText, packageValue, renameCampaign, renamePackage, rid } from '../lib/gifts';
import NumInput from '../../../components/NumInput';

// ===== Danh mục Dịp tặng quà & Gói quà (collection giftCampaigns) =====
// Phòng Giám đốc (quyền "Quản lý dịp & gói quà") khai báo gói quà gồm những gì + giá trị; sale chọn dịp / gói khi lập danh sách.
const XL_COLS = [
  { key: 'campaign', label: 'Dịp tặng quà', note: 'Bắt buộc. Văn bản. Tên dịp, VD: Quà tặng khách Tết Âm lịch 2027. Trùng tên dịp đã có (không phân biệt hoa thường) → cập nhật dịp đó.', sample: 'Quà tặng khách Tết Âm lịch 2027' },
  { key: 'planDate', label: 'Hạn tặng', type: 'date', note: 'Không bắt buộc. Ngày (dd/mm/yyyy). Hạn tặng mặc định của dịp.', sample: '05/02/2027' },
  { key: 'active', label: 'Đang dùng', note: 'Không bắt buộc. Có / Không. Bỏ trống = Có. "Không" thì sale không chọn được dịp này.', sample: 'Có' },
  { key: 'note', label: 'Ghi chú dịp', note: 'Không bắt buộc. Văn bản.', sample: '' },
  { key: 'pkg', label: 'Gói quà', note: 'Không bắt buộc. Văn bản. Tên gói, VD: Giỏ quà A – khách lớn. Nhiều dòng cùng gói = nhiều món trong gói.', sample: 'Giỏ quà A – khách lớn' },
  { key: 'item', label: 'Món quà', note: 'Không bắt buộc (cần có Gói quà). Văn bản, VD: Rượu vang. Gói có món trong file sẽ được thay toàn bộ món theo file.', sample: 'Rượu vang' },
  { key: 'qty', label: 'Số lượng', type: 'number', note: 'Không bắt buộc. Số. Số lượng món trong 1 gói / 1 khách.', sample: 2 },
  { key: 'unit', label: 'ĐVT', note: 'Không bắt buộc. Văn bản, VD: chai, hộp.', sample: 'chai' },
  { key: 'price', label: 'Đơn giá', type: 'number', note: 'Không bắt buộc. Số (VNĐ), không ghi dấu chấm phân cách.', sample: 450000 },
];

export default function GiftCatalog({ campaigns, gifts, editable }) {
  const { email } = useApp();
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const sorted = [...campaigns].sort((a, b) => (a.active === false) - (b.active === false) || String(b.planDate || '').localeCompare(String(a.planDate || '')))
    .filter((c) => !q || norm(`${c.name} ${c.note || ''} ${(c.packages || []).map((p) => `${p.name} ${packageText(p)}`).join(' ')}`).includes(norm(q)));
  const legacy = [...new Set(gifts.map((g) => g.campaign).filter((n) => n && !campaigns.some((c) => c.name === n)))].sort();
  const count = (c, p) => gifts.filter((g) => g.status !== 'Hủy' && g.campaign === c.name && (!p || g.giftName === p.name)).length;

  const xlRows = useMemo(() => campaigns.flatMap((c) => {
    const head = { campaign: c.name, planDate: c.planDate || '', active: c.active === false ? 'Không' : 'Có', note: c.note || '' };
    const pk = c.packages || [];
    if (!pk.length) return [head];
    return pk.flatMap((p) => ((p.items || []).length ? p.items : [{}]).map((it) => ({ ...head, pkg: p.name, item: it.name || '', qty: it.qty ?? '', unit: it.unit || '', price: it.price ?? '' })));
  }), [campaigns]);

  const importXl = async (items) => {
    const by = new Map();
    let bad = 0;
    for (const r of items) {
      const name = String(r.campaign || '').trim();
      if (!name) { bad++; continue; }
      const k = name.toLowerCase();
      if (!by.has(k)) by.set(k, { name, planDate: '', active: '', note: '', pk: new Map() });
      const c = by.get(k);
      if (r.planDate) c.planDate = r.planDate;
      if (r.active) c.active = r.active;
      if (r.note) c.note = r.note;
      const pn = String(r.pkg || '').trim();
      if (pn) {
        if (!c.pk.has(pn.toLowerCase())) c.pk.set(pn.toLowerCase(), { name: pn, items: [] });
        if (String(r.item || '').trim()) c.pk.get(pn.toLowerCase()).items.push({ name: String(r.item).trim(), qty: Number(r.qty) || 0, unit: r.unit || '', price: Number(r.price) || 0 });
      }
    }
    let added = 0; let updated = 0;
    for (const c of by.values()) {
      const cur = campaigns.find((x) => x.name.trim().toLowerCase() === c.name.toLowerCase());
      const packages = [...(cur?.packages || [])];
      for (const p of c.pk.values()) {
        const i = packages.findIndex((x) => x.name.trim().toLowerCase() === p.name.toLowerCase());
        if (i >= 0) packages[i] = { ...packages[i], items: p.items.length ? p.items : packages[i].items || [] };
        else packages.push({ id: rid(), name: p.name, note: '', items: p.items });
      }
      const data = {
        packages, updatedAt: serverTimestamp(), updatedBy: email,
        ...(c.planDate ? { planDate: c.planDate } : {}), ...(c.note ? { note: c.note } : {}),
        ...(c.active ? { active: !/^(không|khong|no|0|false)$/i.test(String(c.active).trim()) } : {}),
      };
      if (cur) { await updateDoc(doc(db, 'giftCampaigns', cur.id), data); updated++; }
      else { await addDoc(collection(db, 'giftCampaigns'), { name: c.name, planDate: '', note: '', active: true, ...data, createdAt: serverTimestamp(), createdBy: email }); added++; }
    }
    return `Đã thêm ${added} dịp, cập nhật ${updated} dịp.${bad ? ` Bỏ qua ${bad} dòng thiếu tên dịp.` : ''}`;
  };

  return (
    <>
      <div className="filters">
        {editable ? <button className="btn primary" onClick={() => setEdit({ name: '', planDate: '', active: true, note: '', packages: [] })}>＋ Thêm dịp tặng quà</button>
          : <span className="small">Chỉ xem — phòng Giám đốc (quyền "Quản lý dịp & gói quà") được chỉnh sửa.</span>}
        <input placeholder="Tìm dịp, gói, món quà…" value={q} onChange={(e) => setQ(e.target.value)} />
        <CatalogExcel name="DipGoiQua" cols={XL_COLS} rows={xlRows} onImport={importXl} canImport={editable} />
      </div>
      {legacy.length > 0 && <div className="card" style={{ marginBottom: 12, borderLeft: '4px solid var(--amber)' }}>
        <b>Dịp sale nhập tay, chưa có trong danh mục</b>
        <div className="small">Bấm Sửa để đặt lại tên chuẩn và khai báo gói quà — tên mới tự cập nhật cho tất cả khách đã chọn dịp đó.</div>
        {legacy.map((n) => <div key={n} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
          <span style={{ flex: 1 }}>{n} · <span className="small">{gifts.filter((g) => g.campaign === n && g.status !== 'Hủy').length} khách</span></span>
          {editable && <button className="btn sm" onClick={() => setEdit({ name: n, legacyName: n, planDate: '', active: true, note: '', packages: [...new Set(gifts.filter((g) => g.campaign === n).map((g) => g.giftName).filter(Boolean))].map((x) => ({ id: rid(), name: x, items: [] })) })}>✏️ Sửa / đưa vào danh mục</button>}
        </div>)}
      </div>}
      {!sorted.length && <div className="card"><p className="small">Chưa có dịp tặng quà. {editable && 'Bấm "＋ Thêm dịp tặng quà" để tạo, VD: "Quà tặng khách Tết Âm lịch 2027".'}</p></div>}
      {sorted.map((c) => {
        const total = (c.packages || []).reduce((s, p) => s + count(c, p) * packageValue(p), 0);
        return (
          <div className="card" key={c.id} style={{ marginBottom: 12, opacity: c.active === false ? 0.6 : 1 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <b style={{ fontSize: 16 }}>{c.name}</b> {c.active === false && <span className="badge">Ngừng dùng</span>}
                <div className="small">{c.planDate ? `Hạn tặng: ${fmtDate(c.planDate)} · ` : ''}{count(c)} khách · Dự kiến chi: <b>{fmtNum(total, 0)} đ</b>{c.note ? ` · ${c.note}` : ''}</div>
              </div>
              {editable && <button className="btn sm" onClick={() => setEdit(JSON.parse(JSON.stringify(c)))}>✏️ Sửa</button>}
            </div>
            <div className="table-wrap" style={{ marginTop: 8 }}><table>
              <thead><tr><th>Gói quà</th><th>Gồm</th><th className="num">Giá trị/khách</th><th className="num">Số khách</th><th className="num">Thành tiền</th></tr></thead>
              <tbody>
                {(c.packages || []).map((p) => (
                  <tr key={p.id}><td><b>{p.name}</b></td><td>{packageText(p) || <span className="small">Chưa khai báo</span>}</td>
                    <td className="num">{fmtNum(packageValue(p), 0)}</td><td className="num">{count(c, p)}</td><td className="num">{fmtNum(count(c, p) * packageValue(p), 0)}</td></tr>
                ))}
                {!(c.packages || []).length && <tr><td colSpan={5} className="small">Chưa có gói quà</td></tr>}
              </tbody>
            </table></div>
          </div>
        );
      })}
      {edit && <CampaignModal initial={edit} onClose={() => setEdit(null)} gifts={gifts} campaigns={campaigns} />}
    </>
  );
}

function CampaignModal({ initial, onClose, gifts, campaigns }) {
  const { email } = useApp();
  const [f, setF] = useState(initial);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const oldName = initial.legacyName || (initial.id ? initial.name : '');
  const used = oldName ? gifts.filter((g) => g.campaign === oldName).length : 0;
  const setP = (i, patch) => setF({ ...f, packages: f.packages.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const setItem = (i, k, patch) => setP(i, { items: f.packages[i].items.map((it, j) => (j === k ? { ...it, ...patch } : it)) });
  const save = async (e) => {
    e.preventDefault();
    if (!f.name.trim()) return setErr('Nhập tên dịp tặng quà.');
    const newName = f.name.trim();
    const target = campaigns.find((c) => c.id !== initial.id && c.name.trim().toLowerCase() === newName.toLowerCase());
    if (target && !window.confirm(`Đã có dịp "${target.name}". Gộp ${used} khách của "${oldName || initial.name}" vào dịp đó? (Gói quà khai báo ở đây sẽ không lưu.)`)) return;
    if (oldName && newName !== oldName && used && !target && !window.confirm(`Đổi tên "${oldName}" → "${newName}" và cập nhật cho ${used} khách trong danh sách của sale?`)) return;
    setBusy(true);
    const data = {
      name: newName, planDate: f.planDate || '', active: f.active !== false, note: f.note || '',
      packages: f.packages.filter((p) => p.name.trim()).map((p) => ({ id: p.id || rid(), name: p.name.trim(), note: p.note || '',
        items: (p.items || []).filter((it) => String(it.name || '').trim()).map((it) => ({ name: it.name.trim(), qty: Number(it.qty) || 0, unit: it.unit || '', price: Number(it.price) || 0 })) })),
      updatedAt: serverTimestamp(), updatedBy: email,
    };
    try {
      if (target || (oldName && newName !== oldName) || initial.legacyName) {
        const { name, ...extra } = data;
        await renameCampaign({ campaign: initial.id ? initial : null, oldName, newName: name, email, extra, target });
      } else if (initial.id) await updateDoc(doc(db, 'giftCampaigns', initial.id), data);
      else await addDoc(collection(db, 'giftCampaigns'), { ...data, createdAt: serverTimestamp(), createdBy: email });
      // Đổi tên gói quà → cập nhật cho khách đã chọn gói đó
      if (!target) for (const p of data.packages) {
        const old = (initial.packages || []).find((x) => x.id === p.id);
        if (old && old.name && old.name !== p.name) await renamePackage({ campaignName: newName, oldName: old.name, newName: p.name, email });
      }
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  const del = async () => {
    if (used) return setErr(`Đã có ${used} khách dùng dịp này — hãy bỏ chọn "Đang dùng" thay vì xóa.`);
    if (!confirmDelete(`Xóa dịp "${initial.name}"?`)) return;
    await deleteDoc(doc(db, 'giftCampaigns', initial.id)); onClose();
  };
  return (
    <Modal title={initial.id ? 'Sửa dịp tặng quà' : 'Thêm dịp tặng quà'} onClose={onClose} wide>
      <form onSubmit={save}>
        <div className="form-grid">
          <Field label="Tên dịp" required full><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="VD: Quà tặng khách Tết Âm lịch 2027" /></Field>
          <Field label="Hạn tặng (mặc định)"><input type="date" value={f.planDate || ''} onChange={(e) => setF({ ...f, planDate: e.target.value })} /></Field>
          <Field label="Trạng thái"><label><input type="checkbox" checked={f.active !== false} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Đang dùng (sale chọn được)</label></Field>
          <Field label="Ghi chú" full><input value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        <h3 style={{ margin: '14px 0 6px' }}>Gói quà</h3>
        {f.packages.map((p, i) => (
          <div key={p.id || i} className="card" style={{ marginBottom: 10, padding: 10 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input style={{ flex: 1 }} value={p.name} onChange={(e) => setP(i, { name: e.target.value })} placeholder="Tên gói, VD: Giỏ quà A – khách lớn" />
              <b className="small">{fmtNum(packageValue(p), 0)} đ/khách</b>
              <button type="button" className="btn sm danger" title="Xóa gói" onClick={() => setF({ ...f, packages: f.packages.filter((_, j) => j !== i) })}>✕</button>
            </div>
            <div className="table-wrap" style={{ marginTop: 6 }}><table>
              <thead><tr><th>Món quà</th><th className="num">SL</th><th>ĐVT</th><th className="num">Đơn giá</th><th className="num">Thành tiền</th><th /></tr></thead>
              <tbody>
                {(p.items || []).map((it, k) => (
                  <tr key={k}>
                    <td><input value={it.name} onChange={(e) => setItem(i, k, { name: e.target.value })} placeholder="VD: Rượu vang" /></td>
                    <td><NumInput style={{ width: 70 }} value={it.qty} onChange={(e) => setItem(i, k, { qty: e.target.value })} /></td>
                    <td><input style={{ width: 70 }} value={it.unit || ''} onChange={(e) => setItem(i, k, { unit: e.target.value })} placeholder="chai" /></td>
                    <td><NumInput style={{ width: 110 }} value={it.price} onChange={(e) => setItem(i, k, { price: e.target.value })} /></td>
                    <td className="num">{fmtNum((Number(it.qty) || 0) * (Number(it.price) || 0), 0)}</td>
                    <td><button type="button" className="btn sm" onClick={() => setP(i, { items: p.items.filter((_, j) => j !== k) })}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <button type="button" className="btn sm" onClick={() => setP(i, { items: [...(p.items || []), { name: '', qty: 1, unit: '', price: 0 }] })}>＋ Thêm món</button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setF({ ...f, packages: [...f.packages, { id: rid(), name: '', items: [{ name: '', qty: 1, unit: '', price: 0 }] }] })}>＋ Thêm gói quà</button>
        {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}
        <div className="form-actions" style={{ marginTop: 12 }}>
          {initial.id && <button type="button" className="btn danger" onClick={del}>Xóa</button>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button className="btn primary" disabled={busy}>Lưu</button>
        </div>
      </form>
    </Modal>
  );
}
