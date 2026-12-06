import { useMemo, useState } from 'react';
import { collection, doc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useCollection } from '../lib/hooks';
import { fmtInt, fmtNum } from '../lib/utils';
import { WithAdd } from './FormTools';
import Select from './Select';
import { ErrorBox } from './ui';

// ============================================================================
// Bốc xếp của phiếu nhập / xuất: Đơn vị bốc xếp, ĐVT, Số lượng, Đơn giá, Thành tiền.
// Lưu ở phiếu: handling = [{ unit, unitName, uom, qty, price, amount, note }]. Không ảnh hưởng tồn kho.
// Số lượng tự lấy theo phiếu (tổng kg → tấn / kg, số bao, số pallet) cho tới khi người dùng gõ số khác;
// Thành tiền = Số lượng × Đơn giá cho tới khi người dùng gõ số khác.
// Phiếu gộp (1 xe nhiều đơn): bốc xếp ghi ở phiếu con đầu tiên để bảng kê không cộng trùng.
// ============================================================================

export const HANDLING_UOMS = ['Tấn', 'Kg', 'Bao', 'Pallet', 'Chuyến', 'Container'];
const n = (v) => {
  if (v === '' || v == null) return 0;
  const x = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(x) ? x : 0;
};
const r3 = (x) => Math.round(x * 1000) / 1000;

// Tổng của phiếu theo đơn vị tính (dòng xuất lưu số dương, điều chỉnh có thể âm → lấy trị tuyệt đối)
export function slipQty(lines = [], uom = 'Tấn') {
  const sum = (k) => lines.reduce((s, l) => s + Math.abs(n(l[k])), 0);
  switch (uom) {
    case 'Kg': return r3(sum('kg'));
    case 'Bao': return r3(sum('bags'));
    case 'Pallet': return r3(sum('pallets'));
    case 'Chuyến': case 'Container': return 1;
    default: return r3(sum('kg') / 1000);
  }
}

export const newHandlingRow = (h) => ({ unit: h?.code || '', unitName: h?.name || '', uom: h?.uom || 'Tấn', qty: '', price: h?.price ?? '', amount: '', note: '', qtyAuto: true, amtAuto: true });

// Số lượng, thành tiền thực tế của 1 dòng (tính lại theo phiếu khi còn tự động)
export function resolveRow(r, lines) {
  const qty = r.qtyAuto !== false ? slipQty(lines, r.uom) : n(r.qty);
  const amount = r.amtAuto !== false ? Math.round(qty * n(r.price)) : n(r.amount);
  return { ...r, qty, price: n(r.price), amount };
}

// Dòng lưu vào phiếu (bỏ dòng trống)
export function cleanHandling(rows = [], lines = []) {
  return rows.map((r) => resolveRow(r, lines))
    .filter((r) => r.unit || r.amount)
    .map((r) => ({ unit: String(r.unit || '').trim(), unitName: String(r.unitName || '').trim(), uom: r.uom || 'Tấn', qty: r.qty, price: r.price, amount: r.amount,
      note: String(r.note || '').trim(), ...(r.qtyAuto === false ? { qtyManual: true } : {}), ...(r.amtAuto === false ? { amountManual: true } : {}) }));
}
// Dòng đã lưu → dòng sửa (giữ số đã gõ tay)
export const editRows = (saved = []) => saved.map((r) => ({ ...r, qtyAuto: !r.qtyManual, amtAuto: !r.amountManual }));

export const handlingTotal = (rows = []) => rows.reduce((s, r) => s + n(r.amount), 0);
export function handlingSummary(rows = [], lines = []) {
  const list = cleanHandling(rows, lines);
  if (!list.length) return '';
  return `${list.map((r) => r.unit || r.unitName).join(', ')} · ${fmtInt(handlingTotal(list))} đ`;
}

