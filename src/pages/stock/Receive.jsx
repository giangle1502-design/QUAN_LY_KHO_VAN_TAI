import { locsOfWh, printsLabels, siblingsOf } from '../../lib/whGroups';
import { statusChoices } from '../../catalogs';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { useCollection, useStock, useStockMulti } from '../../lib/hooks';
import { IN_SOURCES } from '../../lib/orders';
import { confirmIn, estPallets } from '../../lib/stock';
import { fmtDate, fmtNum } from '../../lib/utils';
import { CloseButton, Empty, ErrorBox, useDirty } from '../../components/ui';
import { InLine, OverCapConfirm, newLine, splitLineAt, usedByOthers } from './MovementForm';
import { OVER_CAP_CONFIRM, OVER_CAP_MSG, capacityCheck, chooseLocationAt, hasCapacity, withStockOccupancy } from '../../lib/capacity';
import PalletChoice from '../../components/PalletChoice';
import { ExtraView } from '../../components/ExtraFields';
import { PRINTED_KEY, clearLabelState, draftPids, labelSig, readLabelDraft, readLabelsPrinted, saveLabelDraft } from '../../lib/labelDraft';
import { fmtTime } from '../../lib/trips';
import { cleanPallets, packingMode, palletError, palletLater, palletManaged } from '../../lib/pallets';
import LotListImport from '../../components/LotListImport';
import { lotRequired } from '../../lib/lots';

// Nhận hàng: quản trị lập và in phiếu nhập trước; thủ kho nhận hàng ngoài hiện trường,
// nhập số thực nhận, lot, vị trí rồi xác nhận → tồn kho cập nhật (nhập trực tiếp: lập PO theo số thực nhận)
const num = (v) => (v === '' || v == null ? 0 : Number(v));
const t = (kg) => fmtNum(num(kg), 2);

export default function Receive() {
  const { id } = useParams();
  return id ? <ReceiveForm key={id} id={id} /> : <ReceiveList />;
}

