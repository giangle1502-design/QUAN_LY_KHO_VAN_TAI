// 3 báo cáo nhanh trên thẻ Đơn mua (PO) — LE 15/12/2026. Bấm 1 ô để lọc danh sách PO đúng các đơn được đếm trong ô.
// 1. Tiền thanh toán theo Hạn thanh toán: quá hạn, 0–3 ngày tới, 4–7 ngày, sau 7 ngày (đơn chưa "Đã thanh toán", chưa hủy)
// 2. Hàng sắp về theo ETA (ngày hàng về của từng dòng, còn chưa về): tuần này, tuần sau
// 3. Hàng chưa khai: PO đang mở chưa có Số tờ khai (bỏ PO Hình thức "Nội địa" vì không có tờ khai)
// Tiền luôn ra VNĐ (đơn USD nhân tỷ giá) theo cách tính tiền của báo cáo (useOrderMoney).
import { OPEN_STATUSES, leftKg, lineDue } from '../../lib/orders';
import { fmtNum, norm } from '../../lib/utils';

const n = (v) => Number(v) || 0;
const addDays = (ymd, d) => { const x = new Date(`${ymd}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
// Thứ Hai của tuần chứa ngày ymd
const monday = (ymd) => { const w = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return addDays(ymd, -((w + 6) % 7)); };

export const isPaid = (o) => norm(o.lcStatus) === norm('Đã thanh toán');
const isDomestic = (o) => norm(o.importKind) === norm('Nội địa');

// Định nghĩa từng ô: match(o) → đơn có thuộc ô không; lines(o) → các dòng được tính (để cộng kg / tiền)
export function poReportDefs(today) {
  const wk = monday(today);
  const nextWk = addDays(wk, 7);
  const dd = (a) => `${a.slice(8, 10)}/${a.slice(5, 7)}`;
  const payIn = (lo, hi) => (o) => o.status !== 'cancelled' && !isPaid(o) && !!o.paymentDue && (() => { const d = daysBetween(today, o.paymentDue); return d >= lo && d <= hi; })();
  const etaIn = (from, to) => (o, l) => o.status !== 'cancelled' && OPEN_STATUSES.includes(o.status) && leftKg(l) > 0.001 && lineDue(o, l) >= from && lineDue(o, l) <= to;
  const all = () => true;
  return [
    { group: 'pay', key: 'pay-late', tone: 'red', label: 'Quá hạn thanh toán', hint: 'Hạn thanh toán đã qua, chưa "Đã thanh toán"', match: payIn(-99999, -1), line: all, sortKey: 'paymentDue' },
    { group: 'pay', key: 'pay-3', tone: 'amber', label: 'Thanh toán trong 1–3 ngày', hint: `Hạn thanh toán từ hôm nay đến ${dd(addDays(today, 3))}`, match: payIn(0, 3), line: all, sortKey: 'paymentDue' },
    { group: 'pay', key: 'pay-7', tone: '', label: 'Thanh toán 4–7 ngày tới', hint: `Hạn thanh toán ${dd(addDays(today, 4))} – ${dd(addDays(today, 7))}`, match: payIn(4, 7), line: all, sortKey: 'paymentDue' },
    { group: 'pay', key: 'pay-more', tone: 'green', label: 'Thanh toán sau 7 ngày', hint: `Hạn thanh toán từ ${dd(addDays(today, 8))} trở đi`, match: payIn(8, 99999), line: all, sortKey: 'paymentDue' },
    { group: 'eta', key: 'eta-week', tone: 'amber', label: `Hàng về tuần này (${dd(wk)}–${dd(addDays(wk, 6))})`, hint: 'ETA của dòng hàng trong tuần này, còn chưa về', lineOnly: etaIn(wk, addDays(wk, 6)), sortKey: 'dueDate', left: true },
    { group: 'eta', key: 'eta-next', tone: '', label: `Hàng về tuần sau (${dd(nextWk)}–${dd(addDays(nextWk, 6))})`, hint: 'ETA của dòng hàng trong tuần sau, còn chưa về', lineOnly: etaIn(nextWk, addDays(nextWk, 6)), sortKey: 'dueDate', left: true },
    { group: 'customs', key: 'customs-none', tone: 'red', label: 'Hàng chưa khai (chưa có Số tờ khai)', hint: 'PO đang mở chưa có Số tờ khai (không tính PO Nội địa)', match: (o) => OPEN_STATUSES.includes(o.status) && !String(o.customsNo || '').trim() && !isDomestic(o), line: all, sortKey: 'date' },
  ].map((d) => (d.lineOnly ? { ...d, match: (o) => (o.lines || []).some((l) => d.lineOnly(o, l)), line: d.lineOnly } : d));
}

// Tổng từng ô: số đơn, kg, tiền VNĐ (ô hàng về: phần còn chưa về)
export function poReportTotals(orders, defs, lineMoney) {
  const out = {};
  defs.forEach((d) => {
    let cnt = 0; let kg = 0; let money = 0;
    orders.forEach((o) => {
      if (!d.match(o)) return;
      cnt += 1;
      (o.lines || []).forEach((l) => {
        if (!d.line(o, l)) return;
        const q = d.left ? leftKg(l) : n(l.qtyKg);
        kg += q;
        const full = lineMoney(l, o).full;
        money += d.left && n(l.qtyKg) ? (full * q) / n(l.qtyKg) : full;
      });
    });
    out[d.key] = { cnt, kg, money };
  });
  return out;
}

const GROUPS = [['pay', '💰 Thanh toán'], ['eta', '🚢 Hàng về (ETA)'], ['customs', '📄 Chưa khai HQ']];
// Nhãn ngắn trên chip (LE 20/12/2026: thu gọn báo cáo để có chỗ cho danh sách bên dưới); nhãn đầy đủ ở tooltip
const SHORT = { 'pay-late': 'Quá hạn', 'pay-3': '1–3 ngày', 'pay-7': '4–7 ngày', 'pay-more': 'Sau 7 ngày', 'eta-week': 'Tuần này', 'eta-next': 'Tuần sau', 'customs-none': 'Chưa có Số tờ khai' };
const tn = (kg) => `${fmtNum(kg / 1000, 3)} tấn`;

// Dải chip báo cáo nhanh của PO: 1–2 dòng, bấm chip lọc danh sách (bấm lại / ✕ Xóa lọc để hiện tất cả);
// ⏰ Cont lưu bãi / lưu cont mở Kế hoạch phân bổ lọc đúng các cont đó. Thu gọn / mở nhớ theo người dùng.
export function PoReportCards({ defs, totals, active, onPick, cont, onCont, open, setOpen }) {
  return (
    <div className="po-chips">
      <button type="button" className="btn sm ghost" onClick={() => setOpen(!open)} title={open ? 'Thu gọn báo cáo nhanh' : 'Mở báo cáo nhanh'}>{open ? '▾' : '▸'} 📊 Báo cáo nhanh</button>
      {open && GROUPS.map(([g, title]) => (
        <span key={g} className="po-chip-group">
          <span className="po-chip-title">{title}</span>
          {defs.filter((d) => d.group === g).map((d) => {
            const x = totals[d.key] || { cnt: 0, kg: 0, money: 0 };
            return (
              <button type="button" key={d.key} className={`po-chip ${d.tone}${active === d.key ? ' on' : ''}${x.cnt ? '' : ' zero'}`}
                title={`${d.label}: ${d.hint}. ${fmtNum(x.money, 0)} đ · ${x.cnt} đơn · ${fmtNum(x.kg, 0)} kg${d.left ? ' còn về' : ''}. Bấm để lọc danh sách PO${active === d.key ? ' (bấm lại để bỏ lọc)' : ''}`}
                onClick={() => onPick(active === d.key ? '' : d.key)}>
                {SHORT[d.key] || d.label} <b>{g === 'pay' ? `${fmtNum(x.money / 1e6, 1)} tr` : tn(x.kg)}</b> <small>{x.cnt} đơn</small>
              </button>
            );
          })}
        </span>
      ))}
      {open && cont && (
        <span className="po-chip-group">
          <span className="po-chip-title">⏰ Cont lưu bãi / lưu cont</span>
          {[['late', 'Quá hạn', 'red'], ['soon', '1–3 ngày', 'amber']].map(([k, l, tone]) => {
            const list = cont[k] || [];
            return (
              <button type="button" key={k} className={`po-chip ${tone}${list.length ? '' : ' zero'}`} onClick={() => onCont(k)}
                title={`${k === 'late' ? 'Cont đã quá hạn lưu bãi / lưu cont' : 'Cont hết hạn lưu bãi / lưu cont trong 0–3 ngày tới'}, chưa lấy khỏi cảng: ${list.map((c) => c.contNo || '(chưa có số)').join(', ') || 'không có'}. Bấm để mở Kế hoạch phân bổ lọc các cont này.`}>
                {l} <b>{list.length} cont</b> <small>{tn(list.reduce((t, c) => t + c.kg, 0))}</small>
              </button>
            );
          })}
        </span>
      )}
    </div>
  );
}
