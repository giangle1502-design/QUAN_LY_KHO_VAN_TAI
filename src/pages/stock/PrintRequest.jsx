import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { fmtNum, normPlate } from '../../lib/utils';
import { loadGroupMovement } from '../../lib/printData';
import { groupOf, locIdOf } from '../../lib/whGroups';
import { logoOf } from '../../lib/logos';
import FitBox from '../../components/FitBox';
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
      // Thiếu tài xế / CCCD trên phiếu, chuyến: lấy theo danh mục Xe vận tải (biển số → tài xế thường chạy)
      const plate = normPlate(d.plate || trip?.plate);
      const veh = plate && !((d.driverName || trip?.driverName) && (d.idCard || trip?.idCard)) ? await one(['vehicles', plate]) : null;
      // Tên vị trí (Sotrans Cũ / Mới…) cho cột Vị trí xuất / nhập
      const locKeys = [...new Set((d.lines || []).filter((l) => l.location).map((l) => locIdOf(l.warehouse || d.warehouse, l.location)))];
      const locNames = Object.fromEntries(await Promise.all(locKeys.map((k) => one(['locations', k]).then((x) => [k, x?.name || '']))));
      setCtx({ cos, wh, trip, buyer, toWh, gs, veh, locNames });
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
  // Kính gửi = Kho chung (VD "KHO SOTRANS CHỢ ĐỆM"), không phải kho pháp nhân (LE 20/12/2026)
  const whName = groupOf(m.warehouse)?.name || ctx.wh?.name || m.warehouse;
  const file = `${m.type === 'out' ? 'De_nghi_xuat' : 'De_nghi_nhap'}_${m.id}_${co.code}`;
  return (
    <div style={{ margin: '16px auto', maxWidth: m.type === 'out' ? 900 : 1300 }}>
      {m.type === 'out' && (() => {
        const t = transportOf(m, ctx);
        const miss = [!t.plate && 'số xe', !t.driver && 'tên tài xế', !t.idCard && 'CCCD'].filter(Boolean);
        return miss.length ? <div className="no-print" style={{ background: '#fdecea', color: '#b71c1c', border: '1px solid #f5c2c0', padding: '6px 10px', marginBottom: 8, fontSize: 13 }}>
          ⚠ Thiếu {miss.join(', ')}: kho ngoài sẽ không xuất hàng. Vận tải chỉ định xe / tài xế ở Shipment rồi mở lại phiếu này.</div> : null;
      })()}
      {m.type !== 'out' && <style>{'@page { size: A4 landscape; margin: 10mm; }'}</style>}
      <FitBox width={m.type === 'out' ? 820 : 1120}>
        <div ref={ref} className="print-page req-page" style={{ minHeight: 0, pageBreakAfter: 'always', maxWidth: 'none' }}>
          {m.type === 'out' ? <OutBody m={m} co={co} lines={lines} ctx={ctx} whName={whName} myName={myName} /> : <InBody m={m} co={co} lines={lines} ctx={ctx} whName={whName} />}
        </div>
      </FitBox>
      <div className="no-print" style={{ textAlign: 'center', marginTop: 6 }}><CopyImageButton target={ref} fileName={file} /></div>
    </div>
  );
}

// Người lập phiếu mặc định (LE 20/12/2026): Lê Thị Ngọc Ngân + chữ ký; pháp nhân có đặt "Tên người ký" / "Chữ ký" riêng thì lấy của pháp nhân
const DEFAULT_SIGN_NAME = 'LÊ THỊ NGỌC NGÂN';
const DEFAULT_SIGN = '/sign-ngoc-ngan.png';

// Số xe / tài xế / CCCD: phiếu → chuyến → danh mục Xe (kho ngoài chỉ xuất khi có đủ, LE 20/12/2026)
const transportOf = (m, { trip, veh } = {}) => ({
  plate: m.plate || trip?.plate || '',
  driver: m.driverName || trip?.driverName || veh?.driverName || '',
  idCard: m.idCard || trip?.idCard || veh?.idCard || '',
});

// Vị trí xuất theo hệ thống (LE 20/12/2026): "KHO SOTRANS CHỢ ĐỆM (KHO CŨ)" = tên Kho chung (tên vị trí)
// Kiện / Xá của phiếu xuất (palletMode trên phiếu hoặc từng dòng phiếu gộp)
const kienXa = (m, lines) => [...new Set([m.palletMode, ...lines.map((l) => l.pack?.palletMode)].filter(Boolean)
  .map((v) => (String(v).toLowerCase().startsWith('x') ? 'Xá' : 'Kiện')))].join(' / ');

