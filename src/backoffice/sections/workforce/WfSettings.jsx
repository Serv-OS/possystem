// src/backoffice/sections/workforce/WfSettings.jsx
//
// Workforce → SETTINGS. Three cards:
//   (1) VENUE   — labour target %, holiday accrual rate %, currency, sales source.
//   (2) SECTIONS— add / edit / delete service sections (name, colour, min coverage).
//   (3) ROLES   — pointer to the rate card, which lives under Pay & rates.
// Percentages are shown as whole numbers but stored as 0..1 fractions.

import { useState, useEffect, useRef } from 'react';
import { readTemplateFile, insertAt } from '../../../staff/templateFile';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, th, td, inputStyle, labelStyle, LoadingCard } from '../../../staff/wfUi';
import { SECTION_COLOURS } from '../../../staff/roleSections';
import * as wf from '../../../staff/wfData';
import { payPeriod, shiftPayPeriod } from '../../../staff/wfWeek';
import WfGeofenceCard from './WfGeofenceCard';
import { ExitSurveySettingsCard } from './WfExitSurveys';
// 5.12.148: payroll shared core part 2, the employer that pays this site's staff.
import WfEmployerCard from './WfEmployerCard';
import WfBambooHRCard from './WfBambooHRCard';
import { activeRegionPack } from '../../../lib/regionPack';
import { localeDateString } from '../../../lib/venueDates';
import { overtimeRules, FEDERAL_MINIMUM_WAGE } from '../../../../supabase/functions/_shared/multiSiteOvertime.js';
import { CURRENCIES as ALL_CURRENCIES } from '../../../lib/currency';
import { US_STATE_BREAKS, usBreakRule, usBreakWords } from '../../../../supabase/functions/_shared/usBreaks.js';
// 5.12.57: UK law words (12.07%, Working Time Regulations, tronc, HMRC) only at UK venues; the built in
// templates follow the venue's country; the tip pool's name follows the venue.
import { templatesForVenue } from '../../../staff/docTemplates';
import { tipPoolName } from '../../../staff/payLaw';
import { activeText, activeUsWords, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

// v5.11.101: pay period types and their names. Which ones a venue may pick follows the region pack
// (a US venue adds semi-monthly). Fixed lengths roll on from an anchor; semi-monthly is the 1st to
// the 15th and the 16th to the month end, so it needs no anchor.
const PAY_TYPE_LABEL = { monthly: 'Monthly', weekly: 'Weekly', fortnightly: 'Fortnightly (2 weeks)', fourweekly: 'Every 4 weeks', semimonthly: 'Twice a month (1st to 15th, 16th to month end)' };
const ANCHORED = ['weekly', 'fortnightly', 'fourweekly'];

// Live "what you'll get" line under the pay-period fields — current period,
// the next one, and the computed pay day, straight from the same function
// "Run payroll" uses, so what you see here is exactly what payroll runs on.
function PayPeriodPreview({ payType, payStartDay, payAnchor, payDayDom, payDayOffset, payDayMonthOffset, payDayShift, country }) {
  const fixed = payType !== 'monthly';
  if (ANCHORED.includes(payType) && !payAnchor) return <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 10 }}>{activeUsWords() ? 'Set the first period start date to see the pay periods.' : 'Set the first period start date to see the schedule.'}</div>;
  const cfg = {
    payPeriodType: payType,
    payPeriodStartDay: parseInt(payStartDay, 10) || 1,
    payPeriodAnchor: ANCHORED.includes(payType) ? payAnchor : null,
    payDay: fixed ? (payDayOffset === '' ? null : parseInt(payDayOffset, 10) || 0)
      : (payDayDom === '' ? null : parseInt(payDayDom, 10) || 0),
    payDayMonthOffset: parseInt(payDayMonthOffset, 10) || 0,
    payDayShift: payDayShift || 'none',
    country,
  };
  let cur, next;
  try { cur = payPeriod(cfg); next = shiftPayPeriod(cfg, cur.startIso, 1); } catch { return null; }
  const fmt = iso => localeDateString(new Date(iso + 'T00:00:00'), { weekday: 'short', day: 'numeric', month: 'short' }, country);   // 5.12.57: the venue's way
  return (
    <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 10, lineHeight: 1.7 }}>
      <span style={{ fontWeight: 700, color: 'var(--t2)' }}>Current period:</span> {cur.label} · paid <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{fmt(cur.payDateIso)}</span>
      <br /><span style={{ fontWeight: 700, color: 'var(--t2)' }}>Next:</span> {next.label} · paid <span style={{ fontFamily: 'var(--font-mono)' }}>{fmt(next.payDateIso)}</span>
    </div>
  );
}

const SALES_SOURCES = [
  { v: 'pos', lbl: 'POS: live takings' },
  { v: 'manual', lbl: 'Manual — entered by managers' },
];
// 5.12.342: the section colours are shared with Positions & rates (a section made there).

const pct = frac => Math.round(Number(frac || 0) * 1000) / 10; // fraction -> whole-ish %

// The settings page: help text readable (the two faintest greys become the readable one, on this
// page only), checkboxes a real size beside their words, and every setting one row: its label and
// box on the left, its help text beside it on the right, a line between settings. Nothing is
// squeezed into columns, so a long help line never pushes other boxes about. Narrow: stacked.
const WFS_CSS = `
.wfs-page { --t3: var(--t2); --t4: var(--t2); }
.wfs-page input[type=checkbox] { width: 20px; height: 20px; margin: 2px 0 0; flex-shrink: 0; accent-color: var(--acc); cursor: pointer; }
.wfs-grid { display: flex !important; flex-direction: column; gap: 0 !important; }
.wfs-grid > * { display: grid; grid-template-columns: minmax(0, 340px) minmax(0, 1fr); column-gap: 28px; row-gap: 6px; align-items: start; padding: 14px 0; border-top: 1px solid var(--bdr); }
.wfs-grid > *:first-child { border-top: 0; padding-top: 2px; }
.wfs-grid > * > * { grid-column: 1; }
.wfs-grid > * > label:first-child { margin-bottom: 0 !important; }
.wfs-grid > * > :nth-child(3) { grid-column: 2; grid-row: 1 / span 2; margin-top: 0 !important; align-self: center; max-width: 620px; line-height: 1.5; }
.wfs-grid > [style*="grid-column"] > * { grid-column: 1 / -1 !important; grid-row: auto !important; align-self: start !important; max-width: none; }
.wfs-grid > label { max-width: none; }
@media (max-width: 900px) {
  .wfs-grid > * { grid-template-columns: minmax(0, 1fr); }
  .wfs-grid > * > :nth-child(3) { grid-column: 1; grid-row: auto; }
}
`;

