// src/backoffice/sections/Workforce.jsx
//
// Workforce (staff management) — a Back Office section group, rendered inside the
// BO content area with the BO/ServOS UI. Real build (no demo data):
//   • Staff are added here (persisted) and can be promoted to a POS system user
//     ("Set as POS user") which creates them in Team (staff_members / Supabase).
//   • Rota / timesheets / tronc / compliance build from real staff + show empty
//     states until populated. POS-sourced numbers (sales, clock-ins, tips) wire
//     to the POS in the hardening pass.

import { useState, useEffect, useMemo, useRef, Fragment } from 'react';
import { useStore } from '../../store';
import { supabase } from '../../lib/supabase';
import { Icon } from '../../components/ServOSIcons';
// 5.12.57: no seed numbers on any screen (the dashboard read the seed forecast and rates, so it
// always said 0 and All clear); positions are the site's own.
import { isHourly, FIXED_HOLIDAY_DAYS } from '../../staff/labour';
import { ensureSitePayrollNumbers, setSitePayrollNumber, loadStaff, saveStaff, offboardStaff, markPosUser, loadRoles, loadSections, loadSettings, loadDocuments, loadTimesheets, loadOnboarding, loadAccrual, accrualBalances, signedDocUrl, saveStaffBank, saveOnboarding, sendEmail, sendPortalInvite, loadCompanySites, loadCompanyStaffRecords, loadSiteRoles, addStaffSite, linkStaffRecords, unlinkStaffRecord, setPrimaryLocation, loadLeavers, reinstateStaff, loadTimesheetsFor, textTillPin, loadTillPins, sendExitSurvey, loadExitSurveys, contractWord } from '../../staff/wfData';
// 5.12.91 (HR feedback batch 2): a till PIN can be generated and texted, and set up from Onboarding.
import { generatePin, takenPins, pinSentWords } from '../../staff/pinRules';
// 5.12.89 (HR feedback and Peter, 23 Nov 2026): leavers can be seen and reinstated, adding someone who
// is already on the system says so, and an address with no postcode is flagged.
import { existingMatches, hasMatch, reinstatedWords } from '../../staff/reinstate';
// 5.12.354: why a leaver left (type and reason), asked when archiving; BambooHR's own lists when connected.
import { leaverChoices, leaverWhyWords } from '../../staff/leaverReasons';
import { bambooLeaverOptions } from '../../lib/bamboohr';
import { usAddress } from '../../../supabase/functions/_shared/qboPayrollPlan.js';
import { splitAddress, joinAddress, normalisePostcode, addressIncomplete, fromLookup, postcodeWord, postcodeExample, postcodeRequired } from '../../../supabase/functions/_shared/staffAddress.js';
import AddressAutocomplete from '../../components/AddressAutocomplete';
import { buildWeek } from '../../staff/wfWeek';
import { otherSites, linkCandidates, sitesToAdd, linkErrorWords } from '../../staff/peopleAcrossSites';
import WfRota from './workforce/WfRota';
import WfDashboard from './workforce/WfDashboard';
import { PickTemplateModal, freshSteps, genToken, toHtml, signEmailHtml, normalizeCase } from './workforce/WfOnboarding';
import WfTimesheets from './workforce/WfTimesheets';
import WfPayroll from './workforce/WfPayroll';
// 5.12.150: Send hours to Xero Payroll (UK), beside payroll, not inside it (its UK screen is pinned).
import WfXeroPayrollCard from './workforce/WfXeroPayrollCard';
// 5.12.151: the QuickBooks payroll file (US), one per employer.
import WfQboPayrollFileCard from './workforce/WfQboPayrollFileCard';
import WfQboPayrollCard from './workforce/WfQboPayrollCard';   // 5.12.267: staff and hours straight to QuickBooks
import { qboPayrollAuto } from '../../lib/qbo';
import { personKey as payrollPersonKey } from '../../../supabase/functions/_shared/payrollEmployers.js';
import { activeCountry as wfActiveCountry } from '../../lib/regionPack';
import WfTronc from './workforce/WfTronc';
import WfPay from './workforce/WfPay';
import WfLeave from './workforce/WfLeave';
import WfOnboarding from './workforce/WfOnboarding';
import WfCompliance, { DOC_LABEL, DOC_GROUP, GROUP_ORDER, GROUP_LABEL } from './workforce/WfCompliance';
import WfTraining from './workforce/WfTraining';
import WfAnnouncements from './workforce/WfAnnouncements';
import WfSettings from './workforce/WfSettings';
// 5.11.102: Team chat (groups, reports to check, settings, word lists, log, export, open a DM).
import WfChat from './workforce/WfChat';
import { activeRegionPack, venueMoney } from '../../lib/regionPack';
import { localeDateString, dateNumeric, setTabTimezone } from '../../lib/venueDates';
import { rotaStaffOf, headOfficeSwitchOn } from '../../lib/headOffice';
import { adoptVenueRegion } from '../../lib/locationTime';
import { getActiveCurrencyCode, setTabCurrency } from '../../lib/currency';
import { loadPrivateDetails, loadSiteRates, HIDDEN_WORDS } from '../../staff/privateDetails';
// 5.12.57: the words that follow the venue's law (Holiday or PTO, Tronc or Tip pool, the leaver balance).
import { holidayWord, holidayWordLower, tipPoolName, ukHoliday, leaverBalanceWords } from '../../staff/payLaw';
import { searchAndSort, noMatchWords } from '../../staff/staffSearch';
import { withSections, roleColor } from '../../staff/roleSections';   // 5.12.342: positions sit in the site's Sections
import { ExitSummaryCard, ExitSurveyCell, ExitAnswersModal } from './workforce/WfExitSurveys';
import { exitSurveyCfg } from '../../../supabase/functions/_shared/exitSurvey.js';
import { activeText, activeUsWords, activeWord } from '../../lib/venueWords.js';   // 5.12.311: UK and US words

// v5.11.101: the venue's money and region (the region pack follows the venue's currency). A UK venue
// reads byte for byte as before.
const money = (n, dp = 0) => venueMoney(n, dp);
const rateText = (r) => `${venueMoney(r, 2)}/h`;
const salaryText = (a) => `${activeRegionPack().currencySymbol}${Math.round(a / 1000)}k/yr`;
const initials = n => (n || '').split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) || '?';

const SUBS = {
  'wf-dashboard': ['Dashboard', 'Today across the group'],
  'wf-rota': ['Rota', 'Schedule & labour'],
  'wf-timesheets': ['Timesheets', 'Clocked vs scheduled'],
  'wf-payroll': ['Payroll', 'Pay runs — wages + tips'],
  'wf-timeoff': ['Time off & availability', 'Leave, availability & swaps'],
  'wf-staff': ['Staff', 'HR records'],
  'wf-onboarding': ['Onboarding', 'New starter setup'],
  'wf-compliance': ['Compliance', 'Documents & expiries'],
  'wf-training': ['Training', 'Modules, assignment & completion'],
  'wf-pay': ['Positions & rates', 'Add, edit & remove positions and their pay'],
  'wf-tronc': ['Tronc / tips', 'Pooled tip distribution'],
  'wf-announce': ['Announcements', 'Team messaging'],
  'wf-chat': ['Team chat', 'Groups, reports to check and chat settings'],
  'wf-settings': ['Workforce settings', 'Venues, roles & sections'],
};

