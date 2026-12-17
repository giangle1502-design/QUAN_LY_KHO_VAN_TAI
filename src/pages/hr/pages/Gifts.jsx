import { useMemo, useState } from 'react';
import { addDoc, collection, doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useApp as useWhApp } from '../../../context/AppContext';
import { useCollection } from '../../../lib/hooks';
import { usePartnerRows } from '../../Partners';
import { useProspects } from '../../../lib/sale';
import { customerSales, isSaleUser } from '../../../lib/plasticSales';
import { exportSheets } from '../lib/excel';
import { fmtDate, fmtInt, norm, today, addDays, WD } from '../lib/utils';
import DataTable, { fieldColumns } from '../components/DataTable';
import { CustomInputs, useFieldDefs } from '../components/Fields';
import { Empty, ErrorBox, Field, Modal, Stat, Tabs } from '../components/ui';
import Select from '../../../components/Select';
import GiftCatalog from './GiftCatalog';
import {
  GIFT_STATUSES, giftKey, isLate, isOverdue, packageText, packageValue, pct, renameCampaign, rid, useCampaigns, useGiftAccess, useGifts,
} from '../lib/gifts';

// ============================================================================
// 👥 Nhân sự › 🎁 Quà tặng khách hàng (chép từ app Sale control + app Nhân sự)
//  Sale: tạo danh sách tặng quà từ khách mình phụ trách (danh mục Khách hàng app kho + khách đang tiếp cận),
//        lên lịch, đánh dấu đã tặng. Phòng Giám đốc: khai báo dịp & gói quà, xem tiến độ theo nhân viên / dịp.
// ============================================================================

const wd = (ymd) => WD[new Date(ymd + 'T00:00:00').getDay()];

function statusBadge(g) {
  if (g.status === 'Đã tặng') return <span className="badge green">Đã tặng</span>;
  if (g.status === 'Hủy') return <span className="badge">Hủy</span>;
  if (isOverdue(g)) return <span className="badge red">Chưa tặng · quá hạn</span>;
  if (isLate(g)) return <span className="badge red">Chưa tặng · trễ hẹn</span>;
  return <span className="badge amber">Chưa tặng</span>;
}
const statusText = (g) => (g.status === 'Chưa tặng' && isOverdue(g) ? 'Chưa tặng (quá hạn)' : g.status === 'Chưa tặng' && isLate(g) ? 'Chưa tặng (trễ hẹn)' : g.status);

// Tên nhân viên: hồ sơ nhân sự → tài khoản app kho → tên lưu trên bản ghi
function useStaff(acc, data) {
  const { employees } = useApp();
  const wh = useWhApp();
  const users = useCollection(wh.allowed && acc.viewAll ? 'users' : '');
  return useMemo(() => {
    const names = new Map();
    users.rows.forEach((u) => names.set(String(u._id).toLowerCase(), u.name || u._id));
    employees.forEach((e) => e.email && names.set(String(e.email).toLowerCase(), e.name || e.email));
    data.forEach((g) => g.ownerEmail && !names.has(g.ownerEmail) && names.set(g.ownerEmail, g.ownerName || g.ownerEmail));
    const set = new Set([...users.rows.filter(isSaleUser).map((u) => String(u._id).toLowerCase()), ...data.map((g) => g.ownerEmail).filter(Boolean)]);
    const list = [...set].map((e) => ({ email: e, name: names.get(e) || e })).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    return { list, nameOf: (e) => (e ? names.get(String(e).toLowerCase()) || e : '') };
  }, [users.rows, employees, data]);
}

