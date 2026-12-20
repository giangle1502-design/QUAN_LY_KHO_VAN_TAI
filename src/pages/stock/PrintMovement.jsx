import { printsLabels } from '../../lib/whGroups';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, increment, limit, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { MOVE_TYPES } from '../../lib/stock';
import { fmtDate, fmtInt, fmtNum } from '../../lib/utils';
import { carrierText, docTypeOfMovement } from '../../lib/printTemplates';
import { loadGroupMovement, loadMovementData } from '../../lib/printData';
import { TemplatePage, TemplateSheets, useTemplateChoice } from '../../components/PrintTemplate';
import PalletChoice from '../../components/PalletChoice';
import { ErrorBox } from '../../components/ui';
import { MODE_LABEL, needsPalletType, palletError, palletManaged, palletText, palletToText, setSlipPallets } from '../../lib/pallets';
import Select from '../../components/Select';
import { useCollection } from '../../lib/hooks';
import { lotRequired } from '../../lib/lots';
import { SlipQr } from '../../lib/qr';
import PrintBtn, { PrintNowBtn, printCountOf, printTitle } from '../../components/PrintBtn';
import { crossLines } from '../../lib/legalTransfer';
import { GhaInSlip, GhaOutSlip } from './GhaSlips';

// Phiếu giao hàng in 3 liên giống hệt nhau (không ghi liên nào giao vận tải / khách / kho giữ, người dùng tự chia)
const COPIES = [{ key: 'l1', label: '' }, { key: 'l2', label: '' }, { key: 'l3', label: '' }];