export default function Workforce({ section, orgCtx }) {
  const { addStaffMember, removeStaffMember, showToast } = useStore();
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState(null); // staff record being edited (HR + rate override)
  const [viewing, setViewing] = useState(null); // staff record whose detail profile is open
  const [posFor, setPosFor] = useState(null); // staff being promoted to a POS user
  const [whyFor, setWhyFor] = useState(null); // 5.12.354: { person, resolve } while the leaver dialog asks why
  // 5.12.89: the site's leavers (kept out of every working list), which list the Staff page shows,
  // and the "already on the system" box that Add staff member opens before it makes a second record.
  const [leavers, setLeavers] = useState([]);
  const [staffTab, setStaffTab] = useState('current');   // 'current' | 'leavers'
  const [existing, setExisting] = useState(null);        // { data, found }
  const [draft, setDraft] = useState(null);              // the typed form, given back when that box is cancelled
  const [reinstating, setReinstating] = useState('');
  // 5.12.91: the PINs in use at the site, read from the database when the till access box opens (the
  // store only has them once the Team page has been opened).
  const [tillPins, setTillPins] = useState([]);

  // Workforce is scoped to the location selected in the Back Office (bottom-left
  // switcher). Multi-site rollups live in Reports, not here.
  const locationId = orgCtx?.locationId || null;
  const locName = orgCtx?.locationName || 'This location';
  const key = (section || 'wf-dashboard').replace('wf-', '');
  // 5.12.92: this effect sits BELOW locationId on purpose. In 5.12.91 it sat above it, and its
  // dependency list read locationId before the line that makes it, which stopped every Workforce
  // page with "Cannot access before initialization".
  useEffect(() => {
    if (!posFor) return undefined;
    let live = true;
    loadTillPins(locationId).then(rows => { if (live) setTillPins(rows || []); }).catch(() => {});
    return () => { live = false; };
  }, [posFor, locationId]);

  // Editable positions (wf_roles), sections (wf_sections) + venue settings.
  const [roles, setRoles] = useState({ list: [], map: {} });
  const [sections, setSections] = useState([]);
  // 5.12.58: the site's own region (money, phone format, NI number or SSN) is set before any Workforce
  // screen draws. It used to follow whichever venue the browser read last, so a US site opened after a
  // UK one showed pounds, +44 phones and a National Insurance box (Peter, Mozz Woodbine, 3 Nov 2026).
  const [regionFor, setRegionFor] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!locationId) return undefined;
    adoptVenueRegion(locationId).catch(() => null).then((cfg) => {
      if (!alive) return;
      // 5.12.311: and it stays this site's while Workforce is open here, whatever another tab opens.
      setTabCurrency(cfg?.currency); setTabTimezone(cfg?.currency ? cfg.timezone : null);
      setRegionFor(locationId);
    });
    return () => { alive = false; setTabCurrency(null); setTabTimezone(null); };
  }, [locationId]);
  const [settings, setSettings] = useState({ currency: getActiveCurrencyCode(), labourTargetPct: 0.28, accrualRate: 0.1207, premiums: {}, salesSource: 'pos' });

  // Holiday accrued per staff (hours, from the accrual ledger) — shown on the
  // staff list rows; salaried staff show their fixed days instead.
  const [holidayHours, setHolidayHours] = useState({});

  // Load this location's staff (wf_staff, RLS-fenced) + config on mount / location change.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    loadStaff(locationId).then(rows => { if (alive) { setStaff(rows); setLoading(false); giveNumbers(rows); } });
    setLeavers([]); setStaffTab('current');
    loadLeavers(locationId).then(rows => { if (alive) setLeavers(rows || []); }).catch(() => {});
    Promise.all([loadRoles(locationId, orgCtx?.orgId), loadSections(locationId), loadSettings(locationId)])
      .then(([r, s, set]) => { if (alive) { if (r) setRoles(r); if (s) setSections(s); if (set) setSettings(set); } })
      .catch(() => {});
    loadAccrual(locationId).then(rows => { if (alive) setHolidayHours(accrualBalances(rows || [])); }).catch(() => {});
    return () => { alive = false; };
  }, [locationId]);

  // 5.12.57 (US basics batch 2, Peter 3 Nov 2026): ID numbers and bank details come only through the
  // database door, for owners, admins and logins with Can see payroll details (Team). Everyone else sees
  // Hidden, and a save never sends a hidden value back (so it cannot be wiped).
  const [priv, setPriv] = useState({ byId: {}, hidden: false, loaded: false });
  const [privTick, setPrivTick] = useState(0);
  const staffIdsKey = staff.map(s => s.id).filter(id => id && !String(id).startsWith('tmp-')).join(',');
  useEffect(() => {
    let alive = true;
    const ids = staffIdsKey ? staffIdsKey.split(',') : [];
    if (!ids.length) { setPriv({ byId: {}, hidden: false, loaded: true }); return undefined; }
    loadPrivateDetails(ids).then(r => { if (alive) setPriv({ ...r, loaded: true }); });
    return () => { alive = false; };
  }, [staffIdsKey, privTick]);
  const privateOk = priv.loaded && !priv.hidden;
  // 5.12.173 (Mozz feedback, 30 Nov 2026: "view team members in alphabetical order rather than only in
  // the order they were onboarded"): one A to Z switch for Staff, Rota, Time off and Availability,
  // remembered on this computer.
  const [aToZ, setAToZ] = useState(() => { try { return localStorage.getItem('servos-wf-staff-az') === '1'; } catch { return false; } });
  const flipAToZ = () => setAToZ(v => { const n = !v; try { localStorage.setItem('servos-wf-staff-az', n ? '1' : '0'); } catch { /* per computer only */ } return n; });
  const ordered = useMemo(() => (aToZ ? [...staff].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })) : staff), [staff, aToZ]);
  const staffView = useMemo(() => ordered.map(s => (priv.byId[s.id] ? { ...s, ...priv.byId[s.id] } : s)), [ordered, priv]);
  // 5.12.219 (HR feedback, 5 Dec 2026): one search box for the staff pages (Staff, Leavers, Onboarding,
  // Compliance). It only narrows what is SHOWN: rota cost, pay and counts always use everyone.
  const [staffQuery, setStaffQuery] = useState('');
  // 5.12.220 (HR feedback): exit surveys for the Leavers list. Read when Leavers is opened.
  const [exitData, setExitData] = useState(null);
  const [exitBusy, setExitBusy] = useState('');
  const [exitOpen, setExitOpen] = useState(null);   // { person, survey }
  const reloadExit = () => loadExitSurveys(locationId).then(setExitData).catch(() => setExitData(null));
  useEffect(() => { if (key === 'staff' && staffTab === 'leavers' && locationId) reloadExit(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key, staffTab, locationId]);
  const sendSurvey = async (person, { auto = false } = {}) => {
    if (!auto) setExitBusy(person.id);
    try {
      const r = await sendExitSurvey(person.id, { auto });
      const first = String(person?.name || 'They').split(' ')[0];
      if (r?.skipped === 'off') return;
      if (r?.skipped === 'no_contact') { if (!auto) showToast?.(`${first} has no email or mobile, so no survey was sent.`, 'info'); return; }
      if (r?.skipped === 'answered') { showToast?.(`${first} has already answered the exit survey.`, 'info'); return; }
      const via = (r?.via || []).join(' and ');
      showToast?.(via ? `Exit survey sent to ${first} by ${via}.` : `The exit survey could not be sent to ${first}. Check their email and mobile.`, via ? 'success' : 'error');
    } catch (e) {
      showToast?.(`Exit survey not sent: ${e.message || 'please try again'}`, 'error');
    } finally {
      if (!auto) setExitBusy('');
      if (key === 'staff' && staffTab === 'leavers') reloadExit();
    }
  };
  const searchable = ['staff', 'onboarding', 'compliance'].includes(key);

  const week = useMemo(() => buildWeek(), []);
  const ctx = useMemo(() => ({ locationId, orgId: orgCtx?.orgId || null, locName: orgCtx?.locationName || 'our team', actor: { id: orgCtx?.userId || null, name: orgCtx?.userName || null } }), [locationId, orgCtx]);
  // onSettingsSaved / onRolesChanged: child sections push saved state back up
  // so the rest of Workforce (staff role dropdown, rota, pay maths) sees the
  // change without a reload — deleted positions must leave dropdowns at once.
  // 5.12.342: every position carries its section's name and colour (schedule headings, chips, lists).
  const rolesView = useMemo(() => withSections(roles, sections), [roles, sections]);
  const sectionProps = {
    ctx, staff: staffView, privateHidden: !privateOk, roles: rolesView, sections, settings, week, showToast,
    onSectionsChanged: (list) => setSections(list || []),
    leavers,               // 5.12.91: Training and Compliance show people who have left apart from the team
    staffQuery: searchable ? staffQuery : '', aToZ,   // 5.12.219: search and A to Z on the staff pages
    onSetPos: setPosFor,   // 5.12.91: Onboarding gives till access without leaving the page
    onSettingsSaved: setSettings,
    onRolesChanged: (list) => { const map = {}; (list || []).forEach(r => { map[r.key] = r; }); setRoles({ list: list || [], map }); },
  };
  // 5.12.58: the site's own positions only. An empty site used to fall back to the built in samples
  // (Bartender, Barback, ... at 12.50), so deleted positions came back in Add staff member.
  const rolesMap = rolesView.map || {};
  const [title0, sub0] = SUBS[section] || ['Workforce', ''];
  // 5.12.311: the names above are the UK's; a US venue reads its own (its Schedule page is not "Schedule & labor" twice).
  const sub = !activeUsWords() ? sub0 : section === 'wf-rota' ? 'Shifts & labor' : section === 'wf-onboarding' ? 'New hire setup' : section === 'wf-timeoff' ? 'Requests, availability & swaps' : sub0;
  // 5.12.57: at a US venue the tip pool is called the Tip pool (UK: Tronc / tips, as before).
  const title = section === 'wf-tronc' ? tipPoolName(activeRegionPack()) : section === 'wf-rota' ? activeWord('Rota') : title0;

  // Add or edit an HR record (incl. per-employee pay-rate override): optimistic,
  // persist to wf_staff, roll back on failure.
  const reloadPeople = async () => {
    const [current, gone] = await Promise.all([loadStaff(locationId), loadLeavers(locationId)]);
    setStaff(current); setLeavers(gone || []);
  };
  // 5.12.89 (Peter, 23 Nov 2026: "we need a way to reinstate someone"): the same record comes back,
  // with its documents, timesheets and holiday ledger. The server does it (the mirror of offboard).
  const reinstate = async (person) => {
    if (!person?.id) return;
    if (!confirm(activeText(`Bring ${person.name || 'this person'} back onto the team?\n\nThe same record comes back, with their documents, timesheets and [[holiday]] balance. Their POS PIN is switched back on if nobody else uses it now. Back Office access is not given back.`))) return;
    setReinstating(person.id);
    try {
      const r = await reinstateStaff(person.id);
      await reloadPeople();
      setViewing(null); setExisting(null); setStaffTab('current');
      showToast?.(reinstatedWords(person.name, r), 'success');
    } catch (e) { showToast?.(`Not reinstated: ${e.message || 'the change was rejected'}`, 'error'); }
    finally { setReinstating(''); }
  };

  // 5.12.267 (Peter, 9 Dec 2026: "when we on board a new member of staff it sends the record"): after a
  // person is added, changed or leaves at a US site, the server sends them to QuickBooks when this
  // site's switch is on (Workforce, Payroll). Never blocks or fails the save.
  const qboAuto = (staffId) => { if (wfActiveCountry() === 'US') qboPayrollAuto(locationId, staffId); };
  // 5.12.268 (Peter, 10 Dec 2026: "when you add a new employee they get a number"): everyone at the
  // site gets an employee number by itself, on opening Workforce and the moment a person is added.
  // It only fills a blank and never blocks or fails a save.
  const giveNumbers = async (rows) => {
    try {
      const nums = await ensureSitePayrollNumbers(locationId, orgCtx?.orgId, rows);
      if (nums.size) setStaff(st => st.map(x => (x.payrollEmployeeId || !nums.get(payrollPersonKey(x))) ? x : { ...x, payrollEmployeeId: nums.get(payrollPersonKey(x)) }));
    } catch (e) { console.warn('[wf] employee numbers:', e?.message || e); }
  };

  const saveMember = async (data, opts = {}) => {
    setAddOpen(false); setEditing(null);
    // 5.12.89 (Peter: "if they are already on that company/locations system, it needs to say so and do
    // a reinstatement"): before a NEW record is made, look for the same email, mobile or name among
    // the company's records, leavers included. A match opens a box that says so; the manager decides.
    // The check never blocks adding someone: if it cannot be read, the record is made as before.
    if (!data.id && !opts.skipCheck && orgCtx?.orgId) {
      try {
        const [records, sites] = await Promise.all([loadCompanyStaffRecords(orgCtx.orgId), loadCompanySites(orgCtx.orgId)]);
        const names = Object.fromEntries((sites || []).map(x => [x.id, x.name]));
        const found = existingMatches(data, records, locationId, names);
        if (hasMatch(found)) { setExisting({ data, found }); return; }
      } catch (e) { console.warn('[wf] already on the system check:', e?.message || e); }
    }
    if (data.id) { // edit
      const prev = staff;
      setStaff(st => st.map(x => x.id === data.id ? { ...x, ...data } : x));
      try {
        const saved = await saveStaff(data, locationId, orgCtx?.orgId);
        setStaff(st => st.map(x => x.id === data.id ? { ...saved, days: x.days || {} } : x));
        setPrivTick(t => t + 1);
        const before = prev.find(x => x.id === data.id);
        const typed = String(saved?.payrollEmployeeId || '').trim();
        const numbered = typed && typed !== String(before?.payrollEmployeeId || '').trim()
          ? setSitePayrollNumber(locationId, orgCtx?.orgId, saved).catch(e => console.warn('[wf] employee number:', e?.message || e))
          : giveNumbers([saved]);
        Promise.resolve(numbered).finally(() => qboAuto(saved?.id || data.id));
      } catch (e) { setStaff(prev); showToast?.(`Couldn't save ${data.name}: ${e.message || 'error'}`, 'error'); }
      return;
    }
    const tmpId = `tmp-${Date.now()}`;
    setStaff(st => [...st, { ...data, id: tmpId, days: {} }]);
    try {
      const saved = await saveStaff(data, locationId, orgCtx?.orgId);
      setStaff(st => st.map(x => x.id === tmpId ? { ...saved, days: {} } : x));
      giveNumbers([saved]).finally(() => qboAuto(saved?.id));   // the number first, so QuickBooks gets it
    } catch (e) {
      setStaff(st => st.filter(x => x.id !== tmpId));
      showToast?.(`Couldn't save ${data.name}: ${e.message || 'error'}`, 'error');
    }
  };

  const removeStaff = async (id) => {
    // Settle up BEFORE the leaver disappears from every list. The accrual
    // ledger keeps the answer: positive balance = untaken holiday the final
    // payslip owes THEM; negative = holiday taken beyond what they accrued,
    // owed BACK. Silently archiving someone hid both.
    try {
      // loadAccrual is already in this file's static imports (line ~17). A
      // click-time dynamic import is the exact pattern CLAUDE.md bans — it can
      // silently fail in the production bundle, which here would mean the
      // leaver owes-back warning simply never appears.
      const rows = await loadAccrual(locationId);
      const bal = (rows || []).filter(r => r.staffId === id)
        .reduce((a, r) => a + Number(r.accruedHours ?? r.accrued_hours ?? 0), 0);
      const person = staff.find(x => x.id === id);
      // v5.6.10 — the dialog states EVERYTHING that is about to happen, and the
      // access revocation is part of the same server action as the archive:
      // before this, a leaver's till PIN and Back Office login kept working
      // until someone remembered two separate manual toggles.
      const surveyOn = exitSurveyCfg(settings?.settings).enabled;
      const accessNote = '\n\nArchiving also signs them out for good: their POS PIN stops working, their Back Office access to this venue is removed, and their staff app locks.'
        + (surveyOn && (person?.email || person?.mobile) ? '\n\nThey will be sent a short exit survey by email and text (Workforce settings, Exit surveys).' : '');
      if (Math.abs(bal) >= 0.05) {
        // 5.12.57: at a US venue the balance is PTO, and taking an overdrawn balance back from final pay
        // is unlawful in several states: say the balance and check with the payroll provider. UK as before.
        const usMsg = leaverBalanceWords({ name: person?.name || 'This person', bal, pack: activeRegionPack(), accessNote });
        const msg = usMsg || (bal > 0
          ? `${person?.name || 'This person'} leaves with ${bal.toFixed(1)} hours of accrued holiday UNTAKEN.\n\nThat is owed to them — approve a final paid-holiday request (or add it to their final payroll) BEFORE archiving.${accessNote}\n\nArchive now?`
          : `${person?.name || 'This person'} leaves ${Math.abs(bal).toFixed(1)} hours OVERDRAWN on holiday.\n\nThat was paid but never accrued — recover it from their final pay if their contract allows.${accessNote}\n\nArchive now?`);
        if (!confirm(msg)) return;
      } else if (!confirm(activeText(`Archive ${person?.name || 'this person'} as a [[leaver]]?${accessNote}`))) return;
    } catch (e) { console.warn('[wf] leaver balance check:', e?.message || e); }
    // 5.12.354 (Peter, 31 Dec 2026): why they left, the type and reason. Kept on their record and sent to
    // BambooHR with their last day when the link is on. Cancel leaves them as they are.
    const why = await new Promise(resolve => setWhyFor({ person: staff.find(x => x.id === id) || { id, name: '' }, resolve }));
    setWhyFor(null);
    if (!why) return;
    const prev = staff;
    setStaff(st => st.filter(x => x.id !== id)); // optimistic; server does the real work
    try {
      const r = await offboardStaff(id, why);
      qboAuto(id);   // 5.12.267: a leaver's release date goes to QuickBooks too
      const bits = [];
      if (r?.posDeactivated) bits.push('POS PIN deactivated');
      if (r?.boVenueRevoked) bits.push(r?.boLoginDisabled ? 'Back Office login disabled' : 'Back Office access to this venue removed');
      showToast?.(`Archived as a ${activeWord('leaver')}${bits.length ? ` · ${bits.join(' · ')}` : ''}`, 'success');
      loadLeavers(locationId).then(rows => setLeavers(rows || [])).catch(() => {});   // 5.12.89: they show under Leavers at once
      // 5.12.220: the exit survey (the server does nothing when the site has it switched off).
      const gone = prev.find(x => x.id === id);
      if (gone) sendSurvey(gone, { auto: true });
    } catch (e) {
      setStaff(prev);
      showToast?.(`NOT archived — ${e.message || 'the change was rejected'}`, 'error');
    }
  };

  const setAsPosUser = async (s, { pin, role, sendText = false }) => {
    // v5.6.2 — this used to be a DOUBLE silent failure: the staff_members
    // upsert's error was never read (supabase-js returns errors, it does not
    // throw), markPosUser console.warn'd its own, and then the success toast
    // fired regardless. Peter watched it claim success while the database
    // stayed untouched. Both writes are now checked, the optimistic state is
    // reverted on failure, and the toast tells the truth.
    // v5.6.5 — staff_members.id and wf_staff.pos_user_id are BOTH uuid columns.
    // This used to send the screen-local `s-<timestamp>` id straight into them,
    // so the insert failed with 'invalid input syntax for type uuid' EVERY time
    // since the feature shipped — invisible until v5.6.2 stopped swallowing the
    // error. The Team page works because it lets the DB generate the uuid; here
    // we need the id up front (it links the HR record), so mint a real one.
    const id = crypto.randomUUID();
    // Same duplicate-PIN guard the Team page has — two people on one PIN makes
    // till login ambiguous, and the DB would accept it.
    // 5.12.91: checked against the database as well as the store (which is empty until Team is opened).
    const fresh = await loadTillPins(locationId).catch(() => []);
    const clash = [...fresh, ...(useStore.getState().staffMembers || [])].find(m => m.active !== false && m.pin && String(m.pin) === pin);
    if (clash) {
      setPosFor(null);
      showToast?.(`That PIN is already used by ${clash.name} — pick another`, 'error');
      return;
    }
    const member = { id, name: s.name, role, pin, color: '#3b82f6', initials: initials(s.name), permissions: [], active: true };
    addStaffMember(member); // immediate — shows on the Team page (store keeps OUR id now)
    try {
      if (supabase && orgCtx?.locationId) {
        const { error } = await supabase.from('staff_members').upsert({ id, location_id: orgCtx.locationId, org_id: orgCtx.orgId || null, name: s.name, role, pin, color: '#3b82f6', initials: initials(s.name), permissions: [], active: true });
        if (error) throw new Error(error.message);
      }
      await markPosUser(s.id, id); // link the HR record (wf_staff) → POS user (staff_members); throws on failure
    } catch (e) {
      removeStaffMember?.(id);
      setPosFor(null);
      showToast?.(`Could not set ${s.name} up on the POS: ${e?.message || 'save failed'}${/pin|duplicate|unique/i.test(String(e?.message)) ? ' — that PIN may already be in use' : ''}`, 'error');
      return;
    }
    setStaff(st => st.map(x => x.id === s.id ? { ...x, posUserId: id, posRole: role } : x));
    setPosFor(null);
    // 5.12.91: text them the PIN when the manager ticked it (to the mobile on their own record only).
    let sent = '', textOk = true;
    if (sendText) {
      try { const r = await textTillPin({ staff: { name: s.name, mobile: s.mobile, locationId }, pin, venueName: orgCtx?.locationName || '' }); textOk = !!r?.ok; sent = ` ${pinSentWords(s.name, r)}`; }
      catch (e) { textOk = false; sent = ` ${pinSentWords(s.name, e instanceof Error ? e : new Error(String(e)))}`; }
    }
    showToast?.(`${s.name} added as a POS user.${sent}`, textOk ? 'success' : 'info');
  };

  return (
    <div className="sv-form sv-report" style={{ height: '100%', overflowY: 'auto', padding: '24px 32px 40px', boxSizing: 'border-box' }}>
      <div className="sv-hello" style={{ marginBottom: 18 }}>
        <div style={{ minWidth: 0 }}>
          <div className="sv-where">Workforce, {locName}</div>
          <h1 className="sv-h1">{title}</h1>
          <p className="sv-sub">{sub}</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
        {searchable && (
          <div style={{ position: 'relative', width: 280, maxWidth: '100%' }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--t3)', display: 'flex' }}><Icon name="search" size={14} /></span>
            <input data-testid="wf-staff-search" type="search" value={staffQuery} onChange={e => setStaffQuery(e.target.value)} placeholder="Search staff" aria-label="Search staff by name, email or mobile"
              style={{ width: '100%', height: 44, padding: '0 12px 0 34px', borderRadius: 12, border: '1px solid var(--inset-border)', background: 'var(--inset)', color: 'var(--t1)', fontSize: 16, boxSizing: 'border-box' }} />
          </div>
        )}
        {['staff', 'rota', 'timeoff', 'availability', 'onboarding', 'compliance'].includes(key) && (
          <button className="btn btn-ghost btn-sm" data-testid="wf-staff-a-to-z" onClick={flipAToZ} title={aToZ ? 'Showing A to Z. Press for the order people joined' : 'Showing the order people joined. Press for A to Z'}>
            {aToZ ? 'A to Z' : 'Order joined'}
          </button>
        )}
        {key === 'staff' && <button className="btn btn-acc" onClick={() => setAddOpen(true)}><Icon name="plus" size={15} /> Add staff member</button>}
        </div>
      </div>

      {locationId && regionFor !== locationId && <Card style={{ textAlign: 'center', padding: 44, color: 'var(--t3)' }}>Loading {locName}…</Card>}
      {(!locationId || regionFor === locationId) && <>
      {key === 'dashboard' && <WfDashboard {...sectionProps} />}
      {/* 5.12.56: head office staff are salaried and never clock in, so they never go on the rota (no rota cost at the site). */}
      {key === 'rota' && <WfRota {...sectionProps} staff={rotaStaffOf(ordered, settings)} />}
      {/* 5.12.89 (HR feedback, 23 Nov 2026: "no way to view archived staff"): the team, or the people who have left. */}
      {key === 'staff' && !loading && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
          {[['current', `Current team (${staff.length})`], ['leavers', `${activeWord('Leavers')} (${leavers.length})`]].map(([k, lbl]) => (
            <button key={k} onClick={() => setStaffTab(k)} className={staffTab === k ? 'btn btn-acc btn-sm' : 'btn btn-ghost btn-sm'}>{lbl}</button>
          ))}
        </div>
      )}
      {key === 'staff' && (loading
        ? <Card style={{ textAlign: 'center', padding: 44, color: 'var(--t3)' }}>Loading staff…</Card>
        : staffTab === 'leavers'
          ? <><ExitSummaryCard data={exitData} /><WfLeavers leavers={searchAndSort(leavers, { query: staffQuery, aToZ })} query={staffQuery} roles={rolesMap}
              exit={exitData} exitBusy={exitBusy} onSendSurvey={(p) => sendSurvey(p)} onOpenSurvey={(person, survey) => setExitOpen({ person, survey })} busyId={reinstating} onView={setViewing} onReinstate={reinstate} /></>
          : <WfStaff staff={searchAndSort(staffView, { query: staffQuery })} query={staffQuery} roles={rolesMap} holidayHours={holidayHours} headOffice={headOfficeSwitchOn(settings)} onAdd={() => setAddOpen(true)} onView={setViewing} onEdit={setEditing} onSetPos={setPosFor} onRemove={removeStaff} />)}
      {key === 'timesheets' && <WfTimesheets {...sectionProps} />}
      {key === 'payroll' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <WfPayroll {...sectionProps} />
          {wfActiveCountry() === 'UK' && <WfXeroPayrollCard ctx={ctx} showToast={showToast} />}
          {wfActiveCountry() === 'US' && <WfQboPayrollCard ctx={ctx} settings={settings} showToast={showToast} />}
          {wfActiveCountry() === 'US' && <WfQboPayrollFileCard ctx={ctx} settings={settings} showToast={showToast} />}
        </div>
      )}
      {key === 'pay' && <WfPay {...sectionProps} />}
      {key === 'tronc' && <WfTronc {...sectionProps} />}
      {key === 'compliance' && <WfCompliance {...sectionProps} />}
      {key === 'training' && <WfTraining {...sectionProps} />}
      {key === 'timeoff' && <WfLeave {...sectionProps} />}
      {key === 'onboarding' && <WfOnboarding {...sectionProps} />}
      {key === 'announce' && <WfAnnouncements {...sectionProps} />}
      {key === 'settings' && <WfSettings {...sectionProps} />}
      {key === 'chat' && <WfChat ctx={{ venueOrgId: orgCtx?.venueOrgId || null }} showToast={showToast} />}

      {existing && <ExistingPersonModal found={existing.found} data={existing.data} locName={locName} busy={!!reinstating}
        onClose={() => { setDraft(existing.data); setExisting(null); setAddOpen(true); }}
        onAddNew={() => { const d = existing.data; setExisting(null); saveMember(d, { skipCheck: true }); }}
        onOpen={(id) => { const person = staffView.find(x => x.id === id); setExisting(null); if (person) setViewing(person); }}
        onReinstate={(m) => reinstate(leavers.find(x => x.id === m.id) || { id: m.id, name: m.name })} />}
      {exitOpen && <ExitAnswersModal person={exitOpen.person} survey={exitOpen.survey} onClose={() => setExitOpen(null)} />}
      {viewing && <StaffDetailModal staff={viewing} privateOk={privateOk} onReinstate={reinstate} reinstating={reinstating === viewing.id} roles={rolesMap} ctx={ctx} showToast={showToast} onPeopleChanged={() => loadStaff(locationId).then(rows => setStaff(rows))} onClose={() => setViewing(null)} onEdit={(s) => { setViewing(null); setEditing(s); }} onSetPos={(s) => { setViewing(null); setPosFor(s); }}
        onPatch={(patch) => { setStaff(st => st.map(x => x.id === viewing.id ? { ...x, ...patch } : x)); setViewing(v => v ? { ...v, ...patch } : v); }} />}
      {(addOpen || editing) && <AddStaffModal locName={locName} staff={editing} draft={editing ? null : draft} privateOk={privateOk} roles={rolesMap} sections={sections} headOffice={headOfficeSwitchOn(settings)} onClose={() => { setAddOpen(false); setEditing(null); setDraft(null); }} onSave={(d) => { setDraft(null); saveMember(d); }} />}
      {whyFor && <LeaverWhyModal person={whyFor.person} locationId={locationId} onCancel={() => whyFor.resolve(null)} onDone={(why) => whyFor.resolve(why)} />}
      {posFor && <PosUserModal staff={posFor} roles={rolesMap} taken={[...new Set([...takenPins(tillPins), ...takenPins(useStore.getState().staffMembers)])]} onClose={() => setPosFor(null)} onSave={(opts) => setAsPosUser(posFor, opts)} />}
      </>}
    </div>
  );
}

