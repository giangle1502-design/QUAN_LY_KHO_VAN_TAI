import { fmtNum } from '../../lib/utils';
import { logoOf } from '../../lib/logos';
import { SlipQr } from '../../lib/qr';

// ============================================================================
// Phiếu xuất kho / phiếu nhập kho mặc định theo bố cục phiếu giao hàng GHA (LE duyệt mẫu 20/12/2026):
//  đầu phiếu logo + tên, địa chỉ, MST công ty chủ hàng · số phiếu, QR góc phải; tiêu đề + ngày;
//  2 khung Bên giao / Bên nhận cạnh nhau; khung Thông tin vận chuyển; bảng hàng (tiêu đề nền đen chữ trắng, canh giữa,
//  Mã hàng không xuống dòng); chữ ký. Mẫu in tự thiết kế (/mau-in) vẫn chọn được như trước.
// ============================================================================

const longDate = (s) => { const [y, mo, d] = String(s || '').split('-'); return y ? `Ngày ${d} tháng ${mo} năm ${y}` : ''; };

function Head({ m, co, settings, extra }) {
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
        <div>
          <div>Số: <b>{m.id}</b></div>
          {extra}
        </div>
        <SlipQr id={m.id} tripId={m.tripId} size={20} />
      </div>
    </div>
  );
}

function Box({ title, rows }) {
  const shown = rows.filter(([, v]) => v);
  return (
    <div className="gha-box">
      <div className="gha-bt">{title}</div>
      <table><tbody>{shown.map(([k, v, big]) => <tr key={k}><td className="lbl">{k}:</td><td>{big ? <b>{v}</b> : v}</td></tr>)}</tbody></table>
    </div>
  );
}

function Transport({ m, carrier, trip, orderLabel, orderText }) {
  const plate = m.plate || trip?.plate || '';
  const drv = m.driverName || trip?.driverName || '';
  const idc = m.idCard || trip?.idCard || '';
  const phone = m.driverPhone || trip?.driverPhone || '';
  const cells = [['Đơn vị VT', carrier], ['Số cont', m.contNo, true], ['Số xe', plate, true], ['Tài xế', drv, true], ['CCCD', idc], ['SĐT', phone], [orderLabel, orderText]].filter(([, v]) => v);
  if (!cells.length && !m.note) return null;
  const pairs = [];
  for (let i = 0; i < cells.length; i += 2) pairs.push(cells.slice(i, i + 2));
  return (
    <div className="gha-box">
      <div className="gha-bt">THÔNG TIN VẬN CHUYỂN</div>
      <table><tbody>
        {pairs.map((p, i) => (
          <tr key={i}>{p.map(([k, v, big]) => [<td key={`${k}l`} className="lbl">{k}:</td>, <td key={k}>{big ? <b>{v}</b> : v}</td>])}{p.length === 1 && <><td /><td /></>}</tr>
        ))}
        {m.note && <tr><td className="lbl">Ghi chú:</td><td colSpan={3}>{m.note}</td></tr>}
      </tbody></table>
    </div>
  );
}

function Signs({ list, m }) {
  return (
    <div className="gha-signs" style={{ gridTemplateColumns: `repeat(${list.length}, 1fr)` }}>
      {list.map((s) => <div key={s}><b>{s.toUpperCase()}</b><div><i className="small">(Ký, ghi rõ họ tên{/khách|nhận hàng/i.test(s) ? ', đóng dấu' : ''})</i></div><div className="sign-space" />{s === 'Người lập phiếu' ? m.createdByName || '' : ''}</div>)}
    </div>
  );
}