function NumIn({ value, onChange, placeholder, auto, title }) {
  return <input inputMode="decimal" className={'num' + (auto ? ' auto-val' : '')} value={value} placeholder={placeholder} title={title}
    onChange={(e) => onChange(e.target.value.replace(/[^\d.,-]/g, ''))} style={{ textAlign: 'right' }} />;
}

// Bảng nhập bốc xếp (dùng ở phiếu nhập, phiếu xuất và chi tiết phiếu)
export function HandlingEditor({ value = [], onChange, lines = [], warehouse = '' }) {
  const handlers = useCollection('handlers').rows;
  const opts = useMemo(() => handlers.filter((h) => h.active !== false && (!h.warehouse || !warehouse || h.warehouse === warehouse))
    .sort((a, b) => String(a.code).localeCompare(String(b.code))), [handlers, warehouse]);
  const rows = value.length ? value : [newHandlingRow()];
  const setRow = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const pick = (i, code, rec) => {
    const h = rec || handlers.find((x) => x.code === code);
    const cur = rows[i];
    setRow(i, { unit: code, unitName: h?.name || (code ? cur.unitName : ''),
      // Chọn đơn vị: lấy ĐVT, đơn giá mặc định của đơn vị đó (giá đã gõ tay vẫn giữ nếu đơn vị chưa có giá)
      ...(h?.uom ? { uom: h.uom } : {}), ...(h && h.price != null && h.price !== '' ? { price: h.price } : {}) });
  };
  const resolved = rows.map((r) => resolveRow(r, lines));
  const total = handlingTotal(resolved);
  return (
    <div className="handling-box">
      <div className="table-wrap">
        <table className="handling-table">
          <thead><tr><th>Đơn vị bốc xếp</th><th>ĐVT</th><th className="num">Số lượng</th><th className="num">Đơn giá (đ)</th><th className="num">Thành tiền (đ)</th><th>Ghi chú</th><th></th></tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const x = resolved[i];
              return (
                <tr key={i}>
                  <td style={{ minWidth: 240 }}>
                    <WithAdd cat="handlers" value={r.unit} preset={warehouse ? { warehouse } : undefined} onAdded={(id, rec) => pick(i, rec?.code || id, rec)}>
                      <Select searchable value={r.unit} onChange={(e) => pick(i, e.target.value)}>
                        <option value="">-- Chọn đơn vị bốc xếp --</option>
                        {opts.map((h) => <option key={h.code} value={h.code} data-search={[h.name, h.contact, h.phone].join(' ')}>{h.code} – {h.name}</option>)}
                        {r.unit && !opts.some((h) => h.code === r.unit) && <option value={r.unit}>{r.unit} – {r.unitName}</option>}
                      </Select>
                    </WithAdd>
                  </td>
                  <td style={{ width: 110 }}>
                    <Select value={r.uom} onChange={(e) => setRow(i, { uom: e.target.value })}>
                      {HANDLING_UOMS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </Select>
                  </td>
                  <td style={{ width: 150 }}>
                    <div className="cell-add">
                      <NumIn value={r.qtyAuto !== false ? fmtNum(x.qty) : r.qty} auto={r.qtyAuto !== false} title={r.qtyAuto !== false ? 'Tự lấy theo phiếu: gõ số khác để sửa' : ''}
                        onChange={(v) => setRow(i, { qty: v, qtyAuto: false })} />
                      {r.qtyAuto === false && <button type="button" className="btn ghost sm" title={`Lấy lại theo phiếu (${fmtNum(slipQty(lines, r.uom))} ${r.uom})`} onClick={() => setRow(i, { qtyAuto: true, qty: '' })}>↻</button>}
                    </div>
                  </td>
                  <td style={{ width: 140 }}><NumIn value={r.price} onChange={(v) => setRow(i, { price: v })} placeholder="0" /></td>
                  <td style={{ width: 160 }}>
                    <div className="cell-add">
                      <NumIn value={r.amtAuto !== false ? fmtInt(x.amount) : r.amount} auto={r.amtAuto !== false} title={r.amtAuto !== false ? 'Tự tính = Số lượng × Đơn giá: gõ số khác để sửa' : ''}
                        onChange={(v) => setRow(i, { amount: v, amtAuto: false })} />
                      {r.amtAuto === false && <button type="button" className="btn ghost sm" title="Tính lại = Số lượng × Đơn giá" onClick={() => setRow(i, { amtAuto: true, amount: '' })}>↻</button>}
                    </div>
                  </td>
                  <td><input value={r.note || ''} onChange={(e) => setRow(i, { note: e.target.value })} placeholder="VD: bốc xếp xuống cont" /></td>
                  <td style={{ width: 36 }}>{(rows.length > 1 || r.unit) && <button type="button" className="btn ghost sm" title="Bỏ dòng bốc xếp này" onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [newHandlingRow()])}>✕</button>}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot><tr><td colSpan={4}><button type="button" className="btn sm" onClick={() => onChange([...rows, newHandlingRow()])}>＋ Thêm đơn vị bốc xếp</button></td>
            <td className="num"><b>{fmtInt(total)}</b></td><td colSpan={2} className="small">Tổng tiền bốc xếp</td></tr></tfoot>
        </table>
      </div>
      <p className="small" style={{ margin: '4px 0 0' }}>Số lượng tự lấy theo phiếu ({fmtNum(slipQty(lines, 'Tấn'))} tấn · {fmtNum(slipQty(lines, 'Bao'))} bao · {fmtNum(slipQty(lines, 'Pallet'))} pallet), gõ số khác để sửa. Không bắt buộc, bổ sung sau ở Phiếu kho → mở phiếu được.</p>
    </div>
  );
}

