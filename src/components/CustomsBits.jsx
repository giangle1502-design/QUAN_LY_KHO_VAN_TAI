import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { updateRows } from '../lib/allocations';
import { useCollection } from '../lib/hooks';
import { CUSTOMS_LANES, CUSTOMS_ST, contGroups, contText, customsAgents, dataUrlFile, failCont, fileUrl, invOfCompany, readAttach, saveCustomsFee, saveEir, saveEirBulk, sendToCustoms } from '../lib/customs';
import { whLabel } from '../lib/whGroups';
import { fmtDate, fmtNum } from '../lib/utils';
import { ErrorBox, Modal } from './ui';
import { WithAdd } from './FormTools';
import Select from './Select';
import { emptyReturnOptions } from './emptyReturnOptions';
import NumInput from './NumInput';

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const whName = (c) => whLabel(c) || c;

// Đơn vị xuất hóa đơn hạ rỗng (LE 20/12/2026): chọn từ danh mục Công ty / Khách hàng / NCC (tự điền Tên + MST) hoặc gõ tay.
// Hiện trong 📋 Copy thông tin cont để vận tải tải hóa đơn hạ rỗng đúng công ty.
export function InvoiceCoFields({ value, onChange, autoHint }) {
  const companies = useCollection('companies').rows;
  const soldto = useCollection('soldto').rows;
  const suppliers = useCollection('suppliers').rows;
  const opts = useMemo(() => {
    const m = new Map();
    const add = (pre, r) => { if (r.code && !m.has(`${pre}:${r.code}`)) m.set(`${pre}:${r.code}`, { key: `${pre}:${r.code}`, code: r.code, name: r.name || r.code, tax: r.taxCode || '', grp: pre }); };
    companies.filter((c) => c.active !== false).forEach((r) => add('CT', r));
    soldto.filter((c) => c.active !== false).forEach((r) => add('KH', r));
    suppliers.filter((c) => c.active !== false).forEach((r) => add('NCC', r));
    return [...m.values()];
  }, [companies, soldto, suppliers]);
  const v = value || {};
  const sel = opts.find((o) => o.code === v.invCode && o.name === v.invName)?.key || '';
  const GRP = { CT: 'Công ty', KH: 'Khách hàng', NCC: 'NCC' };
  return (
    <>
      <label className="field"><span>Đơn vị xuất hóa đơn hạ rỗng</span>
        <WithAdd cat="companies" onAdded={(id, rec) => onChange({ invCode: rec?.code || id, invName: rec?.name || id, invTax: rec?.taxCode || '' })}>
          <Select value={sel} onChange={(e) => { const o = opts.find((x) => x.key === e.target.value); onChange(o ? { invCode: o.code, invName: o.name, invTax: o.tax } : { invCode: '', invName: '', invTax: '' }); }}>
            <option value="">{autoHint || '-- Chọn công ty --'}</option>
            {opts.map((o) => <option key={o.key} value={o.key} data-search={`${o.code} ${o.name} ${o.tax}`}>{GRP[o.grp]} · {o.code} – {o.name}{o.tax ? ` · MST ${o.tax}` : ''}</option>)}
          </Select></WithAdd></label>
      <label className="field"><span>Tên công ty xuất HĐ hạ rỗng</span><input value={v.invName || ''} onChange={(e) => onChange({ ...v, invName: e.target.value })} placeholder="VD: CÔNG TY TNHH VIỆT AN PHA" /></label>
      <label className="field"><span>MST xuất HĐ hạ rỗng</span><input value={v.invTax || ''} onChange={(e) => onChange({ ...v, invTax: e.target.value })} /></label>
    </>
  );
}

export function CustomsBadge({ st, title }) {
  const m = CUSTOMS_ST[st];
  return m ? <span className={'badge ' + m.tone} title={title}>🛃 {m.label}</span> : null;
}

// Tải file PDF lệnh hạ rỗng về máy (máy tính: kéo file vào Zalo PC gửi tài xế)
async function downloadFile(c, f) {
  const url = await fileUrl(f.id);
  if (!url) throw new Error('File không còn.');
  const u = URL.createObjectURL(dataUrlFile(url, f.name));
  const a = document.createElement('a'); a.href = u; a.download = f.name || `lenh-ha-rong-${c.contNo}.pdf`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
}
// Điện thoại / máy tính bảng: bảng chia sẻ có Zalo. Máy tính (Windows) bảng chia sẻ không có Zalo → copy chữ + tải PDF
const isPhone = () => typeof window !== 'undefined' && (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || window.matchMedia?.('(pointer: coarse)').matches);

