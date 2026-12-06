import { useEffect, useMemo, useRef, useState } from 'react';
import { useCollection, useOrders } from '../lib/hooks';
import { fmtNum } from '../lib/utils';
import { ecountWarehouse, matchItem, matchParty, ocrImage, parseSlip } from '../lib/docScan';
import { ErrorBox, Modal } from './ui';
import { QuickAdd, WithAdd } from './FormTools';
import Select from './Select';

// Lập đơn từ ảnh chụp phiếu Ecount (dùng song song Ecount + hệ thống này ở kho Đức Hòa):
//  - Biên bản giao hàng (PXK…)          → SO  (khách = Công ty mua, công ty xuất = Công ty bán)
//  - Phiếu đề nghị nhập kho (PCK / PNK…) → PO  (công ty = "Đề nghị nhập hàng cho công ty", kho = "Kho nhập")
//                                         hoặc STO nếu hàng chuyển từ một kho khác đang quản lý trên hệ thống
// Dán ảnh (Ctrl+V) / kéo thả / chọn file → đọc ảnh → mở form đơn nháp đã điền sẵn để kiểm tra, sửa rồi mới lưu.
// Vị trí nhập / xuất chọn ở bước lập phiếu nhập / xuất kho, không chọn trên đơn.
export const SCAN_KINDS = { BBGH: 'Biên bản giao hàng', DNNK: 'Phiếu đề nghị nhập kho' };

// Chỉ lấy những thông tin người dùng đánh dấu trên phiếu (LE, 04/12/2026), phần còn lại người dùng tự nhập
// vì mỗi phiếu ghi khác nhau:
//  - Biên bản giao hàng → SO: Công ty bán (pháp nhân), Công ty mua (khách hàng), Mã hàng, Tên hàng, Đơn vị, Số lượng.
//  - Phiếu đề nghị nhập kho → PO: "Đề nghị nhập hàng cho công ty" (pháp nhân), Số xe/cont, Mã hàng, Tên hàng, Số lượng (kg).
// Ngày đơn = hôm nay (mặc định của form); số phiếu Ecount chỉ giữ ngầm để cảnh báo lập trùng.
export function buildDraft(scan, target, cat, extra = {}) {
  const sell = scan.kind === 'BBGH';
  const coM = matchParty(sell ? scan.seller : { name: scan.toCompany }, cat.companies);
  const company = coM.rec?.code || '';
  const partyM = target === 'SO' && sell ? matchParty(scan.buyer, cat.soldto) : { rec: null, how: '' };
  // Phiếu đề nghị nhập kho → PO: Kho nhập theo ô "Kho nhập" (VAP - KHO ĐỨC HÒA 1 → VAPD, PLA - KHO ĐỨC HÒA 1 → PLAD)
  const inWh = !sell && target === 'PO' && scan.warehouse ? ecountWarehouse(scan.warehouse, cat.warehouses || [])?.code || '' : '';
  const lines = scan.lines.map((l) => {
    const m = matchItem(l, cat.items);
    return {
      item: m.rec?.code || '', itemName: m.rec?.name || l.name || '', qtyKg: l.qtyKg ?? '',
      ...(target === 'STO' ? { fromWarehouse: extra.fromWh || '' } : {}),
      ...(inWh ? { warehouse: inWh } : {}),
    };
  });
  return {
    type: target, scan, imageUrl: extra.imageUrl || '', fromText: !!extra.fromText,
    match: { company: coM.how, party: partyM.how },
    head: {
      company, partyCode: partyM.rec?.code || '', partyName: partyM.rec?.name || '',
      ecount: {
        doc: scan.kind || '', slipNo: scan.slipNo || '',
        // Số xe/cont chỉ lấy ở Phiếu đề nghị nhập kho
        plate: sell ? '' : scan.plate || '',
        scannedAt: new Date().toISOString(),
      },
    },
    lines: lines.length ? lines : undefined,
  };
}

// Nút + hộp dán ảnh. want: loại đơn đang xem (SO / PO / STO) để gợi ý
export function ScanButton({ want = 'SO', onDraft, autoOpen = false, onAutoDone }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (autoOpen) { setOpen(true); onAutoDone?.(); } }, [autoOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <button type="button" className="btn" title="Dán ảnh chụp Biên bản giao hàng (→ SO) hoặc Phiếu đề nghị nhập kho (→ PO) của Ecount" onClick={() => setOpen(true)}>📷 Từ ảnh phiếu Ecount</button>
      {open && <ScanModal want={want} onClose={() => setOpen(false)} onDraft={(ds) => { setOpen(false); onDraft(ds); }} />}
    </>
  );
}

