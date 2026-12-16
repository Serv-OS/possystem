// src/backoffice/sections/workforce/WfPayroll.jsx
//
// Workforce › Payroll — run the pay period: base pay (approved timesheets) PLUS
// tips (persisted tronc runs whose week starts inside the period), computed
// server-side by workforce-compute `payroll.period`. The run is locked to the
// venue's configured pay period (Workforce settings); ‹ › steps whole periods
// so past runs are reportable like-for-like. Bank details ride along and the
// whole run exports as CSV for BACS.
//
// Tips come from the Tronc / tips tool (UK Tipping Act model — pool × hours ×
// role points, penny-exact). If a week in the period has no tronc run yet the
// run flags it, so tips aren't silently missing from pay.

import { useState, useEffect, useMemo } from 'react';
import { Icon } from '../../../components/ServOSIcons';
import { activeCountry, activeRegionPack, venueMoney } from '../../../lib/regionPack';
import { localeDateString } from '../../../lib/venueDates';
import { Card, EmptyState, Badge, th, td, LoadingCard } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { qboPayrollStatus, qboPayrollEmployees, qboPayrollSend } from '../../../lib/qbo';
import { buildEmployerFile } from './qboPayrollFileBuild';
import { cleanTipPayout } from '../../../../supabase/functions/_shared/tipLedger.js';
import { payPeriod, payCfgFrom, shiftPayPeriod } from '../../../staff/wfWeek';
// 5.12.57: the words that follow the venue's law (Holiday or PTO, Tronc or Tip pool), and a closed
// run's wages as Total minus tips, so every wage part the server pays is in them.
import { holidayWord, holidayWordLower, tipPoolName, wagesOf } from '../../../staff/payLaw';
// 5.12.221: payroll adjustments (added to or taken off pay, before or after tax).
import { PayAdjustmentsModal } from './WfPayAdjustments';
import { adjDetails, adjLineWords, adjFileNote } from '../../../../supabase/functions/_shared/payAdjust.js';
import { activeText } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

// v5.11.101: the venue's money (a UK venue reads exactly as before).
const money = (n, dp = 2) => venueMoney(n, dp);
// 5.12.57: the venue's way ("Tue 3 Nov" at a UK venue as before, "Tue, Nov 3" at a US one)
const fmtDay = iso => localeDateString(new Date(iso + 'T00:00:00'), { weekday: 'short', day: 'numeric', month: 'short' });