// Ai được sửa bốc xếp của phiếu: thủ kho của kho đó, kế toán, quản trị (phiếu chưa hủy)
export const canEditHandling = (m, { hasRole, inMyWarehouses }) => m.status !== 'cancelled' && ((hasRole('thu_kho') && inMyWarehouses(m.warehouse)) || hasRole('ke_toan'));

// Nhập / sửa đơn giá cho nhiều dòng bốc xếp của 1 phiếu (bảng kê bốc xếp).
// changes = { [chỉ số dòng]: { price, qty?, amount? } }; Thành tiền tự tính lại = Số lượng × Đơn giá trừ khi gõ tay.
export async function saveHandlingChanges(m, changes, { email, name }) {
  const at = new Date().toISOString();
  const notes = [];
  const handling = (m.handling || []).map((h, j) => {
    const c = changes[j];
    if (!c) return h;
    const x = { ...h };
    if (c.qty != null) { x.qty = r3(n(c.qty)); x.qtyManual = true; }
    if (c.price != null) x.price = n(c.price);
    if (c.amount != null && c.amount !== '') { x.amount = Math.round(n(c.amount)); x.amountManual = true; }
    else if (!x.amountManual || c.recalc) { x.amount = Math.round(n(x.qty) * n(x.price)); delete x.amountManual; }
    notes.push(`${x.unit} ${fmtNum(x.qty)} ${x.uom} × ${fmtInt(x.price)} = ${fmtInt(x.amount)} đ`);
    return x;
  });
  if (!notes.length) return;
  await updateDoc(doc(db, 'movements', m.id), { handling, updatedAt: at, updatedBy: email,
    history: [...(m.history || []), { at, by: email, byName: name, action: `Nhập giá bốc xếp (bảng kê): ${notes.join('; ')}` }] });
}

