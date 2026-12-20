import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { fmtNum } from '../../lib/utils';
import { logoOf } from '../../lib/logos';
import { isSelfPickup } from '../../lib/dispatch';
import { SlipQr } from '../../lib/qr';

// ============================================================================
// Phiếu xuất kho / phiếu nhập kho mặc định theo đúng mẫu phiếu giao hàng GHA LE gửi (20/12/2026):
//  đầu phiếu: logo + tên công ty (xanh đậm), địa chỉ, MST · góc phải "Số:" + dòng phụ (Shipment / đơn), gạch xanh dưới;
//  tiêu đề giãn chữ + ngày nghiêng; 2 khung BÊN GIAO HÀNG / BÊN NHẬN HÀNG (Công ty·Khách hàng + Địa chỉ);
//  khung THÔNG TIN VẬN CHUYỂN (Số xe, Tài xế | Số cont, SĐT); bảng STT · Mã hàng · Tên hàng · ĐVT · Số lượng · Số bao · Ghi chú,
//  dòng TỔNG CỘNG; 2 chữ ký BÊN GIAO HÀNG / BÊN NHẬN HÀNG. Tiêu đề khung / bảng nền xám xanh nhạt như mẫu.
//  QR nhỏ cạnh số phiếu giữ lại cho bảo vệ quét khi xe ra cổng. Mẫu in tự thiết kế (/mau-in) vẫn chọn được như trước.
// ============================================================================

const longDate = (s) => { const [y, mo, d] = String(s || '').split('-'); return y ? `Ngày ${d} tháng ${mo} năm ${y}` : ''; };

function Head({ m, co, settings, sub }) {
  const logo = logoOf(co);
  return (
    <div className="gha-head">
      {logo && <img src={logo} alt="" />}
      <div className="gha-co">
        <div className="gha-coname">{(co?.name || settings?.companyName || '').toUpperCase()}</div>
        {(co ? co.address : settings?.companyAddress) && <div>Địa chỉ: {co ? co.address : settings.companyAddress}</div>}
        {co?.taxCode && <div>MST: {co.taxCode}</div>}
      </div>
      <div className="gha-no">
        <div className="gha-so">Số: <b>{m.id}</b></div>
        {sub && <div>{sub}</div>}
      </div>
    </div>
  );
}

function Box({ title, rows }) {
  return (
    <div className="gha-box">
      <div className="gha-bt">{title}</div>
      <table><tbody>{rows.filter(([, v]) => v).map(([k, v, big]) => <tr key={k}><td className="lbl">{k}:</td><td>{big ? <b>{v}</b> : v}</td></tr>)}</tbody></table>
    </div>
  );
}

function Transport({ m, trip }) {
  const plate = m.plate || trip?.plate || '';
  const drv = m.driverName || trip?.driverName || '';
  const phone = m.driverPhone || trip?.driverPhone || '';
  return (
    <div className="gha-box">
      <div className="gha-bt">THÔNG TIN VẬN CHUYỂN</div>
      <table><tbody>
        <tr><td className="lbl">Số xe:</td><td className="half"><b>{plate}</b></td><td className="lbl">Số cont:</td><td>{m.contNo || ''}</td></tr>
        <tr><td className="lbl">Tài xế:</td><td className="half"><b>{drv}</b></td><td className="lbl">SĐT:</td><td>{phone}</td></tr>
      </tbody></table>
    </div>
  );
}

// Khung chữ ký (LE 20/12/2026): phiếu xuất 4 ô; phiếu nhập 3 ô + Đại diện NCC khi NCC tự giao hàng tại kho.
// QR (bảo vệ quét khi xe ra cổng) đặt nhỏ ở góc dưới phải, không chen vào đầu phiếu như mẫu GHA
export const OUT_SIGNS = ['NGƯỜI LẬP PHIẾU', 'THỦ KHO XUẤT', 'ĐẠI DIỆN VẬN TẢI', 'ĐẠI DIỆN KHÁCH HÀNG'];
export const IN_SIGNS = ['NGƯỜI LẬP PHIẾU', 'THỦ KHO NHẬN', 'ĐẠI DIỆN VẬN TẢI', 'ĐẠI DIỆN NCC'];
function Signs({ m, labels, wh }) {
  const names = [wh?.slipMaker || m.createdByName || '', wh?.keeperName || ''];
  return (
    <>
      <div className="gha-signs" style={{ gridTemplateColumns: `repeat(${labels.length}, 1fr)` }}>
        {labels.map((t, i) => (
          <div key={t} className="gha-sign"><b>{t}</b><i>(Ký, ghi rõ họ tên)</i><div className="gha-sp" /><div className="gha-maker">{names[i] ? String(names[i]).toUpperCase() : ' '}</div></div>
        ))}
      </div>
      <div className="gha-qr-row"><SlipQr id={m.id} tripId={m.tripId} size={16} /></div>
    </>
  );
}

