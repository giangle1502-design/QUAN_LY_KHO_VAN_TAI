import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { fmtNum } from '../../lib/utils';
import { logoOf } from '../../lib/logos';
import { hasOrigin, hasQty, lineAmount, numberToWords, quoteTotals, validUntil } from '../../lib/quotes';
import { CopyImageButton } from './debt/PeriodReport';

// ============================================================================
// Bản in báo giá A4 (/sale/bao-gia/:id/in) – mẫu LE duyệt 20/12/2026:
//  logo + tên, địa chỉ, MST của pháp nhân báo giá; khung KÍNH GỬI; bảng hàng tiêu đề nền đen chữ trắng đậm, chữ canh giữa;
//  Mã hàng không xuống dòng, Tên hàng / Ghi chú rộng, Đơn giá / Thành tiền gọn;
//  cột Xuất xứ chỉ khi có dòng chọn xuất xứ; không dòng nào có số lượng → chỉ STT, Mã hàng, Tên hàng, ĐVT, Đơn giá, Ghi chú.
// ============================================================================

const dmy = (s) => (s ? s.split('-').reverse().join('/') : '');
const longDate = (s) => { const [y, m, d] = String(s || '').split('-'); return y ? `Ngày ${d} tháng ${m} năm ${y}` : ''; };