// Nút "📋 Copy thông tin cont" (+ "📤 Gửi tài xế" trên điện thoại: chữ + file phiếu hạ rỗng qua Zalo)
export function ContShare({ c, plate, carrier, small = true }) {
  const [msg, setMsg] = useState('');
  const companies = useCollection('companies').rows;
  // Cont gửi trước khi có ô "Đơn vị xuất HĐ hạ rỗng" (hoặc thiếu MST) → lấy theo pháp nhân của cont trong danh mục Công ty
  const text = () => {
    const def = invOfCompany(c.invCode || c.company, companies);
    const inv = c.invName ? { invName: c.invName, invTax: c.invTax || (def.invName === c.invName ? def.invTax : '') } : def;
    return contText({ ...c, ...inv }, { plate, carrier, whName });
  };
  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const copy = async () => {
    const t = text();
    try { await navigator.clipboard.writeText(t); flash('✓ Đã copy, dán vào Zalo gửi tài xế'); }
    catch {
      const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); flash('✓ Đã copy'); } catch { window.prompt('Copy nội dung này:', t); }
      ta.remove();
    }
  };
  const canShare = typeof navigator !== 'undefined' && !!navigator.share && isPhone();
  const hasPdf = (c.files || []).length > 0;
  // Máy tính: 1 lần bấm = copy chữ + tải PDF về máy, rồi dán chữ và kéo file vào Zalo PC
  const copyAndSave = async () => {
    await copy();
    try { for (const f of c.files || []) await downloadFile(c, f); flash('✓ Đã copy chữ và tải PDF: dán chữ vào Zalo, kéo file PDF vừa tải vào khung chat'); }
    catch (e) { flash(`Không tải được PDF: ${e.message}`); }
  };
  const share = async () => {
    try {
      const files = [];
      for (const f of c.files || []) { const url = await fileUrl(f.id); if (url) files.push(dataUrlFile(url, f.name || `lenh-ha-rong-${c.contNo}.pdf`)); }
      const data = { title: `Cont ${c.contNo}`, text: text() };
      if (files.length && navigator.canShare?.({ files })) data.files = files;
      await navigator.share(data);
    } catch (e) { if (e?.name !== 'AbortError') flash(`Không gửi được: ${e.message}`); }
  };
  const sz = small ? ' sm' : '';
  return (
    <span className="cont-share">
      <button type="button" className={'btn' + sz} onClick={copy} title={text()}>📋 Copy thông tin cont</button>
      {!canShare && hasPdf && <button type="button" className={'btn primary' + sz} onClick={copyAndSave} title="Copy chữ + tải file PDF lệnh hạ rỗng về máy để gửi qua Zalo PC">📋 Copy + ⬇ tải PDF</button>}
      {canShare && <button type="button" className={'btn' + sz} onClick={share} title="Điện thoại: gửi qua Zalo chữ + file PDF lệnh hạ rỗng trong 1 lần">📤 Gửi tài xế (kèm PDF)</button>}
      <FileLinks c={c} small />
      {!hasPdf && <span className="small" style={{ color: 'var(--amber)' }}>chưa có PDF lệnh hạ rỗng</span>}
      {msg && <span className="small" style={{ color: 'var(--green)' }}> {msg}</span>}
    </span>
  );
}

// Mở file đính kèm (phiếu hạ rỗng)
export function FileLinks({ c, small }) {
  const [err, setErr] = useState('');
  const open = async (f) => {
    setErr('');
    const w = window.open('', '_blank');
    try {
      const url = await fileUrl(f.id);
      if (!url) throw new Error('File không còn.');
      const blob = dataUrlFile(url, f.name);
      const u = URL.createObjectURL(blob);
      if (w) w.location.href = u; else window.location.href = u;
    } catch (e) { if (w) w.close(); setErr(e.message); }
  };
  if (!(c.files || []).length) return null;
  const save = async (f) => { setErr(''); try { await downloadFile(c, f); } catch (e) { setErr(e.message); } };
  const nm = (i) => `Lệnh hạ rỗng${c.files.length > 1 ? ` ${i + 1}` : ''}`;
  return <>{c.files.map((f, i) => <span key={f.id} className="cont-share">
    <button type="button" className={'btn ghost' + (small ? ' sm' : '')} title={`Xem ${f.name}`} onClick={() => open(f)}>📎 Xem {nm(i)}</button>
    <button type="button" className={'btn ghost' + (small ? ' sm' : '')} title={`Tải ${f.name} về máy để kéo vào Zalo gửi tài xế`} onClick={() => save(f)}>⬇ Tải PDF</button>
  </span>)}{err && <span className="small req"> {err}</span>}</>;
}