// Bốc xếp ở chi tiết phiếu: xem, bổ sung / sửa sau khi lập (thủ kho của kho đó, kế toán, quản trị)
// autoEdit: mở sẵn chế độ sửa (dùng ở bảng kê bốc xếp), onDone: gọi sau khi lưu / thôi
export function HandlingView({ m, autoEdit = false, onDone }) {
  const { hasRole, inMyWarehouses, email, name } = useApp();
  const saved = m.handling || [];
  const [edit, setEdit] = useState(autoEdit);
  const [rows, setRows] = useState(() => (autoEdit ? (saved.length ? editRows(saved) : [newHandlingRow()]) : []));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const can = canEditHandling(m, { hasRole, inMyWarehouses });
  const start = () => { setRows(saved.length ? editRows(saved) : [newHandlingRow()]); setErr(''); setEdit(true); };
  const save = async () => {
    setErr(''); setBusy(true);
    const at = new Date().toISOString();
    try {
      const handling = cleanHandling(rows, m.lines);
      // Phiếu gộp: ghi ở phiếu đang mở, bỏ ở các phiếu con khác để bảng kê không cộng trùng
      if (m.groupId && handling.length) {
        const g = await getDocs(query(collection(db, 'movements'), where('groupId', '==', m.groupId))).catch(() => null);
        for (const d of g?.docs || []) {
          const x = d.data();
          if (x.id !== m.id && x.handling?.length && x.status !== 'cancelled') {
            await updateDoc(doc(db, 'movements', x.id), { handling: [], updatedAt: at, updatedBy: email,
              history: [...(x.history || []), { at, by: email, byName: name, action: `Chuyển bốc xếp sang phiếu ${m.id} (cùng phiếu gộp ${m.groupId})` }] });
          }
        }
      }
      await updateDoc(doc(db, 'movements', m.id), { handling, updatedAt: at, updatedBy: email,
        history: [...(m.history || []), { at, by: email, byName: name, action: handling.length ? `Cập nhật bốc xếp: ${handling.map((r) => `${r.unit} ${fmtNum(r.qty)} ${r.uom} × ${fmtInt(r.price)} = ${fmtInt(r.amount)} đ`).join('; ')}` : 'Bỏ bốc xếp' }] });
      setEdit(false);
      onDone?.();
    } catch (e) { setErr(e.code === 'permission-denied' ? 'Bạn không có quyền sửa bốc xếp của phiếu này (thủ kho của kho, kế toán, quản trị). Nếu vừa cập nhật phần mềm: quản trị dán lại Firestore rules.' : e.message); }
    setBusy(false);
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="section-head"><span className="grow">🏗️ Bốc xếp</span>
        {can && !edit && <button type="button" className="btn sm" onClick={start}>{saved.length ? '✏️ Sửa' : '+ Chỉ định'} bốc xếp</button>}</div>
      {!edit ? (
        saved.length ? (
          <table className="handling-table">
            <thead><tr><th>Đơn vị bốc xếp</th><th>ĐVT</th><th className="num">Số lượng</th><th className="num">Đơn giá (đ)</th><th className="num">Thành tiền (đ)</th><th>Ghi chú</th></tr></thead>
            <tbody>{saved.map((r, i) => <tr key={i}><td>{r.unit} – {r.unitName}</td><td>{r.uom}</td><td className="num">{fmtNum(r.qty)}</td><td className="num">{fmtInt(r.price)}</td><td className="num">{fmtInt(r.amount)}</td><td>{r.note}</td></tr>)}</tbody>
            {saved.length > 1 && <tfoot><tr><td colSpan={4}>Cộng</td><td className="num">{fmtInt(handlingTotal(saved))}</td><td /></tr></tfoot>}
          </table>
        ) : <p className="small" style={{ margin: 0 }}>Chưa chỉ định đơn vị bốc xếp.</p>
      ) : (
        <>
          <HandlingEditor value={rows} onChange={setRows} lines={m.lines} warehouse={m.warehouse} />
          <ErrorBox error={err} />
          <div className="form-actions"><button type="button" className="btn" onClick={() => { setEdit(false); onDone?.(); }}>Thôi</button><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu bốc xếp'}</button></div>
        </>
      )}
    </div>
  );
}