export default function QuotePrint() {
  const { id } = useParams();
  const { fieldsOf } = useApp();
  const [q, setQ] = useState(undefined);
  const [co, setCo] = useState(null);
  const users = useCollection('users').rows;
  const ref = useRef(null);
  useEffect(() => {
    (async () => {
      const s = await getDoc(doc(db, 'quotes', id));
      if (!s.exists()) return setQ(null);
      const d = { ...s.data(), id: s.id };
      setQ(d);
      const c = await getDoc(doc(db, 'companies', d.company)).catch(() => null);
      setCo(c?.exists() ? { ...c.data(), code: d.company } : { code: d.company, name: d.company });
    })().catch(() => setQ(null));
  }, [id]);
  useEffect(() => { if (q) document.title = q.id; }, [q]);
  if (q === undefined) return <div className="print-page">Đang tải…</div>;
  if (!q) return <div className="print-page">Không tìm thấy báo giá (hoặc bạn không có quyền xem).</div>;

  const lines = q.lines || [];
  const withQty = hasQty(lines);
  const withOrigin = hasOrigin(lines);
  const cur = q.currency === 'USD' ? 'USD' : 'VNĐ';
  const tot = quoteTotals(q);
  const coName = (co?.name || q.company || '').toUpperCase();
  const logo = logoOf(co);
  // Trường tự thêm của dòng hàng có dữ liệu → thêm cột trước Ghi chú
  const customLine = (fieldsOf('quoteLine') || []).filter((f) => f.custom && !f.hidden && lines.some((l) => String(l[f.key] ?? '').trim()));
  const seller = users.find((u) => u._id === q.owner) || {};
  const vatRate = Number(q.vat);
  const conds = [
    ...(q.date ? [{ label: 'Hiệu lực', content: `Đến hết ngày ${dmy(validUntil(q))}` }] : []),
    ...(q.vat === 0 || q.vat === '0' ? [{ label: 'Giá', content: 'Đơn giá đã bao gồm VAT' }] : !withQty && vatRate > 0 ? [{ label: 'Giá', content: `Đơn giá chưa bao gồm VAT ${vatRate}%` }] : []),
    ...(q.conds || []),
  ];
  const nCols = 4 + (withOrigin ? 1 : 0) + (withQty ? 1 : 0); // số cột trước Đơn giá
  return (
    <div style={{ background: '#eef1f5', minHeight: '100vh', paddingBottom: 20 }}>
      <div className="no-print row gap wrap" style={{ padding: 12, background: '#fff', borderBottom: '1px solid #ddd' }}>
        <b>📄 Báo giá {q.id}</b>
        <button type="button" className="btn primary" onClick={() => window.print()}>🖨 In / Lưu PDF</button>
        <CopyImageButton target={ref} fileName={q.id} />
        <span className="muted small">Chọn khổ A4, lề mặc định. Muốn gửi Zalo: bấm Copy hình rồi dán.</span>
      </div>
      <div ref={ref} className="print-page quote-print">
        <div className="qp-head">
          {logo && <img src={logo} alt="" />}
          <div className="qp-co">
            <div className="qp-coname">{coName}</div>
            {co?.address && <div>Địa chỉ: {co.address}</div>}
            <div>{[co?.taxCode && `MST: ${co.taxCode}`, co?.phone && `ĐT: ${co.phone}`, co?.email && `Email: ${co.email}`].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="qp-no">Số: <b>{q.id}</b></div>
        </div>
        <h1 className="qp-title">BẢNG BÁO GIÁ</h1>
        <div className="qp-date">{longDate(q.date)}</div>

        <div className="qp-box">
          <div className="qp-bt">KÍNH GỬI</div>
          <table className="qp-info"><tbody>
            <tr><td className="lbl">Khách hàng:</td><td><b>{String(q.custName || '').toUpperCase()}</b></td>
              <td className="lbl">Người liên hệ:</td><td>{[q.contact, q.contactPhone].filter(Boolean).join(' – ')}</td></tr>
            <tr><td className="lbl">Địa chỉ:</td><td>{q.custAddress}</td><td className="lbl">MST:</td><td>{q.custTaxCode}</td></tr>
          </tbody></table>
        </div>
        <p className="qp-intro">{q.note || `${co?.name || q.company} trân trọng gửi Quý khách bảng báo giá như sau:`}</p>

        <table className="qp-lines">
          <thead><tr>
            <th className="fit">STT</th><th className="fit">Mã hàng</th><th className="q-name">Tên hàng</th>{withOrigin && <th className="fit">Xuất xứ</th>}<th className="fit">ĐVT</th>
            {withQty && <th className="fit">Số lượng</th>}<th className="fit">Đơn giá<br />({cur})</th>{withQty && <th className="fit">Thành tiền<br />({cur})</th>}
            {customLine.map((f) => <th key={f.key}>{f.label}</th>)}<th className="q-note">Ghi chú</th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td><td className="nw">{l.item}</td><td>{l.itemName}</td>{withOrigin && <td className="nw">{l.origin}</td>}<td>{l.unit || 'KG'}</td>
                {withQty && <td className="nw">{Number(l.qty) ? fmtNum(l.qty) : ''}</td>}<td className="nw">{fmtNum(l.price)}</td>
                {withQty && <td className="nw">{Number(l.qty) ? fmtNum(lineAmount(l)) : ''}</td>}
                {customLine.map((f) => <td key={f.key}>{String(l[f.key] ?? '')}</td>)}<td>{l.note}</td>
              </tr>
            ))}
            {withQty && (
              <>
                <tr><td colSpan={nCols + 1}><b>Cộng tiền hàng</b></td><td className="nw"><b>{fmtNum(tot.sub)}</b></td><td colSpan={customLine.length + 1} /></tr>
                {tot.rate > 0 && <tr><td colSpan={nCols + 1}>Thuế GTGT {tot.rate}%</td><td className="nw">{fmtNum(tot.tax)}</td><td colSpan={customLine.length + 1} /></tr>}
                <tr><td colSpan={nCols + 1}><b>TỔNG CỘNG</b></td><td className="nw"><b>{fmtNum(tot.total)}</b></td><td colSpan={customLine.length + 1} /></tr>
              </>
            )}
          </tbody>
        </table>
        {withQty && <p className="qp-words"><i>Bằng chữ: {numberToWords(tot.total, cur)}</i></p>}

        {conds.length > 0 && (
          <div className="qp-box" style={{ marginTop: 12 }}>
            <div className="qp-bt">ĐIỀU KIỆN</div>
            <table className="qp-info"><tbody>
              {conds.map((x, i) => <tr key={i}><td className="lbl">{x.label ? `${x.label}:` : ''}</td><td>{x.content}</td></tr>)}
            </tbody></table>
          </div>
        )}
        <div className="qp-sign">
          <div />
          <div>
            <b>ĐẠI DIỆN {coName}</b>
            <div><i>Nhân viên kinh doanh</i></div>
            <div className="sign-space" />
            <b>{seller.viName || q.ownerName || seller.name || ''}</b>
            {(seller.phone || q.owner) && <div className="small">{[seller.phone && `ĐT: ${seller.phone}`, q.owner && `Email: ${q.owner}`].filter(Boolean).join(' · ')}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
