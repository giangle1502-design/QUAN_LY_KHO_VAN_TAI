import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCollection, useOpCompany } from '../../lib/hooks';
import { refLabel, refValue } from '../../catalogs';
import { EDITABLE_STATUSES, ORDER_STATUS, OPEN_STATUSES, leftKg } from '../../lib/orders';
import { PO_STAGE, PoStageBadge } from '../../lib/poStage';
import { fmtTime } from '../../lib/trips';
import { DRAFT_REQUIRED, createFromDraft, draftMissing, parseCell, saveGridEdits } from '../../lib/orderGrid';
import { autoPoStatus } from '../../lib/muaImport';
import { addChoice, canChoose, defaultsOf, isPrivate } from '../../lib/fields';
import { moneyUnit } from '../../lib/currency';
import { usePref } from '../../lib/prefs';
import { dragHeadProps, orderCols } from '../../lib/colOrder';
import { exportSheets } from '../../lib/excel';
import { fmtNum, today } from '../../lib/utils';
import { whOfCo } from '../../lib/whGroups';
import FieldInput, { ChoiceAdd, displayValue } from '../../components/FieldInput';
import { ColumnPicker, WithAdd } from '../../components/FormTools';
import { SortButton, useTableTools } from '../../components/TableTools';
import Select from '../../components/Select';
import { Modal, RowOpen } from '../../components/ui';

// ============================================================================
// Dạng bảng nhập của danh sách PO (giống sheet MUA trong file MUA 2026.xlsm)
// - Mỗi dòng = 1 dòng hàng của PO; ô thông tin chung của PO (NCC, LC, tờ khai…) sửa ở dòng nào cũng áp cho cả PO.
// - Sửa xong ô là lưu ngay (Enter / Tab / bấm ra ngoài). Giá trị hiện ngay, lưu chạy nền: không có vòng quay chờ.
//   Ô đang lưu có vạch vàng mờ, lưu lỗi thì ô đỏ (rê chuột xem lý do) và giữ giá trị vừa gõ để sửa lại.
// - Nhấp đúp (hoặc Enter / F2) mới sửa ô; mũi tên di chuyển, Delete xóa ô (hỏi lại), Ctrl+C / Ctrl+V chép / dán nhiều ô từ Excel.
// - Dòng trống cuối bảng: gõ (hoặc dán nhiều dòng từ Excel) đủ Công ty, Nhà cung cấp, Mã hàng, Số lượng → tự lập PO
//   khi rời dòng. Cùng Số Ecount / Số CT + công ty + NCC với PO đang mở thì thêm dòng vào PO đó.
// ============================================================================

const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const LINE_FALLBACK = ['warehouse', 'dueDate'];
const RO_TYPES = ['formula', 'image', 'multiref'];
const NUMERIC = ['number', 'currency', 'percent'];
const REF_NO = { key: 'refNo', label: 'Số Ecount / Số CT', type: 'text' };
// Số cont theo dòng PO (nhập từ file MUA / bổ sung số cont), sửa được trên bảng (LE 07/12/2026)
const CONT_NO = { key: 'contNo', label: 'Số cont', type: 'text', builtin: true };
// Thứ tự cột mặc định theo sheet MUA
const MUA_ORDER = ['x:id', 'h:orderKind', 'h:date', 'h:refNo', 'l:contNo', 'h:company', 'h:importKind', 'h:partyCode', 'x:partyName', 'l:item', 'x:itemName', 'l:origin', 'l:qtyKg',
  'l:goodsStatus', 'l:port', '@lineCustom', 'h:currency', 'h:fxRate', 'h:contractDate', 'h:contractNo', 'h:bank', 'h:lcDate', 'h:lcNo', 'h:lcStatus',
  'h:customsDate', 'h:customsNo', 'h:customsLane', 'h:customsStatus', 'h:bookingNo', 'l:dueDate', 'h:bctNote', 'h:paymentDue', 'h:paymentTerm', 'h:incoterm',
  'h:localFee', 'h:localFeeInvoice', 'h:insuranceFee', 'h:insuranceInvoice', 'l:warehouse', 'l:packing', 'x:done', 'x:left', 'x:status',
  'h:sales', 'h:tolerancePct', 'h:note', 'l:note', 'x:qtyT'];
const HIDE_DEFAULT = ['h:sales', 'h:tolerancePct', 'h:note', 'l:note', 'l:packing', 'x:qtyT'];
const keyOf = (oid, no, k) => `${oid}|${no ?? 'h'}|${k}`;
const same = (a, b) => String(a ?? '') === String(b ?? '');

