import { useMemo } from 'react';
import { useCollection } from '../lib/hooks';

// ============================================================================
// Mã công ty (pháp nhân) hiện thành nhãn màu để dễ phân biệt trong danh sách (LE 06/12/2026).
// Màu lấy theo "Màu nhận diện" ở danh mục Công ty; chưa đặt thì dùng màu mặc định:
// VAP… xanh dương, PLA… xanh lá, DAM… cam, công ty khác lấy màu theo mã.
// ============================================================================

const DEFAULTS = [['VAP', '#1565c0'], ['PLA', '#2e7d32'], ['DAM', '#e65100']];
const PALETTE = ['#6a1b9a', '#00838f', '#ad1457', '#5d4037', '#283593', '#827717'];

export function defaultCompanyColor(code) {
  const c = String(code || '').toUpperCase();
  const hit = DEFAULTS.find(([p]) => c.startsWith(p));
  if (hit) return hit[1];
  let h = 0;
  for (const ch of c) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return PALETTE[h % PALETTE.length];
}

export function useCompanyColors() {
  const { rows } = useCollection('companies');
  return useMemo(() => {
    const m = new Map(rows.filter((r) => /^#[0-9a-f]{6}$/i.test(String(r.color || ''))).map((r) => [String(r.code).toUpperCase(), r.color]));
    return (code) => m.get(String(code || '').toUpperCase()) || defaultCompanyColor(code);
  }, [rows]);
}

// codes: 1 mã hoặc nhiều mã (phiếu nhiều pháp nhân)
export default function CompanyBadge({ code, codes }) {
  const colorOf = useCompanyColors();
  const list = (codes || [code]).filter(Boolean);
  if (!list.length) return null;
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {list.map((c) => {
        const col = colorOf(c);
        return <span key={c} className="co-badge" style={{ color: col, background: `${col}1a`, border: `1px solid ${col}66` }}>{c}</span>;
      })}
    </span>
  );
}