// ---------- Phiếu xuất kho (giao khách / chuyển kho STO) ----------
export function GhaOutSlip({ m, carrier, co, wh, buyer, trip, groups, multi, tot, pallets, settings, title }) {
  const sto = buyer?.sto || m.orderType === 'STO';
  const c = buyer?.customer; const s = buyer?.ship;
  const orderText = m.orderIds?.length > 1 ? m.orderIds.join(', ') : m.orderId ? `${m.orderId}${m.orderRef ? ` (${m.orderRef})` : ''}` : '';
  return (
    <div className="gha-slip">
      <Head m={m} co={co} settings={settings} extra={m.groupMoves ? <div className="small">Gộp phiếu {m.groupMoves.map((x) => x.id).join(', ')}</div> : null} />
      <h1 className="gha-title">{title}</h1>
      <div className="gha-date">{longDate(m.date)}</div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {m.status === 'wait_release' && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ giải chấp hàng HTC: soạn hàng được, chỉ giao hàng khi đã lập lệnh giải chấp.</p>}
      <div className="gha-two">
        <Box title={sto ? 'KHO XUẤT' : 'BÊN GIAO HÀNG'} rows={[['Công ty', co?.name || settings?.companyName, true], ['Kho xuất', wh ? wh.name : m.warehouse], ['Địa chỉ', wh?.address]]} />
        {sto ? (
          <Box title="KHO NHẬN" rows={[['Kho nhận', buyer?.toWh?.name || m.partyName || m.partyCode, true], ['Địa chỉ', buyer?.toWh?.address]]} />
        ) : (
          <Box title="BÊN NHẬN HÀNG" rows={[['Khách hàng', c?.name || m.partyName || m.partyCode, true], ['Địa chỉ', s?.address || c?.taxAddress || c?.billingAddress], ['MST', c?.taxCode || s?.taxCode],
            ['Mã giao', m.shipCode ? `${m.shipCode}${s?.contact ? ` · Người nhận: ${s.contact}` : ''}${s?.phone ? ` · ĐT ${s.phone}` : ''}` : '']]} />
        )}
      </div>
      <Transport m={m} carrier={carrier} trip={trip} orderLabel={sto ? 'Lệnh chuyển kho' : 'Số đơn hàng'} orderText={orderText} />
      <table className="gha-lines">
        <thead><tr><th className="fit">STT</th><th className="fit">Mã hàng</th><th className="gha-name">Tên hàng</th>{multi && <th className="fit">Số đơn</th>}<th className="fit">ĐVT</th><th className="fit">Số lượng</th><th className="fit">Số bao</th><th className="gha-note">Ghi chú</th></tr></thead>
        <tbody>
          {groups.map((g, i) => (
            <tr key={g.item}><td>{i + 1}</td><td className="nw">{g.item}</td><td>{g.itemName}</td>
              {multi && <td className="nw">{[...g.bySO].map(([so, k]) => <div key={so}>{so}{g.bySO.size > 1 ? `: ${fmtNum(k)} kg` : ''}</div>)}</td>}
              <td>KG</td><td className="nw">{fmtNum(g.kg)}</td><td className="nw">{fmtNum(g.bags)}</td><td /></tr>
          ))}
          {multi && m.orderIds.map((oid) => {
            const ls = m.lines.filter((l) => l.orderId === oid);
            return <tr key={oid} className="gha-sub"><td colSpan={5}>Cộng đơn {oid}</td><td className="nw">{fmtNum(ls.reduce((a, l) => a + (Number(l.kg) || 0), 0))}</td><td className="nw">{fmtNum(ls.reduce((a, l) => a + (Number(l.bags) || 0), 0))}</td><td /></tr>;
          })}
          <tr><td colSpan={multi ? 5 : 4}><b>TỔNG CỘNG</b></td><td className="nw"><b>{fmtNum(tot('kg'))}</b></td><td className="nw"><b>{fmtNum(tot('bags'))}</b></td><td /></tr>
        </tbody>
      </table>
      {pallets}
      <Signs m={m} list={sto ? ['Người lập phiếu', 'Thủ kho', 'Tài xế', 'Kho nhận'] : ['Người lập phiếu', 'Thủ kho', 'Tài xế', 'Bên nhận hàng']} />
    </div>
  );
}

