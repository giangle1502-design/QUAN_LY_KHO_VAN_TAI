import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { lineKey, noLocGroup, runPortFlow, savePortPlan } from '../../lib/portFlow';
import { locWh, whsForCo } from '../../lib/whGroups';
import { WithAdd } from '../../components/FormTools';
import Select from '../../components/Select';
import { ErrorBox } from '../../components/ui';

// Luồng PO lập từ file MUA (LE 07/12/2026): PO nhập Kho chung → STO về Kho Đức Hòa.
// Hiện trạng thái trên chi tiết PO; thiếu kho chung / vị trí / kho Đức Hòa thì cho chọn (có + thêm mới) rồi ▶ Chạy tiếp.
export function PortFlowBadge({ o }) {
  const pf = o.portFlow;
  if (!pf || o.type !== 'PO' || o.status === 'cancelled') return null;
  if (pf.keep) return <span className="badge" title={pf.keepNote || 'Đã nhập Đức Hòa trước khi đổi luồng: giữ nguyên'} style={{ marginLeft: 4 }}>luồng cũ</span>;
  if (pf.state === 'done') return <span className="badge green" title={`Đã nhập ${pf.groupName || 'kho chung'}, STO ${(pf.stos || []).join(', ')} về Kho Đức Hòa`} style={{ marginLeft: 4 }}>→ {(pf.stos || []).join(', ') || 'STO'}</span>;
  return <span className="badge amber" title={(pf.warn || []).join('\n') || 'Chưa nhập kho chung / lập STO'} style={{ marginLeft: 4 }}>⚠ {pf.warn?.length ? 'thiếu kho / vị trí' : 'chưa chạy luồng'}</span>;
}

