import Select from '../../../components/Select';
import { useEffect, useMemo, useState } from 'react';
import { collection, doc, onSnapshot, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useSaleKgByMonth } from '../lib/whSales';
import { useQuery } from '../lib/hooks';
import { useBookings, useLeaves } from '../lib/pending';
import { audit } from '../lib/data';
import { daysBetween, fmtDate, fmtInt, fmtNum, monthEnd, monthStart, norm, num, today, weekday } from '../lib/utils';
import { exportSheets } from '../lib/excel';
import { computeMonth } from './Attendance';
import { dayPlan } from '../lib/shifts';
import { Empty, ErrorBox, Field, Modal, Stat, Tabs } from '../components/ui';
import { CustomInputs, useFieldDefs } from '../components/Fields';

// Mặc định theo quy định áp dụng từ 01/01/2026 — Giám đốc sửa được ở tab Cài đặt lương
export const DEFAULT_PAY = {
  standardDays: 0,             // 0 = tự tính theo số ngày làm việc của tháng (theo cài đặt thứ Bảy, trừ CN)
  bhxh: 8, bhyt: 1.5, bhtn: 1, // % người lao động đóng
  personalDeduction: 15500000,
  dependentDeduction: 6200000,
  brackets: [[10000000, 5], [30000000, 10], [60000000, 20], [100000000, 30], [0, 35]], // [đến mức (0 = trở lên), %]
  // Lương doanh số sale hạt nhựa: sản lượng đã xuất trong tháng (phiếu xuất app kho)
  // đạt từ ngưỡng trở lên thì = toàn bộ số kg × đơn giá/kg; dưới ngưỡng = 0
  salesMinKg: 100000,
  salesRatePerKg: 40,
  items: [
    { code: 'PC_AN', name: 'Phụ cấp ăn trưa', kind: 'income', taxable: false, prorate: true, fixed: true },
    { code: 'PC_XANG', name: 'Phụ cấp xăng xe', kind: 'income', taxable: true, prorate: false, fixed: true },
    { code: 'PC_DT', name: 'Phụ cấp điện thoại', kind: 'income', taxable: true, prorate: false, fixed: true },
    { code: 'PC_TN', name: 'Phụ cấp trách nhiệm', kind: 'income', taxable: true, prorate: false, fixed: true },
    { code: 'THUONG', name: 'Thưởng', kind: 'income', taxable: true, prorate: false, fixed: false },
    { code: 'HOAHONG', name: 'Hoa hồng', kind: 'income', taxable: true, prorate: false, fixed: false },
    { code: 'TANGCA', name: 'Lương tăng ca', kind: 'income', taxable: true, prorate: false, fixed: false },
    { code: 'TAMUNG', name: 'Tạm ứng', kind: 'deduct', taxable: false, prorate: false, fixed: false },
    { code: 'KHAUTRU', name: 'Phạt / khấu trừ khác', kind: 'deduct', taxable: false, prorate: false, fixed: false },
  ],
};

export function pit(taxable, brackets) {
  if (taxable <= 0) return 0;
  let tax = 0; let prev = 0;
  for (const [cap, rate] of brackets) {
    const top = cap || Infinity;
    if (taxable > prev) tax += (Math.min(taxable, top) - prev) * rate / 100;
    if (taxable <= top) break;
    prev = top;
  }
  return Math.round(tax);
}

function workDays(month, config) {
  return daysBetween(`${month}-01`, monthEnd(`${month}-01`)).reduce((s, d) => {
    const wd = weekday(d);
    if (wd === 0) return s;
    if (wd === 6) return s + (config.saturday === 'full' ? 1 : config.saturday === 'half' ? 0.5 : 0);
    return s + 1;
  }, 0);
}

export const PAY_TYPES = [['standard', 'Lương + phụ cấp'], ['sale', 'Lương + phụ cấp + lương doanh số (sale hạt nhựa)']];
export function salesCommission(kg, pay) {
  return kg >= num(pay.salesMinKg) ? Math.round(kg * num(pay.salesRatePerKg)) : 0;
}