// ── shared ──
function Card({ children, style }) {
  return <div style={{ background: 'var(--glass-bg)', backdropFilter: 'blur(22px) saturate(150%)', WebkitBackdropFilter: 'blur(22px) saturate(150%)', border: '1px solid var(--glass-border)', boxShadow: 'var(--glass-shadow), var(--glass-hi)', borderRadius: 16, padding: 18, ...style }}>{children}</div>;
}
function RoleChip({ role, roles = {} }) {
  const r = roles[role]; if (!r) return <span style={{ color: 'var(--t3)' }}>{role || '—'}</span>; const col = roleColor(r);
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize:15, fontWeight: 600, color: col }}><span style={{ width: 7, height: 7, borderRadius: '50%', background: col }} />{r.lbl}</span>;
}
const BADGE = { green: ['var(--grn-d)', 'var(--grn-b)', 'var(--grn)'], amber: ['rgba(245,166,35,.13)', 'rgba(245,166,35,.30)', 'var(--amber)'], red: ['var(--red-d)', 'var(--red-b)', 'var(--red)'], blue: ['var(--blu-d)', 'var(--blu-b)', 'var(--blu)'], grey: ['var(--inset)', 'var(--inset-border)', 'var(--t3)'] };
function Badge({ tone = 'green', children }) { const [bg, bd, fg] = BADGE[tone] || BADGE.green; return <span style={{ display: 'inline-flex', alignItems: 'center', fontSize:15, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: bg, border: `1px solid ${bd}`, color: fg, whiteSpace: 'nowrap' }}>{children}</span>; }
const th = { padding: '11px 10px', textAlign: 'left', fontFamily: 'var(--font-mono)', fontSize:15, fontWeight: 700, color: 'var(--t3)', borderBottom: '1px solid var(--glass-border)' };
const td = { padding: '10px 10px', borderBottom: '1px solid var(--bdr)', verticalAlign: 'middle', fontSize:16 };
function EmptyState({ icon = 'sparkle', title, body, cta, onCta }) {
  return (
    <Card style={{ textAlign: 'center', padding: 44, maxWidth: 560, margin: '0 auto' }}>
      <div style={{ width: 52, height: 52, borderRadius: 14, margin: '0 auto 14px', background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--t3)' }}><Icon name={icon} size={24} /></div>
      <div style={{ fontSize: 17, fontWeight: 700 }}>{title}</div>
      <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 8, lineHeight: 1.6 }}>{body}</div>
      {cta && <button className="btn btn-acc" style={{ marginTop: 16 }} onClick={onCta}>{cta}</button>}
    </Card>
  );
}

