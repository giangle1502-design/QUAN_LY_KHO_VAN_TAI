import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { fmtNum } from '../../lib/utils';
import { loadGroupMovement } from '../../lib/printData';
import { SlipQr } from '../../lib/qr';
import { CopyImageButton } from '../sale/debt/PeriodReport';

// ============================================================================
// 📨 Phiếu đề nghị xuất kho / Đề nghị nhập kho cho kho thuê ngoài không dùng app (Sotrans, Linh Phát…) – LE 20/12/2026.
// Giữ cách làm cũ: mỗi pháp nhân 1 phiếu riêng (phiếu có hàng của nhiều pháp nhân → mỗi pháp nhân 1 trang),
// copy hình từng phiếu dán vào Zalo gửi kho, hoặc in / lưu PDF.
// /kho/phieu/:id/de-nghi
// ============================================================================

const n = (v) => Number(v) || 0;
const abs = (v) => Math.abs(n(v));
const dmy = (s) => (s ? s.split('-').reverse().join('/') : '');
const longDate = (s) => { const [y, m, d] = String(s || '').split('-'); return y ? `Ngày ${Number(d)} tháng ${Number(m)} năm ${y}` : ''; };
const one = (code) => (code ? getDoc(doc(db, ...code)).then((x) => (x.exists() ? x.data() : null)).catch(() => null) : Promise.resolve(null));

export default function PrintRequest() {
  const { id } = useParams();
  const { name: myName } = useApp();
  const [m, setM] = useState(undefined);
  const [ctx, setCtx] = useState({ cos: {}, wh: null, trip: null, buyer: null, ship: null, toWh: null, gs: {} });

  useEffect(() => {
    (async () => {
      const s = await getDoc(doc(db, 'movements', id));
      if (!s.exists()) return setM(null);
      const d0 = { ...s.data(), id: s.id };
      const d = d0.groupId ? await loadGroupMovement(d0).catch(() => d0) : d0;
      setM(d);
      const codes = [...new Set([d.company, ...(d.lines || []).map((l) => l.company)].filter(Boolean))];
      const sto = d.orderType === 'STO' || String(d.orderId || '').startsWith('STO');
      const [cos, wh, trip, buyer, gsSnap, order] = await Promise.all([
        Promise.all(codes.map((c) => one(['companies', c]).then((x) => [c, x || { code: c, name: c }]))).then(Object.fromEntries),
        one(d.warehouse && ['warehouses', d.warehouse]),
        one(d.tripId && ['trips', d.tripId]),
        one(d.type === 'out' && !sto && d.partyCode && ['soldto', d.partyCode]),
        getDocs(collection(db, 'goodsStatus')).catch(() => null),
        one(sto && d.orderId && ['orders', String(d.orderId).split(',')[0].trim()]),
      ]);
      const to = order?.toWarehouse || order?.lines?.find((l) => l.toWarehouse)?.toWarehouse || '';
      const toWh = to ? (await one(['warehouses', to])) || { code: to, name: to } : null;
      const gs = Object.fromEntries((gsSnap?.docs || []).map((x) => [x.id, x.data().name || x.id]));
      setCtx({ cos, wh, trip, buyer, toWh, gs });
    })().catch(() => setM(null));
  }, [id]);

  // Mỗi pháp nhân 1 phiếu
  const pages = useMemo(() => {
    if (!m) return [];
    const by = new Map();
    for (const l of m.lines || []) {
      if (!abs(l.kg) && !abs(l.bags)) continue;
      const c = l.company || m.company || '';
      if (!by.has(c)) by.set(c, []);
      by.get(c).push(l);
    }
    return [...by.entries()].map(([co, lines]) => ({ co, lines }));
  }, [m]);

  if (m === undefined) return <div className="print-page">Đang tải…</div>;
  if (!m) return <div className="print-page">Không tìm thấy phiếu.</div>;
  return (
    <div style={{ background: '#eef1f5', minHeight: '100vh', paddingBottom: 20 }}>
      <div className="no-print row gap wrap" style={{ padding: 12, background: '#fff', borderBottom: '1px solid #ddd' }}>
        <b>📨 {m.type === 'out' ? 'Phiếu đề nghị xuất kho' : 'Đề nghị nhập kho'} · {m.id}</b>
        <span className="muted small">{pages.length > 1 ? `${pages.length} pháp nhân → ${pages.length} phiếu riêng. ` : ''}Bấm "Copy hình" dưới từng phiếu rồi dán (Ctrl+V) vào Zalo gửi kho.</span>
        <button type="button" className="btn" onClick={() => window.print()}>🖨 In / Lưu PDF</button>
      </div>
      {pages.map((p) => <RequestPage key={p.co} m={m} co={ctx.cos[p.co] || { code: p.co, name: p.co }} lines={p.lines} ctx={ctx} myName={myName} />)}
    </div>
  );
}