export default function Gifts() {
  const acc = useGiftAccess();
  const { email, profile } = useApp();
  const [tab, setTab] = useState('list');
  const [staff, setStaff] = useState('');
  const [campaign, setCampaign] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [edit, setEdit] = useState(null);
  const [doneFor, setDoneFor] = useState(null);
  const [scheduling, setScheduling] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [showHelp, setShowHelp] = useState(() => typeof window === 'undefined' || window.innerWidth > 1300);
  const [deleting, setDeleting] = useState(false);

  const { data, error } = useGifts(acc, staff);
  const cat = useCampaigns();
  const { list: staffs, nameOf } = useStaff(acc, data);
  const cf = useFieldDefs('gifts');
  const campaigns = useMemo(() => [...new Set([...cat.list.map((c) => c.name), ...data.map((g) => g.campaign)].filter(Boolean))].sort(), [data, cat.list]);
  const pkgOf = (g) => cat.all.find((c) => c.name === g.campaign)?.packages?.find((p) => p.name === g.giftName);
  const scoped = useMemo(() => data.filter((g) => !campaign || g.campaign === campaign), [data, campaign]);
  const rows = useMemo(() => {
    const k = norm(q);
    return scoped
      .filter((g) => !status || (status === 'Quá hạn' ? isOverdue(g) : status === 'Trễ hẹn' ? isLate(g) : status === 'Chưa lên lịch' ? (g.status === 'Chưa tặng' && !g.schedDate) : g.status === status))
      .filter((g) => !k || norm(`${g.customerCode} ${g.customerName} ${g.giftName} ${g.campaign} ${g.note} ${nameOf(g.ownerEmail)}`).includes(k))
      .sort((a, b) => (a.status === 'Đã tặng') - (b.status === 'Đã tặng')
        || String(a.schedDate || a.planDate || '9').localeCompare(String(b.schedDate || b.planDate || '9'))
        || String(a.customerName).localeCompare(String(b.customerName)));
  }, [scoped, status, q, nameOf]);

  const active = scoped.filter((g) => g.status !== 'Hủy');
  const total = active.length;
  const given = active.filter((g) => g.status === 'Đã tặng').length;
  const notGiven = total - given;
  const overdue = active.filter((g) => isOverdue(g)).length;
  const unscheduled = active.filter((g) => g.status === 'Chưa tặng' && !g.schedDate).length;
  const cost = active.reduce((s, g) => s + packageValue(pkgOf(g)), 0);

  const canEdit = (g) => acc.editAll || g.ownerEmail === email;
  const setSched = (g, v) => updateDoc(doc(db, 'gifts', g.id), { schedDate: v, updatedAt: serverTimestamp(), updatedBy: email }).catch((e) => window.alert(e.message));
  const visibleIds = rows.filter(canEdit).map((g) => g.id);
  const allPicked = visibleIds.length > 0 && visibleIds.every((id) => picked.has(id));
  const togglePick = (id) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(visibleIds));
  const pickedRows = data.filter((g) => picked.has(g.id));
  const pickedOpen = pickedRows.filter((g) => g.status === 'Chưa tặng');

  const bulkDelete = async () => {
    const n = pickedRows.filter((g) => g.status === 'Đã tặng').length;
    if (!window.confirm(`Xóa ${pickedRows.length} khách khỏi danh sách tặng quà?${n ? `\n(Trong đó ${n} khách đã tặng — xóa sẽ mất lịch sử đã tặng.)` : ''}\nKhông khôi phục được.`)) return;
    setDeleting(true);
    try {
      for (let i = 0; i < pickedRows.length; i += 400) {
        const b = writeBatch(db);
        pickedRows.slice(i, i + 400).forEach((g) => b.delete(doc(db, 'gifts', g.id)));
        await b.commit();
      }
      setPicked(new Set());
    } catch (e) { window.alert('Lỗi: ' + e.message); }
    setDeleting(false);
  };
  const undo = async (g) => {
    if (!window.confirm(`Chuyển "${g.customerName}" về Chưa tặng?`)) return;
    await updateDoc(doc(db, 'gifts', g.id), { status: 'Chưa tặng', giftDate: '', updatedAt: serverTimestamp(), updatedBy: email });
  };
  const delOne = async (g) => {
    if (!window.confirm(`Xóa "${g.customerName}" khỏi danh sách tặng quà?`)) return;
    const b = writeBatch(db); b.delete(doc(db, 'gifts', g.id)); await b.commit().catch((e) => window.alert(e.message));
  };

  const byStaff = useMemo(() => {
    const m = new Map();
    active.forEach((g) => {
      const k = g.ownerEmail || '';
      if (!m.has(k)) m.set(k, { k, name: nameOf(k) || '(chưa gán)', total: 0, given: 0, open: 0, overdue: 0, unsched: 0, cost: 0 });
      const s = m.get(k); s.total++; s.cost += packageValue(pkgOf(g));
      if (g.status === 'Đã tặng') s.given++; else s.open++;
      if (isOverdue(g)) s.overdue++;
      if (g.status === 'Chưa tặng' && !g.schedDate) s.unsched++;
    });
    return [...m.values()];
  }, [active, nameOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const byCampaign = useMemo(() => {
    const m = new Map();
    data.filter((g) => g.status !== 'Hủy').forEach((g) => {
      const k = g.campaign || '(không có dịp)';
      if (!m.has(k)) m.set(k, { k, name: k, total: 0, given: 0, open: 0, overdue: 0, unsched: 0, cost: 0, gifts: new Set() });
      const s = m.get(k); s.total++; s.cost += packageValue(pkgOf(g)); if (g.giftName) s.gifts.add(g.giftName);
      if (g.status === 'Đã tặng') s.given++; else s.open++;
      if (isOverdue(g)) s.overdue++;
      if (g.status === 'Chưa tặng' && !g.schedDate) s.unsched++;
    });
    return [...m.values()];
  }, [data, cat.all]); // eslint-disable-line react-hooks/exhaustive-deps
  const sumCols = (label) => [
    { key: 'k', label, value: (s) => s.name, render: (s) => <b>{s.name}</b> },
    { key: 'total', label: 'Cần tặng', num: true, value: (s) => s.total },
    { key: 'given', label: 'Đã tặng', num: true, value: (s) => s.given, render: (s) => <span style={{ color: 'var(--green)' }}>{s.given}</span> },
    { key: 'open', label: 'Chưa tặng', num: true, value: (s) => s.open, render: (s) => <span style={{ color: 'var(--amber)' }}>{s.open}</span> },
    { key: 'unsched', label: 'Chưa lên lịch', num: true, value: (s) => s.unsched },
    { key: 'overdue', label: 'Quá hạn', num: true, value: (s) => s.overdue, render: (s) => <span style={{ color: s.overdue ? 'var(--red)' : undefined }}>{s.overdue}</span> },
    { key: 'pct', label: 'Hoàn thành', value: (s) => pct(s.given, s.total), sort: (s) => (s.total ? s.given / s.total : 0), render: (s) => <div className="gift-bar"><div className="progress"><div style={{ width: pct(s.given, s.total) }} /></div><span>{pct(s.given, s.total)}</span></div> },
    { key: 'cost', label: 'Giá trị quà (đ)', num: true, value: (s) => Math.round(s.cost), render: (s) => fmtInt(s.cost) },
  ];

  const listCols = [
    { key: 'pick', label: '☑ Chọn', value: () => '', render: (g) => (canEdit(g) ? <input type="checkbox" checked={picked.has(g.id)} onChange={() => togglePick(g.id)} /> : null) },
    { key: 'staff', label: 'Nhân viên sale', value: (g) => nameOf(g.ownerEmail), hidden: !acc.viewAll },
    { key: 'campaign', label: 'Dịp tặng quà', value: (g) => g.campaign || '' },
    { key: 'code', label: 'Mã KH', nowrap: true, value: (g) => g.customerCode || '', render: (g) => g.customerCode || <span className="badge blue" title="Khách đang tiếp cận, chưa có mã">Đang tiếp cận</span> },
    { key: 'name', label: 'Tên khách hàng', value: (g) => g.customerName || '', render: (g) => <b>{g.customerName}</b> },
    { key: 'gift', label: 'Gói quà', value: (g) => g.giftName || '' },
    { key: 'items', label: 'Gồm', value: (g) => packageText(pkgOf(g)), hidden: true },
    { key: 'value', label: 'Giá trị (đ)', num: true, value: (g) => packageValue(pkgOf(g)), render: (g) => fmtInt(packageValue(pkgOf(g))), hidden: true },
    { key: 'plan', label: 'Hạn tặng', nowrap: true, value: (g) => fmtDate(g.planDate), sort: (g) => g.planDate || '' },
    { key: 'sched', label: 'Lịch tặng (sale hẹn)', nowrap: true, value: (g) => fmtDate(g.schedDate), sort: (g) => g.schedDate || '',
      render: (g) => (canEdit(g) && g.status === 'Chưa tặng'
        ? <input type="date" className={'sched-input' + (isLate(g) ? ' late' : '')} value={g.schedDate || ''} max={g.planDate || undefined} onChange={(e) => setSched(g, e.target.value)} />
        : fmtDate(g.schedDate)) },
    { key: 'date', label: 'Ngày đã tặng', nowrap: true, value: (g) => fmtDate(g.giftDate), sort: (g) => g.giftDate || '' },
    { key: 'status', label: 'Tình trạng', value: statusText, render: statusBadge },
    { key: 'note', label: 'Ghi chú', value: (g) => g.note || '' },
    ...fieldColumns(cf),
  ];

  const doExport = () => exportSheets(`QuaTang_${campaign || 'TatCa'}_${today()}`, {
    'Danh sách': rows.map((g) => ({
      'Nhân viên': nameOf(g.ownerEmail), 'Dịp tặng quà': g.campaign || '', 'Mã KH': g.customerCode || '', 'Tên khách hàng': g.customerName,
      'Gói quà': g.giftName || '', 'Gồm': packageText(pkgOf(g)), 'Giá trị (đ)': packageValue(pkgOf(g)), 'Hạn tặng': fmtDate(g.planDate), 'Lịch tặng (sale hẹn)': fmtDate(g.schedDate),
      'Ngày đã tặng': fmtDate(g.giftDate), 'Tình trạng': statusText(g), 'Ghi chú': g.note || '',
    })),
    'Theo nhân viên': [
      ...byStaff.map((s) => ({ 'Nhân viên': s.name, 'Cần tặng': s.total, 'Đã tặng': s.given, 'Chưa tặng': s.open, 'Quá hạn': s.overdue, 'Hoàn thành': pct(s.given, s.total), 'Giá trị quà (đ)': Math.round(s.cost) })),
      { 'Nhân viên': 'TỔNG', 'Cần tặng': total, 'Đã tặng': given, 'Chưa tặng': notGiven, 'Quá hạn': overdue, 'Hoàn thành': pct(given, total), 'Giá trị quà (đ)': Math.round(cost) },
    ],
  });

  if (!acc.show) return <div className="card"><h2>🎁 Quà tặng khách hàng</h2><p>Bạn chưa được cấp quyền xem mục này. Quyền: tài khoản Kinh doanh app kho, hoặc Phân quyền nhân sự "Menu Quà tặng khách hàng".</p></div>;

  return (
    <>
      <div className="page-head">
        <h1>🎁 Quà tặng khách hàng</h1>
        <div className="actions">
          <button className="btn" onClick={() => setShowHelp((v) => !v)}>{showHelp ? 'Ẩn hướng dẫn' : '❔ Hướng dẫn'}</button>
          <button className="btn" onClick={doExport}>⬇ Excel tổng hợp</button>
          {acc.canCreate && <button className="btn primary" onClick={() => setCreating(true)}>＋ Tạo danh sách tặng quà</button>}
        </div>
      </div>
      <ErrorBox error={error || cat.error} />

      <div className={'gift-layout' + (showHelp ? '' : ' no-help')}>
        <div className="gift-main">
          <div className="filters">
            <Select value={campaign} onChange={(e) => setCampaign(e.target.value)} searchable>
              <option value="">Tất cả dịp tặng quà</option>
              {campaigns.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
            {acc.viewAll && (
              <Select value={staff} onChange={(e) => { setStaff(e.target.value); setPicked(new Set()); }} searchable>
                <option value="">Tất cả nhân viên sale</option>
                {staffs.map((s) => <option key={s.email} value={s.email}>{s.name}</option>)}
              </Select>
            )}
          </div>
          <div className="stats">
            <Stat label="Tổng khách cần tặng" value={fmtInt(total)} sub={cost ? `Giá trị quà ${fmtInt(cost)} đ` : undefined} onClick={() => { setTab('list'); setStatus(''); }} active={tab === 'list' && !status} />
            <Stat label="Đã tặng" value={fmtInt(given)} sub={`Hoàn thành ${pct(given, total)}`} tone="green" onClick={() => { setTab('list'); setStatus('Đã tặng'); }} active={status === 'Đã tặng'} />
            <Stat label="Chưa tặng" value={fmtInt(notGiven)} tone="amber" onClick={() => { setTab('list'); setStatus('Chưa tặng'); }} active={status === 'Chưa tặng'} />
            <Stat label="Chưa lên lịch" value={fmtInt(unscheduled)} sub="Chưa hẹn ngày đi tặng" onClick={() => { setTab('list'); setStatus('Chưa lên lịch'); }} active={status === 'Chưa lên lịch'} />
            <Stat label="Quá hạn tặng" value={fmtInt(overdue)} sub="Chưa tặng, đã qua hạn tặng" tone="red" onClick={() => { setTab('list'); setStatus('Quá hạn'); }} active={status === 'Quá hạn'} />
          </div>
          {total > 0 && <div className="progress gift-progress"><div style={{ width: pct(given, total) }} /></div>}

          <Tabs value={tab} onChange={setTab} tabs={[['list', '📋 Danh sách tặng quà'], ['day', '📅 Kế hoạch theo ngày'], ['staff', '📊 Theo nhân viên'], ['campaign', '🎉 Theo dịp'], ['catalog', '🎁 Dịp & gói quà']]} />

          {tab === 'list' && <>
            {picked.size > 0 && (
              <div className="gift-bulk">
                Đã chọn <b>{picked.size}</b> khách
                {pickedOpen.length > 0 && <button className="btn sm" onClick={() => setScheduling(pickedOpen)}>📅 Lên lịch tặng ({pickedOpen.length})</button>}
                {pickedOpen.length > 0 && <button className="btn primary sm" onClick={() => setDoneFor(pickedOpen)}>✓ Đánh dấu đã tặng ({pickedOpen.length})</button>}
                <button className="btn danger sm" disabled={deleting} onClick={bulkDelete}>🗑 Xóa {pickedRows.length} khách đã chọn</button>
                <button className="btn sm" onClick={() => setPicked(new Set())}>Bỏ chọn</button>
              </div>
            )}
            <DataTable id="gifts_list" rows={rows} columns={listCols} exportName={`QuaTang_DanhSach_${today()}`} rowClass={(g) => (g.status === 'Hủy' ? 'muted' : '')}
              empty={data.length ? 'Không có khách nào khớp bộ lọc' : 'Chưa có danh sách tặng quà. Bấm "＋ Tạo danh sách tặng quà" để bắt đầu.'}
              toolbar={<>
                <label className="small"><input type="checkbox" checked={allPicked} onChange={toggleAll} /> Chọn tất cả đang lọc</label>
                <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">Tất cả tình trạng</option>
                  {GIFT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  <option value="Chưa lên lịch">Chưa lên lịch</option>
                  <option value="Trễ hẹn">Trễ hẹn</option>
                  <option value="Quá hạn">Quá hạn tặng</option>
                </Select>
                <input placeholder="Tìm mã / tên khách, quà…" value={q} onChange={(e) => setQ(e.target.value)} />
              </>}
              actions={(g) => (canEdit(g) ? <>
                {g.status === 'Chưa tặng' && <button className="btn sm primary" onClick={() => setDoneFor([g])}>✓ Đã tặng</button>}
                {g.status === 'Đã tặng' && <button className="btn sm" onClick={() => undo(g)}>Hoàn tác</button>}{' '}
                <button className="btn sm" onClick={() => setEdit(g)}>✏ Sửa</button>{' '}
                <button className="btn sm danger" onClick={() => delOne(g)}>Xóa</button>
              </> : null)} />
          </>}
          {tab === 'day' && <DayPlan data={scoped} showStaff={acc.viewAll} nameOf={nameOf} canEdit={canEdit} onDone={(list) => setDoneFor(list)} onSched={setSched} />}
          {tab === 'staff' && <DataTable id="gifts_staff" rows={byStaff} rowKey={(s) => s.k} exportName={`QuaTang_TheoNhanVien_${today()}`} columns={sumCols('Nhân viên sale')}
            actions={(s) => <button className="btn sm" onClick={() => { if (acc.viewAll) setStaff(s.k); setStatus(''); setTab('list'); }}>Xem khách</button>} />}
          {tab === 'campaign' && <DataTable id="gifts_campaign" rows={byCampaign} rowKey={(s) => s.k} exportName={`QuaTang_TheoDip_${today()}`}
            columns={[...sumCols('Dịp tặng quà'), { key: 'gifts', label: 'Gói quà', value: (s) => [...s.gifts].join(', ') }]}
            actions={(s) => <button className="btn sm" onClick={() => { setCampaign(s.k === '(không có dịp)' ? '' : s.k); setStatus(''); setTab('list'); }}>Xem khách</button>} />}
          {tab === 'catalog' && <GiftCatalog campaigns={cat.all} gifts={data} editable={acc.manage} />}
        </div>
        {showHelp && <HelpPanel onClose={() => setShowHelp(false)} />}
      </div>

      {creating && <CreateListModal onClose={() => setCreating(false)} existing={data} catalog={cat.list} acc={acc} staffs={staffs} nameOf={nameOf} profile={profile} />}
      {edit && <EditGiftModal initial={edit} onClose={() => setEdit(null)} catalog={cat.list} cf={cf} />}
      {scheduling && <ScheduleModal items={scheduling} onClose={(ok) => { setScheduling(null); if (ok) setPicked(new Set()); }} />}
      {doneFor && <MarkDoneModal items={doneFor} onClose={(ok) => { setDoneFor(null); if (ok) setPicked(new Set()); }} />}
    </>
  );
}

// ---------- Chọn dịp / gói quà (ô tìm kiếm + nút ＋ thêm nhanh) ----------
export function CampaignPicker({ campaigns, value, onChange }) {
  const { email } = useApp();
  const acc = useGiftAccess();
  const add = async (typed) => {
    const name = typeof typed === 'string' && typed ? typed : window.prompt('Tên dịp tặng quà mới (VD: Quà tặng khách Tết Dương lịch 2027):', '');
    if (!name || !name.trim()) return;
    const exist = campaigns.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (exist) return onChange(exist.name, exist);
    const data = { name: name.trim(), active: true, planDate: '', packages: [], note: '', createdBy: email, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email };
    try { const ref = await addDoc(collection(db, 'giftCampaigns'), data); onChange(data.name, { id: ref.id, ...data }); } catch (e) { window.alert(e.message); }
  };
  const rename = async () => {
    const name = window.prompt(`Sửa tên dịp "${value}" thành:\n(Mọi khách đã chọn dịp này được cập nhật theo. Nhập trùng tên dịp khác để gộp.)`, value);
    if (!name || !name.trim() || name.trim() === value) return;
    const campaign = campaigns.find((c) => c.name === value);
    const target = campaigns.find((c) => c !== campaign && c.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (target && !window.confirm(`Đã có dịp "${target.name}". Gộp toàn bộ khách của "${value}" vào dịp này?`)) return;
    try {
      const res = await renameCampaign({ campaign, oldName: value, newName: name, email, target });
      window.alert(`Đã ${res.merged ? 'gộp' : 'đổi tên'} dịp và cập nhật ${res.count} khách.`);
      onChange(target ? target.name : name.trim(), target || campaign);
    } catch (e) { window.alert(e.message); }
  };
  return (
    <div className="select-add">
      <Select value={value || ''} onChange={(e) => onChange(e.target.value, campaigns.find((c) => c.name === e.target.value))} searchable allowNew={add}>
        <option value="">-- Chọn dịp tặng quà --</option>
        {campaigns.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
        {value && !campaigns.some((c) => c.name === value) && <option value={value}>{value}</option>}
      </Select>
      <button type="button" className="btn sm plus" title="Thêm dịp tặng quà mới" onClick={() => add()}>＋</button>
      {acc.manage && value && <button type="button" className="btn sm" title="Sửa tên dịp — đồng bộ cho mọi khách đã chọn dịp này" onClick={rename}>✏️</button>}
    </div>
  );
}

export function PackagePicker({ campaign, value, onChange }) {
  const { email } = useApp();
  const pkgs = campaign?.packages || [];
  const add = async (typed) => {
    if (!campaign?.id) return window.alert('Chọn dịp tặng quà trước.');
    const name = typeof typed === 'string' && typed ? typed : window.prompt(`Tên gói quà mới cho "${campaign.name}" (VD: Giỏ quà A – khách lớn):`, '');
    if (!name || !name.trim()) return;
    const ex = pkgs.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (ex) return onChange(ex.name);
    const p = { id: rid(), name: name.trim(), items: [] };
    try { await updateDoc(doc(db, 'giftCampaigns', campaign.id), { packages: [...pkgs, p], updatedAt: serverTimestamp(), updatedBy: email }); onChange(p.name); } catch (e) { window.alert(e.message); }
  };
  const cur = pkgs.find((p) => p.name === value);
  return (
    <div>
      <div className="select-add">
        <Select value={value || ''} onChange={(e) => onChange(e.target.value)} searchable allowNew={add}>
          <option value="">-- Chọn gói quà --</option>
          {pkgs.map((p) => <option key={p.id} value={p.name}>{p.name}{packageValue(p) ? ` (${fmtInt(packageValue(p))} đ)` : ''}</option>)}
          {value && !cur && <option value={value}>{value}</option>}
        </Select>
        <button type="button" className="btn sm plus" title="Thêm gói quà mới" onClick={() => add()}>＋</button>
      </div>
      {cur && (cur.items || []).length > 0 && <div className="small" style={{ marginTop: 4 }}>Gồm: {packageText(cur)}{packageValue(cur) ? ` · ${fmtInt(packageValue(cur))} đ/khách` : ''}</div>}
      {cur && !(cur.items || []).length && <div className="small" style={{ marginTop: 4 }}>Nội dung gói quà do phòng Giám đốc cập nhật ở thẻ "Dịp & gói quà".</div>}
    </div>
  );
}

// ---------- Tạo danh sách: chọn khách từ danh mục Khách hàng (app kho) + khách đang tiếp cận ----------
const MAX_ROWS = 500;
function CreateListModal({ onClose, existing, catalog, acc, staffs, nameOf, profile }) {
  const wh = useWhApp();
  const { email } = useApp();
  const ok = !!wh.allowed;
  const partners = usePartnerRows(ok);
  const prospects = useProspects(ok);
  const [owner, setOwner] = useState(acc.editAll ? '' : email);
  const [campaign, setCampaign] = useState('');
  const camp = catalog.find((c) => c.name === campaign);
  const [planDate, setPlanDate] = useState('');
  const [giftName, setGiftName] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Khách: { key, code, name, taxCode, kind, sales[] }
  const customers = useMemo(() => {
    const out = partners.rows.filter((r) => r.isCustomer && r.status !== 'inactive').map((r) => ({
      key: `C:${r.code}`, code: r.code, name: r.name || r._soldto?.name || r.code, taxCode: r.taxCode || '', kind: 'Đã chốt đơn', sales: customerSales(r._soldto || {}),
    }));
    prospects.rows.filter((p) => (p.status || 'open') === 'open').forEach((p) => out.push({
      key: `P:${p.id}`, code: '', name: p.name || '', taxCode: p.taxCode || '', kind: 'Đang tiếp cận', sales: p.owner ? [String(p.owner).toLowerCase()] : [],
    }));
    return out;
  }, [partners.rows, prospects.rows]);
  const ownerOf = (c) => (!acc.editAll ? email : owner || c.sales[0] || email);
  const already = useMemo(() => new Set(existing.filter((g) => (g.campaign || '') === campaign.trim() && g.status !== 'Hủy').map(giftKey)), [existing, campaign]);
  const list = useMemo(() => {
    const k = norm(q);
    return customers
      .filter((c) => !type || c.kind === type)
      .filter((c) => !owner || c.sales.includes(owner) || (!acc.editAll && !c.sales.length))
      .filter((c) => !k || norm(`${c.code} ${c.name} ${c.taxCode}`).includes(k))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi'));
  }, [customers, q, type, owner, acc.editAll]);
  const shown = list.slice(0, MAX_ROWS);
  const selectable = list.filter((c) => !already.has(c.key));
  const allOn = selectable.length > 0 && selectable.every((c) => sel.has(c.key));
  const toggle = (k) => setSel((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const toggleAll = () => setSel((p) => { const n = new Set(p); selectable.forEach((c) => (allOn ? n.delete(c.key) : n.add(c.key))); return n; });

  const submit = async () => {
    if (!campaign.trim()) return setErr('Chọn dịp tặng quà (hoặc bấm ＋ để thêm).');
    if (!planDate) return setErr('Chọn hạn tặng (hạn chót phải tặng xong).');
    const chosen = customers.filter((c) => sel.has(c.key) && !already.has(c.key));
    if (!chosen.length) return setErr('Chưa chọn khách hàng nào.');
    setBusy(true); setErr('');
    try {
      for (let i = 0; i < chosen.length; i += 400) {
        const b = writeBatch(db);
        chosen.slice(i, i + 400).forEach((c) => {
          const ownerEmail = ownerOf(c);
          b.set(doc(collection(db, 'gifts')), {
            ownerEmail, ownerName: nameOf(ownerEmail) || ownerEmail,
            customerKey: c.key, customerId: c.key.slice(2), customerCode: c.code, customerName: c.name, customerKind: c.kind,
            campaign: campaign.trim(), campaignId: camp?.id || '', giftName: giftName.trim(), planDate, schedDate: '', giftDate: '', status: 'Chưa tặng', note: '',
            createdAt: serverTimestamp(), createdBy: profile.email, updatedAt: serverTimestamp(), updatedBy: profile.email,
          });
        });
        await b.commit();
      }
      onClose();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  return (
    <Modal title="Tạo danh sách tặng quà" onClose={onClose} wide>
      <div className="form-grid">
        <Field label="Dịp tặng quà" required>
          <CampaignPicker campaigns={catalog} value={campaign} onChange={(name, c) => { setCampaign(name); setGiftName(''); if (c?.planDate && !planDate) setPlanDate(c.planDate); }} />
        </Field>
        <Field label="Hạn tặng (hạn chót)" required hint="Ngày cụ thể đi tặng từng khách: lên lịch sau ở cột Lịch tặng"><input type="date" value={planDate} onChange={(e) => setPlanDate(e.target.value)} /></Field>
        <Field label="Gói quà"><PackagePicker campaign={camp} value={giftName} onChange={setGiftName} /></Field>
        {acc.editAll && (
          <Field label="Khách của nhân viên sale" hint="Để trống: mỗi khách giao cho sale đang phụ trách khách đó">
            <Select value={owner} onChange={(e) => { setOwner(e.target.value); setSel(new Set()); }} searchable>
              <option value="">Tất cả nhân viên</option>
              {staffs.map((s) => <option key={s.email} value={s.email}>{s.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
      {!ok && <div className="error-box" style={{ marginTop: 10 }}>Tài khoản chưa có quyền app kho nên không đọc được danh mục Khách hàng.</div>}
      <div className="filters" style={{ marginTop: 10 }}>
        <input placeholder="Tìm mã / tên / MST…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Tất cả khách</option>
          <option value="Đã chốt đơn">Đã chốt đơn (có mã)</option>
          <option value="Đang tiếp cận">Đang tiếp cận</option>
        </Select>
        <label className="small"><input type="checkbox" checked={allOn} onChange={toggleAll} /> Chọn tất cả ({fmtInt(selectable.length)})</label>
        <span className="small">Đã chọn <b>{fmtInt(sel.size)}</b> / {fmtInt(list.length)} khách</span>
      </div>
      <div className="table-wrap" style={{ maxHeight: '45vh', overflowY: 'auto' }}>
        {partners.loading ? <div className="empty">Đang tải khách hàng…</div> : list.length === 0 ? <Empty text="Không có khách hàng" /> : (
          <table>
            <thead><tr>
              <th></th><th>Mã KH</th><th>Tên khách hàng</th><th>MST</th><th>Loại</th>{acc.editAll && <th>Sale phụ trách</th>}<th></th>
            </tr></thead>
            <tbody>
              {shown.map((c) => {
                const has = already.has(c.key);
                return (
                  <tr key={c.key} className={has ? 'muted' : ''}>
                    <td><input type="checkbox" disabled={has} checked={has || sel.has(c.key)} onChange={() => toggle(c.key)} /></td>
                    <td className="nowrap">{c.code}</td><td>{c.name}</td><td className="nowrap">{c.taxCode}</td><td>{c.kind}</td>
                    {acc.editAll && <td>{c.sales.map(nameOf).join(', ')}</td>}
                    <td>{has && <span className="badge blue">Đã có trong dịp này</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {list.length > MAX_ROWS && <div className="small" style={{ padding: 8 }}>Đang hiện {MAX_ROWS}/{fmtInt(list.length)} khách — gõ tìm để thu hẹp ("Chọn tất cả" vẫn chọn đủ {fmtInt(selectable.length)} khách đang lọc).</div>}
      </div>
      {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
      <div className="form-actions">
        <button className="btn" onClick={onClose}>Hủy</button>
        <button className="btn primary" disabled={busy || !sel.size} onClick={submit}>{busy ? 'Đang tạo…' : `Tạo danh sách (${fmtInt(sel.size)} khách)`}</button>
      </div>
    </Modal>
  );
}

function MarkDoneModal({ items, onClose }) {
  const { email } = useApp();
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      for (let i = 0; i < items.length; i += 400) {
        const b = writeBatch(db);
        items.slice(i, i + 400).forEach((g) => b.update(doc(db, 'gifts', g.id), {
          status: 'Đã tặng', giftDate: date, ...(note.trim() ? { note: note.trim() } : {}), updatedAt: serverTimestamp(), updatedBy: email,
        }));
        await b.commit();
      }
      onClose(true);
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={items.length === 1 ? `Hoàn thành tặng quà · ${items[0].customerName}` : `Hoàn thành tặng quà · ${items.length} khách`} onClose={() => onClose(false)}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Ngày tặng khách" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label="Ghi chú (không bắt buộc)" full><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: Giao tận tay chị Lan – phòng mua hàng" /></Field>
        </div>
        {items.length > 1 && <div className="small" style={{ marginTop: 8 }}>{items.map((g) => g.customerName).join(', ')}</div>}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => onClose(false)}>Hủy</button>
          <button className="btn primary" disabled={busy}>✓ Xác nhận đã tặng</button>
        </div>
      </form>
    </Modal>
  );
}

function EditGiftModal({ initial, onClose, catalog, cf }) {
  const { email } = useApp();
  const [f, setF] = useState({ campaign: '', giftName: '', planDate: '', giftDate: '', status: 'Chưa tặng', note: '', custom: {}, ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    if (!f.campaign.trim()) return setErr('Chọn dịp tặng quà.');
    if (f.status === 'Đã tặng' && !f.giftDate) return setErr('Đã tặng thì cần nhập ngày tặng khách.');
    setBusy(true); setErr('');
    try {
      await updateDoc(doc(db, 'gifts', f.id), {
        campaign: f.campaign.trim(), campaignId: catalog.find((c) => c.name === f.campaign)?.id || f.campaignId || '', giftName: (f.giftName || '').trim(),
        planDate: f.planDate, schedDate: f.schedDate || '', giftDate: f.status === 'Đã tặng' ? f.giftDate : '', status: f.status, note: (f.note || '').trim(),
        custom: f.custom || {}, updatedAt: serverTimestamp(), updatedBy: email,
      });
      onClose();
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={`Sửa · ${f.customerCode ? f.customerCode + ' – ' : ''}${f.customerName}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Dịp tặng quà" required>
            <CampaignPicker campaigns={catalog} value={f.campaign} onChange={(name, c) => setF({ ...f, campaign: name, campaignId: c?.id || '', giftName: f.campaign === name ? f.giftName : '' })} />
          </Field>
          <Field label="Gói quà"><PackagePicker campaign={catalog.find((c) => c.name === f.campaign)} value={f.giftName} onChange={(v) => setF({ ...f, giftName: v })} /></Field>
          <Field label="Hạn tặng" required><input type="date" value={f.planDate} onChange={set('planDate')} required /></Field>
          <Field label="Lịch tặng (ngày hẹn đi tặng)"><input type="date" value={f.schedDate || ''} onChange={set('schedDate')} /></Field>
          <Field label="Tình trạng">
            <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, giftDate: e.target.value === 'Đã tặng' ? (f.giftDate || today()) : f.giftDate })}>
              {GIFT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          {f.status === 'Đã tặng' && <Field label="Ngày tặng khách" required><input type="date" value={f.giftDate} onChange={set('giftDate')} required /></Field>}
          <Field label="Ghi chú" full><textarea rows={2} value={f.note} onChange={set('note')} /></Field>
          <CustomInputs fields={cf} value={f.custom || {}} onChange={(custom) => setF({ ...f, custom })} entity="gifts" />
        </div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button className="btn primary" disabled={busy}>Lưu</button>
        </div>
      </form>
    </Modal>
  );
}

function ScheduleModal({ items, onClose }) {
  const { email } = useApp();
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const late = items.filter((g) => g.planDate && date > g.planDate).length;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      for (let i = 0; i < items.length; i += 400) {
        const b = writeBatch(db);
        items.slice(i, i + 400).forEach((g) => b.update(doc(db, 'gifts', g.id), { schedDate: date, updatedAt: serverTimestamp(), updatedBy: email }));
        await b.commit();
      }
      onClose(true);
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };
  return (
    <Modal title={`Lên lịch tặng · ${items.length} khách`} onClose={() => onClose(false)}>
      <form onSubmit={submit}>
        <Field label="Ngày đi tặng" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
        {late > 0 && <div className="error-box" style={{ marginTop: 8 }}>⚠ {late} khách có hạn tặng trước ngày này.</div>}
        <div className="small" style={{ marginTop: 8 }}>{items.map((g) => g.customerName).join(', ')}</div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => onClose(false)}>Hủy</button>
          <button className="btn primary" disabled={busy}>📅 Lưu lịch</button>
        </div>
      </form>
    </Modal>
  );
}

// Kế hoạch theo ngày: hôm nay tặng ai, ai trễ hẹn, đã tặng được bao nhiêu (theo từng sale với người xem tất cả)
function DayPlan({ data, showStaff, nameOf, canEdit, onDone, onSched }) {
  const [day, setDay] = useState(today());
  const active = data.filter((g) => g.status !== 'Hủy');
  const due = active.filter((g) => g.status === 'Chưa tặng' && g.schedDate === day);
  const late = active.filter((g) => g.status === 'Chưa tặng' && g.schedDate && g.schedDate < day);
  const doneDay = active.filter((g) => g.status === 'Đã tặng' && g.giftDate === day);
  const plannedDay = active.filter((g) => g.schedDate === day);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today(), i));
  const byStaff = useMemo(() => {
    const m = new Map();
    const get = (e) => { if (!m.has(e)) m.set(e, { e, name: nameOf(e) || e, plan: 0, done: 0, open: 0, late: 0, unsched: 0 }); return m.get(e); };
    active.forEach((g) => {
      const s = get(g.ownerEmail || '');
      if (g.schedDate === day) { s.plan++; if (g.status === 'Chưa tặng') s.open++; }
      if (g.status === 'Đã tặng' && g.giftDate === day) s.done++;
      if (g.status === 'Chưa tặng' && g.schedDate && g.schedDate < day) s.late++;
      if (g.status === 'Chưa tặng' && !g.schedDate) s.unsched++;
    });
    return [...m.values()].filter((s) => s.plan || s.done || s.late || s.unsched);
  }, [active, day, nameOf]);
  const cols = (kind) => [
    { key: 'staff', label: 'Nhân viên sale', value: (g) => nameOf(g.ownerEmail), hidden: !showStaff },
    { key: 'code', label: 'Mã KH', nowrap: true, value: (g) => g.customerCode || '' },
    { key: 'name', label: 'Tên khách hàng', value: (g) => g.customerName || '' },
    { key: 'campaign', label: 'Dịp / Gói quà', value: (g) => `${g.campaign || ''}${g.giftName ? ' · ' + g.giftName : ''}` },
    { key: 'plan', label: 'Hạn tặng', nowrap: true, value: (g) => fmtDate(g.planDate), sort: (g) => g.planDate || '', render: (g) => <span style={{ color: isOverdue(g, day) ? 'var(--red)' : undefined }}>{fmtDate(g.planDate)}</span> },
    kind === 'done'
      ? { key: 'note', label: 'Ghi chú', value: (g) => g.note || '' }
      : { key: 'sched', label: 'Lịch tặng', nowrap: true, value: (g) => fmtDate(g.schedDate), render: (g) => (canEdit(g) ? <input type="date" className={'sched-input' + (kind === 'late' ? ' late' : '')} value={g.schedDate || ''} onChange={(e) => onSched(g, e.target.value)} /> : fmtDate(g.schedDate)) },
  ];
  const act = (kind) => (kind === 'done' ? undefined : (g) => (canEdit(g) ? <button className="btn sm primary" onClick={() => onDone([g])}>✓ Đã tặng</button> : null));
  return (
    <div>
      <div className="day-strip">
        <button className="btn sm" onClick={() => setDay(addDays(day, -1))}>◀</button>
        <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <button className="btn sm" onClick={() => setDay(addDays(day, 1))}>▶</button>
        {day !== today() && <button className="btn sm" onClick={() => setDay(today())}>Hôm nay</button>}
        <div className="day-chips">
          {days.map((d) => {
            const n = active.filter((g) => g.status === 'Chưa tặng' && g.schedDate === d).length;
            return <button key={d} className={'chip' + (d === day ? ' on' : '')} onClick={() => setDay(d)}>{d === today() ? 'Hôm nay' : `${wd(d)} ${d.slice(8)}/${d.slice(5, 7)}`} · <b>{n}</b></button>;
          })}
        </div>
      </div>
      <div className="stats">
        <Stat label={`Hẹn tặng ${fmtDate(day)}`} value={fmtInt(plannedDay.length)} />
        <Stat label="Đã tặng trong ngày" value={fmtInt(doneDay.length)} sub={`Đạt ${pct(plannedDay.filter((g) => g.status === 'Đã tặng').length, plannedDay.length)} kế hoạch`} tone="green" />
        <Stat label="Còn phải tặng" value={fmtInt(due.length)} tone="amber" />
        <Stat label="Trễ hẹn từ trước" value={fmtInt(late.length)} sub="Hẹn ngày trước, chưa tặng" tone="red" />
      </div>
      {showStaff && byStaff.length > 0 && <>
        <h3 className="gift-h">Báo cáo ngày theo nhân viên</h3>
        <DataTable id="gifts_day_staff" rows={byStaff} rowKey={(s) => s.e} exportName={`QuaTang_Ngay_${day}`} columns={[
          { key: 'name', label: 'Nhân viên sale', value: (s) => s.name },
          { key: 'plan', label: 'Hẹn tặng', num: true, value: (s) => s.plan },
          { key: 'done', label: 'Đã tặng trong ngày', num: true, value: (s) => s.done, render: (s) => <span style={{ color: 'var(--green)' }}>{s.done}</span> },
          { key: 'open', label: 'Còn phải tặng', num: true, value: (s) => s.open, render: (s) => <span style={{ color: 'var(--amber)' }}>{s.open}</span> },
          { key: 'late', label: 'Trễ hẹn', num: true, value: (s) => s.late, render: (s) => <span style={{ color: s.late ? 'var(--red)' : undefined }}>{s.late}</span> },
          { key: 'unsched', label: 'Chưa lên lịch', num: true, value: (s) => s.unsched },
        ]} />
      </>}
      <h3 className="gift-h">Cần tặng ngày {fmtDate(day)} ({due.length})</h3>
      <DataTable id="gifts_day_due" rows={due} columns={cols('due')} actions={act('due')} empty="Không có khách hẹn tặng ngày này" />
      {late.length > 0 && <><h3 className="gift-h" style={{ color: 'var(--red)' }}>Trễ hẹn – chưa tặng ({late.length})</h3>
        <DataTable id="gifts_day_late" rows={late} columns={cols('late')} actions={act('late')} /></>}
      <h3 className="gift-h" style={{ color: 'var(--green)' }}>Đã tặng ngày {fmtDate(day)} ({doneDay.length})</h3>
      <DataTable id="gifts_day_done" rows={doneDay} columns={cols('done')} empty="Chưa có" />
    </div>
  );
}

function HelpPanel({ onClose }) {
  return (
    <aside className="gift-help card">
      <div className="row-between"><b>📘 Hướng dẫn sử dụng</b><button className="btn ghost sm" onClick={onClose}>✕</button></div>
      <h4>1. Tạo danh sách tặng quà (sale)</h4>
      <ol>
        <li>Bấm <b>＋ Tạo danh sách tặng quà</b>.</li>
        <li>Chọn <b>Dịp tặng quà</b> và <b>Gói quà</b> (gõ để tìm; chưa có thì bấm <b>＋</b>). Nhập <b>Hạn tặng</b> — hạn chót phải tặng xong.</li>
        <li>Bảng bên dưới là <b>khách hàng bạn phụ trách</b>: khách đã chốt đơn (danh mục Khách hàng) và khách đang tiếp cận. Gõ tìm, tích chọn từng khách hoặc "Chọn tất cả".</li>
        <li>Bấm <b>Tạo danh sách</b>. Khách đã có trong cùng dịp hiện "Đã có trong dịp này", không tạo trùng.</li>
      </ol>
      <h4>2. Lên kế hoạch tặng</h4>
      <ol>
        <li>Cột <b>Lịch tặng</b>: chọn ngày sẽ đi tặng (trước hạn tặng). Nhiều khách cùng ngày: tích chọn → <b>📅 Lên lịch tặng</b>.</li>
        <li>Thẻ <b>📅 Kế hoạch theo ngày</b>: hôm nay cần tặng ai, khách trễ hẹn, khách đã tặng trong ngày.</li>
      </ol>
      <h4>3. Hoàn thành tặng quà</h4>
      <ol>
        <li>Bấm <b>✓ Đã tặng</b> ở dòng khách, chọn ngày tặng, thêm ghi chú nếu cần.</li>
        <li>Nhiều khách: tích chọn → <b>✓ Đánh dấu đã tặng</b>. Bấm nhầm → <b>Hoàn tác</b>.</li>
      </ol>
      <h4>4. Tình trạng</h4>
      <p><span className="badge amber">Chưa tặng</span> · <span className="badge red">trễ hẹn</span> qua ngày hẹn · <span className="badge red">quá hạn</span> qua hạn tặng · <span className="badge green">Đã tặng</span> · <span className="badge">Hủy</span> không tặng nữa (không tính báo cáo; đổi ở ✏ Sửa).</p>
      <h4>5. Báo cáo &amp; dịp quà</h4>
      <p>Bấm ô số liệu để lọc nhanh. Thẻ <b>Theo nhân viên</b> / <b>Theo dịp</b> cho tiến độ và giá trị quà. Mỗi bảng có <b>⚙ Cột</b> (ẩn/hiện, kéo đổi thứ tự), <b>🔍 Tìm kiếm nâng cao</b>, <b>⬇ Excel</b>. Phòng Giám đốc khai báo nội dung + giá trị gói quà ở thẻ <b>🎁 Dịp &amp; gói quà</b> (có File mẫu / Nhập / Xuất Excel).</p>
    </aside>
  );
}