// lineMatch(o, l): ô tìm / tìm kiếm nâng cao theo dòng hàng (vd. Số cont, Mã hàng) → chỉ hiện các dòng khớp
export default function OrderGrid({ type = 'PO', view, allOrders, headSeen, lineSeen, fxLists, canManage, onOpen, onEdit, lineMatch }) {
  const { email, name, salesOnly, role, isAdmin, canDesign, isSale } = useApp();
  const user = useMemo(() => ({ email, name }), [email, name]);
  const [defaultCo] = useOpCompany();
  const suppliers = useCollection('suppliers').rows;
  const items = useCollection('items').rows;
  const names = useMemo(() => {
    const p = new Map(suppliers.map((s) => [s.code, s.name || '']));
    const i = new Map(items.map((s) => [s.code, s.name || '']));
    return { party: (c) => p.get(c) || '', item: (c) => i.get(c) || '' };
  }, [suppliers, items]);

  // ---- Cột ----
  const headFields = useMemo(() => [...headSeen.filter((f) => f.key !== 'refNo'), REF_NO], [headSeen]);
  const lineFields = useMemo(() => (type === 'PO' && !lineSeen.some((f) => f.key === 'contNo') ? [...lineSeen, CONT_NO] : lineSeen), [lineSeen, type]);
  const cols = useMemo(() => {
    const c = [];
    const ro = (f) => RO_TYPES.includes(f.type) || f.system;
    for (const f of headFields) c.push({ key: `h:${f.key}`, level: 'head', f, label: f.label, ro: ro(f), formHidden: f.hidden && !f.grid });
    for (const f of lineFields) if (!['itemName', 'qtyT'].includes(f.key)) c.push({ key: `l:${f.key}`, level: 'line', f, label: f.label, ro: ro(f), formHidden: f.hidden && !f.grid, custom: !f.builtin });
    const calc = (key, label, get, num) => c.push({ key, level: 'calc', label, get, ro: true, num });
    calc('x:id', 'Số PO', (o) => o.id);
    calc('x:partyName', 'Tên NCC', (o) => o.partyName || '');
    calc('x:itemName', 'Tên hàng', (o, l) => l.itemName || '');
    calc('x:qtyT', 'Số lượng (tấn)', (o, l) => fmtNum(n(l.qtyKg) / 1000, 3), true);
    calc('x:done', 'Đã nhận (kg)', (o, l) => fmtNum(n(l.doneKg), 2), true);
    calc('x:left', 'Còn phải nhận (kg)', (o, l) => (OPEN_STATUSES.includes(o.status) ? fmtNum(leftKg(l), 2) : '–'), true);
    calc('x:status', 'Trạng thái', (o) => (o.poStage ? PO_STAGE[o.poStage]?.label : ORDER_STATUS[o.status]?.label || o.status || ''));
    const rank = (col) => {
      const i = MUA_ORDER.indexOf(col.key);
      if (i >= 0) return i;
      if (col.custom) return MUA_ORDER.indexOf('@lineCustom') + 0.5;
      return 1000;
    };
    return c.map((x, i) => ({ ...x, num: x.num || NUMERIC.includes(x.f?.type) || (x.f?.type === 'formula' && x.f?.resultType !== 'text'), locked: x.key === 'x:id', i }))
      .sort((a, b) => rank(a) - rank(b) || a.i - b.i);
  }, [headFields, lineFields]);
  const [hidden, setHidden] = usePref(`orderListHidden:${type}-grid`, null);
  const hiddenKeys = hidden ?? cols.filter((c) => HIDE_DEFAULT.includes(c.key) || c.formHidden).map((c) => c.key);
  const [colOrder, setColOrder] = usePref(`orderListOrder:${type}-grid`, []);
  // Cột Ngày tạo (LE 2026-12-06): bật lại 1 lần cho người đã lưu cấu hình cũ (trước đây mặc định ẩn, nằm cuối bảng)
  const [dateOn, setDateOn] = usePref(`orderListDateOn:${type}-grid`, false);
  useEffect(() => {
    if (dateOn) return;
    if (hidden?.includes('h:date')) setHidden(hidden.filter((k) => k !== 'h:date'));
    if (colOrder?.includes('h:date')) { const o = colOrder.filter((k) => k !== 'h:date'); o.splice(Math.max(0, o.indexOf('x:id') + 1), 0, 'h:date'); setColOrder(o); }
    setDateOn(true);
  }, [dateOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cột Số cont (LE 07/12/2026): người đã lưu thứ tự cột thì chèn 1 lần ngay sau Số Ecount / Số CT
  const [contOn, setContOn] = usePref(`orderListContOn:${type}-grid`, false);
  useEffect(() => {
    if (contOn || type !== 'PO') return;
    if (hidden?.includes('l:contNo')) setHidden(hidden.filter((k) => k !== 'l:contNo'));
    if (colOrder?.length && !colOrder.includes('l:contNo')) { const o = [...colOrder]; o.splice(o.includes('h:refNo') ? o.indexOf('h:refNo') + 1 : 1, 0, 'l:contNo'); setColOrder(o); }
    setContOn(true);
  }, [contOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const ordered = orderCols(cols, colOrder);
  const colKeys = ordered.map((c) => c.key);
  const shown = ordered.filter((c) => c.locked || !hiddenKeys.includes(c.key));

  // ---- Dòng: dòng hàng của các đơn đang lọc + dòng nháp ----
  const [drafts, setDrafts] = useState([]);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const orderById = useMemo(() => new Map(allOrders.map((o) => [o.id, o])), [allOrders]);
  const pinned = useMemo(() => new Set(drafts.map((d) => d.createdId).filter(Boolean)), [drafts]);
  // Thứ tự dòng giữ nguyên khi sửa (vd. sửa ETA không làm dòng nhảy chỗ); chỉ xếp lại khi danh sách đơn đổi (lọc, thêm / bớt đơn)
  const seq = useRef({ ids: '', pos: new Map() });
  const stableView = useMemo(() => {
    const ids = view.map((o) => o.id).slice().sort().join(',');
    if (ids !== seq.current.ids) seq.current = { ids, pos: new Map(view.map((o, i) => [o.id, i])) };
    const pos = seq.current.pos;
    return view.slice().sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  }, [view]);
  const allRows = useMemo(() => {
    const out = [];
    for (const o of stableView) if (!pinned.has(o.id)) for (const l of o.lines || []) if (!lineMatch || lineMatch(o, l)) out.push({ rk: `${o.id}#${l.no}`, o, l });
    for (const d of drafts) {
      const o = d.createdId && orderById.get(d.createdId);
      if (o) for (const l of o.lines || []) out.push({ rk: `${o.id}#${l.no}`, o, l, pin: true });
      else out.push({ rk: `d${d.did}`, d });
    }
    return out;
  }, [stableView, drafts, pinned, orderById, lineMatch]);

  // Đơn đã hoàn tất / đã đóng vẫn nhập được (ghi lịch sử từng thay đổi); chỉ đơn đã hủy là khóa
  const canEditOrder = useCallback((o) => canManage && EDITABLE_STATUSES.includes(o.status) && (!salesOnly || o.sales === email), [canManage, salesOnly, email]);
  const [histOf, setHistOf] = useState(null);
  const cellEditable = useCallback((row, col) => {
    if (col.ro || col.level === 'calc') return false;
    if (row.d) return row.d.st !== 'saving' && !row.d.createdId && !(row.d.oid && col.level === 'head');
    return canEditOrder(row.o);
  }, [canEditOrder]);

  // ---- Lưu ngay: ô hiện giá trị mới tức thì, ghi nền, gom các ô của cùng 1 đơn ----
  const [over, setOver] = useState({}); // key → { v, st: 'saving' | 'ok' | 'err', msg }
  const queue = useRef(new Map()); // oid → { order, edits: Map key → edit }
  const [lastSaved, setLastSaved] = useState('');
  const flush = useCallback(async (oid) => {
    const q = queue.current.get(oid);
    queue.current.delete(oid);
    if (!q) return;
    const edits = [...q.edits.values()];
    const keys = edits.map((e) => keyOf(oid, e.level === 'head' ? null : e.no, e.key));
    try {
      await saveGridEdits(q.order, edits, user);
      setOver((m) => { const x = { ...m }; keys.forEach((k) => { if (x[k]?.st === 'saving') x[k] = { ...x[k], st: 'ok', at: Date.now() }; }); return x; });
      setLastSaved(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (e) {
      const msg = e.code === 'permission-denied' ? 'Không có quyền sửa đơn này.' : e.message;
      setOver((m) => { const x = { ...m }; keys.forEach((k) => { x[k] = { ...(x[k] || {}), st: 'err', msg }; }); return x; });
    }
  }, [user]);
  const enqueue = useCallback((o, edit) => {
    const k = keyOf(o.id, edit.level === 'head' ? null : edit.no, edit.key);
    setOver((m) => ({ ...m, [k]: { v: edit.value, st: 'saving' } }));
    let q = queue.current.get(o.id);
    if (!q) { q = { order: o, edits: new Map() }; queue.current.set(o.id, q); setTimeout(() => flush(o.id), 250); }
    q.edits.set(k, edit);
  }, [flush]);
  // Bỏ dấu "đã lưu" khi dữ liệu thật đã về (hoặc sau 8 giây)
  useEffect(() => {
    setOver((m) => {
      let changed = false;
      const x = { ...m };
      for (const [k, s] of Object.entries(m)) {
        if (s.st !== 'ok') continue;
        const [oid, no, key] = k.split('|');
        const o = orderById.get(oid);
        const l = o && no !== 'h' ? o.lines?.find((y) => String(y.no) === no) : null;
        const real = !o ? undefined : no === 'h' ? o[key] : l?.[key];
        if (same(real, s.v) || Date.now() - s.at > 8000) { delete x[k]; changed = true; }
      }
      return changed ? x : m;
    });
  }, [orderById, lastSaved]);
  useEffect(() => { const t = setInterval(() => setLastSaved((s) => s), 4000); return () => clearInterval(t); }, []);

  // Giá trị thật / đang hiện của 1 ô
  const rawOf = (row, col) => {
    if (col.level === 'calc') return row.d ? '' : col.get(row.o, row.l);
    const k = col.f.key;
    if (row.d) {
      if (row.d.oid && col.level === 'head') return row.d.order?.[k] ?? '';
      return (col.level === 'head' ? row.d.head : row.d.line)[k] ?? '';
    }
    const ov = over[keyOf(row.o.id, col.level === 'head' ? null : row.l.no, k)];
    if (ov) return ov.v;
    return col.level === 'head' ? row.o[k] ?? '' : row.l[k] ?? (LINE_FALLBACK.includes(k) ? row.o[k] ?? '' : '');
  };
  const stateOf = (row, col) => (row.d || col.level === 'calc' ? null : over[keyOf(row.o.id, col.level === 'head' ? null : row.l.no, col.f.key)]);
  const unitOf = (row, col) => (col.f ? moneyUnit(col.f, row.d ? { ...(row.d.order || {}), ...row.d.head } : row.o, fxLists) : 'đ');
  const textOf = (row, col) => {
    const v = rawOf(row, col);
    if (col.level === 'calc') return String(v ?? '');
    return String(displayValue(col.f, v, false, unitOf(row, col)) ?? '');
  };

  // ---- Lọc kiểu Excel (▾ trên tiêu đề) + sắp xếp theo cột, riêng từng người (dòng nháp luôn ở cuối, không lọc) ----
  const toolCols = useMemo(() => shown.map((col) => {
    const t = col.f?.type;
    const date = t === 'date' || t === 'datetime';
    return { key: col.key, label: col.label, num: col.num, date, noFilter: t === 'image', noSort: t === 'image',
      sortVal: (row) => {
        const v = rawOf(row, col);
        if (col.num) { const x = typeof v === 'number' ? v : Number(String(v ?? '').replace(/,/g, '')); return v === '' || v == null || v === '–' || Number.isNaN(x) ? '' : x; }
        if (date) return String(v || '').slice(0, 10);
        return textOf(row, col);
      } };
  }), [shown, over, fxLists, allRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const realRows = useMemo(() => allRows.filter((r) => !r.d && !r.pin), [allRows]);
  const tools = useTableTools(`orders:${type}-grid`, toolCols, realRows);
  const rows = useMemo(() => [...tools.rows, ...allRows.filter((r) => r.d || r.pin)], [tools.rows, allRows]);
  const filteredN = realRows.length - tools.rows.length;

  // ---- Ghi 1 ô ----
  const commit = useCallback((row, col, value) => {
    if (!cellEditable(row, col)) return;
    const f = col.f;
    // Danh sách chọn cho thêm lựa chọn: giá trị mới gõ / dán → tự thêm vào danh sách
    if (value !== '' && value != null && canChoose(f) && !f.fixedChoices && f.form && (f.type === 'select' || f.options?.length)
      && !(f.options || []).some((o) => String(o) === String(value)) && (isAdmin || canDesign || ['kinh_doanh', 'ke_toan'].includes(role))) addChoice(f, value).catch(() => {});
    const badDate = f.type === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(String(value));
    if (badDate && row.d) value = '';
    if (row.d) {
      setDrafts((ds) => ds.map((d) => (d.did !== row.d.did ? d : { ...d, st: 'draft', msg: '', [col.level]: { ...d[col.level], [f.key]: value } })));
      return;
    }
    const cur = rawOf(row, col);
    if (same(cur, value)) return;
    if ((f.required || ['company', 'partyCode', 'item', 'qtyKg'].includes(f.key)) && (value === '' || value == null)) {
      setOver((m) => ({ ...m, [keyOf(row.o.id, col.level === 'head' ? null : row.l.no, f.key)]: { v: cur, st: 'err', msg: `${f.label} là trường bắt buộc, không để trống được.` } }));
      return;
    }
    if (badDate) {
      setOver((m) => ({ ...m, [keyOf(row.o.id, col.level === 'head' ? null : row.l.no, f.key)]: { v: value, st: 'err', msg: `"${value}" không phải ngày (nhập dd/mm/yyyy).` } }));
      return;
    }
    const extra = f.key === 'partyCode' ? { partyName: names.party(value) } : f.key === 'item' ? { itemName: names.item(value) } : undefined;
    enqueue(row.o, { level: col.level, no: row.l?.no, key: f.key, value, label: f.label, extra, secret: isPrivate(f) ? f : null });
    // PO: sửa Số LC / Số tờ khai → Tình trạng LC / tờ khai tự theo (LE 15/12/2026)
    if (type === 'PO' && col.level === 'head' && ['lcNo', 'customsNo'].includes(f.key)) {
      for (const [k, v] of Object.entries(autoPoStatus({ ...row.o, [f.key]: value }))) {
        enqueue(row.o, { level: 'head', key: k, value: v, label: headFields.find((x) => x.key === k)?.label || k });
      }
    }
  }, [cellEditable, enqueue, names, role, isAdmin, canDesign, type, headFields]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Dòng nháp → lập PO khi đủ thông tin và đã rời dòng ----
  const blankDraft = useCallback((o) => {
    const did = Math.random().toString(36).slice(2, 9);
    if (o) return { did, oid: o.id, order: o, head: {}, line: { ...defaultsOf(lineFields), dueDate: '', warehouse: '' }, st: 'draft' };
    const d = defaultsOf(headFields);
    return { did, oid: '', head: { currency: 'VNĐ', orderKind: 'PON', ...d, company: d.company || defaultCo, date: d.date || today(), sales: d.sales || (isSale ? email : '') },
      line: { ...defaultsOf(lineFields) }, st: 'draft' };
  }, [headFields, lineFields, defaultCo, role, email]);
  const chain = useRef(Promise.resolve());
  const madeByRef = useRef(new Map()); // Số CT|công ty|NCC → số PO vừa lập (dán nhiều dòng của 1 chứng từ)
  const createDraft = useCallback((did) => {
    setDrafts((ds) => ds.map((d) => (d.did === did ? { ...d, st: 'saving', msg: '' } : d)));
    chain.current = chain.current.then(async () => {
      const d0 = draftsRef.current.find((x) => x.did === did);
      if (!d0) return;
      let d = d0;
      const ref = String(d.head.refNo || '').trim();
      const gk = `${ref}|${d.head.company}|${d.head.partyCode}`;
      if (!d.oid && ref) {
        const id = madeByRef.current.get(gk) || allOrders.find((o) => o.type === type && OPEN_STATUSES.includes(o.status) && String(o.refNo || '').trim() === ref && o.company === d.head.company && o.partyCode === d.head.partyCode)?.id;
        const o = id && (orderById.get(id) || { id, type, lines: [] });
        if (o) d = { ...d, oid: id, order: o };
      }
      try {
        // Thêm dòng vào PO có sẵn: trường riêng tư (vd. giá mua) nhập lại ở dòng mới sau khi lưu
        const lf = d.oid ? lineFields.filter((f) => !isPrivate(f)) : lineFields;
        const id = await createFromDraft(d, { headFields, lineFields: lf, type, names }, user);
        if (!d.oid && ref) madeByRef.current.set(gk, id);
        setDrafts((ds) => (d.oid ? ds.filter((x) => x.did !== did) : ds.map((x) => (x.did === did ? { ...x, st: 'done', createdId: id } : x))));
        setLastSaved(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      } catch (e) {
        setDrafts((ds) => ds.map((x) => (x.did === did ? { ...x, st: 'err', msg: e.code === 'permission-denied' ? 'Không có quyền lập PO.' : e.message } : x)));
      }
    });
  }, [allOrders, orderById, headFields, lineFields, names, type, user]);

  // ---- Ô đang chọn / đang sửa ----
  const [act, setAct] = useState({ r: 0, c: 0 });
  const [edit, setEdit] = useState(null); // { r, c, init }
  const gridRef = useRef();
  const r0 = Math.min(act.r, Math.max(0, rows.length - 1));
  const c0 = Math.min(act.c, Math.max(0, shown.length - 1));
  const focusGrid = () => gridRef.current?.focus({ preventScroll: true });
  // Rời dòng nháp đủ thông tin → lập PO
  useEffect(() => {
    for (const d of drafts) {
      if (d.st !== 'draft' || draftMissing(d, headFields, lineFields).length) continue;
      if (`d${d.did}` !== rows[r0]?.rk || d.paste) createDraft(d.did);
    }
  }, [r0, drafts]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    gridRef.current?.querySelector(`[data-cell="${r0}:${c0}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [r0, c0]);

  const move = (dr, dc) => setAct({ r: Math.max(0, Math.min(rows.length - 1, r0 + dr)), c: Math.max(0, Math.min(shown.length - 1, c0 + dc)) });
  const startEdit = (r, c, init) => {
    const row = rows[r]; const col = shown[c];
    if (!row || !col || !cellEditable(row, col)) return;
    if (col.f.type === 'checkbox') { commit(row, col, !rawOf(row, col)); return; }
    setEdit({ r, c, init });
  };
  // e = ô vừa sửa (bấm sang ô khác thì ô cũ tự lưu khi đóng, không làm mất ô mới đang mở)
  const done = (e, val, mv) => {
    setEdit((cur) => (cur && cur.r === e.r && cur.c === e.c ? null : cur));
    if (val !== undefined) commit(rows[e.r], shown[e.c], val);
    if (!mv) return;
    if (mv === 'down') move(1, 0); else if (mv === 'right') move(0, 1); else if (mv === 'left') move(0, -1);
    setTimeout(focusGrid, 0);
  };
  // 14/12/2026 (LE): bấm 1 lần chỉ chọn ô; nhấp đúp (hoặc Enter / F2) mới mở ô nhập, tránh bấm nhầm làm mất dữ liệu
  const clickCell = (r, c, ev) => {
    setAct({ r, c });
    const row = rows[r]; const col = shown[c];
    if (ev.detail >= 2 && row && col && cellEditable(row, col)) {
      ev.preventDefault();
      if (col.f.type === 'checkbox') { commit(row, col, !rawOf(row, col)); return; }
      setEdit({ r, c });
      return;
    }
    if (edit && ['ref', 'select'].includes(shown[edit.c]?.f?.type)) setEdit(null);
  };
  const onKey = (e) => {
    if (edit || e.target !== gridRef.current) return;
    const k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); move(1, 0); }
    else if (k === 'ArrowUp') { e.preventDefault(); move(-1, 0); }
    else if (k === 'ArrowRight' || (k === 'Tab' && !e.shiftKey)) { e.preventDefault(); move(0, 1); }
    else if (k === 'ArrowLeft' || (k === 'Tab' && e.shiftKey)) { e.preventDefault(); move(0, -1); }
    else if (k === 'Home') { e.preventDefault(); setAct({ r: e.ctrlKey ? 0 : r0, c: 0 }); }
    else if (k === 'End') { e.preventDefault(); setAct({ r: e.ctrlKey ? rows.length - 1 : r0, c: shown.length - 1 }); }
    else if (k === 'Enter' || k === 'F2') { e.preventDefault(); startEdit(r0, c0); }
    else if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault(); const row = rows[r0]; const col = shown[c0];
      if (row && col && cellEditable(row, col) && String(rawOf(row, col) ?? '') !== '' && window.confirm(`Xóa nội dung ô "${col.label || col.f.label}"?`)) commit(row, col, col.f.type === 'checkbox' ? false : '');
    }
  };
  const onCopy = (e) => {
    if (edit || !rows[r0] || !shown[c0]) return;
    e.preventDefault();
    const row = rows[r0]; const col = shown[c0];
    const v = rawOf(row, col);
    e.clipboardData.setData('text/plain', col.level !== 'calc' && ['date', 'number', 'currency', 'percent', 'ref', 'select'].includes(col.f.type) ? String(v ?? '') : textOf(row, col));
  };
  // Dán khối ô từ Excel: thừa dòng thì tự thêm dòng nháp (lập PO mới)
  const onPaste = (e) => {
    if (edit) return;
    const txt = e.clipboardData.getData('text/plain');
    if (!txt) return;
    e.preventDefault();
    pasteAt(txt, r0, c0);
  };
  const pasteAt = (txt, r0, c0) => {
    const grid = txt.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((line) => line.split('\t'));
    const need = r0 + grid.length - rows.length;
    let list = rows;
    if (need > 0) {
      if (!canManage) return;
      const add = Array.from({ length: need }, () => ({ ...blankDraft(), paste: true }));
      list = [...rows, ...add.map((d) => ({ rk: `d${d.did}`, d }))];
      setDrafts((ds) => [...ds, ...add]);
    }
    const draftPatch = new Map();
    grid.forEach((cells, i) => cells.forEach((t, j) => {
      const row = list[r0 + i]; const col = shown[c0 + j];
      if (!row || !col || col.ro || col.level === 'calc') return;
      if (row.d) {
        if (row.d.oid && col.level === 'head') return;
        const p = draftPatch.get(row.d.did) || { head: {}, line: {} };
        p[col.level][col.f.key] = parseCell(col.f, t);
        draftPatch.set(row.d.did, p);
      } else commit(row, col, parseCell(col.f, t));
    }));
    if (draftPatch.size) setDrafts((ds) => ds.map((d) => { const p = draftPatch.get(d.did); return p ? { ...d, paste: true, st: 'draft', head: { ...d.head, ...p.head }, line: { ...d.line, ...p.line } } : d; }));
  };

  const saving = Object.values(over).filter((s) => s.st === 'saving').length + drafts.filter((d) => d.st === 'saving').length;
  const errs = Object.entries(over).filter(([, s]) => s.st === 'err');
  const clearErrs = () => setOver((m) => Object.fromEntries(Object.entries(m).filter(([, s]) => s.st !== 'err')));
  const exportExcel = () => exportSheets(`${type}_bang_${today()}`, {
    [type]: rows.filter((r) => !r.d).map((row) => Object.fromEntries(shown.map((col) => {
      const v = rawOf(row, col);
      return [col.label, col.level === 'calc' ? (col.num ? n(String(v).replace(/,/g, '')) : v) : displayValue(col.f, v, true)];
    }))),
  });

  return (
    <div className="og">
      <div className="og-bar">
        <span className="small">
          {saving ? <span className="og-saving">● Đang lưu {saving} ô…</span> : lastSaved ? <span className="og-ok">✓ Đã lưu lúc {lastSaved}</span> : 'Nhấp đúp vào ô (hoặc chọn ô rồi Enter / F2) để sửa; Enter / Tab / bấm ra ngoài là lưu ngay. Dán (Ctrl+V) được nhiều ô từ Excel.'}
          {errs.length > 0 && <> · <b className="req">{errs.length} ô lưu lỗi</b> (ô đỏ, rê chuột xem lý do) <button type="button" className="btn sm ghost" onClick={clearErrs}>Bỏ các thay đổi lỗi</button></>}
        </span>
        <div className="actions" style={{ marginLeft: 'auto' }}>
          <SortButton cols={toolCols} sorts={tools.sorts} setSorts={tools.setSorts} />
          {tools.filtered && <button type="button" className="btn sm ghost" onClick={() => tools.setColFilters({})}>✕ Bỏ lọc cột ({filteredN} dòng đang ẩn)</button>}
          <ColumnPicker cols={ordered.map((c) => ({ key: c.key, label: c.level === 'calc' ? `${c.label} (tự tính)` : c.label, locked: c.locked }))} hidden={hiddenKeys} setHidden={setHidden} order={colOrder} setOrder={setColOrder} />
          <button type="button" className="btn" onClick={exportExcel}>⬇ Excel (bảng)</button>
          {canManage && <button type="button" className="btn primary" onClick={() => { setDrafts((ds) => [...ds, blankDraft()]); setAct({ r: rows.length, c: 1 }); setTimeout(focusGrid, 0); }}>＋ Dòng PO mới</button>}
        </div>
      </div>
      {tools.popup}
      <div className="table-wrap og-wrap" ref={gridRef} tabIndex={0} onKeyDown={onKey} onCopy={onCopy} onPaste={onPaste}>
        <table className="og-table">
          <thead><tr>
            <th className="row-act og-sticky0"></th>
            {shown.map((c) => <th key={c.key} className={(c.num ? 'num ' : '') + 'col-drag' + (c.key === 'x:id' ? ' og-sticky1' : '') + (c.ro ? ' og-ro' : '')} {...dragHeadProps(c.key, colKeys, setColOrder)} {...tools.headProps(toolCols.find((x) => x.key === c.key) || c)}
              title={`${c.ro ? 'Tự tính / chỉ xem' : c.level === 'head' ? 'Thông tin chung của PO: sửa ở dòng nào cũng áp cho mọi dòng của PO' : 'Thông tin của dòng hàng'}. Kéo thả tiêu đề để đổi chỗ cột; bấm để sắp xếp; ▾ để lọc.`}>{c.label}{c.level === 'head' && !c.ro ? <span className="og-tag">PO</span> : null}{tools.headMark(toolCols.find((x) => x.key === c.key) || c)}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((row, r) => (
              <GridRow key={row.rk} row={row} r={r} shown={shown} act={r === r0 ? c0 : -1} edit={edit && edit.r === r ? edit : null}
                rawOf={rawOf} textOf={textOf} stateOf={stateOf} unitOf={unitOf} cellEditable={cellEditable}
                firstOfOrder={!row.d && (r === 0 || rows[r - 1].o?.id !== row.o.id)}
                missing={row.d ? draftMissing(row.d, headFields, lineFields) : null}
                onPick={(c, ev) => clickCell(r, c, ev)} onDone={done}
                onBlockPaste={(txt) => { const e = edit; setEdit(null); setAct({ r: e.r, c: e.c }); pasteAt(txt, e.r, e.c); setTimeout(focusGrid, 0); }}
                onHistory={() => setHistOf(row.o.id)}
                onOpen={() => row.o && onOpen(row.o.id)} onEdit={() => row.o && onEdit(row.o)}
                canEditOrder={row.o ? canEditOrder(row.o) : false}
                onAddLine={() => { setDrafts((ds) => [...ds, blankDraft(row.o)]); setAct({ r: rows.length, c: shown.findIndex((c) => c.key === 'l:item') }); setTimeout(focusGrid, 0); }}
                onDropDraft={() => setDrafts((ds) => ds.filter((d) => d.did !== row.d.did))}
                onRetry={() => createDraft(row.d.did)} />
            ))}
            {!rows.length && filteredN > 0 && <tr><td colSpan={shown.length + 1} className="small" style={{ padding: 16 }}>Không có dòng nào khớp điều kiện lọc của cột.</td></tr>}
            {!rows.length && !filteredN && <tr><td colSpan={shown.length + 1} className="small" style={{ padding: 16 }}>Chưa có dòng nào. Bấm <b>＋ Dòng PO mới</b> hoặc chọn ô đầu bảng rồi dán (Ctrl+V) các dòng từ sheet MUA.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="small" style={{ marginTop: 6 }}>Cột có nhãn <span className="og-tag">PO</span> là thông tin chung của cả PO (sửa ở 1 dòng là đổi ở mọi dòng cùng PO). Dòng mới tự lập PO khi đủ <b>Công ty, Nhà cung cấp, Mã hàng, Số lượng</b> và bạn chuyển sang dòng khác; trùng <b>Số Ecount / Số CT</b> + công ty + NCC với PO đang mở thì thêm thành dòng của PO đó. PO đã hoàn tất / đã đóng vẫn sửa được (PO đã hủy thì không); mọi thay đổi được ghi lại, bấm 🕘 ở đầu dòng PO để xem ai sửa, lúc nào, giá trị cũ → mới.</p>
      {histOf && orderById.get(histOf) && <HistoryModal o={orderById.get(histOf)} onClose={() => setHistOf(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
const GridRow = memo(function GridRow({ row, r, shown, act, edit, rawOf, textOf, stateOf, unitOf, cellEditable, firstOfOrder, missing, onPick, onDone, onBlockPaste, onHistory, onOpen, onEdit, canEditOrder, onAddLine, onDropDraft, onRetry }) {
  const d = row.d;
  return (
    <tr className={(d ? 'og-draft' : '') + (firstOfOrder ? ' og-first' : '') + (row.pin ? ' og-pin' : '')} style={row.o && ['closed', 'cancelled'].includes(row.o.status) ? { opacity: 0.6 } : undefined}>
      <td className="row-act og-sticky0">
        {d ? (
          <>
            {d.st === 'saving' ? <span className="small og-saving">đang lập…</span> : <button type="button" className="btn sm ghost" title="Bỏ dòng nháp" onClick={onDropDraft}>✕</button>}
            {d.st === 'err' && <button type="button" className="btn sm" title={d.msg} onClick={onRetry}>↻ Thử lại</button>}
          </>
        ) : (
          <>
            {firstOfOrder && <RowOpen edit={false} onClick={onOpen} />}
            {firstOfOrder && row.o.status !== 'cancelled' && onEdit && <RowOpen onClick={onEdit} title="Mở form sửa PO" />}
            {firstOfOrder && <button type="button" className="btn sm ghost" title="Lịch sử sửa của PO (ai sửa, lúc nào, giá trị cũ → mới)" onClick={onHistory}>🕘</button>}
            {firstOfOrder && canEditOrder && OPEN_STATUSES.includes(row.o.status) && <button type="button" className="btn sm ghost" title="Thêm dòng hàng cho PO này" onClick={onAddLine}>＋</button>}
          </>
        )}
      </td>
      {shown.map((col, c) => {
        const isAct = act === c;
        const st = stateOf(row, col);
        const ed = cellEditable(row, col);
        if (edit && edit.c === c) {
          return <td key={col.key} className={'og-cell og-editing' + (col.num ? ' num' : '')} data-cell={`${r}:${c}`}>
            <CellEditor col={col} value={rawOf(row, col)} company={col.f.ref === 'warehouses' ? rawOf(row, { level: 'head', f: { key: 'company' } }) : ''} init={edit.init} unit={unitOf(row, col)} onDone={(v, mv) => onDone(edit, v, mv)} onBlockPaste={onBlockPaste} /></td>;
        }
        let text = textOf(row, col);
        if (d && col.key === 'x:id') text = d.oid ? `→ ${d.oid}` : d.st === 'err' ? '⚠ chưa lập được' : missing?.length ? '(PO mới)' : '(PO mới · đủ)';
        const title = st?.st === 'err' ? `Chưa lưu: ${st.msg}` : d && col.key === 'x:id' ? (d.st === 'err' ? d.msg : missing?.length ? `Còn thiếu: ${missing.join(', ')}` : 'Đủ thông tin: chuyển sang dòng khác để lập PO') : text;
        return (
          <td key={col.key} data-cell={`${r}:${c}`} title={title}
            className={'og-cell' + (col.num ? ' num' : '') + (isAct ? ' og-act' : '') + (ed ? '' : ' og-ro') + (st ? ` og-${st.st}` : '') + (col.key === 'x:id' ? ' og-sticky1 mono' : '')
              + (d && col.f && (DRAFT_REQUIRED.includes(col.f.key) || col.f.required) && (rawOf(row, col) === '' || rawOf(row, col) == null) && !(d.oid && col.level === 'head') ? ' og-need' : '')}
            onMouseDown={(e) => { if (e.button === 0) onPick(c, e); }}>
            {col.f?.type === 'checkbox' ? (rawOf(row, col) ? '✓' : '') : col.key === 'x:status' && row.o?.poStage ? <PoStageBadge stage={row.o.poStage} /> : text}
          </td>
        );
      })}
    </tr>
  );
});

// Ô đang sửa: chữ / số / ngày gõ thẳng; danh sách chọn và mã danh mục mở bảng tìm (+ thêm nhanh)
function CellEditor({ col, value, company, init, unit, onDone, onBlockPaste }) {
  const f = col.f;
  const fin = useRef(false);
  const box = useRef(null);
  const done0 = useRef(onDone);
  // Bấm sang ô khác (ô này đóng mà chưa Enter / Tab): vẫn lưu giá trị đang gõ
  const typed = useRef(null);
  useEffect(() => () => { if (!fin.current && typed.current != null) { fin.current = true; done0.current(parseCell(f, typed.current), null); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const end = (v, mv) => { if (fin.current) return; fin.current = true; onDone(v, mv); };
  if (f.type === 'ref') return <RefEditor f={f} value={value} company={company} onDone={end} />;
  if (f.type === 'select' || f.options?.length) {
    return (
      <div onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); end(undefined); } }}>
        {!f.fixedChoices && canChoose(f) && f.form ? (
          // Danh sách cho thêm lựa chọn (Hãng tàu, Cảng…): gõ giá trị mới rồi Enter là lưu + thêm vào danh sách
          // Nút "+" luôn hiện cạnh ô (quy tắc: mọi danh sách chọn có nút thêm mới)
          <ChoiceAdd field={f} value={value} onAdded={(v) => end(parseCell(f, v), null)}>
            <Select autoOpen value={value ?? ''} allowNew={(t) => end(parseCell(f, t), null)} onChange={(e) => end(parseCell(f, e.target.value), null)}>
              <option value="">-- Trống --</option>
              {(f.options || []).map((o) => <option key={o} value={o}>{f.labels?.[o] || o}</option>)}
            </Select>
          </ChoiceAdd>
        ) : <FieldInput field={f} value={value} autoOpen unit={unit} onChange={(v) => end(v, null)} />}
      </div>
    );
  }
  const date = f.type === 'date';
  const start = init != null && !date ? init : value === '' || value == null ? '' : String(value);
  const read = (el) => parseCell(f, el.value);
  return (
    <input ref={box} autoFocus className="og-input" type={date ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text'} inputMode={NUMERIC.includes(f.type) ? 'decimal' : undefined}
      defaultValue={start} onChange={(e) => { typed.current = e.target.value; }}
      onFocus={(e) => { if (init == null && !date) e.target.select(); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); end(read(e.target), 'down'); }
        else if (e.key === 'Tab') { e.preventDefault(); end(read(e.target), e.shiftKey ? 'left' : 'right'); }
        else if (e.key === 'Escape') { e.preventDefault(); end(undefined); }
      }}
      onBlur={(e) => end(read(e.target), null)}
      // Dán khối nhiều ô từ Excel khi đang ở ô nhập: dán ra cả bảng từ ô này
      onPaste={(e) => { const t = e.clipboardData.getData('text/plain'); if (/[\t\n]/.test(t.replace(/\r?\n$/, ''))) { e.preventDefault(); fin.current = true; onBlockPaste(t); } }} />
  );
}

function RefEditor({ f, value, company, onDone }) {
  const { inMyWarehouses } = useApp();
  const rows = useCollection(f.ref).rows;
  // Kho: chỉ kho thuộc pháp nhân (công ty) của dòng PO
  const opts = useMemo(() => rows.filter((r) => r.active !== false && (f.ref !== 'warehouses' || (inMyWarehouses(r.code) && whOfCo(r.code, company))))
    .map((r) => ({ v: refValue(f.ref, r), l: refLabel(r) })).sort((a, b) => String(a.v).localeCompare(String(b.v))), [rows, f.ref, inMyWarehouses, company]);
  return (
    <div onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onDone(undefined); } }}>
      <WithAdd cat={f.ref} value={value} preset={f.ref === 'warehouses' && company ? { company } : undefined} onAdded={(id, rec) => onDone(rec ? refValue(f.ref, rec) || id : id, null)}>
        <Select autoOpen value={value || ''} onChange={(e) => onDone(e.target.value, null)}>
          <option value="">-- Trống --</option>
          {opts.map((o) => <option key={o.v} value={o.v}>{o.l || o.v}</option>)}
          {value && !opts.some((o) => o.v === value) && <option value={value}>{value} (không có trong danh mục)</option>}
        </Select>
      </WithAdd>
    </div>
  );
}

// Lịch sử sửa của 1 PO: mới nhất trên cùng, mỗi lần sửa liệt kê giá trị cũ → mới
function HistoryModal({ o, onClose }) {
  const list = [...(o.history || [])].reverse();
  return (
    <Modal title={`🕘 Lịch sử ${o.id}`} onClose={onClose} wide>
      {!list.length ? <p className="small">Chưa có lịch sử.</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Thời gian</th><th>Người sửa</th><th>Nội dung</th></tr></thead>
          <tbody>{list.map((h, i) => (
            <tr key={i}><td className="nowrap">{fmtTime(h.at)}</td><td className="small">{h.byName || h.by}</td>
              <td>{h.action}{h.changes?.length ? <ul className="small" style={{ margin: '2px 0 0', paddingLeft: 18 }}>{h.changes.map((c, j) => <li key={j}>{c}</li>)}</ul> : null}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}