// Tình trạng hàng hóa dạng "KTC - Không thế chấp", "DGC - Đã giải chấp" (không ghép mã hàng như Ecount nữa, LE 20/12/2026)
const GS_DEFAULT = { KTC: 'Không thế chấp', HTC: 'Hàng thế chấp', DGC: 'Đã giải chấp' };
const gsText = (code, gs = {}) => { const nm = gs[code] && gs[code] !== code ? gs[code] : GS_DEFAULT[code]; return nm ? `${code} - ${nm}` : code; };

function posName(m, l, whName, ctx) {
  if (!l.location) return String(whName || '').toUpperCase();
  const nm = l.locationName || ctx.locNames?.[locIdOf(l.warehouse || m.warehouse, l.location)] || l.location;
  const w = String(whName || '').toUpperCase();
  const n = String(nm).toUpperCase();
  // Chỉ lấy phần trong ngoặc cuối của tên vị trí (VD "SOTRAN CHỢ ĐỆM 2 (KHO MỚI)" → "KHO MỚI") cho gọn (LE 20/12/2026)
  const inner = (n.match(/\(([^()]+)\)\s*$/) || [])[1] || n;
  return !w ? inner : `${w} (${inner.trim()})`;
}

function OutBody({ m, co, lines, ctx, whName }) {
  const { trip } = ctx;
  const { plate, driver, idCard } = transportOf(m, ctx);
  const carrier = m.carrier || trip?.carrier || '';
  const logo = logoOf(co);
  const tKg = lines.reduce((t, l) => t + abs(l.kg), 0);
  const tBags = lines.reduce((t, l) => t + abs(l.bags), 0);
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        {logo && <img src={logo} alt="" style={{ height: 64, maxWidth: 150, objectFit: 'contain' }} />}
        <div style={{ flex: 1 }}>
          <h2 style={{ textAlign: 'center', color: '#e0533d', margin: '4px 0 12px', fontSize: 26 }}>PHIẾU ĐỀ NGHỊ XUẤT KHO</h2>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', fontSize: 13 }}>
            <span>Ngày xuất: <b>{dmy(m.date)}</b></span><span>Số đơn hàng: <b>{m.orderIds?.join(', ') || m.orderId || ''}</b></span><span>Số phiếu xuất kho: <b>{m.id}</b></span>
          </div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <SlipQr id={m.id} tripId={m.tripId} size={24} />
        </div>
      </div>
      <div style={{ fontSize: 14, lineHeight: 1.7, marginTop: 6 }}>
        <div>Kính gửi: <b>{whName}</b></div>
        {/* Đề nghị xuất cho chính pháp nhân chủ hàng (VAP / PLA), không ghi khách để kho ngoài không biết khách (LE 20/12/2026) */}
        <div>Đề nghị xuất hàng cho <b>{String(co.name || co.code || '').toUpperCase()}</b></div>
        {co.address && <div>Địa chỉ: {co.address}</div>}
        {co.taxCode && <div>Mã số thuế: <b>{co.taxCode}</b></div>}
        <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
          <span>Đơn vị vận tải: <b>{carrier}</b></span><span>Số xe: <b>{plate}</b></span>
          <span>Tên tài xế: <b>{driver}{idCard ? ` CCCD: ${idCard}` : ''}</b></span>
        </div>
      </div>
      {/* Hàng Kiện: chữ KIỆN đỏ ngay trên cột Tình trạng hàng hóa; hàng Xá không ghi (LE 20/12/2026) */}
      <div style={{ textAlign: 'right', minHeight: 6, marginTop: 4 }}>
        {kienXa(m, lines).includes('Kiện') && <b style={{ color: '#d32f2f', fontSize: 20, paddingRight: 30 }}>KIỆN</b>}
      </div>
      <table className="req-table" style={{ width: '100%', marginTop: 2 }}>
        <thead><tr><th>Số thứ tự</th><th>Mã hàng</th><th>Tên mặt hàng</th><th>Vị trí xuất</th><th>Đơn vị</th><th>Số lượng xuất</th><th>Số bao</th><th>Tình trạng hàng hóa</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}><td style={{ textAlign: 'center' }}>{i + 1}</td><td>{l.item}</td><td>{l.itemName}</td><td>{posName(m, l, whName, ctx)}</td><td style={{ textAlign: 'center' }}>KG</td>
              <td className="num">{fmtNum(abs(l.kg))}</td><td className="num">{fmtNum(abs(l.bags))}</td>
              <td>{gsText(l.goodsStatus || 'KTC', ctx.gs)}{l.lot ? ` · lot ${l.lot}` : ''}</td></tr>
          ))}
          <tr className="sub-total"><td colSpan={5} style={{ textAlign: 'center' }}><b>Tổng cộng</b></td><td className="num"><b>{fmtNum(tKg)}</b></td><td className="num"><b>{fmtNum(tBags)}</b></td><td /></tr>
        </tbody>
      </table>
      <div className="req-signs">
        {[['KẾ TOÁN', co.reqSignName || DEFAULT_SIGN_NAME, co.reqSign || DEFAULT_SIGN], ['THỦ KHO XUẤT'], ['ĐƠN VỊ VẬN CHUYỂN'], ['KHÁCH HÀNG NHẬN']].map(([t, who, img]) => (
          <div key={t}><b>{t}</b><div className="small"><i>(Ký và ghi rõ họ tên)</i></div>
            <div className="req-sign-space">{img ? <img src={img} alt="" /> : null}</div><b>{who ? String(who).toUpperCase() : ''}</b></div>
        ))}
      </div>
    </>
  );
}

