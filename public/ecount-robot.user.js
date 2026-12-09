// ==UserScript==
// @name         Robot kho: đơn bán Ecount → SO (kho Đức Hòa)
// @namespace    quan-ly-kho-van-tai
// @version      1.4
// @description  Đọc Danh sách bán hàng Ecount mỗi vài phút, gửi phiếu Kho xuất PLA / VAP - KHO ĐỨC HÒA 1 về hệ thống kho để tự tạo SO
// @match        https://*.ecount.com/ec5*/view/erp*
// @noframes
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      identitytoolkit.googleapis.com
// @connect      securetoken.googleapis.com
// @connect      firestore.googleapis.com
// ==/UserScript==

/* Script này CHỈ ĐỌC màn hình Ecount (không bấm Lưu / Xóa / Xác nhận). Việc duy nhất nó bấm trên Ecount là
   "Tìm kiếm(F3)" rồi "Tìm kiếm(F8)" để tải lại danh sách. Mỗi phiếu bán gửi 1 lần, khóa = Ngày-Số của Ecount.
   Cấu hình dưới đây được app điền sẵn khi bấm "Chép script" ở trang 🤖 Đơn bán từ Ecount. */
(function () {
  'use strict';
  const API_KEY = '__API_KEY__';
  const PROJECT = '__PROJECT_ID__';
  const TOKEN = '__TOKEN__';
  const EVERY_MIN = 5; // phút giữa 2 lần đọc
  const LIST_PRG = 'E040206'; // mã chương trình "Danh sách bán hàng" trên Ecount
  const WH_OK = /^(PLA|VAP)\s*-\s*KHO\s*DUC\s*HOA\s*1$/; // kho xuất cần lấy (đã bỏ dấu)

  const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
  const get = (k, d) => GM_getValue(k, d);
  const set = (k, v) => GM_setValue(k, v);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const unaccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const key = (s) => unaccent(clean(s)).toUpperCase();

  // ---------- HTTP ----------
  // Ecount nạp Prototype.js: Array.prototype.toJSON khiến JSON.stringify biến mảng thành chuỗi "[...]"
  // → Firestore báo 400 "Invalid value at ...array_value.values". Tạm gỡ toJSON khi stringify.
  function toJson(o) {
    const saved = [];
    for (const P of [Array.prototype, String.prototype, Number.prototype, Boolean.prototype, Object.prototype]) {
      if (Object.prototype.hasOwnProperty.call(P, 'toJSON')) { saved.push([P, P.toJSON]); delete P.toJSON; }
    }
    try { return JSON.stringify(o); } finally { for (const [P, f] of saved) P.toJSON = f; }
  }
  // "1,050" / "71,175.5" → số (Ecount VN dùng dấu phẩy ngăn nghìn)
  const toNum = (v) => { const n = Number(clean(v).replace(/[\s,]/g, '')); return Number.isFinite(n) && clean(v) !== '' ? n : clean(v); };

  function http(method, url, body, headers = {}) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method, url, data: body == null ? undefined : toJson(body), headers: { 'Content-Type': 'application/json', ...headers }, timeout: 30000,
        onload: (r) => { let j = null; try { j = JSON.parse(r.responseText || 'null'); } catch (e) { /* bỏ qua */ } resolve({ status: r.status, json: j }); },
        onerror: () => reject(new Error('Lỗi mạng')), ontimeout: () => reject(new Error('Hết thời gian chờ')),
      });
    });
  }

  // ---------- Đăng nhập ẩn danh Firebase ----------
  async function idToken() {
    let a = get('auth', null);
    if (a && a.exp > Date.now() + 60000) return a;
    if (a && a.refresh) {
      const r = await http('POST', `https://securetoken.googleapis.com/v1/token?key=${API_KEY}`, { grant_type: 'refresh_token', refresh_token: a.refresh });
      if (r.status === 200) {
        a = { uid: r.json.user_id, id: r.json.id_token, refresh: r.json.refresh_token, exp: Date.now() + Number(r.json.expires_in) * 1000 };
        set('auth', a); return a;
      }
    }
    const r = await http('POST', `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`, { returnSecureToken: true });
    if (r.status !== 200) throw new Error('Không đăng nhập ẩn danh được (bật Anonymous trong Firebase Authentication)');
    a = { uid: r.json.localId, id: r.json.idToken, refresh: r.json.refreshToken, exp: Date.now() + Number(r.json.expiresIn) * 1000 };
    set('auth', a); return a;
  }

  // ---------- Firestore REST ----------
  const fv = (v) => {
    if (v == null) return { nullValue: null };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(fv) } };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fv(x)])) } };
    return { stringValue: String(v) };
  };
  const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fv(v)]));

  async function session(a, info) {
    const r = await http('PATCH', `${FS}/robotSessions/${a.uid}`, { fields: fields({ token: TOKEN, at: new Date().toISOString(), info }) }, { Authorization: `Bearer ${a.id}` });
    if (r.status !== 200) throw new Error(r.status === 403 ? 'Mã robot sai hoặc đã đổi: chép lại script mới trong app' : `Lỗi ghi phiên robot (${r.status})`);
  }
  // 'sent' | 'exists' | lỗi
  async function createSale(a, rec) {
    const r = await http('POST', `${FS}/ecountSales?documentId=${encodeURIComponent(rec.id)}`, { fields: fields(rec) }, { Authorization: `Bearer ${a.id}` });
    if (r.status === 200) return 'sent';
    if (r.status === 409) return 'exists';
    throw new Error(`Gửi ${rec.id} lỗi ${r.status}: ${r.json?.error?.message || ''}`);
  }

  // Phiếu đã gửi bị sửa trên Ecount (mã hàng, số lượng, lot, kho, đơn vị vận tải, số xe, tài xế…): gửi bản mới vào 'pending', máy quản trị xử lý
  // 1.4: dấu vân tay có thêm vận tải, lưu ở 'fp2' (phiếu chỉ có dấu cũ: ghi dấu mới, không coi là thay đổi)
  const fpOf = (rec) => JSON.stringify([rec.lines, rec.whName, rec.companyCode, rec.custCode, rec.soNo, rec.slipNo, rec.carrier, rec.plate, rec.driver]);
  async function sendChange(a, rec) {
    const pending = { lines: rec.lines, whName: rec.whName, companyCode: rec.companyCode, companyName: rec.companyName, custCode: rec.custCode,
      custName: rec.custName, soNo: rec.soNo, slipNo: rec.slipNo, carrier: rec.carrier, plate: rec.plate, driver: rec.driver, at: new Date().toISOString() };
    const mask = ['pending', 'pendingState', 'changedAt'].map((f) => `updateMask.fieldPaths=${f}`).join('&');
    const r = await http('PATCH', `${FS}/ecountSales/${encodeURIComponent(rec.id)}?${mask}&currentDocument.exists=true`,
      { fields: fields({ pending, pendingState: 'new', changedAt: pending.at }) }, { Authorization: `Bearer ${a.id}` });
    if (r.status === 200) return true;
    throw new Error(`Gửi thay đổi ${rec.id} lỗi ${r.status}: ${r.json?.error?.message || ''}`);
  }

  // ---------- Đọc lưới Danh sách bán hàng ----------
  // Mở từ menu Kiểm kê I thì prgId=E040206; mở từ lối tắt / menu khác Ecount có thể ghi prgId khác (vd. C000030) → nhận theo tiêu đề trang
  const onList = () => location.hash.includes(`prgId=${LIST_PRG}`)
    || [...document.querySelectorAll('.wrapper-title')].some((e) => e.offsetParent !== null && /^Danh s[aá]ch b[aá]n h[aà]ng$/i.test(clean(e.innerText)));
  function readGrid() {
    const table = [...document.querySelectorAll('table.table-list')].find((t) => t.querySelector('tbody tr') && t.offsetParent !== null);
    if (!table) return null;
    const heads = [...table.querySelectorAll('thead th')].map((th) => key(th.innerText));
    const col = (re, nth = 0) => { const hits = heads.map((h, i) => (re.test(h) ? i : -1)).filter((i) => i >= 0); return hits[nth] ?? -1; };
    const C = {
      status: col(/^HIEN TRANG$/), date: col(/^NGAY-SO$/), company: col(/^TEN CONG TY$/), slip: col(/^SO PHIEU GIAO HANG$/),
      wh: col(/^KHO XUAT$/), wh2: col(/^KHO XUAT$/, 1), custCode: col(/^MA KHACH HANG/), custName: col(/^KHACH HANG.*TEN$/),
      itemCode: col(/^MA MAT HANG/), itemName: col(/^TEN MAT HANG/), soNo: col(/^SO SO$/), qty: col(/^(TONG )?SO LUONG$/),
      unit: col(/^DON VI( TINH)?$/), lot: col(/BATCH|LOT/), carrier: col(/^DON VI VAN TAI/), plate: col(/^SO XE$/), driver: col(/^TEN TAI XE$/),
    };
    if (C.date < 0 || C.wh < 0) return { error: 'Không thấy cột Ngày-Số / Kho xuất trên lưới', rows: [] };
    const rows = [...table.querySelectorAll('tbody tr')].map((tr) => {
      const cells = [...tr.children].map((td) => clean(td.innerText));
      const v = (i) => (i >= 0 ? cells[i] || '' : '');
      return { status: v(C.status), date: v(C.date), company: v(C.company), slip: v(C.slip), wh: v(C.wh) || v(C.wh2), custCode: v(C.custCode), custName: v(C.custName),
        itemCode: v(C.itemCode), itemName: v(C.itemName), soNo: v(C.soNo), qty: v(C.qty), unit: v(C.unit), lot: v(C.lot), carrier: v(C.carrier), plate: v(C.plate), driver: v(C.driver) };
    });
    return { rows, hasItemCode: C.itemCode >= 0 };
  }

  // "08/12/2026 -5" → { ioDate: '2026-12-08', ioNo: '5' }
  function parseDateNo(s) {
    const m = clean(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*([0-9A-Za-z]+)/);
    if (!m) return null;
    return { ioDate: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, ioNo: m[4] };
  }

  function toRecord(r, uid) {
    const dn = parseDateNo(r.date);
    const whK = key(r.wh);
    if (!dn || !WH_OK.test(whK)) return null;
    const id = `EC${dn.ioDate.replace(/-/g, '')}-${dn.ioNo}`;
    return {
      id, status: 'new', source: 'ecount-robot', ioDate: dn.ioDate, ioNo: dn.ioNo, soNo: r.soNo, slipNo: r.slip,
      companyCode: whK.slice(0, 3), companyName: r.company, whCode: '', whName: r.wh, custCode: r.custCode, custName: r.custName,
      carrier: r.carrier, carrierName: '', plate: r.plate, driver: r.driver, ecountStatus: r.status,
      lines: [{ item: r.itemCode, itemName: r.itemName, qty: toNum(r.qty), unit: r.unit || 'KG', lot: r.lot }],
      at: new Date().toISOString(), robot: uid,
    };
  }

  // Bấm Tìm kiếm(F3) → Tìm kiếm(F8) để Ecount tải lại trang 1 (mới nhất trước)
  async function reloadList() {
    const before = document.querySelector('table.table-list tbody tr');
    let f8 = document.getElementById('header_search');
    if (!f8 || f8.offsetParent === null) {
      const f3 = [...document.querySelectorAll('button')].find((b) => /T[iì]m ki[eế]m\s*\(F3\)/.test(b.innerText) && b.offsetParent !== null);
      if (!f3) return false;
      f3.click(); await sleep(1500);
      f8 = document.getElementById('header_search');
    }
    if (!f8 || f8.offsetParent === null) return false;
    f8.click();
    for (let i = 0; i < 20; i += 1) { await sleep(500); const now = document.querySelector('table.table-list tbody tr'); if (now && now !== before) break; }
    await sleep(800);
    return true;
  }

  // ---------- Một lần chạy ----------
  let running = false;
  async function runOnce(manual) {
    if (running) return;
    if (!onList()) { show('Mở Kiểm kê I → Bán hàng → Danh sách bán hàng để robot làm việc', 'warn'); return; }
    if (!TOKEN || TOKEN.startsWith('__')) { show('Script chưa có mã robot: chép lại script từ app', 'bad'); return; }
    running = true;
    let a = null; const info = { agent: `${navigator.platform} · ${location.host}`, seen: 0, sent: 0, error: '' };
    try {
      show('Đang đọc danh sách…');
      await reloadList();
      const g = readGrid();
      if (!g) throw new Error('Không thấy bảng Danh sách bán hàng');
      if (g.error) throw new Error(g.error);
      a = await idToken();
      await session(a, info);
      // Lần chạy đầu: chỉ lấy phiếu từ hôm nay trở đi (phiếu cũ đã lập SO tay)
      let since = get('since', '');
      if (!since) { since = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10); set('since', since); }
      const sent = new Set(get('sent', []));
      const fps = get('fp2', {});
      const recs = g.rows.map((r) => toRecord(r, a.uid)).filter(Boolean).filter((r) => r.ioDate >= since);
      info.seen = recs.length; info.changed = 0;
      for (const rec of recs) {
        const fp = fpOf(rec);
        if (sent.has(rec.id)) {
          // Bản cũ (trước 1.2) chưa có dấu vân tay: ghi lại, không coi là thay đổi
          if (fps[rec.id] && fps[rec.id] !== fp) { await sendChange(a, rec); info.changed += 1; }
          fps[rec.id] = fp;
          continue;
        }
        const res = await createSale(a, rec);
        if (res === 'sent') info.sent += 1;
        sent.add(rec.id); fps[rec.id] = fp;
      }
      const keep = [...sent].slice(-500);
      set('sent', keep);
      set('fp2', Object.fromEntries(keep.filter((id) => fps[id]).map((id) => [id, fps[id]])));
      if (!g.hasItemCode) info.error = 'Lưới chưa có cột Mã mặt hàng (đang khớp theo tên hàng)';
      await session(a, info);
      set('last', { at: Date.now(), seen: info.seen, sent: info.sent });
      show(`Đã đọc ${info.seen} phiếu kho Đức Hòa, gửi mới ${info.sent}${info.changed ? `, báo sửa ${info.changed}` : ''}`, info.error ? 'warn' : 'ok');
    } catch (e) {
      info.error = e.message;
      show(`Lỗi: ${e.message}`, 'bad');
      try { if (a) await session(a, info); } catch (e2) { /* bỏ qua */ }
    } finally { running = false; }
  }

  // ---------- Ô trạng thái góc dưới phải ----------
  let box = null;
  function show(text, tone) {
    if (!box) {
      box = document.createElement('div');
      box.style.cssText = 'position:fixed;right:12px;bottom:56px;z-index:99999;background:#fff;border:1px solid #888;border-radius:6px;padding:6px 10px;font:12px sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.2);max-width:320px';
      document.body.appendChild(box);
    }
    const on = get('on', true);
    const last = get('last', null);
    box.innerHTML = '';
    const b = document.createElement('b'); b.textContent = `🤖 Robot kho ${on ? '(đang bật)' : '(đang tắt)'}`; box.appendChild(b);
    const p = document.createElement('div'); p.textContent = text || ''; p.style.color = tone === 'bad' ? '#c00' : tone === 'warn' ? '#a60' : tone === 'ok' ? '#070' : '#333'; box.appendChild(p);
    if (last) { const l = document.createElement('div'); l.style.color = '#666'; l.textContent = `Lần cuối: ${new Date(last.at).toLocaleTimeString('vi-VN')}`; box.appendChild(l); }
    const btn = (t, fn) => { const x = document.createElement('button'); x.textContent = t; x.style.cssText = 'margin:4px 4px 0 0;font-size:11px'; x.onclick = fn; box.appendChild(x); };
    btn('Chạy ngay', () => runOnce(true));
    btn(on ? 'Tắt' : 'Bật', () => { set('on', !on); show(on ? 'Đã tắt' : 'Đã bật'); });
  }

  GM_registerMenuCommand('Chạy robot ngay', () => runOnce(true));
  GM_registerMenuCommand('Quên danh sách phiếu đã gửi', () => { set('sent', []); show('Đã xóa bộ nhớ phiếu đã gửi'); });

  show('Đang chờ…');
  setTimeout(() => { if (get('on', true)) runOnce(false); }, 15000);
  setInterval(() => { if (get('on', true)) runOnce(false); }, EVERY_MIN * 60000);
})();
