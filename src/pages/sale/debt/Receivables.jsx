import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, setDoc, where, writeBatch } from 'firebase/firestore';
import { db } from './shim';
import { useApp } from './shim';
import { useQuery } from './shim';
import { scopedQuery } from './shim';
import { fmtDate, fmtMoney, norm, num, today } from './shim';
import { exportSheets } from './shim';
import { cellText, readWorkbook, sheetRows, toNumber } from './excelImport';
import { useCustomers } from './shim';

// File mẫu nhập công nợ (khi không dùng file MISA): ghi chú hướng dẫn trên từng cột
const TEMPLATE_HEAD = ['Mã khách hàng', 'Tên khách hàng', 'Địa chỉ', 'Sale phụ trách', 'Tổng nợ', 'Chưa đến hạn', 'Nợ quá hạn', '1-3 ngày', '4-10 ngày', '11-15 ngày', '16-30 ngày', 'Trên 30 ngày'];
const TEMPLATE_NOTES = [
  'Chữ, BẮT BUỘC. Mã khách hàng như trong danh mục Khách hàng / NCC (để tự gán sale phụ trách). VD: KH0001',
  'Chữ, BẮT BUỘC. Tên khách hàng. VD: Công ty TNHH Nhựa An Phát',
  'Chữ, không bắt buộc.',
  'Chữ, không bắt buộc. Email hoặc họ tên sale (VD: thang@vap.vn hoặc DAUQUANGTHANG). Để trống: app lấy sale phụ trách trên mã khách.',
  'Số (đồng), BẮT BUỘC. Tổng số còn phải thu. VD: 150000000',
  'Số (đồng), không bắt buộc. Phần chưa đến hạn. Để trống = Tổng nợ − Nợ quá hạn.',
  'Số (đồng), không bắt buộc. Tổng phần đã quá hạn. Để trống = cộng các cột quá hạn bên phải.',
  ...['1-3 ngày', '4-10 ngày', '11-15 ngày', '16-30 ngày', 'Trên 30 ngày'].map((b) => `Số (đồng), không bắt buộc. Phần nợ quá hạn ${b}. VD: 20000000`),
];
function downloadAgingTemplate() {
  exportTemplate('Mau_CongNo_TuoiNo', TEMPLATE_HEAD, TEMPLATE_NOTES,
    [['KH0001', 'Công ty TNHH Nhựa An Phát', 'Đức Hòa, Long An', '', 150000000, 100000000, 50000000, 0, 20000000, 0, 30000000, 0]]);
}
import { Empty, ErrorBox, Modal, Stat } from './shim';
import { custKeyOf, ImportInvoiceDebts, parseInvoiceDebt } from './InvoiceDebts';
import { NoteModal, noteTime, useDebtNotes } from './DebtNotes';
import { ColumnTable, exportTemplate } from './shim';

// ============================================================================
// Công nợ phải thu theo tuổi nợ — nhập từ báo cáo MISA AMIS
// "Phân tích công nợ phải thu theo tuổi nợ" (nhóm theo "Mã nhóm khách hàng" = sale)
// ============================================================================

export const DEFAULT_BUCKETS = ['1-3 ngày', '4-10 ngày', '11-15 ngày', '16-30 ngày', 'Trên 30 ngày'];
const toMs = (v) => (v?.toMillis ? v.toMillis() : Date.parse(v) || 0);
const squash = (s) => norm(s).replace(/ /g, '');

// Pháp nhân: mỗi pháp nhân nhập 1 file tuổi nợ riêng
export const ENTITIES = [['VAP', 'Việt An Pha'], ['PLA', 'PLA']];
export const entityLabel = (e) => {
  const n = ENTITIES.find((x) => x[0] === e)?.[1];
  return !e ? '' : n && n !== e ? `${e} – ${n}` : e;
};
// Đọc meta theo pháp nhân từ settings/receivables (dữ liệu cũ chưa chia pháp nhân = VAP)
export function entityMetas(m) {
  const out = { ...(m?.entities || {}) };
  if (m?.batchId && !out.VAP) out.VAP = { batchId: m.batchId, asOf: m.asOf, fileName: m.fileName, buckets: m.buckets, rowCount: m.rowCount, total: m.total, importedAt: m.importedAt, importedBy: m.importedBy, format: m.format };
  return out;
}
// Tự nhận pháp nhân theo tên công ty ở đầu file
export function detectEntity(company) {
  const c = norm(company);
  if (c.includes('viet an pha')) return 'VAP';
  if (/\bpla\b/.test(c)) return 'PLA';
  return '';
}

// Bản chụp công nợ (mỗi ngày số liệu 1 bản cho mỗi pháp nhân) để phân tích theo tuần
export const snapRow = (r) => ({
  k: r.customerCode ? 'c:' + norm(r.customerCode) : 'n:' + norm(r.customerName),
  code: r.customerCode || '', name: r.customerName || '', group: r.saleGroup || '', owner: r.ownerEmail || '',
  amount: num(r.amount), overdue: num(r.overdue), notDue: num(r.notDue), aging: (r.aging || []).map(num),
  ...(r.inv ? { inv: r.inv } : {}), // từng hóa đơn còn nợ { n: số HĐ, r: còn phải thu } — để tính tiền đã thu chính xác
});
export const snapId = (entity, asOf) => `${entity}_${asOf}`;
export async function saveSnapshot(entity, asOf, buckets, rows, staffList = []) {
  const snap = { entity, asOf, buckets, rows: rows.map(snapRow) };
  await setDoc(doc(db, 'receivableSnapshots', snapId(entity, asOf)), { ...snap, savedAt: serverTimestamp() });
  await splitSnapshot(snap, staffList);
}
// Tách bản chụp theo từng sale (ownerSnaps) để sale tự xem được số tiền thu nợ của mình trong báo cáo tuần/tháng
export async function splitSnapshot(snap, staffList = []) {
  if (!snap.asOf) return;
  const id = snap.id || snapId(snap.entity || 'VAP', snap.asOf); // bản cũ có mã riêng (VD: chỉ có ngày) → dùng đúng mã đó
  const by = new Map();
  (snap.rows || []).forEach((r) => {
    const o = staffForGroup(staffList, r.group, '')?.email || r.owner || '';
    if (!o) return;
    if (!by.has(o)) by.set(o, []);
    by.get(o).push(r);
  });
  const b = writeBatch(db);
  by.forEach((rows, owner) => b.set(doc(db, 'ownerSnaps', `${id}_${owner}`), { snapId: id, entity: snap.entity || 'VAP', asOf: snap.asOf, owner, rows }));
  b.set(doc(db, 'receivableSnapshots', id), { split: [...by.keys()] }, { merge: true });
  await b.commit();
}