// Tính 1 dòng lương
export function calcRow(prof, att, manual, pay, std, kgSold = 0) {
  const base = num(prof?.baseSalary);
  const paidDays = att.cong + att.P + att.paidOther + att.L;
  const ratio = std ? paidDays / std : 0;
  const salary = Math.round(base * ratio);
  const items = {};
  let incomeTaxFree = 0; let incomeTaxable = 0; let deduct = 0;
  pay.items.forEach((it) => {
    const raw = it.fixed ? num(prof?.allowances?.[it.code]) : num(manual?.[it.code]);
    const v = Math.round(it.fixed && it.prorate ? raw * Math.min(1, ratio) : raw);
    items[it.code] = v;
    if (it.kind === 'deduct') deduct += v; else if (it.taxable) incomeTaxable += v; else incomeTaxFree += v;
  });
  const isSale = prof?.payType === 'sale';
  const commission = isSale ? salesCommission(kgSold, pay) : 0;
  incomeTaxable += commission;
  const gross = salary + incomeTaxable + incomeTaxFree;
  const insBase = num(prof?.insuranceSalary);
  const insurance = Math.round(insBase * (num(pay.bhxh) + num(pay.bhyt) + num(pay.bhtn)) / 100);
  const family = num(pay.personalDeduction) + num(prof?.dependents) * num(pay.dependentDeduction);
  const taxableIncome = Math.max(0, salary + incomeTaxable - insurance - family);
  const tax = pit(taxableIncome, pay.brackets);
  const net = gross - insurance - tax - deduct;
  return { base, paidDays, std, salary, items, isSale, kgSold: isSale ? kgSold : 0, commission, gross, insurance, family, taxableIncome, tax, deduct, net };
}

function usePaySettings() {
  const [pay, setPay] = useState(DEFAULT_PAY);
  useEffect(() => onSnapshot(doc(db, 'payrollSettings', 'config'), (s) => setPay({ ...DEFAULT_PAY, ...(s.exists() ? s.data() : {}) }), () => {}), []);
  return pay;
}