export default function PortFlowBox({ o }) {
  const { email, name, isAdmin } = useApp();
  const whC = useCollection('warehouses'); const lcC = useCollection('locations');
  const pf = o.portFlow;
  const [edit, setEdit] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  if (!pf || o.type !== 'PO' || o.status === 'cancelled') return null;
  if (pf.keep) return <div className="warn-box" style={{ background: '#f6f6f6' }}>ℹ PO lập theo luồng cũ (nhập thẳng Kho Đức Hòa). {pf.keepNote}</div>;
  const L = pf.lines || {};
  const warehouses = whC.rows.filter((w) => w.active !== false).map((w) => ({ ...w, code: w.code || w._id }));
  const locsOf = (wh) => (wh ? lcC.rows.filter((l) => l.warehouse === locWh(wh) || l.warehouse === wh) : []);
  const done = pf.state === 'done';
  const cur = (no) => ({ ...(L[lineKey(no)] || {}), ...(edit[no] || {}) });
  const setE = (no, patch) => setEdit((e) => ({ ...e, [no]: { ...(e[no] || {}), ...patch } }));
  const run = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const lines = {};
      for (const l of o.lines || []) {
        const c = cur(l.no);
        if (c.px) continue;
        const auto = !!c.wh && noLocGroup(locsOf(c.wh), locWh(c.wh));
        lines[lineKey(l.no)] = { wh: c.wh || '', loc: auto ? locWh(c.wh) : c.loc || '', autoLoc: auto, to: c.to || '' };
      }
      await savePortPlan(o.id, { lines, warn: [] }, { email, name });
      const f = await runPortFlow(o.id, { email, name });
      setEdit({});
      setMsg(`Xong: ${[f.pn.length && `phiếu nhập ${f.pn.join(', ')}`, f.sto.length && `STO ${f.sto.join(', ')}`, f.px.length && `phiếu xuất ${f.px.join(', ')}`].filter(Boolean).join(' · ') || 'không còn bước nào'}. Hàng ở IB chờ nhập của Kho Đức Hòa.`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <div className="warn-box" style={done ? { background: '#f1faf3', borderColor: '#9fd3ac' } : undefined}>
      <b>{done ? '✅' : '⚠'} Luồng hàng mua: {pf.pickup ? `điểm lấy cont ${pf.pickup} → ` : ''}{pf.groupName || 'kho chung'} → STO về Kho Đức Hòa</b>
      {done && <div className="small">Đã ghi nhập kho chung và xuất theo STO {(pf.stos || []).join(', ')}: hàng ở danh sách IB chờ nhập của Kho Đức Hòa.</div>}
      {!done && pf.warn?.length > 0 && <ul className="small" style={{ margin: '4px 0', paddingLeft: 18 }}>{pf.warn.map((w) => <li key={w}>{w}</li>)}</ul>}
      {!done && <div className="small">Chọn / thêm kho chung, vị trí (bấm + để thêm mới) rồi bấm <b>▶ Chạy tiếp</b>: hệ thống ghi nhập kho chung, lập STO về Đức Hòa và xuất STO.</div>}
      {pf.carrierName || pf.carrier ? <div className="small">Đơn vị vận tải STO: {pf.carrierName || pf.carrier}</div> : pf.carrierRead ? <div className="small">Nhà vận chuyển trong file: {pf.carrierRead} (chưa khớp đơn vị vận tải)</div> : null}
      {!done && isAdmin && (
        <div className="table-wrap" style={{ marginTop: 6 }}>
          <table>
            <thead><tr><th>#</th><th>Mã hàng</th><th>Số cont</th><th>Kho nhập (kho chung)</th><th>Vị trí</th><th>STO về kho</th><th>Đã làm</th></tr></thead>
            <tbody>{(o.lines || []).map((l) => {
              const c = cur(l.no);
              const locs = locsOf(c.wh);
              const steps = [c.pn && `nhập ${c.pn}`, c.sto && `STO ${c.sto}`, c.px && `xuất ${c.px}`].filter(Boolean).join(' · ');
              return (
                <tr key={l.no}>
                  <td>{l.no}</td><td className="mono">{l.item}</td><td className="mono">{l.contNo}</td>
                  <td style={{ minWidth: 170 }}>
                    {c.pn ? c.wh : (
                      <WithAdd cat="warehouses" preset={o.company ? { company: o.company } : undefined} onAdded={(id) => setE(l.no, { wh: id, loc: '' })}>
                        <Select value={c.wh || ''} onChange={(e) => setE(l.no, { wh: e.target.value, loc: '' })} searchable>
                          <option value="">-- Chọn kho --</option>{whsForCo(warehouses, o.company, c.wh).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
                        </Select>
                      </WithAdd>
                    )}
                  </td>
                  <td style={{ minWidth: 170 }}>
                    {c.pn ? c.loc : c.wh && noLocGroup(locs, locWh(c.wh)) ? <span className="small">Không quản lý vị trí</span> : (
                      <WithAdd cat="locations" preset={{ warehouse: locWh(c.wh), code: c.want || '' }} onAdded={(id, rec) => setE(l.no, { loc: rec?.code || String(id).split('__').pop() })}>
                        <Select value={locs.some((x) => x.code === c.loc) ? c.loc : ''} onChange={(e) => setE(l.no, { loc: e.target.value })} searchable disabled={!c.wh}>
                          <option value="">{c.want ? `-- ${c.want} (chưa có) --` : '-- Chọn vị trí --'}</option>
                          {locs.map((x) => <option key={x._id} value={x.code}>{x.code}</option>)}
                        </Select>
                      </WithAdd>
                    )}
                  </td>
                  <td>{c.sto ? c.to : (
                    <Select value={c.to || ''} onChange={(e) => setE(l.no, { to: e.target.value })} style={{ width: 120 }}>
                      <option value="">--</option>{whsForCo(warehouses, o.company, c.to).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
                    </Select>
                  )}</td>
                  <td className="small">{steps || '–'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {!done && isAdmin && <div className="form-actions" style={{ justifyContent: 'flex-start' }}><button type="button" className="btn primary" disabled={busy} onClick={run}>{busy ? 'Đang chạy…' : '▶ Chạy tiếp'}</button></div>}
      {msg && <div className="ok-box">✅ {msg}</div>}
      <ErrorBox error={err} />
    </div>
  );
}