export default function WfSettings({ ctx, staff, roles, sections, settings, week, showToast, onSettingsSaved, onSectionsChanged }) {
  // v5.11.101: the region pack follows the venue (its currency, set in Location settings). No switch here.
  const pack = activeRegionPack();
  const [loading, setLoading] = useState(true);
  const [secList, setSecList] = useState(sections || []);
  const [editing, setEditing] = useState(null); // section being added/edited

  // Venue form fields (whole-number percentages for the inputs)
  const [labourTarget, setLabourTarget] = useState('');
  const [maxDaysInRow, setMaxDaysInRow] = useState('5');     // AI rota rule (settings.rotaRules)
  const [minRestHours, setMinRestHours] = useState('11');    // AI rota rule (settings.rotaRules)
  const [accrualRate, setAccrualRate] = useState('');
  const currency = pack.currency;   // follows the venue (v5.11.101); was a separate Workforce choice
  const [salesSource, setSalesSource] = useState('pos');
  const [payStartDay, setPayStartDay] = useState('1');
  const [payType, setPayType] = useState('monthly');
  const [payAnchor, setPayAnchor] = useState('');       // fixed-length: first period start (date)
  const [payDayDom, setPayDayDom] = useState('');       // monthly: day-of-month paid (0 = last day)
  const [payDayOffset, setPayDayOffset] = useState(''); // fixed-length: days after period end
  // v5.5.989 — pay DATE policy. The day-of-month resolves in the month the
  // period ENDS; this offset pushes it a further whole month on, and the shift
  // implements the "paid on the last working day" ask.
  const [payDayMonthOffset, setPayDayMonthOffset] = useState('0');
  const [payDayShift, setPayDayShift] = useState('none');
  // What a DAY of holiday is worth, in hours, for someone with no timesheet
  // history yet (Peter, 10 Aug: 'is it defaulting to 8?' — yes, and now you can
  // change it). Once real worked weeks exist, the statutory 52-week average
  // takes over per person automatically and this number stops mattering.
  const [holidayDayHours, setHolidayDayHours] = useState('8');
  const [paidBreaks, setPaidBreaks] = useState(false);  // venue policy: breaks paid by default
  // v5.5.969 break policy: venue default break length + auto-deduct when no
  // break was punched (customer ask: "30 min unpaid as standard, automatic").
  const [defaultBreakMins, setDefaultBreakMins] = useState('30');
  const [autoBreak, setAutoBreak] = useState(false);
  // 5.12.52: US venues pick their state's meal break rule (_shared/usBreaks.js); none for Utah.
  const [usBreakState, setUsBreakState] = useState('');
  const [usMealAfter, setUsMealAfter] = useState('');
  const [usMealMins, setUsMealMins] = useState('');
  // 5.12.53: California daily overtime and meal break premium (_shared/caOvertime.js), on unless off.
  const [caDailyOt, setCaDailyOt] = useState(true);
  const [caMealPremium, setCaMealPremium] = useState(true);
  const [autoBreakHours, setAutoBreakHours] = useState('6');
  // Tipping policy (Employment (Allocation of Tips) Act 2023): how card tips
  // are distributed + who decides allocation (drives NIC treatment).
  const [tipMode, setTipMode] = useState('pool');           // pool | direct | hybrid
  const [directPct, setDirectPct] = useState('50');         // hybrid: % the seller keeps
  const [tipAllocator, setTipAllocator] = useState('employer'); // employer | troncmaster
  const [troncmasterName, setTroncmasterName] = useState('');
  const [savingVenue, setSavingVenue] = useState(false);
  // v5.11.101: open shifts and swaps. 'manager' (a manager approves every claim and swap, the
  // default) or 'instant'; and the most hours a week someone can reach by claiming (blank: no cap).
  const [swapApproval, setSwapApproval] = useState('manager');
  const [swapMaxHours, setSwapMaxHours] = useState('');
  // v5.11.101: the day the work week starts (US overtime counts hours over 40 in a work week).
  const [workweekStart, setWorkweekStart] = useState('1');
  // 5.12.41 (US): the minimum wage tip credit overtime is worked out on, and which positions earn no
  // overtime (exempt). One rule with payroll and the reports (_shared/multiSiteOvertime.js overtimeRules).
  const [minimumWage, setMinimumWage] = useState('');
  // 5.12.49: US venues ask staff for cash tips at clock out unless switched off (_shared/cashTips.js).
  const [askCashTips, setAskCashTips] = useState(true);
  // 5.12.54 (UK and US): a staff app clock in with no shift at a linked site asks which site, or refuses.
  const [clockInNoShift, setClockInNoShift] = useState('ask');
  // 5.12.56 (UK and US): head office staff (_shared/headOffice.js). Off by default; off, nothing changes.
  const [headOffice, setHeadOffice] = useState(false);
  // 5.12.51: US paid time off (_shared/usPto.js). Off by default; no law requires it.
  const [ptoEnabled, setPtoEnabled] = useState(false);
  const [ptoEvery, setPtoEvery] = useState('30');
  const [ptoYearCap, setPtoYearCap] = useState('');
  const [otExempt, setOtExempt] = useState({});
  // v5.11.101: pay premiums (wf_venue_settings.premiums), applied in payroll and the rota cost.
  const [premWeekend, setPremWeekend] = useState('');
  const [premHoliday, setPremHoliday] = useState('');
  const [premNight, setPremNight] = useState('');
  const [premNightFrom, setPremNightFrom] = useState('23:00');
  const [premNightTo, setPremNightTo] = useState('06:00');

  // Seed venue form from props.settings
  useEffect(() => {
    setLabourTarget(String(pct(settings?.labourTargetPct ?? 0.28)));
    setMaxDaysInRow(String(settings?.settings?.rotaRules?.maxDaysInRow ?? 5));
    setMinRestHours(String(settings?.settings?.rotaRules?.minRestHours ?? 11));
    setAccrualRate(String(pct(settings?.accrualRate ?? 0.1207)));
    setSalesSource(settings?.salesSource || 'pos');
    setPayStartDay(String(settings?.payPeriodStartDay ?? 1));
    setPayType(settings?.payPeriodType || 'monthly');
    setPayAnchor(settings?.payPeriodAnchor || '');
    const fixed = ['weekly', 'fortnightly', 'fourweekly', 'semimonthly'].includes(settings?.payPeriodType);
    setPayDayDom(!fixed && settings?.payDay != null ? String(settings.payDay) : '');
    setPayDayOffset(fixed && settings?.payDay != null ? String(settings.payDay) : '');
    setPayDayMonthOffset(String(settings?.settings?.payDayMonthOffset ?? 0));
    setPayDayShift(settings?.settings?.payDayShift === 'prevWorkingDay' ? 'prevWorkingDay' : 'none');
    setHolidayDayHours(String(settings?.settings?.holidayDayHours ?? 8));
    setPaidBreaks(!!settings?.settings?.paidBreaks);
    setDefaultBreakMins(String(settings?.settings?.defaultBreakMins ?? 30));
    setAutoBreak(!!settings?.settings?.autoBreak);
    { const ub = settings?.settings?.usBreaks || {}; setUsBreakState(String(ub.state || '').toUpperCase() === 'CUSTOM' ? 'custom' : String(ub.state || '').toUpperCase()); setUsMealAfter(ub.mealAfter ? String(ub.mealAfter) : ''); setUsMealMins(ub.mealMins ? String(ub.mealMins) : ''); }
    setCaDailyOt(settings?.settings?.caDailyOvertime !== false); setCaMealPremium(settings?.settings?.caMealPremium !== false);
    setAutoBreakHours(String(settings?.settings?.autoBreakHours ?? 6));
    const sj = settings?.settings || {};
    setTipMode(['pool', 'direct', 'hybrid'].includes(sj.tipMode) ? sj.tipMode : 'pool');
    setDirectPct(sj.directPct != null ? String(sj.directPct) : '50');
    setTipAllocator(sj.tipAllocator === 'troncmaster' ? 'troncmaster' : 'employer');
    setTroncmasterName(sj.troncmasterName || '');
    setSwapApproval(sj.shiftSwaps?.approval === 'instant' ? 'instant' : 'manager');
    setSwapMaxHours(sj.shiftSwaps?.maxWeeklyHours != null ? String(sj.shiftSwaps.maxWeeklyHours) : '');
    setWorkweekStart(String(Number.isInteger(Number(sj.workweekStart)) ? Number(sj.workweekStart) : 1));
    setMinimumWage(Number(sj.minimumWage) > 0 ? String(sj.minimumWage) : '');
    setAskCashTips(sj.askCashTips !== false);
    setClockInNoShift(sj.clockInNoShift === 'refuse' ? 'refuse' : 'ask');
    setHeadOffice(sj.headOffice === true);
    setPtoEnabled(sj.ptoEnabled === true);
    setPtoEvery(Number(sj.ptoEvery) >= 1 ? String(sj.ptoEvery) : '30');
    setPtoYearCap(Number(sj.ptoYearCap) > 0 ? String(sj.ptoYearCap) : '');
    setOtExempt(sj.overtimeExempt && typeof sj.overtimeExempt === 'object' ? sj.overtimeExempt : {});
    const pr = settings?.premiums || {};
    setPremWeekend(pr.weekend != null ? String(pr.weekend) : '');
    setPremHoliday(pr.bankHoliday != null ? String(pr.bankHoliday) : '');
    setPremNight(pr.night != null ? String(pr.night) : '');
    setPremNightFrom(pr.nightFrom || '23:00');
    setPremNightTo(pr.nightTo || '06:00');
  }, [settings]);

  // Sections: seed from props, reload fresh on mount / location change
  useEffect(() => {
    let alive = true;
    setLoading(true);
    wf.loadSections(ctx.locationId)
      .then(rows => { if (alive && rows && rows.length) setSecList(rows); })
      .catch(e => showToast(e.message || 'Could not load sections', 'error'))
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.locationId]);

  async function reloadSections() {
    try {
      const rows = await wf.loadSections(ctx.locationId);
      setSecList(rows || []);
      onSectionsChanged?.(rows || []);   // 5.12.342: positions and the schedule take their section from here
    } catch (e) {
      showToast(e.message || 'Could not reload sections', 'error');
    }
  }

  async function saveVenue() {
    const lt = Number(labourTarget);
    const ac = Number(accrualRate);
    if (!Number.isFinite(lt) || lt < 0 || lt > 100) { showToast(activeText('[[Labour]] target must be between 0 and 100%'), 'error'); return; }
    if (!Number.isFinite(ac) || ac < 0 || ac > 100) { showToast('Accrual rate must be between 0 and 100%', 'error'); return; }
    const psd = Math.min(28, Math.max(1, parseInt(payStartDay, 10) || 1));
    const fixed = payType !== 'monthly';
    if (ANCHORED.includes(payType) && !payAnchor) { showToast('Set the first period start date for a weekly/fortnightly pay period', 'error'); return; }
    const pctOf = (v) => { const n = Number(v); return v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(500, n); };
    const maxH = Number(swapMaxHours);
    if (swapMaxHours !== '' && (!Number.isFinite(maxH) || maxH <= 0 || maxH > 168)) { showToast('Most hours a week must be between 1 and 168, or blank', 'error'); return; }
    setSavingVenue(true);
    const patch = {
      currency,
      salesSource,
      labourTargetPct: lt / 100,
      accrualRate: ac / 100,
      payPeriodType: payType,
      payPeriodStartDay: psd,
      payPeriodAnchor: ANCHORED.includes(payType) ? payAnchor : null,
      payDay: fixed
        ? (payDayOffset === '' ? null : Math.max(0, parseInt(payDayOffset, 10) || 0))
        : (payDayDom === '' ? null : Math.min(28, Math.max(0, parseInt(payDayDom, 10) || 0))),
      // v5.11.101: only the premiums set are stored; blank or 0 is off.
      premiums: Object.fromEntries(Object.entries({
        weekend: pctOf(premWeekend), bankHoliday: pctOf(premHoliday), night: pctOf(premNight),
        nightFrom: pctOf(premNight) ? premNightFrom : null, nightTo: pctOf(premNight) ? premNightTo : null,
      }).filter(([, v]) => v != null)),
      settings: {
        ...(settings?.settings || {}),
        // AI rota rules: a built rota never breaks these (staff/rotaRules.js).
        rotaRules: {
          maxDaysInRow: Math.min(7, Math.max(1, parseInt(maxDaysInRow, 10) || 5)),
          minRestHours: Math.min(24, Math.max(0, Number(minRestHours) || 11)),
        },
        // Pay DATE policy. Lives here rather than in its own column — same home
        // as the other venue policy knobs (COGS%, overhead, break policy).
        payDayMonthOffset: Math.min(1, Math.max(0, parseInt(payDayMonthOffset, 10) || 0)),
        payDayShift: payDayShift === 'prevWorkingDay' ? 'prevWorkingDay' : 'none',
        holidayDayHours: Math.min(24, Math.max(1, Number(holidayDayHours) || 8)),
        paidBreaks,
        // Break policy — the default is clamped 0–120; the auto-deduct floor to
        // the STATUTORY minimum happens at clock-out (workforce-clock), so a
        // venue can never configure itself below UK law on a triggering shift.
        defaultBreakMins: Math.min(120, Math.max(0, parseInt(defaultBreakMins, 10) || 0)),
        autoBreak,
        ...(pack.country === 'US' ? { usBreaks: { state: usBreakState || '', ...(usBreakState === 'custom' ? { mealAfter: Number(usMealAfter) || null, mealMins: Number(usMealMins) || null } : {}) } } : {}),
        ...(pack.country === 'US' ? { caDailyOvertime: caDailyOt, caMealPremium } : {}),
        autoBreakHours: Math.min(13, Math.max(1, Number(autoBreakHours) || 6)),
        tipMode,
        directPct: Math.min(100, Math.max(0, parseInt(directPct, 10) || 0)),
        tipAllocator,
        troncmasterName: troncmasterName.trim() || null,
        shiftSwaps: { approval: swapApproval === 'instant' ? 'instant' : 'manager', maxWeeklyHours: swapMaxHours === '' ? null : maxH },
        workweekStart: Math.min(6, Math.max(0, parseInt(workweekStart, 10) || 0)),
        // 5.12.41: blank = the federal minimum wage; a change recomputes the last 10 weeks' overtime.
        minimumWage: Number(minimumWage) > 0 ? Math.round(Number(minimumWage) * 100) / 100 : null,
        clockInNoShift,
        headOffice: headOffice === true,
        ...(pack.country === 'US' ? { askCashTips } : {}),
        ...(pack.country === 'US' ? { ptoEnabled, ptoEvery: Math.min(200, Math.max(1, Number(ptoEvery) || 30)), ptoYearCap: Number(ptoYearCap) > 0 ? Math.round(Number(ptoYearCap) * 100) / 100 : null } : {}),
        overtimeExempt: otExempt,
      },
    };
    try {
      const saved = await wf.saveSettings(patch, ctx.locationId, ctx.orgId);
      onSettingsSaved?.(saved || patch);
      showToast('Venue settings saved', 'success');
    } catch (e) {
      showToast(e.message || 'Could not save venue settings', 'error');
    } finally {
      setSavingVenue(false);
    }
  }

  async function saveSection(sec) {
    const isNew = !sec.id;
    // optimistic
    setSecList(prev => {
      if (isNew) return [...prev, { ...sec, id: 'tmp-' + Date.now() }];
      return prev.map(s => (s.id === sec.id ? { ...s, ...sec } : s));
    });
    setEditing(null);
    try {
      await wf.saveSection(sec, ctx.locationId, ctx.orgId);
      showToast(isNew ? 'Section added' : 'Section saved', 'success');
      await reloadSections();
    } catch (e) {
      showToast(e.message || 'Could not save section', 'error');
      await reloadSections();
    }
  }

  async function removeSection(sec) {
    setSecList(prev => prev.filter(s => s.id !== sec.id));
    try {
      await wf.deleteSection(sec.id);
      showToast('Section removed', 'success');
      await reloadSections();   // 5.12.342: positions and the schedule drop it at once (review)
    } catch (e) {
      showToast(e.message || 'Could not remove section', 'error');
      await reloadSections();
    }
  }

  const roleCount = roles?.list?.length || 0;

  return (
    <div className="wfs-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <style>{WFS_CSS}</style>
      {/* ───────────── MOBILE CLOCK-IN FENCE ───────────── */}
      <WfGeofenceCard
        ctx={ctx}
        geofence={settings?.clockGeofence}
        showToast={showToast}
        onSaved={(gf) => onSettingsSaved?.({ ...(settings || {}), clockGeofence: gf })}
      />

      {/* ───────────── EXIT SURVEYS (5.12.220) ───────────── */}
      <ExitSurveySettingsCard key={JSON.stringify(settings?.settings?.exitSurvey || {})} ctx={ctx} settings={settings} showToast={showToast} onSettingsSaved={onSettingsSaved} />

      {/* ───────────── EMPLOYER FOR PAYROLL (5.12.148) ───────────── */}
      <WfEmployerCard ctx={ctx} staff={staff} currency={settings?.currency} showToast={showToast} />

      {/* ───────────── BAMBOOHR (5.12.338): keeps BambooHR up to date, company wide ───────────── */}
      <WfBambooHRCard ctx={ctx} showToast={showToast} />

      {/* ───────────── VENUE ───────────── */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700, marginBottom: 4 }}>
          <Icon name="status" size={15} /> Venue
        </div>
        <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 760, marginBottom: 16 }}>
          {pack.country === 'US'
            ? activeText('The [[labour]] target drives the [[rota]]’s cost against sales gauge. Paid time off (PTO) is off until you switch it on below: no US law requires it. Currency and sales source affect how takings appear across Workforce.')
            : 'The labour target drives the rota’s cost-vs-sales gauge. Holiday accrues at the statutory UK rate of 12.07% by default. Currency and sales source affect how takings appear across Workforce.'}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }} className="wfs-grid">
          <div>
            <label style={labelStyle}>{activeWord('Labour')} target %</label>
            <input
              style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }}
              type="number" min="0" max="100" step="0.1" inputMode="decimal"
              value={labourTarget} onChange={e => setLabourTarget(e.target.value)} disabled={savingVenue}
            />
          </div>
          <div>
            <label style={labelStyle}>AI {activeWord('rota')}: max days in a row</label>
            <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="1" max="7" step="1" inputMode="numeric"
              value={maxDaysInRow} onChange={e => setMaxDaysInRow(e.target.value)} disabled={savingVenue} />
          </div>
          <div>
            <label style={labelStyle}>AI {activeWord('rota')}: min rest between shifts (hours)</label>
            <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="24" step="0.5" inputMode="decimal"
              value={minRestHours} onChange={e => setMinRestHours(e.target.value)} disabled={savingVenue} />
            {/* 5.12.57: 11 hours is the UK Working Time Regulations daily rest; US law has no federal rule. */}
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>{pack.country === 'US' ? 'No federal rule. Some states and cities set a rest between a closing and an opening shift: check yours. 11 hours is the default.' : 'The UK Working Time Regulations give 11 hours of rest a day: 11 is the default.'}</div>
          </div>
          {pack.holidayRules === 'uk' ? <div>
            <label style={labelStyle}>Holiday accrual rate %</label>
            <input
              style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }}
              type="number" min="0" max="100" step="0.01" inputMode="decimal"
              value={accrualRate} onChange={e => setAccrualRate(e.target.value)} disabled={savingVenue}
            />
          </div> : null}
          {pack.country === 'US' ? (
            <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
                <input type="checkbox" checked={ptoEnabled} onChange={e => setPtoEnabled(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
                <span>
                  <b>Paid time off (PTO)</b>
                  <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
                    Hourly staff earn PTO from their approved timesheets each time you run accrual, on Time off and availability. They can see their balance, ask to use it, and it is paid through payroll. Off until you switch it on: no US law requires it.
                  </span>
                </span>
              </label>
              {ptoEnabled && (
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <div>
                    <label style={labelStyle}>1 hour of PTO for every</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input style={{ ...inputStyle, width: 90, fontFamily: 'var(--font-mono)' }} inputMode="decimal" value={ptoEvery} onChange={e => setPtoEvery(e.target.value.replace(/[^\d.]/g, ''))} disabled={savingVenue} />
                      <span style={{ fontSize:16, color: 'var(--t3)' }}>hours worked</span>
                    </div>
                  </div>
                  <div>
                    <label style={labelStyle}>Most PTO earned in a year (hours)</label>
                    <input style={{ ...inputStyle, width: 120, fontFamily: 'var(--font-mono)' }} inputMode="decimal" placeholder="no cap" value={ptoYearCap} onChange={e => setPtoYearCap(e.target.value.replace(/[^\d.]/g, ''))} disabled={savingVenue} />
                  </div>
                </div>
              )}
            </div>
          ) : null}
          <div>
            <label style={labelStyle}>Clock in without a shift</label>
            <select style={inputStyle} value={clockInNoShift} onChange={e => setClockInNoShift(e.target.value)} disabled={savingVenue}>
              <option value="ask">Allow: ask which site</option>
              <option value="refuse">Refuse: a shift is needed</option>
            </select>
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Staff app. Clock in lands at the site of the shift someone is on (from 60 minutes before it starts), at any site they work at. With no shift, Allow asks which site; Refuse stops a clock in here without one.</div>
          </div>
          <div>
            <label style={labelStyle}>Head office staff</label>
            <select style={inputStyle} value={headOffice ? 'on' : 'off'} onChange={e => setHeadOffice(e.target.value === 'on')} disabled={savingVenue}>
              <option value="off">Off</option>
              <option value="on">On: check the Head office box on people in Staff</option>
            </select>
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>On adds a Head office checkbox and an annual salary to each person in Staff. A head office person is paid their salary each pay period with no timesheets, cannot clock in, is not on the {activeWord('rota')}, and is not in this site's {activeWord('labour')} or {activeWord('labour')} %. The Owner app shows their cost as its own Head office line, never shared across sites.</div>
          </div>
          <div>
            <label style={labelStyle}>Currency and country</label>
            <div style={{ ...inputStyle, height: 'auto', minHeight: 46, display: 'flex', alignItems: 'center', color: 'var(--t2)' }}>{ALL_CURRENCIES[currency]?.label || currency} · {pack.countryName}</div>
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Follows the venue (Location settings). {pack.country === 'US' ? 'US payroll fields, I-9 and W-4, semi-monthly pay and 40 hour overtime are on.' : 'UK payroll fields, Right to Work and 12.07% holiday are on.'}</div>
          </div>
          <div>
            <label style={labelStyle}>Sales source</label>
            <select style={inputStyle} value={salesSource} onChange={e => setSalesSource(e.target.value)} disabled={savingVenue}>
              {SALES_SOURCES.map(s => <option key={s.v} value={s.v}>{s.lbl}</option>)}
            </select>
          </div>
        </div>

        {/* ── Pay period — type + anchor + pay day; locks "Run payroll" to these dates ── */}
        <div style={{ marginTop: 18, padding: '14px 16px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
          <div style={{ fontSize:17, fontWeight: 700, marginBottom: 10 }}>Pay period</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }} className="wfs-grid">
            <div>
              <label style={labelStyle}>Frequency</label>
              <select style={inputStyle} value={payType} onChange={e => setPayType(e.target.value)} disabled={savingVenue}>
                {[...new Set([...pack.payPeriods, payType])].map(t => <option key={t} value={t}>{t === 'fortnightly' && pack.country === 'US' ? 'Every two weeks' : PAY_TYPE_LABEL[t] || t}</option>)}
              </select>
            </div>
            {payType === 'monthly' ? (<>
              <div>
                <label style={labelStyle}>Starts on day</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="1" max="28" step="1" inputMode="numeric"
                  value={payStartDay} onChange={e => setPayStartDay(e.target.value)} disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>e.g. 26 → periods run 26th–25th.</div>
              </div>
              <div>
                <label style={labelStyle}>Pay day (day of month)</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="28" step="1" inputMode="numeric" placeholder="—"
                  value={payDayDom} onChange={e => setPayDayDom(e.target.value)} disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>0 = last day of the month.</div>
              </div>
            </>) : (<>
              {ANCHORED.includes(payType) && <div>
                <label style={labelStyle}>First period starts</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="date"
                  value={payAnchor} onChange={e => setPayAnchor(e.target.value)} disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>All later periods roll on from this date.</div>
              </div>}
              <div>
                <label style={labelStyle}>Paid (days after period ends)</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="28" step="1" inputMode="numeric" placeholder="0"
                  value={payDayOffset} onChange={e => setPayDayOffset(e.target.value)} disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>0 = paid on the period’s last day.</div>
              </div>
            </>)}
            {payType === 'monthly' && (
              <div>
                <label style={labelStyle}>Paid in</label>
                <select style={inputStyle} value={payDayMonthOffset} onChange={e => setPayDayMonthOffset(e.target.value)} disabled={savingVenue}>
                  <option value="0">The month the period ends</option>
                  <option value="1">The month after it ends</option>
                </select>
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>A 23rd–22nd period ends in the following month, so that is its pay run.</div>
              </div>
            )}
            <div>
              <label style={labelStyle}>{pack.holidayRules === 'uk' ? 'New starter holiday day (hours)' : activeText('[[New starter]] PTO day (hours)')}</label>
              <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="1" max="24" step="0.5" inputMode="decimal"
                value={holidayDayHours} onChange={e => setHolidayDayHours(e.target.value)} disabled={savingVenue} />
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>{pack.holidayRules === 'uk' ? 'What a day of leave is worth before someone has timesheet history. Once they have real worked weeks, their own 52-week average takes over automatically.' : 'What a day of PTO is worth before someone has timesheet history. Once they have real worked weeks, their own average day takes over automatically.'}</div>
            </div>
            {pack.overtimeWeeklyHours ? (
              <div>
                <label style={labelStyle}>Work week starts</label>
                <select style={inputStyle} value={workweekStart} onChange={e => setWorkweekStart(e.target.value)} disabled={savingVenue}>
                  {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => <option key={d} value={String(i)}>{d}</option>)}
                </select>
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Overtime is hours over {pack.overtimeWeeklyHours} in a work week; a week across two pay periods is counted whole.</div>
              </div>
            ) : null}
            {pack.overtimeWeeklyHours ? (
              <div>
                <label style={labelStyle}>Minimum wage, for tipped staff</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} inputMode="decimal" placeholder={`${FEDERAL_MINIMUM_WAGE.toFixed(2)} (federal)`}
                  value={minimumWage} onChange={e => setMinimumWage(e.target.value.replace(/[^\d.]/g, ''))} disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Staff paid below it (a tip credit, such as $2.13) get their overtime worked out on it, and Payroll tops them up to it in any week their tips fall short, as the law says. Blank uses the federal ${FEDERAL_MINIMUM_WAGE.toFixed(2)}; set your state's if it is higher.</div>
              </div>
            ) : null}
            {pack.country === 'US' ? (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
                <input type="checkbox" checked={askCashTips} onChange={e => setAskCashTips(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
                <span>
                  <b>Ask for cash tips at clock out</b>
                  <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
                    The Time Clock and the staff app ask "Cash tips this shift" when someone clocks out. The amount is kept on the timesheet, shown in Payroll and the US export, and counted toward the tip credit top up. US staff must report cash tips to you.
                  </span>
                </span>
              </label>
            ) : null}
            {pack.overtimeWeeklyHours && (roles?.list || []).length > 0 ? (
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={labelStyle}>Positions with no overtime (exempt)</label>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(roles.list || []).map(r => {
                    const on = overtimeRules({ settings: { overtimeExempt: otExempt }, roleKey: r.key, payType: r.payType }).exempt;
                    return (
                      <button key={r.key} type="button" className="btn btn-ghost btn-xs" disabled={savingVenue}
                        onClick={() => setOtExempt(m => ({ ...m, [r.key]: !on }))}
                        style={{ border: `1.5px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, color: on ? 'var(--acc)' : 'var(--t2)' }}>
                        {on ? '✓ ' : ''}{r.lbl}{r.payType === 'salaried' ? ' (salaried)' : ''}
                      </button>
                    );
                  })}
                </div>
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Checked positions never earn overtime and their hours do not count toward {pack.overtimeWeeklyHours}. Salaried positions start checked (most salaried managers are exempt); uncheck one that is paid overtime. Saving recomputes the last 10 weeks.</div>
              </div>
            ) : null}
            <div>
              <label style={labelStyle}>If the pay day is not a working day</label>
              <select style={inputStyle} value={payDayShift} onChange={e => setPayDayShift(e.target.value)} disabled={savingVenue}>
                <option value="none">Leave it (pay on the date)</option>
                <option value="prevWorkingDay">Pay on the previous working day</option>
              </select>
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>{pack.country === 'US' ? <>Skips weekends and <b>US federal</b> holidays.</> : <>Skips weekends and <b>England &amp; Wales</b> bank holidays. Scotland and Northern Ireland differ.</>}</div>
            </div>
          </div>
          <PayPeriodPreview payType={payType} payStartDay={payStartDay} payAnchor={payAnchor} payDayDom={payDayDom} payDayOffset={payDayOffset} payDayMonthOffset={payDayMonthOffset} payDayShift={payDayShift} country={pack.country} />
        </div>

        {/* ── v5.11.101: open shifts and swaps. Who decides when a member of staff claims an open
              shift, or takes a colleague's ── */}
        <div style={{ marginTop: 18, padding: '14px 16px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
          <div style={{ fontSize:17, fontWeight: 700, marginBottom: 4 }}>Shift claims and swaps</div>
          <div style={{ fontSize:15, color: 'var(--t3)', lineHeight: 1.6, marginBottom: 10 }}>
            Staff claim open shifts and say when they cannot do a shift from the staff app. The checks always run: their position, no overlap with their other shifts, not on {activeWord('approved leave')}, not marked unavailable that day, and the hours cap below. The first claim wins.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }} className="wfs-grid">
            <div>
              <label style={labelStyle}>Claims and swaps</label>
              <select style={inputStyle} value={swapApproval} onChange={e => setSwapApproval(e.target.value)} disabled={savingVenue}>
                <option value="manager">Need manager approval</option>
                <option value="instant">Happen straight away</option>
              </select>
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>With approval, requests wait on the {activeWord('Rota')} and in the Manager app (Team).</div>
            </div>
            <div>
              <label style={labelStyle}>Most hours a week by claiming</label>
              <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="1" max="168" step="0.5" inputMode="decimal" placeholder="No cap"
                value={swapMaxHours} onChange={e => setSwapMaxHours(e.target.value)} disabled={savingVenue} />
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>{pack.country === 'US' ? 'Set 40 to keep claims out of overtime.' : 'For example 48, the working time limit.'}</div>
            </div>
          </div>
        </div>

        {/* ── v5.11.101: pay premiums, applied in payroll and in the rota's planned cost ── */}
        <div style={{ marginTop: 18, padding: '14px 16px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
          <div style={{ fontSize:17, fontWeight: 700, marginBottom: 4 }}>Pay premiums</div>
          <div style={{ fontSize:15, color: 'var(--t3)', lineHeight: 1.6, marginBottom: 10 }}>
            Extra pay, as a percent of the hourly rate, for hours worked at these times. Where two apply to the same hour the higher one is paid, never both. Hourly pay only, for positions marked premium eligible. Blank is off.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14, alignItems: 'end' }}>
            <div>
              <label style={labelStyle}>Weekend %</label>
              <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="500" step="0.5" inputMode="decimal" placeholder="Off"
                value={premWeekend} onChange={e => setPremWeekend(e.target.value)} disabled={savingVenue} />
            </div>
            <div>
              <label style={labelStyle}>{pack.country === 'US' ? 'Federal holiday %' : 'Bank holiday %'}</label>
              <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="500" step="0.5" inputMode="decimal" placeholder="Off"
                value={premHoliday} onChange={e => setPremHoliday(e.target.value)} disabled={savingVenue} />
            </div>
            <div>
              <label style={labelStyle}>Night %</label>
              <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="500" step="0.5" inputMode="decimal" placeholder="Off"
                value={premNight} onChange={e => setPremNight(e.target.value)} disabled={savingVenue} />
            </div>
            <div>
              <label style={labelStyle}>Night from</label>
              <input style={inputStyle} type="time" value={premNightFrom} onChange={e => setPremNightFrom(e.target.value)} disabled={savingVenue || !premNight} />
            </div>
            <div>
              <label style={labelStyle}>Night to</label>
              <input style={inputStyle} type="time" value={premNightTo} onChange={e => setPremNightTo(e.target.value)} disabled={savingVenue || !premNight} />
            </div>
          </div>
        </div>

        {/* ── Tipping policy (Employment (Allocation of Tips) Act 2023) ──
              Pooling is NOT mandatory under the Act — "customer intention" is a
              recognised fairness factor, so direct/keep-your-own is lawful.
              The allocator drives NIC treatment (HMRC E24): employer-allocated
              tips attract NICs; an independent troncmaster's allocation is
              NIC-free. Either way: 100% pass-through, paid by the end of the
              month after the customer tipped, written policy + 3-year records. ── */}
        <div style={{ marginTop: 18, padding: '14px 16px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
          <div style={{ fontSize:17, fontWeight: 700, marginBottom: 4 }}>Tipping policy</div>
          <div style={{ fontSize:15, color: 'var(--t3)', lineHeight: 1.6, marginBottom: 12 }}>
            {currency === 'GBP'
              ? 'How card tips are shared. Service charge is always pooled and distributed via Tronc. UK law: 100% of tips must reach staff (no deductions), paid no later than the end of the month after the customer tipped — keep a written policy.'
              : pack.country === 'US'
                ? 'How card tips are shared. A service charge is not a tip at a US venue: it is the venue’s money, paid out as wages, and never added to the tip pool. US federal law (FLSA): all tips belong to staff. Owners, managers and supervisors can’t keep or receive pooled tips (the tip pool leaves them out), and tip credit rules vary by state.'
                : 'How card tips are shared. Service charge is always pooled and distributed via the weekly pool run. US federal law (FLSA): all tips belong to staff — owners, managers and supervisors can’t keep or receive pooled tips, and tip-credit rules vary by state.'}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }} className="wfs-grid">
            <div>
              <label style={labelStyle}>Card tips go to</label>
              <select style={inputStyle} value={tipMode} onChange={e => setTipMode(e.target.value)} disabled={savingVenue}>
                {/* 5.12.57: the US names only at a US venue. */}
                <option value="pool">{pack.country === 'US' ? 'Pool everything (shared pool)' : 'Pool everything'}</option>
                <option value="direct">{pack.country === 'US' ? 'Seller keeps their own (no pooling)' : 'Seller keeps their own'}</option>
                <option value="hybrid">Keep own + tip-out a % to the pool</option>
              </select>
            </div>
            {tipMode === 'hybrid' && (
              <div>
                <label style={labelStyle}>Tip-out to the pool (%)</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="0" max="100" step="5"
                  value={String(100 - (parseInt(directPct, 10) || 0))}
                  onChange={e => setDirectPct(String(Math.min(100, Math.max(0, 100 - (parseInt(e.target.value, 10) || 0)))))}
                  disabled={savingVenue} />
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>{pack.country === 'US' ? 'Tip-out: each seller gives this % of their own tips to the pool and keeps the rest.' : 'Each seller gives this % of their own tips to the pool and keeps the rest.'}</div>
              </div>
            )}
            {currency === 'GBP' && (<>
              <div>
                <label style={labelStyle}>Who decides allocation</label>
                <select style={inputStyle} value={tipAllocator} onChange={e => setTipAllocator(e.target.value)} disabled={savingVenue}>
                  <option value="employer">The business (NICs due on tips)</option>
                  <option value="troncmaster">Independent troncmaster (NIC-free)</option>
                </select>
                <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>HMRC E24: tips allocated by an independent troncmaster are free of employee + employer NICs; employer-decided shares are not.</div>
              </div>
              {tipAllocator === 'troncmaster' && (
                <div>
                  <label style={labelStyle}>Troncmaster name</label>
                  <input style={inputStyle} value={troncmasterName} onChange={e => setTroncmasterName(e.target.value)} disabled={savingVenue} placeholder="e.g. Jane Doe / WMT Troncmaster Ltd" />
                  <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 5 }}>Must genuinely set the rules independently; HMRC must be told the tronc exists.</div>
                </div>
              )}
            </>)}
          </div>
          {/* Live worked example — the rule in plain money, both framings. */}
          {(() => {
            const keep = tipMode === 'direct' ? 100 : tipMode === 'hybrid' ? Math.min(100, Math.max(0, parseInt(directPct, 10) || 0)) : 0;
            const sym = pack.currencySymbol;
            return (
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 12, lineHeight: 1.7 }}>
                <span style={{ fontWeight: 700, color: 'var(--t2)' }}>So with {sym}100 of card tips:</span>{' '}
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{sym}{keep}</span> stays with the sellers whose tables tipped it ·{' '}
                {pack.country === 'US' ? <>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{sym}{100 - keep}</span> joins the weekly pool, split in <b>{tipPoolName(pack)}</b> by hours × role weights (that's how kitchen and support staff share; managers and supervisors are left out).
                A service charge never joins the pool: it is wages. Payroll then shows each person's two tip lines: <b>direct</b> (their own tables) + <b>pooled</b> (their tip pool share). The Tips report in Reports opens on this same policy.
                </> : <>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{sym}{100 - keep}</span> joins the weekly pool — split in <b>Tronc / tips</b> by hours × role weights (that's how kitchen and support staff share).
                Service charge always joins the pool. Payroll then shows each person's two tip lines: <b>direct</b> (their own tables) + <b>pooled</b> (their tronc share). The Tips report in Reports opens on this same policy.
                </>}
              </div>
            );
          })()}
        </div>

        {/* ── Breaks policy (UK Working Time Regs 1998: 20-min break due over
              6h worked, 30-min for under-18s over 4.5h — paying it is optional
              and set here; timesheets flag any shortfall either way) ── */}
        {pack.country === 'US' && (
          <div style={{ marginTop: 14, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label style={labelStyle}>State break rules</label>
              <select style={{ ...inputStyle, width: '100%', maxWidth: 420 }} value={usBreakState} onChange={e => setUsBreakState(e.target.value)} disabled={savingVenue}>
                <option value="">No state rule (federal)</option>
                {Object.entries(US_STATE_BREAKS).sort((a, b) => a[1].label.localeCompare(b[1].label)).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                <option value="custom">Your own rule</option>
              </select>
            </div>
            {usBreakState === 'custom' && <>
              <div><label style={labelStyle}>Meal break after (hours)</label><input style={{ ...inputStyle, width: 110, fontFamily: 'var(--font-mono)' }} inputMode="decimal" value={usMealAfter} onChange={e => setUsMealAfter(e.target.value.replace(/[^\d.]/g, ''))} disabled={savingVenue} /></div>
              <div><label style={labelStyle}>Meal break (minutes)</label><input style={{ ...inputStyle, width: 110, fontFamily: 'var(--font-mono)' }} inputMode="numeric" value={usMealMins} onChange={e => setUsMealMins(e.target.value.replace(/[^\d]/g, ''))} disabled={savingVenue} /></div>
            </>}
            {usBreakState === 'CA' && (
              <div style={{ flexBasis: '100%', display: 'grid', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
                  <input type="checkbox" checked={caDailyOt} onChange={e => setCaDailyOt(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
                  <span><b>California daily overtime</b><span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Payroll pays time and a half over 8 hours in a day and double time over 12, as well as over 40 in the week (never twice for the same hour).</span></span>
                </label>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
                  <input type="checkbox" checked={caMealPremium} onChange={e => setCaMealPremium(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
                  <span><b>California meal break premium</b><span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>When a shift needed a meal break and the clocked break was shorter, Payroll adds one hour of pay at the regular rate for that day.</span></span>
                </label>
              </div>
            )}
            <div style={{ flexBasis: '100%', fontSize:15, color: 'var(--t3)' }}>
              The common adult rule for the state, simplified (Utah: the rule for under 18s only). Rules for minors in other states, some industries and agreed waivers differ. Check the current law for your state.
            </div>
          </div>
        )}
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 14, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
          <input type="checkbox" checked={paidBreaks} onChange={e => setPaidBreaks(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
          <span>
            <b>Breaks are paid</b>
            <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
              When on, break minutes are paid on top of worked hours on new timesheets (changeable per timesheet). {pack.country === 'US' ? usBreakWords(usBreakRule({ usBreaks: { state: usBreakState, mealAfter: usMealAfter, mealMins: usMealMins } })) + ' Timesheets flag a missing meal break either way.' : 'UK law requires a 20-minute rest break when working over 6 hours (30 minutes for under-18s over 4.5 hours) but does not require it to be paid. Timesheets flag missing statutory breaks either way.'}
            </span>
          </span>
        </label>

        {/* v5.5.969 — venue break policy: default length + auto-deduct */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize:16, color: 'var(--t1)' }}>
          <b>Default break</b>
          <input type="number" min="0" max="120" value={defaultBreakMins}
            onChange={e => setDefaultBreakMins(e.target.value)} disabled={savingVenue}
            style={{ width: 64, padding: '5px 8px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontFamily: 'inherit', fontSize:16 }} />
          <span style={{ fontSize:15, color: 'var(--t3)' }}>minutes — used for new {activeWord('rota')} shifts and manual timesheets</span>
        </div>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 10, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
          <input type="checkbox" checked={autoBreak} onChange={e => setAutoBreak(e.target.checked)} disabled={savingVenue} style={{ marginTop: 3 }} />
          <span>
            <b>Auto-deduct the default break at clock-out</b>
            <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6, fontSize:15, color: 'var(--t3)' }}>
              <span>When no break was punched and the shift is over</span>
              <input type="number" min="1" max="13" step="0.5" value={autoBreakHours}
                onChange={e => setAutoBreakHours(e.target.value)} disabled={savingVenue || !autoBreak}
                style={{ width: 64, height: 36, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontFamily: 'inherit', fontSize:15 }} />
              <span>hours</span>
            </span>
            <span style={{ display: 'block', marginTop: 6, fontSize:15, color: 'var(--t3)', lineHeight: 1.5 }}>
              {pack.country === 'US' ? 'When it deducts, the amount is at least the meal break your state rule asks for (State break rules above); managers can still edit any timesheet.' : "When it deducts, the amount is at least the UK statutory minimum for the worker's age (the under-18 rule needs a date of birth on their record); managers can still edit any timesheet."}
            </span>
          </span>
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-acc" onClick={saveVenue} disabled={savingVenue}>
            <Icon name={savingVenue ? 'clock' : 'check'} size={14} /> {savingVenue ? 'Saving…' : 'Save venue settings'}
          </button>
        </div>
      </Card>

      {/* ───────────── SECTIONS ───────────── */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700 }}>
            <Icon name="tag" size={15} /> Sections
          </div>
          <button className="btn btn-acc btn-sm" onClick={() => setEditing({ name: '', color: SECTION_COLOURS[0], minCoverage: 1 })}>
            <Icon name="plus" size={14} /> Add section
          </button>
        </div>
        <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 760, marginBottom: 16 }}>
          Sections are the areas your team works in: Front, Kitchen, Bar and so on. Each position belongs to one (Positions & rates), and the {activeWord('rota')} groups people by it. Minimum cover warns you on the {activeWord('rota')} when a section is short.
        </div>

        {loading ? (
          <LoadingCard label="Loading sections…" />
        ) : secList.length === 0 ? (
          <EmptyState
            icon="tag"
            title="No sections yet"
            body={activeText('Add your first service section to start building [[rotas]] around it. Most venues begin with Bar, Floor and Kitchen.')}
            cta="Add section"
            onCta={() => setEditing({ name: '', color: SECTION_COLOURS[0], minCoverage: 1 })}
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={th}>Section</th>
                  <th style={{ ...th, textAlign: 'right' }}>Min coverage</th>
                  <th style={{ ...th, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {secList.map(s => (
                  <tr key={s.id}>
                    <td style={td}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                        <span style={{ width: 11, height: 11, borderRadius: 3, background: s.color || 'var(--t3)', flexShrink: 0 }} />
                        <span style={{ fontWeight: 600 }}>{s.name || 'Untitled'}</span>
                      </span>
                    </td>
                    <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--t2)' }}>{s.minCoverage ?? 1}</td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      <span style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button className="btn btn-ghost btn-xs" onClick={() => setEditing(s)}><Icon name="edit" size={12} /> Edit</button>
                        <button className="btn btn-ghost btn-xs" onClick={() => removeSection(s)}><Icon name="trash" size={12} /></button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ───────────── ROLES POINTER ───────────── */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700, marginBottom: 4 }}>
          <Icon name="team" size={15} /> Roles &amp; pay rates
        </div>
        <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 760 }}>
          Your venue has {roleCount} role{roleCount === 1 ? '' : 's'} configured. {pack.country === 'US' ? 'Roles and their hourly rates, salaries and tip pool weighting are managed on the rate card under' : 'Roles and their hourly rates, salaries, tronc weighting and SIA requirements are managed on the rate card under'}{' '}
          <span style={{ color: 'var(--t1)', fontWeight: 600 }}>Pay &amp; rates</span>. {pack.country === 'US' ? activeText('Changes there flow through to [[rota]] costing, timesheets and the tip pool automatically.') : 'Changes there flow through to rota costing, timesheets and tronc automatically.'}
        </div>
      </Card>

      <WfTemplatesCard ctx={ctx} roles={roles} showToast={showToast} />

      {editing && (
        <SectionModal
          section={editing}
          onClose={() => setEditing(null)}
          onSave={saveSection}
        />
      )}
    </div>
  );
}

// ── Offer-letter & contract templates (create / edit / merge) ────────────────
const TOKENS = ['first_name', 'full_name', 'position', 'rate', 'contract_type', 'start_date', 'weekly_hours', 'business_name', 'today'];
const SAMPLE_VARS = { first_name: 'Jordan', full_name: 'Jordan Lee', position: 'Bartender', rate: '12.50 per hour', contract_type: 'Part time', start_date: '1 July 2026', weekly_hours: '20', business_name: 'The Anchor', today: '9 June 2026' };

function WfTemplatesCard({ ctx, roles, showToast }) {
  const [tpls, setTpls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // template being edited/created

  async function reload() {
    setLoading(true);
    try { setTpls(await wf.loadTemplates(ctx.locationId) || []); }
    catch { setTpls(templatesForVenue([], { country: activeRegionPack().country })); }
    finally { setLoading(false); }
  }
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, [ctx.locationId]);

  const save = async (t) => {
    try {
      await wf.saveTemplate(t, ctx.locationId, ctx.orgId);
      setEditing(null);
      showToast('Template saved', 'success');
      reload();
    } catch (e) { showToast(e.message || 'Could not save template', 'error'); }
  };
  const remove = async (t) => {
    if (t.builtin) return;
    setTpls(prev => prev.filter(x => x.id !== t.id));
    try { await wf.deleteTemplate(t.id); showToast('Template deleted', 'info'); } catch { reload(); }
  };

  const offers = tpls.filter(t => t.kind === 'offer');
  const contracts = tpls.filter(t => t.kind === 'contract');

  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Offer letters &amp; contracts</div>
          <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 2 }}>Reusable templates with merge fields — onboarding fills in each person's details and sends them. Edit the wording to suit your business.</div>
        </div>
        <button className="btn btn-acc btn-sm" onClick={() => setEditing({ kind: 'offer', name: '', body: '', contractType: '' })}><Icon name="plus" size={14} /> New template</button>
      </div>
      {loading ? <div style={{ color: 'var(--t3)', fontSize:16, padding: 8 }}>Loading…</div> : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          <TemplateList title="Offer letters" list={offers} onEdit={setEditing} onRemove={remove} />
          <TemplateList title="Contracts" list={contracts} onEdit={setEditing} onRemove={remove} />
        </div>
      )}
      {editing && <TemplateEditor tpl={editing} onClose={() => setEditing(null)} onSave={save} />}
    </Card>
  );
}

function TemplateList({ title, list, onEdit, onRemove }) {
  return (
    <div>
      <div className="mono" style={{ fontSize:15, fontWeight: 700, color: 'var(--t4)', marginBottom: 8 }}>{title}</div>
      <div style={{ display: 'grid', gap: 6 }}>
        {list.length === 0 && <div style={{ fontSize:16, color: 'var(--t4)' }}>None yet.</div>}
        {list.map(t => (
          <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', borderRadius: 10, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize:17, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}{t.builtin && <span style={{ marginLeft: 6, fontSize:15, color: 'var(--t4)', fontFamily: 'var(--font-mono)' }}>BUILT-IN</span>}</div>
              {t.contractType && <div style={{ fontSize:15, color: 'var(--t4)' }}>For {activeUsWords() ? wf.contractWord(t.contractType) : t.contractType}</div>}
            </div>
            <button className="btn btn-ghost btn-xs" onClick={() => onEdit(t.builtin ? { ...t, id: undefined, builtin: false, name: t.name + ' (copy)' } : t)}>{t.builtin ? 'Duplicate' : 'Edit'}</button>
            {!t.builtin && <button className="btn btn-ghost btn-xs" onClick={() => onRemove(t)} title="Delete"><Icon name="close" size={12} /></button>}
          </div>
        ))}
      </div>
    </div>
  );
}

// 5.12.307 (Peter, 16 Dec 2026: "this needs to be full screen"): the template editor fills the screen.
// The body and the preview take all the height, the merge fields sit above the body and go in at the
// cursor, and a Word or text file can be uploaded into the body.
function TemplateEditor({ tpl, onClose, onSave }) {
  const [f, setF] = useState({ id: tpl.id, kind: tpl.kind || 'offer', name: tpl.name || '', body: tpl.body || '', contractType: tpl.contractType || '' });
  const [fileMsg, setFileMsg] = useState(null);
  const [reading, setReading] = useState(false);
  const bodyRef = useRef(null);
  const fileRef = useRef(null);
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const valid = f.name.trim() && f.body.trim();
  // 5.12.58: the sample rate in the venue's own money (it was always pounds).
  // 5.12.57: the sample dates read the venue's way too (July 1, 2026 at a US venue)
  const us = activeRegionPack().country === 'US';
  const preview = wf.mergeTemplate(f.body, { ...SAMPLE_VARS, rate: `${activeRegionPack().currencySymbol}12.50 per hour`, ...(us ? { start_date: 'July 1, 2026', today: 'June 9, 2026' } : {}) });
  const addToken = (tk) => {
    const el = bodyRef.current;
    const { body, caret } = insertAt(f.body, tk, el?.selectionStart, el?.selectionEnd);
    set('body', body);
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(caret, caret); } });
  };
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (f.body.trim() && !window.confirm(`Replace the text in the box with ${file.name}?`)) return;
    setReading(true); setFileMsg(null);
    try {
      const r = await readTemplateFile(file);
      if (r.error) setFileMsg({ bad: true, text: r.error });
      else if (!r.text.trim()) setFileMsg({ bad: true, text: `${file.name} has no text in it.` });
      else {
        setF(p => ({ ...p, body: r.text, name: p.name.trim() ? p.name : file.name.replace(/\.(docx|txt|md)$/i, '') }));
        setFileMsg({ bad: false, text: `Read ${file.name}. Check the wording, then click a merge field to put it where the cursor is.` });
      }
    } catch { setFileMsg({ bad: true, text: `Could not read ${file.name}. Try saving it again as a Word (.docx) file.` }); }
    setReading(false);
  };
  const pane = { flex: 1, minHeight: 0, width: '100%', boxSizing: 'border-box', padding: 16, borderRadius: 12, fontSize: 17, lineHeight: 1.6 };
  return (
    <div className="modal-back" style={{ padding: 0 }}>
      <div role="dialog" aria-modal="true" aria-label={tpl.id && !tpl.builtin ? 'Edit template' : 'New template'}
        style={{ width: 'calc(var(--bo-vw, 1vw) * 100)', height: 'calc(var(--bo-vh, 1dvh) * 100)', background: 'var(--bg)', color: 'var(--t1)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 24px', borderBottom: '1px solid var(--bdr)', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 20, fontWeight: 700, flex: 1, minWidth: 180 }}>{tpl.id && !tpl.builtin ? 'Edit template' : 'New template'}</div>
          <input ref={fileRef} type="file" accept=".docx,.txt,.md,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={onFile} style={{ display: 'none' }} />
          <button className="btn btn-ghost" style={{ minHeight: 48 }} disabled={reading} onClick={() => fileRef.current?.click()}><Icon name="upload" size={16} /> {reading ? 'Reading…' : 'Upload Word or text file'}</button>
          <button className="btn btn-ghost" style={{ minHeight: 48 }} onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" style={{ minHeight: 48 }} disabled={!valid} onClick={() => onSave(f)}>Save template</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: f.kind === 'contract' ? '2fr 1fr 1.4fr' : '2fr 1fr', gap: 12, padding: '14px 24px 0' }}>
          <div><label style={labelStyle}>Name</label><input style={inputStyle} value={f.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Part time contract" /></div>
          <div><label style={labelStyle}>Type</label><select style={inputStyle} value={f.kind} onChange={e => set('kind', e.target.value)}><option value="offer">Offer letter</option><option value="contract">Contract</option></select></div>
          {f.kind === 'contract' && <div><label style={labelStyle}>Applies to (optional)</label><select style={inputStyle} value={f.contractType} onChange={e => set('contractType', e.target.value)}><option value="">Any contract type</option><option value="zeroHours">{activeWord('Zero hours')}</option><option value="partTime">Part time</option><option value="fullTime">Full time</option><option value="salaried">Salaried</option></select></div>}
        </div>
        {fileMsg && <div style={{ margin: '10px 24px 0', fontSize: 16, fontWeight: 600, color: fileMsg.bad ? 'var(--red)' : 'var(--acc)' }}>{fileMsg.text}</div>}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, padding: '12px 24px 0' }}>
          <span style={{ fontSize: 15, color: 'var(--t3)', marginRight: 4 }}>Merge fields (click to put at the cursor):</span>
          {TOKENS.map(tk => <button key={tk} type="button" onMouseDown={e => e.preventDefault()} onClick={() => addToken(tk)} style={{ minHeight: 36, padding: '4px 10px', borderRadius: 8, border: '1px solid var(--inset-border)', background: 'var(--inset)', color: 'var(--t2)', fontFamily: 'var(--font-mono)', fontSize: 15, cursor: 'pointer' }}>{`{{${tk}}}`}</button>)}
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gridAutoRows: 'minmax(0, 1fr)', gap: 16, padding: '12px 24px 20px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <label style={labelStyle}>Body</label>
            <textarea ref={bodyRef} style={{ ...inputStyle, ...pane, resize: 'none', fontFamily: 'var(--font-mono)', fontSize: 16 }} value={f.body} onChange={e => set('body', e.target.value)} placeholder="Type or paste your letter or contract, or upload a Word file. Use merge fields like {{first_name}}." />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <label style={labelStyle}>Preview (sample data)</label>
            <div style={{ ...pane, overflowY: 'auto', background: 'var(--bg3)', border: '1px solid var(--bdr2)', whiteSpace: 'pre-wrap' }}>{preview}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionModal({ section, onClose, onSave }) {
  const [name, setName] = useState(section.name || '');
  const [color, setColor] = useState(section.color || SECTION_COLOURS[0]);
  const [minCoverage, setMinCoverage] = useState(String(section.minCoverage ?? 1));
  const isNew = !section.id;
  const valid = name.trim().length > 0;

  function submit() {
    const mc = Number(minCoverage);
    onSave({
      ...section,
      name: name.trim(),
      color,
      minCoverage: Number.isFinite(mc) && mc >= 0 ? Math.round(mc) : 1,
    });
  }

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 480 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{isNew ? 'Add section' : 'Edit section'}</div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={labelStyle}>Section name</label>
            <input style={inputStyle} autoFocus value={name} placeholder="e.g. Terrace" onChange={e => setName(e.target.value)} />
          </div>

          <div>
            <label style={labelStyle}>{activeWord('Colour')}</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {SECTION_COLOURS.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  style={{
                    width: 30, height: 30, borderRadius: 8, background: c, cursor: 'pointer',
                    border: color === c ? '2.5px solid var(--t1)' : '2px solid var(--bdr2)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                  }}
                >
                  {color === c && <Icon name="check" size={14} />}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label style={labelStyle}>Minimum coverage</label>
            <input
              style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }}
              type="number" min="0" step="1" inputMode="numeric"
              value={minCoverage} onChange={e => setMinCoverage(e.target.value)}
            />
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6 }}>People required on the floor for this section during service.</div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" disabled={!valid} onClick={submit}>
            <Icon name="check" size={14} /> {isNew ? 'Add section' : 'Save section'}
          </button>
        </div>
      </div>
    </div>
  );
}