export default function Payroll() {
  const { can, profile } = useApp();
  const [tab, setTab] = useState('period');
  const allowed = can('payroll');
  useEffect(() => { if (allowed) audit('Xem bảng lương', 'payroll', '', profile); }, [allowed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!allowed) return (
    <><div className="page-head"><h1>💵 Bảng lương</h1></div>
      <div className="card"><p>🔒 Bạn không có quyền xem bảng lương.</p></div></>
  );
  return (
    <>
      <div className="page-head"><h1>💵 Bảng lương</h1><span className="badge red">🔒 Bảo mật – chỉ người được phân quyền</span></div>
      <Tabs value={tab} onChange={setTab} tabs={[['period', 'Kỳ lương'], ['profiles', 'Hồ sơ lương'], ['settings', 'Khoản lương & thuế']]} />
      {tab === 'period' && <Period />}
      {tab === 'profiles' && <Profiles />}
      {tab === 'settings' && <PaySettings />}
    </>
  );
}

function useProfiles() { return useQuery(() => collection(db, 'payrollProfiles'), []); }

function Period() {
  const { employees, config, profile, deptName } = useApp();
  const pay = usePaySettings();
  const { data: profiles } = useProfiles();
  const [month, setMonth] = useState(() => { const d = monthStart(); const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); });
  const [company, setCompany] = useState('');
  const [period, setPeriod] = useState(null);
  const [slip, setSlip] = useState(null);
  const [msg, setMsg] = useState('');
  const { data: att, error } = useQuery(() => query(collection(db, 'attendance'), where('month', '==', month)), [month]);
  const { data: lock } = useQuery(() => query(collection(db, 'attendanceLocks'), where('month', '==', month)), [month]);
  const { data: leaves } = useLeaves();
  // Sản lượng sale: phiếu xuất của app kho trong tháng (sale phụ trách SO)
  const { kgBy, error: shipErr } = useSaleKgByMonth(month);
  useEffect(() => onSnapshot(doc(db, 'payrollPeriods', month), (s) => setPeriod(s.exists() ? s.data() : null), () => setPeriod(null)), [month]);

  const std = num(pay.standardDays) || workDays(month, config);
  // Công chuẩn từng người theo lịch làm việc (ca nửa ngày, nghỉ thứ Bảy…), trừ khi Cài đặt lương đặt cố định
  const stdOf = (e) => num(pay.standardDays) || daysBetween(`${month}-01`, monthEnd(`${month}-01`)).reduce((s2, d) => s2 + dayPlan(e, d, { ...config, holidays: [] }).value, 0);
  const people = employees.filter((e) => e.status !== 'Đã nghỉ việc' && profiles.some((p) => p.id === e.email && num(p.baseSalary) > 0));
  const { data: trips } = useBookings();
  const { data: fixesP } = useQuery(() => query(collection(db, 'attRequests'), where('month', '==', month)), [month]);
  const attRows = useMemo(() => computeMonth(people, att, leaves, config, month, trips, [], fixesP), [people, att, leaves, config, month, trips, fixesP]);
  const closed = period?.status === 'Đã chốt' || period?.status === 'Đã trả';
  const manual = period?.manual || {};
  const rows = closed ? period.rows : attRows.map((a) => {
    const p = profiles.find((x) => x.id === a.e.email);
    return { email: a.e.email, code: a.e.code || '', name: a.e.name, company: a.e.company, dept: deptName(a.e.departmentId), cong: a.cong, P: a.P, paidOther: a.paidOther, L: a.L, KL: a.KL, pend: a.pend, bank: p?.bankAccount || '', ...calcRow(p, a, manual[a.e.email], pay, stdOf(a.e), kgBy[a.e.email] || 0) };
  });
  const view = rows.filter((r) => !company || r.company === company);
  const sum = (k) => view.reduce((s, r) => s + num(r[k]), 0);
  const manualItems = pay.items.filter((i) => !i.fixed);
  const pending = attRows.reduce((s, r) => s + r.pend, 0);

  const setManual = async (email, code, value) => {
    const next = { ...manual, [email]: { ...(manual[email] || {}), [code]: num(value) } };
    await setDoc(doc(db, 'payrollPeriods', month), { month, status: period?.status || 'Nháp', manual: next, updatedAt: serverTimestamp(), updatedBy: profile.email }, { merge: true });
  };
  const close = async () => {
    if (!lock[0]?.locked && !window.confirm('Sổ công tháng này chưa khóa. Vẫn chốt lương?')) return;
    if (!window.confirm(`Chốt bảng lương tháng ${month.slice(5)}/${month.slice(0, 4)}? Sau khi chốt số liệu được lưu cố định.`)) return;
    try {
      await setDoc(doc(db, 'payrollPeriods', month), { month, status: 'Đã chốt', rows, std, manual, closedAt: serverTimestamp(), closedBy: profile.email }, { merge: true });
      audit('Chốt bảng lương', month, `${rows.length} người`, profile);
    } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  const reopen = async () => {
    if (!window.confirm('Mở lại để tính lại? Số liệu sẽ cập nhật theo công và hồ sơ lương hiện tại.')) return;
    await setDoc(doc(db, 'payrollPeriods', month), { status: 'Nháp', rows: [] }, { merge: true });
    audit('Mở lại bảng lương', month, '', profile);
  };
  const markPaid = async () => { await setDoc(doc(db, 'payrollPeriods', month), { status: 'Đã trả', paidAt: serverTimestamp() }, { merge: true }); audit('Đánh dấu đã trả lương', month, '', profile); };
  const shift = (n) => { const [y, m] = month.split('-').map(Number); setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)); };
  const doExport = () => {
    audit('Xuất Excel bảng lương', month, '', profile);
    exportSheets(`BangLuong_${month}`, {
      'Bảng lương': view.map((r) => ({
        'Mã NV': r.code, 'Họ tên': r.name, 'Công ty': r.company, 'Phòng ban': r.dept, 'Lương cơ bản': r.base, 'Ngày công chuẩn': r.std,
        'Ngày công': r.cong, 'Phép/Lễ có lương': r.P + r.paidOther + r.L, 'Lương theo công': r.salary, 'SL xuất (kg)': r.isSale ? r.kgSold : '', 'Lương doanh số': r.isSale ? r.commission : '',
        ...Object.fromEntries(pay.items.map((i) => [i.name, r.items?.[i.code] || 0])),
        'Tổng thu nhập': r.gross, 'BHXH+BHYT+BHTN': r.insurance, 'Giảm trừ gia cảnh': r.family, 'Thu nhập tính thuế': r.taxableIncome, 'Thuế TNCN': r.tax, 'Khấu trừ': r.deduct, 'Thực lĩnh': r.net, 'Tài khoản NH': r.bank,
      })),
    });
  };

  return <>
    <div className="filters">
      <button className="btn sm" onClick={() => shift(-1)}>‹</button>
      <b>Lương tháng {month.slice(5)}/{month.slice(0, 4)}</b>
      <button className="btn sm" onClick={() => shift(1)}>›</button>
      <Select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Tất cả công ty</option>{config.companies.map((c) => <option key={c}>{c}</option>)}</Select>
      <span className={'badge ' + (closed ? (period.status === 'Đã trả' ? 'green' : 'blue') : 'amber')}>{period?.status || 'Nháp'}</span>
      <span className="small">Sổ công: {lock[0]?.locked ? '🔒 đã khóa' : 'chưa khóa'} · Công chuẩn {fmtNum(std)} ngày</span>
      {!closed && <button className="btn primary sm" onClick={close}>✓ Chốt bảng lương</button>}
      {period?.status === 'Đã chốt' && <><button className="btn sm" onClick={markPaid}>Đã trả lương</button><button className="btn sm" onClick={reopen}>Mở lại</button></>}
      <button className="btn sm" onClick={doExport}>⬇ Excel</button>
    </div>
    <ErrorBox error={error} />
    {shipErr && <div className="warn-box">Không đọc được phiếu xuất của app kho để tính lương doanh số: {shipErr}</div>}
    {msg && <div className="error-box">{msg}</div>}
    {!closed && pending > 0 && <div className="warn-box" style={{ marginBottom: 10 }}>Còn {pending} ngày công chờ cấp trên xác nhận — chưa được tính lương.</div>}
    <div className="stats">
      <Stat label="Số người" value={view.length} />
      <Stat label="Tổng thu nhập" value={fmtInt(sum('gross'))} />
      <Stat label="Bảo hiểm + Thuế TNCN" value={fmtInt(sum('insurance') + sum('tax'))} tone="amber" />
      <Stat label="Tổng thực lĩnh" value={fmtInt(sum('net'))} tone="green" />
    </div>
    <div className="table-wrap">
      {view.length === 0 ? <Empty text="Chưa có nhân viên nào có hồ sơ lương. Vào tab Hồ sơ lương để nhập lương cơ bản." /> : (
        <table className="pay">
          <thead><tr><th>Nhân viên</th><th className="num">Lương CB</th><th className="num">Công</th><th className="num">Phép/Lễ</th><th className="num">Lương theo công</th><th className="num">SL xuất (tấn)</th><th className="num">Lương doanh số</th>
            {manualItems.map((i) => <th key={i.code} className="num">{i.name}</th>)}
            <th className="num">Tổng thu nhập</th><th className="num">Bảo hiểm</th><th className="num">Thuế TNCN</th><th className="num">Thực lĩnh</th><th></th></tr></thead>
          <tbody>{view.map((r) => (
            <tr key={r.email}>
              <td className="nowrap"><b>{r.name}</b><div className="small">{r.company}{r.pend ? ` · ${r.pend} ngày chờ xác nhận` : ''}</div></td>
              <td className="num">{fmtInt(r.base)}</td><td className="num">{fmtNum(r.cong)}</td><td className="num">{fmtNum(r.P + r.paidOther + r.L)}</td><td className="num">{fmtInt(r.salary)}</td>
              <td className="num">{r.isSale ? <span style={{ color: r.kgSold >= num(pay.salesMinKg) ? 'var(--green)' : 'var(--red)' }} title={r.kgSold >= num(pay.salesMinKg) ? 'Đạt ngưỡng' : `Chưa đạt ${fmtNum(num(pay.salesMinKg) / 1000, 0)} tấn`}>{fmtNum(r.kgSold / 1000, 3)}</span> : ''}</td>
              <td className="num">{r.isSale ? fmtInt(r.commission) : ''}</td>
              {manualItems.map((i) => <td key={i.code} className="num">{closed ? fmtInt(r.items?.[i.code]) : <MoneyCell value={manual[r.email]?.[i.code]} onSave={(v) => setManual(r.email, i.code, v)} />}</td>)}
              <td className="num">{fmtInt(r.gross)}</td><td className="num">{fmtInt(r.insurance)}</td><td className="num">{fmtInt(r.tax)}</td><td className="num"><b>{fmtInt(r.net)}</b></td>
              <td><button className="btn sm" onClick={() => setSlip(r)}>Phiếu lương</button></td>
            </tr>
          ))}</tbody>
          <tfoot><tr><td>Tổng</td><td></td><td></td><td></td><td className="num">{fmtInt(sum('salary'))}</td><td className="num">{fmtNum(sum('kgSold') / 1000, 3)}</td><td className="num">{fmtInt(sum('commission'))}</td>{manualItems.map((i) => <td key={i.code} className="num">{fmtInt(view.reduce((s, r) => s + num(r.items?.[i.code]), 0))}</td>)}
            <td className="num">{fmtInt(sum('gross'))}</td><td className="num">{fmtInt(sum('insurance'))}</td><td className="num">{fmtInt(sum('tax'))}</td><td className="num">{fmtInt(sum('net'))}</td><td></td></tr></tfoot>
        </table>
      )}
    </div>
    <p className="small" style={{ marginTop: 8 }}>Lương theo công = Lương CB × (công đã xác nhận + phép năm + nghỉ có lương + lễ) / công chuẩn. Sale hạt nhựa: xuất đủ {fmtNum(num(pay.salesMinKg) / 1000, 0)} tấn/tháng trở lên thì lương doanh số = số kg đã xuất × {fmtInt(pay.salesRatePerKg)} đ/kg (số liệu từ phiếu xuất của app kho, sale phụ trách SO). Ô số tay (thưởng, tạm ứng…) nhập trực tiếp trong bảng, tự lưu khi rời ô.</p>
    {slip && <Slip r={slip} month={month} pay={pay} onClose={() => setSlip(null)} />}
  </>;
}

