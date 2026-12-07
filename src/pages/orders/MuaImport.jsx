import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { createOrder, fillOrderConts, setOrderState, summarizeLines } from '../../lib/orders';
import { carrierAliasMap, importMappingFile, legacyPlan, noLocGroup, lineKey, pickupMap, resolveCarrier, resolvePickup, runPortFlow, savePortPlan } from '../../lib/portFlow';
import { splitSecrets } from '../../lib/orderSecrets';
import { defaultsOf } from '../../lib/fields';
import { guessMoneyFields, isMoneyField } from '../../lib/orderMoney';
import { matchParty, matchWarehouse } from '../../lib/docScan';
import { MUA_DEST, MUA_DESTS, MUA_HEAD_KEYS, MUA_WH, pickOption, planContFill, readMuaFile } from '../../lib/muaImport';
import { fmtDate, fmtNum, today } from '../../lib/utils';
import { locWh, whOfCo, whsForCo } from '../../lib/whGroups';
import { WithAdd } from '../../components/FormTools';
import Select from '../../components/Select';
import { ErrorBox, Modal } from '../../components/ui';

// ============================================================================
// 📥 Nhập PO từ file MUA 2026.xlsm (LE, 04/12/2026)
// Lấy các cont ở sheet COST CONT có ĐIỂM GIAO = "KHO ĐỨC HÒA 1" (tên cũ "KHO VAP"), tìm sheet MUA theo BCT → bảng xem trước sửa được:
// Kho nhập theo pháp nhân trong file: VAP → VAPD, PLA → PLAD, DAM → DKDH. Hình thức vận chuyển pallet → Kiện, xá → Xá.
// Ngày tạo (mặc định hôm nay), Pháp nhân, Nhà cung cấp (MÃ NCC), USD, Đơn giá (ĐƠN GIÁ USD), Tỷ giá (TỶ GIÁ VNĐ),
// Mã hàng, Tên hàng, Số lượng = SỐ LƯỢNG 1 CONT, TTHH theo cột Hàng cầm (Cầm hàng = HTC, Không = KTC). Ô nào không khớp danh mục thì chọn lại (ô chọn có tìm kiếm) hoặc bấm + thêm mới.
// Mỗi dòng (cont) đã tích lập 1 PO riêng (Số Ecount / Số CT = BCT). Chỉ khi tích "Gộp các dòng đã tích vào 1 PO" mới gộp.
// Lập xong bảng vẫn mở: dòng đã lập ghi số PO, có thể tích tiếp dòng khác để lập / gộp mà không phải nhập lại file.
// ============================================================================

const HEAD_SHARED = ['date', 'company', 'partyCode', 'fxRate']; // sửa ở 1 dòng → áp cho mọi cont cùng BCT
const num = (v) => (v === '' || v == null ? '' : Number(v));