// Bản in phiếu kho (In → Lưu PDF hoặc in giấy A4)
// preset / presetTrip: phiếu giao hàng đơn vị vận tải in từ Shipment khi kho chưa lập phiếu xuất (số lượng theo DO)
export default function PrintMovement({ pick = false, preset = null, presetTrip = null }) {
  const { id: pid } = useParams();
  const id = preset ? preset.id : pid;
  const { settings, email, name } = useApp();
  const [params, setParams] = useSearchParams();
  // ?vt=<Shipment>: đơn vị vận tải in phiếu giao hàng từ màn hình Vận tải. Đếm số lần in trên Shipment,
  // không đổi màu nút in phiếu xuất của kho, không sửa Kiện / Xá, không phiếu soạn hàng
  const vt = preset ? presetTrip?.id || preset.tripId : params.get('vt') || '';
  const nCopies = Math.min(3, Math.max(1, Number(params.get('lien') || 3)));
  // 1 xe nhiều SO: mặc định in chung cả nhóm; ?rieng=1 in riêng phiếu này
  const alone = params.get('rieng') === '1';
  // ?cpn=1: phiếu chuyển pháp nhân (chỉ 2 công ty) cho phần hàng lấy tồn pháp nhân khác trên phiếu giao khách
  const cpn = params.get('cpn') === '1';
  const [ver, setVer] = useState(0);
  const reload = () => setVer((x) => x + 1);
  const [m, setM] = useState(undefined);
  const [trip, setTrip] = useState(null);
  const [wh, setWh] = useState(null);
  const [co, setCo] = useState(null);
  const [buyer, setBuyer] = useState(null);
  const [carrierDoc, setCarrierDoc] = useState(null); // danh mục đơn vị vận tải (phiếu / chuyến chỉ có mã) // khách hàng (Soldto) + mã giao (Shipto) / kho nhận STO cho phiếu giao hàng

  useEffect(() => {
    (preset ? Promise.resolve({ exists: () => true, data: () => preset, id: preset.id }) : getDoc(doc(db, 'movements', id))).then(async (s) => {
      const d0 = s.exists() ? s.data() : null;
      const d = d0?.groupId && !alone ? await loadGroupMovement({ ...d0, id: s.id }).catch(() => d0) : d0;
      setM(d);
      const loadCarrier = (code) => code && getDoc(doc(db, 'carriers', code)).then((x) => x.exists() && setCarrierDoc(x.data())).catch(() => {});
      if (d?.carrier) loadCarrier(d.carrier);
      const tid = vt || d?.tripId;
      if (presetTrip) setTrip(presetTrip);
      else if (tid) getDoc(doc(db, 'trips', tid)).then((t) => { if (!t.exists()) return; setTrip({ ...t.data(), id: t.id }); if (!d?.carrier) loadCarrier(t.data().carrier); }).catch(() => {});
      const c = d?.company || d?.lines?.find((l) => l.company)?.company;
      if (c) getDoc(doc(db, 'companies', c)).then((x) => setCo(x.exists() ? x.data() : { code: c, name: c })).catch(() => setCo({ code: c, name: c }));
      if (d?.warehouse) getDoc(doc(db, 'warehouses', d.warehouse)).then((w) => w.exists() && setWh(w.data())).catch(() => {});
      if (d?.type === 'out') loadBuyer(d).then(setBuyer).catch(() => {});
    }).catch(() => setM(null));
  }, [id, ver, alone, vt]); // eslint-disable-line react-hooks/exhaustive-deps

  // In phiếu soạn hàng / phiếu xuất kho: ghi lại ai in, lúc nào (lần đầu giữ nguyên), đếm số lần in để tô màu nút in
  // (chưa in đỏ, in lần đầu xanh, in lại vàng). Ecount sửa phiếu sau khi in soạn thì cảnh báo thay vì tự sửa.
  useEffect(() => {
    if (!m || m.type !== 'out' || cpn || m.reissue) return undefined;
    const pre = pick ? 'pick' : 'slip';
    let done = false;
    // Đơn vị vận tải in: ghi lần in trên Shipment (deliveryPrint…), nút in phiếu xuất của kho giữ nguyên màu
    if (vt && !pick) {
      const logTrip = () => {
        if (done) return; done = true;
        const at = new Date().toISOString();
        updateDoc(doc(db, 'trips', vt), {
          deliveryPrintedAt: trip?.deliveryPrintedAt || at, deliveryPrintedBy: trip?.deliveryPrintedBy || email || '',
          deliveryPrintedByName: trip?.deliveryPrintedByName || name || '', deliveryLastPrintedAt: at, deliveryPrintCount: increment(1),
        }).catch((e) => console.warn('Không ghi được lần in phiếu giao', vt, e)); // eslint-disable-line no-console
        setTrip((x) => (x ? { ...x, deliveryPrintCount: (Number(x.deliveryPrintCount) || 0) + 1, deliveryPrintedAt: x.deliveryPrintedAt || at, deliveryLastPrintedAt: at } : x));
        setTimeout(() => { done = false; }, 5000);
      };
      window.addEventListener('beforeprint', logTrip);
      return () => window.removeEventListener('beforeprint', logTrip);
    }
    const log = () => {
      if (done) return; done = true;
      const ids = [...new Set((m.groupMoves || []).map((x) => x.id).filter(Boolean).concat(m.groupMoves?.length ? [] : [m.id || id]))];
      const at = new Date().toISOString();
      for (const mid of ids) {
        const src = (m.groupMoves || []).find((x) => x.id === mid) || (mid === id ? m : {});
        updateDoc(doc(db, 'movements', mid), {
          [`${pre}PrintedAt`]: src[`${pre}PrintedAt`] || at, [`${pre}PrintedBy`]: src[`${pre}PrintedBy`] || email || '',
          [`${pre}PrintedByName`]: src[`${pre}PrintedByName`] || name || '', [`${pre}LastPrintedAt`]: at, [`${pre}PrintCount`]: increment(1),
        }).catch((e) => console.warn('Không ghi được lần in', pre, mid, e)); // eslint-disable-line no-console
      }
      setM((x) => (x ? { ...x, [`${pre}PrintCount`]: (Number(x[`${pre}PrintCount`]) || 0) + 1, [`${pre}PrintedAt`]: x[`${pre}PrintedAt`] || at, [`${pre}LastPrintedAt`]: at } : x));
      setTimeout(() => { done = false; }, 5000);
    };
    window.addEventListener('beforeprint', log);
    return () => window.removeEventListener('beforeprint', log);
  }, [pick, cpn, m, id, email, name, vt, trip]);

  // Kho không quản lý pallet: phiếu chỉ ghi Kiện / Xá, không có bảng pallet
  const managed = !!wh && palletManaged(wh) && m?.palletTracked !== false;
  // Phiếu soạn hàng: mã bắt buộc quản lý lot phải lấy đúng lot (mã khác lot chỉ để tham khảo)
  const itemRows = useCollection('items').rows;
  const coRows = useCollection('companies').rows;
  const lotReq = (code) => lotRequired(itemRows.find((x) => x.code === code));
  const choice = useTemplateChoice(m ? docTypeOfMovement(m, pick) : null, { company: m?.company || m?.lines?.find((l) => l.company)?.company, party: m?.partyCode });

  if (m === undefined || choice.loading) return <div className="center">Đang tải…</div>;
  if (!m) return <div className="center">Không tìm thấy phiếu {id}.</div>;
  // Phần hàng lấy tồn của pháp nhân khác (vd PLAC bán cho VAPC rồi VAPC giao khách); phiếu chọn "Không chuyển" thì không có
  const xLines = m.type === 'out' && !m.toCompany && !pick && !vt ? crossLines(m) : [];
  const tripN = Number(trip?.deliveryPrintCount) || 0;
  const setCpn = (on) => { const p = new URLSearchParams(params); if (on) p.set('cpn', '1'); else p.delete('cpn'); setParams(p, { replace: true }); };
  const toolbar = cpn && xLines.length ? (
    <>
      <Link className="btn" to="/kho/phieu">← Phiếu kho</Link>
      <button className="btn primary" onClick={() => window.print()}>🖨 In / Lưu PDF</button>
      <button className="btn" onClick={() => setCpn(false)}>📄 Về phiếu giao hàng {m.id}</button>
      <label className="small">Số liên <Select value={nCopies} onChange={(e) => { const p = new URLSearchParams(params); p.set('lien', e.target.value); setParams(p, { replace: true }); }}>
        <option value="3">3 liên</option><option value="2">2 liên</option><option value="1">1 liên</option>
      </Select></label>
    </>
  ) : vt ? (
    <>
      <Link className="btn" to="/van-tai?tab=chuyen">← Shipment</Link>
      <PrintNowBtn n={tripN} title={tripN ? `Đơn vị vận tải đã in phiếu giao ${tripN} lần` : 'Chưa in phiếu giao hàng'} onClick={() => window.print()}>🖨 In / Lưu PDF</PrintNowBtn>
      <label className="small">Số liên <Select value={nCopies} onChange={(e) => { const p = new URLSearchParams(params); p.set('lien', e.target.value); setParams(p, { replace: true }); }}>
        <option value="3">3 liên (mặc định)</option><option value="2">2 liên</option><option value="1">1 liên</option>
      </Select></label>
      {m.groupId && <button className="btn" onClick={() => { const p = new URLSearchParams(params); if (alone) p.delete('rieng'); else p.set('rieng', '1'); setParams(p, { replace: true }); }}>
        {alone ? `🚚 In chung cả xe (${m.groupOrders?.length || ''} đơn)` : `In riêng phiếu ${id}`}</button>}
      {choice.select}
      {m.fromTrip
        ? <span className="small" style={{ color: '#b45309' }}>⚠ Kho chưa lập phiếu xuất: số lượng theo DO (dự kiến). Khi kho lập phiếu xuất, bấm lại 🖨 Phiếu giao hàng để in theo số thực xuất.</span>
        : <span className="small">Theo phiếu xuất kho {m.groupMoves ? m.groupMoves.map((x) => x.id).join(', ') : m.id} · Shipment {vt}</span>}
    </>
  ) : (
    <>
      <Link className="btn" to={m.reissue ? '/hang-can-xu-ly' : '/kho/phieu'}>{m.reissue ? '← Hàng cần xử lý' : '← Phiếu kho'}</Link>
      {xLines.length > 0 && <button className="btn" style={{ background: '#fde68a' }} onClick={() => setCpn(true)} title="Hàng lấy tồn của pháp nhân khác: in phiếu chuyển pháp nhân chỉ có 2 công ty (bên bán, bên mua), không có khách hàng, Kiện/Xá, pallet">🔁 Phiếu chuyển pháp nhân</button>}
      {m.type === 'out' ? <PrintNowBtn n={printCountOf(m, pick ? 'soan' : 'px')} title={printTitle(m, pick ? 'soan' : 'px')} onClick={() => window.print()}>🖨 In / Lưu PDF</PrintNowBtn>
        : <button className="btn primary" onClick={() => window.print()}>🖨 In / Lưu PDF</button>}
      {m.type === 'in' && m.status === 'posted' && printsLabels(m.warehouse) && <Link className="btn" to={`/kho/phieu/${m.id}/nhan`}>🏷️ In nhãn pallet</Link>}
      {m.type === 'out' && !m.reissue && (pick ? <PrintBtn m={m} kind="px" sm={false} target={undefined}>📄 Phiếu xuất kho</PrintBtn> : <PrintBtn m={m} kind="soan" sm={false} target={undefined}>📋 Phiếu soạn hàng</PrintBtn>)}
      {m.type === 'out' && !pick && (
        <label className="small">Số liên <Select value={nCopies} onChange={(e) => { const p = new URLSearchParams(params); p.set('lien', e.target.value); setParams(p, { replace: true }); }}>
          <option value="3">3 liên (mặc định)</option><option value="2">2 liên</option><option value="1">1 liên</option>
        </Select></label>
      )}
      {m.groupId && <button className="btn" onClick={() => { const p = new URLSearchParams(params); if (alone) p.delete('rieng'); else p.set('rieng', '1'); setParams(p, { replace: true }); }}>
        {alone ? `🚚 In chung cả xe (${m.groupOrders?.length || ''} đơn)` : `In riêng phiếu ${id}`}</button>}
      {choice.select}
    </>
  );
  // Phiếu xuất chuyển pháp nhân (SO CPN): chỉ công ty xuất, công ty mua và hàng (không khách hàng, điểm giao, vận tải)
  if (m.type === 'out' && m.toCompany) {
    const coOf = (c) => coRows.find((x) => x.code === c) || { code: c, name: c };
    return (
      <div className="print-page">
        <div className="no-print toolbar">{toolbar}</div>
        {(pick ? [null] : COPIES.slice(0, nCopies)).map((c, i) => (
          <div key={i} className="print-copy">
            <LegalSlip m={m} from={coOf(m.company)} to={coOf(m.toCompany)} wh={wh} pick={pick} />
          </div>
        ))}
      </div>
    );
  }
  // Phiếu chuyển pháp nhân từ phiếu giao khách: mỗi pháp nhân chủ tồn 1 phiếu, bán cho công ty xuất hóa đơn (m.company).
  // Chỉ chuyển trên hệ thống: không khách hàng, điểm giao, vận tải, Kiện/Xá, pallet
  if (cpn && xLines.length) {
    const coOf = (c) => coRows.find((x) => x.code === c) || { code: c, name: c };
    const froms = [...new Set(xLines.map((l) => l.company))];
    return (
      <div className="print-page">
        <div className="no-print toolbar">{toolbar}</div>
        {froms.flatMap((f) => COPIES.slice(0, nCopies).map((c, i) => (
          <div key={`${f}-${i}`} className="print-copy">
            <LegalSlip m={{ ...m, lines: xLines.filter((l) => l.company === f) }} from={coOf(f)} to={coOf(m.company)} wh={wh} via />
          </div>
        )))}
      </div>
    );
  }
  const multi = (m.orderIds?.length || 0) > 1;
  // Phiếu gộp nhiều đơn: cộng theo từng đơn (in dưới bảng hàng)
  const byOrder = multi ? m.orderIds.map((oid) => {
    const ls = m.lines.filter((l) => l.orderId === oid);
    return { oid, ref: ls[0]?.orderRef || '', kg: ls.reduce((a, l) => a + (Number(l.kg) || 0), 0), bags: ls.reduce((a, l) => a + (Number(l.bags) || 0), 0), pallets: ls.reduce((a, l) => a + (Number(l.pallets) || 0), 0), n: ls.length };
  }) : [];
  const ordWord = String(m.orderIds?.[0] || m.orderId || '').startsWith('STO') ? 'lệnh chuyển kho' : m.type === 'in' ? 'đơn mua' : 'đơn bán';
  // Mẫu in tự thiết kế: phiếu giao hàng cũng in 3 liên; dòng pallet thêm vào bảng hàng, trường {{Liên}}, {{Pallet xuất kèm}}
  if (choice.tpl && m.type === 'out' && !pick) {
    const pals = () => (m.palletMode !== 'pallet' || !managed ? [] : m.pallets || []);
    return (
      <div className="tpl-screen">
        <div className="no-print toolbar label-toolbar">{toolbar}</div>
        {!vt && !m.reissue && <div className="no-print" style={{ padding: '0 16px' }}><SlipPallet m={m} managed={managed} onSaved={reload} /></div>}
        <TplCopies key={`${choice.tpl.id}-${ver}`} tpl={choice.tpl} m={m} copies={COPIES.slice(0, nCopies)} pals={pals} />
      </div>
    );
  }
  // Phiếu nhập hàng Kiện: chọn / đổi loại pallet (lưu trước chưa chọn loại thì mở sẵn để nhắc)
  const inPal = m.type === 'in' && managed && m.status !== 'cancelled' && (m.palletMode === 'pallet' || needsPalletType(m)) ? <SlipPallet m={m} managed={managed} onSaved={reload} /> : null;
  if (choice.tpl) return <TemplatePage key={choice.tpl.id} tpl={choice.tpl} toolbar={inPal ? <>{toolbar}<div style={{ flexBasis: '100%' }}>{inPal}</div></> : toolbar} load={() => loadMovementData(m)} deps={[m.id]} />;
  const meta = MOVE_TYPES[m.type];
  const tot = (k) => m.lines.reduce((s, l) => s + (Number(l[k]) || 0), 0);
  const pend = m.status === 'pending';
  const pal = m.palletMode !== 'xa'; // hàng Xá (không pallet): không in cột Pallet
  // Phiếu xuất (giao cho khách/tài xế) chỉ cần mã hàng + số lượng; chi tiết lot, vị trí, TTHH nằm ở phiếu soạn hàng
  const summary = m.type === 'out' && !pick;
  const groups = [];
  if (summary) {
    const g = new Map();
    for (const l of m.lines) {
      const x = g.get(l.item) || { item: l.item, itemName: l.itemName, kg: 0, bags: 0, bySO: new Map() };
      x.kg += Number(l.kg) || 0; x.bags += Number(l.bags) || 0; g.set(l.item, x);
      if (l.orderId) x.bySO.set(l.orderId, (x.bySO.get(l.orderId) || 0) + (Number(l.kg) || 0));
    }
    groups.push(...g.values());
  }
  const hasDates = (m.lines || []).some((l) => l.mfgDate || l.expDate);
  // Phiếu soạn hàng: cùng vị trí, mã hàng, lot, tình trạng (của nhiều SO trên cùng xe) gộp 1 dòng
  const pickMerged = [];
  if (pick) {
    const g = new Map();
    for (const l of m.lines) {
      const k = [l.location, l.item, l.lot, l.goodsStatus, l.pledgee || '', l.mfgDate || '', l.expDate || ''].join('|');
      const x = g.get(k) || { ...l, kg: 0, pallets: 0, bags: 0, sos: [] };
      x.kg += Number(l.kg) || 0; x.pallets += Number(l.pallets) || 0; x.bags += Number(l.bags) || 0;
      if (l.orderId && !x.sos.includes(l.orderId)) x.sos.push(l.orderId);
      g.set(k, x);
    }
    pickMerged.push(...g.values());
  }
  const pickLines = pick ? [...pickMerged].sort((a, b) => String(a.location).localeCompare(String(b.location)) || String(a.item).localeCompare(String(b.item))) : [];
  const signs = pick ? ['Người lập phiếu', 'Người soạn hàng', 'Thủ kho']
    : m.type === 'out'
    ? ['Người lập phiếu', 'Thủ kho xuất', 'Đại diện vận tải', 'Đại diện khách hàng']
    : m.type === 'in' ? ['Người lập phiếu', 'Thủ kho nhận', 'Đại diện vận tải', 'Đại diện NCC'] : ['Người lập phiếu', 'Thủ kho', 'Kế toán', 'Người duyệt'];

  // Phiếu giao hàng (phiếu xuất) mặc định in 3 liên giống nhau
  const copies = summary ? COPIES.slice(0, nCopies) : [null];
  const palRows = (copy) => (!copy || m.palletMode !== 'pallet' || !managed ? [] : m.pallets || []);
  const Body = ({ copy }) => (m.type === 'in' && !pick ? (
    <GhaInSlip m={m} co={co} wh={wh} trip={trip} carrierDoc={carrierDoc} multi={multi} byOrder={byOrder} tot={tot} settings={settings}
      pallets={m.palletMode === 'pallet' && managed && (m.pallets || []).length ? <PalletTable m={m} rows={m.pallets} /> : null} />
  ) : summary ? <DeliveryNote m={m} carrier={carrierText(m, trip, carrierDoc)} co={co} wh={wh} buyer={buyer} trip={trip} groups={groups} multi={multi} tot={tot} palRows={palRows(copy)} settings={settings} /> : (
    <>
      <div className="print-head">
        <div><b>{co?.name || settings.companyName}</b>{(co ? co.address : settings.companyAddress) ? <><br /><span className="small">{co ? co.address : settings.companyAddress}</span></> : null}{co?.taxCode ? <><br /><span className="small">MST {co.taxCode}</span></> : null}<br /><span className="small">{wh ? `${wh.name}${wh.address ? ' – ' + wh.address : ''}` : `Kho ${m.warehouse}`}</span></div>
        <div style={{ textAlign: 'right', display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'flex-end' }}>
          <div>Số: <b>{m.id}</b>{m.groupMoves && <><br /><span className="small">Gộp phiếu {m.groupMoves.map((x) => x.id).join(', ')}</span></>}<br /><span className="small">Ngày {fmtDate(m.date)}</span></div>
          {/* QR: bảo vệ quét khi xe ra cổng */}
          {!pick && ['in', 'out'].includes(m.type) && <SlipQr id={m.id} tripId={m.tripId} size={20} />}
        </div>
      </div>
      <h2 className="print-title">{pick ? 'PHIẾU SOẠN HÀNG' : `PHIẾU ${meta.label.toUpperCase()}`}</h2>
      {copy?.label && <p className="print-copy-label">{copy.label}</p>}
      {pick && <p className="small" style={{ textAlign: 'center', marginTop: -6 }}>Theo phiếu xuất kho {m.groupMoves ? m.groupMoves.map((x) => x.id).join(', ') : m.id}{multi ? ` · 1 xe ${m.orderIds.length} đơn: ${m.orderIds.join(', ')}` : ''} · sắp theo vị trí để đi lấy hàng</p>}
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {m.status === 'wait_release' && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ giải chấp hàng HTC: soạn hàng được, chỉ giao hàng khi đã lập lệnh giải chấp.</p>}
      {m.status === 'pending' && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ nhận hàng: thủ kho ghi số thực nhận, vị trí vào cột trống và xác nhận trên hệ thống.</p>}
      <table className="print-info"><tbody>
        {co && <tr><td>Công ty chủ hàng</td><td>{co.code}{co.name && co.name !== co.code ? ` – ${co.name}` : ''}{(() => { const others = [...new Set((m.lines || []).map((l) => l.company).filter((c) => c && c !== co.code))]; return others.length ? ` · có hàng của ${others.join(', ')}` : ''; })()}</td></tr>}
        {(m.partyCode || m.partyName) && <tr><td>{m.type === 'in' && m.source !== 'SO' && m.orderType !== 'SO' ? 'Nhà cung cấp' : m.type === 'in' ? 'Khách hàng trả hàng' : 'Khách hàng'}</td><td>{m.partyCode} {m.partyName}</td></tr>}
        {m.shipCode && <tr><td>Giao đến</td><td>{m.shipCode}</td></tr>}
        {m.contNo && <tr><td>Số cont</td><td><b>{m.contNo}</b></td></tr>}
        {carrierText(m, trip, carrierDoc) && <tr><td>Đơn vị vận tải</td><td>{carrierText(m, trip, carrierDoc)}</td></tr>}
        {m.plate && <tr><td>Số xe</td><td>{m.plate}</td></tr>}
        {m.driverName && <tr><td>Tài xế</td><td>{m.driverName}{m.idCard ? ` · CCCD ${m.idCard}` : ''}{m.driverPhone ? ` · ĐT ${m.driverPhone}` : ''}</td></tr>}
        {multi && <tr><td>Phiếu gộp</td><td><b>1 xe {m.orderIds.length} {ordWord}</b>: {m.orderIds.join(', ')} (mã gộp {m.groupId})</td></tr>}
        {m.orderId && !multi && <tr><td>{m.orderType === 'STO' || String(m.orderId).startsWith('STO') ? 'Theo lệnh chuyển kho' : m.type === 'in' && m.orderType === 'SO' ? 'Hàng trả về theo đơn bán' : m.type === 'in' ? (m.source === 'direct' ? 'Nhập trực tiếp, đơn mua' : 'Theo đơn mua') : 'Theo đơn bán'}</td><td>{m.orderId}{m.orderRef ? ` (số ${m.source === 'direct' ? 'chứng từ NCC' : 'Ecount'} ${m.orderRef})` : ''}</td></tr>}
        {trip && <tr><td>Xe</td><td>{trip.plate} · {trip.driverName} · CCCD {trip.idCard}{trip.carrierName ? ` · ${trip.carrierName}` : ''} · chuyến {m.tripId}{trip.dock ? ` · cửa ${trip.dock}` : ''}</td></tr>}
        {m.reason && <tr><td>Lý do</td><td>{m.reason}</td></tr>}
        {m.note && <tr><td>Ghi chú</td><td>{m.note}</td></tr>}
      </tbody></table>
      {summary ? (
      <table className="print-lines">
        <thead><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th>{multi && <th>Số đơn</th>}<th className="num">Số lượng (kg)</th><th className="num">Số bao</th></tr></thead>
        <tbody>{groups.map((g, i) => <tr key={g.item}><td>{i + 1}</td><td>{g.item}</td><td>{g.itemName}</td>
          {multi && <td>{[...g.bySO].map(([so, k]) => <div key={so}>{so}{g.bySO.size > 1 ? `: ${fmtNum(k, 2)} kg` : ''}</div>)}</td>}
          <td className="num">{fmtNum(g.kg, 2)}</td><td className="num">{fmtNum(g.bags)}</td></tr>)}
          </tbody>
        <tfoot>{byOrder.map((x) => <tr key={x.oid} className="sub-total"><td colSpan={4}>Cộng đơn {x.oid}{x.ref ? ` (${x.ref})` : ''}</td><td className="num">{fmtNum(x.kg, 2)}</td><td className="num">{fmtNum(x.bags)}</td></tr>)}
          <tr><td colSpan={multi ? 4 : 3}>{multi ? 'Tổng cộng cả xe' : 'Cộng'}</td><td className="num">{fmtNum(tot('kg'), 2)}<div className="small">= {fmtNum(tot('kg') / 1000, 3)} tấn</div></td><td className="num">{fmtNum(tot('bags'))}</td></tr></tfoot>
      </table>
      ) : pick ? (<>
      <table className="print-lines">
        <thead><tr><th>STT</th><th>Vị trí</th><th>Mã hàng</th><th>Tên hàng</th><th>Lot</th>{hasDates && <><th>NSX</th><th>HSD</th></>}<th>Tình trạng</th>{multi && <th>Số đơn</th>}<th className="num">Số kg</th>{pal && <th className="num">Pallet</th>}<th className="num">Số bao</th><th>Đã soạn</th></tr></thead>
        <tbody>{pickLines.map((l, i) => (
          <tr key={i}><td>{i + 1}</td><td><b>{l.location}</b></td><td>{l.item}</td><td>{l.itemName}</td><td>{lotReq(l.item) ? <b>🔖 {l.lot || '(chưa có lot)'}</b> : l.lot}</td>{hasDates && <><td>{fmtDate(l.mfgDate)}</td><td>{fmtDate(l.expDate)}</td></>}
            <td>{l.goodsStatus}{l.pledgee ? ` (${l.pledgee})` : ''}</td>{multi && <td className="small">{l.sos.join(', ')}</td>}<td className="num">{fmtNum(l.kg, 2)}</td>{pal && <td className="num">{fmtNum(l.pallets, 2)}</td>}<td className="num">{fmtNum(l.bags)}</td><td style={{ textAlign: 'center' }}>☐</td></tr>
        ))}</tbody>
        <tfoot><tr><td colSpan={(hasDates ? 8 : 6) + (multi ? 1 : 0)}>Cộng</td><td className="num">{fmtNum(tot('kg'), 2)}<div className="small">= {fmtNum(tot('kg') / 1000, 3)} tấn</div></td>{pal && <td className="num">{fmtNum(tot('pallets'), 2)}</td>}<td className="num">{fmtNum(tot('bags'))}</td><td></td></tr></tfoot>
      </table>
      {pickLines.some((l) => lotReq(l.item)) && <p className="small" style={{ margin: '4px 0' }}>🔖 Mã bắt buộc quản lý lot: phải lấy <b>đúng lot</b> ghi trên phiếu. Mã khác: trong cùng vị trí lấy lot ở phía ngoài (lot ít) trước.</p>}
      </>) : (
      <table className="print-lines">
        <thead><tr><th>STT</th>{multi && <th>Số đơn</th>}<th>Mã hàng</th><th>Tên hàng</th><th>Lot</th><th>Vị trí</th>{m.type === 'move' && <th>Đến vị trí</th>}
          <th>Tình trạng</th>{m.type === 'status' && <th>Tình trạng mới</th>}<th className="num">{pend ? 'Dự kiến (kg)' : 'Số kg'}</th>{pal && <th className="num">Pallet</th>}<th className="num">Số bao</th>{pend && <><th>Thực nhận (kg)</th><th>Vị trí thực</th></>}</tr></thead>
        <tbody>
          {(multi ? byOrder.flatMap((x) => m.lines.filter((l) => l.orderId === x.oid)) : m.lines).map((l, i) => (
            <tr key={i}><td>{i + 1}</td>{multi && <td className="mono">{l.orderId}</td>}<td>{l.item}</td><td>{l.itemName}</td><td>{l.lot}</td><td>{l.location}</td>{m.type === 'move' && <td>{l.toLocation}</td>}
              <td>{l.goodsStatus}</td>{m.type === 'status' && <td>{l.toStatus}{l.toPledgee ? ` (${l.toPledgee})` : ''}</td>}
              <td className="num">{fmtNum(l.kg, 2)}</td>{pal && <td className="num">{fmtNum(l.pallets, 2)}</td>}<td className="num">{fmtNum(l.bags)}</td>{pend && <><td style={{ minWidth: 90 }}></td><td style={{ minWidth: 70 }}></td></>}</tr>
          ))}
        </tbody>
        <tfoot>{byOrder.map((x) => <tr key={x.oid} className="sub-total"><td colSpan={7}>Cộng đơn {x.oid}{x.ref ? ` (${x.ref})` : ''} · {x.n} dòng</td><td className="num">{fmtNum(x.kg, 2)}</td>{pal && <td className="num">{fmtNum(x.pallets, 2)}</td>}<td className="num">{fmtNum(x.bags)}</td>{pend && <><td></td><td></td></>}</tr>)}
          <tr><td colSpan={(m.type === 'move' || m.type === 'status' ? 7 : 6) + (multi ? 1 : 0)}>{multi ? 'Tổng cộng cả xe' : 'Cộng'}</td><td className="num">{fmtNum(tot('kg'), 2)}<div className="small">= {fmtNum(tot('kg') / 1000, 3)} tấn</div></td>{pal && <td className="num">{fmtNum(tot('pallets'), 2)}</td>}<td className="num">{fmtNum(tot('bags'))}</td>{pend && <><td></td><td></td></>}</tr></tfoot>
      </table>
      )}
      {(summary || m.type === 'in') && <PalletTable m={m} rows={summary ? palRows(copy) : m.palletMode === 'pallet' && managed ? m.pallets || [] : []} />}
      <div className="print-signs" style={{ gridTemplateColumns: `repeat(${signs.length}, 1fr)` }}>
        {signs.map((s) => <div key={s}><b>{s}</b><span className="small">(Ký, ghi rõ họ tên)</span><div className="sign-space" />
          <div className="sign-name">{String((s === 'Người lập phiếu' ? wh?.slipMaker || m.createdByName : s.startsWith('Thủ kho') ? wh?.keeperName : '') || '').toUpperCase()}</div></div>)}
      </div>
    </>
  ));

  return (
    <div className="print-page">
      <div className="no-print toolbar">{toolbar}</div>
      {summary && !vt && <SlipPallet m={m} managed={managed} onSaved={reload} />}
      {inPal}
      {copies.map((c, i) => <div key={i} className={copies.length > 1 ? 'print-copy' : ''}><Body copy={c} /></div>)}
    </div>
  );
}