// Bảng hàng đúng cột mẫu GHA; rows: [{ key, item, itemName, kg, bags, note, extra }]; subs: dòng cộng theo đơn (phiếu gộp)
function Lines({ rows, subs = [], tot, extraHead, extraCells }) {
  return (
    <table className="gha-lines">
      <thead><tr><th className="c-stt">STT</th><th className="c-code">Mã hàng</th><th className="c-name">Tên hàng</th><th className="c-unit">ĐVT</th><th className="c-num">Số lượng</th><th className="c-num">Số bao</th><th className="c-note">Ghi chú</th>{extraHead}</tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.key ?? i}><td className="c">{i + 1}</td><td className="nw">{r.item}</td><td>{r.itemName}</td><td className="c">KG</td>
            <td className="r">{fmtNum(r.kg)}</td><td className="r">{fmtNum(r.bags)}</td><td>{r.note}</td>{extraCells}</tr>
        ))}
        {subs.map((x) => <tr key={x.key} className="gha-sub"><td colSpan={4} className="r">{x.label}</td><td className="r">{fmtNum(x.kg)}</td><td className="r">{fmtNum(x.bags)}</td><td />{extraCells}</tr>)}
        <tr className="gha-total"><td colSpan={4} className="r"><b>TỔNG CỘNG</b></td><td className="r"><b>{fmtNum(tot('kg'))}</b></td><td className="r"><b>{fmtNum(tot('bags'))}</b></td><td />{extraCells}</tr>
      </tbody>
    </table>
  );
}

// ---------- Phiếu xuất kho (giao khách / chuyển kho STO) ----------
export function GhaOutSlip({ m, co, wh, buyer, trip, groups, multi, tot, pallets, settings, title }) {
  const sto = buyer?.sto || m.orderType === 'STO';
  const c = buyer?.customer; const s = buyer?.ship;
  const orders = m.orderIds?.length ? m.orderIds.join(', ') : m.orderId || '';
  const tid = m.tripId || trip?.id || '';
  const sub = tid ? `Shipment: ${tid}` : orders ? `Đơn hàng: ${orders}` : '';
  const rows = groups.map((g) => ({ key: g.item, item: g.item, itemName: g.itemName, kg: g.kg, bags: g.bags,
    note: multi && g.bySO.size ? [...g.bySO].map(([so, k]) => (g.bySO.size > 1 ? `${so}: ${fmtNum(k)} kg` : so)).join('; ') : '' }));
  const subs = multi ? m.orderIds.map((oid) => {
    const ls = m.lines.filter((l) => l.orderId === oid);
    return { key: oid, label: `Cộng đơn ${oid}`, kg: ls.reduce((a, l) => a + (Number(l.kg) || 0), 0), bags: ls.reduce((a, l) => a + (Number(l.bags) || 0), 0) };
  }) : [];
  return (
    <div className="gha-slip">
      <Head m={m} co={co} settings={settings} sub={sub} />
      <h1 className="gha-title">{title}</h1>
      <div className="gha-date">{longDate(m.date)}</div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {m.status === 'wait_release' && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ giải chấp hàng HTC: soạn hàng được, chỉ giao hàng khi đã lập lệnh giải chấp.</p>}
      <div className="gha-two">
        <Box title="BÊN GIAO HÀNG" rows={[['Công ty', co?.name || settings?.companyName, true], ['Địa chỉ', co ? co.address : settings?.companyAddress]]} />
        {sto
          ? <Box title="BÊN NHẬN HÀNG" rows={[['Kho nhận', buyer?.toWh?.name || m.partyName || m.partyCode, true], ['Địa chỉ', buyer?.toWh?.address]]} />
          : <Box title="BÊN NHẬN HÀNG" rows={[['Khách hàng', c?.name || m.partyName || m.partyCode, true], ['Địa chỉ', s?.address || c?.taxAddress || c?.billingAddress]]} />}
      </div>
      <Transport m={m} trip={trip} />
      <Lines rows={rows} subs={subs} tot={tot} />
      {pallets}
      <Signs m={m} labels={OUT_SIGNS} wh={wh} />
    </div>
  );
}