function RequestPage({ m, co, lines, ctx, myName }) {
  const ref = useRef(null);
  const whName = ctx.wh?.name || m.warehouse;
  const file = `${m.type === 'out' ? 'De_nghi_xuat' : 'De_nghi_nhap'}_${m.id}_${co.code}`;
  return (
    <div style={{ margin: '16px auto', maxWidth: 900 }}>
      <div ref={ref} className="print-page req-page" style={{ minHeight: 0, pageBreakAfter: 'always' }}>
        {m.type === 'out' ? <OutBody m={m} co={co} lines={lines} ctx={ctx} whName={whName} myName={myName} /> : <InBody m={m} co={co} lines={lines} ctx={ctx} whName={whName} />}
      </div>
      <div className="no-print" style={{ textAlign: 'center', marginTop: 6 }}><CopyImageButton target={ref} fileName={file} /></div>
    </div>
  );
}

function OutBody({ m, co, lines, ctx, whName, myName }) {
  const { trip, buyer, toWh } = ctx;
  const plate = m.plate || trip?.plate || '';
  const driver = m.driverName || trip?.driverName || '';
  const idCard = m.idCard || trip?.idCard || '';
  const carrier = m.carrier || trip?.carrier || '';
  const toName = toWh ? `${toWh.name || toWh.code} (chuyển kho)` : buyer?.name || m.partyName || m.partyCode || '';
  const addr = toWh ? toWh.address || '' : buyer?.address || '';
  const tKg = lines.reduce((t, l) => t + abs(l.kg), 0);
  const tBags = lines.reduce((t, l) => t + abs(l.bags), 0);
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <h2 style={{ textAlign: 'center', color: '#e0533d', margin: '4px 0 12px', fontSize: 26 }}>PHIẾU ĐỀ NGHỊ XUẤT KHO</h2>
          <div className="row" style={{ justifyContent: 'space-between', fontSize: 13 }}>
            <span>Ngày xuất: <b>{dmy(m.date)}</b></span><span>Số đơn hàng: <b>{m.orderIds?.join(', ') || m.orderId || ''}</b></span><span>Số phiếu xuất kho: <b>{m.id}</b></span>
          </div>
        </div>
        <SlipQr id={m.id} tripId={m.tripId} size={24} />
      </div>
      <div style={{ fontSize: 14, lineHeight: 1.7, marginTop: 6 }}>
        <div>Kính gửi: <b>{whName}</b></div>
        <div>Đề nghị xuất hàng của <b>{co.name || co.code}</b> cho <b>{toName}</b></div>
        {addr && <div>Địa chỉ: {addr}</div>}
        <div>Kho xuất: <b>{whName}</b></div>
        <div className="row" style={{ gap: 40, flexWrap: 'wrap' }}>
          <span>Đơn vị vận tải: <b>{carrier}</b></span><span>Số xe: <b>{plate}</b></span>
          <span>Tên tài xế: <b>{driver}{idCard ? ` CCCD: ${idCard}` : ''}</b></span>
        </div>
      </div>
      <table className="print-lines" style={{ width: '100%', marginTop: 10 }}>
        <thead><tr><th>STT</th><th>Mã hàng</th><th>Tên mặt hàng</th><th>Đơn vị</th><th>Số lượng xuất</th><th>Số bao</th><th>Tình trạng hàng hóa</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}><td style={{ textAlign: 'center' }}>{i + 1}</td><td>{l.item}</td><td>{l.itemName}</td><td style={{ textAlign: 'center' }}>KG</td>
              <td className="num">{fmtNum(abs(l.kg))}</td><td className="num">{fmtNum(abs(l.bags))}</td>
              <td>{l.goodsStatus || 'KTC'}-{l.item}{l.lot ? ` · lot ${l.lot}` : ''}</td></tr>
          ))}
          <tr className="sub-total"><td colSpan={4} style={{ textAlign: 'center' }}><b>Tổng cộng</b></td><td className="num"><b>{fmtNum(tKg)}</b></td><td className="num"><b>{fmtNum(tBags)}</b></td><td /></tr>
        </tbody>
      </table>
      <div className="print-signs">
        {[['KẾ TOÁN', myName], ['THỦ KHO XUẤT'], ['ĐƠN VỊ VẬN CHUYỂN'], ['KHÁCH HÀNG NHẬN']].map(([t, who]) => (
          <div key={t}><b>{t}</b><div className="small"><i>(Ký và ghi rõ họ tên)</i></div><div className="sign-space" /><b>{who ? String(who).toUpperCase() : ''}</b></div>
        ))}
      </div>
    </>
  );
}

