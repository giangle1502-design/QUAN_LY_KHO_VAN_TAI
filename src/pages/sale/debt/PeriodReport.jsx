import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { addDays, db, fmtDate, norm, num, scopedQuery, settingsRef, today, useApp, useCustomers, useQuery } from './shim';
import { useActivities, useProspects } from '../../../lib/sale';
import { useOrders } from '../../../lib/hooks';
import { splitSnapshot, staffForGroup } from './Receivables';

// Đơn đã chốt = SO không hủy, bỏ SO chuyển pháp nhân (CPN) và SO trả hàng mượn (TMK) — giống báo cáo Phân tích bán hàng
const isRevenueSO = (o) => o.type === 'SO' && o.status !== 'cancelled' && o.date && !['CPN', 'TMK'].includes(o.orderKind);
const orderKg = (o) => (o.lines || []).reduce((t, l) => t + num(l.qtyKg), 0);

// ============================================================================
// Báo cáo tuần / tháng dùng chung: tự tổng hợp số liệu của 1 sale (hoặc cả công ty) trong kỳ
// + bảng hình để copy gửi Zalo.
// ============================================================================
const money = (v) => Math.round(num(v)).toLocaleString('en-US');
const dd = (d) => (d ? fmtDate(d).slice(0, 5) : '');
const tons = (kg) => (num(kg) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
const daysLate = (due, ref) => (due && due < ref ? Math.round((Date.parse(ref) - Date.parse(due)) / 864e5) : 0);
const custKey = (x) => (x.customerId ? 'id:' + x.customerId : 'n:' + norm(x.customerName || '').replace(/ /g, ''));
const COMPANY = { VAP: 'VAP', PLA: 'PLA', DAM: 'DAM' };

// ---------------------------------------------------------------------------
// Tiền đã thu nợ = so sánh 2 lần nhập file công nợ: bản cuối kỳ trước ↔ bản mới nhất trong kỳ (từng pháp nhân).
// Có chi tiết hóa đơn: thu = phần giảm của từng hóa đơn cũ (hóa đơn biến mất = đã thu hết);
// không có (file tuổi nợ cũ): thu = phần giảm tổng nợ của từng khách.
// ---------------------------------------------------------------------------
const nameKey = (r) => norm(r.name || '').replace(/ /g, '');
function mergeRows(rows) {
  const m = new Map();
  (rows || []).forEach((r) => {
    const k = nameKey(r); const o = m.get(k);
    if (!o) m.set(k, { name: r.name, amount: num(r.amount), inv: r.inv ? [...r.inv] : null });
    else { o.amount += num(r.amount); o.inv = o.inv && r.inv ? [...o.inv, ...r.inv] : null; }
  });
  return m;
}
export function collectedBetween(prevRows, curRows) {
  const P = mergeRows(prevRows); const C = mergeRows(curRows);
  let total = 0; const list = [];
  P.forEach((p, k) => {
    const c = C.get(k);
    let v;
    if (p.inv && (!c || c.inv)) {
      const cm = new Map(); (c?.inv || []).forEach((x) => cm.set(x.n, (cm.get(x.n) || 0) + num(x.r)));
      const pm = new Map(); p.inv.forEach((x) => pm.set(x.n, (pm.get(x.n) || 0) + num(x.r)));
      v = 0; pm.forEach((r, n) => { v += Math.max(0, r - (cm.get(n) || 0)); });
    } else v = Math.max(0, p.amount - num(c?.amount));
    if (v > 0.5) { total += v; list.push({ name: p.name, amount: v }); }
  });
  return { total, list: list.sort((a, b) => b.amount - a.amount) };
}
// Chọn cặp bản chụp cho kỳ: trước = bản mới nhất có ngày < đầu kỳ; sau = bản mới nhất có ngày ≤ cuối kỳ
export function snapPairs(snaps, from, to) {
  snaps = snaps.filter((x) => x && x.asOf);
  const ents = [...new Set(snaps.map((x) => x.entity || 'VAP'))];
  return ents.map((e) => {
    const l = snaps.filter((x) => (x.entity || 'VAP') === e).sort((a, b) => a.asOf.localeCompare(b.asOf));
    const prev = l.filter((x) => x.asOf < from).pop();
    const cur = l.filter((x) => x.asOf <= to && (!prev || x.asOf > prev.asOf)).pop();
    return prev && cur ? { entity: e, prev, cur } : null;
  }).filter(Boolean);
}

// owner: email sale; '' = toàn công ty (chỉ quản trị)
export function usePeriodStats(owner, period) {
  const { isAdmin, isAccountant, email, staffList } = useApp();
  const seeAll = isAdmin || isAccountant;
  const me = owner || email;
  const scope = { me, isAdmin, staffFilter: owner, from: period.from, to: period.to };
  const deps = [owner, period.from, period.to];
  // Hoạt động khách hàng (Sale control) và SO của app kho; khách gắn theo mã đối tác (partyCode) hoặc khách đang tiếp cận
  const actsAll = useActivities();
  const prosAll = useProspects();
  const custs = useCustomers().data;
  const sos = useOrders('SO');
  const acts = useMemo(() => {
    const cn = new Map(custs.map((c) => [c.code, c.name]));
    const pn = new Map(prosAll.rows.map((p) => [p.id, p]));
    return {
      loading: actsAll.loading, error: actsAll.error,
      data: actsAll.rows.filter((a) => !owner || String(a.owner || '').toLowerCase() === owner).map((a) => {
        const p = a.prospectId ? pn.get(a.prospectId) : null;
        const code = a.partyCode || p?.convertedCode || '';
        return { ...a, customerId: code || (a.prospectId ? 'p:' + a.prospectId : ''), customerName: (code && cn.get(code)) || p?.name || a.customerName || code };
      }),
    };
  }, [actsAll, prosAll.rows, custs, owner]);
  const ords = useMemo(() => ({
    loading: sos.loading, error: sos.error,
    data: sos.rows.filter((o) => isRevenueSO(o) && (!owner || String(o.sales || '').toLowerCase() === owner))
      .map((o) => ({ ...o, customerId: o.partyCode || '', customerName: o.partyName || o.partyCode || '' })),
  }), [sos, owner]);
  const pays = useQuery(() => scopedQuery('payments', scope), deps);
  const notes = useQuery(() => (owner ? query(collection(db, 'debtNotes'), where('by', '==', owner)) : query(collection(db, 'debtNotes'), where('day', '>=', addDays(period.from, -180)))), deps);

  // Công nợ theo hóa đơn (lần nhập mới nhất của từng pháp nhân)
  const [batchIds, setBatchIds] = useState(null);
  useEffect(() => onSnapshot(settingsRef('invoiceDebts'), (s) => setBatchIds(Object.values(s.data()?.entities || {}).map((m) => m.batchId).filter(Boolean)), () => setBatchIds([])), []);
  const inv = useQuery(
    () => (batchIds?.length ? query(collection(db, 'invoiceDebts'), where('batchId', 'in', batchIds.slice(0, 10)), ...(owner ? [where('ownerEmail', '==', owner)] : [])) : null),
    [(batchIds || []).join(','), owner]
  );

  // Bản chụp công nợ: quản trị/kế toán đọc bản đầy đủ (và tách sẵn cho sale nếu chưa tách); sale đọc phần của mình
  const [snaps, setSnaps] = useState(null);
  useEffect(() => {
    let off = false; setSnaps(null);
    (async () => {
      let list;
      if (seeAll) {
        const all = (await getDocs(collection(db, 'receivableSnapshots'))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.asOf && Array.isArray(x.rows));
        if (staffList.length) for (const x of all.filter((y) => !y.split)) await splitSnapshot(x, staffList).catch(() => {});
        const byOwner = (x) => (owner ? { ...x, rows: (x.rows || []).filter((r) => (staffForGroup(staffList, r.group, '')?.email || r.owner) === owner) } : x);
        // trùng ngày: ưu tiên bản có ghi pháp nhân
        const m = new Map(); all.forEach((x) => { const k = (x.entity || 'VAP') + '|' + x.asOf; if (!m.has(k) || x.entity) m.set(k, x); });
        list = [...m.values()].map(byOwner);
      } else {
        list = (await getDocs(query(collection(db, 'ownerSnaps'), where('owner', '==', me)))).docs.map((d) => d.data()).filter((x) => x.asOf && Array.isArray(x.rows));
      }
      if (!off) setSnaps(list);
    })().catch(() => { if (!off) setSnaps([]); });
    return () => { off = true; };
  }, [owner, seeAll, staffList.length]);

  // Khách mới chốt đơn: khách có SO (đã chốt) trong kỳ và chưa từng có SO đã chốt trước kỳ
  const rev = useMemo(() => ords.data.filter((o) => o.date >= period.from && o.date <= period.to), [ords.data, period.from, period.to]);
  const newCust = useMemo(() => {
    if (ords.loading) return null;
    const before = new Set(ords.data.filter((o) => o.date < period.from && o.customerId).map((o) => o.customerId));
    const seen = new Map();
    rev.forEach((o) => { if (o.customerId && !before.has(o.customerId) && !seen.has(o.customerId)) seen.set(o.customerId, o.customerName); });
    return [...seen.values()];
  }, [ords, rev, period.from]);

  return useMemo(() => {
    const ref = today();
    const inPer = (d) => d >= period.from && d <= period.to;
    const contactSet = new Map();
    acts.data.filter((a) => inPer(a.date || '')).forEach((a) => contactSet.set(custKey(a), a.customerName));
    const dn = notes.data.filter((n) => inPer(n.day || ''));
    dn.forEach((n) => contactSet.set('n:' + norm(n.customerName || '').replace(/ /g, ''), n.customerName));
    // gộp theo tên để khách vừa có hoạt động vừa có ghi nhận công nợ chỉ đếm 1 lần
    const byName = new Set([...contactSet.values()].map((x) => norm(x || '').replace(/ /g, '')));

    // Đã thông báo nhắc nợ: khách có ghi nhận công nợ trong kỳ; số tiền = nợ của khách lúc ghi (lần ghi mới nhất), khách hẹn trả = tổng số tiền hẹn
    const rm = new Map();
    dn.forEach((n) => {
      const k = (n.entity || '') + '|' + norm(n.customerName || '').replace(/ /g, '');
      const t = n.atLocal || n.day || '';
      const o = rm.get(k);
      if (!o || t > o.t) rm.set(k, { t, debt: num(n.debtAtNote), promise: (o?.promise || 0) + num(n.promiseAmount) });
      else o.promise += num(n.promiseAmount);
    });
    // Diễn biến nhắc nợ theo khách: tổng số lần (6 tháng), trong kỳ, 2 lần gần nhất, hẹn thanh toán
    const sq = (x) => norm(x || '').replace(/ /g, '');
    const hist = new Map();
    notes.data.filter((n) => (n.day || '') <= period.to).forEach((n) => {
      const k = (n.entity || '') + '|' + sq(n.customerName);
      if (!hist.has(k)) hist.set(k, []);
      hist.get(k).push(n);
    });
    const story = (k) => {
      const l = (hist.get(k) || []).sort((a, b) => String(b.atLocal || b.day).localeCompare(String(a.atLocal || a.day)));
      if (!l.length) return null;
      const p = l.find((n) => n.promiseDate);
      return {
        total: l.length, inP: l.filter((n) => inPer(n.day || '')).length, since: l[l.length - 1].day,
        lines: l.slice(0, 2).map((n) => ({ d: n.day, act: (n.content || n.action || '') + (n.invoices?.length ? ` (HĐ ${n.invoices.join(', ')})` : ''), resp: n.response || '' })),
        promiseDate: p?.promiseDate || '', promiseAmount: num(p?.promiseAmount),
      };
    };
    const remind = { count: rm.size, amount: [...rm.values()].reduce((t, x) => t + x.debt, 0), promise: [...rm.values()].reduce((t, x) => t + x.promise, 0) };
    const late = { w1: 0, w2: 0, more: 0 };
    let debtTotal = 0; // tổng còn nợ (cả chưa đến hạn)
    const curDebt = new Map(); inv.data.forEach((r) => { const k = (r.entity || '') + '|' + sq(r.customerName); curDebt.set(k, (curDebt.get(k) || 0) + Math.max(0, num(r.remaining))); });
    const longM = new Map();
    inv.data.forEach((r) => {
      const rem = num(r.remaining); if (rem <= 0) return;
      debtTotal += rem;
      const d = daysLate(r.dueDate || r.date, ref); if (!d) return;
      if (d <= 7) late.w1 += rem; else if (d <= 14) late.w2 += rem; else {
        late.more += rem;
        const k = (r.entity || '') + '|' + sq(r.customerName);
        if (!longM.has(k)) longM.set(k, { entity: r.entity || '', name: r.customerName, owner: r.ownerEmail || '', amount: 0, invoices: 0, maxDays: 0, remind: story(k) });
        const x = longM.get(k); x.amount += rem; x.invoices += 1; x.maxDays = Math.max(x.maxDays, d);
      }
    });
    return {
      loading: acts.loading || ords.loading || pays.loading || inv.loading || newCust === null || batchIds === null || snaps === null,
      error: acts.error || ords.error || pays.error || notes.error || inv.error,
      contacts: byName.size, contactTimes: acts.data.filter((a) => inPer(a.date || '')).length + dn.length,
      orders: rev.length, kg: rev.reduce((s, o) => s + orderKg(o), 0),
      newCust: newCust || [],
      ...(() => {
        const payAmt = pays.data.filter((p) => inPer(p.date || '')).reduce((s, p) => s + num(p.amount), 0);
        const pairs = snapPairs(snaps || [], period.from, period.to);
        if (!pairs.length) return { collected: payAmt, collectedSrc: payAmt ? 'theo phiếu thu sale ghi trên app' : 'chưa đủ 2 lần nhập file công nợ để so sánh', collectedList: [] };
        const res = pairs.map((x) => ({ ...x, ...collectedBetween(x.prev.rows, x.cur.rows) }));
        return {
          collected: res.reduce((t, x) => t + x.total, 0),
          collectedSrc: 'so sánh file công nợ ' + res.map((x) => `${x.entity} ${fmtDate(x.prev.asOf)} → ${fmtDate(x.cur.asOf)}`).join('; '),
          collectedList: res.flatMap((x) => x.list.map((y) => ({ ...y, entity: x.entity }))).sort((a, b) => b.amount - a.amount),
          collectedPay: payAmt,
        };
      })(),
      late, longList: [...longM.values()].sort((a, b) => b.amount - a.amount),
      remindList: [...rm.keys()].map((k) => { const n = (hist.get(k) || [])[0]; return { name: n?.customerName || '', entity: n?.entity || '', owner: n?.custOwner || n?.by || '', debt: curDebt.has(k) ? curDebt.get(k) : null, ...story(k) }; }).sort((a, b) => num(b.debt) - num(a.debt)),
      debtTotal, debtAsOf: ref, remindCount: remind.count, remindAmount: remind.amount, remindPromise: remind.promise,
    };
  }, [acts.data, ords.data, pays.data, notes.data, inv.data, newCust, rev, period.from, period.to, batchIds, snaps]);
}

// Số liệu sale tự nhập (để trống = dùng số tự động)
export const MANUAL = [
  ['contacts', 'Tổng số khách đã liên hệ', 'khách'], ['contactTimes', 'Số lượt liên hệ', 'lượt'],
  ['tons', 'Số lượng hàng đã chốt đơn', 'tấn'], ['orders', 'Số đơn đã chốt', 'đơn'],
  ['newCount', 'Số khách mới chốt đơn', 'khách'], ['collected', 'Tổng tiền đã thu nợ', 'đ'],
  ['remindCount', 'Đã thông báo nhắc nợ', 'khách'], ['remindAmount', 'Số tiền đã nhắc nợ', 'đ'], ['remindPromise', 'Khách hẹn trả', 'đ'],
  ['debtTotal', 'Tổng số tiền khách còn nợ cần thu', 'đ'], ['w1', 'Nợ quá hạn đến 1 tuần', 'đ'], ['w2', 'Nợ quá hạn 2 tuần', 'đ'], ['more', 'Nợ quá hạn hơn 2 tuần', 'đ'],
];
const autoVal = (s, k) => ({ contacts: s.contacts, contactTimes: s.contactTimes, tons: num(s.kg) / 1000, orders: s.orders, newCount: (s.newCust || []).length, collected: s.collected, remindCount: s.remindCount, remindAmount: s.remindAmount, remindPromise: s.remindPromise, debtTotal: s.debtTotal, w1: s.late?.w1, w2: s.late?.w2, more: s.late?.more }[k]);
export const autoOf = autoVal;
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
// Gộp số tự động + số tự nhập (m) + khách nợ lâu tự thêm (extra) → số liệu hiển thị
export function mergeStats(s, m = {}, extra = [], newNames = '', extraOrders = []) {
  // Đơn chốt chưa tạo trên app (sale tự ghi): cộng thêm vào số tự động
  const eo = (extraOrders || []).filter((o) => String(o.name || '').trim() || num(o.tons));
  const add = { tons: eo.reduce((t, o) => t + num(o.tons), 0), orders: eo.length, newCount: eo.filter((o) => o.isNew).length };
  const v = (k) => (has(m[k]) ? num(m[k]) : num(autoVal(s, k)) + num(add[k]));
  const man = Object.fromEntries(MANUAL.map(([k]) => [k, has(m[k])]));
  const names = newNames.trim() ? newNames.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : [...(s.newCust || []), ...eo.filter((o) => o.isNew && o.name).map((o) => o.name.trim())];
  const ex = (extra || []).filter((r) => r.name && String(r.name).trim()).map((r) => ({ name: r.name, entity: '', owner: '', amount: num(r.amount), invoices: num(r.invoices) || '', maxDays: num(r.days), manual: true }));
  return {
    ...s, contacts: v('contacts'), contactTimes: v('contactTimes'), kg: v('tons') * 1000, orders: v('orders'),
    newCount: v('newCount'), newCust: names, collected: v('collected'), remindCount: v('remindCount'), remindAmount: v('remindAmount'), remindPromise: v('remindPromise'), debtTotal: v('debtTotal'), late: { w1: v('w1'), w2: v('w2'), more: v('more') },
    longList: [...(s.longList || []), ...ex], man, extraOrders: eo,
  };
}

// Bản tóm tắt để lưu kèm báo cáo (xem lại sau, không phụ thuộc dữ liệu đổi về sau)
export const statsSnapshot = (s) => ({
  contacts: s.contacts, contactTimes: s.contactTimes, orders: s.orders, kg: s.kg, newCust: s.newCust, newCount: s.newCount ?? (s.newCust || []).length, collected: s.collected,
  late: s.late, debtTotal: s.debtTotal ?? null, remindCount: s.remindCount ?? null, remindAmount: s.remindAmount ?? null, remindPromise: s.remindPromise ?? null, longList: (s.longList || []).slice(0, 60), remindList: (s.remindList || []).slice(0, 40), debtAsOf: s.debtAsOf, man: s.man || {},
  collectedSrc: s.collectedSrc || '', collectedList: (s.collectedList || []).slice(0, 40), collectedPay: s.collectedPay ?? null, extraOrders: s.extraOrders || [],
});

// Ô diễn biến nhắc nợ của 1 khách (dùng trong cả 2 bảng)
function StoryCell({ r, asOf }) {
  if (!r) return <span style={{ color: '#c62828', fontWeight: 600 }}>Chưa nhắc nợ</span>;
  const pl = r.promiseDate && r.promiseDate < (asOf || '') ;
  return (
    <div>
      <div style={{ fontWeight: 600 }}>Nhắc {r.total} lần <span style={{ fontWeight: 400, color: '#5b6475' }}>· kỳ này {r.inP} · từ {dd(r.since)}</span></div>
      {(r.lines || []).map((l, j) => <div key={j}><b>{dd(l.d)}</b> {l.act}{l.resp && <> → <i>KH: {l.resp}</i></>}</div>)}
      {r.promiseDate && <div style={{ color: pl ? '#c62828' : '#1d2433' }}>Hẹn TT: <b>{fmtDate(r.promiseDate)}</b>{r.promiseAmount > 0 && ` – ${money(r.promiseAmount)}`}{pl && ' ⚠ quá hẹn'}</div>}
    </div>
  );
}

// Bảng báo cáo (dùng làm hình gửi Zalo)
export function ReportCard({ title, who, s, note, showOwner, staffName, extras = [] }) {
  const cell = { border: '1px solid #cfd6e4', padding: '6px 10px' };
  const numCell = { ...cell, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 };
  const lateTotal = num(s.late?.w1) + num(s.late?.w2) + num(s.late?.more);
  const M = ({ k }) => (s.man?.[k] ? <span title="Sale tự nhập" style={{ color: '#8a5a00', fontWeight: 400 }}> ✎</span> : null);
  const nc = s.newCount ?? (s.newCust || []).length;
  const longKeys = new Set((s.longList || []).map((r) => (r.entity || '') + '|' + norm(r.name || '').replace(/ /g, '')));
  const otherRemind = (s.remindList || []).filter((r) => !longKeys.has((r.entity || '') + '|' + norm(r.name || '').replace(/ /g, '')));
  return (
    <div style={{ background: '#fff', color: '#1d2433', padding: 18, width: 860, maxWidth: '100%', fontFamily: 'Inter, Arial, sans-serif', fontSize: 14, border: '1px solid #e3e8f0', borderRadius: 8 }}>
      <div style={{ fontSize: 18, fontWeight: 700, color: '#14213d' }}>{title}</div>
      <div style={{ color: '#5b6475', marginBottom: 10 }}>{who}</div>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <tbody>
          <tr><td style={cell}>Tổng số khách đã liên hệ</td><td style={numCell}>{num(s.contacts).toLocaleString('en-US')} khách<M k="contacts" /> <span style={{ fontWeight: 400, color: '#5b6475' }}>({num(s.contactTimes).toLocaleString('en-US')} lượt)</span></td></tr>
          <tr><td style={cell}>Tổng số lượng hàng đã chốt đơn</td><td style={numCell}>{tons(s.kg)} tấn<M k="tons" /> <span style={{ fontWeight: 400, color: '#5b6475' }}>({num(s.orders)} đơn)</span><M k="orders" />{(s.extraOrders || []).length ? <div style={{ fontWeight: 400, fontSize: 12, color: '#8a5a00', whiteSpace: 'normal' }}>gồm {s.extraOrders.length} đơn sale tự ghi ✎: {s.extraOrders.map((o) => `${o.name || '?'} ${num(o.tons).toLocaleString('en-US', { maximumFractionDigits: 3 })} tấn`).join(', ')}</div> : null}</td></tr>
          <tr><td style={cell}>Số khách mới chốt đơn</td><td style={numCell}>{nc}<M k="newCount" />{(s.newCust || []).length ? <div style={{ fontWeight: 400, fontSize: 12, color: '#5b6475', whiteSpace: 'normal' }}>{s.newCust.join(', ')}</div> : null}</td></tr>
          <tr><td style={cell}>Tổng số tiền đã thu nợ</td><td style={{ ...numCell, color: '#1b7a3a' }}>{money(s.collected)} đ<M k="collected" />{s.collectedSrc && !s.man?.collected ? <div style={{ fontWeight: 400, fontSize: 11, color: '#5b6475', whiteSpace: 'normal' }}>({s.collectedSrc})</div> : null}</td></tr>
          {s.remindCount != null && <tr><td style={cell}>Đã thông báo nhắc nợ</td><td style={numCell}>{num(s.remindCount).toLocaleString('en-US')} khách<M k="remindCount" /> · {money(s.remindAmount)} đ<M k="remindAmount" />{num(s.remindPromise) > 0 || s.man?.remindPromise ? <div style={{ fontWeight: 400, fontSize: 12, color: '#5b6475' }}>khách hẹn trả {money(s.remindPromise)} đ<M k="remindPromise" /></div> : null}</td></tr>}
          {s.debtTotal != null && <tr><td style={{ ...cell, fontWeight: 700 }}>Tổng số tiền khách còn nợ cần thu</td><td style={{ ...numCell, fontSize: 15 }}>{money(s.debtTotal)} đ<M k="debtTotal" /><div style={{ fontWeight: 400, fontSize: 12, color: '#5b6475' }}>trong đó chưa đến hạn {money(Math.max(0, num(s.debtTotal) - lateTotal))} đ · quá hạn {money(lateTotal)} đ</div></td></tr>}
          <tr><td style={{ ...cell, background: '#f4f6fa' }} colSpan={2}><b>Nợ quá hạn chưa thu</b> <span style={{ color: '#5b6475', fontSize: 12 }}>(theo công nợ hóa đơn đến {fmtDate(s.debtAsOf)})</span></td></tr>
          <tr><td style={cell}>· Quá hạn đến 1 tuần (1–7 ngày)</td><td style={numCell}>{money(s.late?.w1)} đ<M k="w1" /></td></tr>
          <tr><td style={cell}>· Quá hạn 2 tuần (8–14 ngày)</td><td style={{ ...numCell, color: '#b26a00' }}>{money(s.late?.w2)} đ<M k="w2" /></td></tr>
          <tr><td style={cell}>· Quá hạn hơn 2 tuần (trên 14 ngày)</td><td style={{ ...numCell, color: '#c62828' }}>{money(s.late?.more)} đ<M k="more" /></td></tr>
          <tr><td style={{ ...cell, fontWeight: 700 }}>Tổng nợ quá hạn</td><td style={{ ...numCell, color: '#c62828' }}>{money(lateTotal)} đ</td></tr>
        </tbody>
      </table>
      <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Khách hàng nợ lâu &gt; 14 ngày ({(s.longList || []).length})</div>
      {!(s.longList || []).length ? <div style={{ color: '#5b6475' }}>Không có.</div> : (
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead><tr style={{ background: '#eef2f8' }}><th style={cell}>#</th><th style={{ ...cell, textAlign: 'left' }}>Khách hàng</th>{showOwner && <th style={cell}>Sale</th>}<th style={cell}>Số HĐ</th><th style={cell}>Quá hạn lâu nhất</th><th style={cell}>Số tiền quá hạn</th><th style={{ ...cell, textAlign: 'left' }}>Diễn biến nhắc nợ</th></tr></thead>
          <tbody>{s.longList.map((r, i) => (
            <tr key={i}><td style={{ ...cell, textAlign: 'center' }}>{i + 1}</td><td style={cell}>{r.name}{r.entity && <span style={{ color: '#5b6475', fontSize: 12 }}> · {COMPANY[r.entity] || r.entity}</span>}</td>{showOwner && <td style={cell}>{r.owner ? staffName(r.owner) : ''}</td>}<td style={{ ...cell, textAlign: 'center' }}>{r.invoices}{r.manual && <span title="Sale tự thêm" style={{ color: '#8a5a00' }}> ✎</span>}</td><td style={{ ...cell, textAlign: 'center', color: '#c62828' }}>{r.maxDays ? `${r.maxDays} ngày` : ''}</td><td style={numCell}>{money(r.amount)}</td><td style={{ ...cell, fontSize: 12, minWidth: 230 }}>{r.manual && !r.remind ? '' : <StoryCell r={r.remind} asOf={s.debtAsOf} />}</td></tr>
          ))}</tbody>
        </table>
      )}
      {otherRemind.length > 0 && (
        <>
          <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Khách khác đã nhắc nợ trong kỳ ({otherRemind.length})</div>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
            <thead><tr style={{ background: '#eef2f8' }}><th style={cell}>#</th><th style={{ ...cell, textAlign: 'left' }}>Khách hàng</th><th style={cell}>Còn nợ</th><th style={{ ...cell, textAlign: 'left' }}>Diễn biến nhắc nợ</th></tr></thead>
            <tbody>{otherRemind.map((r, i) => {
              return (
                <tr key={i}>
                  <td style={{ ...cell, textAlign: 'center', verticalAlign: 'top' }}>{i + 1}</td>
                  <td style={{ ...cell, verticalAlign: 'top' }}>{r.name}{r.entity && <span style={{ color: '#5b6475', fontSize: 12 }}> · {r.entity}</span>}{showOwner && r.owner && <div style={{ color: '#5b6475', fontSize: 12 }}>{staffName(r.owner)}</div>}</td>
                  <td style={{ ...numCell, verticalAlign: 'top' }}>{r.debt == null ? '' : money(r.debt)}</td>
                  <td style={{ ...cell, verticalAlign: 'top', fontSize: 12 }}><StoryCell r={r} asOf={s.debtAsOf} /></td>
                </tr>
              );
            })}</tbody>
          </table>
        </>
      )}
      {extras.filter((x) => x.label && String(x.value ?? '').trim()).length > 0 && (
        <>
          <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Thông tin thêm</div>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}><tbody>
            {extras.filter((x) => x.label && String(x.value ?? '').trim()).map((x, i) => <tr key={i}><td style={{ ...cell, width: '45%' }}>{x.label}</td><td style={{ ...cell, whiteSpace: 'pre-wrap' }}>{x.value}</td></tr>)}
          </tbody></table>
        </>
      )}
      {Object.values(s.man || {}).some(Boolean) || (s.longList || []).some((r) => r.manual) || (s.extraOrders || []).length ? <div style={{ fontSize: 12, color: '#8a5a00', marginTop: 6 }}>✎ = số liệu sale tự nhập</div> : null}
      <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Ghi chú từ Sale</div>
      <div style={{ whiteSpace: 'pre-wrap', border: '1px solid #e3e8f0', borderRadius: 6, padding: 8, minHeight: 36, background: '#fafbfd' }}>{note || <span style={{ color: '#8a93a6' }}>(chưa có ghi chú)</span>}</div>
    </div>
  );
}

// Nút copy hình (dán thẳng vào Zalo); trình duyệt không cho copy thì tải file PNG
export function CopyImageButton({ target, fileName }) {
  const [msg, setMsg] = useState('');
  const run = async () => {
    setMsg('Đang tạo hình…');
    try {
      const { toBlob } = await import('html-to-image');
      const blob = await toBlob(target.current, { backgroundColor: '#ffffff', pixelRatio: 2 });
      try {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        setMsg('✓ Đã copy hình — mở Zalo và bấm Ctrl+V để gửi');
      } catch {
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (fileName || 'BaoCao') + '.png'; a.click();
        setMsg('Trình duyệt không cho copy — đã tải hình về máy, gửi file này qua Zalo');
      }
    } catch (e) { setMsg('Lỗi tạo hình: ' + e.message); }
    setTimeout(() => setMsg(''), 6000);
  };
  return <span><button type="button" className="btn primary" onClick={run}>📷 Copy hình gửi Zalo</button>{msg && <span className="small" style={{ marginLeft: 8 }}>{msg}</span>}</span>;
}

export function useCardRef() { return useRef(null); }
