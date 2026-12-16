// Danh sách chọn Điểm hạ rỗng: chia nhóm theo Khu vực (danh mục Điểm nhận / hạ rỗng), cảng / điểm chưa ghi khu vực xếp sau.
// valueKey: 'name' (Khai Hải Quan lưu tên điểm) hoặc 'code' (Chi phí chuyến lưu mã điểm)
const NO_AREA = 'Khác (chưa ghi khu vực)';

export function emptyReturnOptions(points, current, valueKey = 'code') {
  const list = (points || []).filter((x) => x.active !== false || x[valueKey] === current);
  const groups = new Map();
  list.forEach((x) => {
    const g = String(x.area || '').trim() || NO_AREA;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(x);
  });
  const keys = [...groups.keys()].sort((a, b) => (a === NO_AREA) - (b === NO_AREA) || a.localeCompare(b, 'vi'));
  return keys.map((g) => (
    <optgroup key={g} label={g}>
      {groups.get(g).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi')).map((x) => (
        <option key={x.code} value={x[valueKey]} data-search={`${x.code} ${x.kind || ''} ${x.area || ''} ${x.ports || ''} ${x.address || ''}`}>
          {x.name}{x.kind ? ` (${x.kind})` : ''}
        </option>
      ))}
    </optgroup>
  ));
}