// Khách hàng (tên, MST) + mã giao (địa chỉ giao) của phiếu xuất; STO: kho nhận
async function loadBuyer(m) {
  const sto = m.orderType === 'STO' || String(m.orderId || '').startsWith('STO');
  if (sto) {
    const o = m.orderId ? await getDoc(doc(db, 'orders', String(m.orderId).split(',')[0].trim())).then((x) => (x.exists() ? x.data() : null)).catch(() => null) : null;
    const to = o?.toWarehouse || o?.lines?.find((l) => l.toWarehouse)?.toWarehouse || '';
    const w = to ? await getDoc(doc(db, 'warehouses', to)).then((x) => (x.exists() ? x.data() : null)).catch(() => null) : null;
    return { sto: true, toWh: w || (to ? { code: to, name: to } : null) };
  }
  const [c, s] = await Promise.all([
    m.partyCode ? getDoc(doc(db, 'soldto', m.partyCode)).then((x) => (x.exists() ? x.data() : null)).catch(() => null) : null,
    m.shipCode ? getDocs(query(collection(db, 'shipto'), where('shipCode', '==', m.shipCode), limit(5)))
      .then((q) => { const rows = q.docs.map((d) => d.data()); return rows.find((r) => r.customerCode === m.partyCode) || rows[0] || null; }).catch(() => null) : null,
  ]);
  return { customer: c, ship: s };
}