function MoneyCell({ value, onSave }) {
  const [v, setV] = useState(value ? fmtInt(value) : '');
  useEffect(() => { setV(value ? fmtInt(value) : ''); }, [value]);
  return <input className="money-cell" inputMode="numeric" value={v} placeholder="0" onChange={(e) => setV(e.target.value.replace(/[^\d,]/g, ''))} onBlur={() => num(v) !== num(value) && onSave(v)} />;
}

function Slip({ r, month, pay, onClose }) {
  const { config } = useApp();
  const line = (l, v, b) => <tr key={l}><td>{l}</td><td className="num">{b ? <b>{fmtInt(v)}</b> : fmtInt(v)}</td></tr>;
  return (
    <Modal title={`Phiếu lương tháng ${month.slice(5)}/${month.slice(0, 4)} · ${r.name}`} onClose={onClose}>
      <div className="slip" id="slip">
        <div className="small">{config.companyNames?.[r.company] || r.company} · {r.dept} · Mã NV {r.code}</div>
        <table><tbody>
          {line('Lương cơ bản', r.base)}
          <tr><td>Ngày công / Phép, lễ có lương / Công chuẩn</td><td className="num">{fmtNum(r.cong)} / {fmtNum(r.P + r.paidOther + r.L)} / {fmtNum(r.std)}</td></tr>
          {line('Lương theo ngày công', r.salary)}
          {r.isSale && <tr><td>Lương doanh số ({fmtNum(r.kgSold / 1000, 3)} tấn × {fmtInt(pay.salesRatePerKg)} đ/kg{r.commission ? '' : ` – chưa đạt ${fmtNum(num(pay.salesMinKg) / 1000, 0)} tấn`})</td><td className="num">{fmtInt(r.commission)}</td></tr>}
          {pay.items.filter((i) => i.kind === 'income' && r.items?.[i.code]).map((i) => line(i.name, r.items[i.code]))}
          {line('Tổng thu nhập', r.gross, true)}
          {line(`BHXH ${pay.bhxh}% + BHYT ${pay.bhyt}% + BHTN ${pay.bhtn}%`, -r.insurance)}
          {line('Giảm trừ gia cảnh', r.family)}
          {line('Thu nhập tính thuế', r.taxableIncome)}
          {line('Thuế TNCN', -r.tax)}
          {pay.items.filter((i) => i.kind === 'deduct' && r.items?.[i.code]).map((i) => line(i.name, -r.items[i.code]))}
          {line('THỰC LĨNH', r.net, true)}
        </tbody></table>
        {r.bank && <div className="small">Chuyển khoản: {r.bank}</div>}
      </div>
      <div className="form-actions"><button className="btn" onClick={() => window.print()}>🖨 In</button><button className="btn primary" onClick={onClose}>Đóng</button></div>
    </Modal>
  );
}

