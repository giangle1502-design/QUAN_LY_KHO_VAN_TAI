import { groupByCode, whColor, whFullName, whRow } from '../lib/whGroups';

// ============================================================================
// Mã kho hiện thành nhãn màu (LE 08/12/2026), giống nhãn công ty nhưng nền đặc, góc vuông để không lẫn.
// Màu: "Màu nhận diện" ở Danh sách kho → màu Kho chung → tự chọn theo mã (whColor).
// name: hiện thêm tên kho sau nhãn (mặc định; pháp nhân đã thấy ở mã kho và cột Công ty); name={false} chỉ hiện mã, tên xem khi rê chuột.
// ============================================================================

export function WhChip({ code }) {
  if (!code) return null;
  const col = whColor(code);
  return <span className="wh-badge" title={whFullName(code)} style={{ background: col, borderColor: col }}>{code}</span>;
}

// codes: 1 mã, mảng mã hoặc chuỗi "K1, K2"
export default function WhBadge({ code, codes, name = true, empty = null }) {
  const list = [...new Set((codes == null ? [code] : Array.isArray(codes) ? codes : String(codes).split(/\s*,\s*/)).map((c) => String(c || '').trim()).filter(Boolean))];
  if (!list.length) return empty;
  return (
    <span className="wh-badges">
      {list.map((c) => {
        const full = String(whRow(c)?.name || groupByCode(c)?.name || '').trim();
        return (
          <span key={c} className="wh-item">
            <WhChip code={c} />
            {name && full && full !== c ? <span className="wh-name">{full}</span> : null}
          </span>
        );
      })}
    </span>
  );
}