// Tiêu đề phiếu giao hàng: khách có mẫu riêng (Danh mục khách hàng → Tiêu đề phiếu giao hàng riêng), World Vina mặc định biên bản kiêm phiếu xuất kho
function deliveryTitle(customer, partyName) {
  if (customer?.deliveryTitle) return customer.deliveryTitle;
  if (/world\s*vina/i.test(`${customer?.name || ''} ${partyName || ''}`)) return 'BIÊN BẢN GIAO NHẬN HÀNG HÓA KIÊM PHIẾU XUẤT KHO';
  return 'PHIẾU XUẤT KHO';
}

// Phiếu giao hàng (biên bản giao hàng) theo mẫu của công ty: công ty bán (tên, địa chỉ, MST), công ty mua (tên, địa chỉ mã giao, MST),
// vận chuyển, bảng hàng, 2 chữ ký đại diện bên giao / khách hàng (như mẫu)
function DeliveryNote({ m, carrier, co, wh, buyer, trip, groups, multi, tot, palRows, settings, legal }) {
  const sto = !legal && (buyer?.sto || m.orderType === 'STO');
  // legal: phiếu chuyển pháp nhân, công ty mua là công ty trong nhóm (không khách hàng, vận tải, Kiện/Xá, pallet)
  const c = legal ? { ...legal.to, taxAddress: legal.to.address } : buyer?.customer; const s = legal ? null : buyer?.ship;
  const unitOf = () => 'KG';
  const plate = m.plate || trip?.plate || '';
  const drv = m.driverName || trip?.driverName || '';
  const idc = m.idCard || trip?.idCard || '';
  const phone = m.driverPhone || trip?.driverPhone || '';
  // Phiếu xuất kho giao khách / chuyển kho: bố cục phiếu giao hàng GHA (LE 20/12/2026)
  if (!legal) {
    return <GhaOutSlip m={m} co={co} wh={wh} buyer={buyer} trip={trip} groups={groups} multi={multi} tot={tot} settings={settings}
      title={sto ? 'PHIẾU XUẤT KHO KIÊM VẬN CHUYỂN NỘI BỘ' : deliveryTitle(c, m.partyName)} pallets={palRows.length ? <PalletTable m={m} rows={palRows} /> : null} />;
  }
  const Row = ({ label, children, big, plain }) => (children ? <div className={big ? 'dn-big' : ''}>{label}: {plain ? children : <b>{children}</b>}</div> : null);
  return (
    <div className="delivery-note">
      <div className="dn-head">
        <div className="dn-side small">{wh ? <>{wh.name}{wh.address ? <><br />{wh.address}</> : null}</> : `Kho ${m.warehouse}`}</div>
        <h2 className="dn-title">{sto ? 'PHIẾU XUẤT KHO KIÊM VẬN CHUYỂN NỘI BỘ' : legal ? 'BIÊN BẢN GIAO HÀNG' : deliveryTitle(c, m.partyName)}{legal && <div className="small" style={{ fontWeight: 400 }}>(Chuyển pháp nhân {legal.from.code} → {legal.to.code})</div>}</h2>
        <div className="dn-side" style={{ textAlign: 'right', display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'flex-end' }}><div>Số: <b>{m.id}</b></div><SlipQr id={m.id} tripId={m.tripId} size={20} /></div>
      </div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {m.status === 'wait_release' && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ giải chấp hàng HTC: soạn hàng được, chỉ giao hàng khi đã lập lệnh giải chấp.</p>}
      <div className="dn-block">
        <Row label="Ngày giao">{fmtDate(m.date)}</Row>
        <Row label="Số phiếu">{m.groupMoves ? m.groupMoves.map((x) => x.id).join(', ') : m.id}</Row>
        <Row label={sto ? 'Lệnh chuyển kho' : legal?.via ? 'Theo phiếu giao khách' : 'Số đơn hàng'}>{legal?.via ? m.id : m.orderId ? `${m.orderId}${m.orderRef ? ` (Ecount ${m.orderRef})` : ''}` : ''}</Row>
      </div>
      <div className="dn-block">
        <Row label={sto ? 'Công ty' : 'Công ty bán'} big>{co?.name || settings.companyName}</Row>
        <Row label="Địa chỉ" plain>{co ? co.address : settings.companyAddress}</Row>
        <Row label="Mã số thuế">{co?.taxCode}</Row>
      </div>
      {sto ? (
        <div className="dn-block">
          <Row label="Kho xuất" big>{wh ? wh.name : m.warehouse}</Row>
          <Row label="Kho nhận" big>{buyer?.toWh?.name || m.partyName || m.partyCode}</Row>
          <Row label="Địa chỉ kho nhận" plain>{buyer?.toWh?.address}</Row>
        </div>
      ) : (
        <div className="dn-block">
          <Row label="Công ty mua" big>{c?.name || m.partyName || m.partyCode}</Row>
          <Row label="Địa chỉ" plain>{s?.address || c?.taxAddress}</Row>
          {m.shipCode && <div className="small">Mã giao hàng: {m.shipCode}{s?.contact ? ` · Người nhận: ${s.contact}` : ''}{s?.phone ? ` · ĐT ${s.phone}` : ''}</div>}
          <Row label="Mã số thuế">{c?.taxCode || s?.taxCode}</Row>
        </div>
      )}
      {!legal && <div className="dn-block">
        <div>Đơn vị vận chuyển: <b>{carrier}</b></div>
        <Row label="Số xe">{plate}</Row>
        {(drv || idc) && <div>Thông tin tài xế: {drv}{idc ? `, CCCD: ${idc}` : ''}{phone ? `, ĐT: ${phone}` : ''}</div>}
        {m.note && <div>Ghi chú: {m.note}</div>}
      </div>}
      <p style={{ margin: '10px 0 4px' }}><b>Thông tin hàng hóa</b></p>
      <table className="print-lines">
        <thead><tr><th>Số thứ tự</th><th>Mã hàng</th><th>Tên mặt hàng</th>{multi && <th>Số đơn</th>}<th>Đơn vị</th><th className="num">Số lượng xuất</th><th className="num">Số bao</th><th>Ghi chú</th></tr></thead>
        <tbody>{groups.map((g, i) => <tr key={g.item}><td style={{ textAlign: 'center' }}>{i + 1}</td><td>{g.item}</td><td>{g.itemName}</td>
          {multi && <td>{[...g.bySO].map(([so, k]) => <div key={so}>{so}{g.bySO.size > 1 ? `: ${fmtNum(k, 2)} kg` : ''}</div>)}</td>}
          <td style={{ textAlign: 'center' }}>{unitOf(g)}</td><td className="num">{fmtNum(g.kg, 2)}</td><td className="num">{fmtNum(g.bags)}</td><td></td></tr>)}</tbody>
        <tfoot>{multi && m.orderIds.map((oid) => { const ls = m.lines.filter((l) => l.orderId === oid); return <tr key={oid} className="sub-total"><td colSpan={5} style={{ textAlign: 'center' }}>Cộng đơn {oid}</td><td className="num">{fmtNum(ls.reduce((a, l) => a + (Number(l.kg) || 0), 0), 2)}</td><td className="num">{fmtNum(ls.reduce((a, l) => a + (Number(l.bags) || 0), 0))}</td><td></td></tr>; })}
          <tr><td colSpan={multi ? 5 : 4} style={{ textAlign: 'center' }}><b>Tổng cộng</b></td><td className="num"><b>{fmtNum(tot('kg'), 2)}</b></td><td className="num"><b>{fmtNum(tot('bags'))}</b></td><td></td></tr></tfoot>
      </table>
      {!legal && <PalletTable m={m} rows={palRows} />}
      <div className="dn-signs">
        <div><b>{legal ? `ĐẠI DIỆN ${legal.from.code}` : "ĐẠI DIỆN BÊN GIAO"}</b><br /><i className="small">(Ký và ghi rõ họ tên)</i></div>
        <div><b>{sto ? 'ĐẠI DIỆN KHO NHẬN' : legal ? `ĐẠI DIỆN ${legal.to.code}` : 'ĐẠI DIỆN KHÁCH HÀNG'}</b><br /><i className="small">(Ký và ghi rõ họ tên)</i></div>
      </div>
    </div>
  );
}

