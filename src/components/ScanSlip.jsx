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
      {open && <ScanModal want={want} onClose={() => setOpen(false)} onDraft={(d) => { setOpen(false); onDraft(d); }} />}
    </>
  );
}

export function ScanModal({ want = 'SO', onClose, onDraft }) {
  const [img, setImg] = useState(null); // { blob, url }
  const [text, setText] = useState('');
  const [prog, setProg] = useState(null);
  const [scan, setScan] = useState(null);
  const [err, setErr] = useState('');
  const [target, setTarget] = useState('');
  const [fromWh, setFromWh] = useState('');
  const fileRef = useRef();
  const cat = {
    companies: useCollection('companies').rows, soldto: useCollection('soldto').rows,
    items: useCollection('items').rows, warehouses: useCollection('warehouses').rows.filter((w) => w.active !== false).sort((a, b) => a.code.localeCompare(b.code)),
  };

  const runImage = async (blob) => {
    setErr(''); setScan(null); setText('');
    const url = URL.createObjectURL(blob);
    setImg({ blob, url });
    setProg({ stage: 'Bắt đầu…', pct: 0 });
    try {
      const r = await ocrImage(blob, setProg);
      const s = parseSlip(r);
      if (!s.kind && !s.lines.length) throw new Error('Không nhận ra phiếu Ecount trong ảnh. Chụp rõ cả tiêu đề phiếu và bảng hàng hóa rồi thử lại.');
      setScan(s);
      setTarget(s.kind === 'DNNK' ? (want === 'STO' ? 'STO' : 'PO') : s.kind === 'BBGH' ? 'SO' : want);
    } catch (e) { setErr(e.message || String(e)); }
    setProg(null);
  };
  const runText = (t) => {
    setErr(''); setImg(null);
    const s = parseSlip({ text: t });
    if (!s.kind && !s.lines.length) { setScan(null); return setErr('Không nhận ra nội dung phiếu trong chữ đã dán.'); }
    setScan(s);
    setTarget(s.kind === 'DNNK' ? (want === 'STO' ? 'STO' : 'PO') : s.kind === 'BBGH' ? 'SO' : want);
  };
  // Ctrl+V ở bất kỳ đâu trong hộp: ảnh → đọc ảnh; chữ (copy từ trang in Ecount) → đọc chữ
  useEffect(() => {
    const h = (e) => {
      const items = [...(e.clipboardData?.items || [])];
      const im = items.find((i) => i.type.startsWith('image/'));
      if (im) { e.preventDefault(); runImage(im.getAsFile()); return; }
      if (e.target?.tagName === 'TEXTAREA' || e.target?.tagName === 'INPUT') return;
      const t = e.clipboardData?.getData('text/plain');
      if (t && t.trim()) { e.preventDefault(); setText(t); runText(t); }
    };
    window.addEventListener('paste', h);
    return () => window.removeEventListener('paste', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (img?.url) URL.revokeObjectURL(img.url); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onDrop = (e) => {
    e.preventDefault();
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) runImage(f);
  };
  const open = () => {
    if (target === 'STO' && !fromWh) return setErr('Chọn kho xuất (kho hàng chuyển đi) cho lệnh chuyển kho.');
    const d = buildDraft(scan, target, cat, { fromWh, imageUrl: img?.url || '', fromText: !img });
    onDraft({ ...d, imageBlob: img?.blob || null });
  };
  const totalKg = scan ? scan.lines.reduce((s, l) => s + (Number(l.qtyKg) || 0), 0) : 0;
  const busy = !!prog;
  const party = scan?.kind === 'BBGH' ? scan.buyer?.name : scan?.toCompany;

  return (
    <Modal title="📷 Lập đơn từ ảnh phiếu Ecount" onClose={onClose} wide>
      <div className="scan-drop" onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onClick={() => !busy && fileRef.current?.click()}>
        {img ? <img src={img.url} alt="Ảnh phiếu" /> : (
          <div>
            <div style={{ fontSize: 32 }}>📋</div>
            <b>Dán ảnh chụp phiếu (Ctrl+V)</b>, kéo thả ảnh vào đây, hoặc bấm để chọn file ảnh
            <div className="small" style={{ marginTop: 6 }}>Biên bản giao hàng → <b>SO</b> · Phiếu đề nghị nhập kho → <b>PO</b> (hoặc STO). Chụp đủ tiêu đề, thông tin phiếu và bảng hàng hóa.</div>
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) runImage(f); e.target.value = ''; }} />
      </div>
      <details style={{ margin: '8px 0' }}>
        <summary className="small">Hoặc dán chữ copy từ trang in của Ecount (Ctrl+A, Ctrl+C trên trang phiếu)</summary>
        <textarea rows={5} style={{ width: '100%' }} value={text} placeholder="Dán nội dung phiếu vào đây…" onChange={(e) => setText(e.target.value)} />
        <button type="button" className="btn sm" disabled={!text.trim()} onClick={() => runText(text)}>Đọc chữ đã dán</button>
      </details>
      {prog && (
        <div style={{ margin: '10px 0' }}>
          <div className="small">{prog.stage} {prog.pct ? `${prog.pct}%` : ''}</div>
          <div className="meter" style={{ width: '100%' }}><span className="bar" style={{ width: '100%' }}><div style={{ width: `${prog.pct || 3}%` }} /></span></div>
        </div>
      )}
      <ErrorBox error={err} />
      {scan && !busy && (
        <div className="so-section">
          <div className="section-head">Đã đọc: {SCAN_KINDS[scan.kind] || 'Phiếu chưa rõ loại'} {scan.slipNo && <b className="mono">{scan.slipNo}</b>}</div>
          <table className="kv-table">
            <tbody>
              <tr><th>{scan.kind === 'BBGH' ? 'Công ty bán → Công ty mua' : 'Nhập hàng cho công ty'}</th><td>{scan.kind === 'BBGH' ? `${scan.seller?.name || '?'} → ${party || '?'}` : party || '?'}</td></tr>
              {scan.kind !== 'BBGH' && <tr><th>Số xe / cont</th><td className="mono">{scan.plate || <span className="req">chưa đọc được</span>}</td></tr>}
              <tr><th>Hàng hóa</th><td>{scan.lines.length} dòng · {fmtNum(totalKg, 2)} kg{scan.total?.qty != null && Math.abs(scan.total.qty - totalKg) > 0.001 && <span className="req"> · lệch Tổng cộng {fmtNum(scan.total.qty, 2)} kg</span>}</td></tr>
            </tbody>
          </table>
          <p className="small">Chỉ lấy các thông tin trên. Ngày đơn mặc định hôm nay; {scan.kind === 'BBGH' ? 'kho, ngày giao, vận tải' : 'nhà cung cấp, kho nhập, ETA, vận tải'} và các ô khác bạn tự nhập trên form.</p>
          <div style={{ marginTop: 10 }}>
            <b>Lập thành:</b>{' '}
            <label className="inline"><input type="radio" checked={target === 'SO'} onChange={() => setTarget('SO')} /> Đơn bán (SO)</label>{' '}
            <label className="inline"><input type="radio" checked={target === 'PO'} onChange={() => setTarget('PO')} /> Đơn mua (PO)</label>{' '}
            <label className="inline"><input type="radio" checked={target === 'STO'} onChange={() => setTarget('STO')} /> Lệnh chuyển kho (STO)</label>
          </div>
          {scan.kind === 'DNNK' && target === 'PO' && <p className="small">Phiếu đề nghị nhập kho của Ecount không ghi kho chuyển đi (thường là hàng từ cảng / nhà cung cấp về) nên lập <b>PO</b>. Nếu hàng chuyển từ một kho khác đang quản lý trên hệ thống này thì chọn <b>STO</b> để kho kia lập phiếu xuất, kho này nhập theo phiếu xuất.</p>}
          {target === 'STO' && (
            <div style={{ maxWidth: 420 }}>
              <span className="small">Kho xuất (hàng chuyển đi từ kho):</span>
              <WithAdd cat="warehouses" onAdded={(id) => setFromWh(id)}>
                <Select value={fromWh} onChange={(e) => setFromWh(e.target.value)}>
                  <option value="">-- Chọn kho xuất --</option>
                  {cat.warehouses.map((w) => <option key={w.code} value={w.code}>{w.code} – {w.name}</option>)}
                </Select>
              </WithAdd>
            </div>
          )}
          {scan.kind === 'BBGH' && target !== 'SO' && <p className="small req">Biên bản giao hàng là hàng xuất đi: thường lập SO.</p>}
          {scan.kind === 'DNNK' && target === 'SO' && <p className="small req">Phiếu đề nghị nhập kho là hàng nhập về: thường lập PO hoặc STO.</p>}
          <div className="form-actions">
            <button type="button" className="btn primary" onClick={open}>Mở {target} nháp để kiểm tra ▶</button>
          </div>
          <p className="small">Đơn chưa lưu: bạn xem lại từng ô trên form (ô đọc chưa chắc có cảnh báo), sửa nếu cần rồi bấm <b>Lập đơn</b>. Vị trí nhập / xuất chọn ở bước lập phiếu nhập / xuất kho.</p>
        </div>
      )}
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
  const dupSlip = e.slipNo ? orders.filter((o) => o.status !== 'cancelled' && o.ecount?.slipNo === e.slipNo) : [];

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
          {draft.imageUrl && <a className="scan-thumb" href={draft.imageUrl} target="_blank" rel="noreferrer" title="Mở ảnh lớn"><img src={draft.imageUrl} alt="Ảnh phiếu Ecount" /></a>}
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