// Tìm nhân viên theo mã/tên nhóm khách hàng trong file kế toán (VD: DAUQUANGTHANG / ĐẬU QUANG THẮNG)
export function staffForGroup(staffList, code, name) {
  const keys = [squash(code), squash(name)].filter(Boolean);
  if (!keys.length) return null;
  return staffList.find((s) => keys.includes(squash(s.name)) || keys.includes(squash(s.email.split('@')[0]))) || null;
}

// Đọc file báo cáo tuổi nợ → { asOf, buckets, groups, rows }
export function parseAging(rows) {
  const txt = (r, i) => cellText(r?.[i]);
  // Ngày số liệu: "Tài khoản: 131, Đến ngày 28/09/2026"
  let asOf = '';
  const company = rows.slice(0, 3).map((r) => r.map(cellText).find((c) => /công ty|cong ty|company/i.test(c)) || '').find(Boolean) || '';
  rows.slice(0, 10).forEach((r) => r.forEach((c) => {
    const m = String(c || '').match(/đến ngày\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    if (m && !asOf) asOf = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }));
  // Dòng tiêu đề chính
  const hr = rows.findIndex((r) => r.some((c) => norm(c) === 'ma khach hang') && r.some((c) => norm(c).startsWith('tong no')));
  if (hr < 0) throw new Error('Không tìm thấy dòng tiêu đề "Mã khách hàng … Tổng nợ". Hãy dùng báo cáo "Phân tích công nợ phải thu theo tuổi nợ" của MISA.');
  const head = rows[hr].map(norm);
  const col = (pred) => head.findIndex(pred);
  const cCode = col((h) => h === 'ma khach hang');
  const cName = col((h) => h === 'ten khach hang');
  const cAddr = col((h) => h === 'dia chi');
  const cTotal = col((h) => h.startsWith('tong no'));
  const cOver = col((h) => h.startsWith('no qua han'));
  const cNotDue = col((h) => h.includes('chua den han') || h.includes('trong han'));
  // File mẫu của app (1 dòng / khách): cột "Mã nhóm KH / Sale" thay cho dòng "Mã nhóm khách hàng:" của MISA
  const cGroup = col((h) => h === 'sale' || h.startsWith('ma nhom') || h.startsWith('nhom kh') || h.startsWith('sale phu trach'));
  // Dòng tiêu đề phụ chứa các khoảng tuổi nợ (1-3 ngày, 4-10 ngày…)
  let sub = -1;
  for (let i = hr; i < Math.min(hr + 4, rows.length); i++) {
    if (rows[i].some((c) => /\d+\s*-\s*\d+\s*ngày|trên\s*\d+\s*ngày/i.test(String(c)))) { sub = i; break; }
  }
  const buckets = [];
  let cOverTotal = -1;
  if (sub >= 0) {
    rows[sub].forEach((c, i) => {
      const t = cellText(c);
      if (i < cOver && cOver >= 0) return;
      if (/\d+\s*-\s*\d+\s*ngày|trên\s*\d+\s*ngày/i.test(t)) buckets.push({ label: t, col: i });
      else if (norm(t) === 'tong' && buckets.length) cOverTotal = i;
    });
  }
  if (cOverTotal < 0) cOverTotal = cOver;
  const start = (sub >= 0 ? sub : hr) + 1;

  const out = [];
  const groups = new Map();
  let group = { code: '', name: '' };
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    const a = txt(r, 0);
    const na = norm(a);
    if (na.startsWith('ma nhom khach hang')) {
      const nameCell = r.map(cellText).find((c) => norm(c).startsWith('ten nhom khach hang')) || '';
      group = { code: a.split(':').slice(1).join(':').trim(), name: nameCell.split(':').slice(1).join(':').trim() };
      if (!groups.has(group.code)) groups.set(group.code, { ...group, count: 0, total: 0 });
      continue;
    }
    if (na.startsWith('cong nhom') || na.startsWith('tong cong') || na === 'ma khach hang' || na.startsWith('nguoi lap')) continue;
    const code = txt(r, cCode);
    const name = txt(r, cName);
    const rawTotal = r[cTotal];
    if (!code || !name || rawTotal === '' || rawTotal == null) continue;
    if (cGroup >= 0) {
      group = { code: txt(r, cGroup), name: '' };
      if (group.code && !groups.has(group.code)) groups.set(group.code, { ...group, count: 0, total: 0 });
    }
    const total = toNumber(rawTotal);
    const aging = buckets.map((b) => toNumber(r[b.col]));
    const blank = (c) => c < 0 || r[c] === '' || r[c] == null;
    const overdue = !blank(cOverTotal) ? toNumber(r[cOverTotal]) : aging.reduce((s, v) => s + v, 0);
    if (!total && !overdue) continue;
    const notDue = !blank(cNotDue) ? toNumber(r[cNotDue]) : total - overdue;
    out.push({
      line: i + 1, customerCode: code, customerName: name, address: cAddr >= 0 ? txt(r, cAddr) : '',
      amount: total, overdue, notDue, aging, saleGroup: group.code, saleGroupName: group.name,
    });
    if (groups.has(group.code)) { const g = groups.get(group.code); g.count += 1; g.total += total; }
  }
  // Tổng cộng trong file để đối chiếu
  const totalRow = rows.find((r) => norm(r[0]).startsWith('tong cong'));
  return {
    asOf, company, rows: out, groups: [...groups.values()],
    buckets: buckets.length ? buckets.map((b) => b.label) : DEFAULT_BUCKETS,
    fileTotal: totalRow ? toNumber(totalRow[cTotal]) : null,
  };
}

