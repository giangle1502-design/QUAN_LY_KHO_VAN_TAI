import { useEffect, useMemo, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { qrSvgUrl, useQr } from '../lib/qr';
import { fmtDate, fmtNum } from '../lib/utils';

// Mã vạch Code 128 (ảnh SVG dạng data URL) của mã pallet hàng hóa: máy quét cầm tay đọc như gõ bàn phím.
// Nền trong suốt để in lên giấy màu (giấy đỏ) không bị khối trắng/xám quanh mã.
export function barcodeDataUrl(text, { height = 46, width = 1.6 } = {}) {
  if (!text || typeof document === 'undefined') return '';
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, String(text), { format: 'CODE128', displayValue: false, margin: 0, height, width, background: 'transparent', lineColor: '#000000' });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  } catch { return ''; }
}

// Ảnh QR + mã vạch của nhiều mã pallet (cho mẫu nhãn tự thiết kế: {{QR mã pallet}}, {{Mã vạch pallet}})
export function usePalletImgs(ids) {
  const key = [...new Set((ids || []).filter(Boolean))].join(',');
  const [map, setMap] = useState(() => new Map());
  useEffect(() => {
    let live = true;
    const list = key ? key.split(',') : [];
    Promise.all(list.map((id) => qrSvgUrl(id).catch(() => ''))).then((qrs) => {
      if (!live) return;
      setMap(new Map(list.map((id, i) => [id, { qr: qrs[i], bar: barcodeDataUrl(id) }])));
    });
    return () => { live = false; };
  }, [key]);
  return map;
}

// Khối mã pallet trên nhãn: QR bên trái, mã chữ to + mã vạch bên phải
export function PalletCodeBlock({ id }) {
  const qr = useQr(id || '', { svg: true });
  const bar = useMemo(() => barcodeDataUrl(id), [id]);
  if (!id) return null;
  return (
    <div className="tag-pid">
      {qr ? <img className="tag-pid-qr" src={qr} alt="QR" /> : <div className="tag-pid-qr" />}
      <div className="tag-pid-main">
        <span className="lbl">Mã pallet hàng hóa</span>
        <div className="tag-pid-text">{id}</div>
        {bar && <img className="tag-pid-bar" src={bar} alt={id} />}
      </div>
    </div>
  );
}

// Nhãn pallet 10,2 × 15 cm (mẫu mặc định). x: { palletId, item, itemName, lot, goodsStatus, pledgee, kg, bags, layers, location }
export function PalletTag({ x, date, company, mark, foot, header = 'NHÃN NHẬP KHO' }) {
  return (
    <div className="ptag">
      <div className="tag-hole" />
      {mark && <div className="tag-reprint">{mark}</div>}
      <div className="tag-header">{header}</div>
      <div className="tag-row">
        <div><span className="lbl">Ngày nhập</span><span className="val">{fmtDate(date)}</span></div>
        <div style={{ textAlign: 'right' }}><span className="lbl">Công ty</span><span className="val">{company}</span></div>
      </div>
      <PalletCodeBlock id={x.palletId} />
      <div className="tag-field"><span className="lbl">Mã hàng</span><span className="val val-lg">{x.item}</span></div>
      <div className="tag-field"><span className="lbl">Tên hàng</span><span className="val val-lg">{x.itemName}</span></div>
      <div className="tag-line" />
      <div className="tag-row">
        <div><span className="lbl">Số lot</span><span className="val">{x.lot || '—'}</span></div>
        <div style={{ textAlign: 'right' }}><span className="lbl">TTHH</span><span className="val">{x.goodsStatus}{x.pledgee ? ` · ${x.pledgee}` : ''}</span></div>
      </div>
      <div className="tag-boxes">
        <div className="tag-box"><div className="lbl">SL/pallet(kg)</div><div className="val">{fmtNum(x.kg)}</div></div>
        <div className="tag-box"><div className="lbl">Số bao</div><div className="val">{x.bags === '' || x.bags == null ? '—' : fmtNum(x.bags)}</div></div>
        <div className="tag-box"><div className="lbl">Lớp/pallet</div><div className="val">{x.layers || '—'}</div></div>
      </div>
      <div className="tag-loc">
        <div className="tag-loc-label">Vị trí nhập</div>
        <div className="tag-loc-value">{String(x.location || '—').toUpperCase()}</div>
      </div>
      <div className="tag-foot">{foot}</div>
    </div>
  );
}