function Profiles() {
  const { employees, profile } = useApp();
  const pay = usePaySettings();
  const { data: profiles, error } = useProfiles();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const fixed = pay.items.filter((i) => i.fixed);
  const rows = employees.filter((e) => e.status !== 'Đã nghỉ việc' && (!q || norm(`${e.name} ${e.code}`).includes(norm(q))));
  const pOf = (e) => profiles.find((p) => p.id === e.email) || {};
  return <>
    <div className="filters"><input placeholder="Tìm nhân viên…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <ErrorBox error={error} />
    <div className="table-wrap">
      <table>
        <thead><tr><th>Nhân viên</th><th>Cách tính</th><th className="num">Lương cơ bản</th><th className="num">Lương đóng BH</th><th className="num">Người phụ thuộc</th>{fixed.map((i) => <th key={i.code} className="num">{i.name}</th>)}<th>Hiệu lực từ</th><th></th></tr></thead>
        <tbody>{rows.map((e) => { const p = pOf(e); return (
          <tr key={e.email}>
            <td><b>{e.name}</b><div className="small">{e.company}</div></td>
            <td>{p.payType === 'sale' ? <span className="badge blue">+ Doanh số</span> : p.baseSalary ? <span className="small">Lương + PC</span> : ''}</td>
            <td className="num">{p.baseSalary ? fmtInt(p.baseSalary) : <span className="small">Chưa nhập</span>}</td><td className="num">{fmtInt(p.insuranceSalary)}</td><td className="num">{p.dependents || 0}</td>
            {fixed.map((i) => <td key={i.code} className="num">{fmtInt(p.allowances?.[i.code])}</td>)}
            <td>{fmtDate(p.effectiveFrom)}</td>
            <td><button className="btn sm" onClick={() => setEdit({ e, p })}>Sửa</button></td>
          </tr>); })}</tbody>
      </table>
    </div>
    {edit && <ProfileForm e={edit.e} p={edit.p} fixed={fixed} profile={profile} onClose={() => setEdit(null)} />}
  </>;
}

