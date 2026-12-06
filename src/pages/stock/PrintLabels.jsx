import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { db } from '../../firebase';
import { useApp } from '../../context/AppContext';
import { fmtDate, fmtNum } from '../../lib/utils';
import { fmtTime } from '../../lib/trips';
import { fullPalletKg, labelLines, loadMovementData, splitPallets } from '../../lib/printData';
import { TemplatePage, useTemplateChoice } from '../../components/PrintTemplate';
import { labelSig, markLabelsPrinted, readLabelDraft } from '../../lib/labelDraft';
import { formatLabelNos, loadLabelPrints, logLabelPrint, parseLabelNos, printCounts } from '../../lib/labelPrints';

const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
export { fullPalletKg, splitPallets };

// In nhãn nhập kho theo mẫu "In nhãn pallet": nhãn nhiệt 10,2 × 15 cm, mỗi pallet 1 nhãn
export default function PrintLabels() {
  const { id } = useParams();
  const { settings, email } = useApp();
  const [sp] = useSearchParams();
  const [m, setM] = useState(undefined);
  // ?nhap=1: in từ số liệu thủ kho đang nhập ở màn Nhận hàng (phiếu còn chờ nhận, chưa ghi tồn)
  const [draft, setDraft] = useState(null);
  const [printed, setPrinted] = useState('');
  const [items, setItems] = useState(null);
  const [company, setCompany] = useState(''); // sửa tay tên công ty trên nhãn (nếu cần)
  const [sel, setSel] = useState(null); // khóa nhãn được chọn in (null = tất cả)
  const [quick, setQuick] = useState(''); // gõ nhanh số nhãn: 3, 7, 12-14
  const [reason, setReason] = useState(''); // lý do in lại (rách, lỗi in…)
  const [logs, setLogs] = useState([]); // nhật ký in nhãn của phiếu
  const [logErr, setLogErr] = useState('');
  const [owner, setOwner] = useState(''); // tên công ty chủ hàng của phiếu

  useEffect(() => {
    getDoc(doc(db, 'movements', id)).then((s) => {
      const saved = s.exists() ? s.data() : null;
      const d = sp.get('nhap') ? readLabelDraft(id) : null;
      if (saved && saved.status === 'pending' && d?.movement) { setDraft(d); setM({ ...saved, ...d.movement }); }
      else setM(saved);
    }).catch(() => setM(null));
    getDoc(doc(db, 'movements', id)).then(async (s) => {
      const c = s.exists() && (s.data().company || s.data().lines?.find((l) => l.company)?.company);
      if (!c) return;
      const x = await getDoc(doc(db, 'companies', c));
      setOwner(x.exists() ? x.data().name || c : c);
    }).catch(() => {});
    getDocs(collection(db, 'items')).then((s) => setItems(new Map(s.docs.map((d) => [d.data().code, d.data()])))).catch(() => setItems(new Map()));
    loadLabelPrints(id).then(setLogs).catch(() => setLogs([]));
  }, [id, sp]);

  const labels = useMemo(() => {
    if (!m || !items) return [];
    const out = [];
    m.lines.forEach((l, li) => {
      const it = items.get(l.item);
      const parts = splitPallets(l, it);
      parts.forEach((p, pi) => out.push({
        ...p, line: li, no: pi + 1, of: parts.length, key: `${li}-${pi}`,
        mv: l._mv || m.id, item: l.item, itemName: l.itemName || it?.name || '', lot: l.lot, location: l.location,
        goodsStatus: l.goodsStatus, pledgee: l.pledgee, layers: num(it?.layersPerPallet) || '',
      }));
    });
    return out.map((x, i) => ({ ...x, seq: i + 1 }));
  }, [m, items]);
  // Bộ số liệu nhãn hiện tại: đổi số liệu (phải in lại cả bộ) thì đếm lại lần in từ đầu
  const sig = draft ? draft.sig : m ? labelSig(m.lines) : '';
  const { cnt, base } = useMemo(() => printCounts(logs, sig, !draft && !!m?.labelsPrintedAt), [logs, sig, draft, m]);
  const timesOf = (key) => base + (cnt.get(key) || 0); // số lần nhãn đã được in
  const markOf = (key) => (timesOf(key) > 0 ? `In lại lần ${timesOf(key) + 1}` : '');
  const isOn = (key) => !sel || sel.includes(key);
  const chosen = labels.filter((x) => isOn(x.key));
  const allChosen = chosen.length === labels.length;

  const choice = useTemplateChoice(m?.type === 'in' ? 'nhan' : null, { company: m?.company || m?.lines?.find((l) => l.company)?.company, party: m?.partyCode });

  if (m === undefined || !items || choice.loading) return <div className="center">Đang tải…</div>;
  if (!m) return <div className="center">Không tìm thấy phiếu {id}.</div>;
  if (m.type !== 'in') return <div className="center">Chỉ in nhãn pallet cho phiếu nhập kho.</div>;
  const printedAt = fmtTime(new Date().toISOString());
  const readyBefore = labels.length > 0 && labels.every((x) => timesOf(x.key) > 0);
  const doPrint = () => {
    const keys = chosen.map((x) => x.key);
    const reprint = chosen.some((x) => timesOf(x.key) > 0);
    window.print();
    // Ghi "đã in" cho màn Nhận hàng (chỉ khi in đủ cả bộ nhãn của số liệu đang nhập).
    // In lại vài nhãn không đổi số liệu nên không khóa lại nút xác nhận.
    if (draft && allChosen) { markLabelsPrinted(id, draft.sig, email); setPrinted(new Date().toISOString()); }
    setLogErr('');
    logLabelPrint({
      moveId: id, keys, nos: formatLabelNos(chosen.map((x) => x.seq)), count: keys.length, total: labels.length,
      full: allChosen, reprint, reason: reprint ? reason.trim() : '', sig, by: email,
    }).then((r) => { setLogs((l) => [...l, r]); if (reprint) setReason(''); })
      .catch((e) => setLogErr('Chưa ghi được nhật ký in nhãn: ' + e.message));
  };
  const applyQuick = () => {
    const nos = parseLabelNos(quick, labels.length);
    if (!nos.length) return;
    setSel(labels.filter((x) => nos.includes(x.seq)).map((x) => x.key));
  };
  const toggle = (keys, on) => {
    const cur = sel || labels.map((x) => x.key);
    setSel(on ? cur.filter((k) => !keys.includes(k)) : [...new Set([...cur, ...keys])]);
  };
  const anyReprint = chosen.some((x) => timesOf(x.key) > 0);
  // Ưu tiên: tên gõ tay > công ty chủ hàng của phiếu > tên công ty trong Cài đặt
  const co = company || owner || settings.companyName;

  const toolbar = (
    <>
        <Link className="btn" to="/kho/phieu">← Phiếu kho</Link>
        <b>Nhãn nhập kho phiếu {m.id}: in {chosen.length}/{labels.length} nhãn (10,2 × 15 cm)</b>
        <label className="small">Công ty trên nhãn <input value={company} placeholder={owner || settings.companyName} onChange={(e) => setCompany(e.target.value)} /></label>
        <button className="btn primary" disabled={!chosen.length} onClick={doPrint}>🖨️ {allChosen ? 'In nhãn' : `In lại ${chosen.length} nhãn đã chọn`}</button>
        {draft && <div className={printed ? 'ok-box' : 'hint'} style={{ width: '100%', margin: 0 }}>
          {printed ? <>✅ Đã in nhãn lúc {fmtTime(printed)}. Quay lại tab <b>Nhận hàng</b> để thủ kho bấm <b>Xác nhận đã nhận hàng</b>.</>
            : !allChosen && !readyBefore ? <>⚠ Đang chọn một vài nhãn: lần đầu phải in <b>đủ cả bộ</b> nhãn thì mới xác nhận nhận hàng được.</>
            : <>🏷️ Nhãn in theo số liệu thủ kho đang nhập (phiếu <b>chưa xác nhận</b>, tồn kho chưa cập nhật). In và dán nhãn lên pallet trước, sau đó mới xác nhận nhận hàng.</>}
        </div>}
        <div className="label-pick" style={{ width: '100%' }}>
          <div className="small">
            Số nhãn = Số lượng nhập ÷ SL 1 pallet chẵn (làm tròn lên).
            {labels.some((x) => !x.full) && <> Pallet lẻ (không đủ pallet chẵn) ghi đúng số kg thực trên nhãn.</>}
            {' '}Nhãn hỏng, rách: tick nhãn cần in lại (hoặc gõ số), bấm <b>In lại nhãn đã chọn</b>. Nhãn in lại giữ nguyên nội dung và số thứ tự, góc nhãn ghi <b>In lại lần …</b>.
          </div>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' }}>
            <label className="small">Nhãn số <input value={quick} placeholder="VD: 3, 7, 12-14" style={{ width: 150 }}
              onChange={(e) => setQuick(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') applyQuick(); }} /></label>
            <button type="button" className="btn sm" onClick={applyQuick} disabled={!parseLabelNos(quick, labels.length).length}>Chọn các nhãn này</button>
            <button type="button" className="btn sm" onClick={() => setSel(null)}>Chọn tất cả</button>
            <button type="button" className="btn sm" onClick={() => setSel([])}>Bỏ chọn hết</button>
            {anyReprint && <label className="small">Lý do in lại <input value={reason} placeholder="VD: nhãn rách, in lỗi" style={{ width: 180 }} onChange={(e) => setReason(e.target.value)} /></label>}
          </div>
          {m.lines.map((l, i) => {
            const mine = labels.filter((x) => x.line === i);
            if (!mine.length) return null;
            const keys = mine.map((x) => x.key);
            const onAll = keys.every(isOn);
            return (
              <div key={i} className="label-pick-line">
                <label className="label-pick-head"><input type="checkbox" checked={onAll} onChange={() => toggle(keys, onAll)} /> <b>Dòng {i + 1}.</b> {l.item} lot {l.lot || '-'} · {fmtNum(l.kg)} kg → {mine.length} nhãn</label>
                <div className="label-chips">
                  {mine.map((x) => {
                    const t = timesOf(x.key);
                    return (
                      <label key={x.key} className={'label-chip' + (isOn(x.key) ? ' on' : '')} title={`Nhãn số ${x.seq}: Pallet ${x.no}/${x.of}${!x.full ? ' (lẻ)' : ''}${t ? ` · đã in ${t} lần` : ''}`}>
                        <input type="checkbox" checked={isOn(x.key)} onChange={() => toggle([x.key], isOn(x.key))} />
                        <b>#{x.seq}</b> <span>P{x.no}/{x.of}</span>{t > 1 ? <span className="label-chip-n">×{t}</span> : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {logErr && <div className="error-box" style={{ margin: '6px 0 0' }}>{logErr}</div>}
          {logs.length > 0 && <details style={{ marginTop: 6 }}>
            <summary className="small">📜 Lịch sử in nhãn ({logs.length} lần)</summary>
            <table className="tbl small" style={{ marginTop: 4 }}>
              <thead><tr><th>Lúc</th><th>Người in</th><th>Loại</th><th>Nhãn số</th><th>Số nhãn</th><th>Lý do</th></tr></thead>
              <tbody>{[...logs].reverse().map((r) => (
                <tr key={r.id}><td>{fmtTime(r.at)}</td><td>{r.by}</td><td>{r.reprint ? 'In lại' : 'In lần đầu'}{r.sig && r.sig !== sig ? ' (số liệu cũ)' : ''}</td>
                  <td>{r.full ? `Cả bộ (${r.nos})` : r.nos}</td><td style={{ textAlign: 'right' }}>{r.count}/{r.total}</td><td>{r.reason || ''}</td></tr>
              ))}</tbody>
            </table>
          </details>}
        </div>
        {choice.select}
    </>
  );
  if (choice.tpl) {
    const map = (d) => ({ ...d, labelCompany: co, labels: labelLines(m, d.items)
      .map((x) => ({ ...x, _key: `${x._line}-${x.palletNo - 1}` }))
      .filter((x) => isOn(x._key)).map((x) => ({ ...x, reprintMark: markOf(x._key) })) });
    return <TemplatePage key={choice.tpl.id} tpl={choice.tpl} toolbar={toolbar} load={() => loadMovementData(m)} map={map} deps={[m.id]} />;
  }

  return (
    <div className="label-screen">
      <style>{'@page { size: 10.2cm 15cm; margin: 0; }'}</style>
      <div className="no-print toolbar label-toolbar">{toolbar}</div>
      <div className="label-list">
        {chosen.map((x) => (
          <div key={x.key} className="ptag">
            <div className="tag-hole" />
            {markOf(x.key) && <div className="tag-reprint">{markOf(x.key)}</div>}
            <div className="tag-header">NHÃN NHẬP KHO</div>
            <div className="tag-row">
              <div><span className="lbl">Ngày nhập</span><span className="val">{fmtDate(m.date)}</span></div>
              <div style={{ textAlign: 'right' }}><span className="lbl">Công ty</span><span className="val">{co}</span></div>
            </div>
            <div className="tag-field"><span className="lbl">Mã hàng</span><span className="val val-lg">{x.item}</span></div>
            <div className="tag-field"><span className="lbl">Tên hàng</span><span className="val val-lg">{x.itemName}</span></div>
            <div className="tag-line" />
            <div className="tag-row">
              <div><span className="lbl">Số lot</span><span className="val">{x.lot || '—'}</span></div>
              <div style={{ textAlign: 'right' }}><span className="lbl">TTHH</span><span className="val">{x.goodsStatus}{x.pledgee ? ` · ${x.pledgee}` : ''}</span></div>
            </div>
            <div className="tag-boxes">
              <div className="tag-box"><div className="lbl">SL/pallet(kg)</div><div className="val">{fmtNum(x.kg)}</div></div>
              <div className="tag-box"><div className="lbl">Số bao</div><div className="val">{x.bags === '' ? '—' : fmtNum(x.bags)}</div></div>
              <div className="tag-box"><div className="lbl">Lớp/pallet</div><div className="val">{x.layers || '—'}</div></div>
            </div>
            <div className="tag-loc">
              <div className="tag-loc-label">Vị trí nhập</div>
              <div className="tag-loc-value">{String(x.location || '—').toUpperCase()}</div>
            </div>
            <div className="tag-foot">{x.mv} · Nhãn {x.seq}/{labels.length} · Pallet {x.no}/{x.of}{!x.full ? ' (lẻ)' : ''} · In lúc {printedAt}{markOf(x.key) ? ` · ${markOf(x.key)}` : ''}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