export default function WfPayroll({ ctx, staff = [], privateHidden = false, roles, sections, settings, week, showToast }) {
  const payCfg = useMemo(() => payCfgFrom(settings, activeCountry()), [settings]);
  // v5.11.101: the export and the columns follow the venue (BACS for the UK; the US payroll
  // provider's columns, no bank details, for a US venue).
  const pack = activeRegionPack();
  const usExport = pack.payrollExport === 'us_payroll';
  const hw = holidayWord(pack);           // 'Holiday' (UK, as before) or 'PTO' (US)
  const poolName = tipPoolName(pack);     // 'Tronc / tips' (UK, as before) or 'Tip pool' (US)
  const runWord = pack.country === 'US' ? 'tip pool run' : 'tronc run';
  const weekOf = (iso) => `${pack.country === 'US' ? 'week of' : 'w/c'} ${fmtDay(iso)}`;   // 5.12.57: a US reader says week of

  const [period, setPeriod] = useState(() => payPeriod(payCfg));
  const [run, setRun] = useState(null);     // { staff, totals, tronc } | null
  const [computing, setComputing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [history, setHistory] = useState([]); // closed wf_payroll_runs
  // Premiums show (table and file) only for a venue that pays them; every other venue's table and
  // BACS file are exactly as before. (Below the useState lines: `run` must exist first.)
  const withPrem = !!run?.staff?.some(r => r.premium_pay != null);
  // 5.12.47: US tip credit top up (a tipped server's wage plus tips short of the minimum wage for a week).
  const withTopUp = usExport && !!run?.staff?.some(r => Number(r.tip_credit_topup) > 0);
  // 5.12.49: cash tips declared at clock out (US). Reported with wages; not part of what the venue pays.
  const withCashTips = usExport && run?.totals?.tips_cash_declared != null;
  // 5.12.53: California daily rules (double time, meal break premium).
  const withCa = usExport && run?.totals?.meal_premium != null;
  // 5.12.56: head office salaries for the period (Workforce settings, Head office staff), UK and US.
  const withSalary = run?.totals?.head_office_salary != null;
  const salaryCell = (r) => (withSalary ? [Number(r.salary || 0).toFixed(2)] : []);
  // 5.12.149: the tip ledger. Only a period with tips handed over in cash, or a refunded tip, carries
  // these figures (every other payroll and its files are exactly as before).
  const withPaidCash = run?.totals?.tips_paid_cash != null;
  const [payoutsOpen, setPayoutsOpen] = useState(false);
  // 5.12.221: only a period with adjustments carries these keys (every other table and file is as before).
  const withAdj = run?.totals?.adj_before_tax != null;
  const [adjOpen, setAdjOpen] = useState(false);
  const signed = (n) => { const v = Number(n || 0); return v === 0 ? '' : `${v < 0 ? '-' : '+'}${money(Math.abs(v))}`; };
  const adjHead = withAdj ? ['Adjustments before tax', 'Adjustments after tax', 'Adjustment details'] : [];
  const adjCols = (r) => (withAdj ? [Number(r.adj_before_tax || 0).toFixed(2), Number(r.adj_after_tax || 0).toFixed(2), adjDetails(r.adj_lines, pack.country)] : []);
  const adjTotals = () => (withAdj ? [Number(run.totals.adj_before_tax || 0).toFixed(2), Number(run.totals.adj_after_tax || 0).toFixed(2), ''] : []);
  const adjNote = withAdj ? [[adjFileNote(pack.country)]] : [];
  const paidCashCols = (r) => (withPaidCash ? [Number(r.tips_paid_cash || 0).toFixed(2), Number(r.tips_on_payroll ?? r.tips ?? 0).toFixed(2)] : []);
  const paidCashNote = withPaidCash ? [['Tips paid in cash were handed to the person from the drawer. They are taxed as tips but already paid: pay only Tips still to pay. Refunded tips have already been taken off the direct tips.']] : [];
  const topUpTitle = (r) => (r.tip_credit_weeks || []).filter(w => w.topUp > 0)
    .map(w => `Week of ${w.week}: ${Number(w.hours).toFixed(2)}h owed ${money(w.owed)}, paid ${money(w.pay)} + tips ${money(w.tips)}, top up ${money(w.topUp)}`).join('\n') || undefined;
  useEffect(() => { setPeriod(payPeriod(payCfg)); setRun(null); }, [payCfg]);

  // 5.12.269 (Peter, 10 Dec 2026: "run payroll make sure its right approve and send to quickbooks in
  // servOS and thats when it sends"): at a US site joined to QuickBooks, approving the pay run is
  // the one step. It locks the timesheets, brings staff up to date in QuickBooks, and builds the
  // payroll file (hours, overtime, tips) from the locked figures. Intuit gives no software a way
  // to send tips, so hours and tips travel together in the file, uploaded in QuickBooks Run
  // payroll. Hours are NOT also sent on their own: they would be counted twice.
  const [qbo, setQbo] = useState(null);        // the site's QuickBooks payroll link, or null
  const [qboBusy, setQboBusy] = useState(false);
  const [qboSent, setQboSent] = useState(null); // { staff, staffError, hours, hoursError, file: { rep }, period, error }
  useEffect(() => {
    let live = true; setQbo(null); setQboSent(null);
    if (usExport && ctx.locationId) qboPayrollStatus(ctx.locationId).then((r) => { if (live && r?.ok && !(r.gaps || []).length && !r.qboError) setQbo(r); }).catch(() => {});
    return () => { live = false; };
  }, [ctx.locationId, usExport]);
  useEffect(() => { setQboSent(null); }, [period.startIso]);
  async function sendToQuickBooks(p = period) {
    setQboBusy(true); setQboSent(null);
    try {
      // 5.12.281 (Peter, 10 Dec 2026: "stop telling me to upload a file"): staff first, then the locked
      // hours go straight into QuickBooks. No file. What QuickBooks takes from no software (tips, the
      // overtime and time off split) is listed in the box for the pay run. Each step reports on its own.
      let staff = [], staffError = null, hours = [], hoursError = null, file = null;
      try {
        const st = await qboPayrollEmployees(ctx.locationId);
        if (st.ok === false) throw new Error(st.error || st.gaps?.[0] || 'QuickBooks did not answer.');
        staff = st.results || [];
      } catch (e) { staffError = e.message; }
      try {
        const hrs = await qboPayrollSend(ctx.locationId, p.startIso, p.endIso);
        if (hrs.ok === false) throw new Error(hrs.error || hrs.gaps?.[0] || 'QuickBooks did not answer.');
        hours = hrs.results || [];
      } catch (e) { hoursError = e.message; }
      try { file = await buildEmployerFile(ctx, p); } catch { file = null; }
      setQboSent({ staff, staffError, hours, hoursError, file, period: p });
      const bad = staff.filter(r => ['error', 'needs', 'match_gone', 'removed', 'inactive_in_qbo'].includes(r.result)).length
        + hours.filter(r => ['error', 'not_linked', 'shared_employee'].includes(r.result)).length;
      if (staffError || hoursError) showToast(`Not everything reached QuickBooks: ${staffError || hoursError}`, 'error');
      else if (bad) showToast(`${bad} ${bad === 1 ? 'person needs' : 'people need'} attention in QuickBooks: see the list`, 'error');
      else showToast('Staff and hours are in QuickBooks.', 'success');
    } catch (e) {
      setQboSent({ staff: [], error: e.message });
      showToast(`Payroll is approved, but it did not reach QuickBooks: ${e.message}. Press Send to QuickBooks again.`, 'error');
    } finally { setQboBusy(false); }
  }

  const reloadHistory = async () => {
    try { setHistory(await wf.loadPayrollRuns(ctx.locationId) || []); } catch { /* list stays */ }
  };
  useEffect(() => { reloadHistory(); /* eslint-disable-next-line */ }, [ctx.locationId]);

  // Has THIS period already been closed?
  const closedRecord = useMemo(() => history.find(h => h.periodStart === period.startIso), [history, period.startIso]);

  const staffById = useMemo(() => { const m = {}; (staff || []).forEach(s => { m[s.id] = s; }); return m; }, [staff]);
  const nameOf = id => staffById[id]?.name || id;
  const bankOf = id => {
    const s = staffById[id];
    if (!s) return null;
    if (s.bankAccount) return `${s.bankSortCode || '——'} ${s.bankAccount}`;
    if (s.bankMasked) return `${s.bankSortCode || '——'} ${s.bankMasked}`;
    return null;
  };

  async function compute(p = period) {
    setComputing(true);
    try {
      const res = await wf.invokeCompute('payroll.period', { location_id: ctx.locationId, from: p.startIso, to: p.endIso });
      if (res && Array.isArray(res.staff)) setRun(res);
      else setRun({ staff: [], totals: { pay: 0, tips_tronc: 0, tips_direct: 0, tips: 0, total: 0 }, tronc: { runs: [], missingWeeks: [] }, mock: !!res?.mock });
    } catch (e) {
      showToast(e.message || 'Payroll run failed', 'error');
    } finally { setComputing(false); }
  }
  const gotoPeriod = (n) => { const p = shiftPayPeriod(payCfg, period.startIso, n); setPeriod(p); setRun(null); };

  // Close the period: server re-checks everything (no pending timesheets, not
  // already closed), records the run, marks the period's timesheets PAID and
  // writes the audit entry. Irreversible by design.
  async function closePayroll() {
    if (!run || closedRecord) return;
    if (run.pendingTimesheets > 0) {
      showToast(`Finish approving timesheets first — ${run.pendingTimesheets} still pending in this period`, 'error');
      return;
    }
    if (!window.confirm(qbo
      ? `Approve payroll for ${period.label}?\n\nThis locks every timesheet in the period so it can never be changed, then sends your staff and their hours straight to QuickBooks (${qbo.companyName || 'your company'}).${qbo.payTasks > 0 ? `\n\nWARNING: ${qbo.payTasks} ${qbo.payTasks === 1 ? 'person has' : 'people have'} pay that has not been set or updated in QuickBooks yet (see To do in QuickBooks, in the QuickBooks payroll card below). QuickBooks would pay them at its own rate, which may be wrong.` : ''} It cannot be undone.`
      : `Close payroll for ${period.label}?\n\nThis records the run permanently and marks every approved timesheet in the period as PAID. It cannot be undone.`)) return;
    setClosing(true);
    try {
      const res = await wf.invokeCompute('payroll.close', { location_id: ctx.locationId, from: period.startIso, to: period.endIso, pay_date: period.payDateIso || null });
      if (res && Array.isArray(res.staff)) setRun(res);
      showToast(`Payroll ${qbo ? 'approved' : 'closed'}: ${res?.timesheetsPaid ?? 0} timesheet${(res?.timesheetsPaid ?? 0) === 1 ? '' : 's'} ${qbo ? 'locked' : 'marked paid'}`, 'success');
      await reloadHistory();
      if (qbo) await sendToQuickBooks(period);
    } catch (e) {
      showToast(e.message || 'Could not close payroll', 'error');
    } finally { setClosing(false); }
  }

  // v5.11.101: the US export: the payroll provider's employee id, regular and overtime hours (over 40
  // in a work week, the federal rule), tips. No bank details: the provider holds them.
  function exportUsCsv(esc) {
    const names = (id) => {
      const s = staffById[id] || {};
      const parts = String(s.name || nameOf(id)).trim().split(/\s+/);
      return [parts.slice(0, -1).join(' ') || parts[0] || '', parts.length > 1 ? parts[parts.length - 1] : ''];
    };
    const rows = [
      ['Employee ID', 'First name', 'Last name', 'SSN last 4', 'Period start', 'Period end', 'Regular hours', 'Overtime hours', 'Hours at other sites', 'Regular rate (blended)', 'Overtime premium', 'Double time hours', 'Meal break premium', 'Tip credit top up', 'Gross wages', ...(withSalary ? ['Salary (head office)'] : []), ...(withPrem ? ['Premium pay'] : []), `${hw} hours`, `${hw} pay`, 'Tips (direct)', 'Tips (pooled)', ...(withPaidCash ? ['Tips paid in cash', 'Tips still to pay'] : []), 'Cash tips (declared)', 'Total', ...adjHead],
      ...run.staff.map(r => {
        const s = staffById[r.staff_id] || {};
        const [first, last] = names(r.staff_id);
        return [s.payrollEmployeeId || '', first, last, s.ssnLast4 || '', period.startIso, period.endIso,
          Number(r.regular_hours ?? r.hours ?? 0).toFixed(2), Number(r.overtime_hours || 0).toFixed(2),
          Number(r.other_site_hours || 0).toFixed(2), r.regular_rate != null ? Number(r.regular_rate).toFixed(4) : '', Number(r.overtime_premium || 0).toFixed(2), Number(r.double_time_hours || 0).toFixed(2), Number(r.meal_premium || 0).toFixed(2), Number(r.tip_credit_topup || 0).toFixed(2),
          Number(r.pay || 0).toFixed(2), ...salaryCell(r),
          ...(withPrem ? [Number(r.premium_pay || 0).toFixed(2)] : []), Number(r.holiday_hours || 0).toFixed(2), Number(r.holiday_pay || 0).toFixed(2),
          Number(r.tips_direct || 0).toFixed(2), Number(r.tips_tronc || 0).toFixed(2), ...paidCashCols(r), Number(r.tips_cash_declared || 0).toFixed(2), Number(r.total || 0).toFixed(2), ...adjCols(r)];
      }),
      [],
      ['Notes for payroll:'],
      ['Overtime hours are hours over 40 in the work week (federal FLSA), counted across every site the person works at when their records are linked (Workforce, Staff, Sites). Each overtime hour is on the line of the site where it was worked.'],
      ['Gross wages are at the straight rate. Overtime premium is the half time on top: overtime hours x 0.5 x the blended regular rate (all pay and pay premiums of the week at every site, divided by the hours). Total includes it. If your provider works out overtime from hours itself, give it the blended rate, not the site rate, or the overtime is underpaid. State rules (for example California daily overtime) are applied in your provider.'],
      ['Tips belong to staff and are reported separately from wages. Managers and supervisors must not receive pooled tips (FLSA). Tip credit rules vary by state.'],
      ['Tip credit top up: for each work week, a server paid below the minimum wage must reach it with their tips. When their cash wage plus the tips they kept (card tips and pooled tips) is less than the minimum wage x their hours, the difference is the top up and is wages. Declared cash tips (asked at clock out) are counted toward it.'],
      ['Cash tips (declared) are what staff reported at clock out. They are tips for tax reporting, already in the employee\'s hands, and are not part of Total.'],
      ...paidCashNote,
      ...adjNote,
      ...(withSalary ? [['Salary (head office) is the annual salary for this pay period, with no timesheets: the year over the pay periods in a year, or the days employed for a start or leave inside the period. It is in Total.']] : []),
    ];
    const blob = new Blob([rows.map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `payroll-us-${period.startIso}-to-${period.endIso}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Bureau-ready CSV (BrightPay-style identity: name + NI number). Tips are
  // SEPARATE pay elements from wages — tronc-allocated tips are PAYE'd but
  // NIC-free only when an independent troncmaster decides shares (HMRC E24);
  // employer-allocated tips attract NICs; tips NEVER count toward National
  // Minimum Wage, so the bureau checks NMW on basic pay alone.
  const exportCsv = async () => {
    if (!run?.staff?.length) return;
    // Neutralise spreadsheet formula injection: a value starting with = + - @
    // (or tab/CR) is treated as a live formula by Excel/Sheets. A name like
    // "=cmd|..." in a staff record would otherwise execute on open.
    const esc = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    if (usExport) { exportUsCsv(esc); return; }
    const isUK = pack.country === 'UK';
    const troncFree = isUK && run.policy?.allocator === 'troncmaster';
    const troncCol = !isUK ? 'Pooled tips' : troncFree ? 'Tronc tips (PAYE, no NIC - independent troncmaster)' : 'Pooled tips (PAYE + NIC - employer allocated)';
    const directCol = !isUK ? 'Direct tips' : troncFree ? 'Direct tips via tronc (PAYE, no NIC)' : 'Direct tips (PAYE + NIC - employer allocated)';
    // 5.12.219 (HR feedback, 5 Dec 2026): each person's holiday balance from the ledger, as at today, so the
    // payroll bureau can print it on the payslip (it read zero when nobody sent it). Blank if it could not be read.
    let hol = null;
    try { hol = wf.holidaySummary(await wf.loadAccrual(ctx.locationId)); } catch { hol = null; }
    const holCells = (id) => {
      if (!hol) return ['', '', ''];
      const h = hol[id] || { accrued: 0, taken: 0, remaining: 0 };
      return [h.accrued.toFixed(2), h.taken.toFixed(2), h.remaining.toFixed(2)];
    };
    const rows = [
      ['First name', 'Surname', 'NI number', 'Period start', 'Period end', 'Hours', 'Basic pay', ...(withSalary ? ['Salary (head office)'] : []), ...(withPrem ? ['Premium pay'] : []), 'Holiday hours', 'Holiday pay', 'Holiday accrued (hours)', 'Holiday taken (hours)', 'Holiday remaining (hours)', troncCol, directCol, ...(withPaidCash ? ['Tips paid in cash', 'Tips still to pay'] : []), 'Gross total', ...adjHead, 'Account name', 'Sort code', 'Account number'],
      ...run.staff.map(r => {
        const s = staffById[r.staff_id] || {};
        const parts = String(s.name || nameOf(r.staff_id)).trim().split(/\s+/);
        const first = parts.slice(0, -1).join(' ') || parts[0] || '';
        const last = parts.length > 1 ? parts[parts.length - 1] : '';
        return [first, last, s.niNumber || '', period.startIso, period.endIso, r.hours.toFixed(2), r.pay.toFixed(2), ...salaryCell(r), ...(withPrem ? [Number(r.premium_pay || 0).toFixed(2)] : []), Number(r.holiday_hours || 0).toFixed(2), Number(r.holiday_pay || 0).toFixed(2), ...holCells(r.staff_id), r.tips_tronc.toFixed(2), r.tips_direct.toFixed(2), ...paidCashCols(r), r.total.toFixed(2), ...adjCols(r), s.bankAccountName || '', s.bankSortCode || '', s.bankAccount || s.bankMasked || ''];
      }),
      ['TOTAL', '', '', '', '', '', run.totals.pay.toFixed(2), ...(withSalary ? [Number(run.totals.head_office_salary || 0).toFixed(2)] : []), ...(withPrem ? [Number(run.totals.premium_pay || 0).toFixed(2)] : []), '', Number(run.totals.holiday_pay || 0).toFixed(2), '', '', '', run.totals.tips_tronc.toFixed(2), run.totals.tips_direct.toFixed(2), ...(withPaidCash ? [Number(run.totals.tips_paid_cash || 0).toFixed(2), Number(run.totals.tips_on_payroll || 0).toFixed(2)] : []), run.totals.total.toFixed(2), ...adjTotals(), '', '', ''],
      [],
      ['Notes for payroll:'],
      ...paidCashNote,
      ...adjNote,
      [hol ? 'Holiday accrued, taken and remaining are each person\'s holiday balance in hours on the day this file was made (accrued includes any adjustments or hours brought over).' : 'Holiday balances could not be read just now, so those columns are blank. Export again to include them.'],
      [isUK ? 'Tips are separate pay elements and must not count toward National Minimum Wage.' : 'Tips are reported separately from wages; managers/supervisors must not receive pooled tips (FLSA). State tip-credit rules vary.'],
      ...(isUK ? [[troncFree
        ? `Tronc/direct tip amounts were allocated by the independent troncmaster${run.policy?.troncmasterName ? ` (${run.policy.troncmasterName})` : ''} and must not be altered - taxable via PAYE, exempt from employee and employer NICs (HMRC E24).`
        : 'Tip amounts were allocated by the employer - taxable via PAYE and subject to employee and employer NICs (HMRC E24).']] : []),
    ];
    const blob = new Blob([rows.map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `payroll-${period.startIso}-to-${period.endIso}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const missing = run?.tronc?.missingWeeks || [];
  const troncRuns = run?.tronc?.runs || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 5.12.57: ID numbers and bank details are only for owners, admins and Can see payroll details. */}
      {privateHidden && (
        <div style={{ padding: '10px 14px', borderRadius: 10, border: '1px solid var(--bdr2)', background: 'var(--bg2)', fontSize:16, color: 'var(--t2)', lineHeight: 1.5 }}>
          ID numbers and bank details are hidden for your login, so the export leaves them blank. The owner can give you Can see payroll details in Team.
        </div>
      )}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Run payroll</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Base pay from approved timesheets + tips from {runWord}s, locked to the pay period. Set the period in Workforce settings.</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-ghost btn-xs" onClick={() => gotoPeriod(-1)} disabled={computing} title="Previous period"><Icon name="chevron" size={13} style={{ transform: 'rotate(180deg)' }} /></button>
            <div style={{ textAlign: 'center', minWidth: 175 }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize:15, fontWeight: 700 }}>{period.label}</div>
              {period.payDateIso && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 1 }}>Pay day {fmtDay(period.payDateIso)}</div>}
              <button className="btn btn-ghost btn-xs" style={{ marginTop: 1 }} onClick={() => { setPeriod(payPeriod(payCfg)); setRun(null); }} disabled={computing}>This period</button>
            </div>
            <button className="btn btn-ghost btn-xs" onClick={() => gotoPeriod(1)} disabled={computing} title="Next period"><Icon name="chevron" size={13} /></button>
            <button className="btn btn-acc btn-sm" onClick={() => compute()} disabled={computing || closing}>
              <Icon name="status" size={14} /> {computing ? 'Running…' : 'Run payroll'}
            </button>
            {closedRecord ? (
              <>
                <Badge tone="blue"><Icon name="check" size={11} /> {qbo ? 'Approved' : 'Closed'} {localeDateString(new Date(closedRecord.createdAt))}</Badge>
                {qbo && <button className="btn btn-acc btn-sm" onClick={() => sendToQuickBooks()} disabled={qboBusy || closing}>{qboBusy ? 'Sending to QuickBooks…' : 'Send to QuickBooks again'}</button>}
              </>
            ) : run && run.staff.length > 0 ? (
              <button className="btn btn-acc btn-sm" onClick={closePayroll} disabled={closing || computing || run.pendingTimesheets > 0 || run.lateTimesheets?.pending > 0}
                title={run.pendingTimesheets > 0 ? `Blocked: ${run.pendingTimesheets} pending timesheet(s) — approve them first` : run.lateTimesheets?.pending > 0 ? `Blocked: ${run.lateTimesheets.pending} late pending timesheet(s) from a closed period — approve or delete them first` : 'Record this run permanently and mark the period’s timesheets as paid'}>
                <Icon name="check" size={14} /> {qbo ? (closing || qboBusy ? 'Approving and sending…' : 'Approve and send to QuickBooks') : (closing ? 'Closing…' : 'Close payroll')}
              </button>
            ) : null}
          </div>
        </div>

        {qbo && (qboBusy || qboSent) && (
          <div style={{ margin: '12px 0', padding: 14, border: '1.5px solid var(--bdr2)', borderRadius: 10, fontSize: 16, lineHeight: 1.6 }}>
            <b>QuickBooks ({qbo.companyName || 'your company'})</b>
            {qboBusy && <div style={{ color: 'var(--t3)' }}>Sending staff and hours to QuickBooks…</div>}
            {qboSent?.error && <div style={{ color: 'var(--red)' }}>Not sent: {qboSent.error}</div>}
            {qboSent && !qboSent.error && (() => {
              const WORDS = { removed: 'NOT in QuickBooks', inactive_in_qbo: 'marked inactive in QuickBooks: make them active there, or choose another match in the QuickBooks payroll card below', error: 'FAILED', needs: 'NOT ADDED to QuickBooks', match_gone: 'their QuickBooks employee is gone: choose the match again in the QuickBooks payroll card below', made: 'added to QuickBooks' };
              const HOURS = { sent: 'hours sent', replaced: 'hours sent again', in_step: 'already up to date', removed: 'hours taken out', not_linked: 'NOT SENT: not in QuickBooks yet', shared_employee: 'NOT SENT: matched to the same QuickBooks employee as someone else', error: 'FAILED' };
              const good = ['sent', 'replaced', 'in_step', 'removed'];
              const staffLines = qboSent.staff.filter(r => WORDS[r.result]);
              const rep = qboSent.file?.rep;
              const tipped = rep ? rep.people : [];
              return (<>
                <div style={{ marginTop: 6 }}><b>1. Staff</b></div>
                {qboSent.staffError
                  ? <div style={{ color: 'var(--red)' }}>Staff did not reach QuickBooks: {qboSent.staffError}</div>
                  : staffLines.length
                    ? staffLines.map(r => <div key={'s' + r.key} style={{ color: r.result === 'made' ? 'var(--t2)' : 'var(--red)' }}>{r.name}: {WORDS[r.result]}{r.error ? `: ${r.error}` : ''}</div>)
                    : <div style={{ color: 'var(--t2)' }}>Everyone is up to date in QuickBooks.</div>}
                <div style={{ marginTop: 10 }}><b>2. Hours</b></div>
                {qboSent.hoursError
                  ? <div style={{ color: 'var(--red)' }}>Hours did not reach QuickBooks: {qboSent.hoursError}</div>
                  : (qboSent.hours || []).length
                    ? qboSent.hours.map(r => <div key={'h' + r.key} style={{ color: good.includes(r.result) ? 'var(--t2)' : 'var(--red)' }}>{r.name}: {HOURS[r.result] || r.result}{r.hours != null ? ` (${Number(r.hours).toFixed(2)} h)` : ''}{r.error ? `: ${r.error}` : ''}</div>)
                    : <div style={{ color: 'var(--t3)' }}>No hours needed sending.</div>}
                {tipped.length > 0 && (
                  <>
                    <div style={{ marginTop: 10 }}><b>3. Check and finish on the pay run in QuickBooks</b></div>
                    <div style={{ color: 'var(--t3)', fontSize: 15 }}>Hours are already in QuickBooks, as one figure a day. QuickBooks gives no software a way to send tips, or the split into overtime and time off, so enter those on the pay run. The rate is what ServOS paid at: it should match the rate QuickBooks shows.</div>
                    <div style={{ overflowX: 'auto', marginTop: 6 }}>
                      <table style={{ borderCollapse: 'collapse', fontSize: 16, minWidth: 560 }}>
                        <thead><tr style={{ textAlign: 'right', color: 'var(--t3)' }}>
                          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Employee</th><th style={{ padding: '4px 8px' }}>Rate</th><th style={{ padding: '4px 8px' }}>Regular h</th><th style={{ padding: '4px 8px' }}>Overtime h</th><th style={{ padding: '4px 8px' }}>Time off h</th><th style={{ padding: '4px 8px' }}>Paycheck tips</th><th style={{ padding: '4px 8px' }}>Cash tips</th>
                        </tr></thead>
                        <tbody>{tipped.map(p => (
                          <tr key={p.key} style={{ textAlign: 'right', borderTop: '1px solid var(--bdr)' }}>
                            <td style={{ textAlign: 'left', padding: '4px 8px' }}>{p.name}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{p.salary > 0 ? 'salary' : p.blendedRate != null ? money(p.blendedRate) : ''}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{p.regular.toFixed(2)}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{p.overtime.toFixed(2)}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{p.ptoHours.toFixed(2)}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{money(p.paycheckTips)}</td>
                            <td className="mono" style={{ padding: '4px 8px' }}>{money(p.cashTips)}</td>
                          </tr>))}</tbody>
                      </table>
                    </div>
                  </>
                )}
              </>);
            })()}
          </div>
        )}

        {run && !closedRecord && run.pendingTimesheets > 0 && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', marginBottom: 14 }}>
            <span style={{ color: 'var(--red)', marginTop: 1 }}><Icon name="warn" size={15} /></span>
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
              <b>Finish approving timesheets first</b> — {run.pendingTimesheets} timesheet{run.pendingTimesheets === 1 ? ' is' : 's are'} still pending in this period. Approve (or delete) them under Timesheets, run payroll again, then close. Closing is blocked until the period is fully approved.
            </div>
          </div>
        )}

        {/* 5.12.154: timesheets added to an earlier pay period after it was closed. */}
        {run && !closedRecord && run.lateTimesheets?.pending > 0 && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', marginBottom: 14 }}>
            <span style={{ color: 'var(--red)', marginTop: 1 }}><Icon name="warn" size={15} /></span>
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
              <b>{run.lateTimesheets.pending} late timesheet{run.lateTimesheets.pending === 1 ? ' is' : 's are'} still pending.</b> {run.lateTimesheets.pending === 1 ? 'It was' : 'They were'} added to an earlier pay period after it was closed. Approve them under Timesheets to pay them in this run, or delete them. Closing is blocked until then.
            </div>
          </div>
        )}
        {run && !closedRecord && run.lateTimesheets?.count > 0 && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(245,166,35,.10)', border: '1px solid var(--amber)', marginBottom: 14 }}>
            <span style={{ color: 'var(--amber)', marginTop: 1 }}><Icon name="warn" size={15} /></span>
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
              <b>{run.lateTimesheets.count} late timesheet{run.lateTimesheets.count === 1 ? '' : 's'} ({run.lateTimesheets.hours} hours, {run.lateTimesheets.people} {run.lateTimesheets.people === 1 ? 'person' : 'people'}) are paid in this run.</b> They were added to an earlier pay period after it was closed (the first is on {run.lateTimesheets.oldest}). They are paid at their own rate as regular hours. Overtime, daily overtime, meal break premiums and the tip credit top up are not worked out again for those past days: check them and add anything owed by hand.
            </div>
          </div>
        )}
        {run && missing.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(245,166,35,.10)', border: '1px solid var(--amber)', marginBottom: 14 }}>
            <span style={{ color: 'var(--amber)', marginTop: 1 }}><Icon name="warn" size={15} /></span>
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
              <b>Tips missing for {missing.length} week{missing.length === 1 ? '' : 's'}</b> — no {runWord} yet for {missing.map(w => weekOf(w)).join(', ')}.
              Run them under <b>{poolName}</b>, then run payroll again so tips land in this period.
            </div>
          </div>
        )}
        {run && troncRuns.length > 0 && missing.length === 0 && (
          <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 12 }}>
            Pooled tips from {troncRuns.length} {runWord}{troncRuns.length === 1 ? '' : 's'} ({troncRuns.map(r => weekOf(r.week_start)).join(', ')}) — all weeks in this period covered.
          </div>
        )}
        {run && Number(run.unattributedTips) > 0 && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', marginBottom: 14 }}>
            <span style={{ color: 'var(--red)', marginTop: 1 }}><Icon name="warn" size={15} /></span>
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
              {/* 5.12.57: the Tipping Act is UK law; a US venue reads the FLSA rule. */}
              {pack.country === 'US'
                ? <><b>{money(run.unattributedTips)} of direct tips couldn't be matched to a staff member</b>: checks with no or unknown server. Tips belong to the staff who earned them (FLSA): link POS users to staff records (Staff, Set as POS user), or add this amount to the tip pool.</>
                : <><b>{money(run.unattributedTips)} of direct tips couldn't be matched to a staff member</b>: checks with no or unknown server. The Tipping Act requires 100% of tips to reach staff: link POS users to staff records (Staff → Set as POS user), or add this amount to the tronc pool.</>}
            </div>
          </div>
        )}
        {run && run.policy && (
          <div style={{ fontSize:15, color: 'var(--t4)', marginBottom: 12 }}>
            Tipping policy: {run.policy.tipMode === 'direct' ? 'card tips go to the seller' : run.policy.tipMode === 'hybrid' ? `seller keeps ${run.policy.directPct}% of their tips, rest pooled` : 'all card tips pooled'}
            {pack.country === 'UK'
              ? <> · allocation by {run.policy.allocator === 'troncmaster' ? 'independent troncmaster — tips are PAYE-taxed but NIC-free (HMRC E24); do not adjust these figures' : 'the business — tips attract employee + employer NICs'} · tips never count toward National Minimum Wage.</>
              : <> · US FLSA: tips belong to staff — managers/supervisors can't receive pooled tips; tips are reported separately from wages and tip-credit rules vary by state.</>}
          </div>
        )}

        {computing ? (
          <LoadingCard label="Computing payroll…" />
        ) : run === null ? (
          <EmptyState
            icon="status"
            title="Run this pay period"
            body={usExport ? "Computes each person's pay from approved timesheets and adds their tip pool share, all on the server. Export the result as CSV for your payroll provider." : "Computes each person's base pay from approved timesheets and adds their tronc tip share — all server-side. Export the result as CSV with bank details to pay them."}
            cta="Run payroll"
            onCta={() => compute()}
          />
        ) : run.staff.length === 0 ? (
          <EmptyState
            icon="clock"
            title="Nothing to pay in this period"
            body={`No approved timesheets and no ${runWord}s fall inside these dates. Approve timesheets under Timesheets, run tips under ${poolName}, then run again.`}
          />
        ) : (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={th}>Staff</th>
                    {!usExport && <th style={th}>Bank</th>}
                    <th style={{ ...th, textAlign: 'right' }}>Hours</th>
                    {usExport && <th style={{ ...th, textAlign: 'right' }}>Overtime</th>}
                    {usExport && <th style={{ ...th, textAlign: 'right' }} title="Half time on each overtime hour, at the week's blended regular rate across every site">OT premium</th>}
                    {withTopUp && <th style={{ ...th, textAlign: 'right' }} title="Paid when a tipped server's cash wage plus tips comes to less than the minimum wage for the week">Tip top up</th>}
                    {withCa && <th style={{ ...th, textAlign: 'right' }} title="California: one hour at the regular rate for each day a needed meal break was missed or short">Meal premium</th>}
                    <th style={{ ...th, textAlign: 'right' }}>Base pay</th>
                    {withSalary && <th style={{ ...th, textAlign: 'right' }} title={activeText("Head office staff: the annual salary for this pay period, with no timesheets. Not in this site's [[labour]]")}>Salary</th>}
                    {withPrem && <th style={{ ...th, textAlign: 'right' }}>Premiums</th>}
                    <th style={{ ...th, textAlign: 'right' }}>{hw}</th>
                    <th style={{ ...th, textAlign: 'right' }}>Tips (direct)</th>
                    <th style={{ ...th, textAlign: 'right' }}>Tips (pooled)</th>
                    {withPaidCash && <th style={{ ...th, textAlign: 'right' }} title="Tips already handed over in cash from the drawer: taxed, not paid again">Paid in cash</th>}
                    {withPaidCash && <th style={{ ...th, textAlign: 'right' }} title="Tips payroll still pays: direct plus pooled, less what was paid in cash">Tips to pay</th>}
                    {withCashTips && <th style={{ ...th, textAlign: 'right' }} title="Cash tips staff declared at clock out. Reported to payroll as tips; not added to the total you pay">Cash tips (declared)</th>}
                    <th style={{ ...th, textAlign: 'right' }}>Total</th>
                    {withAdj && <th style={{ ...th, textAlign: 'right' }} title="Payroll adjustments: before tax ones change gross pay, after tax ones net pay. Not in Total: your payroll software works out the tax">Adjustments</th>}
                  </tr>
                </thead>
                <tbody>
                  {run.staff.map(r => (
                    <tr key={r.staff_id}>
                      <td style={td}>{nameOf(r.staff_id)}{r.head_office && <div style={{ fontSize:15, color: 'var(--t3)' }}>Head office</div>}</td>
                      {!usExport && <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: bankOf(r.staff_id) ? 'var(--t3)' : 'var(--red)' }}>
                        {/* v5.5.973: show the ACCOUNT NAME above the numbers — it is what
                            the payer checks against the bank's payee warning. */}
                        {staffById[r.staff_id]?.bankAccountName && bankOf(r.staff_id) && (
                          <div style={{ fontFamily: 'inherit', color: 'var(--t2)', fontWeight: 600 }}>{staffById[r.staff_id].bankAccountName}</div>
                        )}
                        {bankOf(r.staff_id) || 'No bank on file'}
                      </td>}
                      <td style={{ ...td, textAlign: 'right' }} className="mono">
                        {Number(r.hours || 0).toFixed(2)}
                        {/* 5.12.36: the same person's hours at their other sites count toward their 40. */}
                        {usExport && Number(r.other_site_hours) > 0 && <div style={{ fontSize:15, color: 'var(--t3)' }}>+{Number(r.other_site_hours).toFixed(2)} at other sites</div>}
                      </td>
                      {usExport && <td style={{ ...td, textAlign: 'right' }} className="mono">{Number(r.overtime_hours || 0).toFixed(2)}{Number(r.double_time_hours) > 0 && <div style={{ fontSize:15, color: 'var(--t3)' }}>+{Number(r.double_time_hours).toFixed(2)} double time</div>}</td>}
                      {usExport && <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.regular_rate != null ? `Blended regular rate ${money(r.regular_rate)} an hour` : undefined}>
                        {r.overtime_premium ? money(r.overtime_premium) : <span style={{ color: 'var(--t4)' }}>—</span>}
                      </td>}
                      {withTopUp && <td style={{ ...td, textAlign: 'right' }} className="mono" title={topUpTitle(r)}>
                        {r.tip_credit_topup ? money(r.tip_credit_topup) : <span style={{ color: 'var(--t4)' }}>—</span>}
                      </td>}
                      {withCa && <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.meal_premium_days ? `${r.meal_premium_days} day${r.meal_premium_days === 1 ? '' : 's'}` : undefined}>{r.meal_premium ? money(r.meal_premium) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                      <td style={{ ...td, textAlign: 'right' }} className="mono">{money(r.pay)}</td>
                      {withSalary && <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.salary_basis === 'part' ? `Part period: ${r.salary_days} days employed` : r.salary_basis === 'days' ? `${r.salary_days} days at the salary over 365` : undefined}>{r.salary ? money(r.salary) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                      {withPrem && <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.premium_hours ? `${Number(r.premium_hours).toFixed(1)}h at a premium` : undefined}>{r.premium_pay ? money(r.premium_pay) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                      <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.holiday_hours ? `${Number(r.holiday_hours).toFixed(1)}h paid ${holidayWordLower(pack)}` : undefined}>
                        {r.holiday_pay ? money(r.holiday_pay) : <span style={{ color: 'var(--t4)' }}>—</span>}
                      </td>
                      <td style={{ ...td, textAlign: 'right' }} className="mono" title={r.tips_refunded ? `${money(r.tips_refunded)} of refunded tips already taken off` : undefined}>{r.tips_direct ? money(r.tips_direct) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>
                      <td style={{ ...td, textAlign: 'right' }} className="mono">{r.tips_tronc ? money(r.tips_tronc) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>
                      {withPaidCash && <td style={{ ...td, textAlign: 'right' }} className="mono">{r.tips_paid_cash ? money(r.tips_paid_cash) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                      {withPaidCash && <td style={{ ...td, textAlign: 'right' }} className="mono">{money(r.tips_on_payroll ?? r.tips ?? 0)}</td>}
                      {withCashTips && <td style={{ ...td, textAlign: 'right' }} className="mono">{r.tips_cash_declared ? money(r.tips_cash_declared) : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                      <td style={{ ...td, textAlign: 'right', fontWeight: 700 }} className="mono">{money(r.total)}</td>
                      {withAdj && <td style={{ ...td, textAlign: 'right' }} className="mono" title={(r.adj_lines || []).map((l) => adjLineWords(l, pack.country)).join('\n') || undefined}>
                        {!Number(r.adj_before_tax) && !Number(r.adj_after_tax) ? <span style={{ color: 'var(--t4)' }}>—</span> : <>
                          {Number(r.adj_before_tax) !== 0 && <div>{signed(r.adj_before_tax)} <span style={{ fontSize:15, color: 'var(--t3)' }}>before tax</span></div>}
                          {Number(r.adj_after_tax) !== 0 && <div>{signed(r.adj_after_tax)} <span style={{ fontSize:15, color: 'var(--t3)' }}>after tax</span></div>}
                        </>}
                      </td>}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td style={{ ...td, fontWeight: 700, borderBottom: 'none' }}>Total</td>
                    <td style={{ ...td, borderBottom: 'none' }} />
                    <td style={{ ...td, borderBottom: 'none' }} />
                    {usExport && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.overtime_premium || 0)}</td>}
                    {withTopUp && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tip_credit_topup || 0)}</td>}
                    {withCa && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.meal_premium || 0)}</td>}
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.pay)}</td>
                    {withSalary && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.head_office_salary || 0)}</td>}
                    {withPrem && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.premium_pay || 0)}</td>}
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.holiday_pay || 0)}</td>
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tips_direct)}</td>
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tips_tronc)}</td>
                    {withPaidCash && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tips_paid_cash || 0)}</td>}
                    {withPaidCash && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tips_on_payroll || 0)}</td>}
                    {withCashTips && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.tips_cash_declared || 0)}</td>}
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none' }} className="mono">{money(run.totals.total)}</td>
                    {withAdj && <td style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 'none', fontSize:15 }} className="mono">
                      {Number(run.totals.adj_before_tax) !== 0 && <div>{signed(run.totals.adj_before_tax)} before</div>}
                      {Number(run.totals.adj_after_tax) !== 0 && <div>{signed(run.totals.adj_after_tax)} after</div>}
                    </td>}
                  </tr>
                </tfoot>
              </table>
            </div>
            {(run.tipFlags || []).map((f) => (
              <div key={`${f.code}:${f.staffId}`} style={{ fontSize:16, color: 'var(--amber)', marginTop: 10 }}>
                {f.code === 'refund_over_tips'
                  ? `${nameOf(f.staffId)} had ${money(f.amount)} more tips refunded this period (from sales in an earlier period) than tips earned in it. Their tips are 0 here, never taken off their wages: settle the rest by hand if needed.`
                  : `${nameOf(f.staffId)} was given ${money(f.amount)} more in cash tips than their tips for this period. Check the tips paid in cash.`}
              </div>
            ))}
            {withAdj && (
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 10, lineHeight: 1.55 }}>
                Adjustments are not in Total. The CSV has them in their own columns. Xero and QuickBooks payroll files carry hours only, so enter adjustments there by hand.
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setAdjOpen(true)} title="Money added to or taken off someone's pay in this period, before or after tax">Adjustments</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setPayoutsOpen(true)} title="Tips handed to staff in cash from the drawer: payroll taxes them but does not pay them again">Tips paid in cash</button>
              <button className="btn btn-ghost btn-sm" onClick={exportCsv}><Icon name="tag" size={14} /> {usExport ? 'Export CSV (US payroll)' : 'Export CSV (BACS)'}</button>
            </div>
          </>
        )}
      </Card>

      {/* ── Payroll history — every closed period, the permanent record ── */}
      {history.length > 0 && (
        <Card>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Payroll history</div>
          <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 12 }}>Closed pay runs — immutable records. Each run marked its period's timesheets as paid and is in the audit log.</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={th}>Period</th>
                  <th style={th}>Pay day</th>
                  <th style={{ ...th, textAlign: 'right' }}>Staff</th>
                  <th style={{ ...th, textAlign: 'right' }}>Wages</th>
                  <th style={{ ...th, textAlign: 'right' }}>Tips</th>
                  <th style={{ ...th, textAlign: 'right' }}>Total</th>
                  <th style={th}>Closed</th>
                  <th style={{ ...th, textAlign: 'right' }} />
                </tr>
              </thead>
              <tbody>
                {history.map(h => (
                  <tr key={h.id}>
                    <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15 }}>{fmtDay(h.periodStart)}{pack.country === 'US' ? ' to ' : ' – '}{fmtDay(h.periodEnd)}</td>
                    <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: 'var(--t3)' }}>{h.payDate ? fmtDay(h.payDate) : '—'}</td>
                    <td style={{ ...td, textAlign: 'right' }} className="mono">{h.lines.length}</td>
                    {/* 5.12.57: wages are Total minus tips (overtime premium, tip top up, meal premium, holiday,
                        premiums and head office salary included), so Wages + Tips = Total on every row. */}
                    <td style={{ ...td, textAlign: 'right' }} className="mono">{money(wagesOf(h.totals))}</td>
                    <td style={{ ...td, textAlign: 'right' }} className="mono">{money(h.totals.tips ?? ((h.totals.tips_direct || 0) + (h.totals.tips_tronc || 0)))}</td>
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700 }} className="mono">{money(h.totals.total)}</td>
                    <td style={{ ...td, fontSize:15, color: 'var(--t3)' }}>{localeDateString(new Date(h.createdAt), { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      <button className="btn btn-ghost btn-xs" title="View this run in the period selector" onClick={() => { setPeriod(payPeriod(payCfg, new Date(h.periodStart + 'T00:00:00'))); setRun(null); }}>View</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {usExport && <AcaCard ctx={ctx} />}
      {adjOpen && <PayAdjustmentsModal ctx={ctx} staff={staff} period={period} money={money} onClose={() => setAdjOpen(false)} onChanged={() => compute()} showToast={showToast} />}
      {payoutsOpen && <TipPayoutsModal ctx={ctx} staff={staff} period={period} money={money} onClose={() => setPayoutsOpen(false)} onChanged={() => compute()} showToast={showToast} />}
    </div>
  );
}

// 5.12.38: health cover (ACA) hours for a US venue, counted at every site a person works at. Who is
// full time (130 hours of service in a month), and the company's full time plus full time equivalents
// against the 50 that makes it an Applicable Large Employer. The rules: _shared/acaHours.js.
function AcaCard({ ctx }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    wf.invokeCompute('aca.hours', { location_id: ctx.locationId })
      .then((r) => { if (!alive) return; if (r?.ok) setData(r); else setErr(r?.error || 'Could not read the hours'); })
      .catch((e) => { if (alive) setErr(e?.message || 'Could not read the hours'); });
    return () => { alive = false; };
  }, [ctx.locationId]);
  const monthWord = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const last3 = data ? data.months.slice(-4, -1) : [];
  const lastFull = data ? data.months[data.months.length - 2] : null;
  const co = data?.company;
  return (
    <Card style={{ marginTop: 16 }}>
      <div style={{ fontSize: 15, fontWeight: 700 }}>Health cover hours (ACA)</div>
      <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 4, marginBottom: 12 }}>
        Hours of service each month at <b>every site</b> a person works at. <b>130 hours</b> in a month is full time for health cover.
        Approved timesheets only: paid leave also counts as hours of service, so add it in your payroll provider.
      </div>
      {err ? <div style={{ fontSize:16, color: 'var(--red)' }}>{err}</div> : !data ? <div style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</div> : (
        <>
          {co && lastFull && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <Badge tone={co.large ? 'amber' : 'green'}>{co.large ? 'Large employer: must offer health cover' : 'Under 50: not a large employer'}</Badge>
              <span style={{ fontSize:16, color: 'var(--t2)' }}>
                Company, every site: <b>{co.average}</b> full time and equivalents a month over the last 12 months (50 or more is a large employer). {monthWord(lastFull)}: {co.byMonth[lastFull]?.fullTime ?? 0} full time, {co.byMonth[lastFull]?.fte ?? 0} equivalents.
              </span>
            </div>
          )}
          {data.people.length === 0 ? <div style={{ fontSize:16, color: 'var(--t3)' }}>No approved hours in the last 12 months.</div> : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>
                  <th style={th}>Staff</th>
                  {last3.map(m => <th key={m} style={{ ...th, textAlign: 'right' }}>{monthWord(m)}</th>)}
                  <th style={{ ...th, textAlign: 'right' }} title="Months in the last 12 with 130 hours or more">Full time months</th>
                </tr></thead>
                <tbody>
                  {data.people.map(p => (
                    <tr key={p.staffId}>
                      <td style={td}>{p.name}{p.linked && <span style={{ fontSize:15, color: 'var(--t3)' }}> · every site</span>}</td>
                      {last3.map(m => { const x = p.months.find(y => y.month === m) || { hours: 0 }; return (
                        <td key={m} style={{ ...td, textAlign: 'right', fontWeight: x.fullTime ? 700 : 400, color: x.fullTime ? 'var(--t1)' : 'var(--t3)' }} className="mono"
                          title={x.hours !== x.here ? `${x.here} h here, ${Math.round((x.hours - x.here) * 10) / 10} h at other sites` : undefined}>{x.hours}</td>
                      ); })}
                      <td style={{ ...td, textAlign: 'right' }} className="mono">{p.fullTimeMonths}/12</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// 5.12.149: tips handed to staff in cash from the drawer, for this pay period (wf_tip_payouts,
// SQL 20261225a). Payroll reports them as tips and does not pay them again.
function TipPayoutsModal({ ctx, staff, period, money, onClose, onChanged, showToast }) {
  const [list, setList] = useState(undefined);   // undefined loading, null SQL not run
  const [form, setForm] = useState({ staffId: staff?.[0]?.id || '', date: period.endIso <= new Date().toISOString().slice(0, 10) ? period.endIso : new Date().toISOString().slice(0, 10), amount: '', note: '' });
  const [busy, setBusy] = useState(false);
  const nameOf = (id) => (staff || []).find((s) => s.id === id)?.name || 'Former staff member';
  async function load() {
    try { setList(await wf.loadTipPayouts(ctx.locationId, period.startIso, period.endIso)); }
    catch (e) { showToast?.('Could not load: ' + e.message, 'error'); setList([]); }
  }
  useEffect(() => { load(); }, [period.startIso]);   // eslint-disable-line react-hooks/exhaustive-deps
  async function add() {
    const c = cleanTipPayout(form);
    if (c.error) { showToast?.(c.error, 'error'); return; }
    if (c.payout.date < period.startIso || c.payout.date > period.endIso) { showToast?.('Choose a day inside this pay period.', 'error'); return; }
    setBusy(true);
    try { await wf.addTipPayout(c.payout, ctx.locationId, ctx.orgId, ctx.actor?.id); setForm((f) => ({ ...f, amount: '', note: '' })); await load(); onChanged?.(); showToast?.('Saved', 'success'); }
    catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }
  async function remove(p) {
    if (!window.confirm(`Delete ${money(p.amount)} paid to ${nameOf(p.staffId)}?`)) return;
    try { await wf.deleteTipPayout(p.id); await load(); onChanged?.(); }
    catch (e) { showToast?.('Could not delete: ' + e.message, 'error'); }
  }
  const field = { width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg)', color: 'var(--t1)', fontSize:16 };
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 560 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Tips paid in cash</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 14, lineHeight: 1.55 }}>Tips handed to someone in cash from the drawer ({period.label}). Payroll still reports them as tips, but takes them off what it pays, so nobody is paid twice.</div>
        {list === null && <div style={{ fontSize:16, color: 'var(--t3)' }}>This needs the database update 20261225a. It works once that is run.</div>}
        {list !== null && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 0.8fr', gap: 8, marginBottom: 8 }}>
              <select style={field} value={form.staffId} onChange={(e) => setForm((f) => ({ ...f, staffId: e.target.value }))}>
                {(staff || []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <input type="date" style={field} min={period.startIso} max={period.endIso} value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
              <input inputMode="decimal" style={field} placeholder="Amount" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') }))} />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <input style={field} placeholder="Note (optional)" maxLength={200} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
              <button className="btn btn-acc btn-sm" disabled={busy} onClick={add}>Add</button>
            </div>
            {list === undefined && <div style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</div>}
            {Array.isArray(list) && list.length === 0 && <div style={{ fontSize:16, color: 'var(--t3)' }}>None recorded in this pay period.</div>}
            {Array.isArray(list) && list.length > 0 && (
              <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                {list.map((p) => (
                  <div key={p.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--bdr)', fontSize:16 }}>
                    <span style={{ flex: 1 }}>{nameOf(p.staffId)}{p.note ? <span style={{ color: 'var(--t3)' }}> · {p.note}</span> : null}</span>
                    <span className="mono" style={{ color: 'var(--t3)' }}>{p.paidOn}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>{money(p.amount)}</span>
                    <button className="btn btn-ghost btn-xs" onClick={() => remove(p)} title="Delete">Delete</button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
