import { useState } from 'react';
import { useApp } from '../context/AppContext';
import { actOn, canAct, cancelReq, OPEN, stepWho } from '../lib/flow';
import { fmtTs } from '../lib/utils';
import { StatusBadge } from './ui';

// Dòng thời gian luồng duyệt + nút Duyệt / Từ chối / Yêu cầu bổ sung
export default function Approval({ coll, d, onDone }) {
  const { email, roles, profile, empName } = useApp();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const mine = canAct(d, email, roles);

  const run = async (action) => {
    if ((action === 'reject' || action === 'return') && !note.trim()) return setErr(action === 'reject' ? 'Nhập lý do từ chối.' : 'Nhập nội dung cần bổ sung.');
    setBusy(true); setErr('');
    try { await actOn(coll, d, action, note.trim(), profile); onDone?.(); } catch (e) { setErr(e.message); setBusy(false); }
  };
  const cancel = async () => {
    const why = window.prompt('Lý do hủy đơn (không bắt buộc):', '');
    if (why === null) return;
    setBusy(true);
    try { await cancelReq(coll, d, profile, why); onDone?.(); } catch (e) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="approval">
      <div className="row-between"><b>Luồng duyệt</b><StatusBadge s={d.status} /></div>
      <ol className="flow">
        {(d.steps || []).map((s, i) => {
          const cur = i === d.currentStep && OPEN.includes(d.status);
          const tone = s.status === 'Đã duyệt' ? 'done' : s.status === 'Từ chối' ? 'rej' : s.status === 'Yêu cầu bổ sung' ? 'ret' : cur ? 'cur' : '';
          return (
            <li key={i} className={tone}>
              <div><b>{s.label}</b> · <span className="small">{stepWho(s, empName)}</span></div>
              {s.by ? <div className="small">{s.status} bởi {s.byName || s.by} · {fmtTs(s.at)}{s.note && <> — “{s.note}”</>}</div>
                : <div className="small">{cur ? 'Đang chờ xử lý' : 'Chưa đến lượt'}</div>}
            </li>
          );
        })}
      </ol>
      {d.status === 'Chờ bổ sung' && d.returnNote && <div className="warn-box">Cần bổ sung: {d.returnNote}</div>}

      {mine && (
        <div className="approve-box">
          <textarea rows={2} placeholder="Ý kiến (bắt buộc khi Từ chối hoặc Yêu cầu bổ sung)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="actions">
            <button className="btn primary" disabled={busy} onClick={() => run('approve')}>✓ Duyệt</button>
            <button className="btn" disabled={busy} onClick={() => run('return')}>↩ Yêu cầu bổ sung</button>
            <button className="btn danger" disabled={busy} onClick={() => run('reject')}>✕ Từ chối</button>
          </div>
        </div>
      )}
      {d.ownerEmail === email && [...OPEN, 'Chờ bổ sung'].includes(d.status) && (
        <div className="actions" style={{ marginTop: 8 }}><button className="btn danger sm" disabled={busy} onClick={cancel}>Hủy đơn</button></div>
      )}
      {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}

      {d.history?.length > 0 && (
        <details className="history">
          <summary>Lịch sử ({d.history.length})</summary>
          {[...d.history].reverse().map((h, i) => (
            <div key={i} className="small">{fmtTs(h.at)} · <b>{h.byName || h.by}</b>: {h.action}{h.note && <> — “{h.note}”</>}</div>
          ))}
        </details>
      )}
    </div>
  );
}