// ── Staff (HR list + CRUD) ──
function WfStaff({ staff, query = '', roles = {}, holidayHours = {}, headOffice = false, onAdd, onView, onEdit, onSetPos, onRemove }) {
  // 5.12.57: a US venue's column is PTO, and a salaried person has no statutory 28 days there.
  const pack = activeRegionPack();
  if (staff.length === 0 && query.trim()) return <EmptyState icon="team" title="No match" body={noMatchWords(query)} />;
  if (staff.length === 0) return <EmptyState icon="team" title="No staff yet" body="Add your team here. Each person is an HR record. You can then set them as a POS user to give them POS access on the Team page." cta="Add staff member" onCta={onAdd} />;
  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Name', 'Position', 'Pay rate', 'Contract', holidayWord(pack), 'Mobile', 'POS access', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {staff.map(s => {
            const role = roles[s.role];
            const baseRate = role ? (role.rate != null ? rateText(role.rate) : (role.salary ? salaryText(role.salary) : '—')) : '—';
            const hasOverride = s.rateOverride != null && s.rateOverride !== '';
            // 5.12.56: a head office person shows their salary and a Head office label instead of a rate.
            const ho = headOffice && s.headOffice === true;
            const rateLbl = ho ? (s.salaryAnnual ? salaryText(s.salaryAnnual) : 'No salary set') : hasOverride ? rateText(s.rateOverride) : baseRate;
            return (
              <tr key={s.id}>
                <td style={td}><button onClick={() => onView?.(s)} title="View profile" style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}><span style={{ minWidth:36, minHeight:36, borderRadius: '50%', background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t3)', flexShrink: 0 }}>{initials(s.name)}</span><b style={{ fontWeight: 600, color: 'var(--t1)', borderBottom: '1px dotted var(--bdr2)' }}>{s.name}</b></button></td>
                <td style={td}><RoleChip role={s.role} roles={roles} /></td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}><span className="mono" style={{ fontSize:15, fontWeight: 700 }}>{rateLbl}</span>{ho ? <span style={{ marginLeft: 6 }}><Badge tone="blue">Head office</Badge></span> : hasOverride && <span style={{ marginLeft: 6 }}><Badge tone="blue">override</Badge></span>}</td>
                <td style={{ ...td, color: 'var(--t2)' }}>{(activeUsWords() ? contractWord(s.contractType) : s.contractType) || '—'}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  {isHourly(s, role)
                    ? <><span className="mono" style={{ fontSize:15, fontWeight: 700 }}>{Number(holidayHours[s.id] || 0).toFixed(1)}h</span><span style={{ fontSize:15, color: 'var(--t4)', marginLeft: 5 }}>accrued</span></>
                    : ukHoliday(pack) || s.holidayEntitlementDays != null
                      ? <><span className="mono" style={{ fontSize:15, fontWeight: 700 }}>{s.holidayEntitlementDays ?? FIXED_HOLIDAY_DAYS}d</span><span style={{ fontSize:15, color: 'var(--t4)', marginLeft: 5 }}>fixed</span></>
                      : <span style={{ fontSize:15, color: 'var(--t4)' }}>By your policy</span>}
                </td>
                <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: 'var(--t2)' }}>{s.mobile || '—'}</td>
                <td style={td}>{s.posUserId ? <Badge tone="green">POS user ✓</Badge> : <button className="btn btn-ghost btn-xs" onClick={() => onSetPos(s)}>Set as POS user</button>}</td>
                <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}><button className="btn btn-ghost btn-xs" onClick={() => onEdit(s)}>Edit</button> <button className="btn btn-ghost btn-xs" onClick={() => onRemove(s.id)} title="Remove"><Icon name="close" size={13} /></button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

// 5.12.89 (HR feedback, 23 Nov 2026: "no way to view archived staff"; Peter: "we need a way to reinstate
// someone"). The people who have left this site, newest first. Their record is kept as it was: open
// it to read their details, documents and timesheets, or reinstate them.
const dayWords = (iso) => iso ? localeDateString(new Date(String(iso).slice(0, 10) + 'T00:00:00'), { day: '2-digit', month: 'short', year: 'numeric' }) : '';
function WfLeavers({ leavers, query = '', roles = {}, busyId = '', onView, onReinstate, exit = null, exitBusy = '', onSendSurvey, onOpenSurvey }) {
  // 5.12.220: the newest survey per person (the list comes newest first).
  const surveyOf = {};
  (exit?.surveys || []).forEach(sv => { if (!surveyOf[sv.staffId]) surveyOf[sv.staffId] = sv; });
  if (!leavers.length && query.trim()) return <EmptyState icon="team" title="No match" body={noMatchWords(query)} />;
  if (!leavers.length) return <EmptyState icon="team" title={activeText('No [[leavers]]')} body="When you archive someone they move here. Their record, documents and timesheets are kept, and you can reinstate them if they come back." />;
  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Name', 'Position', 'Started', 'Left', 'Mobile', 'Exit survey', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {leavers.map(s => (
            <tr key={s.id}>
              <td style={td}><button onClick={() => onView?.(s)} title="View their record" style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}><span style={{ minWidth:36, minHeight:36, borderRadius: '50%', background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t3)' }}>{initials(s.name)}</span><span style={{ fontWeight: 600, color: 'var(--t2)' }}>{s.name}</span></button></td>
              <td style={td}><RoleChip role={s.role} roles={roles} /></td>
              <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: 'var(--t3)' }}>{dayWords(s.startDate) || 'Not set'}</td>
              <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: 'var(--t2)' }}>{dayWords(s.leaverDate) || 'Not set'}</td>
              <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, color: 'var(--t3)' }}>{s.mobile || 'None'}</td>
              <td style={td}>{exit?.needsSql ? <span style={{ fontSize:15, color: 'var(--t4)' }}>Needs a database update</span> : <ExitSurveyCell person={s} survey={surveyOf[s.id]} canRead={!!exit?.canRead} busy={exitBusy === s.id} onSend={onSendSurvey} onOpen={(sv) => onOpenSurvey?.(s, sv)} />}</td>
              <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                <button className="btn btn-ghost btn-xs" onClick={() => onView?.(s)}>View</button>{' '}
                <button className="btn btn-acc btn-xs" disabled={!!busyId} onClick={() => onReinstate?.(s)}>{busyId === s.id ? 'Reinstating…' : 'Reinstate'}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

// 5.12.89 (Peter, 23 Nov 2026: "if they are already on that company/locations system, it needs to say so
// and do a reinstatement"). Add staff member found the same email, mobile or name on the company's
// records. It says who and where, and the manager decides: reinstate the leaver (the same record comes
// back), open the person who is already on the team, or make a new record after all.
function ExistingPersonModal({ found, data, locName, busy, onClose, onAddNew, onOpen, onReinstate }) {
  const here = found.hereActive, gone = found.hereLeaver, others = found.elsewhere || [];
  const first = (n) => String(n || 'them').split(' ')[0];
  const title = here ? 'Already on the team' : gone ? 'Already on the system' : 'Already on the system at another site';
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 500 }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 10 }}>{title}</div>
        <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.6 }}>
          {here ? (
            <><b>{here.name}</b> is already on the team at {locName} ({here.why}). Adding {data.name || 'them'} again would make a second record for the same person.</>
          ) : gone ? (
            <><b>{gone.name}</b> worked at {locName} and left{gone.leftOn ? ` on ${dayWords(gone.leftOn)}` : ''} ({gone.why}). Reinstate them to bring the same record back, with their documents, timesheets and {activeWord('holiday')} balance.</>
          ) : (
            <>Someone who looks like <b>{data.name || 'this person'}</b> is on your company's records at another site.</>
          )}
        </div>
        {others.length > 0 && (
          <div style={{ marginTop: 14, padding: '10px 12px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
            <div style={{ ...labelStyle, marginBottom: 8 }}>{here || gone ? 'Also at another site' : 'On the system at'}</div>
            {others.slice(0, 5).map(m => (
              <div key={m.id} style={{ fontSize:16, color: 'var(--t1)', lineHeight: 1.7 }}>
                <b>{m.name}</b>, {m.site}: {m.leaver ? `left${m.leftOn ? ` on ${dayWords(m.leftOn)}` : ''}` : 'on the team'} <span style={{ color: 'var(--t4)' }}>({m.why})</span>
              </div>
            ))}
            {!here && !gone && (
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 8, lineHeight: 1.55 }}>
                {others.some(m => !m.leaver)
                  ? 'If they work at both sites, open their profile at the other site and use Sites, Also works at. That keeps one person with one PIN. Or add a separate record here.'
                  : `Adding them here makes a new record at this site. Their ${holidayWordLower(activeRegionPack())} balance can be brought over afterwards: Time off, ${holidayWord(activeRegionPack())} balances, Adjust.`}
              </div>
            )}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap', marginTop: 20 }}>
          <button className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          {here ? (<>
            <button className="btn btn-ghost" disabled={busy} onClick={onAddNew}>Add a second record anyway</button>
            <button className="btn btn-acc" disabled={busy} onClick={() => onOpen(here.id)}>Open {first(here.name)}'s profile</button>
          </>) : gone ? (<>
            <button className="btn btn-ghost" disabled={busy} onClick={onAddNew}>Add as a new person</button>
            <button className="btn btn-acc" disabled={busy} onClick={() => onReinstate(gone)}>{busy ? 'Reinstating…' : `Reinstate ${first(gone.name)}`}</button>
          </>) : (
            <button className="btn btn-acc" disabled={busy} onClick={onAddNew}>Add them here</button>
          )}
        </div>
      </div>
    </div>
  );
}

const inputStyle = { width: '100%', background: 'var(--bg3)', border: '1.5px solid var(--bdr2)', borderRadius: 10, padding: '10px 12px', height: 42, fontSize:16, color: 'var(--t1)', fontFamily: 'inherit', outline: 'none' };
const labelStyle = { display: 'block', fontFamily: 'var(--font-mono)', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 };