// Thông tin EIR gọn trên chuyến / dòng kế hoạch
export function CustomsInfo({ list, plate, carrier }) {
  if (!list.length) return null;
  return (
    <div className="customs-info">
      {list.map((c) => (
        <div key={c.id}>
          <CustomsBadge st={c.status} />{' '}
          {c.status === 'done' ? <>Cont <b className="mono cont-no">{c.contNo}</b> · EIR <b className="mono">{c.eir}</b>{c.emptyReturn ? <> · Nơi hạ rỗng: {c.emptyReturn}</> : null}{c.emptyDeadline ? ` (hạn ${fmtDate(c.emptyDeadline)})` : ''}
            {c.contNoSent && c.contNoSent !== c.contNo ? <span className="small" style={{ color: 'var(--amber)' }}> (đổi từ {c.contNoSent})</span> : null}
            <div style={{ marginTop: 4 }}><ContShare c={c} plate={plate} carrier={carrier} /></div></>
            : c.status === 'failed' ? <span className="small">{c.failReason}</span> : <span className="small">đơn vị khai HQ {c.agent} đang lấy EIR</span>}
        </div>
      ))}
    </div>
  );
}

// Kế hoạch phân bổ → tick cont gửi đơn vị khai HQ (chỉ cont lấy ở kho Cảng)
export function SendCustomsModal({ rows, posMap, user, onClose }) {
  const carriers = useCollection('carriers').rows;
  const companies = useCollection('companies').rows;
  const [flow, setFlow] = useState('agent');
  const [inv, setInv] = useState({ invCode: '', invName: '', invTax: '' });
  const [selfList, setSelfList] = useState(null);
  const agents = customsAgents(carriers);
  const groups = useMemo(() => contGroups(rows), [rows]);
  const [on, setOn] = useState(() => Object.fromEntries(groups.map((g) => [g.key, true])));
  const def = agents.find((a) => groups.some((g) => g.rows.some((r) => r.carrier === a.code))) || (agents.length === 1 ? agents[0] : null);
  const [agent, setAgent] = useState(def?.code || '');
  // Danh mục đơn vị vận tải tải xong sau khi mở hộp: tự chọn đơn vị khai HQ mặc định
  useEffect(() => { if (!agent && def) setAgent(def.code); }, [def?.code]); // eslint-disable-line react-hooks/exhaustive-deps
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // Số cont bổ sung ngay tại đây cho dòng chưa có số cont (LE 17/12/2026); để trống = đơn vị khai HQ điền khi nhập EIR
  const [typed, setTyped] = useState({});
  const normCont = (x) => String(x || '').replace(/\s+/g, '').toUpperCase();
  const pick = groups.filter((g) => on[g.key]);
  const go = async () => {
    setErr('');
    const ag = carriers.find((c) => c.code === agent);
    if (flow === 'agent' && !ag) return setErr('Chọn đơn vị khai Hải Quan.');
    if (!pick.length) return setErr('Tick ít nhất 1 cont.');
    setBusy(true);
    try {
      // Lưu số cont vừa nhập về dòng kế hoạch, rồi gom lại (2 dòng cùng số cont = 1 cont nhiều mã hàng)
      const rowsOut = [];
      for (const g of pick) {
        const c = !g.contNo && normCont(typed[g.key]);
        if (c) await updateRows(g.rows, { contNo: c }, user);
        g.rows.forEach((a) => rowsOut.push(c ? { ...a, contNo: c } : a));
      }
      const send = contGroups(rowsOut);
      const made = await sendToCustoms(send, ag || {}, note.trim(), posMap, whName, user, { flow, inv: inv.invName ? inv : null, companies });
      // Luồng 2: Admin nhập luôn Mã EIR + lệnh hạ rỗng bên bán gửi
      if (flow === 'self') { setBusy(false); setSelfList(made); return; }
      const miss = send.filter((g) => !g.contNo).length;
      onClose(`Đã gửi ${send.length} cont cho ${ag.code} khai Hải Quan lấy EIR.${miss ? ` ${miss} cont chưa có số: đơn vị khai HQ điền số cont khi nhập EIR.` : ''}`);
    }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền gửi khai HQ (dán lại firestore.rules mới).' : e.message); setBusy(false); }
  };
  if (selfList) return <BulkEirModal list={selfList} onClose={(ok) => onClose(ok ? `Đã nhập EIR ${selfList.length} cont (luồng 2 – bên bán gửi EIR). Đơn vị vận tải được giao cont đã được báo.`
    : `Đã tạo ${selfList.length} cont luồng 2, chưa nhập EIR: vào 🛃 Khai Hải Quan › Chờ khai HQ bấm 🧾 Nhập EIR.`)} />;
  return (
    <Modal title="🛃 Khai Hải Quan lấy EIR" onClose={() => onClose('')} wide>
      <div className="seg wrap" style={{ marginBottom: 8 }}>
        <button type="button" className={flow === 'agent' ? 'on' : ''} onClick={() => setFlow('agent')}>Luồng 1 · Gửi đơn vị khai HQ (Quang Lộc…)</button>
        <button type="button" className={flow === 'self' ? 'on' : ''} onClick={() => setFlow('self')}>Luồng 2 · Hàng mua lại: bên bán gửi EIR, Admin tự nhập</button>
      </div>
      {flow === 'self' && <p className="hint">Bên bán đã khai Hải Quan và gửi EIR, lệnh hạ rỗng: không gửi đơn vị khai HQ, không phí tờ khai. Bấm nút bên dưới để nhập Mã EIR, file PDF lệnh hạ rỗng và đơn vị xuất hóa đơn hạ rỗng; vận tải được giao cont nhận thông báo và thấy ở 🛃 EIR cont được giao.</p>}
      <p className="hint">Chỉ cont lấy ở <b>kho Cảng</b> (kho Ngoại quan khai tổng 1 bộ, không cần EIR). Mỗi cont 1 yêu cầu; cont nhiều mã hàng gom chung. Đơn vị khai HQ thấy ngay ở mục <b>🛃 Chờ khai Hải Quan</b>.
        {groups.some((g) => !g.contNo) && <> Dòng <b>chưa có số cont</b>: gõ số cont vào ô để lưu luôn vào kế hoạch; để trống thì đơn vị khai HQ điền số cont khi nhập EIR.</>}</p>
      {flow === 'agent' && !agents.length && <div className="error-box">Chưa có đơn vị khai Hải Quan: vào Danh mục › Đơn vị vận tải, tick <b>Khai dịch vụ Hải Quan</b> (hoặc bấm + để tạo đơn vị khai HQ độc lập).</div>}
      <div className="form-grid">
        <InvoiceCoFields value={inv} onChange={setInv} autoHint="Theo pháp nhân của từng cont (mặc định)" />
      </div>
      {flow === 'agent' && <div className="form-grid">
        <label className="field"><span>Đơn vị khai Hải Quan <span className="req">*</span></span>
          <WithAdd cat="carriers" preset={{ customsService: true }} onAdded={(id) => setAgent(id)}>
            <Select value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">-- Chọn --</option>{agents.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
            </Select></WithAdd></label>
        <label className="field"><span>Ghi chú cho đơn vị khai HQ</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: ưu tiên cont hạn lưu bãi gần" /></label>
      </div>}
      <div className="table-wrap" style={{ marginTop: 8 }}>
        <table>
          <thead><tr><th><input type="checkbox" checked={pick.length === groups.length} onChange={(e) => setOn(Object.fromEntries(groups.map((g) => [g.key, e.target.checked])))} /></th>
            <th>Số cont</th><th>Số CT (BCT)</th><th>Số PO</th><th>Mã hàng</th><th className="num">SL theo cont (kg)</th><th>Lấy tại</th><th>Giao đến</th><th>Hạn lưu bãi</th></tr></thead>
          <tbody>{groups.map((g) => {
            const kg = g.rows.reduce((s, a) => s + n(a.qtyKg), 0);
            return (
              <tr key={g.key}>
                <td><input type="checkbox" checked={!!on[g.key]} onChange={(e) => setOn((m) => ({ ...m, [g.key]: e.target.checked }))} /></td>
                <td className="mono">{g.contNo ? <b>{g.contNo}</b> : <>
                  <input style={{ width: 140 }} className="mono" placeholder="Nhập số cont" value={typed[g.key] || ''} onChange={(e) => setTyped((m) => ({ ...m, [g.key]: normCont(e.target.value) }))} />
                  {!typed[g.key] && <div className="small req">chưa có số cont</div>}</>}</td>
                <td className="mono small">{[...new Set(g.rows.map((a) => a.bct).filter(Boolean))].join(', ')}</td>
                <td className="mono small">{[...new Set(g.rows.map((a) => a.poId))].join(', ')}</td>
                <td>{g.rows.map((a) => `${a.item} ${fmtNum(n(a.qtyKg), 0)}`).join(', ')}</td>
                <td className="num"><b>{fmtNum(kg, 2)}</b></td>
                <td>{whName(g.rows[0].fromWarehouse)}{g.rows[0].fromLocation ? <div className="small">{g.rows[0].fromLocation}</div> : null}</td>
                <td className="small">{[...new Set(g.rows.map((a) => a.partyName || a.partyCode || a.toWarehouse).filter(Boolean))].join(', ')}</td>
                <td>{fmtDate(g.rows[0].demurrageDate)}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose('')}>Hủy</button>
        <button className="btn primary" disabled={busy || !pick.length || (flow === 'agent' && !agent)} onClick={go}>{busy ? 'Đang lưu…' : flow === 'self' ? `🧾 Nhập EIR ${pick.length} cont (luồng 2)` : `🛃 Gửi ${pick.length} cont khai HQ`}</button></div>
    </Modal>
  );
}

// Đơn vị khai HQ nhập Mã EIR / sửa số cont / báo không lấy được
export function EirModal({ c, allocMap, mode = 'eir', onClose }) {
  const { email, name } = useApp();
  const user = { email, name };
  const companies = useCollection('companies').rows;
  const [f, setF] = useState({ contNo: c.contNo || '', eir: c.eir || '', emptyReturn: c.emptyReturn || '', emptyDeadline: c.emptyDeadline || '', agentNote: c.agentNote || '',
    invCode: c.invCode || '', invName: c.invName || '', invTax: c.invTax || '' });
  // Cont cũ chưa có đơn vị xuất HĐ hạ rỗng: điền theo pháp nhân của cont
  useEffect(() => { if (!f.invName && companies.length) setF((x) => ({ ...x, ...invOfCompany(c.company, companies) })); }, [companies.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [same, setSame] = useState(!!c.contNo); // chưa có số cont → đơn vị khai HQ điền số cont lấy được
  const [files, setFiles] = useState([]);
  const [removeFiles, setRemove] = useState([]);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const addFiles = async (list) => {
    setErr('');
    try { const out = []; for (const x of list) out.push(await readAttach(x)); setFiles((a) => [...a, ...out]); } catch (e) { setErr(e.message); }
  };
  const go = async () => {
    setErr('');
    if (mode === 'fail') {
      if (!reason.trim()) return setErr('Ghi lý do không lấy được cont.');
      setBusy(true);
      try { await failCont(c, reason.trim(), allocMap, user); onClose(true); } catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (dán lại firestore.rules mới).' : e.message); setBusy(false); }
      return;
    }
    const contNo = same ? c.contNo : f.contNo.trim().toUpperCase();
    if (!contNo) return setErr('Nhập số cont lấy được.');
    if (!f.eir.trim()) return setErr('Nhập Mã EIR.');
    if (!files.length && !kept.length) return setErr('Đính kèm file PDF Lệnh hạ rỗng.');
    setBusy(true);
    try { await saveEir(c, { ...f, contNo, removeFiles }, files, user); onClose(true); }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (dán lại firestore.rules mới).' : e.message); setBusy(false); }
  };
  const kg = (c.lines || []).reduce((s, l) => s + n(l.qtyKg), 0);
  const kept = (c.files || []).filter((x) => !removeFiles.includes(x.id));
  return (
    <Modal title={mode === 'fail' ? `✖ Không lấy được cont ${c.contNo || ''}` : `🧾 Nhập EIR cont ${c.contNo || ''}`} onClose={() => onClose(false)} dirty={files.length > 0 || !!reason}>
      <p className="small">Số CT {(c.bcts || []).join(', ') || '–'} · PO {(c.poIds || []).join(', ')} · {(c.lines || []).map((l) => `${l.item} ${fmtNum(n(l.qtyKg), 0)} kg`).join(', ')} · tổng <b>{fmtNum(kg, 2)} kg</b>
        {(c.customsNos || []).length ? <> · tờ khai {(c.customsNos || []).join(', ')}</> : null}</p>
      {mode === 'fail' ? (
        <>
          <p className="hint">Dòng kế hoạch <b>chưa tạo đơn</b> sẽ quay về "Tờ khai chưa phân bổ" để kế toán phân bổ lại. Dòng đã có SO / STO được đánh dấu đỏ để kế toán sửa đơn.</p>
          <label className="field full"><span>Lý do <span className="req">*</span></span><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="VD: cont chưa dỡ khỏi tàu / bị giữ kiểm hóa" /></label>
        </>
      ) : (
        <div className="form-grid">
          <div className="field full">
            <span>Số cont</span>
            <div className="seg wrap">
              {c.contNo && <button type="button" className={same ? 'on' : ''} onClick={() => setSame(true)}>✓ Lấy đúng cont {c.contNo}</button>}
              <button type="button" className={!same ? 'on' : ''} onClick={() => setSame(false)}>{c.contNo ? '✎ Lấy cont khác (sửa số cont)' : '✎ Nhập số cont lấy được (kế toán chưa ghi số cont)'}</button>
            </div>
            {!same && <input style={{ marginTop: 6 }} autoFocus value={f.contNo} onChange={(e) => set('contNo', e.target.value.toUpperCase())} placeholder="Số cont thực lấy, VD TCLU1234567" />}
          </div>
          <label className="field"><span>Mã EIR <span className="req">*</span></span><input autoFocus={same} value={f.eir} onChange={(e) => set('eir', e.target.value)} /></label>
          <label className="field"><span>Nơi hạ rỗng (chưa có thì bấm +)</span><EmptyReturnSelect value={f.emptyReturn} onChange={(v) => set('emptyReturn', v)} /></label>
          <label className="field"><span>Hạn hạ rỗng</span><input type="date" value={f.emptyDeadline} onChange={(e) => set('emptyDeadline', e.target.value)} /></label>
          <label className="field"><span>Ghi chú</span><input value={f.agentNote} onChange={(e) => set('agentNote', e.target.value)} /></label>
          <InvoiceCoFields value={f} onChange={(v) => setF((x) => ({ ...x, invCode: v.invCode ?? x.invCode, invName: v.invName ?? '', invTax: v.invTax ?? '' }))} />
          <div className="field full">
            <span>📎 Lệnh hạ rỗng (file PDF của hãng tàu; ảnh chụp cũng được) <span className="req">*</span></span>
            <input type="file" accept="image/*,application/pdf" multiple onChange={(e) => { addFiles([...e.target.files]); e.target.value = ''; }} />
            <div className="small">
              {kept.map((x) => <span key={x.id} style={{ marginRight: 8 }}>📎 {x.name} <button type="button" className="btn ghost sm" onClick={() => setRemove((r) => [...r, x.id])}>✕</button></span>)}
              {files.map((x, i) => <span key={i} style={{ marginRight: 8 }}>🆕 {x.name} <button type="button" className="btn ghost sm" onClick={() => setFiles((a) => a.filter((_, j) => j !== i))}>✕</button></span>)}
            </div>
          </div>
          {!same && f.contNo && f.contNo !== c.contNo && <p className="small full" style={{ color: 'var(--amber)' }}>Số cont {c.contNo || '(trống)'} → <b>{f.contNo}</b> sẽ được cập nhật vào kế hoạch phân bổ, SO / STO và Shipment; kế toán nhận tin nhắn.</p>}
        </div>
      )}
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose(false)}>Hủy</button>
        <button className={'btn ' + (mode === 'fail' ? 'danger' : 'primary')} disabled={busy} onClick={go}>{busy ? 'Đang lưu…' : mode === 'fail' ? '✖ Báo không lấy được' : '✔ Lưu EIR'}</button></div>
    </Modal>
  );
}

// Nhập EIR 1 lần cho nhiều cont (VD cả PO cùng điểm hạ rỗng): 1 file PDF lệnh hạ rỗng + nơi / hạn hạ rỗng dùng chung,
// mỗi cont nhập Mã EIR riêng (lấy cont khác thì sửa số cont ngay trên dòng)
export function BulkEirModal({ list, onClose }) {
  const { email, name } = useApp();
  const user = { email, name };
  const [rows, setRows] = useState(() => list.map((c) => ({ c, on: true, contNo: c.contNo || '', eir: c.eir || '' })));
  const companies = useCollection('companies').rows;
  const [common, setCommon] = useState({ emptyReturn: list[0]?.emptyReturn || '', emptyDeadline: list[0]?.emptyDeadline || '',
    invCode: list[0]?.invCode || '', invName: list[0]?.invName || '', invTax: list[0]?.invTax || '' });
  useEffect(() => { if (!common.invName && companies.length) setCommon((x) => ({ ...x, ...invOfCompany(list[0]?.company, companies) })); }, [companies.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const setRow = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const pick = rows.filter((r) => r.on);
  const addFiles = async (fl) => {
    setErr('');
    try { const out = []; for (const x of fl) out.push(await readAttach(x)); setFiles((a) => [...a, ...out]); } catch (e) { setErr(e.message); }
  };
  const pasteEir = (text) => {
    const vals = String(text).split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    let k = 0;
    setRows((r) => r.map((x) => (x.on && k < vals.length ? { ...x, eir: vals[k++] } : x)));
  };
  const go = async () => {
    setErr('');
    if (!pick.length) return setErr('Tick ít nhất 1 cont.');
    const bad = pick.find((r) => !r.contNo.trim() || !r.eir.trim());
    if (bad) return setErr(`Cont ${bad.c.contNo || '(chưa có số)'}: nhập số cont và Mã EIR.`);
    const noFile = pick.find((r) => !files.length && !(r.c.files || []).length);
    if (noFile) return setErr('Đính kèm file PDF Lệnh hạ rỗng (dùng chung cho các cont đã tick).');
    setBusy(true);
    try { await saveEirBulk(pick.map((r) => ({ c: r.c, contNo: r.contNo.trim().toUpperCase(), eir: r.eir.trim() })), common, files, user); onClose(true); }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (dán lại firestore.rules mới).' : e.message); setBusy(false); }
  };
  return (
    <Modal title={`🧾 Nhập EIR nhiều cont (${pick.length}/${rows.length})`} onClose={() => onClose(false)} wide dirty={files.length > 0}>
      <p className="hint">Các cont cùng PO, cùng điểm hạ rỗng: đính kèm <b>1 file PDF Lệnh hạ rỗng</b> và nhập nơi / hạn hạ rỗng <b>một lần</b>, áp cho mọi cont đã tick. Mỗi cont nhập Mã EIR riêng (dán cả cột EIR từ Excel vào ô đầu tiên cũng được). Lấy cont khác thì sửa số cont trên dòng.</p>
      <div className="form-grid">
        <div className="field full">
          <span>📎 Lệnh hạ rỗng dùng chung (file PDF) <span className="req">*</span></span>
          <input type="file" accept="image/*,application/pdf" multiple onChange={(e) => { addFiles([...e.target.files]); e.target.value = ''; }} />
          <div className="small">{files.map((x, i) => <span key={i} style={{ marginRight: 8 }}>🆕 {x.name} <button type="button" className="btn ghost sm" onClick={() => setFiles((a) => a.filter((_, j) => j !== i))}>✕</button></span>)}</div>
        </div>
        <label className="field"><span>Nơi hạ rỗng (chưa có thì bấm +)</span><EmptyReturnSelect value={common.emptyReturn} onChange={(v) => setCommon((x) => ({ ...x, emptyReturn: v }))} /></label>
        <label className="field"><span>Hạn hạ rỗng</span><input type="date" value={common.emptyDeadline} onChange={(e) => setCommon((x) => ({ ...x, emptyDeadline: e.target.value }))} /></label>
        <InvoiceCoFields value={common} onChange={(v) => setCommon((x) => ({ ...x, invCode: v.invCode ?? x.invCode, invName: v.invName ?? '', invTax: v.invTax ?? '' }))} />
      </div>
      <div className="table-wrap" style={{ marginTop: 8 }}>
        <table>
          <thead><tr><th><input type="checkbox" checked={pick.length === rows.length} onChange={(e) => setRows((r) => r.map((x) => ({ ...x, on: e.target.checked })))} /></th>
            <th>Số cont gửi</th><th>Số cont lấy được</th><th>Mã EIR <span className="req">*</span></th><th>Số PO (Bộ CT)</th><th>Mã hàng</th><th className="num">SL (kg)</th><th>Hạn lưu bãi</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.c.id} className={r.on ? 'picked' : ''}>
              <td><input type="checkbox" checked={r.on} onChange={(e) => setRow(i, 'on', e.target.checked)} /></td>
              <td className="mono"><b>{r.c.contNo || '–'}</b></td>
              <td><input style={{ width: 140, ...(r.contNo.trim().toUpperCase() !== (r.c.contNo || '') ? { borderColor: 'var(--amber)' } : {}) }} value={r.contNo}
                onChange={(e) => setRow(i, 'contNo', e.target.value.toUpperCase())} title="Lấy cont khác thì sửa số cont" /></td>
              <td><input style={{ width: 160 }} value={r.eir} onChange={(e) => setRow(i, 'eir', e.target.value)}
                onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\n\t]/.test(t.trim())) { e.preventDefault(); pasteEir(t); } }} /></td>
              <td className="mono small">{(r.c.bcts || []).join(', ')}</td>
              <td className="small">{(r.c.lines || []).map((l) => l.item).join(', ')}</td>
              <td className="num">{fmtNum((r.c.lines || []).reduce((t, l) => t + n(l.qtyKg), 0), 0)}</td>
              <td>{fmtDate(r.c.demurrageDate)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose(false)}>Hủy</button>
        <button className="btn primary" disabled={busy || !pick.length} onClick={go}>{busy ? 'Đang lưu…' : `✔ Lưu EIR ${pick.length} cont`}</button></div>
    </Modal>
  );
}

// Luồng tờ khai (Xanh / Vàng / Đỏ) dạng nhãn màu
export function LaneBadge({ lane }) {
  const m = CUSTOMS_LANES[lane];
  return m ? <span className="badge" style={{ background: m.color, color: '#fff' }}>{m.label}</span> : null;
}

// 💵 Phí tờ khai của cont: luồng khai + phí khai (đơn vị khai HQ nhập; kế toán / quản trị sửa được)
export function CustomsFeeModal({ c, onClose }) {
  const { email, name } = useApp();
  const [f, setF] = useState({ lane: c.customsLane || '', fee: c.customsFee ?? '', feeNote: c.customsFeeNote || '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setErr('');
    if (!f.lane) return setErr('Chọn luồng khai (Xanh / Vàng / Đỏ).');
    if (f.fee === '' || Number(f.fee) < 0) return setErr('Nhập phí khai.');
    setBusy(true);
    try { await saveCustomsFee(c, f, { email, name }); onClose(true); }
    catch (e) { setErr(e.code === 'permission-denied' ? 'Không có quyền (dán lại firestore.rules mới).' : e.message); setBusy(false); }
  };
  return (
    <Modal title={`💵 Phí tờ khai · cont ${c.contNo || ''}`} onClose={() => onClose(false)}>
      <p className="small">Tờ khai {(c.customsNos || []).join(', ') || '–'} · Số CT {(c.bcts || []).join(', ') || '–'} · {c.company}. Chỉ đơn vị khai HQ và kế toán thấy phí này.</p>
      <div className="form-grid">
        <div className="field full"><span>Luồng khai <span className="req">*</span></span>
          <div className="seg wrap">{Object.entries(CUSTOMS_LANES).map(([k, m]) => (
            <button key={k} type="button" className={f.lane === k ? 'on' : ''} style={f.lane === k ? { background: m.color, borderColor: m.color, color: '#fff' } : { color: m.color }}
              onClick={() => setF((x) => ({ ...x, lane: k }))}>● Luồng {m.label}</button>))}</div></div>
        <label className="field"><span>Phí khai (đ) <span className="req">*</span></span><NumInput min="0" autoFocus value={f.fee} onChange={(e) => setF((x) => ({ ...x, fee: e.target.value }))} /></label>
        <label className="field"><span>Ghi chú</span><input value={f.feeNote} onChange={(e) => setF((x) => ({ ...x, feeNote: e.target.value }))} placeholder="VD: phí kiểm hóa luồng đỏ" /></label>
      </div>
      <ErrorBox error={err} />
      <div className="form-actions"><button className="btn" onClick={() => onClose(false)}>Hủy</button>
        <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Đang lưu…' : '✔ Lưu phí tờ khai'}</button></div>
    </Modal>
  );
}

// Nơi hạ rỗng: chọn trong danh mục Điểm nhận / hạ rỗng dùng chung (cảng, ICD, depot…), chưa có thì bấm + thêm.
// Lưu tên điểm (chữ) như trước để dữ liệu cũ vẫn hiện; form Chi phí chuyến tự lấy điểm này
export function EmptyReturnSelect({ value, onChange }) {
  const points = useCollection('pickupPoints').rows;
  const v = String(value || '');
  const known = points.some((x) => x.name === v);
  return (
    <WithAdd cat="pickupPoints" preset={{ kind: 'ICD / depot' }} onAdded={(id, rec) => onChange(rec?.name || id)}>
      <Select searchable value={v} onChange={(e) => onChange(e.target.value)}>
        <option value="">— Chưa chọn —</option>
        {v && !known && <option value={v}>{v}</option>}
        {emptyReturnOptions(points, v, 'name')}
      </Select>
    </WithAdd>
  );
}
