import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection } from '../../lib/hooks';
import { fmtTime } from '../../lib/trips';
import { PalletTag } from '../../components/PalletTag';

const num = (v) => (v === '' || v == null ? 0 : Number(v) || 0);

// In lại nhãn pallet theo mã pallet hàng hóa (từ trang Mã pallet hàng hóa): nhãn 10,2 × 15 cm, mẫu mặc định có QR + mã vạch
export default function PrintPalletTags() {
  const [sp] = useSearchParams();
  const { settings } = useApp();
  const ids = [...new Set(String(sp.get('ids') || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean))];
  const key = ids.join(',');
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const companies = useCollection('companies').rows;
  const items = useCollection('items').rows;
  useEffect(() => {
    const list = key ? key.split(',') : [];
    const chunks = [];
    for (let i = 0; i < list.length; i += 30) chunks.push(list.slice(i, i + 30));
    Promise.all(chunks.map((c) => getDocs(query(collection(db, 'stock'), where('pidList', 'array-contains-any', c)))))
      .then((snaps) => {
        const want = new Set(list);
        const out = [];
        for (const s of snaps) for (const d of s.docs) {
          const r = d.data();
          for (const p of r.pids || []) if (want.has(p.id)) { want.delete(p.id); out.push({ r, p }); }
        }
        out.sort((a, b) => list.indexOf(a.p.id) - list.indexOf(b.p.id));
        setRows(out);
      })
      .catch((e) => { setErr(e.message); setRows([]); });
  }, [key]);
  if (!rows) return <div className="center">Đang tải…</div>;
  const coName = (c) => companies.find((x) => (x.code || x._id) === c)?.name || c || settings.companyName;
  const missing = ids.filter((id) => !rows.some((x) => x.p.id === id));
  const printedAt = fmtTime(new Date().toISOString());
  return (
    <div className="label-screen">
      <style>{'@page { size: 10.2cm 15cm; margin: 0; }'}</style>
      <div className="no-print toolbar label-toolbar">
        <Link className="btn" to="/kho/ma-pallet">← Mã pallet hàng hóa</Link>
        <b>In nhãn {rows.length} pallet (10,2 × 15 cm)</b>
        <button type="button" className="btn primary" disabled={!rows.length} onClick={() => window.print()}>🖨️ In nhãn</button>
        {missing.length > 0 && <span className="small" style={{ color: 'var(--red)' }}>Không còn trong kho: {missing.join(', ')}</span>}
        {err && <span className="small" style={{ color: 'var(--red)' }}>{err}</span>}
      </div>
      <div className="label-list">
        {rows.map(({ r, p }) => {
          const it = items.find((i) => i.code === r.item);
          const bagW = num(it?.bagWeight) || (num(r.kg) && num(r.bags) ? num(r.kg) / num(r.bags) : 0);
          const x = { palletId: p.id, item: r.item, itemName: r.itemName || it?.name || '', lot: r.lot, goodsStatus: r.goodsStatus, pledgee: r.pledgee,
            kg: num(p.kg), bags: bagW ? Math.round(num(p.kg) / bagW) : '', layers: num(it?.layersPerPallet) || '', location: r.location };
          return <PalletTag key={p.id} x={x} date={r.inDate} company={coName(r.company)} header="NHÃN PALLET"
            foot={<>{r.warehouse} · {p.id} · In lúc {printedAt}</>} />;
        })}
      </div>
    </div>
  );
}