function AddStaffModal({ locName, staff: staffProp, draft = null, privateOk = true, roles = {}, sections = [], headOffice = false, onClose, onSave }) {
  const isEdit = !!staffProp;
  // 5.12.89: a new person's form that was typed, then stopped by the "already on the system" box and
  // cancelled, opens again as it was typed (it used to be thrown away). Read like a record, saved as new.
  const staff = staffProp || draft;
  const prefilled = !!staff;
  const roleOpts = Object.entries(roles);
  const ec = (prefilled && staff.emergencyContact) || {};
  const pack = activeRegionPack();
  const usFields = pack.payrollFields.includes('ssnLast4');
  const [f, setF] = useState(prefilled
    ? { name: staff.name || '', role: staff.role && roles[staff.role] ? staff.role : '', contractType: staff.contractType || 'partTime', mobile: staff.mobile || '', email: staff.email || '', dob: staff.dob || '', startDate: staff.startDate || '', rateOverride: staff.rateOverride != null ? String(staff.rateOverride) : '', address: splitAddress(staff.address, pack.country).street, postcode: splitAddress(staff.address, pack.country).postcode, niNumber: staff.niNumber || '', ecName: ec.name || '', ecPhone: ec.phone || '', ecRelation: ec.relationship || '', ...(usFields ? { ssnLast4: staff.ssnLast4 || '', payrollEmployeeId: staff.payrollEmployeeId || '' } : {}) }
    : { name: '', role: roleOpts[0]?.[0] || '', contractType: 'partTime', mobile: '', email: '', dob: '', startDate: '', rateOverride: '', address: '', postcode: '', niNumber: '', ecName: '', ecPhone: '', ecRelation: '', ...(usFields ? { ssnLast4: '', payrollEmployeeId: '' } : {}) });
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  // 5.12.56: head office (Workforce settings, Head office staff). Only carried while the switch is on,
  // so a site that never turned it on never writes the two columns.
  const [ho, setHo] = useState({ on: !!(prefilled && staff.headOffice), salary: prefilled && staff.salaryAnnual != null ? String(staff.salaryAnnual) : '' });
  // v5.5.993 — which sections this person works in. Never settable before,
  // so the column was empty everywhere and anything keyed on it was dead.
  const [secIds, setSecIds] = useState((prefilled && Array.isArray(staff.sectionIds)) ? staff.sectionIds : []);
  const toggleSec = (id) => setSecIds(cur => cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
  // 5.12.58: a real position of this site is needed (its pay rate and rota come from it).
  // 5.12.89: a postcode that is typed must be a real one (a blank one is flagged, never refused here:
  // HR often adds a starter before they know it, and the staff app asks the person for it).
  const pcBad = !!String(f.postcode || '').trim() && !normalisePostcode(f.postcode, pack.country);
  const pickedStreet = useRef(null);   // the search sets the box to line 1 only: keep the town too
  const valid = f.name.trim().length > 1 && !!f.role && !!roles[f.role];
  const canSave = valid && !pcBad;
  const roleRate = roles[f.role]?.rate;
  const submit = () => {
    const { ecName, ecPhone, ecRelation, postcode, ...rest } = f;
    // 5.12.89: one stored address, postcode last. Untouched boxes keep the address exactly as stored.
    const was = splitAddress(staff?.address, pack.country);
    const untouched = prefilled && String(f.address || '').trim() === was.street && String(postcode || '').trim().toUpperCase() === was.postcode;
    rest.address = untouched ? (staff.address || '') : joinAddress(f.address, postcode, pack.country);
    const emergencyContact = (ecName || ecPhone || ecRelation) ? { name: ecName || null, phone: ecPhone || null, relationship: ecRelation || null } : null;
    const payload = { ...rest, rateOverride: f.rateOverride === '' ? null : Number(f.rateOverride), emergencyContact, sectionIds: secIds };
    if (headOffice) { payload.headOffice = ho.on; payload.salaryAnnual = ho.salary === '' ? null : Number(ho.salary); }
    // 5.12.57: a private value this login may not see is never sent back unless they typed a new one.
    if (isEdit && !privateOk) { if (!String(f.niNumber || '').trim()) delete payload.niNumber; if (!String(f.ssnLast4 || '').trim()) delete payload.ssnLast4; }
    if (isEdit) payload.id = staff.id;
    onSave(payload);
  };
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 480 }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>{isEdit ? 'Edit staff member' : 'Add staff member'}</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>{isEdit ? `Editing ${staff.name}'s HR record at ${locName}.` : `HR record for ${locName}. Set them as a POS user afterwards to grant POS access.`}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>Full name</label><input style={inputStyle} value={f.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Jordan Lee" autoFocus /></div>
          <div><label style={labelStyle}>Position</label>
            {roleOpts.length === 0
              ? <div style={{ ...inputStyle, display: 'flex', alignItems: 'center', height: 'auto', minHeight: 42, color: 'var(--amber)', fontSize:15 }}>No positions yet. Add one in Workforce, Positions first.</div>
              : <select style={inputStyle} value={f.role} onChange={e => set('role', e.target.value)}>
                  {!f.role && <option value="">{isEdit && staff.role ? 'Their position was removed: pick one' : 'Pick a position'}</option>}
                  {roleOpts.map(([k, r]) => <option key={k} value={k}>{r.lbl}</option>)}
                </select>}
          </div>
          <div><label style={labelStyle}>Pay rate override ({pack.currencySymbol}/h)</label><input style={inputStyle} value={f.rateOverride} onChange={e => set('rateOverride', e.target.value.replace(/[^0-9.]/g, ''))} placeholder={roleRate != null ? `Position default ${venueMoney(roleRate, 2)}` : 'Position default'} inputMode="decimal" /></div>
          <div><label style={labelStyle}>Contract</label><select style={inputStyle} value={f.contractType} onChange={e => set('contractType', e.target.value)}><option value="zeroHours">{activeWord('Zero hours')}</option><option value="partTime">Part time</option><option value="fullTime">Full time</option><option value="salaried">Salaried</option></select></div>
          {headOffice && (
            <div style={{ gridColumn: '1 / -1', padding: '12px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize:17, fontWeight: 700, color: 'var(--t1)', cursor: 'pointer' }}>
                <input type="checkbox" checked={ho.on} onChange={e => setHo(p => ({ ...p, on: e.target.checked }))} />
                Head office
              </label>
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 6, lineHeight: 1.5 }}>
                Paid their annual salary each pay period. No clock in, not on the {activeWord('rota')}, and not in {locName}'s {activeWord('labour')}. Shown as Head office in the Owner app.
              </div>
              {ho.on && (
                <div style={{ marginTop: 10 }}>
                  <label style={labelStyle}>Annual salary ({pack.currencySymbol})</label>
                  <input style={inputStyle} value={ho.salary} onChange={e => setHo(p => ({ ...p, salary: e.target.value.replace(/[^0-9.]/g, '') }))} placeholder="e.g. 45000" inputMode="decimal" />
                  {!ho.salary && <div style={{ fontSize:15, color: 'var(--amber)', marginTop: 6 }}>No salary set: nothing is paid until you add one.</div>}
                </div>
              )}
            </div>
          )}
          {sections.length > 0 && (
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={labelStyle}>Sections they work in</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {sections.map(sec => {
                  const on = secIds.includes(sec.id);
                  return (
                    <button
                      key={sec.id} type="button" onClick={() => toggleSec(sec.id)}
                      className={on ? 'btn btn-acc btn-sm' : 'btn btn-ghost btn-sm'}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 999 }}
                    >
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: sec.color || 'var(--t3)', flexShrink: 0 }} />
                      {sec.name}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6, lineHeight: 1.5 }}>
                Used to place their shifts on the {activeWord('rota')}’s <b>By section</b> view when a shift has no section of its own, and to target them with a section announcement. A shift’s own section always wins.
              </div>
            </div>
          )}
          <div><label style={labelStyle}>Mobile (SMS)</label><input style={inputStyle} value={f.mobile} onChange={e => set('mobile', e.target.value)} placeholder={pack.country === 'US' ? '(801) 555-1234' : '+44 7700 900000'} /></div>
          <div><label style={labelStyle}>Email</label><input style={inputStyle} value={f.email} onChange={e => set('email', e.target.value)} placeholder="name@email.com" /></div>
          <div><label style={labelStyle}>Date of birth</label><input style={inputStyle} type="date" value={f.dob} onChange={e => set('dob', e.target.value)} /></div>
          <div><label style={labelStyle}>Start date</label><input style={inputStyle} type="date" value={f.startDate} onChange={e => set('startDate', e.target.value)} /></div>
          {/* 5.12.89 (HR feedback, 23 Nov 2026; Peter: "search and auto populate"): the address is searched
              for and the postcode has its own box, so it is never left off. */}
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: 11 }}>
              <div>
                <label style={labelStyle}>Home address</label>
                <AddressAutocomplete value={f.address} inputStyle={inputStyle} types="address" country={pack.country === 'US' ? 'us' : pack.country === 'IE' ? 'ie' : 'gb'}
                  placeholder={pack.country === 'US' ? 'Start typing: street, city, state' : 'Start typing: house, street, town'}
                  onSelect={(found) => { const got = fromLookup(found, pack.country); pickedStreet.current = got.street || null; setF(p => (got.street ? { ...p, address: got.street, postcode: got.postcode } : p)); }}
                  onChangeText={(text) => { const keep = pickedStreet.current; pickedStreet.current = null; set('address', keep || text); }} />
              </div>
              <div>
                <label style={labelStyle}>{postcodeWord(pack.country)}</label>
                <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', ...(pcBad ? { borderColor: 'var(--red)' } : {}) }} value={f.postcode} onChange={e => set('postcode', e.target.value.toUpperCase().slice(0, 10))} placeholder={postcodeExample(pack.country)} />
              </div>
            </div>
            {pcBad
              ? <div style={{ fontSize:15, color: 'var(--red)', marginTop: 4 }}>That {postcodeWord(pack.country)} does not look right. It should look like {postcodeExample(pack.country)}.</div>
              : String(f.address || '').trim() && !String(f.postcode || '').trim() && postcodeRequired(pack.country)
                ? <div style={{ fontSize:15, color: 'var(--amber)', marginTop: 4 }}>No {activeWord('postcode')} yet. Payroll needs it: add it here, or they can add it in the staff app.</div>
                : null}
            {/* 5.12.270: a US address is read the way payroll will read it, here, not later at send time. */}
            {pack.country === 'US' && !pcBad && String(f.address || '').trim() ? (() => {
              const read = usAddress(joinAddress(f.address, f.postcode, 'US'));
              return read
                ? <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>Street: {read.Line1}{read.Line2 ? `, ${read.Line2}` : ''}. City: {read.City}. State: {read.CountrySubDivisionCode}. ZIP: {read.PostalCode}.</div>
                : <div style={{ fontSize:15, color: 'var(--amber)', marginTop: 4 }}>Payroll needs the street, city, state and ZIP code. Pick the address from the list, or type it like: 12 Main St, Sandy, UT with 84070 in the ZIP box.</div>;
            })() : null}
          </div>
          {usFields ? (<>
            <div><label style={labelStyle}>SSN (last 4 only)</label><input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} value={f.ssnLast4} onChange={e => set('ssnLast4', e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder={isEdit && !privateOk ? 'Hidden: type 4 digits to replace' : '1234'} inputMode="numeric" />
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 4 }}>Never the whole number.</div></div>
            <div><label style={labelStyle}>Payroll employee ID</label><input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} value={f.payrollEmployeeId} onChange={e => set('payrollEmployeeId', e.target.value.slice(0, 40))} placeholder="Given when you save" />
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 4 }}>Leave blank and they get the next number. Type one only if your payroll already uses it.</div></div>
          </>) : (
          <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>National Insurance number</label><input style={{ ...inputStyle, fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }} value={f.niNumber} onChange={e => set('niNumber', e.target.value.toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 13))} placeholder={isEdit && !privateOk ? 'Hidden: type a new one to replace it' : 'QQ 12 34 56 C'} />
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 4 }}>Needed by your payroll company — included in the payroll export.</div></div>
          )}
          <div style={{ gridColumn: '1 / -1', marginTop: 4 }}><div className="mono" style={{ fontSize:15, fontWeight: 700, color: 'var(--acc)' }}>Emergency contact</div></div>
          <div><label style={labelStyle}>Contact name</label><input style={inputStyle} value={f.ecName} onChange={e => set('ecName', e.target.value)} placeholder="e.g. Sam Lee" /></div>
          <div><label style={labelStyle}>Contact phone</label><input style={inputStyle} value={f.ecPhone} onChange={e => set('ecPhone', e.target.value)} placeholder={pack.country === 'US' ? '(801) 555-1234' : '+44 7700 900000'} /></div>
          <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>Relationship</label><input style={inputStyle} value={f.ecRelation} onChange={e => set('ecRelation', e.target.value)} placeholder="e.g. Partner, Parent" /></div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9, marginTop: 20 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" disabled={!canSave} onClick={submit}>{isEdit ? 'Save changes' : 'Add staff member'}</button>
        </div>
      </div>
    </div>
  );
}