// Gộp các phiếu đọc được cùng 1 đơn (cùng pháp nhân, cùng khách / NCC, cùng loại đơn) thành 1 đơn nháp:
// dòng hàng nối tiếp nhau, số phiếu Ecount ghép lại. Ảnh của 2 pháp nhân khác nhau → 2 đơn riêng.
export function mergeDrafts(ds) {
  if (ds.length === 1) return ds[0];
  const [f] = ds;
  const slipNos = [...new Set(ds.map((d) => d.scan.slipNo).filter(Boolean))];
  const lines = ds.flatMap((d) => d.lines || d.scan.lines.map(() => ({})));
  const totals = ds.map((d) => d.scan.total?.qty);
  const scan = { ...f.scan, slipNo: slipNos.join(', '), lines: ds.flatMap((d) => d.scan.lines),
    total: totals.every((x) => x != null) ? { qty: totals.reduce((a, x) => a + x, 0) } : undefined,
    plate: ds.map((d) => d.scan.plate).find(Boolean) || '' };
  const head = { ...f.head };
  for (const d of ds.slice(1)) for (const [k, v] of Object.entries(d.head)) if (k !== 'ecount' && (head[k] === '' || head[k] == null) && v) head[k] = v;
  head.ecount = { ...f.head.ecount, slipNo: slipNos.join(', '), slipNos, plate: ds.map((d) => d.head.ecount?.plate).find(Boolean) || '' };
  return { ...f, scan, head, lines: lines.length ? lines : undefined, imageUrls: ds.map((d) => d.imageUrl).filter(Boolean), imageUrl: f.imageUrl,
    match: { company: ds.find((d) => d.match.company)?.match.company || '', party: ds.find((d) => d.match.party)?.match.party || '' } };
}
const guessTarget = (s, want) => (s.kind === 'DNNK' ? (want === 'STO' ? 'STO' : 'PO') : s.kind === 'BBGH' ? 'SO' : want);