function ProfileForm({ e, p, fixed, profile, onClose }) {
  const cf = useFieldDefs('payroll');
  const [f, setF] = useState({ payType: 'standard', baseSalary: '', insuranceSalary: '', dependents: 0, bankAccount: '', taxCode: '', effectiveFrom: today(), allowances: {}, ...p });
  const [err, setErr] = useState('');
  const money = (k) => ({ inputMode: 'numeric', value: f[k] === '' || f[k] == null ? '' : fmtInt(f[k]), onChange: (ev) => setF({ ...f, [k]: num(ev.target.value.replace(/[^\d,]/g, '')) }) });
  const submit = async (ev) => {
    ev.preventDefault();
    try {
      const { id, history, ...rest } = f;
      const old = p.baseSalary !== undefined ? [{ baseSalary: p.baseSalary || 0, insuranceSalary: p.insuranceSalary || 0, effectiveFrom: p.effectiveFrom || '', at: new Date().toISOString(), by: profile.email }] : [];
      await setDoc(doc(db, 'payrollProfiles', e.email), { ...rest, name: e.name, history: [...(p.history || []), ...old].slice(-20), updatedAt: serverTimestamp(), updatedBy: profile.email });
      audit('Sửa hồ sơ lương', e.email, `Lương CB ${fmtInt(rest.baseSalary)}`, profile);
      onClose();
    } catch (e2) { setErr(e2.message); }
  };
  return (
    <Modal title={`Hồ sơ lương · ${e.name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Cách tính lương" full>
            <Select value={f.payType} onChange={(ev) => setF({ ...f, payType: ev.target.value })}>{PAY_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
          </Field>
          <Field label="Lương cơ bản (tháng)" required><input {...money('baseSalary')} required /></Field>
          <Field label="Mức lương đóng bảo hiểm"><input {...money('insuranceSalary')} /></Field>
          <Field label="Số người phụ thuộc"><input type="number" min="0" value={f.dependents} onChange={(ev) => setF({ ...f, dependents: Number(ev.target.value) })} /></Field>
          <Field label="Hiệu lực từ ngày"><input type="date" value={f.effectiveFrom} onChange={(ev) => setF({ ...f, effectiveFrom: ev.target.value })} /></Field>
          {fixed.map((i) => (
            <Field key={i.code} label={`${i.name}${i.prorate ? ' (theo ngày công)' : ''}`}>
              <input inputMode="numeric" value={f.allowances?.[i.code] ? fmtInt(f.allowances[i.code]) : ''} onChange={(ev) => setF({ ...f, allowances: { ...f.allowances, [i.code]: num(ev.target.value.replace(/[^\d,]/g, '')) } })} />
            </Field>
          ))}
          <Field label="Tài khoản ngân hàng"><input value={f.bankAccount} onChange={(ev) => setF({ ...f, bankAccount: ev.target.value })} placeholder="Ngân hàng – số tài khoản" /></Field>
          <Field label="Mã số thuế cá nhân"><input value={f.taxCode} onChange={(ev) => setF({ ...f, taxCode: ev.target.value })} /></Field>
          <CustomInputs entity="payroll" fields={cf} value={f.custom || {}} onChange={(custom) => setF({ ...f, custom })} />
        </div>
        {p.history?.length > 0 && <details className="history"><summary>Lịch sử điều chỉnh ({p.history.length})</summary>{[...p.history].reverse().map((h, i) => <div key={i} className="small">{fmtDate(h.effectiveFrom)} · Lương CB {fmtInt(h.baseSalary)} · BH {fmtInt(h.insuranceSalary)}</div>)}</details>}
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Hủy</button><button className="btn primary">Lưu</button></div>
      </form>
    </Modal>
  );
}

function PaySettings() {
  const { profile } = useApp();
  const pay = usePaySettings();
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { setF(JSON.parse(JSON.stringify(pay))); }, [pay]);
  if (!f) return null;
  const setItem = (i, k, v) => setF({ ...f, items: f.items.map((x, j) => (j === i ? { ...x, [k]: v } : x)) });
  const save = async () => {
    try { await setDoc(doc(db, 'payrollSettings', 'config'), { ...f, updatedAt: serverTimestamp(), updatedBy: profile.email }); audit('Sửa cài đặt lương', 'payrollSettings', '', profile); setMsg('Đã lưu.'); } catch (e) { setMsg('Lỗi: ' + e.message); }
  };
  return <>
    {msg && <div className={msg.startsWith('Lỗi') ? 'error-box' : 'ok-box'} style={{ marginBottom: 10 }}>{msg}</div>}
    <div className="card settings-card">
      <h3>Bảo hiểm & thuế TNCN</h3>
      <div className="form-grid">
        <Field label="Ngày công chuẩn / tháng" hint="0 = tự tính theo lịch làm việc của tháng"><input type="number" step="0.5" value={f.standardDays} onChange={(e) => setF({ ...f, standardDays: Number(e.target.value) })} /></Field>
        <Field label="BHXH (%)"><input type="number" step="0.1" value={f.bhxh} onChange={(e) => setF({ ...f, bhxh: Number(e.target.value) })} /></Field>
        <Field label="BHYT (%)"><input type="number" step="0.1" value={f.bhyt} onChange={(e) => setF({ ...f, bhyt: Number(e.target.value) })} /></Field>
        <Field label="BHTN (%)"><input type="number" step="0.1" value={f.bhtn} onChange={(e) => setF({ ...f, bhtn: Number(e.target.value) })} /></Field>
        <Field label="Sale: ngưỡng sản lượng tối thiểu (kg/tháng)" hint="Dưới ngưỡng không tính lương doanh số"><input value={fmtInt(f.salesMinKg)} onChange={(e) => setF({ ...f, salesMinKg: num(e.target.value) })} /></Field>
        <Field label="Sale: đơn giá lương doanh số (đ/kg)"><input value={fmtInt(f.salesRatePerKg)} onChange={(e) => setF({ ...f, salesRatePerKg: num(e.target.value) })} /></Field>
        <Field label="Giảm trừ bản thân / tháng"><input value={fmtInt(f.personalDeduction)} onChange={(e) => setF({ ...f, personalDeduction: num(e.target.value) })} /></Field>
        <Field label="Giảm trừ mỗi người phụ thuộc"><input value={fmtInt(f.dependentDeduction)} onChange={(e) => setF({ ...f, dependentDeduction: num(e.target.value) })} /></Field>
      </div>
      <h4 className="section-title">Biểu thuế lũy tiến (thu nhập tính thuế / tháng)</h4>
      <table><thead><tr><th>Bậc</th><th>Đến mức (0 = trở lên)</th><th>Thuế suất %</th></tr></thead>
        <tbody>{f.brackets.map((b, i) => (
          <tr key={i}><td>{i + 1}</td>
            <td><input value={b[0] ? fmtInt(b[0]) : 0} onChange={(e) => setF({ ...f, brackets: f.brackets.map((x, j) => (j === i ? [num(e.target.value), x[1]] : x)) })} /></td>
            <td><input type="number" value={b[1]} onChange={(e) => setF({ ...f, brackets: f.brackets.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} style={{ width: 80 }} /></td></tr>
        ))}</tbody></table>
      <p className="small">Mặc định theo quy định áp dụng từ 01/01/2026: giảm trừ bản thân 15,500,000; người phụ thuộc 6,200,000; biểu thuế 5 bậc 5% – 10% – 20% – 30% – 35%. Kế toán nên đối chiếu lại khi có văn bản mới.</p>
    </div>
    <div className="card settings-card">
      <h3>Danh mục khoản lương</h3>
      <table>
        <thead><tr><th>Mã</th><th>Tên khoản</th><th>Loại</th><th>Chịu thuế</th><th>Cố định theo hồ sơ</th><th>Tính theo ngày công</th><th></th></tr></thead>
        <tbody>{f.items.map((it, i) => (
          <tr key={i}>
            <td><input value={it.code} onChange={(e) => setItem(i, 'code', e.target.value.toUpperCase())} style={{ width: 100 }} /></td>
            <td><input value={it.name} onChange={(e) => setItem(i, 'name', e.target.value)} /></td>
            <td><Select value={it.kind} onChange={(e) => setItem(i, 'kind', e.target.value)}><option value="income">Thu nhập</option><option value="deduct">Khấu trừ</option></Select></td>
            <td><input type="checkbox" checked={!!it.taxable} disabled={it.kind === 'deduct'} onChange={(e) => setItem(i, 'taxable', e.target.checked)} /></td>
            <td><input type="checkbox" checked={!!it.fixed} onChange={(e) => setItem(i, 'fixed', e.target.checked)} title="Có: nhập ở hồ sơ lương, tháng nào cũng có. Không: nhập tay từng kỳ" /></td>
            <td><input type="checkbox" checked={!!it.prorate} disabled={!it.fixed} onChange={(e) => setItem(i, 'prorate', e.target.checked)} /></td>
            <td><button className="btn sm danger" onClick={() => setF({ ...f, items: f.items.filter((_, j) => j !== i) })}>Xóa</button></td>
          </tr>
        ))}</tbody>
      </table>
      <div className="inline-add"><button className="btn" onClick={() => setF({ ...f, items: [...f.items, { code: 'KHOAN' + (f.items.length + 1), name: 'Khoản mới', kind: 'income', taxable: true, fixed: false, prorate: false }] })}>+ Thêm khoản lương</button></div>
    </div>
    <div className="form-actions"><button className="btn primary" onClick={save}>Lưu cài đặt lương</button></div>
  </>;
}