// v5.5.995 — one source of truth. This modal had its OWN copy of the label map
// (already drifted: 'Allergen' vs 'Allergen Training') and no grouping.
// Shared constants live in WfCompliance.
function docStat(doc) {
  // Review state wins (mirrors WfCompliance.docStatus): an upload only counts
  // once a manager has approved it.
  if (doc && typeof doc === 'object') {
    if (doc.status === 'pending') return ['Pending review', 'amber'];
    if (doc.status === 'rejected') return ['Rejected', 'red'];
  }
  const expiry = doc && typeof doc === 'object' ? doc.expiry : doc;
  const hasFile = doc && typeof doc === 'object' ? !!doc.fileUrl : false;
  if (!expiry) return hasFile ? ['Valid', 'green'] : ['Missing', 'grey'];
  const days = Math.round((new Date(expiry + 'T00:00:00') - new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00')) / 86400000);
  if (days < 0) return ['Expired', 'red'];
  if (days <= 30) return ['Expiring', 'amber'];
  return ['Valid', 'green'];
}
function DetailDocView({ path }) {
  const [busy, setBusy] = useState(false);
  if (!path) return <span style={{ color: 'var(--t4)' }}>—</span>;
  return <button className="btn btn-ghost btn-xs" disabled={busy} onClick={async () => { setBusy(true); try { const u = await signedDocUrl(path, 120); if (u) window.open(u, '_blank', 'noopener'); } finally { setBusy(false); } }}>{busy ? '…' : 'View'}</button>;
}

// Staff profile — HR record + payroll bank + contract + documents + timesheets.
function StaffDetailModal({ staff: s0, privateOk: privateOk0 = true, roles = {}, ctx, showToast, onClose, onEdit, onSetPos, onPatch, onPeopleChanged, onReinstate, reinstating = false }) {
  // 5.12.89: a leaver's record opens read only (details, documents, timesheets) with Reinstate. Their
  // ID numbers come through the same database door as everyone's, asked for this one record.
  const leaver = s0.status === 'leaver';
  const [privOne, setPrivOne] = useState(null);
  useEffect(() => {
    if (!leaver) return undefined;
    let live = true;
    loadPrivateDetails([s0.id]).then(r => { if (live) setPrivOne(r); }).catch(() => {});
    return () => { live = false; };
  }, [s0.id, leaver]);
  const s = leaver && privOne?.byId?.[s0.id] ? { ...s0, ...privOne.byId[s0.id] } : s0;
  const privateOk = leaver ? !!(privOne && privOne.loaded !== false && !privOne.hidden) : privateOk0;
  const role = roles[s.role];
  const [data, setData] = useState({ docs: [], timesheets: [], onb: null, holidayHrs: 0, loading: true });
  const [inviteBusy, setInviteBusy] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      const [docs, ts, onbs, accrual] = await Promise.all([
        loadDocuments(ctx.locationId).catch(() => []),
        // 5.12.89: a leaver's own timesheets are read by person (the site wide read may not reach back to them).
        leaver ? loadTimesheetsFor(s.id, 40).catch(() => [])
          : loadTimesheets(ctx.locationId, (() => { const d = new Date(); d.setDate(d.getDate() - 104 * 7); return d.toISOString().slice(0, 10); })(), new Date().toISOString().slice(0, 10)).catch(() => []),
        loadOnboarding(ctx.locationId).catch(() => []),
        loadAccrual(ctx.locationId).catch(() => []),
      ]);
      if (!live) return;
      const bal = accrualBalances(accrual || []);
      setData({
        docs: (docs || []).filter(d => d.staffId === s.id),
        timesheets: (ts || []).filter(t => t.staffId === s.id).slice(0, leaver ? 40 : 6),
        // v5.6.9 — heal before judging. The RAW row's status/steps were stamped
        // before the evidence existed (POS access granted, bank added from the
        // staff app…), so this badge said "In progress" on a finished case —
        // the same bug the Onboarding screen and rota gate had (v5.6.1), on a
        // third surface. normalizeCase derives from meta + the staff record.
        onb: (() => { const raw = (onbs || []).find(o => o.staffId === s.id); return raw ? normalizeCase(raw, s) : null; })(),
        holidayHrs: bal[s.id] || 0,
        loading: false,
      });
    })();
    return () => { live = false; };
  }, [s.id, ctx.locationId]);

  const baseRate = role ? (role.rate != null ? rateText(role.rate) : (role.salary ? salaryText(role.salary) : '—')) : '—';
  const payRate = s.rateOverride != null && s.rateOverride !== '' ? `${rateText(s.rateOverride)} (override)` : baseRate;
  const pack = activeRegionPack();
  const fields = [
    ['Position', role?.lbl || s.role || '—'], ['Pay rate', payRate],
    ['Contract', contractWord(s.contractType) || '—'], ['Status', leaver ? `${activeWord('Leaver')}${s.leaverDate ? `, left ${dayWords(s.leaverDate)}` : ''}${leaverWhyWords(s.leaverType, s.leaverReason) ? ` (${leaverWhyWords(s.leaverType, s.leaverReason)})` : ''}` : (s.status || 'active')],
    ['Mobile', s.mobile || '—'], ['Email', s.email || '—'],
    // 5.12.57: a US site reads its dates month first (11/03/2026); a UK one reads them as before
    ['Date of birth', (pack.country === 'US' ? dateNumeric(s.dob) : s.dob) || '—'], ['Start date', (pack.country === 'US' ? dateNumeric(s.startDate) : s.startDate) || '—'],
    // 5.12.89 (HR feedback, 23 Nov 2026): an address with no postcode is flagged (payroll needs it).
    ['Address', !s.address ? '—' : addressIncomplete(s.address, pack.country)
      ? <>{s.address}<div style={{ fontSize:15, fontWeight: 700, color: 'var(--amber)', marginTop: 3 }}>Address incomplete: no {activeWord('postcode')}.{leaver ? '' : ' Edit details to add it, or ask them to add it in the staff app.'}</div></>
      : s.address],
    ['Emergency contact', s.emergencyContact ? `${s.emergencyContact.name || '—'}${s.emergencyContact.phone ? ` · ${s.emergencyContact.phone}` : ''}${s.emergencyContact.relationship ? ` (${s.emergencyContact.relationship})` : ''}` : '—'],
    // v5.11.101: the payroll fields follow the venue (UK: NI number; US: SSN last 4 and the payroll id).
    // 5.12.57: hidden unless this login may see ID numbers (owner, admin, Can see payroll details).
    ...(pack.payrollFields.includes('niNumber') ? [['NI number', privateOk ? (s.niNumber || '—') : HIDDEN_WORDS]] : []),
    ...(pack.payrollFields.includes('ssnLast4') ? [['SSN (last 4)', privateOk ? (s.ssnLast4 ? `***-**-${s.ssnLast4}` : '—') : HIDDEN_WORDS], ['Payroll employee ID', s.payrollEmployeeId || '—']] : []),
  ];

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 600, maxHeight: '88vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <span style={{ width: 44, height: 44, borderRadius: '50%', background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, fontWeight: 800, color: 'var(--t2)' }}>{initials(s.name)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{s.name}</div>
            <div style={{ marginTop: 2 }}><RoleChip role={s.role} roles={roles} /></div>
          </div>
          {leaver ? <Badge tone="grey">{activeWord('Leaver')}</Badge> : s.posUserId ? <Badge tone="green">POS user ✓</Badge> : <button className="btn btn-ghost btn-xs" onClick={() => onSetPos?.(s)}>Set as POS user</button>}
        </div>
        {leaver && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)', marginBottom: 16, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200, fontSize:16, color: 'var(--t2)', lineHeight: 1.5 }}>
              <b>{s.name} has left{s.leaverDate ? ` (${dayWords(s.leaverDate)})` : ''}.</b> This record is read only. Reinstate them to bring it back as it was.
            </div>
            <button className="btn btn-acc btn-sm" disabled={reinstating} onClick={() => onReinstate?.(s)}>{reinstating ? 'Reinstating…' : 'Reinstate'}</button>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 18px', marginBottom: 18 }}>
          {fields.map(([k, v]) => (
            <div key={k}><div style={labelStyle}>{k}</div><div style={{ fontSize:16, color: 'var(--t1)', marginTop: 2 }}>{v}</div></div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 18 }}>
          <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
            <div style={labelStyle}>{holidayWord(pack)} accrued</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 800, marginTop: 4 }}>{Number(data.holidayHrs).toFixed(1)}h</div>
          </div>
          <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
            <div style={labelStyle}>Onboarding</div>
            <div style={{ fontSize:16, marginTop: 6 }}>{data.onb ? (data.onb.status === 'complete' ? <Badge tone="green">Complete</Badge> : <Badge tone="amber">In progress</Badge>) : <span style={{ color: 'var(--t4)' }}>Not started</span>}</div>
          </div>
        </div>

        {leaver ? null : pack.bankDetails ? <>
          <SectionTitle>Bank details (for payroll)</SectionTitle>
          <BankPanel s={s} ctx={ctx} showToast={showToast} onPatch={onPatch} />
        </> : <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 16 }}>Bank details are held by your payroll provider for a US venue, so they are not kept here.</div>}

        {!leaver && <>
        <SectionTitle>Contract</SectionTitle>
        <ContractPanel s={s} role={role} onb={data.onb} loading={data.loading} ctx={ctx} showToast={showToast}
          onCase={(c) => setData(d => ({ ...d, onb: c }))} />

        <SectionTitle>Staff app</SectionTitle>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
          <span style={{ fontSize:16, color: 'var(--t3)' }}>
            {s.email ? 'Email them a link to create (or reset) their staff app login.' : 'Add an email address to invite them to the staff app.'}
          </span>
          <button className="btn btn-ghost btn-sm" disabled={!s.email || inviteBusy}
            onClick={async () => {
              setInviteBusy(true);
              try { await sendPortalInvite(s.id); showToast(`Staff app invite emailed to ${s.email}`, 'success'); }
              catch (e) { showToast(e.message || 'Could not send the invite', 'error'); }
              finally { setInviteBusy(false); }
            }}>
            <Icon name="status" size={13} /> {inviteBusy ? 'Sending…' : 'Send app invite'}
          </button>
        </div>

        <SectionTitle>Sites</SectionTitle>
        <SitesPanel s={s} ctx={ctx} roles={roles} showToast={showToast} onChanged={onPeopleChanged} />
        </>}

        <SectionTitle>Documents</SectionTitle>
        {data.loading ? <Muted>Loading…</Muted> : data.docs.length === 0 ? <Muted>No documents on file.</Muted> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 16 }}>
            <tbody>
              {[...data.docs]
                .sort((a, b) => GROUP_ORDER.indexOf(DOC_GROUP[a.type] || 'other') - GROUP_ORDER.indexOf(DOC_GROUP[b.type] || 'other') || String(a.type).localeCompare(String(b.type)))
                .map((d, i, arr) => { const [lbl, tone] = docStat(d);
                const grp = DOC_GROUP[d.type] || 'other';
                const prevGrp = i > 0 ? (DOC_GROUP[arr[i - 1].type] || 'other') : null;
                return (
                <Fragment key={d.id}>
                {grp !== prevGrp && (
                  <tr><td colSpan={4} style={{ padding: '8px 8px 3px', fontSize:15, fontWeight: 700, color: 'var(--t4)' }}>{GROUP_LABEL[grp]}</td></tr>
                )}
                <tr>
                  <td style={{ ...td, padding: '7px 8px' }}>{DOC_LABEL[d.type] || d.type}</td>
                  <td style={{ ...td, padding: '7px 8px' }}><Badge tone={tone}>{lbl}</Badge></td>
                  <td style={{ ...td, padding: '7px 8px', fontFamily: 'var(--font-mono)', color: 'var(--t3)', fontSize:15 }}>{(activeRegionPack().country === 'US' ? dateNumeric(d.expiry) : d.expiry) || '—'}</td>
                  <td style={{ ...td, padding: '7px 8px', textAlign: 'right' }}><DetailDocView path={d.fileUrl} /></td>
                </tr>
                </Fragment>
              ); })}
            </tbody>
          </table>
        )}

        <SectionTitle>{leaver ? 'Timesheets' : 'Recent timesheets'}</SectionTitle>
        {data.loading ? <Muted>Loading…</Muted> : data.timesheets.length === 0 ? <Muted>{leaver ? 'No timesheets on record.' : 'No timesheets yet. They appear once this person clocks in.'}</Muted> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 8 }}>
            <thead><tr><th style={th}>Date</th><th style={{ ...th, textAlign: 'right' }}>Hours</th><th style={th}>Status</th><th style={{ ...th, textAlign: 'right' }}>Pay</th></tr></thead>
            <tbody>
              {data.timesheets.map(t => (
                <tr key={t.id}>
                  <td style={{ ...td, padding: '7px 8px', fontFamily: 'var(--font-mono)', fontSize:15 }}>{t.clockIn ? localeDateString(new Date(t.clockIn), { day: '2-digit', month: 'short' }) : '—'}</td>
                  <td style={{ ...td, padding: '7px 8px', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{Number(t.actualHours || 0).toFixed(2)}</td>
                  <td style={{ ...td, padding: '7px 8px' }}><Badge tone={t.status === 'approved' ? 'green' : 'grey'}>{t.status}</Badge></td>
                  <td style={{ ...td, padding: '7px 8px', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{t.payAmount != null ? money(t.payAmount, 2) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9, marginTop: 18 }}>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
          {leaver
            ? <button className="btn btn-acc" disabled={reinstating} onClick={() => onReinstate?.(s)}>{reinstating ? 'Reinstating…' : 'Reinstate'}</button>
            : <button className="btn btn-acc" onClick={() => onEdit?.(s)}><Icon name="edit" size={14} /> Edit details</button>}
        </div>
      </div>
    </div>
  );
}
// 5.12.36 (Peter, 2 Nov 2026: "one member of staff might work at 2 sites or 3 sites" and "a pos user
// shared between sites with the same pin, changed at one location changed at both"). One staff record
// per site stays (the site's position, rate, rota and timesheets); the records of one person are
// linked. Linked: their week counts across every site for US overtime, their PIN, card and own details
// are shared. Every change goes through a database door that checks access to every site.
function SitesPanel({ s, ctx, roles = {}, showToast, onChanged }) {
  const [state, setState] = useState({ loading: true, sites: [], records: [], rates: {} });
  const [tick, setTick] = useState(0);
  // 5.12.39 (Peter: "people might work across all sites"): tick any number of sites, each with its
  // own position and pay rate there.
  const [picked, setPicked] = useState({});        // { locationId: { role, rate } }
  const [siteRoles, setSiteRoles] = useState({});  // { locationId: [role] }
  const [busy, setBusy] = useState('');
  const [confirmLink, setConfirmLink] = useState(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      const [sites, records] = await Promise.all([loadCompanySites(ctx.orgId), loadCompanyStaffRecords(ctx.orgId)]);
      // 5.12.59 (Peter's decision 2.5): the other sites' rates come through the door, one ask per site;
      // a site this login may not see reads Hidden.
      const otherLocs = [...new Set((records || []).filter((r) => r && s.personId && r.person_id === s.personId && r.id !== s.id).map((r) => r.location_id).filter(Boolean))];
      const answers = await Promise.all(otherLocs.map((loc) => loadSiteRates(loc)));
      const rates = Object.fromEntries(otherLocs.map((loc, i) => [loc, answers[i]]));
      if (live) setState({ loading: false, sites, records, rates });
    })();
    return () => { live = false; };
  }, [ctx.orgId, s.id, tick]);
  // Each ticked site's own positions (read only; never seeds defaults at another site).
  const pickedKey = Object.keys(picked).sort().join(',');
  useEffect(() => {
    let live = true;
    const need = Object.keys(picked).filter(id => !siteRoles[id]);
    if (!need.length) return undefined;
    Promise.all(need.map(id => loadSiteRoles(id).then(list => [id, list]))).then(rows => {
      if (!live) return;
      setSiteRoles(prev => ({ ...prev, ...Object.fromEntries(rows) }));
      setPicked(prev => {
        const next = { ...prev };
        for (const [id, list] of rows) if (next[id] && !next[id].role) next[id] = { ...next[id], role: list.some(r => r.key === s.role) ? s.role : (list[0]?.key || s.role || '') };
        return next;
      });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey, s.role]);

  const names = useMemo(() => Object.fromEntries(state.sites.map(x => [x.id, x.name])), [state.sites]);
  const me = useMemo(() => {
    const row = state.records.find(r => r.id === s.id);
    return { id: s.id, name: s.name, email: s.email, mobile: s.mobile, personId: row?.person_id ?? s.personId ?? null, locationId: ctx.locationId };
  }, [state.records, s, ctx.locationId]);
  const linked = otherSites(me, state.records, names, state.rates);
  const candidates = linkCandidates(me, state.records, names);
  const canAdd = sitesToAdd(me, state.records, state.sites);
  const roleName = (key, loc) => roles[key]?.lbl || (siteRoles[loc] || []).find(r => r.key === key)?.lbl || key || 'No position';
  const togglePick = (id) => setPicked(p => { const n = { ...p }; if (n[id]) delete n[id]; else n[id] = { role: '', rate: '' }; return n; });
  const pickedIds = Object.keys(picked);

  const run = async (label, fn, done) => {
    setBusy(label);
    try { await fn(); if (done) showToast?.(done, 'success'); setTick(t => t + 1); setPicked({}); onChanged?.(); }
    catch (e) { showToast?.(linkErrorWords(e), 'error'); }
    finally { setBusy(''); setConfirmLink(null); setConfirmUnlink(false); }
  };

  if (state.loading) return <Muted>Loading…</Muted>;
  if (state.sites.length < 2) return <Muted>This company has one site.</Muted>;
  const box = { padding: '10px 12px', borderRadius: 10, background: 'var(--inset)', border: '1px solid var(--inset-border)', marginBottom: 8 };
  return (
    <div style={{ marginBottom: 16 }}>
      {linked.length > 0 ? (
        <div style={box}>
          <div style={{ fontSize:16, color: 'var(--t2)', marginBottom: 6 }}>
            {/* 5.12.57: the 40 hour overtime week is a US rule: a UK site does not mention it. */}
            <b>Also works at</b>. {activeRegionPack().country === 'US' ? 'Their hours at every site count toward one 40 hour week for overtime. ' : ''}Their PIN, card and own details are the same everywhere.
          </div>
          {linked.map(l => (
            <div key={l.staffId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize:16, padding: '3px 0' }}>
              <b>{l.site}</b><span style={{ color: 'var(--t3)' }}>{roleName(l.role, l.locationId)}{l.rateHidden ? ' · rate hidden' : l.rate != null ? ` · ${rateText(l.rate)}` : ''}</span>
              {l.leaver && <Badge tone="grey">{activeWord('Leaver')}</Badge>}
            </div>
          ))}
          {/* 5.12.55: holiday and PTO are earned at every site and taken at the primary location. */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize:16, marginTop: 8 }}>
            <span style={{ color: 'var(--t2)' }}><b>Primary location</b> for {activeUsWords() ? 'PTO' : 'holiday and PTO'}:</span>
            <select className="input" style={{ padding: '4px 8px', fontSize:16 }} disabled={!!busy}
              value={s.primaryVenueId || ctx.locationId}
              onChange={e => run('primary', () => setPrimaryLocation(s.id, e.target.value), 'Primary location saved')}>
              {[{ locationId: ctx.locationId, site: ctx.locName }, ...linked.filter(l => !l.leaver)].map(o => <option key={o.locationId} value={o.locationId}>{o.site}</option>)}
            </select>
            <span style={{ color: 'var(--t4)', fontSize:15 }}>Earned at every site into one balance; time off is taken and paid here.</span>
          </div>
          <div style={{ marginTop: 8 }}>
            {!confirmUnlink
              ? <button className="btn btn-ghost btn-xs" disabled={!!busy} onClick={() => setConfirmUnlink(true)}>Unlink from other sites</button>
              : <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize:15 }}>
                  <span style={{ color: 'var(--t3)' }}>Their hours here will count on their own and their PIN stops sharing.</span>
                  <button className="btn btn-ghost btn-xs" onClick={() => setConfirmUnlink(false)}>Keep</button>
                  <button className="btn btn-acc btn-xs" disabled={!!busy} onClick={() => run('unlink', () => unlinkStaffRecord(s.id), `${s.name} is now at ${ctx.locName} only`)}>{busy === 'unlink' ? 'Unlinking…' : 'Unlink'}</button>
                </span>}
          </div>
        </div>
      ) : <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 8 }}>Works at {ctx.locName} only.</div>}

      {candidates.map(c => (
        <div key={c.staffId} style={{ ...box, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize:16 }}>Looks like the same person at <b>{c.site}</b>: {c.name} ({c.why})</span>
          <span style={{ flex: 1 }} />
          {confirmLink !== c.staffId
            ? <button className="btn btn-ghost btn-xs" disabled={!!busy} onClick={() => setConfirmLink(c.staffId)}>Link</button>
            : <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize:15 }}>
                <span style={{ color: 'var(--t3)' }}>Their details and POS PIN at {c.site} become this record's.</span>
                <button className="btn btn-ghost btn-xs" onClick={() => setConfirmLink(null)}>Cancel</button>
                <button className="btn btn-acc btn-xs" disabled={!!busy} onClick={() => run('link', () => linkStaffRecords(s.id, c.staffId), `${s.name} linked with ${c.site}`)}>{busy === 'link' ? 'Linking…' : 'Link them'}</button>
              </span>}
        </div>
      ))}

      {canAdd.length > 0 && (
        <div style={box}>
          <div style={{ fontSize:16, color: 'var(--t2)', marginBottom: 8 }}><b>Also works at</b>: check every site that applies, with their position and pay rate there.</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: pickedIds.length ? 10 : 0 }}>
            {canAdd.map(x => {
              const on = !!picked[x.id];
              return (
                <button key={x.id} className="btn btn-ghost btn-xs" onClick={() => togglePick(x.id)}
                  style={{ border: `1.5px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, color: on ? 'var(--acc)' : 'var(--t2)' }}>{on ? '✓ ' : ''}{x.name}</button>
              );
            })}
            {canAdd.length > 1 && (
              <button className="btn btn-ghost btn-xs" onClick={() => setPicked(pickedIds.length === canAdd.length ? {} : Object.fromEntries(canAdd.map(x => [x.id, picked[x.id] || { role: '', rate: '' }])))}>
                {pickedIds.length === canAdd.length ? 'Clear' : 'Select all'}
              </button>
            )}
          </div>
          {pickedIds.length > 0 && (
            <>
              {canAdd.filter(x => picked[x.id]).map(x => (
                <div key={x.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
                  <b style={{ fontSize:16, minWidth: 110 }}>{x.name}</b>
                  <select value={picked[x.id].role} onChange={e => setPicked(p => ({ ...p, [x.id]: { ...p[x.id], role: e.target.value } }))}
                    style={{ ...inputStyle, width: 'auto', minWidth: 130, height: 36, padding: '6px 10px' }} aria-label={`Position at ${x.name}`}>
                    {(siteRoles[x.id] || []).length === 0 && <option value={s.role || ''}>{roleName(s.role)}</option>}
                    {(siteRoles[x.id] || []).map(r => <option key={r.key} value={r.key}>{r.lbl}</option>)}
                  </select>
                  <input inputMode="decimal" placeholder="Position rate" value={picked[x.id].rate}
                    onChange={e => { const v = e.target.value.replace(/[^\d.]/g, ''); setPicked(p => ({ ...p, [x.id]: { ...p[x.id], rate: v } })); }}
                    style={{ ...inputStyle, width: 120, height: 36, padding: '6px 10px' }} aria-label={`Pay rate at ${x.name}`} />
                </div>
              ))}
              <button className="btn btn-acc btn-sm" disabled={!!busy} style={{ marginTop: 4 }}
                onClick={() => run('add', async () => {
                  // One site at a time: each press of the database door checks access to every site so far.
                  const done = [];
                  for (const id of pickedIds) {
                    try { await addStaffSite(s.id, id, picked[id].role || s.role || null, picked[id].rate); done.push(names[id] || 'a site'); }
                    catch (e) { if (done.length) showToast?.(`Added at ${done.join(', ')}.`, 'success'); throw e; }
                  }
                  showToast?.(`${s.name} now also works at ${done.join(', ')}${s.posUserId ? ', with the same PIN' : ''}`, 'success');
                }, null)}>
                {busy === 'add' ? 'Adding…' : pickedIds.length > 1 ? `Add ${pickedIds.length} sites` : 'Add site'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SectionTitle({ children }) { return <div className="mono" style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', margin: '4px 0 8px' }}>{children}</div>; }
function Muted({ children }) { return <div style={{ fontSize:16, color: 'var(--t3)', padding: '6px 0 14px' }}>{children}</div>; }

// Payroll bank details — full sort code + account number, editable in place.
// Older records may only hold the masked copy (full storage landed later);
// re-entering once upgrades them.
function BankPanel({ s, ctx, showToast, onPatch }) {
  const [editing, setEditing] = useState(false);
  const [sort, setSort] = useState('');
  const [acct, setAcct] = useState('');
  const [acctName, setAcctName] = useState('');   // v5.5.973 account holder name
  const [busy, setBusy] = useState(false);
  // Default the holder name to the staff member's own name — right most of the
  // time, and the manager only edits it for joint / parent accounts.
  const open = () => { setSort(s.bankSortCode || ''); setAcct(s.bankAccount || ''); setAcctName(s.bankAccountName || s.name || ''); setEditing(true); };
  const save = async () => {
    setBusy(true);
    try {
      const { masked, sort: savedSort, account, accountName } = await saveStaffBank(s.id, sort, acct, acctName);
      onPatch?.({ bankSortCode: savedSort, bankAccount: account, bankMasked: masked, bankAccountName: accountName });
      setEditing(false);
      showToast?.('Bank details saved', 'success');
    } catch (e) { showToast?.(e.message || 'Could not save', 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)', marginBottom: 16 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        {s.bankAccountName && (s.bankAccount || s.bankMasked) && (
          <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)', marginBottom: 2 }}>{s.bankAccountName}</div>
        )}
        {s.bankAccount ? (
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700 }}>{s.bankSortCode || '——'}&ensp;{s.bankAccount}</div>
        ) : s.bankMasked ? (
          <>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700 }}>{s.bankSortCode || '——'}&ensp;{s.bankMasked}</div>
            <div style={{ fontSize:15, color: 'var(--amber)', marginTop: 2 }}>Only a masked copy is on file — re-enter the account number once to store it in full for payroll.</div>
          </>
        ) : (
          <div style={{ fontSize:16, color: 'var(--t4)' }}>Not captured yet.</div>
        )}
      </div>
      <button className="btn btn-ghost btn-xs" onClick={open}>{s.bankMasked || s.bankAccount ? 'Edit' : 'Enter'}</button>
      {editing && (
        <div className="modal-back" onClick={e => e.target === e.currentTarget && setEditing(false)}>
          <div className="modal-box" style={{ maxWidth: 400 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Bank details — {s.name}</div>
            <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>For payroll. Stored in full on the staff record (org-fenced) so you can pay them via BACS.</div>
            <div style={{ marginBottom: 12 }}><label style={labelStyle}>Account name</label><input style={inputStyle} value={acctName} onChange={e => setAcctName(e.target.value)} placeholder="Name on the bank account" />
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>As it appears at the bank — checked against the payee warning when paying manually. May differ from their own name (joint or parent account).</div>
            </div>
            <div style={{ marginBottom: 12 }}><label style={labelStyle}>{activeWord('Sort code')}</label><input style={inputStyle} value={sort} onChange={e => setSort(e.target.value)} placeholder="00-00-00" inputMode="numeric" /></div>
            <div style={{ marginBottom: 18 }}><label style={labelStyle}>Account number</label><input style={inputStyle} value={acct} onChange={e => setAcct(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="12345678" inputMode="numeric" /></div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
              <button className="btn btn-acc" disabled={busy || acct.replace(/\D/g, '').length < 4} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Contract management from the profile — view status, copy/email the sign
// link, and (re)generate from a template after onboarding. Contracts live on
// the person's wf_onboarding case (one case per person; created on demand) so
// the same /sign/<token> flow covers first issue and later changes.
function ContractPanel({ s, role, onb, loading, ctx, showToast, onCase }) {
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const meta = onb?.meta || {};
  const signUrl = meta.signToken ? `${window.location.origin}/sign/${meta.signToken}` : null;
  const hasContract = !!(meta.contractHtml || meta.contractPath);

  const saveCase = async (next) => {
    const steps = next.steps || [];
    next.status = steps.length && steps.every(x => x.status === 'complete') ? 'complete' : 'inProgress';
    const saved = await saveOnboarding(next, ctx.locationId, ctx.orgId);
    onCase?.(saved);
    return saved;
  };

  // (Re)generate: new contract text, signature cleared — it needs signing again.
  const generate = async (merged) => {
    const base = onb || { staffId: s.id, roleKey: s.role, steps: freshSteps(), status: 'inProgress', meta: {} };
    const token = base.meta?.signToken || genToken();
    const next = {
      ...base,
      meta: { ...(base.meta || {}), contractHtml: toHtml(merged), contractPath: null, signToken: token, signature: null, contractSentAt: null },
      steps: (base.steps || freshSteps()).map(x => x.key === 'contract' ? { ...x, status: 'sent', completedAt: null } : x),
    };
    await saveCase(next);
    showToast?.(meta.signature ? 'New contract generated — the previous signature no longer applies; send it for re-signing' : 'Contract generated — sign now, or email the link', 'success');
    setPick(false);
  };

  const emailLink = async () => {
    if (!s.email) { showToast?.('Add an email for this person first (Edit details)', 'error'); return; }
    setBusy(true);
    try {
      await sendEmail(s.email, `Sign your contract — ${ctx.locName}`, signEmailHtml(s.name, ctx.locName, signUrl), ctx.locationId);
      await saveCase({ ...onb, meta: { ...meta, contractSentAt: new Date().toISOString() } });
      showToast?.(`Sign link emailed to ${s.email}`, 'success');
    } catch (e) { showToast?.('Email failed: ' + (e.message || 'error'), 'error'); }
    finally { setBusy(false); }
  };

  const copyLink = async () => { try { await navigator.clipboard.writeText(signUrl); showToast?.('Sign link copied', 'success'); } catch { showToast?.(signUrl || '', 'info'); } };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 12, background: 'var(--inset)', border: '1px solid var(--inset-border)', marginBottom: 16, flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 160 }}>
        {loading ? <span style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</span>
          : meta.signature ? (<>
            <Badge tone="green">Signed</Badge>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>By {meta.signature.name} · {localeDateString(new Date(meta.signature.signedAt))}</div>
          </>)
            : hasContract ? (<>
              <Badge tone="amber">Awaiting signature</Badge>
              {meta.contractSentAt && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>Link emailed {localeDateString(new Date(meta.contractSentAt))}</div>}
            </>)
              : <span style={{ fontSize:16, color: 'var(--t4)' }}>No contract issued yet.</span>}
      </div>
      {!loading && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {hasContract && signUrl && (<>
            <button className="btn btn-ghost btn-xs" onClick={() => window.open(signUrl, '_blank', 'noopener')}>{meta.signature ? 'View' : 'Sign now'}</button>
            {!meta.signature && <button className="btn btn-ghost btn-xs" disabled={busy} onClick={emailLink}>{meta.contractSentAt ? 'Re-email' : 'Email link'}</button>}
            <button className="btn btn-ghost btn-xs" onClick={copyLink}>Copy link</button>
          </>)}
          <button className="btn btn-acc btn-xs" disabled={busy} onClick={() => setPick(true)}>{hasContract ? 'Regenerate' : 'Generate contract'}</button>
        </div>
      )}
      {pick && <PickTemplateModal kind="contract" member={s} role={role} ctx={ctx} title={hasContract ? `New contract for ${s.name}` : 'Generate contract'} cta={hasContract ? 'Replace contract' : 'Generate'} onClose={() => setPick(false)}
        onConfirm={async (m) => { try { await generate(m); } catch (e) { showToast?.('Could not generate: ' + (e.message || 'error'), 'error'); } }} />}
    </div>
  );
}

// 5.12.354 (Peter, 31 Dec 2026): why someone is leaving, asked when they are archived. The type must be
// picked; the reason may be left as Not given. With the BambooHR link connected the lists are the
// company's own BambooHR ones, so the link can send them; otherwise ServOS's built in words.
function LeaverWhyModal({ person, locationId, onCancel, onDone }) {
  const [opts, setOpts] = useState(null);
  const [type, setType] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    let off = false;
    const country = activeRegionPack().country;
    // BambooHR slow or down: after 5 seconds the built in lists, so archiving is never held up.
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); });
    const ask = supabase && locationId ? Promise.race([bambooLeaverOptions(locationId).catch(() => null), late]) : Promise.resolve(null);
    ask.then(r => { clearTimeout(timer); if (!off) setOpts(leaverChoices(r, country)); });
    return () => { off = true; clearTimeout(timer); };
  }, [locationId]);
  const first = String(person?.name || '').trim().split(/\s+/)[0] || '';
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onCancel()}>
      <div className="modal-box" style={{ maxWidth: 440 }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>Why is {first || 'this person'} leaving?</div>
        <div style={{ fontSize: 16, color: 'var(--t3)', marginBottom: 16 }}>
          {opts?.source === 'bamboohr' ? 'These are your BambooHR lists. The type and reason go to BambooHR with their last day.' : 'Kept on their record.'}
        </div>
        {!opts ? <div style={{ fontSize: 16, color: 'var(--t3)', padding: '8px 0 16px' }}>Loading…</div> : (<>
          <div style={{ marginBottom: 12 }}>
            <label style={labelStyle}>Type</label>
            <select style={inputStyle} value={type} onChange={e => setType(e.target.value)} aria-label="Leaving type">
              <option value="">Pick one</option>
              {opts.types.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={labelStyle}>Reason</label>
            <select style={inputStyle} value={reason} onChange={e => setReason(e.target.value)} aria-label="Leaving reason">
              <option value="">Not given</option>
              {opts.reasons.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        </>)}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9 }}>
          <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button className="btn btn-acc" disabled={!opts || !type} onClick={() => onDone({ type, reason: reason || null })}>{first ? `Archive ${first}` : 'Archive'}</button>
        </div>
      </div>
    </div>
  );
}

function PosUserModal({ staff, roles = {}, taken = [], onClose, onSave }) {
  const [pin, setPin] = useState('');
  // 5.12.91 (HR feedback batch 2, 24 Nov 2026): Generate picks a PIN nobody at the site has and that
  // is not an easy guess, and the PIN can be texted to the mobile on their record (never emailed).
  const hasMobile = !!String(staff.mobile || '').trim();
  const [sendText, setSendText] = useState(hasMobile);
  const clash = /^\d{4}$/.test(pin) && taken.includes(pin);
  // 5.12.57: a US kitchen calls the role Dishwasher (UK: Kitchen Porter, as before); the default is
  // the person's own position at this site when it is a till role, never a sample position.
  const POS_ROLES = ['Manager', 'Supervisor', 'Bartender', 'Server', 'Host', 'Chef', activeRegionPack().country === 'US' ? 'Dishwasher' : 'Kitchen Porter'];
  const [role, setRole] = useState(() => { const lbl = roles[staff.role]?.lbl; return lbl && POS_ROLES.includes(lbl) ? lbl : 'Server'; });
  const valid = /^\d{4}$/.test(pin) && !clash;
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 400 }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>Set {staff.name} as a POS user</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>Creates a POS login on the Team page. They'll use this 4-digit PIN to clock in and operate the POS.</div>
        <div style={{ marginBottom: 12 }}><label style={labelStyle}>POS role</label><select style={inputStyle} value={role} onChange={e => setRole(e.target.value)}>{POS_ROLES.map(r => <option key={r} value={r}>{r}</option>)}</select></div>
        <div style={{ marginBottom: 12 }}>
          <label style={labelStyle}>4-digit PIN</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input style={{ ...inputStyle, letterSpacing: 6, fontFamily: 'var(--font-mono)', fontSize: 18, ...(clash ? { borderColor: 'var(--red)' } : {}) }} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="0000" inputMode="numeric" />
            <button type="button" className="btn btn-ghost" style={{ flexShrink: 0 }} onClick={() => setPin(generatePin(taken))} title="Pick a PIN nobody else at this site has"><Icon name="sparkle" size={14} /> Generate</button>
          </div>
          {clash && <div style={{ fontSize:15, color: 'var(--red)', marginTop: 5 }}>Someone at this site already has that PIN. Pick another or press Generate.</div>}
        </div>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, marginBottom: 16, fontSize:16, color: hasMobile ? 'var(--t2)' : 'var(--t4)', lineHeight: 1.45, cursor: hasMobile ? 'pointer' : 'default' }}>
          <input type="checkbox" checked={sendText && hasMobile} disabled={!hasMobile} onChange={e => setSendText(e.target.checked)} style={{ marginTop: 2 }} />
          <span>{hasMobile ? <>Text the PIN to {staff.name.split(' ')[0]} on <b className="mono">{staff.mobile}</b></> : 'No mobile on their staff record, so the PIN cannot be texted. Tell them yourself.'}</span>
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" disabled={!valid} onClick={() => onSave({ pin, role, sendText: sendText && hasMobile })}>Create POS user</button>
        </div>
      </div>
    </div>
  );
}

// Rota, Pay, Timesheets, Tronc, Leave, Onboarding, Compliance, Announcements and
// Settings now live as their own components under ./workforce/ (imported above),
// each wired to the wf_* tables + server-side compute.