// Bảng pallet riêng, tách khỏi bảng hàng (phiếu giao hàng, phiếu nhập)
function PalletTable({ m, rows }) {
  if (m.palletMode === 'xa') return <p className="small" style={{ margin: '4px 0' }}>Hàng: <b>{MODE_LABEL.xa}</b></p>;
  if (!rows.length) return m.palletMode === 'pallet' ? <p className="small" style={{ margin: '4px 0' }}>Hàng: <b>Kiện</b></p> : null;
  return (
    <>
      <p style={{ margin: '8px 0 2px' }}><b>PALLET {m.type === 'in' ? 'NHẬP KÈM HÀNG' : 'XUẤT KÈM HÀNG'}</b> <span className="small">(hàng Kiện)</span></p>
      <table className="print-lines print-pallet-table">
        <thead><tr><th>STT</th><th>Mã pallet</th><th>Loại pallet</th><th className="num">Số lượng (cái)</th>{m.type !== 'in' && <th>Ghi chú</th>}</tr></thead>
        <tbody>{rows.map((p, i) => (
          <tr key={i}><td>{i + 1}</td><td>{p.code}</td><td>{p.name || p.material}{p.name && p.material && !p.name.includes(p.material) ? ` (${p.material})` : ''}</td>
            <td className="num"><b>{fmtInt(p.qty)}</b></td>{m.type !== 'in' && <td>{palletToText(p)}</td>}</tr>
        ))}</tbody>
        <tfoot><tr><td colSpan={3}>Cộng pallet</td><td className="num">{fmtInt(rows.reduce((a, p) => a + (Number(p.qty) || 0), 0))}</td>{m.type !== 'in' && <td></td>}</tr></tfoot>
      </table>
    </>
  );
}