export function MuaImportButton({ existing, headSeen, lineSeen, onDone }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn" title={`Lập PO từ file MUA 2026.xlsm: cont ở sheet COST CONT có ĐIỂM GIAO = ${MUA_DESTS.join(' hoặc ')}, thông tin mua lấy ở sheet MUA theo BCT`} onClick={() => setOpen(true)}>📥 Nhập PO từ file MUA</button>
      {open && <MuaImportModal existing={existing} headSeen={headSeen} lineSeen={lineSeen} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

function MuaImportModal({ existing, headSeen, lineSeen, onClose, onDone }) {
  const { email, name, isSale } = useApp();
  const coC = useCollection('companies'); const spC = useCollection('suppliers'); const itC = useCollection('items'); const whC = useCollection('warehouses');
  const pkC = useCollection('contPickups'); const caC = useCollection('carrierAliases'); const crC = useCollection('carriers'); const lcC = useCollection('locations'); const grC = useCollection('warehouseGroups');
  // Chờ danh mục tải xong mới cho chọn file (khớp mã NCC / mã hàng / kho / điểm lấy cont lúc đọc file)
  const catLoading = coC.loading || spC.loading || itC.loading || whC.loading || pkC.loading || caC.loading || crC.loading || lcC.loading || grC.loading;
  const groups = useMemo(() => grC.rows.map((g) => ({ ...g, code: g.code || g._id })), [grC.rows]);
  const locations = lcC.rows;
  const carriers = crC.rows.map((c) => ({ ...c, code: c.code || c._id }));
  // Vị trí của kho chung chứa kho (hoặc của chính kho)
  const locsOf = (wh) => (wh ? locations.filter((l) => l.warehouse === locWh(wh) || l.warehouse === wh) : []);
  const groupName = (wh) => { const g = groups.find((x) => x.code === locWh(wh)); return g ? g.name || g.code : wh; };
  const companies = coC.rows.filter((c) => c.active !== false);
  const suppliers = spC.rows.filter((c) => c.active !== false);
  const items = itC.rows.filter((c) => c.active !== false);
  const warehouses = whC.rows.filter((w) => w.active !== false).sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const fileRef = useRef();
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState(null);
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [allDate, setAllDate] = useState(today());
  const [mergeAll, setMergeAll] = useState(false);
  const [okMsg, setOkMsg] = useState('');
  // Lọc theo NGÀY GIAO của sheet COST CONT (LE 07/12/2026: chỉ lập PO cho cont giao đúng ngày chọn)
  const [dueF, setDueF] = useState('');
  // Lập xong tự nhập kho chung + lập STO + xuất về IB chờ nhập Đức Hòa
  const [autoFlow, setAutoFlow] = useState(true);

  // Trường lưu đơn giá trên dòng PO (trường tự thêm kiểu tiền / số có chữ "giá")
  const priceOpts = useMemo(() => lineSeen.filter((f) => isMoneyField(f) && f.type !== 'formula'), [lineSeen]);
  const [priceKey, setPriceKey] = useState(() => guessMoneyFields(lineSeen, ['gia mua', 'gia nhap']).price || '');
  const headKeys = useMemo(() => new Set(headSeen.map((f) => f.key)), [headSeen]);

  const supName = useMemo(() => new Map(suppliers.map((s) => [s.code, s.name || ''])), [suppliers]);
  const itemName = useMemo(() => new Map(items.map((s) => [s.code, s.name || ''])), [items]);

  const load = async (file) => {
    setErr(''); setBusy(true); setFileName(file.name);
    try {
      const r = await readMuaFile(file);
      const live = existing.filter((o) => o.type === 'PO' && o.status !== 'cancelled');
      const pickups = pickupMap(pkC.rows); const aliases = carrierAliasMap(caC.rows);
      const wh0 = MUA_DESTS.map((d) => matchWarehouse(d, warehouses)?.code).find(Boolean) || '';
      const list = r.rows.map((x, i) => {
        // Pháp nhân: đúng mã, hoặc mã công ty bắt đầu bằng chữ trong file (VAP → VAPC) nếu chỉ có 1 công ty như vậy
        const coUp = (c) => String(c.code).toUpperCase();
        const coPre = x.company ? companies.filter((c) => coUp(c).startsWith(x.company)) : [];
        const co = companies.find((c) => coUp(c) === x.company)?.code || (coPre.length === 1 ? coPre[0].code : '');
        // Kho nhập theo pháp nhân trong file: VAP → VAPD, PLA → PLAD, DAM → DKDH (kho phải có trong danh mục)
        const fixed = MUA_WH[x.company] && warehouses.find((w) => String(w.code).toUpperCase() === MUA_WH[x.company]);
        // Luồng đúng (LE 07/12/2026): PO nhập vào Kho chung theo ĐIỂM LẤY CONT, kho pháp nhân theo pháp nhân của dòng; Đức Hòa nhận bằng STO
        const rp = resolvePickup({ pickup: x.pickup, companyRead: x.company, company: co }, { pickups, groups, warehouses, locations });
        const cr = resolveCarrier(x.carrierRead, aliases, carriers);
        const wh = rp.wh;
        const sp = suppliers.find((s) => String(s.code).toUpperCase() === x.supplier) || (x.supplierName ? matchParty({ name: x.supplierName }, suppliers).rec : null);
        // File Excel ghi đúng mã: chỉ nhận mã trùng (bỏ qua khoảng trắng / gạch), không đoán theo tên để tránh nhầm mã gần giống
        const ck = (c) => String(c || '').toUpperCase().replace(/[\s\-_.]/g, '');
        const hit = items.find((s) => String(s.code).toUpperCase() === x.item) || items.find((s) => ck(s.code) === ck(x.item));
        const im = { rec: hit || null, how: hit ? 'exact' : '' };
        const same = live.filter((o) => String(o.refNo || '').trim().toUpperCase() === x.bct);
        const dupCont = same.find((o) => (o.lines || []).some((l) => x.contNo && (l.contNo === x.contNo || String(l.note || '').includes(x.contNo))));
        return {
          key: i, sel: x.contNo ? !dupCont : !same.length, bct: x.bct, rowNo: x.rowNo, muaFound: x.muaFound,
          date: allDate, company: co, companyRead: x.company, partyCode: sp?.code || '', supplierRead: x.supplier, supplierName: x.supplierName,
          fxRate: num(x.fx), price: num(x.price), item: im.rec?.code || '', itemHow: im.how, itemRead: x.item, itemName: x.itemName,
          qtyKg: x.qtyKg || '', goodsStatus: x.goodsStatus, pledgedRead: x.pledgedRead, contNo: x.contNo, contType: x.contType, warehouse: wh,
          pickup: x.pickup, loc: rp.loc, want: rp.want, to: rp.to || (fixed ? fixed.code : ''), mapWarn: rp.warn.filter((w) => !/^Vị trí|vị trí:/.test(w)).join('; '),
          carrierRead: x.carrierRead, carrier: cr?.carrier || '', carrierName: cr?.carrierName || '', carrierMissing: cr?.missing || '',
          deliveryDate: x.deliveryDate || '',
          packing: x.packing || '', packingRead: x.packingRead || '', dueDate: x.deliveryDate || x.eta || '', head: x.head,
          dup: dupCont ? `Cont đã có ở ${dupCont.id}` : same.length ? `BCT đã có ${same.map((o) => o.id).join(', ')}${x.contNo ? ' (cont này chưa có PO)' : ''}` : '',
        };
      });
      // Ngày giao mặc định: ngày mai nếu file có, không thì ngày giao gần nhất từ hôm nay, không có thì tất cả
      const dates = [...new Set(list.map((x) => x.deliveryDate).filter(Boolean))].sort();
      const tmr = new Date(Date.parse(today() + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
      const d0 = dates.includes(tmr) ? tmr : dates.find((d) => d >= today()) || '';
      setDueF(d0);
      setRows(list);
      setInfo({ total: r.total, dest: r.dest, wh: wh0, near: r.near || [], sampleDests: r.sampleDests || [] });
    } catch (e) { setErr(e.message || String(e)); setRows(null); }
    setBusy(false);
  };

  const setRow = (key, k, v) => setRows((rs) => {
    const me = rs.find((r) => r.key === key);
    return rs.map((r) => (r.key === key || (HEAD_SHARED.includes(k) && r.bct === me.bct) ? { ...r, [k]: v } : r));
  });
  const inDue = (r) => !dueF || r.deliveryDate === dueF;
  const setAll = (k, v) => setRows((rs) => rs.map((r) => (k === 'sel' && (r.madePo || !inDue(r)) ? r : { ...r, [k]: v })));
  const setDue = (d) => setDueF(d); // cont khác ngày giao: ẩn, không lập PO (vẫn giữ dấu tích khi đổi ngày)
  // Kho chung không có vị trí nào (kho 3PL): tự tạo 1 vị trí chung mang mã kho chung
  const autoLocOf = (r) => !!r.warehouse && noLocGroup(locsOf(r.warehouse), locWh(r.warehouse));
  const locOk = (r) => autoLocOf(r) || locsOf(r.warehouse).some((l) => l.code === r.loc);
  // Cảnh báo luồng (không chặn lập PO): thiếu kho chung / vị trí / kho Đức Hòa
  const flowWarn = (r) => {
    const w = [];
    if (!r.warehouse) w.push(r.mapWarn || 'Chưa có kho nhập (kho chung)');
    else if (!locOk(r)) w.push(r.want && !r.loc ? `Vị trí "${r.want}" chưa có trong ${groupName(r.warehouse)}` : `Chưa chọn vị trí ở ${groupName(r.warehouse)}${r.pickup ? ` (bảng Điểm lấy cont chưa ghi vị trí cho ${r.pickup})` : ''}`);
    if (!r.to) w.push('Chưa có kho Đức Hòa nhận STO');
    return w;
  };

  const missing = (r) => {
    const m = [];
    if (!r.company) m.push('Pháp nhân');
    if (!r.partyCode) m.push('Nhà cung cấp');
    if (!r.item) m.push('Mã hàng');
    if (!(Number(r.qtyKg) > 0)) m.push('Số lượng');
    if (!(Number(r.fxRate) > 0)) m.push('Tỷ giá');
    return m;
  };
  const picked = (rows || []).filter((r) => r.sel && inDue(r));
  const ready = picked.filter((r) => !missing(r).length);
  // Gộp vào 1 PO: các dòng chọn phải cùng pháp nhân, nhà cung cấp, tỷ giá
  // Mặc định mỗi dòng đã tích = 1 PO; chỉ gộp khi tích "Gộp các dòng đã tích vào 1 PO"
  const groupKey = (r) => (mergeAll ? 'ALL' : `ROW${r.key}`);
  const nPO = new Set(ready.map(groupKey)).size;
  const mergeProblem = mergeAll && ready.length > 1 ? (['company', 'partyCode', 'fxRate'].filter((k) => new Set(ready.map((r) => String(r[k]))).size > 1)
    .map((k) => ({ company: 'pháp nhân', partyCode: 'nhà cung cấp', fxRate: 'tỷ giá' })[k])) : [];
  // Cảnh báo: 1 số cont có nhiều mã hàng
  const contMulti = useMemo(() => {
    const m = new Map();
    for (const r of rows || []) {
      if (!r.contNo) continue;
      if (!m.has(r.contNo)) m.set(r.contNo, new Set());
      m.get(r.contNo).add(r.itemRead || r.item);
    }
    return new Map([...m].filter(([, v]) => v.size > 1).map(([k, v]) => [k, [...v]]));
  }, [rows]);

  const create = async () => {
    if (mergeProblem.length) return setErr(`Không gộp được vào 1 PO: các dòng đã chọn khác ${mergeProblem.join(', ')}. Sửa cho giống nhau hoặc bỏ tích "Gộp vào 1 PO".`);
    setErr(''); setOkMsg(''); setBusy(true);
    const groups = new Map();
    for (const r of ready) {
      const k = groupKey(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const made = [];
    const flowNote = [];
    const errs = [];
    const defs = defaultsOf(headSeen);
    for (const g of groups.values()) {
      const r0 = g[0];
      try {
        const headVals = { ...defs, currency: 'USD', fxRate: Number(r0.fxRate) };
        // Thông tin nhập khẩu (sheet MUA) vào các trường PO có sẵn; ô danh sách chọn theo lựa chọn có sẵn (Da khai → Đã khai)
        for (const k of MUA_HEAD_KEYS) {
          const f = headSeen.find((x) => x.key === k);
          const v = r0.head?.[k];
          if (f && headKeys.has(k) && v !== '' && v != null) headVals[k] = f.type === 'select' ? pickOption(v, f.options) : v;
        }
        const lines = g.map((r) => ({
          item: r.item, itemName: itemName.get(r.item) || r.itemName || '', qtyKg: Math.round(Number(r.qtyKg) * 1000) / 1000,
          dueDate: r.dueDate || '', warehouse: r.warehouse || '', goodsStatus: r.goodsStatus || '', packing: r.packing || '', contNo: r.contNo || '',
          note: [mergeAll && `BCT ${r.bct}`, r.contNo && `Cont ${r.contNo}${r.contType ? ` (${r.contType})` : ''}`].filter(Boolean).join(' · '),
          ...(priceKey && r.price !== '' ? { [priceKey]: Number(r.price) } : {}),
        }));
        const sp = splitSecrets(headSeen, lineSeen, headVals, lines);
        const data = {
          ...sp.head, type: 'PO', orderKind: sp.head.orderKind || 'PON', company: r0.company, date: r0.date || today(),
          partyCode: r0.partyCode, partyName: supName.get(r0.partyCode) || r0.supplierName || '', sales: String(defs.sales || (isSale ? email : '')).trim().toLowerCase(),
          refNo: [...new Set(g.map((r) => r.bct))].join(', '), tolerancePct: Number(defs.tolerancePct) || 0,
          note: `Nhập từ file MUA (COST CONT, điểm lấy cont ${[...new Set(g.map((r) => r.pickup).filter(Boolean))].join(', ') || '?'}, ngày giao ${[...new Set(g.map((r) => fmtDate(r.deliveryDate)).filter(Boolean))].join(', ')})${g.length > 1 && new Set(g.map((r) => r.bct)).size > 1 ? `, gộp BCT ${[...new Set(g.map((r) => r.bct))].join(', ')}` : ''}`,
          lines: sp.lines, ...summarizeLines(sp.lines),
          // Số cont (sheet COST CONT) ghi cả vào ô Số cont phần Vận tải của đơn để form / danh sách / điều phối đều thấy
          transport: { contNo: [...new Set(g.map((r) => r.contNo).filter(Boolean))].join(', ') },
        };
        const id = await createOrder(data, { email, name }, sp.secrets);
        made.push(id);
        // Kế hoạch luồng: kho chung / vị trí của từng dòng, kho Đức Hòa nhận STO, đơn vị vận tải của STO
        const warn = [...new Set(g.flatMap(flowWarn))];
        const cr = g.find((r) => r.carrier) || {};
        await savePortPlan(id, {
          pickup: [...new Set(g.map((r) => r.pickup).filter(Boolean))].join(', '), groupName: [...new Set(g.map((r) => (r.warehouse ? groupName(r.warehouse) : '')).filter(Boolean))].join(', '),
          carrier: cr.carrier || '', carrierName: carriers.find((c) => c.code === cr.carrier)?.name || cr.carrierName || '', carrierRead: [...new Set(g.map((r) => r.carrierRead).filter(Boolean))].join(', '),
          lines: Object.fromEntries(g.map((r, i) => [lineKey(i + 1), { wh: r.warehouse || '', loc: autoLocOf(r) ? locWh(r.warehouse) : locOk(r) ? r.loc : '', autoLoc: autoLocOf(r), want: r.want || r.loc || '', to: r.to || '' }])),
          warn,
        }, { email, name });
        let flowTxt = '';
        if (autoFlow && !warn.length) {
          try {
            const f = await runPortFlow(id, { email, name });
            flowTxt = f.sto.length ? `→ ${f.sto.join(', ')}` : '';
          } catch (e) { flowTxt = `⚠ ${e.message}`; }
        } else if (warn.length) flowTxt = `⚠ ${warn.join('; ')}`;
        flowNote.push(`${id}${flowTxt ? ` ${flowTxt}` : ''}`);
        const keys = new Set(g.map((r) => r.key));
        // Dòng đã lập: bỏ tích, ghi số PO (bảng vẫn mở để lập / gộp tiếp)
        setRows((rs) => rs.map((r) => (keys.has(r.key) ? { ...r, sel: false, madePo: id, madeFlow: flowTxt } : r)));
      } catch (e) { errs.push(`BCT ${r0.bct}: ${e.message}`); }
    }
    setBusy(false);
    if (errs.length && !made.length) return setErr(errs.join(' '));
    if (errs.length) setErr(errs.join(' '));
    if (mergeAll) setMergeAll(false);
    const m = `Đã lập ${made.length} PO từ file MUA: ${flowNote.join('; ')}.${errs.length ? ` Lỗi: ${errs.join(' ')}` : ''}${picked.length > ready.length ? ` Bỏ qua ${picked.length - ready.length} dòng còn thiếu thông tin.` : ''}`;
    setOkMsg(m);
    onDone(m);
  };

  const coOpts = companies.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>);
  const supOpts = suppliers.map((s) => <option key={s.code} value={s.code} data-search={s.fullName || ''}>{s.code} – {s.name}</option>);
  const itemOpts = items.map((s) => <option key={s.code} value={s.code}>{s.code} – {s.name}</option>);
  const tthhOpts = lineSeen.find((f) => f.key === 'goodsStatus')?.options || ['KTC', 'HTC', 'DGC'];
  // Ô chọn kho theo pháp nhân của dòng: VAP chỉ thấy kho VAP, PLA chỉ kho PLA…
  const whOptsOf = (co, keep) => whsForCo(warehouses, co, keep).map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>);
  const rs = rows || [];
  const oneCo = new Set(rs.map((r) => r.company || '')).size === 1 ? rs[0]?.company || '' : '';
  const allWh = rs.length && rs.every((r) => r.warehouse === rs[0].warehouse) ? rs[0].warehouse : '';
  const shown = rs.filter(inDue);
  const allSel = shown.length && shown.every((r) => r.sel || r.madePo);
  const dueOpts = [...rs.reduce((m, r) => m.set(r.deliveryDate || '', (m.get(r.deliveryDate || '') || 0) + 1), new Map())].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const nWarn = picked.filter((r) => flowWarn(r).length).length;
  const actions = (
    <div className="form-actions mua-actions">
      <span className="small grow">Đã tích {picked.length} cont · đủ thông tin {ready.length} · tổng {fmtNum(ready.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0))} kg
        {nWarn > 0 && <> · <b style={{ color: 'var(--amber)' }}>{nWarn} cont thiếu kho chung / vị trí (vẫn lập PO, bổ sung sau)</b></>}</span>
      <label className="inline" title="Lập PO xong: tự ghi phiếu nhập PO tại kho chung / vị trí, lập STO về Kho Đức Hòa và ghi phiếu xuất STO → hàng vào danh sách IB chờ nhập của Kho Đức Hòa">
        <input type="checkbox" checked={autoFlow} onChange={(e) => setAutoFlow(e.target.checked)} /> Tự nhập kho chung + lập STO về Đức Hòa
      </label>
      <label className="inline" title="Lập 1 PO chung cho mọi cont đã tích (phải cùng pháp nhân, nhà cung cấp, tỷ giá); không tích = mỗi dòng 1 PO">
        <input type="checkbox" checked={mergeAll} onChange={(e) => setMergeAll(e.target.checked)} /> <b>Gộp các dòng đã tích vào 1 PO</b>
      </label>
      <button className="btn" onClick={onClose}>{rows?.some((r) => r.madePo) ? 'Đóng' : 'Thôi'}</button>
      <button className="btn primary" disabled={busy || !ready.length || mergeProblem.length > 0} onClick={create}>{busy ? 'Đang lập…' : `✔ Lập ${nPO} PO`}</button>
    </div>
  );

  return (
    <Modal title="📥 Nhập PO từ file MUA (PO vào Kho chung → STO về Kho Đức Hòa)" onClose={onClose} wide cls="mua-import" dirty={() => !!rows && !busy && rows.some((r) => r.sel)}>
      <p className="hint">Chọn file <b>MUA 2026.xlsm</b>. Lấy các cont ở sheet <b>COST CONT</b> có cột <b>ĐIỂM GIAO chứa "ĐỨC HÒA 1"</b> (không phân biệt hoa / thường, dấu, chữ trước / sau; dữ liệu cũ ghi KHO VAP vẫn nhận), tìm sheet <b>MUA</b> theo số <b>BCT</b> để lấy Nhà cung cấp (MÃ NCC), Đơn giá (USD), Tỷ giá. Mỗi dòng đã tích lập <b>1 PO riêng</b>; muốn gộp nhiều dòng vào 1 PO thì tích <b>Gộp các dòng đã tích vào 1 PO</b>. Lập xong bảng vẫn mở để lập / gộp tiếp. <b>Kho nhập PO = Kho chung theo cột ĐIỂM LẤY CONT</b> (bảng <Link to="/dm/contPickups" target="_blank">Điểm lấy cont</Link>, VD CATLAI → Kho Cảng, vị trí CẢNG CÁT LÁI), kho pháp nhân theo pháp nhân của dòng. Lập xong hệ thống <b>tự nhập kho chung, lập STO về Kho Đức Hòa</b> ({MUA_WH.VAP} / {MUA_WH.PLA}) và xuất STO ngay: hàng hiện ở <b>IB chờ nhập</b> của Kho Đức Hòa. Đơn vị vận tải của STO theo cột NHÀ VẬN CHUYỂN (bảng <Link to="/dm/carrierAliases" target="_blank">Tên nhà vận chuyển</Link>). Thiếu kho / vị trí: PO vẫn lập, có cảnh báo ⚠ trên đơn để bổ sung rồi chạy tiếp. Hàng pallet ghi <b>Kiện</b> (loại pallet thủ kho chọn khi nhập), hàng xá ghi <b>Xá</b>. Ô viền đỏ là chưa khớp danh mục: chọn lại hoặc bấm <b>+</b> để thêm mới.</p>
      <div className="filters">
        <button className="btn" disabled={busy || catLoading} onClick={() => fileRef.current.click()}>{catLoading ? 'Đang tải danh mục…' : busy && !rows ? 'Đang đọc…' : '📂 Chọn file Excel'}</button>
        {fileName && <span className="small">{fileName}</span>}
        <MappingLoader groups={groups} carriers={carriers} />
        <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f); e.target.value = ''; }} />
      </div>
      <ErrorBox error={err} />
      {okMsg && <div className="ok-box">✅ {okMsg}</div>}
      {rows && <ContFill rows={rows} existing={existing} />}
      {rows && <LegacyFix rows={rows} existing={existing} dueF={dueF} ctx={{ pickups: pickupMap(pkC.rows), aliases: carrierAliasMap(caC.rows), carriers, groups, warehouses, locations, companies }} />}
      {rows && (
        <>
          <p className="small">Đọc {info.total} dòng COST CONT, có <b>{rows.length}</b> cont giao {info.dest}{dueF ? <>, <b>{shown.length}</b> cont ngày giao {fmtDate(dueF)}</> : ''}.{!rows.length && ' Không có dòng nào để lập PO.'} Tích ô ở cột <b>Chọn</b> (đầu mỗi dòng) để chọn cont, rồi bấm <b>✔ Lập PO</b>.</p>
          {rows.length > 0 && (
            <div className="filters" style={{ alignItems: 'center' }}>
              <label className="inline"><b>Ngày giao (COST CONT):</b>{' '}
                <Select value={dueF} onChange={(e) => setDue(e.target.value)} style={{ minWidth: 200 }}>
                  <option value="">Tất cả ngày ({rows.length} cont)</option>
                  {dueOpts.map(([d, c]) => <option key={d || '-'} value={d}>{d ? fmtDate(d) : '(không ghi ngày)'} – {c} cont</option>)}
                </Select>
              </label>
              <span className="small">Chỉ hiện và lập PO cho cont có NGÀY GIAO đã chọn.</span>
            </div>
          )}
          {info.near?.length > 0 && <div className="warn-box">Có điểm giao gần giống nhưng không khớp: {info.near.map(([v, c]) => <b key={v}>"{v}" ({c} dòng) </b>)}. Sửa lại ô ĐIỂM GIAO trong file cho đúng "{MUA_DESTS[0]}" rồi nhập lại.</div>}
          {!rows.length && !info.near?.length && info.sampleDests?.length > 0 && <div className="warn-box">File không có dòng nào ĐIỂM GIAO = {info.dest}. Các điểm giao nhiều nhất trong file: {info.sampleDests.map(([v, c]) => `"${v}" (${c})`).join(', ')}. Kiểm tra lại có đúng file / đúng sheet COST CONT không.</div>}
          {contMulti.size > 0 && <div className="warn-box">⚠ Có cont nhiều mã hàng: {[...contMulti].map(([c, its]) => `${c} (${its.join(', ')})`).join('; ')}. Kiểm tra lại file trước khi lập PO.</div>}
          {mergeProblem.length > 0 && <div className="warn-box">Không gộp được vào 1 PO: các dòng đã tích khác {mergeProblem.join(', ')}.</div>}
          {rows.length > 0 && actions}
          {rows.length > 0 && (
            <div className="filters" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="inline">Ngày tạo cho tất cả: <input type="date" value={allDate} onChange={(e) => { setAllDate(e.target.value); setAll('date', e.target.value); }} /></label>
              <span className="inline">Kho nhập cho tất cả:</span>
              <WithAdd cat="warehouses" preset={{ name: info.dest, ...(oneCo ? { company: oneCo } : {}) }} onAdded={(id) => setAll('warehouse', id)} style={{ minWidth: 220 }}>
                <Select value={allWh} onChange={(e) => setAll('warehouse', e.target.value)}>
                  <option value="">-- Chọn kho --</option>{whOptsOf(oneCo, allWh)}
                </Select>
              </WithAdd>
              <span className="inline">Ghi đơn giá (USD) vào trường:</span>
              <Select value={priceKey} onChange={(e) => setPriceKey(e.target.value)} style={{ minWidth: 160 }}>
                <option value="">-- Không ghi --</option>
                {priceOpts.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </Select>
              {!priceOpts.length && <span className="small req">PO chưa có trường đơn giá ở dòng hàng: thêm ở Quản lý trường (PO dòng hàng) để lưu đơn giá.</span>}
            </div>
          )}
          {rows.length > 0 && (
            <div className="table-wrap">
              <table className="mua-table">
                <thead><tr>
                  <th className="mua-pick"><label title="Tích / bỏ tích tất cả"><input type="checkbox" checked={!!allSel} onChange={(e) => setAll('sel', e.target.checked)} /> Chọn</label></th>
                  <th>BCT</th><th>Ngày tạo</th><th>Pháp nhân</th><th>Nhà cung cấp</th><th>Tiền tệ</th><th className="num">Đơn giá (USD)</th><th className="num">Tỷ giá (VNĐ)</th>
                  <th>Mã hàng</th><th>Tên hàng</th><th className="num">Số lượng (kg)</th><th>Số cont</th><th title="Theo cột Hàng cầm của COST CONT: Cầm hàng = HTC, Không = KTC">TTHH</th><th title="Theo cột Hình thức vận chuyển: pallet = Kiện (loại pallet thủ kho chọn khi nhập), xá = Xá">Kiện / Xá</th><th title="Cột ĐIỂM LẤY CONT của COST CONT">Điểm lấy cont</th><th>Kho nhập (kho chung)</th><th>Vị trí</th><th title="Kho Đức Hòa nhận STO">STO về kho</th><th title="Cột NHÀ VẬN CHUYỂN → đơn vị vận tải của STO">Đơn vị vận tải</th><th>Ngày giao (ETA)</th><th>Kiểm tra</th>
                </tr></thead>
                <tbody>
                  {shown.map((r) => {
                    const miss = missing(r);
                    const fw = flowWarn(r);
                    const locList = locsOf(r.warehouse);
                    const bad = (k) => (!r[k] ? 'cell-bad' : '');
                    return (
                      <tr key={r.key} className={r.sel ? '' : 'muted'}>
                        <td className="mua-pick"><input type="checkbox" checked={r.sel} disabled={!!r.madePo} title="Tích để lập PO cho cont này" onChange={(e) => setRow(r.key, 'sel', e.target.checked)} /></td>
                        <td className="mono" title={`COST CONT dòng ${r.rowNo}`}>{r.bct}</td>
                        <td><input type="date" value={r.date} onChange={(e) => setRow(r.key, 'date', e.target.value)} /></td>
                        <td className={bad('company')}>
                          <WithAdd cat="companies" preset={{ code: r.companyRead }} onAdded={(id) => setRow(r.key, 'company', id)}>
                            <Select value={r.company} onChange={(e) => setRow(r.key, 'company', e.target.value)}>
                              <option value="">{r.companyRead ? `-- ${r.companyRead} (chưa khớp) --` : '-- Chọn --'}</option>{coOpts}
                            </Select>
                          </WithAdd>
                        </td>
                        <td className={bad('partyCode')} style={{ minWidth: 220 }}>
                          <WithAdd cat="suppliers" preset={{ code: r.supplierRead, name: r.supplierName }} onAdded={(id, rec) => setRow(r.key, 'partyCode', rec?.code || id)}>
                            <Select value={r.partyCode} onChange={(e) => setRow(r.key, 'partyCode', e.target.value)} searchable>
                              <option value="">{r.supplierRead ? `-- ${r.supplierRead} (chưa khớp) --` : '-- Chọn NCC --'}</option>{supOpts}
                            </Select>
                          </WithAdd>
                          {!r.muaFound && <div className="small req">Không thấy BCT ở sheet MUA</div>}
                        </td>
                        <td>USD</td>
                        <td className="num"><input type="number" step="any" value={r.price} onChange={(e) => setRow(r.key, 'price', num(e.target.value))} style={{ width: 80 }} /></td>
                        <td className={`num ${Number(r.fxRate) > 0 ? '' : 'cell-bad'}`}><input type="number" step="any" value={r.fxRate} onChange={(e) => setRow(r.key, 'fxRate', num(e.target.value))} style={{ width: 90 }} /></td>
                        <td className={bad('item')} style={{ minWidth: 200 }}>
                          <WithAdd cat="items" preset={{ code: r.itemRead, name: r.itemName }} onAdded={(id, rec) => setRow(r.key, 'item', rec?.code || id)}>
                            <Select value={r.item} onChange={(e) => setRow(r.key, 'item', e.target.value)} searchable>
                              <option value="">{r.itemRead ? `-- ${r.itemRead} (chưa khớp) --` : '-- Chọn mã hàng --'}</option>{itemOpts}
                            </Select>
                          </WithAdd>
                          {r.item && r.item !== r.itemRead && r.itemHow && r.itemHow !== 'exact' && <div className="small">≈ file ghi {r.itemRead}, kiểm tra</div>}
                        </td>
                        <td style={{ minWidth: 180 }}>{(r.item && itemName.get(r.item)) || r.itemName}</td>
                        <td className="num"><input type="number" step="any" value={r.qtyKg} onChange={(e) => setRow(r.key, 'qtyKg', num(e.target.value))} style={{ width: 90 }} /></td>
                        <td className="mono">{r.contNo}{r.contType && <span className="small"> ({r.contType})</span>}</td>
                        <td>
                          <Select value={r.goodsStatus} onChange={(e) => setRow(r.key, 'goodsStatus', e.target.value)} style={{ width: 80 }}>
                            <option value="">--</option>{tthhOpts.map((o) => <option key={o} value={o}>{o}</option>)}
                          </Select>
                          {r.pledgedRead && <div className="small">{r.pledgedRead}</div>}
                        </td>
                        <td>
                          <Select value={r.packing} onChange={(e) => setRow(r.key, 'packing', e.target.value)} style={{ width: 80 }}>
                            <option value="">--</option><option value="Kiện">Kiện</option><option value="Xá">Xá</option>
                          </Select>
                          {r.packingRead && <div className="small">{r.packingRead}</div>}
                        </td>
                        <td className="mono">{r.pickup || <span className="small req">trống</span>}
                          {r.pickup && !r.warehouse && <WithAdd cat="contPickups" preset={{ code: r.pickup }} onAdded={() => {}} style={{ marginTop: 2 }}><span className="small">thêm vào bảng</span></WithAdd>}</td>
                        <td style={{ minWidth: 170 }} className={r.warehouse ? '' : 'cell-warn'}>
                          <WithAdd cat="warehouses" preset={r.company ? { company: r.company } : undefined} onAdded={(id) => setRow(r.key, 'warehouse', id)}>
                            <Select value={r.warehouse} onChange={(e) => { setRow(r.key, 'warehouse', e.target.value); setRow(r.key, 'loc', ''); }} searchable>
                              <option value="">-- Chọn sau --</option>{whOptsOf(r.company, r.warehouse)}
                            </Select>
                          </WithAdd>
                          {r.warehouse && <div className="small">{groupName(r.warehouse)}</div>}
                        </td>
                        <td style={{ minWidth: 170 }} className={!r.warehouse || locOk(r) ? '' : 'cell-warn'}>
                          {autoLocOf(r) ? <span className="small" title="Kho chung không quản lý vị trí (3PL): tự tạo 1 vị trí chung">Không quản lý vị trí</span> : (
                            <WithAdd cat="locations" preset={{ warehouse: locWh(r.warehouse), code: r.want || '' }} onAdded={(id, rec) => setRow(r.key, 'loc', rec?.code || String(id).split('__').pop())}>
                              <Select value={locOk(r) ? r.loc : ''} onChange={(e) => setRow(r.key, 'loc', e.target.value)} searchable disabled={!r.warehouse}>
                                <option value="">{r.want ? `-- ${r.want} (chưa có) --` : '-- Chọn vị trí --'}</option>
                                {locList.map((l) => <option key={l._id} value={l.code}>{l.code}</option>)}
                              </Select>
                            </WithAdd>
                          )}
                        </td>
                        <td className={r.to ? '' : 'cell-warn'}>
                          <Select value={r.to} onChange={(e) => setRow(r.key, 'to', e.target.value)} style={{ width: 110 }}>
                            <option value="">--</option>{whOptsOf(r.company, r.to)}
                          </Select>
                        </td>
                        <td style={{ minWidth: 150 }}>
                          <WithAdd cat="carriers" preset={{ code: r.carrierMissing || '' }} onAdded={(id) => setRow(r.key, 'carrier', id)}>
                            <Select value={r.carrier} onChange={(e) => setRow(r.key, 'carrier', e.target.value)} searchable>
                              <option value="">--</option>{carriers.map((c) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
                            </Select>
                          </WithAdd>
                          {r.carrierRead && r.carrierRead !== r.carrier && <div className="small">{r.carrierRead}{r.carrierMissing ? ' (chưa khớp)' : ''}</div>}
                        </td>
                        <td><input type="date" value={r.dueDate} onChange={(e) => setRow(r.key, 'dueDate', e.target.value)} /></td>
                        <td>
                          {miss.length ? <span className="badge red">⚠ thiếu {miss.join(', ')}</span> : <span className="badge green">✓ đủ</span>}
                          {contMulti.has(r.contNo) && <div><span className="badge amber" title={contMulti.get(r.contNo).join(', ')}>⚠ Cont {r.contNo} có {contMulti.get(r.contNo).length} mã hàng</span></div>}
                          {fw.length > 0 && !r.madePo && <div><span className="badge amber" title="Vẫn lập PO được; bổ sung rồi bấm ▶ Chạy tiếp trên đơn">⚠ {fw.join('; ')}</span></div>}
                          {r.madePo && <div><span className="badge green">Đã lập {r.madePo}</span>{r.madeFlow && <div className="small">{r.madeFlow}</div>}</div>}
                          {r.dup && !r.madePo && <div><span className="badge amber" title="Tích chọn nếu vẫn muốn lập thêm PO">{r.dup}</span></div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {actions}
        </>
      )}
    </Modal>
  );
}

// 🔄 Bổ sung số cont cho PO đã có (LE 07/12/2026): PO nhập trước đây chưa có số cont / ô Số cont phần Vận tải còn trống.
// Đề xuất theo ghi chú dòng hoặc cont cùng BCT + mã + kg trong file vừa chọn; người dùng xem, bỏ tích dòng không đúng rồi bấm Ghi.
function ContFill({ rows, existing }) {
  const { email, name } = useApp();
  const plan = useMemo(() => planContFill(rows, existing), [rows, existing]);
  const ok = plan.filter((x) => x.cont);
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  if (!plan.length && !msg) return null;
  // Dòng khớp chưa chắc (⚠) mặc định không tích; bấm ô để đổi
  const isOn = (x) => !!x.cont && (x.warn ? off.has(x.key) : !off.has(x.key));
  const flip = (k) => setOff((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const chosen = ok.filter(isOn);
  const apply = async () => {
    setBusy(true); setErr('');
    const byPo = new Map();
    for (const x of chosen) {
      if (!byPo.has(x.poId)) byPo.set(x.poId, {});
      if (!x.head) byPo.get(x.poId)[x.lineNo] = x.cont;
    }
    const done = []; const errs = [];
    for (const [id, lc] of byPo) {
      try { if (await fillOrderConts(id, lc, { email, name })) done.push(id); } catch (e) { errs.push(`${id}: ${e.message}`); }
    }
    setBusy(false);
    setMsg(`Đã bổ sung số cont cho ${done.length} PO${done.length ? `: ${done.join(', ')}` : ''}.`);
    if (errs.length) setErr(errs.join(' '));
    setOff(new Set());
  };
  return (
    <div className="warn-box" style={{ background: '#f4f8fd', borderColor: '#9fb6d3' }}>
      <div className="filters" style={{ alignItems: 'center', margin: 0 }}>
        <b className="grow">🔄 Bổ sung số cont cho PO đã có: {ok.length} dòng tìm được số cont{plan.length > ok.length ? `, ${plan.length - ok.length} dòng chưa chắc` : ''}</b>
        <button type="button" className="btn" onClick={() => setOpen(!open)}>{open ? '▴ Ẩn' : '▾ Xem'}</button>
        {open && <button type="button" className="btn primary" disabled={busy || !chosen.length} onClick={apply}>{busy ? 'Đang ghi…' : `✔ Ghi số cont (${chosen.length})`}</button>}
      </div>
      {msg && <div className="ok-box">✅ {msg}</div>}
      <ErrorBox error={err} />
      {open && plan.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: 320, marginTop: 6 }}>
          <table>
            <thead><tr><th>Ghi</th><th>Số PO</th><th>Số Ecount (BCT)</th><th>Dòng</th><th>Mã hàng</th><th className="num">Số lượng (kg)</th><th>Ngày giao</th><th>Số cont</th><th>Cách khớp</th></tr></thead>
            <tbody>
              {plan.map((x) => (
                <tr key={x.key} className={isOn(x) ? '' : 'muted'}>
                  <td>{x.cont ? <input type="checkbox" checked={isOn(x)} onChange={() => flip(x.key)} /> : ''}</td>
                  <td className="mono">{x.poId}</td><td className="mono">{x.refNo}</td><td>{x.head ? 'Vận tải' : x.lineNo}</td><td className="mono">{x.item}</td>
                  <td className="num">{fmtNum(x.qtyKg)}</td><td>{fmtDate(x.due)}</td>
                  <td className="mono"><b>{x.cont || '–'}</b>{x.contType ? <span className="small"> ({x.contType})</span> : null}</td>
                  <td className={x.warn ? 'req small' : 'small'}>{x.how}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// 🔧 Chuyển PO cũ (lập từ file MUA vào thẳng Kho Đức Hòa) sang luồng đúng (LE 07/12/2026):
//  - PO đã nhập (một phần / đủ): giữ nguyên, chỉ đánh dấu (tồn, pallet ở Đức Hòa không lệch)
//  - PO chưa nhập, ngày giao khác ngày đang lọc: hủy đơn (mở lại được bằng nút Mở lại đơn)
//  - PO chưa nhập, đúng ngày: đổi kho nhập sang Kho chung / vị trí theo ĐIỂM LẤY CONT của cont trong file, rồi nhập kho chung + STO về Đức Hòa
function LegacyFix({ rows, existing, dueF, ctx }) {
  const { email, name } = useApp();
  const user = { email, name };
  const plan = useMemo(() => {
    const byCont = new Map(rows.filter((r) => r.contNo).map((r) => [r.contNo, r]));
    return legacyPlan(existing, dueF).map((x) => {
      if (x.kind !== 'move') return x;
      const co = x.po.company || '';
      const coRead = Object.keys(MUA_WH).find((k) => co.toUpperCase().startsWith(k)) || co;
      const lines = (x.po.lines || []).map((l) => {
        const cont = String(l.contNo || '').toUpperCase() || (String(l.note || '').match(/Cont ([A-Z]{4}\d{6,7})/i)?.[1] || '').toUpperCase() || String(x.po.transport?.contNo || '').split(/[,;]/)[0].trim().toUpperCase();
        const fr = byCont.get(cont);
        if (!fr) return { no: l.no, cont, warn: [cont ? `Cont ${cont} không có trong file` : 'Dòng chưa có số cont'] };
        const rp = resolvePickup({ pickup: fr.pickup, companyRead: coRead, company: co }, { pickups: ctx.pickups, groups: ctx.groups, warehouses: ctx.warehouses, locations: ctx.locations });
        const locs = rp.wh ? ctx.locations.filter((y) => y.warehouse === locWh(rp.wh) || y.warehouse === rp.wh) : [];
        const autoLoc = !!rp.wh && noLocGroup(locs, locWh(rp.wh));
        return { no: l.no, cont, pickup: fr.pickup, wh: rp.wh, loc: autoLoc ? locWh(rp.wh) : rp.loc, autoLoc, want: rp.want, to: rp.to, groupName: rp.groupName, carrierRead: fr.carrierRead,
          warn: rp.warn.filter((w) => !(autoLoc && /vị trí/.test(w))) };
      });
      return { ...x, lines, warn: [...new Set(lines.flatMap((l) => l.warn))] };
    });
  }, [rows, existing, dueF, ctx]);
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  if (!plan.length && !msg) return null;
  // Hủy đơn khác ngày giao: mặc định chỉ tích đơn lập hôm nay (lần nhập sai); đơn cũ hơn để người dùng tự xem
  const madeToday = (o) => String(o.date || '') === today() || String(o.createdAt || '').slice(0, 10) === today();
  const isOn = (x) => tick[x.po.id] ?? (x.kind === 'move' ? !x.warn.length : x.kind === 'other-day' ? madeToday(x.po) : true);
  const chosen = plan.filter(isOn);
  const n = (k) => plan.filter((x) => x.kind === k).length;
  const label = { received: 'Đã nhập Đức Hòa: giữ nguyên, đánh dấu', 'other-day': `Ngày giao khác ${fmtDate(dueF)}: hủy đơn`, move: 'Chưa nhập: chuyển sang Kho chung + STO' };
  const apply = async () => {
    setBusy(true); setErr(''); setMsg('');
    const done = { keep: [], cancel: [], move: [] }; const errs = [];
    for (const x of chosen) {
      const id = x.po.id;
      try {
        if (x.kind === 'received') {
          await savePortPlan(id, { keep: true, keepNote: `Đã nhập ${fmtNum(x.got)} kg vào kho ${x.po.warehouse || ''} trước khi đổi luồng (giữ nguyên)` }, user);
          done.keep.push(id);
        } else if (x.kind === 'other-day') {
          await setOrderState(id, 'cancel', `Nhập file MUA sai: ngày giao ${fmtDate(x.due)} không phải ${fmtDate(dueF)}`, user);
          done.cancel.push(id);
        } else {
          const aliases = ctx.aliases; const cr = resolveCarrier(x.lines.find((l) => l.carrierRead)?.carrierRead, aliases, ctx.carriers);
          await savePortPlan(id, {
            pickup: [...new Set(x.lines.map((l) => l.pickup).filter(Boolean))].join(', '), groupName: [...new Set(x.lines.map((l) => l.groupName).filter(Boolean))].join(', '),
            carrier: cr?.carrier || '', carrierName: cr?.carrierName || '', migrated: true,
            lines: Object.fromEntries(x.lines.map((l) => [lineKey(l.no), { wh: l.wh || '', loc: l.loc || '', autoLoc: !!l.autoLoc, want: l.want || '', to: l.to || '' }])),
            warn: x.warn,
          }, user);
          if (!x.warn.length) await runPortFlow(id, user);
          done.move.push(id);
        }
      } catch (e) { errs.push(`${id}: ${e.message}`); }
    }
    setBusy(false); setTick({});
    setMsg([done.move.length && `Chuyển luồng ${done.move.length} PO: ${done.move.join(', ')}`, done.cancel.length && `Hủy ${done.cancel.length} PO: ${done.cancel.join(', ')}`,
      done.keep.length && `Đánh dấu giữ nguyên ${done.keep.length} PO: ${done.keep.join(', ')}`].filter(Boolean).join('. ') + '.');
    if (errs.length) setErr(errs.join(' '));
  };
  return (
    <div className="warn-box" style={{ background: '#fff8ec' }}>
      <div className="filters" style={{ alignItems: 'center', margin: 0 }}>
        <b className="grow">🔧 PO cũ lập thẳng vào Kho Đức Hòa: {plan.length} đơn ({n('move')} chuyển luồng, {n('other-day')} khác ngày giao, {n('received')} đã nhập)</b>
        <button type="button" className="btn" onClick={() => setOpen(!open)}>{open ? '▴ Ẩn' : '▾ Xem'}</button>
        {open && <button type="button" className="btn primary" disabled={busy || !chosen.length} onClick={apply}>{busy ? 'Đang làm…' : `✔ Thực hiện (${chosen.length})`}</button>}
      </div>
      {msg && <div className="ok-box">✅ {msg}</div>}
      <ErrorBox error={err} />
      {open && plan.length > 0 && (
        <>
          <p className="small" style={{ margin: '6px 0' }}>Xem từng đơn, bỏ tích đơn không muốn làm rồi bấm <b>✔ Thực hiện</b>. Đơn đã hủy mở lại được bằng nút <b>Mở lại đơn</b> trong chi tiết đơn.</p>
          <div className="table-wrap" style={{ maxHeight: 360 }}>
            <table>
              <thead><tr><th>Làm</th><th>Số PO</th><th>Số Ecount</th><th>Pháp nhân</th><th>Mã hàng</th><th className="num">Số lượng (kg)</th><th>Ngày giao</th><th>Kho hiện tại</th><th>Việc sẽ làm</th><th>Kho chung / vị trí mới</th></tr></thead>
              <tbody>
                {plan.map((x) => (
                  <tr key={x.po.id} className={isOn(x) ? '' : 'muted'}>
                    <td><input type="checkbox" checked={isOn(x)} onChange={(e) => setTick((t) => ({ ...t, [x.po.id]: e.target.checked }))} /></td>
                    <td className="mono">{x.po.id}</td><td className="mono">{x.po.refNo}</td><td>{x.po.company}</td>
                    <td className="mono">{[...new Set((x.po.lines || []).map((l) => l.item))].join(', ')}</td>
                    <td className="num">{fmtNum((x.po.lines || []).reduce((a, l) => a + (Number(l.qtyKg) || 0), 0))}{x.got > 0 && <div className="small">đã nhập {fmtNum(x.got)}</div>}</td>
                    <td>{fmtDate(x.due)}</td><td>{x.po.warehouse || [...new Set((x.po.lines || []).map((l) => l.warehouse))].join(', ')}</td>
                    <td><span className={`badge ${x.kind === 'move' ? 'green' : x.kind === 'other-day' ? 'red' : ''}`}>{label[x.kind]}</span>{x.kind === 'other-day' && !madeToday(x.po) && <div className="small">Đơn lập ngày {fmtDate(x.po.date)}: kiểm tra trước khi hủy</div>}</td>
                    <td className="small">{x.kind === 'move' && x.lines.map((l) => <div key={l.no}>{l.pickup ? `${l.pickup} → ` : ''}{l.wh ? `${l.wh} · ${l.autoLoc ? 'không quản lý vị trí' : l.loc || '?'}` : ''}{l.to ? ` · STO về ${l.to}` : ''}
                      {l.warn.length > 0 && <div style={{ color: 'var(--amber)' }}>⚠ {l.warn.join('; ')}</div>}</div>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// Nạp file KHO - VANTAI.xlsx (2 sheet: Kho - Vị trí, Vận tải) vào 2 bảng Điểm lấy cont và Tên nhà vận chuyển
function MappingLoader({ groups, carriers }) {
  const { email, isAdmin } = useApp();
  const ref = useRef();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  if (!isAdmin) return null;
  const load = async (file) => {
    setBusy(true); setMsg('');
    try {
      const r = await importMappingFile(file, { groups, carriers, email });
      setMsg(`Đã nạp ${r.pickups} điểm lấy cont, ${r.carriers} nhà vận chuyển.${r.warn.length ? ` ⚠ ${r.warn.join('; ')}` : ''}`);
    } catch (e) { setMsg(`Lỗi: ${e.message}`); }
    setBusy(false);
  };
  return (
    <>
      <button className="btn" disabled={busy} title="Nạp file KHO - VANTAI.xlsx: sheet Kho - Vị trí (ĐIỂM LẤY CONT, KHO CHUNG, VỊ TRÍ HỆ THỐNG) và sheet Vận tải (NHÀ VẬN CHUYỂN, Vận chuyển hệ thống). Dòng đã có thì cập nhật" onClick={() => ref.current.click()}>
        {busy ? 'Đang nạp…' : '🗂 Nạp bảng điểm lấy cont / nhà vận chuyển'}</button>
      <input ref={ref} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f); e.target.value = ''; }} />
      {msg && <span className="small">{msg}</span>}
    </>
  );
}