function InBody({ m, co, lines, ctx, whName }) {
  const { trip, gs } = ctx;
  const carrier = m.carrier || trip?.carrier || '';
  const conts = new Set(lines.map((l) => l.contNo || m.contNo).filter(Boolean));
  const tKg = lines.reduce((t, l) => t + abs(l.kg), 0);
  const tBags = lines.reduce((t, l) => t + abs(l.bags), 0);
  const packOf = (l) => { const md = l.pack?.palletMode || m.palletMode; return md === 'xa' ? 'Xá' : md === 'pallet' ? 'Kiện' : l.packing || ''; };
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', borderBottom: '2px solid #1e3a5f', paddingBottom: 8 }}>
        <b style={{ color: '#1e3a5f' }}>{(co.name || co.code).toUpperCase()}</b><i>{longDate(m.date)}</i>
      </div>
      <h2 style={{ textAlign: 'center', margin: '18px 0 4px' }}>ĐỀ NGHỊ NHẬP KHO</h2>
      <p style={{ textAlign: 'center', margin: 0 }}><b>Kính gửi: {whName.toUpperCase()}</b></p>
      <p style={{ fontSize: 14 }}>Ngày <b>{dmy(m.date)}</b>, <b>{(co.name || co.code).toUpperCase()}</b> gửi đề nghị nhập kho đến <b>{whName.toUpperCase()}</b> với chi tiết thông tin hàng hóa như sau:</p>
      <table className="print-lines" style={{ width: '100%' }}>
        <thead><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th><th>Số lượng 1 cont (kg)</th><th>Số bao</th><th>Vị trí nhập</th><th>Số cont</th><th>Nhà vận chuyển</th><th>Tình trạng hàng hóa</th><th>Hình thức vận chuyển</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}><td style={{ textAlign: 'center' }}>{i + 1}</td><td>{l.item}</td><td>{l.itemName}</td><td className="num">{fmtNum(abs(l.kg))}</td><td className="num">{fmtNum(abs(l.bags))}</td>
              <td>{l.location || whName}</td><td>{l.contNo || m.contNo || ''}</td><td style={{ textAlign: 'center' }}>{carrier}</td>
              <td style={{ textAlign: 'center' }}>{gs[l.goodsStatus] || l.goodsStatus || ''}</td><td style={{ textAlign: 'center' }}>{packOf(l)}</td></tr>
          ))}
          <tr className="sub-total"><td colSpan={3} style={{ textAlign: 'center' }}><b>TỔNG: {conts.size || lines.length} {conts.size ? 'cont' : 'dòng'}</b></td>
            <td className="num"><b>{fmtNum(tKg)}</b></td><td className="num"><b>{fmtNum(tBags)}</b></td><td colSpan={5} /></tr>
        </tbody>
      </table>
      <div style={{ textAlign: 'right', marginTop: 24, marginRight: 24 }}><b>{(co.name || co.code).toUpperCase()}</b><div className="sign-space" /></div>
    </>
  );
}