function InBody({ m, co, lines, ctx, whName }) {
  const { trip, gs } = ctx;
  const carrier = m.carrier || trip?.carrier || '';
  const packOf = (l) => l.pack?.palletMode || m.palletMode || l.packing || '';
  const rows = lines.map((l) => ({ item: l.item, itemName: l.itemName, kg: abs(l.kg), bags: abs(l.bags), location: l.locationName || l.location || whName,
    contNo: l.contNo || m.contNo || '', carrier, status: gs[l.goodsStatus] || l.goodsStatus || '', pack: packText(packOf(l)) }));
  return <InRequestSheet co={co} whName={whName} date={m.date} rows={rows} />;
}

// Hình thức vận chuyển theo mẫu gửi kho ngoài: Kiện / pallet → "pallet", xá → "Xá"
export const packText = (v) => { const k = String(v || '').toLowerCase(); return !k ? '' : k.includes('pallet') || k.includes('ki') ? 'Kiện' : k.startsWith('x') ? 'Xá' : v; };
const longDate2 = (s) => { const [y, m, d] = String(s || '').split('-'); return y ? `Ngày ${d} tháng ${m} năm ${y}` : ''; };
const vn = (x) => (Number(x) ? Number(x).toLocaleString('vi-VN', { maximumFractionDigits: 3 }) : '');

// Đề nghị nhập kho (mẫu đã duyệt với Sotrans / Linh Phát, có dấu mộc pháp nhân): dùng cho 1 phiếu nhập và Kế hoạch nhập kho
// rows: [{ item, itemName, kg, bags, location, contNo, carrier, status, pack }]
export function InRequestSheet({ co, whName, date, rows }) {
  const conts = new Set(rows.map((r) => r.contNo).filter(Boolean));
  const tKg = rows.reduce((t, r) => t + n(r.kg), 0);
  const tBags = rows.reduce((t, r) => t + n(r.bags), 0);
  const coName = (co?.name || co?.code || '').toUpperCase();
  const wn = String(whName || '').toUpperCase();
  return (
    <div className="req-in">
      <div className="req-in-head"><b>{coName}</b><i>{longDate2(date)}</i></div>
      <h2>ĐỀ NGHỊ NHẬP KHO</h2>
      <div className="req-in-to">Kính gửi: {wn}</div>
      <p>Ngày <b>{dmy(date)}</b>, <b>{coName}</b> gửi đề nghị nhập kho đến <b>{wn}</b> với chi tiết thông tin hàng hóa như sau:</p>
      <table className="req-in-table">
        <colgroup>{[3, 9, 20, 9, 5, 11, 13, 8, 10, 12].map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
        <thead><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th><th>Số lượng 1 cont (kg)</th><th>Số bao</th><th>Vị trí nhập</th><th>Số cont</th><th>Nhà vận chuyển</th><th>Tình trạng hàng hóa</th><th>Hình thức vận chuyển</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}><td className="c">{i + 1}</td><td>{r.item}</td><td>{r.itemName}</td><td className="r">{vn(r.kg)}</td><td className="r">{vn(r.bags)}</td>
              <td>{r.location}</td><td className="c nowrap">{r.contNo}</td><td className="c">{r.carrier}</td><td className="c">{r.status}</td><td className="c">{r.pack}</td></tr>
          ))}
          <tr className="tot"><td colSpan={3} className="c"><b>TỔNG: {conts.size || rows.length} {conts.size ? 'cont' : 'dòng'}</b></td>
            <td className="r"><b>{vn(tKg)}</b></td><td className="r"><b>{vn(tBags)}</b></td><td colSpan={5} /></tr>
        </tbody>
      </table>
      <div className="req-in-foot"><b>{coName}</b><div className="req-stamp">{co?.stamp ? <img src={co.stamp} alt="" /> : null}</div></div>
    </div>
  );
}