function ReceiveList() {
  const { inMyWarehouses } = useApp();
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => onSnapshot(query(collection(db, 'movements'), where('status', '==', 'pending')),
    (s) => setRows(s.docs.map((d) => d.data()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))),
    (e) => setError(e.message)), []);
  // Phiếu nhập gộp (1 xe về nhiều đơn): các phiếu con cùng mã gộp hiện 1 dòng, thủ kho nhận 1 lần cho cả xe
  const list = useMemo(() => {
    const out = [];
    const byG = new Map();
    for (const m of rows.filter((x) => x.type === 'in' && inMyWarehouses(x.warehouse))) {
      if (!m.groupId) { out.push({ ...m, pieces: [m] }); continue; }
      const g = byG.get(m.groupId);
      if (g) { g.pieces.push(m); continue; }
      const row = { ...m, pieces: [m] };
      byG.set(m.groupId, row);
      out.push(row);
    }
    for (const r of out) {
      if (r.pieces.length < 2) continue;
      r.pieces.sort((a, b) => num(a.groupIndex) - num(b.groupIndex));
      r.id = r.pieces[0].id;
      r.orderId = r.pieces.map((x) => x.orderId).filter(Boolean).join(', ');
      r.lines = r.pieces.flatMap((x) => x.lines || []);
    }
    return out;
  }, [rows, inMyWarehouses]);
  return (
    <div>
      <div className="page-head"><h1>📥 Nhận hàng (phiếu nhập chờ nhận)</h1><Link className="btn" to="/kho/phieu">Danh sách phiếu</Link></div>
      <p className="hint">Phiếu nhập do quản trị lập và in. Khi hàng về, bấm <b>Nhận hàng</b> để nhập số thực nhận, lot, vị trí rồi xác nhận: bấm <b>🏷️ In nhãn pallet</b> (bắt buộc, in theo đúng số liệu vừa nhập) và dán lên pallet, sau đó mới <b>Xác nhận đã nhận hàng</b> để cập nhật tồn kho.</p>
      <ErrorBox error={error} />
      <div className="table-wrap">
        {!list.length ? <Empty text="Không có phiếu nhập nào đang chờ nhận hàng." /> : (
          <table>
            <thead><tr><th>Số phiếu</th><th>Ngày</th><th>Kho</th><th>Nguồn nhập</th><th>Nhà cung cấp / khách</th><th>Đơn</th><th>Mặt hàng</th><th className="num">Dự kiến (kg)</th><th>Người lập</th><th></th></tr></thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td className="mono">{m.id}</td><td className="nowrap">{fmtDate(m.date)}</td><td>{m.warehouse}</td>
                  <td>{IN_SOURCES[m.source]?.short || ''}</td><td>{m.partyName || m.partyCode}</td><td className="mono">{m.orderId}{m.pieces.length > 1 && <div className="small" title={`Phiếu con: ${m.pieces.map((x) => x.id).join(', ')}`}>📦 gộp {m.pieces.length} đơn ({m.groupId})</div>}</td>
                  <td>{[...new Set((m.lines || []).map((l) => l.item))].join(', ')}</td>
                  <td className="num">{t((m.lines || []).reduce((s, l) => s + num(l.kg), 0))}</td>
                  <td className="small">{m.createdByName || m.createdBy}</td>
                  <td className="nowrap">
                    <Link className="btn primary sm" to={`/kho/nhan-hang/${m.id}`}>📥 Nhận hàng{m.pieces.length > 1 ? ' cả xe' : ''}</Link>{' '}
                    <Link className="btn sm" to={`/kho/phieu/${m.id}/in`} target="_blank">🖨 In</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function ReceiveForm({ id }) {
  const { email, name, inMyWarehouses } = useApp();
  const nav = useNavigate();
  const [mv, setMv] = useState(undefined);
  const [lines, setLines] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [overOk, setOverOk] = useState(false);
  const items = useCollection('items').rows;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const allLocations = useCollection('locations').rows;
  // Tồn của kho phiếu: tính số pallet đang chứa thực tế của vị trí
  const { rows: ownStock } = useStock(mv?.warehouse || '__none__');
  // Vị trí dùng chung trong kho chung: mã hàng / chỗ trống tính theo tồn của mọi kho pháp nhân cùng nhóm
  const { rows: sibStock } = useStockMulti(mv?.warehouse ? siblingsOf(mv.warehouse) : []);
  const whStock = sibStock.length ? sibStock : ownStock;
  const statusRows = useCollection('goodsStatus').rows;
  const statuses = useMemo(() => statusChoices(statusRows), [statusRows]);
  const pledgees = useCollection('pledgees').rows;
  const warehouses = useCollection('warehouses').rows;
  // Hàng về Kiện (pallet gỗ / nhựa, số pallet) hay Xá: thủ kho kiểm tra thực tế
  const [pal, setPal] = useState({ palletMode: '', pallets: [] });
  // Phiếu nhập gộp: các phiếu con (mỗi đơn 1 phiếu) cùng mã gộp đang chờ nhận; dòng hàng ghi phiếu con / số đơn (_mv, _oid)
  const [pieces, setPieces] = useState([]);
  useEffect(() => {
    getDoc(doc(db, 'movements', id)).then(async (s) => {
      const m0 = s.exists() ? s.data() : null;
      let ps = m0 ? [m0] : [];
      if (m0?.groupId && m0.status === 'pending') {
        try {
          const g = await getDocs(query(collection(db, 'movements'), where('groupId', '==', m0.groupId)));
          const list = g.docs.map((d) => d.data()).filter((x) => x.type === 'in' && x.status === 'pending').sort((a, b) => num(a.groupIndex) - num(b.groupIndex));
          if (list.length > 1) ps = list;
        } catch { /* không đọc được nhóm: nhận riêng phiếu này */ }
      }
      const m = m0 && ps.length > 1 ? { ...ps[0], orderId: ps.map((x) => x.orderId).filter(Boolean).join(', ') } : m0;
      setPieces(ps);
      setMv(m);
      if (!m) return;
      setLines(ps.flatMap((p) => p.lines.map((l) => ({ ...newLine(), ...l, plannedKg: l.kg, _mv: p.id, _oid: p.orderId || '' }))));
      if (m.palletMode) setPal({ palletMode: m.palletMode, pallets: ps.flatMap((p) => p.pallets || []).map((p) => ({ ...p })) });
      // Phiếu chưa ghi Kiện / Xá: lấy theo dòng đơn (đơn chỉ ghi Kiện / Xá, loại pallet do thủ kho chọn)
      else if (m.orderId) getDoc(doc(db, 'orders', m.orderId)).then((o) => {
        if (!o.exists()) return;
        const nos = new Set(m.lines.map((l) => l.orderLine));
        const mode = packingMode(o.data(), (l) => nos.has(l.no));
        if (mode) setPal((p) => (p.palletMode ? p : { palletMode: mode, pallets: [] }));
      }).catch(() => {});
    }).catch((e) => { setErr(e.message); setMv(null); });
  }, [id]);
  // Nhãn pallet in trước khi xác nhận: đọc trạng thái "đã in" do tab in nhãn ghi lại
  const [printed, setPrinted] = useState(() => readLabelsPrinted(id));
  useEffect(() => {
    const refresh = () => setPrinted(readLabelsPrinted(id));
    const onStorage = (e) => { if (!e.key || e.key === PRINTED_KEY(id)) refresh(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [id]);
  const chg = useDirty({ lines, pal });
  if (mv === undefined) return <p>Đang tải…</p>;
  if (!mv) return <Empty text={`Không tìm thấy phiếu ${id}.`} />;
  const locations = withStockOccupancy(locsOfWh(allLocations, mv.warehouse), whStock, itemMap);
  const setLine = (i, p) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  // Sức chứa vị trí: dòng vượt chỗ trống phải chia dòng hoặc tích xác nhận nhập vượt
  const caps = capacityCheck(lines, locations, itemMap);

  // Kiểm tra dòng thực nhận; trả về { out } hoặc { error }
  const collect = () => {
    if (!inMyWarehouses(mv.warehouse)) return { error: `Bạn không phụ trách kho ${mv.warehouse}.` };
    const out = [];
    const setErr = (error) => ({ error }); // eslint-disable-line no-shadow
    for (const [i, l] of lines.entries()) {
      const no = `Dòng ${i + 1}: `;
      if (!num(l.kg) && !num(l.bags) && !num(l.pallets)) continue; // không nhận dòng này
      if (!l.item || !itemMap.has(l.item)) return setErr(no + 'chọn mã hàng có trong danh mục.');
      if (!l.location) return setErr(no + 'chọn vị trí nhận hàng.');
      if (lotRequired(itemMap.get(l.item)) && !String(l.lot || '').trim()) return setErr(no + `mã ${l.item} bắt buộc quản lý lot: nhập số lot.`);
      if (l.goodsStatus === 'HTC' && !l.pledgee) return setErr(no + 'hàng HTC cần chọn bên nhận thế chấp.');
      const inPallets = estPallets(itemMap.get(l.item), l);
      if (!inPallets && hasCapacity(locations.find((x) => x.code === l.location)))
        return setErr(no + `nhập số pallet (vị trí ${l.location} tính sức chứa theo pallet; mã ${l.item} chưa khai báo quy cách bao/pallet để tự quy đổi).`);
      // Dòng thêm mới (khác lot…) lấy dòng đơn của dòng cùng mã hàng trên phiếu (phiếu gộp: trong phiếu con của dòng)
      const pc = pieces.find((x) => x.id === l._mv) || pieces[0] || mv;
      const ol = l.orderLine ?? pc.lines.find((x) => x.item === l.item)?.orderLine;
      if (pc.orderId && ol == null) return setErr(no + `mã hàng ${l.item} không có trong phiếu / đơn ${pc.orderId}.`);
      out.push({ _mv: pc.id, ...(ol != null ? { orderLine: ol } : {}), item: l.item, itemName: itemMap.get(l.item).name, lot: String(l.lot || '').trim(), mfgDate: l.mfgDate || '', expDate: l.expDate || '',
        location: l.location, goodsStatus: l.goodsStatus, pledgee: l.goodsStatus === 'HTC' ? l.pledgee : '', company: l.company || mv.company || '',
        bags: num(l.bags), pallets: inPallets, kg: num(l.kg), ...(l.pack?.bagsPerLayer && l.pack?.layersPerPallet ? { pack: l.pack } : {}) });
    }
    if (caps.some((c) => c?.over) && !overOk) return setErr(`${OVER_CAP_MSG}. Chia thành nhiều dòng hoặc tích "${OVER_CAP_CONFIRM}".`);
    if (!out.length) return setErr('Nhập số thực nhận cho ít nhất 1 dòng (hàng không về thì báo quản trị hủy phiếu).');
    return { out };
  };
  const cur = collect();
  const curSig = cur.out ? labelSig(cur.out) : null;
  // Chỉ kho mình quản lý (Đức Hòa) mới in nhãn; kho khách xác nhận luôn, không cần nhãn
  const needLabels = printsLabels(mv.warehouse);
  const labelsOk = !needLabels || (!!printed && !!curSig && printed.sig === curSig);

  const openLabels = () => {
    setErr('');
    const r = collect();
    if (r.error) return setErr(r.error);
    if (!saveLabelDraft(id, { ...mv, orderId: pieces[0]?.orderId || mv.orderId, lines: r.out }))
      return setErr('Trình duyệt không cho lưu tạm số liệu để in nhãn (chế độ ẩn danh?). Mở trình duyệt thường rồi thử lại.');
    window.open(`/kho/phieu/${id}/nhan?nhap=1`, '_blank');
  };

  const submit = async (e) => {
    e.preventDefault(); setErr('');
    const r = collect();
    if (r.error) return setErr(r.error);
    // Mã pallet hàng hóa đã in trên nhãn (giữ trước khi in) → ghi đúng các mã đó vào tồn
    const held = needLabels ? draftPids(readLabelDraft(id), labelSig(r.out)) : null;
    const out = held ? r.out.map((l, i) => (held[i]?.length ? { ...l, palletIds: held[i] } : l)) : r.out;
    if (!labelsOk) return setErr(printed ? 'Số liệu hàng thực nhận đã thay đổi sau khi in nhãn. Bấm "🏷️ In lại nhãn pallet" trước khi xác nhận.' : 'Chưa in nhãn pallet. Bấm "🏷️ In nhãn pallet", dán nhãn lên pallet rồi mới xác nhận nhận hàng.');
    const managed = palletManaged(warehouses.find((w) => w.code === mv.warehouse));
    // Hàng Kiện chưa biết loại pallet: cho xác nhận trước, chọn loại pallet sau (phiếu ghi palletPending, Phiếu kho nhắc)
    const pe = palletLater(pal, mv, 'in', { managed }) ? '' : palletError(pal, mv, 'in', { managed });
    if (pe) return setErr(pe);
    // Phiếu gộp: phiếu con nào cũng phải có ít nhất 1 dòng thực nhận
    const list = pieces.length ? pieces : [mv];
    const empty = list.find((p) => !out.some((l) => l._mv === p.id));
    if (empty) return setErr(`Đơn ${empty.orderId || ''} (phiếu ${empty.id}) chưa có dòng thực nhận nào. Nhập số thực nhận, hoặc nhờ quản trị hủy phiếu ${empty.id} nếu đơn này không về.`);
    setBusy(true);
    const ok = [];
    try {
      const pals = cleanPallets(pal, mv, 'in', { managed });
      for (const [k, p] of list.entries()) {
        const mine = out.filter((l) => l._mv === p.id).map(({ _mv, ...l }) => l); // eslint-disable-line no-unused-vars
        // Pallet nhập kèm ghi ở phiếu đầu của xe
        const lab = needLabels && printed ? { labelsPrintedAt: printed.at, labelsPrintedBy: printed.by || email } : {};
        const res = await confirmIn(p.id, mine, { email, name }, { ...(k === 0 ? pals : { palletMode: pals.palletMode, pallets: [] }), ...lab });
        ok.push(typeof res === 'string' ? { id: res } : res);
      }
      setDone({ ...ok[0], ids: ok.map((x) => x.id), group: list.length > 1, palLater: !!pals.palletPending });
      clearLabelState([id]);
    } catch (e2) {
      const msg = e2.code === 'permission-denied' ? 'Bạn không có quyền nhận hàng cho kho này.' : e2.message;
      setErr(ok.length ? `Đã xác nhận phiếu ${ok.map((x) => x.id).join(', ')}; phiếu tiếp theo bị lỗi: ${msg}. Mở lại phiếu còn lại ở danh sách chờ nhận.` : msg);
    }
    setBusy(false);
  };

  if (done) return (
    <div>
      <div className="page-head"><h1>📥 Nhận hàng {id}</h1><CloseButton to="/kho/nhan-hang" /></div>
      <div className="ok-box">Đã xác nhận nhận hàng phiếu <b className="mono">{done.group ? done.ids.join(', ') : done.id}</b>{done.group ? ` (phiếu nhập gộp ${mv.groupId}, ${done.ids.length} đơn)` : ''}{done.orderId ? <> và lập đơn mua <b className="mono">{done.orderId}</b> theo số thực nhận</> : null}. Tồn kho đã cập nhật.{' '}
        <Link to={`/kho/phieu/${done.id}/in`} target="_blank">🖨 In phiếu</Link> · {needLabels && (done.ids || [done.id]).map((x) => <Link key={x} className="btn primary" to={`/kho/phieu/${x}/nhan`} target="_blank" style={{ marginRight: 4 }}>🏷️ In lại nhãn{done.group ? ` ${x}` : ''}</Link>)} · <Link to="/kho/nhan-hang">← Phiếu chờ nhận khác</Link></div>
      {done.palLater && <div className="warn-box" style={{ marginTop: 8 }}>⚠ Hàng Kiện <b>chưa chọn loại pallet</b>: nhớ cập nhật loại pallet và số pallet ở <Link to={`/kho/phieu/${done.id}/in`} target="_blank">phiếu {done.id} → Chọn loại pallet</Link> (Phiếu kho có lọc ⚠ Chưa chọn loại pallet).</div>}
    </div>
  );
  const pending = mv.status === 'pending';
  return (
    <form onSubmit={submit} {...chg.bind}>
      <div className="page-head"><h1>📥 Nhận hàng {id}</h1><div className="actions"><button type="button" className="btn" onClick={() => nav('/kho/nhan-hang')}>← Danh sách chờ nhận</button><CloseButton to="/kho/nhan-hang" dirty={() => !busy && chg.dirty} /></div></div>
      <div className="card" style={{ marginBottom: 12 }}>
        <p style={{ margin: 0 }}>
          Kho <b>{mv.warehouse}</b> · Ngày {fmtDate(mv.date)} · {IN_SOURCES[mv.source]?.label || 'Phiếu nhập'}
          {mv.partyCode || mv.partyName ? <> · {mv.source === 'SO' ? 'Khách trả hàng' : 'Nhà cung cấp'}: <b>{mv.partyCode} {mv.partyName}</b></> : null}
          {mv.orderId ? <> · {pieces.length > 1 ? `Phiếu nhập gộp ${mv.groupId} · ${pieces.length} đơn` : 'Đơn'} <b className="mono">{mv.orderId}</b></> : null}{mv.directPO?.refNo ? <> · Chứng từ NCC {mv.directPO.refNo}</> : null}
          {' · '}Công ty {mv.company} · Lập bởi {mv.createdByName || mv.createdBy}
        </p>
        {mv.note && <p className="small" style={{ margin: '6px 0 0' }}>Ghi chú: {mv.note}</p>}
        <ExtraView formKey="mvIn" rec={mv} />
        {!pending && <div className="error-box" style={{ marginTop: 8 }}>Phiếu này {mv.status === 'cancelled' ? 'đã bị hủy' : 'đã được xác nhận nhận hàng'}.</div>}
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">Hàng thực nhận ({lines.length})</div>
        <p className="small">Sửa số kg / pallet / bao theo thực tế, lot (NSX, HSD nếu mã hàng có quản lý hạn dùng) và chọn vị trí. Dòng để trống số lượng = không nhận. Hàng về nhiều lot thì thêm dòng, hoặc bấm <b>📋 Nhập danh sách lot NCC</b> để dán / nhập Excel danh sách lot NCC gửi trước rồi in nhãn trước khi hàng về. Số pallet vượt chỗ trống của vị trí thì bấm <b>✂ Chia thành nhiều dòng</b> rồi chọn vị trí cho từng dòng.</p>
        {lines.map((l, i) => (
          <div key={i} className="mv-line">
            <div style={{ flex: 1 }}>
              {(l.plannedKg != null || pieces.length > 1) && <div className="small">{pieces.length > 1 && <span className="badge blue" title={`Phiếu con ${l._mv}`}>Đơn {l._oid || l._mv}</span>} {l.plannedKg != null && <>Dự kiến trên phiếu: <b>{t(l.plannedKg)} kg</b></>}</div>}
              <InLine l={l} set={(p) => setLine(i, p)} itemMap={itemMap} locations={locations} statuses={statuses} pledgees={pledgees} wh={mv.warehouse} party={mv.source === 'STO' ? undefined : String(mv.partyCode || '').trim()}
                cap={caps[i]} onSplit={() => setLines((ls) => splitLineAt(ls, i, caps[i]))} used={usedByOthers(lines, i, itemMap)}
                onLocation={(v) => setLines(chooseLocationAt(lines, i, v, locations, itemMap, (m) => window.confirm(m)))} />
            </div>
            <button type="button" className="btn ghost" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, { ...newLine(), item: ls[ls.length - 1]?.item || '', goodsStatus: ls[ls.length - 1]?.goodsStatus || 'KTC', pledgee: ls[ls.length - 1]?.pledgee || '', _mv: ls[ls.length - 1]?._mv, _oid: ls[ls.length - 1]?._oid }])}>+ Thêm dòng (lot khác)</button>
        {pending && <> <LotListImport lines={lines} setLines={setLines} itemMap={itemMap} /></>}
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="section-head">🪵 Hàng về Kiện / Xá <span className="req">*</span></div>
        <p className="small">{palletManaged(warehouses.find((w) => w.code === mv.warehouse))
          ? <>Kho {mv.warehouse} quản lý theo <b>Pallet</b>: hàng Kiện chọn pallet gỗ, nhựa hoặc Kiện (chưa rõ loại) và số pallet đếm thực tế (cộng vào tồn pallet của kho khi xác nhận); hàng rời chọn Xá.</>
          : <>Kho {mv.warehouse} quản lý theo <b>Kiện</b>: chỉ cần chọn Kiện hoặc Xá.</>}</p>
        <PalletChoice value={pal} onChange={setPal} kind="in" disabled={!pending} managed={palletManaged(warehouses.find((w) => w.code === mv.warehouse))}
          suggestQty={Math.ceil(lines.reduce((a, l) => a + (num(l.pallets) || 0), 0)) || ''} />
      </div>
      <OverCapConfirm caps={caps} checked={overOk} onChange={setOverOk} />
      {pending && needLabels && (
        <div className={'card label-step ' + (labelsOk ? 'ok' : printed ? 'warn' : '')} style={{ marginBottom: 12 }}>
          <div className="section-head">🏷️ Bước 1: In nhãn pallet <span className="req">*</span></div>
          <p className="small" style={{ margin: '0 0 8px' }}>
            {labelsOk ? <>✅ Đã in nhãn lúc <b>{fmtTime(printed.at)}</b> theo đúng số liệu trên. Dán nhãn lên pallet rồi bấm <b>Xác nhận đã nhận hàng</b>.</>
              : printed ? <>⚠ Số liệu (mã, lot, vị trí, số lượng…) đã thay đổi sau lần in lúc {fmtTime(printed.at)}. <b>In lại nhãn</b> để nhãn khớp với hàng thực nhận.</>
              : <>Nhập xong số thực nhận, lot, vị trí ở trên thì in nhãn (mở tab in nhãn 10,2 × 15 cm). Chưa in nhãn thì chưa xác nhận nhận hàng được.</>}
          </p>
          <button type="button" className={'btn ' + (labelsOk ? '' : 'primary')} onClick={openLabels}>🏷️ {printed ? 'In lại nhãn pallet' : 'In nhãn pallet'}</button>
        </div>
      )}
      <ErrorBox error={err} />
      {pending && <div className="form-actions">
        <button className="btn primary" disabled={busy || !labelsOk} title={labelsOk ? '' : 'In nhãn pallet trước (Bước 1)'}>{busy ? 'Đang ghi…' : needLabels ? '✅ Bước 2: Xác nhận đã nhận hàng' : '✅ Xác nhận đã nhận hàng'}</button>
        {!labelsOk && <span className="small" style={{ marginLeft: 8 }}>In nhãn pallet trước rồi mới xác nhận.</span>}
      </div>}
      <datalist id="dl-mv-item">{items.filter((x) => x.active !== false).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</datalist>
    </form>
  );
}
