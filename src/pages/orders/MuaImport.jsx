import { useMemo, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { createOrder, summarizeLines } from '../../lib/orders';
import { splitSecrets } from '../../lib/orderSecrets';
import { defaultsOf } from '../../lib/fields';
import { guessMoneyFields, isMoneyField } from '../../lib/orderMoney';
import { matchParty } from '../../lib/docScan';
import { autoPoStatus, MUA_HEAD_KEYS, pickOption, readMuaFile } from '../../lib/muaImport';
import { fmtDate, fmtNum, matchQ, today } from '../../lib/utils';
import { WithAdd } from '../../components/FormTools';
import Select from '../../components/Select';
import { ErrorBox, Modal } from '../../components/ui';
import NumInput from '../../components/NumInput';

// ============================================================================
// 📥 Nhập PO từ sheet "MUA" (LE 14/12/2026: PO giống sheet MUA, chỉ lấy số lượng tổng)
// Mỗi dòng sheet MUA (Số CT × Mã hàng) = 1 PO: Số CT, Pháp nhân, Hình thức, NCC, Mã hàng, SỐ LƯỢNG (KG) tổng, Đơn giá USD, Tỷ giá,
// HĐ, LC, Ngày khai / Số tờ khai, Cảng nhập, Hãng tàu, Booking, ETA, Cầm hàng (→ TTHH HTC / KTC)…
// Không chia cont, không chọn kho: hàng nhập khẩu có tờ khai được kế toán chia cont / điểm giao ở Kế hoạch phân bổ (tìm theo số tờ khai).
// Dòng Số CT + Mã hàng đã có PO thì bỏ tích sẵn. Mỗi dòng tích = 1 PO; tích "Gộp các dòng đã tích vào 1 PO" mới gộp.
// ============================================================================

const num = (v) => (v === '' || v == null ? '' : Number(v));
const LIMIT = 400;

export function MuaImportButton({ existing, headSeen, lineSeen, onDone }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn" title="Lập PO từ sheet MUA của file MUA 2026.xlsm: mỗi dòng (Số CT × Mã hàng) = 1 PO, số lượng tổng" onClick={() => setOpen(true)}>📥 Nhập PO từ file MUA</button>
      {open && <MuaImportModal existing={existing} headSeen={headSeen} lineSeen={lineSeen} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

function MuaImportModal({ existing, headSeen, lineSeen, onClose, onDone }) {
  const { email, name, isSale } = useApp();
  const coC = useCollection('companies'); const spC = useCollection('suppliers'); const itC = useCollection('items');
  const catLoading = coC.loading || spC.loading || itC.loading;
  const companies = coC.rows.filter((c) => c.active !== false);
  const suppliers = spC.rows.filter((c) => c.active !== false);
  const items = itC.rows.filter((c) => c.active !== false);
  const fileRef = useRef();
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [allDate, setAllDate] = useState(today());
  const [mergeAll, setMergeAll] = useState(false);
  const [okMsg, setOkMsg] = useState('');
  const [q, setQ] = useState('');
  const [onlyNew, setOnlyNew] = useState(true);
  const [fromHd, setFromHd] = useState('');

  const priceOpts = useMemo(() => lineSeen.filter((f) => isMoneyField(f) && f.type !== 'formula'), [lineSeen]);
  const [priceKey, setPriceKey] = useState(() => guessMoneyFields(lineSeen, ['gia mua', 'gia nhap']).price || '');
  const headKeys = useMemo(() => new Set(headSeen.map((f) => f.key)), [headSeen]);
  const lineKeys = useMemo(() => new Set(lineSeen.map((f) => f.key)), [lineSeen]);
  const supName = useMemo(() => new Map(suppliers.map((s) => [s.code, s.name || ''])), [suppliers]);
  const itemName = useMemo(() => new Map(items.map((s) => [s.code, s.name || ''])), [items]);

  const load = async (file) => {
    setErr(''); setBusy(true); setFileName(file.name); setOkMsg('');
    try {
      const r = await readMuaFile(file);
      const live = existing.filter((o) => o.type === 'PO' && o.status !== 'cancelled');
      const ck = (c) => String(c || '').toUpperCase().replace(/[\s\-_.]/g, '');
      const coUp = (c) => String(c.code).toUpperCase();
      const list = r.rows.map((x, i) => {
        // Pháp nhân: đúng mã, hoặc mã công ty bắt đầu bằng chữ trong file (VAP → VAPC) nếu chỉ có 1 công ty như vậy
        const coPre = x.company ? companies.filter((c) => coUp(c).startsWith(x.company)) : [];
        const co = companies.find((c) => coUp(c) === x.company)?.code || (coPre.length === 1 ? coPre[0].code : '');
        const sp = suppliers.find((s) => String(s.code).toUpperCase() === x.supplier) || (x.supplierName ? matchParty({ name: x.supplierName }, suppliers).rec : null);
        // Mã hàng: chỉ nhận mã trùng (bỏ khoảng trắng / gạch), không đoán theo tên
        const hit = items.find((s) => String(s.code).toUpperCase() === x.item) || items.find((s) => ck(s.code) === ck(x.item));
        const same = live.filter((o) => String(o.refNo || '').split(',').map((v) => v.trim().toUpperCase()).includes(x.bct)
          && (o.lines || []).some((l) => ck(l.item) === ck(hit?.code || x.item)));
        return {
          key: i, sel: false, bct: x.bct, rowNo: x.rowNo,
          date: allDate, company: co, companyRead: x.company, partyCode: sp?.code || '', supplierRead: x.supplier, supplierName: x.supplierName,
          fxRate: num(x.fx), price: num(x.price), item: hit?.code || '', itemRead: x.item, itemName: x.itemName,
          qtyKg: x.qtyKg || '', goodsStatus: x.goodsStatus, eta: x.eta || '', contractDate: x.contractDate || '', head: x.head,
          dup: same.length ? `Đã có ${same.map((o) => o.id).join(', ')}` : '',
        };
      });
      setRows(list);
    } catch (e) { setErr(e.message || String(e)); setRows(null); }
    setBusy(false);
  };

  const setRow = (key, k, v) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [k]: v } : r)));
  const missing = (r) => {
    const m = [];
    if (!r.company) m.push('Pháp nhân');
    if (!r.partyCode) m.push('Nhà cung cấp');
    if (!r.item) m.push('Mã hàng');
    if (!(Number(r.qtyKg) > 0)) m.push('Số lượng');
    if (!(Number(r.fxRate) > 0)) m.push('Tỷ giá');
    return m;
  };
  const rs = rows || [];
  const visible = (r) => (!onlyNew || !r.dup || r.madePo) && (!fromHd || (r.contractDate || '') >= fromHd)
    && matchQ(q, r.bct, r.companyRead, r.supplierRead, r.supplierName, r.itemRead, r.itemName, r.head?.customsNo, r.head?.contractNo, r.head?.bookingNo);
  const shown = rs.filter(visible);
  const picked = shown.filter((r) => r.sel && !r.madePo);
  const ready = picked.filter((r) => !missing(r).length);
  const groupKey = (r) => (mergeAll ? 'ALL' : `ROW${r.key}`);
  const nPO = new Set(ready.map(groupKey)).size;
  const mergeProblem = mergeAll && ready.length > 1 ? (['company', 'partyCode', 'fxRate'].filter((k) => new Set(ready.map((r) => String(r[k]))).size > 1)
    .map((k) => ({ company: 'pháp nhân', partyCode: 'nhà cung cấp', fxRate: 'tỷ giá' })[k])) : [];
  const setAllSel = (v) => { const keys = new Set(shown.map((r) => r.key)); setRows((x) => x.map((r) => (keys.has(r.key) && !r.madePo ? { ...r, sel: v } : r))); };

  const create = async () => {
    if (mergeProblem.length) return setErr(`Không gộp được vào 1 PO: các dòng đã chọn khác ${mergeProblem.join(', ')}.`);
    setErr(''); setOkMsg(''); setBusy(true);
    const groups = new Map();
    for (const r of ready) { const k = groupKey(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const made = [];
    const errs = [];
    const defs = defaultsOf(headSeen);
    for (const g of groups.values()) {
      const r0 = g[0];
      try {
        const headVals = { ...defs, currency: 'USD', fxRate: Number(r0.fxRate) };
        for (const k of MUA_HEAD_KEYS) {
          const f = headSeen.find((x) => x.key === k);
          const v = r0.head?.[k];
          if (f && headKeys.has(k) && v !== '' && v != null) headVals[k] = f.type === 'select' ? pickOption(v, f.options) : v;
        }
        Object.assign(headVals, autoPoStatus(headVals));
        const lines = g.map((r) => ({
          item: r.item, itemName: itemName.get(r.item) || r.itemName || '', qtyKg: Math.round(Number(r.qtyKg) * 1000) / 1000,
          dueDate: r.eta || '', warehouse: '', goodsStatus: r.goodsStatus || '', packing: '',
          ...(lineKeys.has('origin') && r.head?.origin ? { origin: r.head.origin } : {}), ...(lineKeys.has('port') && r.head?.port ? { port: r.head.port } : {}),
          note: mergeAll && g.length > 1 ? `Số CT ${r.bct}` : '',
          ...(priceKey && r.price !== '' ? { [priceKey]: Number(r.price) } : {}),
        }));
        const sp = splitSecrets(headSeen, lineSeen, headVals, lines);
        const data = {
          ...sp.head, type: 'PO', orderKind: sp.head.orderKind || 'PON', company: r0.company, date: r0.date || today(),
          partyCode: r0.partyCode, partyName: supName.get(r0.partyCode) || r0.supplierName || '', sales: String(defs.sales || (isSale ? email : '')).trim().toLowerCase(),
          refNo: [...new Set(g.map((r) => r.bct))].join(', '), tolerancePct: Number(defs.tolerancePct) || 0,
          note: `Nhập từ file MUA (sheet MUA, dòng ${g.map((r) => r.rowNo).join(', ')})`,
          lines: sp.lines, ...summarizeLines(sp.lines),
        };
        const id = await createOrder(data, { email, name }, sp.secrets);
        made.push(id);
        const keys = new Set(g.map((r) => r.key));
        setRows((x) => x.map((r) => (keys.has(r.key) ? { ...r, sel: false, madePo: id } : r)));
      } catch (e) { errs.push(`Số CT ${r0.bct}: ${e.message}`); }
    }
    setBusy(false);
    if (errs.length && !made.length) return setErr(errs.join(' '));
    if (errs.length) setErr(errs.join(' '));
    if (mergeAll) setMergeAll(false);
    const m = `Đã lập ${made.length} PO từ sheet MUA: ${made.join(', ')}.${picked.length > ready.length ? ` Bỏ qua ${picked.length - ready.length} dòng còn thiếu thông tin.` : ''}`;
    setOkMsg(m);
    onDone(m);
  };

  const coOpts = companies.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>);
  const supOpts = suppliers.map((s) => <option key={s.code} value={s.code} data-search={s.fullName || ''}>{s.code} – {s.name}</option>);
  const itemOpts = items.map((s) => <option key={s.code} value={s.code}>{s.code} – {s.name}</option>);
  const allSel = shown.length > 0 && shown.every((r) => r.sel || r.madePo);
  const bad = (v) => (v ? '' : 'cell-bad');

  return (
    <Modal title="📥 Nhập PO từ sheet MUA" onClose={onClose} wide cls="mua-import" dirty={() => !!rows && !busy && rs.some((r) => r.sel && !r.madePo)}>
      <p className="hint">Chọn file <b>MUA 2026.xlsm</b>. Mỗi dòng sheet <b>MUA</b> (Số CT × Mã hàng) lập <b>1 PO</b> với <b>số lượng tổng</b>, đơn giá USD, tỷ giá và thông tin HĐ / LC / tờ khai / cảng / hãng tàu / ETA.
        Không chia cont, không chọn kho ở PO: hàng nhập khẩu đã có <b>số tờ khai</b> được chia cont, điểm giao ở <b>Kế hoạch phân bổ</b> (tìm theo số tờ khai).
        Dòng có Số CT + mã hàng đã có PO thì ẩn / bỏ tích sẵn. Ô viền đỏ là chưa khớp danh mục: chọn lại hoặc bấm <b>+</b> để thêm mới.</p>
      <div className="filters">
        <button className="btn" disabled={busy || catLoading} onClick={() => fileRef.current.click()}>{catLoading ? 'Đang tải danh mục…' : busy && !rows ? 'Đang đọc…' : '📂 Chọn file Excel'}</button>
        {fileName && <span className="small">{fileName}</span>}
        <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f); e.target.value = ''; }} />
      </div>
      <ErrorBox error={err} />
      {okMsg && <div className="ok-box">✅ {okMsg}</div>}
      {rows && (
        <>
          <div className="filters" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="search" placeholder="Tìm Số CT, NCC, mã hàng, số tờ khai, HĐ, booking…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 280 }} />
            <label className="inline">Ngày HĐ từ <input type="date" value={fromHd} onChange={(e) => setFromHd(e.target.value)} /></label>
            <label className="inline"><input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} /> Chỉ dòng chưa có PO</label>
            <label className="inline">Ngày tạo PO: <input type="date" value={allDate} onChange={(e) => { setAllDate(e.target.value); setRows((x) => x.map((r) => (r.madePo ? r : { ...r, date: e.target.value }))); }} /></label>
            <span className="inline">Ghi đơn giá (USD) vào trường:</span>
            <Select value={priceKey} onChange={(e) => setPriceKey(e.target.value)} style={{ minWidth: 160 }}>
              <option value="">-- Không ghi --</option>
              {priceOpts.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </Select>
          </div>
          <p className="small">Sheet MUA có {rs.length} dòng, đang hiện {shown.length}.</p>
          {mergeProblem.length > 0 && <div className="warn-box">Không gộp được vào 1 PO: các dòng đã tích khác {mergeProblem.join(', ')}.</div>}
          <div className="form-actions mua-actions">
            <span className="small grow">Đã tích {picked.length} dòng · đủ thông tin {ready.length} · tổng {fmtNum(ready.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0))} kg</span>
            <label className="inline" title="Lập 1 PO chung cho mọi dòng đã tích (cùng pháp nhân, nhà cung cấp, tỷ giá); không tích = mỗi dòng 1 PO">
              <input type="checkbox" checked={mergeAll} onChange={(e) => setMergeAll(e.target.checked)} /> <b>Gộp các dòng đã tích vào 1 PO</b>
            </label>
            <button className="btn" onClick={onClose}>{rs.some((r) => r.madePo) ? 'Đóng' : 'Thôi'}</button>
            <button className="btn primary" disabled={busy || !ready.length || mergeProblem.length > 0} onClick={create}>{busy ? 'Đang lập…' : `✔ Lập ${nPO} PO`}</button>
          </div>
          <div className="table-wrap">
            <table className="mua-table">
              <thead><tr>
                <th className="mua-pick"><label title="Tích / bỏ tích tất cả dòng đang hiện"><input type="checkbox" checked={allSel} onChange={(e) => setAllSel(e.target.checked)} /> Chọn</label></th>
                <th>Số CT</th><th>Pháp nhân</th><th>Hình thức</th><th>Nhà cung cấp</th><th>Mã hàng</th><th>Tên hàng</th><th className="num">Số lượng (kg)</th>
                <th className="num">Đơn giá (USD)</th><th className="num">Tỷ giá (VNĐ)</th><th>Ngày HĐ</th><th>Số tờ khai</th><th>Cảng nhập</th><th>ETA</th><th>Cầm hàng</th><th>Kiểm tra</th>
              </tr></thead>
              <tbody>
                {shown.slice(0, LIMIT).map((r) => {
                  const miss = missing(r);
                  const lock = !!r.madePo;
                  return (
                    <tr key={r.key} className={lock ? 'row-off' : ''}>
                      <td className="mua-pick"><input type="checkbox" checked={!!r.sel} disabled={lock} onChange={(e) => setRow(r.key, 'sel', e.target.checked)} /></td>
                      <td className="mono">{r.bct}</td>
                      <td className={bad(r.company)} style={{ minWidth: 130 }}>{lock ? r.company : <WithAdd cat="companies" onAdded={(id) => setRow(r.key, 'company', id)}>
                        <Select value={r.company} onChange={(e) => setRow(r.key, 'company', e.target.value)}><option value="">{r.companyRead ? `? ${r.companyRead}` : '-- Chọn --'}</option>{coOpts}</Select></WithAdd>}</td>
                      <td>{r.head?.importKind}</td>
                      <td className={bad(r.partyCode)} style={{ minWidth: 180 }}>{lock ? r.partyCode : <WithAdd cat="suppliers" preset={{ code: r.supplierRead, name: r.supplierName }} onAdded={(id) => setRow(r.key, 'partyCode', id)}>
                        <Select value={r.partyCode} onChange={(e) => setRow(r.key, 'partyCode', e.target.value)}><option value="">{r.supplierRead ? `? ${r.supplierRead}` : '-- Chọn --'}</option>{supOpts}</Select></WithAdd>}</td>
                      <td className={bad(r.item)} style={{ minWidth: 170 }}>{lock ? r.item : <WithAdd cat="items" preset={{ code: r.itemRead, name: r.itemName }} onAdded={(id) => setRow(r.key, 'item', id)}>
                        <Select value={r.item} onChange={(e) => setRow(r.key, 'item', e.target.value)}><option value="">{r.itemRead ? `? ${r.itemRead}` : '-- Chọn --'}</option>{itemOpts}</Select></WithAdd>}</td>
                      <td className="small">{itemName.get(r.item) || r.itemName}</td>
                      <td className="num">{lock ? fmtNum(r.qtyKg) : <NumInput min="0" step="any" style={{ width: 110 }} value={r.qtyKg} onChange={(e) => setRow(r.key, 'qtyKg', e.target.value)} />}</td>
                      <td className="num">{r.price === '' ? '' : fmtNum(r.price, 3)}</td>
                      <td className="num">{lock ? fmtNum(r.fxRate, 0) : <NumInput min="0" step="any" style={{ width: 90 }} value={r.fxRate} onChange={(e) => setRow(r.key, 'fxRate', e.target.value)} />}</td>
                      <td>{fmtDate(r.contractDate)}</td>
                      <td className="mono">{r.head?.customsNo}</td>
                      <td>{r.head?.port}</td>
                      <td>{fmtDate(r.eta)}</td>
                      <td>{r.head?.pledge}{r.goodsStatus ? <span className="small"> → {r.goodsStatus}</span> : null}</td>
                      <td className="small">{r.madePo ? <b style={{ color: 'var(--green)' }}>✔ {r.madePo}</b> : miss.length ? <span className="req">Thiếu {miss.join(', ')}</span> : r.dup ? <span style={{ color: 'var(--amber)' }}>{r.dup}</span> : 'OK'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shown.length > LIMIT && <p className="small">Đang hiện {LIMIT}/{shown.length} dòng: gõ từ khóa hoặc chọn Ngày HĐ để lọc bớt.</p>}
          </div>
        </>
      )}
    </Modal>
  );
}