// ---------- Phiếu nhập kho ----------
export function GhaInSlip({ m, co, wh, trip, multi, byOrder, tot, pallets, settings, carrierDoc }) {
  const pend = m.status === 'pending';
  const sto = m.orderType === 'STO' || String(m.orderId || '').startsWith('STO');
  const ret = m.orderType === 'SO' || m.source === 'SO';
  // Bên giao: nhà cung cấp / khách trả hàng (lấy địa chỉ ở danh mục), STO: kho xuất
  const [giver, setGiver] = useState(null);
  useEffect(() => {
    if (!m.partyCode || sto) return;
    getDoc(doc(db, ret ? 'soldto' : 'suppliers', m.partyCode)).then((x) => x.exists() && setGiver(x.data())).catch(() => {});
  }, [m.partyCode, sto, ret]);
  // Ô "Đại diện NCC" chỉ khi NCC tự đến giao hàng tại kho (đơn mua, vận tải kiểu tự giao / không có đơn vị vận tải)
  const nccSigns = !sto && !ret && (isSelfPickup(carrierDoc) || !(m.carrier || trip?.carrier));
  const orders = multi ? m.orderIds.join(', ') : m.orderId || '';
  const sub = orders ? `${sto ? 'Lệnh chuyển kho' : ret ? 'Đơn bán trả về' : 'Đơn mua'}: ${orders}` : '';
  const lines = multi ? byOrder.flatMap((x) => m.lines.filter((l) => l.orderId === x.oid)) : m.lines;
  const rows = lines.map((l, i) => ({ key: i, item: l.item, itemName: l.itemName, kg: l.kg, bags: l.bags,
    note: [multi && l.orderId, l.lot && `Lot ${l.lot}`, l.location && `Vị trí ${l.location}`, l.goodsStatus && `${l.goodsStatus}${l.pledgee ? ` (${l.pledgee})` : ''}`].filter(Boolean).join(' · ') }));
  const subs = byOrder.map((x) => ({ key: x.oid, label: `Cộng đơn ${x.oid}${x.ref ? ` (${x.ref})` : ''}`, kg: x.kg, bags: x.bags }));
  return (
    <div className="gha-slip">
      <Head m={m} co={co} settings={settings} sub={sub} />
      <h1 className="gha-title">PHIẾU NHẬP KHO</h1>
      <div className="gha-date">{longDate(m.date)}</div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {pend && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ nhận hàng: thủ kho ghi số thực nhận, vị trí vào cột trống và xác nhận trên hệ thống.</p>}
      <div className="gha-two">
        <Box title="BÊN GIAO HÀNG" rows={[[sto ? 'Kho xuất' : ret ? 'Khách hàng' : 'Nhà cung cấp', giver?.name || m.partyName || m.partyCode, true], ['Địa chỉ', giver?.address || giver?.billingAddress || giver?.taxAddress]]} />
        <Box title="BÊN NHẬN HÀNG" rows={[['Công ty', co?.name || settings?.companyName, true], ['Kho nhập', wh ? wh.name : m.warehouse], ['Địa chỉ', wh?.address || (co ? co.address : '')]]} />
      </div>
      <Transport m={m} trip={trip} />
      <Lines rows={rows} subs={subs} tot={tot} extraHead={pend ? <><th>Thực nhận (kg)</th><th>Vị trí thực</th></> : null} extraCells={pend ? <><td /><td /></> : null} />
      {pallets}
      <Signs m={m} labels={nccSigns ? IN_SIGNS : IN_SIGNS.slice(0, 3)} wh={wh} />
    </div>
  );
}
