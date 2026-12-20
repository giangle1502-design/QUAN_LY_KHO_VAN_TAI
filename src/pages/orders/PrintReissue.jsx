import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { fmtNum } from '../../lib/utils';

// ============================================================================
// 🖨 Phiếu giao hàng của "Phiếu xuất kho mới" (Danh sách hàng hóa cần xử lý, LE 20/12/2026)
// Phiếu chứng từ cho khách mới, không trừ tồn. /hang-can-xu-ly/phieu/:id/in
// ============================================================================

const dmy = (s) => (s ? s.split('-').reverse().join('/') : '');
const one = (path) => getDoc(doc(db, ...path)).then((x) => (x.exists() ? x.data() : null)).catch(() => null);

export default function PrintReissue() {
  const { id } = useParams();
  const { name: myName } = useApp();
  const [p, setP] = useState(undefined);
  const [ctx, setCtx] = useState({ co: null, buyer: null });
  useEffect(() => {
    (async () => {
      const s = await one(['reissueSlips', id]);
      setP(s);
      if (!s) return;
      const [co, buyer] = await Promise.all([s.company ? one(['companies', s.company]) : null, s.partyCode ? one(['soldto', s.partyCode]) : null]);
      setCtx({ co, buyer });
    })().catch(() => setP(null));
  }, [id]);
  if (p === undefined) return <div className="print-page">Đang tải…</div>;
  if (!p) return <div className="print-page">Không tìm thấy phiếu (hoặc bạn không có quyền xem).</div>;
  const { co, buyer } = ctx;
  const lines = p.lines || [];
  const total = lines.reduce((t, l) => t + (Number(l.kg) || 0), 0);
  const c = { textAlign: 'center' };
  return (
    <div style={{ background: '#eef1f5', minHeight: '100vh', paddingBottom: 20 }}>
      <div className="no-print row gap" style={{ padding: 12, background: '#fff', borderBottom: '1px solid #ddd' }}>
        <b>🖨 Phiếu giao hàng · {p.id}</b>
        {p.status === 'cancelled' && <span className="warn">Phiếu đã hủy</span>}
        <button type="button" className="btn" onClick={() => window.print()}>🖨 In / Lưu PDF</button>
      </div>
      <div className="print-page" style={{ margin: '16px auto', maxWidth: 900, minHeight: 0 }}>
        <div className="row" style={{ justifyContent: 'space-between', borderBottom: '2px solid #000', paddingBottom: 6 }}>
          <div><b>{(co?.name || p.company || '').toUpperCase()}</b>{co?.address && <div className="small">{co.address}</div>}{co?.taxCode && <div className="small">MST: {co.taxCode}</div>}</div>
          <div style={{ textAlign: 'right' }}>Số: <b>{p.id}</b><div>Ngày: <b>{dmy(p.date)}</b></div></div>
        </div>
        <h2 style={{ ...c, margin: '14px 0 4px' }}>PHIẾU XUẤT KHO KIÊM GIAO HÀNG</h2>
        {p.status === 'cancelled' && <p style={{ ...c, color: '#b91c1c' }}><b>(ĐÃ HỦY)</b></p>}
        <div style={{ fontSize: 14, lineHeight: 1.7, marginTop: 8 }}>
          <div>Khách hàng: <b>{buyer?.name || p.partyName}</b> ({p.partyCode})</div>
          {buyer?.address && <div>Địa chỉ: {buyer.address}</div>}
          {buyer?.taxCode && <div>Mã số thuế: {buyer.taxCode}</div>}
          {p.note && <div>Ghi chú: {p.note}</div>}
        </div>
        <table className="print-lines" style={{ width: '100%' }}>
          <thead><tr><th style={c}>STT</th><th style={c}>Mã hàng</th><th style={c}>Tên hàng</th><th style={c}>Lot</th><th style={c}>ĐVT</th><th style={c}>Số lượng</th></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}><td style={c}>{i + 1}</td><td style={c}>{l.item}</td><td style={c}>{l.itemName}</td><td style={c}>{l.lot}</td><td style={c}>KG</td><td style={c}>{fmtNum(l.kg)}</td></tr>
            ))}
            <tr className="sub-total"><td colSpan={5} style={c}><b>Tổng cộng</b></td><td style={c}><b>{fmtNum(total)}</b></td></tr>
          </tbody>
        </table>
        <div className="print-signs">
          {[['NGƯỜI LẬP PHIẾU', p.createdByName || myName], ['THỦ KHO'], ['ĐƠN VỊ VẬN CHUYỂN'], ['NGƯỜI NHẬN HÀNG']].map(([t, who]) => (
            <div key={t}><b>{t}</b><div className="small"><i>(Ký và ghi rõ họ tên)</i></div><div className="sign-space" /><b>{who ? String(who).toUpperCase() : ''}</b></div>
          ))}
        </div>
      </div>
    </div>
  );
}