function TplCopies({ tpl, m, copies, pals }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadMovementData(m).then(setData).catch((e) => setErr(e.message)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="error-box">{err}</div>;
  if (!data) return <div className="center">Đang tải…</div>;
  return (
    <div className="tpl-pages">
      {copies.map((c) => {
        const ps = pals(c);
        // Dòng pallet không trộn vào bảng hàng: in thành bảng pallet riêng ({{BẢNG PALLET}}, hoặc tự đặt ngay dưới bảng hàng)
        return <TemplateSheets key={c.key} tpl={tpl} data={{ ...data, palletRows: ps, palletModeText: MODE_LABEL[m.palletMode] || '', copyLabel: '', palletText: palletText({ palletMode: m.palletMode, pallets: ps }) }} />;
      })}
    </div>
  );
}

// Chọn / đổi hình thức xuất ngay lúc in phiếu giao hàng (không hiện khi in)
function SlipPallet({ m, managed, onSaved }) {
  const { email, name } = useApp();
  const kind = m.type === 'in' ? 'in' : 'out';
  const pending = needsPalletType(m);
  const [v, setV] = useState({ palletMode: m.palletMode || '', pallets: (m.pallets || []).map((p) => ({ ...p })) });
  const [open, setOpen] = useState(!m.palletMode || pending);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (m.status === 'cancelled') return null;
  const save = async () => {
    const e = palletError(v, m, kind, { managed });
    if (e) return setErr(e);
    setBusy(true); setErr('');
    try { await setSlipPallets(m.id, v, { email, name }, { managed }); setOpen(false); onSaved(); } catch (x) { setErr(x.code === 'permission-denied' ? 'Bạn không có quyền sửa phiếu này.' : x.message); }
    setBusy(false);
  };
  return (
    <div className="no-print slip-pallet">
      {!open ? (
        <div className="toolbar">
          <span>{kind === 'in' ? 'Hàng về' : 'Hàng'}: <b>{m.palletMode === 'pallet' ? (managed && m.pallets?.length ? `Kiện, ${palletText(m)}` : 'Kiện') : MODE_LABEL.xa}</b>{!managed && <span className="small"> · kho quản lý theo Kiện</span>}</span>
          <button className="btn sm" onClick={() => setOpen(true)}>Đổi</button>
        </div>
      ) : (
        <>
          <b>{pending ? '⚠ Hàng Kiện chưa chọn loại pallet: chọn pallet gỗ / nhựa / Kiện và số pallet rồi bấm Lưu' : m.palletMode ? 'Đổi Kiện / Xá, loại pallet' : 'Kiểm tra hàng Kiện / Xá, loại pallet trước khi in phiếu giao hàng'}</b>
          <PalletChoice value={v} onChange={setV} kind={kind} carrier={m.carrier} carrierName={m.carrierName} sto={m.orderType === 'STO' || String(m.orderId || '').startsWith('STO')} managed={managed}
            suggestQty={Math.ceil((m.lines || []).reduce((a, l) => a + (Number(l.pallets) || 0), 0)) || ''} />
          <ErrorBox error={err} />
          <div className="toolbar">
            <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
            {m.palletMode && !pending && <button className="btn" onClick={() => setOpen(false)}>Đóng</button>}
          </div>
        </>
      )}
    </div>
  );
}

// Phiếu xuất kho chuyển pháp nhân: hàng không rời kho, chỉ đổi công ty chủ hàng. Canh giữa, tiêu đề bảng chữ đậm trắng nền đen
// via: phần chuyển pháp nhân của phiếu giao khách (hàng lấy tồn pháp nhân khác), chỉ chuyển trên hệ thống
function LegalSlip({ m, from, to, wh, pick, via }) {
  // LE 2026-12-16: phiếu chuyển pháp nhân in theo mẫu phiếu giao hàng cho khách, bên bán / bên mua là 2 công ty
  if (!pick) {
    const g = new Map();
    for (const l of m.lines || []) { const x = g.get(l.item) || { item: l.item, itemName: l.itemName, kg: 0, bags: 0, bySO: new Map() }; x.kg += Math.abs(Number(l.kg) || 0); x.bags += Number(l.bags) || 0; g.set(l.item, x); }
    const tot = (k) => (m.lines || []).reduce((a, l) => a + Math.abs(Number(l[k]) || 0), 0);
    return <DeliveryNote m={{ ...m, palletMode: '' }} legal={{ from, to, via }} co={from} wh={wh} groups={[...g.values()]} multi={false} tot={tot} palRows={[]} settings={{}} carrier="" />;
  }
  const tot = (k) => (m.lines || []).reduce((s, l) => s + (Number(l[k]) || 0), 0);
  const CoBox = ({ label, c }) => (
    <td style={{ width: '50%', verticalAlign: 'top', textAlign: 'center', border: '1px solid #999', padding: 8 }}>
      <div className="small">{label}</div>
      <div style={{ fontWeight: 700 }}>{c.name || c.code}</div>
      <div className="small">Mã: {c.code}{c.taxCode ? ` · MST ${c.taxCode}` : ''}</div>
      {c.address && <div className="small">{c.address}</div>}
    </td>
  );
  return (
    <div className="legal-slip" style={{ textAlign: 'center' }}>
      <h2 className="print-title" style={{ marginBottom: 2 }}>{pick ? 'PHIẾU SOẠN HÀNG CHUYỂN PHÁP NHÂN' : via ? 'PHIẾU XUẤT KHO CHUYỂN PHÁP NHÂN' : 'PHIẾU XUẤT KHO'}</h2>
      <div className="small" style={{ marginBottom: 8 }}>{via ? `(${from.code} bán cho ${to.code} · chuyển trên hệ thống)` : '(Chuyển pháp nhân · hàng giữ nguyên tại kho)'} · Số <b>{m.id}</b> · Ngày {fmtDate(m.date)}</div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 8 }}><tbody><tr>
        <CoBox label={via ? 'Công ty bán' : 'Công ty xuất'} c={from} /><CoBox label="Công ty mua" c={to} />
      </tr></tbody></table>
      <div className="small" style={{ marginBottom: 6 }}>Kho: {wh ? `${wh.code || m.warehouse} – ${wh.name || ''}` : m.warehouse}{m.note ? ` · Ghi chú: ${m.note}` : ''}</div>
      <table className="print-lines" style={{ textAlign: 'center' }}>
        <thead><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th><th>Lot</th><th>Vị trí</th><th>TTHH</th><th>Số bao</th><th>Số lượng (kg)</th></tr></thead>
        <tbody>{(m.lines || []).map((l, i) => (
          <tr key={i}><td>{i + 1}</td><td>{l.item}</td><td>{l.itemName}</td><td>{l.lot}</td><td>{l.location}</td><td>{l.goodsStatus}</td><td>{fmtNum(l.bags)}</td><td>{fmtNum(Math.abs(Number(l.kg) || 0), 2)}</td></tr>
        ))}</tbody>
        <tfoot><tr><td colSpan={6}><b>Cộng</b></td><td><b>{fmtNum(tot('bags'))}</b></td><td><b>{fmtNum(Math.abs(tot('kg')), 2)}</b><div className="small">= {fmtNum(Math.abs(tot('kg')) / 1000, 3)} tấn</div></td></tr></tfoot>
      </table>
      <div className="print-signs">
        {['Người lập phiếu', 'Kế toán', `Đại diện ${from.code}`, `Đại diện ${to.code}`].map((s) => <div key={s}><b>{s}</b><br /><span className="small">(Ký, ghi rõ họ tên)</span><div className="sign-space" />{s === 'Người lập phiếu' ? m.createdByName : ''}</div>)}
      </div>
    </div>
  );
}