// ---------- Phiếu nhập kho ----------
export function GhaInSlip({ m, carrier, co, wh, trip, multi, byOrder, tot, pallets, settings }) {
  const pend = m.status === 'pending';
  const pal = m.palletMode !== 'xa';
  const sto = m.orderType === 'STO' || String(m.orderId || '').startsWith('STO');
  const ret = m.orderType === 'SO' || m.source === 'SO';
  const giverLabel = sto ? 'Kho xuất' : ret ? 'Khách trả hàng' : 'Nhà cung cấp';
  const orderText = multi ? m.orderIds.join(', ') : m.orderId ? `${m.orderId}${m.orderRef ? ` (${m.orderRef})` : ''}` : '';
  const lines = multi ? byOrder.flatMap((x) => m.lines.filter((l) => l.orderId === x.oid)) : m.lines;
  const nBefore = 7 + (multi ? 1 : 0); // STT, [Số đơn], Mã, Tên, Lot, Vị trí, TTHH, ĐVT
  return (
    <div className="gha-slip">
      <Head m={m} co={co} settings={settings} extra={null} />
      <h1 className="gha-title">PHIẾU NHẬP KHO</h1>
      <div className="gha-date">{longDate(m.date)}</div>
      {m.status === 'cancelled' && <div className="error-box">PHIẾU ĐÃ HỦY: {m.cancelReason}</div>}
      {pend && <p className="small" style={{ textAlign: 'center' }}>Phiếu chờ nhận hàng: thủ kho ghi số thực nhận, vị trí vào cột trống và xác nhận trên hệ thống.</p>}
      <div className="gha-two">
        <Box title="BÊN GIAO HÀNG" rows={[[giverLabel, [m.partyCode, m.partyName].filter(Boolean).join(' – '), true], ['Số cont', m.contNo], ['Lý do', m.reason]]} />
        <Box title="KHO NHẬP" rows={[['Công ty', co?.name || settings?.companyName, true], ['Kho', wh ? wh.name : m.warehouse], ['Địa chỉ', wh?.address]]} />
      </div>
      <Transport m={{ ...m, contNo: '' }} carrier={carrier} trip={trip} orderLabel={sto ? 'Lệnh chuyển kho' : ret ? 'Đơn bán trả về' : 'Đơn mua'} orderText={orderText} />
      <table className="gha-lines">
        <thead><tr><th className="fit">STT</th>{multi && <th className="fit">Số đơn</th>}<th className="fit">Mã hàng</th><th className="gha-name">Tên hàng</th><th className="fit">Lot</th><th className="fit">Vị trí</th><th className="fit">TTHH</th><th className="fit">ĐVT</th>
          <th className="fit">{pend ? 'Dự kiến' : 'Số lượng'}</th>{pal && <th className="fit">Pallet</th>}<th className="fit">Số bao</th>{pend ? <><th>Thực nhận (kg)</th><th>Vị trí thực</th></> : <th className="gha-note">Ghi chú</th>}</tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}><td>{i + 1}</td>{multi && <td className="nw">{l.orderId}</td>}<td className="nw">{l.item}</td><td>{l.itemName}</td><td className="nw">{l.lot}</td><td className="nw">{l.location}</td>
              <td className="nw">{l.goodsStatus}{l.pledgee ? ` (${l.pledgee})` : ''}</td><td>KG</td><td className="nw">{fmtNum(l.kg)}</td>{pal && <td className="nw">{fmtNum(l.pallets)}</td>}<td className="nw">{fmtNum(l.bags)}</td>
              {pend ? <><td style={{ minWidth: 90 }} /><td style={{ minWidth: 70 }} /></> : <td />}</tr>
          ))}
          {byOrder.map((x) => <tr key={x.oid} className="gha-sub"><td colSpan={nBefore}>Cộng đơn {x.oid}{x.ref ? ` (${x.ref})` : ''}</td><td className="nw">{fmtNum(x.kg)}</td>{pal && <td className="nw">{fmtNum(x.pallets)}</td>}<td className="nw">{fmtNum(x.bags)}</td>{pend ? <><td /><td /></> : <td />}</tr>)}
          <tr><td colSpan={nBefore}><b>TỔNG CỘNG</b></td><td className="nw"><b>{fmtNum(tot('kg'))}</b></td>{pal && <td className="nw"><b>{fmtNum(tot('pallets'))}</b></td>}<td className="nw"><b>{fmtNum(tot('bags'))}</b></td>{pend ? <><td /><td /></> : <td />}</tr>
        </tbody>
      </table>
      {pallets}
      <Signs m={m} list={['Người lập phiếu', 'Thủ kho', 'Tài xế / Bên giao hàng', 'Bảo vệ']} />
    </div>
  );
}