export default function Receivables({ staffFilter, setStaffFilter, onCollect }) {
  const { email, isAdmin, isAccountant, canImport, staffName, staffList } = useApp();
  const seeAll = isAdmin || isAccountant; // quản trị & kế toán xem mọi sale
  const [meta, setMeta] = useState(null);
  const [search, setSearch] = useState('');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [only30, setOnly30] = useState(false);
  const [importing, setImporting] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [ent, setEnt] = useState(''); // 'VAP' | 'PLA' | 'ALL'

  const m = useDocSnap('receivables');
  const metas = entityMetas(m || meta);
  // Mặc định mở pháp nhân đầu tiên có số liệu
  const curEnt = ent || ENTITIES.map((e) => e[0]).find((e) => metas[e]?.batchId) || ENTITIES[0][0];
  const isAll = curEnt === 'ALL';
  const shown = (isAll ? ENTITIES.map((e) => e[0]) : [curEnt]).filter((e) => metas[e]?.batchId);
  const batchIds = shown.map((e) => metas[e].batchId);
  const entOfBatch = Object.fromEntries(shown.map((e) => [metas[e].batchId, e]));
  const info = shown.length === 1 ? metas[shown[0]] : null;
  const batchKey = batchIds.join(',');
  const batchId = batchIds[0];
  const asOf = info?.asOf || shown.map((e) => metas[e].asOf).sort()[0] || today();
  const buckets = metas[shown[0]]?.buckets || DEFAULT_BUCKETS;
  const lastIdx = buckets.length - 1;
  const owner = seeAll ? staffFilter : email;
  const { data, error } = useQuery(
    () => (batchIds.length ? query(collection(db, 'receivables'), where('batchId', 'in', batchIds), ...(owner ? [where('ownerEmail', '==', owner)] : [])) : null),
    [batchKey, owner]
  );

  // Gán sale theo nhóm khách hàng trong file (khi admin thêm nhân viên mới có đúng tên nhóm → tự gán)
  useEffect(() => {
    if (!seeAll || owner || !data.length || !staffList.length) return;
    const todo = [];
    data.forEach((r) => {
      if (!r.saleGroup) return;
      const s = staffForGroup(staffList, r.saleGroup, r.saleGroupName);
      if (s && s.email !== r.ownerEmail) todo.push([r.id, { ownerEmail: s.email, ownerName: s.name || '' }]);
    });
    if (!todo.length) return;
    (async () => {
      try {
        for (let i = 0; i < todo.length; i += 400) {
          const b = writeBatch(db);
          todo.slice(i, i + 400).forEach(([id, v]) => b.update(doc(db, 'receivables', id), v));
          await b.commit();
        }
        setSyncMsg(`Đã gán sale cho ${todo.length} khách hàng theo nhóm trong file kế toán.`);
      } catch (e) { setSyncMsg('Không gán được sale: ' + e.message); }
    })();
  }, [seeAll, owner, data, staffList]);

  // Lưu bản chụp cho số liệu hiện tại nếu chưa có (dữ liệu nhập trước khi có tính năng phân tích tuần)
  useEffect(() => {
    if (!seeAll || owner || isAll || !info?.buckets || !data.length || data.some((r) => r.batchId !== info.batchId)) return;
    getDoc(doc(db, 'receivableSnapshots', snapId(curEnt, asOf)))
      .then((s) => { if (!s.exists()) return saveSnapshot(curEnt, asOf, info.buckets, data, staffList); })
      .catch(() => {});
  }, [seeAll, owner, batchKey, data.length, asOf, curEnt]);

  // Phiếu thu ghi trên app SAU lần nhập số liệu kế toán của pháp nhân đó → trừ vào công nợ còn lại
  const paysQ = useQuery(
    () => (batchId ? scopedQuery('payments', { me: email, isAdmin: seeAll, staffFilter, from: asOf }) : null),
    [batchKey, email, seeAll, staffFilter, asOf]
  );
  const newPays = useMemo(() => paysQ.data.filter((p) => {
    const ok = (e) => { const mm = metas[e]; return mm && p.date >= mm.asOf && (!toMs(mm.importedAt) || toMs(p.createdAt) > toMs(mm.importedAt)); };
    return p.entity ? shown.includes(p.entity) && ok(p.entity) : shown.some(ok);
  }), [paysQ.data, batchKey, m, meta]);

  // Liên kết với danh sách Khách hàng (theo Mã KH / MST / tên) để ghi thu tiền đúng khách, không tạo khách trùng
  const custList = useCustomers(isAdmin ? '' : email).data;
  const findCust = useMemo(() => {
    const byCode = new Map();
    custList.forEach((c) => { if (c.code) byCode.set(norm(c.code), c); if (c.taxCode) byCode.set(norm(c.taxCode), c); });
    const byName = new Map(custList.map((c) => [norm(c.name), c]));
    return (r) => byCode.get(norm(r.customerCode)) || byName.get(norm(r.customerName)) || null;
  }, [custList]);

  const saleLabel = (r) => (r.ownerEmail ? staffName(r.ownerEmail) : `Chưa gán${r.saleGroup ? ' (' + r.saleGroup + ')' : ''}`);

  const custs = useMemo(() => {
    const list = data.map((r) => ({
      ...r, entity: entOfBatch[r.batchId] || r.entity || '', customerId: r.customerId || findCust(r)?.id || '', aging:buckets.map((_, i) => num(r.aging?.[i])), overdue: num(r.overdue), notDue: num(r.notDue ?? (r.amount - num(r.overdue))), paid: 0,
    }));
    newPays.forEach((p) => {
      const same = (y) => (p.customerId && y.customerId === p.customerId) || norm(y.customerName) === norm(p.customerName) || (y.customerCode && norm(y.customerCode) === norm(p.customerCode));
      const x = list.find((y) => (!p.entity || y.entity === p.entity) && same(y));
      if (x) x.paid += num(p.amount);
    });
    list.forEach((x) => { x.remaining = Math.max(0, x.amount - x.paid); });
    const s = norm(search);
    return list
      .filter((x) => (!s || norm(x.customerName).includes(s) || norm(x.customerCode).includes(s) || norm(saleLabel(x)).includes(s))
        && (!onlyOverdue || x.overdue > 0) && (!only30 || x.aging[lastIdx] > 0))
      .sort((a, b) => b.overdue - a.overdue || b.amount - a.amount);
  }, [data, newPays, search, onlyOverdue, only30, buckets.length, staffList, findCust, batchKey]);

  const sumOf = (list) => list.reduce((t, x) => ({
    count: t.count + 1, amount: t.amount + x.amount, notDue: t.notDue + x.notDue, overdue: t.overdue + x.overdue,
    paid: t.paid + x.paid, remaining: t.remaining + x.remaining, overdueCust: t.overdueCust + (x.overdue > 0 ? 1 : 0),
    aging: t.aging.map((v, i) => v + x.aging[i]),
  }), { count: 0, amount: 0, notDue: 0, overdue: 0, paid: 0, remaining: 0, overdueCust: 0, aging: buckets.map(() => 0) });

  const tot = sumOf(custs);
  const bySale = useMemo(() => {
    const g = new Map();
    custs.forEach((x) => {
      const k = x.ownerEmail || 'group:' + (x.saleGroup || '');
      if (!g.has(k)) g.set(k, { key: k, ownerEmail: x.ownerEmail || '', saleGroup: x.saleGroup, list: [] });
      g.get(k).list.push(x);
    });
    return [...g.values()].map((x) => ({ ...x, ...sumOf(x.list) })).sort((a, b) => b.overdue - a.overdue);
  }, [custs]);

  const agingCols = (x) => ({
    'Tổng nợ': Math.round(x.amount), 'Trong hạn': Math.round(x.notDue),
    ...Object.fromEntries(buckets.map((b, i) => ['Quá hạn ' + b, Math.round(x.aging[i])])),
    'Tổng quá hạn': Math.round(x.overdue), 'Đã thu trên app': Math.round(x.paid), 'Còn lại': Math.round(x.remaining),
  });
  const doExport = () => exportSheets(`CongNo_${isAll ? 'VAP_PLA' : curEnt}_${asOf}`, {
    'Theo sale': bySale.map((x) => ({ 'Nhân viên': saleLabel(x), 'Nhóm KH (kế toán)': x.saleGroup || '', 'Số KH': x.count, ...agingCols(x) })),
    'Theo khách hàng': custs.map((x) => ({
      'Pháp nhân': x.entity, 'Mã KH': x.customerCode, 'Khách hàng': x.customerName, 'Địa chỉ': x.address, 'Nhân viên': saleLabel(x), 'Nhóm KH (kế toán)': x.saleGroup || '', ...agingCols(x),
    })),
  });

  // Sale xử lý công nợ: ghi nhận đã báo khách, phản hồi, ngày / số tiền khách hẹn trả (dùng chung với tab Theo hóa đơn)
  const [noteFor, setNoteFor] = useState(null);
  const notesQ = useDebtNotes();
  const notesBy = useMemo(() => { const mm = new Map(); notesQ.data.forEach((n) => { const k = n.entity + '|' + n.customerKey; if (!mm.has(k)) mm.set(k, []); mm.get(k).push(n); }); return mm; }, [notesQ.data]);
  const notesOf = (x) => notesBy.get(x.entity + '|' + custKeyOf(x.customerName)) || [];
  const noteTarget = (x) => ({ key: x.entity + '|' + custKeyOf(x.customerName), entity: x.entity, customerName: x.customerName, ownerEmail: x.ownerEmail,
    list: [{ customerKey: custKeyOf(x.customerName) }], remaining: x.remaining, late: x.overdue });
  custs.forEach((x) => {
    x.notes = notesOf(x);
    const last = x.notes.reduce((a2, b2) => (noteTime(b2) > noteTime(a2) ? b2 : a2), null);
    x.lastNote = last;
    const pr = x.notes.filter((n) => n.promiseDate).sort((a2, b2) => noteTime(b2) - noteTime(a2))[0];
    x.promise = pr ? { date: pr.promiseDate, amount: num(pr.promiseAmount) } : null;
  });
  const detailCols = [
    ...(isAll ? [{ k: 'entity', l: 'Pháp nhân', v: (x) => x.entity, render: (x) => <span className={'badge ' + (x.entity === 'PLA' ? 'amber' : 'blue')}>{x.entity}</span> }] : []),
    { k: 'code', l: 'Mã KH', v: (x) => x.customerCode, cls: 'nowrap' },
    { k: 'name', l: 'Khách hàng', v: (x) => x.customerName, render: (x) => <b>{x.customerName}</b> },
    { k: 'address', l: 'Địa chỉ', v: (x) => x.address || '', hide: true },
    ...(seeAll ? [{ k: 'sale', l: 'NV phụ trách', v: (x) => saleLabel(x), render: (x) => (x.ownerEmail ? staffName(x.ownerEmail) : <span className="badge red">{saleLabel(x)}</span>) }] : []),
    { k: 'group', l: 'Nhóm KH (kế toán)', v: (x) => x.saleGroup || '', hide: true },
    { k: 'amount', l: 'Tổng nợ', v: (x) => Math.round(x.amount), num: true, sum: true },
    { k: 'notDue', l: 'Trong hạn', v: (x) => Math.round(x.notDue), num: true, sum: true },
    ...buckets.map((b, i) => ({ k: 'b' + i, l: 'QH ' + b.replace(' ngày', 'n'), v: (x) => Math.round(x.aging[i]), num: true, sum: true,
      render: (x) => (x.aging[i] ? <span style={{ color: i === lastIdx ? 'var(--red)' : i >= lastIdx - 1 ? 'var(--amber)' : undefined, fontWeight: i === lastIdx ? 700 : undefined }}>{fmtMoney(x.aging[i])}</span> : '-') })),
    { k: 'overdue', l: 'Tổng quá hạn', v: (x) => Math.round(x.overdue), num: true, sum: true, render: (x) => (x.overdue > 0 ? <span className="badge red">{fmtMoney(x.overdue)}</span> : '-') },
    { k: 'paid', l: 'Đã thu', v: (x) => Math.round(x.paid), num: true, sum: true, render: (x) => (x.paid > 0 ? <span style={{ color: 'var(--green)' }}>{fmtMoney(x.paid)}</span> : '-') },
    { k: 'remaining', l: 'Còn lại', v: (x) => Math.round(x.remaining), num: true, sum: true, render: (x) => <b>{fmtMoney(x.remaining)}</b> },
    { k: 'pdate', l: 'Khách hẹn TT', v: (x) => (x.promise ? fmtDate(x.promise.date) : ''), cls: 'nowrap',
      render: (x) => (x.promise ? <span style={x.promise.date < today() && x.remaining > 0 ? { color: 'var(--red)', fontWeight: 700 } : undefined} title={x.promise.date < today() ? 'Đã quá ngày khách hẹn' : ''}>{fmtDate(x.promise.date)}</span> : '') },
    { k: 'pamt', l: 'Số tiền hẹn', v: (x) => (x.promise ? x.promise.amount : 0), num: true, render: (x) => (x.promise?.amount ? fmtMoney(x.promise.amount) : '') },
    { k: 'last', l: 'Ghi nhận gần nhất', v: (x) => (x.lastNote ? `${x.lastNote.action}${x.lastNote.response ? ' — KH: ' + x.lastNote.response : x.lastNote.content ? ' — ' + x.lastNote.content : ''}` : ''),
      render: (x) => (x.lastNote ? <span className="small">{x.lastNote.day ? fmtDate(x.lastNote.day) + ' · ' : ''}{x.lastNote.byName}: {x.lastNote.action}{x.lastNote.response ? <> — <i>KH: {x.lastNote.response}</i></> : ''}</span> : <span className="small" style={{ color: 'var(--muted)' }}>chưa ghi nhận</span>) },
    { k: 'nnotes', l: 'Số lần ghi nhận', v: (x) => x.notes.length, num: true, hide: true },
  ];

  const AgingHead = () => (
    <>
      <th className="num">Tổng nợ</th><th className="num">Trong hạn</th>
      {buckets.map((b) => <th key={b} className="num">QH {b.replace(' ngày', 'n')}</th>)}
      <th className="num">Tổng quá hạn</th><th className="num">Đã thu</th><th className="num">Còn lại</th>
    </>
  );
  const AgingCells = ({ x, bold }) => (
    <>
      <td className="num">{fmtMoney(x.amount)}</td>
      <td className="num">{x.notDue ? fmtMoney(x.notDue) : '-'}</td>
      {x.aging.map((v, i) => (
        <td key={i} className="num">{v ? <span style={{ color: i === lastIdx ? 'var(--red)' : i >= lastIdx - 1 ? 'var(--amber)' : undefined, fontWeight: i === lastIdx ? 700 : undefined }}>{fmtMoney(v)}</span> : '-'}</td>
      ))}
      <td className="num">{x.overdue > 0 ? <span className="badge red">{fmtMoney(x.overdue)}</span> : '-'}</td>
      <td className="num">{x.paid > 0 ? <span style={{ color: 'var(--green)' }}>{fmtMoney(x.paid)}</span> : '-'}</td>
      <td className="num">{bold ? <b>{fmtMoney(x.remaining)}</b> : fmtMoney(x.remaining)}</td>
    </>
  );

  return (
    <>
      <div className="presets" style={{ marginBottom: 10 }}>
        {[...ENTITIES.map(([k]) => [k, entityLabel(k)]), ['ALL', 'Tổng 2 pháp nhân']].map(([k, l]) => (
          <button key={k} className={'chip' + (curEnt === k ? ' on' : '')} onClick={() => setEnt(k)}
            style={curEnt === k ? { fontWeight: 700 } : undefined}>
            {k === 'ALL' ? '∑ ' : '🏢 '}{l}{k !== 'ALL' && !metas[k]?.batchId ? ' (chưa có số liệu)' : ''}
          </button>
        ))}
      </div>
      <div className="filters">
        <input placeholder={seeAll ? 'Tìm khách hàng / mã KH / tên sale…' : 'Tìm khách hàng / mã KH…'} value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="nowrap"><input type="checkbox" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} /> Chỉ khách quá hạn</label>
        <label className="nowrap"><input type="checkbox" checked={only30} onChange={(e) => setOnly30(e.target.checked)} /> Chỉ nợ {buckets[lastIdx]?.toLowerCase()}</label>
        <span className="small">
          {!batchId ? `Chưa nhập số liệu công nợ ${isAll ? '' : curEnt + ' '}từ kế toán.`
            : info ? <>Công nợ <b>{entityLabel(curEnt)}</b> đến ngày <b>{fmtDate(info.asOf)}</b> · file "{info.fileName}"</>
              : <>Cộng 2 pháp nhân · {shown.map((e) => <span key={e}><b>{e}</b> đến {fmtDate(metas[e].asOf)} </span>)}</>}
        </span>
        <div className="actions" style={{ marginLeft: 'auto' }}>
          <button className="btn" onClick={doExport} disabled={!custs.length}>⬇ Excel</button>
          {canImport && <button className="btn primary" onClick={() => setImporting(true)}>⬆ Nhập công nợ{isAll ? '' : ' ' + curEnt} (MISA tuổi nợ)</button>}
        </div>
      </div>
      <div className="stats">
        <Stat label={'Tổng phải thu' + (isAll ? ' (VAP + PLA)' : ' ' + curEnt)} value={fmtMoney(tot.amount) + ' đ'} sub={`${tot.count} khách hàng`} tone="amber" />
        <Stat label="Quá hạn" value={fmtMoney(tot.overdue) + ' đ'} sub={`${tot.overdueCust} KH · ${tot.amount ? Math.round((tot.overdue / tot.amount) * 100) : 0}% tổng nợ`} tone="red" />
        <Stat label={'Quá hạn ' + (buckets[lastIdx] || '').toLowerCase()} value={fmtMoney(tot.aging[lastIdx] || 0) + ' đ'} tone="red" />
        <Stat label="Đã thu (ghi trên app sau ngày số liệu)" value={fmtMoney(tot.paid) + ' đ'} sub={`Còn lại ${fmtMoney(tot.remaining)} đ`} tone="green" />
      </div>
      <ErrorBox error={error} />
      {syncMsg && <div className="ok-box" style={{ marginBottom: 10 }}>{syncMsg}</div>}

      {seeAll && batchId && (
        <>
          <div className="section-title">
            Công nợ theo nhân viên sale
            {staffFilter && setStaffFilter && <> · <a href="#" className="small" onClick={(e) => { e.preventDefault(); setStaffFilter(''); }}>Xem tất cả sale</a></>}
          </div>
          <div className="table-wrap" style={{ marginBottom: 14 }}>
            {bySale.length === 0 ? <Empty /> : (
              <table className="ct-grid">
                <thead><tr><th>Nhân viên</th><th className="num">Số KH</th><AgingHead /><th></th></tr></thead>
                <tbody>
                  {bySale.map((x) => (
                    <tr key={x.key} style={staffFilter && staffFilter === x.ownerEmail ? { background: 'var(--primary-soft)' } : undefined}>
                      <td>{x.ownerEmail ? <b>{staffName(x.ownerEmail)}</b> : <span className="badge red" title="Thêm nhân viên có Họ tên đúng bằng mã nhóm này ở Phân quyền người dùng">{saleLabel(x)}</span>}</td>
                      <td className="num">{x.count}</td>
                      <AgingCells x={x} bold />
                      <td className="nowrap">
                        {x.ownerEmail && setStaffFilter && staffFilter !== x.ownerEmail && (
                          <button className="btn sm" onClick={() => setStaffFilter(x.ownerEmail)}>Xem chi tiết ›</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                {bySale.length > 1 && <tfoot><tr><td>Tổng</td><td className="num">{tot.count}</td><AgingCells x={tot} bold /><td></td></tr></tfoot>}
              </table>
            )}
          </div>
          <div className="section-title">Chi tiết theo khách hàng{staffFilter ? ' – ' + staffName(staffFilter) : ''}</div>
        </>
      )}

      {custs.length === 0 && !batchId ? <Empty text={`Chưa có công nợ ${isAll ? '' : curEnt + ' '}— kế toán bấm "Nhập công nợ" để tải file MISA`} /> : (
        <ColumnTable id="receivables" columns={detailCols} rows={custs} rowKey={(x) => x.id} exportName={`CongNo_ChiTiet_${isAll ? 'VAP_PLA' : curEnt}_${asOf}`}
          empty="Không có công nợ" foot={(c, list) => (c.k === 'name' ? <b>Tổng ({list.length} KH)</b> : c.sum ? <b>{fmtMoney(list.reduce((t, x) => t + num(c.v(x)), 0))}</b> : '')}
          rowStyle={(x) => (x.promise && x.promise.date < today() && x.remaining > 0 ? { background: '#fff4f4' } : undefined)}
          actions={(x) => (
            <>
              <button className="btn sm" title="Ghi nhận đã báo khách / phản hồi của khách / ngày khách hẹn trả" onClick={() => setNoteFor(noteTarget(x))}>📝 Ghi nhận{x.notes.length ? ` (${x.notes.length})` : ''}</button>{' '}
              {onCollect && (isAdmin || x.ownerEmail === email) && x.remaining > 0 && (
                <button className="btn sm primary" onClick={() => onCollect({ customerId: x.customerId || '', customerCode: x.customerCode || '', customerName: x.customerName, entity: x.entity }, x.remaining)}>💰 Ghi thu tiền</button>
              )}
            </>
          )} />
      )}
      {noteFor && <NoteModal c={noteFor} notes={notesBy.get(noteFor.key) || []} onClose={() => setNoteFor(null)} />}
      {importing && <ImportReceivables metas={metas} defaultEntity={isAll ? '' : curEnt} onClose={() => setImporting(false)}
        onDone={(mm, e) => { setMeta(mm); setEnt(e); }} />}
    </>
  );
}

function ImportReceivables({ metas, defaultEntity, onClose, onDone }) {
  const { email, staffList } = useApp();
  const [entity, setEntity] = useState(defaultEntity || '');
  const [fileName, setFileName] = useState('');
  const [res, setRes] = useState(null);
  const [asOf, setAsOf] = useState(today());
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');
  const [invFile, setInvFile] = useState(null);

  const load = async (file) => {
    setErr(''); setDone(''); setRes(null);
    try {
      const wb = await readWorkbook(file);
      const rows0 = sheetRows(wb, wb.SheetNames[0]);
      // File "Chi tiết công nợ phải thu theo hóa đơn" → chuyển sang màn hình nhập theo hóa đơn (tự tính tuổi nợ)
      try { parseInvoiceDebt(rows0); setInvFile(file); return; } catch { /* không phải file theo hóa đơn */ }
      const r = parseAging(rows0);
      if (!r.rows.length) throw new Error('Không đọc được dòng khách hàng nào trong file.');
      setRes(r); setFileName(file.name);
      if (r.asOf) setAsOf(r.asOf);
      const d = detectEntity(r.company);
      if (d) setEntity(d);
    } catch (e) { setErr(e.message); }
  };

  // Sale phụ trách: theo nhóm khách hàng trong file (mã nhóm = họ tên / email sale); không khớp thì theo sale gán trên mã khách của danh mục Khách hàng / NCC
  const custList = useCustomers().data;
  const custByCode = useMemo(() => new Map(custList.map((c) => [norm(c.code), c])), [custList]);
  const withOwner = useMemo(() => (res ? res.rows.map((r) => {
    const g = String(r.saleGroup || '').toLowerCase();
    const s = staffForGroup(staffList, r.saleGroup, r.saleGroupName) || (g.includes('@') ? staffList.find((x) => x.email === g) : null);
    const c = s ? null : custByCode.get(norm(r.customerCode));
    const e = s?.email || c?.ownerEmail || '';
    return { ...r, ownerEmail: e, ownerName: s?.name || (e ? staffList.find((x) => x.email === e)?.name || '' : ''), ownerBy: s ? 'group' : e ? 'catalog' : '' };
  }) : []), [res, staffList, custByCode]);
  const byCatalog = withOwner.filter((r) => r.ownerBy === 'catalog').length;
  const total = withOwner.reduce((s, r) => s + r.amount, 0);
  const groups = res ? res.groups.map((g) => ({ ...g, staff: staffForGroup(staffList, g.code, g.name) || staffList.find((x) => x.email === String(g.code).toLowerCase()) })) : [];
  const missing = groups.filter((g) => !g.staff);
  const noOwner = withOwner.filter((r) => !r.ownerEmail).length;

  const detected = res ? detectEntity(res.company) : '';
  const run = async () => {
    if (!entity) { setErr('Hãy chọn pháp nhân (VAP hoặc PLA) của file này.'); return; }
    if (detected && detected !== entity && !window.confirm(`File này có tên công ty "${res.company}" (có vẻ là ${detected}) nhưng bạn đang chọn ${entity}. Vẫn nhập vào ${entity}?`)) return;
    const current = metas[entity];
    setBusy('Đang ghi dữ liệu…'); setErr('');
    try {
      const batchId = Date.now().toString(36);
      for (let i = 0; i < withOwner.length; i += 400) {
        const b = writeBatch(db);
        withOwner.slice(i, i + 400).forEach(({ line, ...r }) => b.set(doc(collection(db, 'receivables')), { ...r, entity, batchId, asOf }));
        await b.commit();
        setBusy(`Đã ghi ${Math.min(i + 400, withOwner.length)}/${withOwner.length} khách hàng…`);
      }
      const meta = {
        batchId, asOf, fileName, company: res.company || '', format: 'misa-aging', buckets: res.buckets, rowCount: withOwner.length,
        total, importedAt: serverTimestamp(), importedBy: email,
      };
      // Mỗi pháp nhân 1 mục trong settings/receivables.entities (ghi đè cả doc để bỏ định dạng cũ chưa chia pháp nhân)
      const all = { entities: { ...metas, [entity]: meta } };
      await setDoc(doc(db, 'debtSettings', 'receivables'), all);
      await saveSnapshot(entity, asOf, res.buckets, withOwner, staffList);
      onDone({ entities: { ...metas, [entity]: { ...meta, importedAt: new Date() } } }, entity);
      if (current?.batchId) {
        setBusy('Đang dọn số liệu cũ…');
        const old = await getDocs(query(collection(db, 'receivables'), where('batchId', '==', current.batchId)));
        for (let i = 0; i < old.docs.length; i += 400) {
          const b = writeBatch(db);
          old.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
          await b.commit();
        }
      }
      setDone(`Đã nhập công nợ ${entity}: ${withOwner.length} khách hàng, tổng ${fmtMoney(total)} đ (đến ngày ${fmtDate(asOf)}).`);
      setRes(null);
    } catch (e) { setErr(e.message); }
    setBusy('');
  };

  return (
    invFile ? <ImportInvoiceDebts initialFile={invFile} defaultEntity={entity} onClose={onClose} /> :
    <Modal title={'Nhập công nợ phải thu theo tuổi nợ (MISA AMIS)' + (entity ? ' – ' + entity : '')} onClose={onClose} wide>
      <p className="small">
        <b style={{ color: 'var(--primary)' }}>Khuyên dùng: chọn file "Chi tiết công nợ phải thu theo hóa đơn" — app tự tính tuổi nợ và cập nhật luôn tab Theo hóa đơn.</b><br />
        Hoặc trên MISA AMIS: <b>Báo cáo → Phân tích công nợ phải thu theo tuổi nợ</b>, chọn nhóm theo <b>Nhóm khách hàng</b> (mỗi nhóm là một sale), xuất Excel rồi chọn file ở đây.
        Sale được gán theo <b>Mã nhóm khách hàng</b> — khớp với <b>Họ tên</b> hoặc email người dùng (VD: DAUQUANGTHANG); không khớp thì lấy sale phụ trách trên mã khách ở danh mục Khách hàng / NCC.
        Mỗi pháp nhân nhập <b>1 file riêng</b>; lần nhập mới chỉ <b>thay thế</b> số liệu cũ của đúng pháp nhân đó.
      </p>
      <div className="filters" style={{ marginBottom: 10 }}>
        <b>Pháp nhân của file:</b>
        {ENTITIES.map(([k]) => (
          <label key={k} className="nowrap" style={{ fontWeight: entity === k ? 700 : 400 }}>
            <input type="radio" name="entity" checked={entity === k} onChange={() => setEntity(k)} /> {entityLabel(k)}
            {metas[k]?.asOf && <span className="small"> (đang có số liệu đến {fmtDate(metas[k].asOf)})</span>}
          </label>
        ))}
      </div>
      {res?.company && <div className="small" style={{ marginBottom: 6 }}>Tên công ty trong file: <b>{res.company}</b>{detected ? ` → tự nhận là ${detected}` : ' → hãy chọn pháp nhân ở trên'}</div>}
      <div className="filters">
        <input type="file" accept=".xlsx,.xls" onChange={(e) => e.target.files[0] && load(e.target.files[0])} />
        <button type="button" className="btn" onClick={downloadAgingTemplate} title="Không có file MISA: nhập công nợ theo file mẫu này (1 dòng / khách)">⬇ File Excel mẫu</button>
      </div>
      {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
      {done && <div className="ok-box" style={{ marginTop: 10 }}>{done}</div>}
      {res && (
        <>
          <div className="filters" style={{ marginTop: 12 }}>
            <span>Số liệu đến ngày</span>
            <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            <span className="small">Các khoảng quá hạn: {res.buckets.join(' · ')}</span>
          </div>
          <div className="stats">
            <Stat label="Số khách hàng" value={withOwner.length} />
            <Stat label="Tổng nợ đọc được" value={fmtMoney(total)} tone="amber"
              sub={res.fileTotal != null ? (Math.round(res.fileTotal) === Math.round(total) ? '✔ Khớp dòng Tổng cộng trong file' : `⚠ Tổng cộng trong file: ${fmtMoney(res.fileTotal)}`) : ''} />
            <Stat label="Tổng quá hạn" value={fmtMoney(withOwner.reduce((s, r) => s + r.overdue, 0))} tone="red" />
          </div>
          <div className="section-title">Nhóm sale trong file</div>
          <div className="table-wrap">
            <table className="ct-grid">
              <thead><tr><th>Mã nhóm</th><th>Tên nhóm</th><th className="num">Số KH</th><th className="num">Tổng nợ</th><th>Gán cho nhân viên</th></tr></thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.code}>
                    <td>{g.code}</td><td>{g.name}</td><td className="num">{g.count}</td><td className="num">{fmtMoney(g.total)}</td>
                    <td>{g.staff ? <span className="badge green">{g.staff.name} ({g.staff.email})</span> : <span className="badge red">Chưa khớp người dùng (gán theo mã khách)</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(byCatalog > 0 || noOwner > 0) && (
            <p className="small">
              {byCatalog > 0 && <>{byCatalog} khách gán sale theo <b>sale phụ trách trên mã khách</b> (danh mục Khách hàng / NCC). </>}
              {noOwner > 0 && <span style={{ color: 'var(--red)' }}>{noOwner} khách chưa có sale — sale không thấy, quản trị / kế toán vẫn thấy.</span>}
            </p>
          )}
          {missing.length > 0 && (
            <p className="small">
              Nhóm <b>{missing.map((g) => g.code).join(', ')}</b> chưa khớp nhân viên nào — vẫn nhập được, hiện là "Chưa gán".
              Khi thêm nhân viên có <b>Họ tên</b> đúng bằng mã nhóm, công nợ sẽ tự gán cho người đó.
            </p>
          )}
          <div className="section-title">Xem trước</div>
          <div className="table-wrap" style={{ maxHeight: 280, overflow: 'auto' }}>
            <table className="ct-grid">
              <thead><tr><th>Dòng</th><th>Mã KH</th><th>Khách hàng</th><th>Nhóm</th><th className="num">Tổng nợ</th>
                {res.buckets.map((b) => <th key={b} className="num">{b}</th>)}<th className="num">Quá hạn</th></tr></thead>
              <tbody>
                {withOwner.slice(0, 300).map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td><td>{r.customerCode}</td><td>{r.customerName}</td><td className="small">{r.saleGroup}</td>
                    <td className="num">{fmtMoney(r.amount)}</td>
                    {r.aging.map((v, i) => <td key={i} className="num">{v ? fmtMoney(v) : '-'}</td>)}
                    <td className="num">{r.overdue ? fmtMoney(r.overdue) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {busy && <div className="ok-box" style={{ marginTop: 10 }}>{busy}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>Đóng</button>
        {res && <button type="button" className="btn primary" disabled={!!busy || !withOwner.length || !entity} onClick={run}>Nhập công nợ {entity || '(chọn pháp nhân)'} – {withOwner.length} khách hàng</button>}
      </div>
    </Modal>
  );
}

// Đọc realtime tài liệu settings/<id>
function useDocSnap(id) {
  const [v, setV] = useState(null);
  useEffect(() => onSnapshot(doc(db, 'debtSettings', id), (s) => setV(s.exists() ? s.data() : null), () => setV(null)), [id]);
  return v;
}