// Dán / kéo thả / chọn NHIỀU ảnh (VD phiếu Ecount có hàng của 2 pháp nhân → 2 ảnh), đọc lần lượt từng ảnh,
// tự chia nhóm theo pháp nhân + khách / NCC + loại đơn (sửa được cột "Thuộc đơn"), rồi bấm ✅ Tạo đơn:
// mỗi nhóm thành 1 đơn nháp, mở lần lượt để kiểm tra rồi Lập đơn.
export function ScanModal({ want = 'SO', onClose, onDraft }) {
  const [shots, setShots] = useState([]); // { id, url, blob, text, scan, err, busy, target, fromWh, group }
  const [text, setText] = useState('');
  const [prog, setProg] = useState(null);
  const [err, setErr] = useState('');
  const fileRef = useRef();
  const queue = useRef(Promise.resolve());
  const seq = useRef(0);
  const cat = {
    companies: useCollection('companies').rows, soldto: useCollection('soldto').rows,
    items: useCollection('items').rows, warehouses: useCollection('warehouses').rows.filter((w) => w.active !== false).sort((a, b) => a.code.localeCompare(b.code)),
  };
  const patch = (id, p) => setShots((ss) => ss.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const addImage = (blob) => {
    seq.current += 1;
    const id = seq.current;
    const url = URL.createObjectURL(blob);
    setShots((ss) => [...ss, { id, url, blob, busy: true, target: want, fromWh: '' }]);
    // Đọc lần lượt (OCR nặng): ảnh sau chờ ảnh trước
    queue.current = queue.current.then(async () => {
      setProg({ id, stage: 'Bắt đầu…', pct: 0 });
      try {
        const r = await ocrImage(blob, (x) => setProg({ id, ...x }));
        const sc = parseSlip(r);
        if (!sc.kind && !sc.lines.length) throw new Error('Không nhận ra phiếu Ecount trong ảnh. Chụp rõ cả tiêu đề phiếu và bảng hàng hóa.');
        patch(id, { scan: sc, busy: false, target: guessTarget(sc, want) });
      } catch (e) { patch(id, { err: e.message || String(e), busy: false }); }
      setProg(null);
    });
  };
  const addText = (t) => {
    setErr('');
    const sc = parseSlip({ text: t });
    if (!sc.kind && !sc.lines.length) return setErr('Không nhận ra nội dung phiếu trong chữ đã dán.');
    seq.current += 1;
    setShots((ss) => [...ss, { id: seq.current, text: t, scan: sc, target: guessTarget(sc, want), fromWh: '' }]);
    setText('');
  };
  // Ctrl+V ở bất kỳ đâu trong hộp: mỗi lần dán thêm 1 ảnh (dán nhiều lần được); chữ copy từ trang in Ecount → đọc chữ
  useEffect(() => {
    const h = (e) => {
      const items = [...(e.clipboardData?.items || [])];
      const ims = items.filter((i) => i.type.startsWith('image/'));
      if (ims.length) { e.preventDefault(); ims.forEach((im) => addImage(im.getAsFile())); return; }
      if (e.target?.tagName === 'TEXTAREA' || e.target?.tagName === 'INPUT') return;
      const t = e.clipboardData?.getData('text/plain');
      if (t && t.trim()) { e.preventDefault(); addText(t); }
    };
    window.addEventListener('paste', h);
    return () => window.removeEventListener('paste', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const urls = useRef([]);
  urls.current = shots.map((x) => x.url).filter(Boolean);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const onDrop = (e) => {
    e.preventDefault();
    [...(e.dataTransfer?.files || [])].filter((x) => x.type.startsWith('image/')).forEach(addImage);
  };
  const remove = (id) => setShots((ss) => ss.filter((x) => x.id !== id));

  // Nhóm tự động: loại đơn + pháp nhân đọc được + khách (SO) → số đơn 1, 2, 3…; người dùng chọn lại được
  const ready = shots.filter((x) => x.scan && !x.err);
  const autoKey = (x) => {
    const sell = x.scan.kind === 'BBGH';
    const co = matchParty(sell ? x.scan.seller : { name: x.scan.toCompany }, cat.companies).rec?.code || (sell ? x.scan.seller?.name : x.scan.toCompany) || '?';
    const party = x.target === 'SO' && sell ? matchParty(x.scan.buyer, cat.soldto).rec?.code || x.scan.buyer?.name || '' : '';
    return `${x.target}|${co}|${party}|${x.target === 'STO' ? x.fromWh : ''}`;
  };
  const keys = [];
  const groupOf = (x) => {
    if (x.group) return x.group;
    const k = autoKey(x);
    if (!keys.includes(k)) keys.push(k);
    return keys.indexOf(k) + 1;
  };
  const withGroup = ready.map((x) => ({ ...x, g: groupOf(x) }));
  const nGroups = Math.max(0, ...withGroup.map((x) => x.g));
  const groups = [...new Set(withGroup.map((x) => x.g))].sort((a, b) => a - b).map((g) => withGroup.filter((x) => x.g === g));
  const busy = shots.some((x) => x.busy);

  const create = () => {
    setErr('');
    for (const grp of groups) {
      if (new Set(grp.map((x) => x.target)).size > 1) return setErr(`Đơn ${grp[0].g}: các ảnh trong cùng 1 đơn phải cùng loại (SO / PO / STO).`);
      if (grp[0].target === 'STO' && !grp.some((x) => x.fromWh)) return setErr(`Đơn ${grp[0].g} (STO): chọn kho xuất.`);
    }
    const drafts = groups.map((grp) => {
      const fromWh = grp.map((x) => x.fromWh).find(Boolean) || '';
      const ds = grp.map((x) => ({ ...buildDraft(x.scan, grp[0].target, cat, { fromWh, imageUrl: x.url || '', fromText: !x.url }), imageBlob: x.blob || null }));
      return mergeDrafts(ds);
    });
    onDraft(drafts.map((d, i) => ({ ...d, seq: i + 1, count: drafts.length })));
  };
  const sumKg = (sc) => sc.lines.reduce((a, l) => a + (Number(l.qtyKg) || 0), 0);
  const coRead = (sc) => (sc.kind === 'BBGH' ? sc.seller?.name : sc.toCompany) || '?';

  return (
    <Modal title="📷 Lập đơn từ ảnh phiếu Ecount" onClose={onClose} wide>
      <div className="scan-drop" onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onClick={() => fileRef.current?.click()} style={shots.length ? { padding: 12 } : undefined}>
        <div>
          {!shots.length && <div style={{ fontSize: 32 }}>📋</div>}
          <b>Dán ảnh chụp phiếu (Ctrl+V), dán tiếp ảnh thứ 2, 3…</b>, kéo thả nhiều ảnh vào đây, hoặc bấm để chọn file ảnh
          <div className="small" style={{ marginTop: 6 }}>Biên bản giao hàng → <b>SO</b> · Phiếu đề nghị nhập kho → <b>PO</b> (hoặc STO). Ảnh của <b>pháp nhân khác nhau</b> tự tách thành đơn riêng. Dán xong hết bấm <b>✅ Tạo đơn</b>.</div>
        </div>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { [...(e.target.files || [])].forEach(addImage); e.target.value = ''; }} />
      </div>
      <details style={{ margin: '8px 0' }}>
        <summary className="small">Hoặc dán chữ copy từ trang in của Ecount (Ctrl+A, Ctrl+C trên trang phiếu)</summary>
        <textarea rows={5} style={{ width: '100%' }} value={text} placeholder="Dán nội dung phiếu vào đây…" onChange={(e) => setText(e.target.value)} />
        <button type="button" className="btn sm" disabled={!text.trim()} onClick={() => addText(text)}>Đọc chữ đã dán</button>
      </details>
      {shots.length > 0 && (
        <div className="table-wrap" style={{ marginBottom: 8 }}>
          <table>
            <thead><tr><th>Ảnh</th><th>Phiếu đọc được</th><th>Pháp nhân (ảnh)</th><th>{'Khách / nhập cho'}</th><th className="num">Hàng hóa</th><th>Lập thành</th><th title="Ảnh cùng số thì gộp chung 1 đơn">Thuộc đơn</th><th></th></tr></thead>
            <tbody>
              {shots.map((x) => {
                const g = withGroup.find((y) => y.id === x.id)?.g;
                const sc = x.scan;
                return (
                  <tr key={x.id}>
                    <td>{x.url ? <a href={x.url} target="_blank" rel="noreferrer"><img src={x.url} alt="" style={{ width: 90, maxHeight: 60, objectFit: 'cover', border: '1px solid var(--line, #ddd)' }} /></a> : <span className="small">chữ dán</span>}</td>
                    <td>{x.busy ? <span className="small">{prog?.id === x.id ? `${prog.stage} ${prog.pct ? `${prog.pct}%` : ''}` : '⏳ Chờ đọc…'}</span>
                      : x.err ? <span className="req small">{x.err}</span>
                      : <>{SCAN_KINDS[sc.kind] || 'Phiếu chưa rõ loại'} {sc.slipNo && <b className="mono">{sc.slipNo}</b>}</>}</td>
                    <td>{sc ? coRead(sc) : ''}</td>
                    <td>{sc ? (sc.kind === 'BBGH' ? sc.buyer?.name || '?' : sc.plate ? `xe/cont ${sc.plate}` : '') : ''}</td>
                    <td className="num">{sc ? `${sc.lines.length} dòng · ${fmtNum(sumKg(sc), 2)} kg` : ''}</td>
                    <td>{sc && !x.err && <>
                      <Select value={x.target} onChange={(e) => patch(x.id, { target: e.target.value })}>
                        <option value="SO">SO</option><option value="PO">PO</option><option value="STO">STO</option>
                      </Select>
                      {x.target === 'STO' && (
                        <WithAdd cat="warehouses" onAdded={(id) => patch(x.id, { fromWh: id })}>
                          <Select value={x.fromWh} onChange={(e) => patch(x.id, { fromWh: e.target.value })}>
                            <option value="">-- Kho xuất --</option>
                            {cat.warehouses.map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
                          </Select>
                        </WithAdd>
                      )}
                      {sc.kind === 'BBGH' && x.target !== 'SO' && <div className="small req">Biên bản giao hàng thường lập SO.</div>}
                      {sc.kind === 'DNNK' && x.target === 'SO' && <div className="small req">Đề nghị nhập kho thường lập PO / STO.</div>}
                    </>}</td>
                    <td>{g && (
                      <Select value={g} onChange={(e) => patch(x.id, { group: Number(e.target.value) })}>
                        {Array.from({ length: Math.max(nGroups + 1, g) }, (_, k) => k + 1).map((k) => <option key={k} value={k}>Đơn {k}</option>)}
                      </Select>
                    )}</td>
                    <td><button type="button" className="btn ghost sm" title="Bỏ ảnh này" onClick={() => remove(x.id)}>✕</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ErrorBox error={err} />
      {groups.length > 0 && (
        <div className="hint" style={{ marginBottom: 8 }}>
          Sẽ tạo <b>{groups.length}</b> đơn nháp: {groups.map((grp) => `Đơn ${grp[0].g}: ${grp[0].target} · ${coRead(grp[0].scan)} · ${grp.length} ảnh · ${fmtNum(grp.reduce((a, x) => a + sumKg(x.scan), 0), 2)} kg`).join(' | ')}.
          {' '}Chỉ lấy pháp nhân, khách / NCC, mã hàng, số lượng (và số xe ở phiếu nhập); <b>không lấy giá bán</b>. Các đơn mở lần lượt để kiểm tra rồi bấm <b>Lập đơn</b>.
        </div>
      )}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>Thôi</button>
        <button type="button" className="btn primary" disabled={busy || !groups.length} onClick={create}>{busy ? '⏳ Đang đọc ảnh…' : `✅ Tạo ${groups.length > 1 ? `${groups.length} đơn` : 'đơn'}`}</button>
      </div>
    </Modal>
  );
}
// Bảng đối chiếu trên form đơn nháp: ảnh gốc + từng thông tin đọc được, khớp danh mục chưa, nút (+) thêm nhanh khi chưa có
const HOW = {
  exact: ['green', '✓ khớp'], tax: ['green', '✓ khớp MST'], ocr: ['amber', '≈ đoán (ảnh mờ)'], near: ['amber', '≈ gần đúng, kiểm tra'],
  name: ['amber', '≈ theo tên, kiểm tra'], last: ['blue', 'theo lần trước'], dh: ['blue', 'kho Đức Hòa'], read: ['green', '✓ theo phiếu'], '': ['red', '⚠ chưa khớp'],
};
const Tag = ({ how }) => { const [c, l] = HOW[how] || HOW['']; return <span className={`badge ${c}`}>{l}</span>; };

export function ScanPanel({ draft, type, h, setH, setHead, lines, setLine, party }) {
  const scan = draft.scan;
  const items = useCollection('items').rows;
  const companies = useCollection('companies').rows;
  const { rows: orders } = useOrders(type);
  const [show, setShow] = useState(true);
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const e = h.ecount || {};
  const setE = (k, v) => setH((x) => ({ ...x, ecount: { ...(x.ecount || {}), [k]: v } }));
  // Trùng: cùng số phiếu Ecount đã lập đơn (chưa hủy)
  const mySlips = e.slipNos?.length ? e.slipNos : e.slipNo ? [e.slipNo] : [];
  const dupSlip = mySlips.length ? orders.filter((o) => o.status !== 'cancelled' && (o.ecount?.slipNos || [o.ecount?.slipNo]).some((x) => x && mySlips.includes(x))) : [];

  const sell = scan.kind === 'BBGH';
  const coRead = sell ? scan.seller : { name: scan.toCompany };
  const partyRead = sell ? scan.buyer : null;
  const partyOk = !!party(h.partyCode);
  const coOk = companies.some((c) => c.code === h.company);
  const sumKg = lines.reduce((s, l) => s + (Number(l.qtyKg) || 0), 0);

  return (
    <div className="so-section scan-panel">
      <div className="section-head">
        <span className="grow">📷 Đối chiếu với {SCAN_KINDS[scan.kind] || 'phiếu'} Ecount {e.slipNo && <b className="mono">{e.slipNo}</b>} <span className="small" style={{ fontWeight: 400 }}>· chỉ lấy các ô dưới đây, ô khác bạn tự nhập</span></span>
        <button type="button" className="btn ghost sm" onClick={() => setShow(!show)}>{show ? 'Thu gọn' : 'Mở'}</button>
      </div>
      {dupSlip.length > 0 && <div className="warn-box">⚠ Phiếu Ecount <b>{e.slipNo}</b> đã lập đơn {dupSlip.map((o) => o.id).join(', ')}. Lập nữa sẽ bị trùng.</div>}
      {show && (
        <div className="scan-grid">
          {(draft.imageUrls || [draft.imageUrl]).filter(Boolean).map((u, k) => <a key={u} className="scan-thumb" href={u} target="_blank" rel="noreferrer" title={`Mở ảnh ${k + 1}`}><img src={u} alt={`Ảnh phiếu Ecount ${k + 1}`} /></a>)}
          <table className="kv-table">
            <tbody>
              <tr><th>{sell ? 'Công ty bán (pháp nhân)' : 'Nhập hàng cho công ty (pháp nhân)'}</th><td>{coRead?.name || '?'} {coOk ? <Tag how={draft.match.company || 'exact'} /> : <><Tag how="" /> <span className="small">chọn ở ô Công ty</span></>}</td></tr>
              {sell && type === 'SO' && (
                <tr><th>Công ty mua (khách hàng)</th><td>
                  {partyRead?.name || '?'}{partyRead?.taxCode && <span className="small"> · MST {partyRead.taxCode}</span>}{' '}
                  {partyOk ? <Tag how={h.partyCode && draft.head.partyCode === h.partyCode ? draft.match.party || 'exact' : 'exact'} /> : partyRead?.name && (
                    <span className="nowrap"><Tag how="" /> Thêm khách hàng này: <QuickAdd catKey="soldto" preset={{ name: partyRead.name, taxCode: partyRead.taxCode || '', address: partyRead.address || '' }} onAdded={(id, r) => setHead('partyCode', r?.code || id, r)} /></span>
                  )}
                </td></tr>
              )}
              {!sell && (
                <tr><th>Số xe / cont <span className="small">(điền sẵn vào phiếu nhập kho)</span></th><td>
                  <input value={e.plate || ''} placeholder="Số xe / cont" onChange={(ev) => setE('plate', ev.target.value.toUpperCase())} style={{ width: 160 }} />
                  {scan.plate && e.plate !== scan.plate && <span className="small"> ảnh đọc: {scan.plate}</span>}
                </td></tr>
              )}
              {!sell && type === 'PO' && (
                <tr><th>Kho nhập</th><td>{scan.warehouse || '?'} {lines.some((l) => l.warehouse)
                  ? <><Tag how="exact" /> <span className="small">→ kho <b>{[...new Set(lines.map((l) => l.warehouse).filter(Boolean))].join(', ')}</b> ở dòng hàng</span></>
                  : <><Tag how="" /> <span className="small">chọn ở cột Kho nhập</span></>}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {show && (
        <table className="kv-table scan-lines">
          <thead><tr><th>#</th><th>Mã hàng (ảnh)</th><th>Tên hàng (ảnh)</th>{sell && <th>Đơn vị (ảnh)</th>}<th className="num">Số lượng kg (ảnh)</th><th>Khớp mã hàng trên đơn</th></tr></thead>
          <tbody>
            {scan.lines.map((r, i) => {
              const l = lines[i];
              const it = l && itemMap.get(l.item);
              const m = matchItem(r, items);
              const how = !it ? '' : m.rec?.code === l.item ? m.how : 'exact';
              const tan = /^t[aấ]n$/i.test(r.unit || '');
              return (
                <tr key={i}>
                  <td>{i + 1}</td><td className="mono">{r.code || '?'}{r.code2 && r.code2 !== r.code ? <span className="small"> / {r.code2}</span> : ''}</td><td>{r.name}</td>
                  {sell && <td>{r.unit || <span className="small">KG</span>}{tan && <span className="small"> (đã đổi ra kg)</span>}</td>}
                  <td className="num">{r.qtyKg == null ? <span className="req">?</span> : fmtNum(r.qtyKg, 2)}{r.qtyRead !== undefined && <span className="badge amber" title="Số kg ở dòng đọc không rõ, lấy theo Tổng cộng">theo Tổng cộng</span>}</td>
                  <td>{!l ? <span className="small">dòng đã xóa</span> : it ? <><b className="mono">{l.item}</b> <Tag how={how} /></> : (
                    <span className="nowrap"><Tag how="" /> Thêm mã hàng: <QuickAdd catKey="items" preset={{ code: (r.code2 || r.code || '').toUpperCase(), name: r.name || '' }} onAdded={(id, rec) => setLine(i, 'item', rec?.code || id, rec)} /></span>
                  )}</td>
                </tr>
              );
            })}
            {scan.total?.qty != null && (
              <tr><td></td><td colSpan={sell ? 3 : 2}><b>Tổng cộng (ảnh)</b></td><td className="num"><b>{fmtNum(scan.total.qty, 2)}</b></td>
                <td>{Math.abs(scan.total.qty - sumKg) < 0.001 ? <span className="badge green">✓ tổng kg trên đơn khớp phiếu</span> : <span className="badge red">⚠ tổng trên đơn {fmtNum(sumKg, 2)} kg ≠ phiếu</span>}</td></tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
