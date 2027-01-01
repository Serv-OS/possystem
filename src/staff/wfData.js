// src/staff/wfData.js
//
// Workforce data-access layer — the real persistence for the Workforce module.
// Reads/writes the location-fenced wf_* tables on the Ops DB (see
// supabase/migrations/20260608_workforce.sql). Everything is scoped to the
// Back Office's selected location; there is no per-module venue switcher.
//
// Tenant fence: wf_staff is ORG-scoped under RLS; everything else is
// LOCATION-scoped. Writes always stamp location_id + org_id, where org_id is
// resolved from the locations table so the (location_id, org_id) pair satisfies
// the composite FK. Pay-critical maths (tronc / pay / accrual) is computed
// SERVER-SIDE via the workforce-compute edge function — never trust the client.
//
// Mock/local-dev (isMock, no Supabase) falls back to localStorage per table so
// every flow is testable without a backend. Production always hits Supabase.

import { cleanReason, missingReasonColumn } from './timesheetHistory.js';
import { supabase, isMock } from '../lib/supabase';
import { aiRequestInit } from '../lib/aiRequest';
import { toE164 as regionToE164, venueMoney, activeCountry, docFilePrefix } from '../lib/regionPack';
import { getActiveCurrencyCode } from '../lib/currency';
import { localeDateString, zoneOr } from '../lib/venueDates';
import { reportSave } from '../lib/saveHealth';
import { ROLES as SEED_ROLES } from './seed';
import { templatesForVenue } from './docTemplates';
import { loadSiteRates } from './privateDetails';
import { officeRentFor, HALL_RENT_UNREAD } from '../lib/foodHall/officeRent';
import { pinMessage } from './pinRules';
import { personKey, payrollNumberPlan } from '../../supabase/functions/_shared/payrollEmployers.js';
import { activeText, activeWord } from '../lib/venueWords.js';
import { notTextedWords } from '../../supabase/functions/_shared/usTexts.js';
import { siteCurrency } from '../lib/locationTime';
import { fenceToSave } from '../../supabase/functions/_shared/venueDistance.js';

const orgCache = {};

/** Report a write's outcome to saveHealth (red Back Office banner + best-effort
 *  session refresh) and THROW on failure so the caller can revert. Writers that
 *  only console.warn'd let the UI claim "Saved" while the row never landed —
 *  the v5.5.951 vanishing-categories class of bug. */
function checkWrite(entity, error) {
  reportSave(entity, error || null);
  if (error) throw new Error(error.message || String(error));
}

// ── localStorage mock layer ─────────────────────────────────────────────────
const lsKey = t => `rpos-wf-${t}`;
const lsGet = t => { try { return JSON.parse(localStorage.getItem(lsKey(t)) || '[]'); } catch { return []; } };
const lsSet = (t, a) => { try { localStorage.setItem(lsKey(t), JSON.stringify(a)); } catch { /* ignore */ } };
const newId = () => `wf-${Date.now()}-${Math.floor(Math.random() * 1e5)}`;
function lsUpsert(t, obj) {
  const a = lsGet(t);
  const id = obj.id && !String(obj.id).startsWith('tmp-') ? obj.id : newId();
  const o = { ...obj, id };
  const i = a.findIndex(x => x.id === id);
  if (i >= 0) a[i] = { ...a[i], ...o }; else a.push(o);
  lsSet(t, a);
  return o;
}
const lsDelete = (t, id) => lsSet(t, lsGet(t).filter(x => x.id !== id));

// ── shared helpers ──────────────────────────────────────────────────────────
async function authToken() {
  try { const { data } = await supabase.auth.getSession(); return data?.session?.access_token || null; }
  catch { return null; }
}

/** Resolve canonical org_id for a location (cached) so (location_id, org_id) is FK-valid. */
export async function resolveOrgForLocation(locationId, fallbackOrgId) {
  if (!locationId) return fallbackOrgId || null;
  if (orgCache[locationId]) return orgCache[locationId];
  if (isMock || !supabase) return fallbackOrgId || null;
  try {
    const { data } = await supabase.from('locations').select('org_id').eq('id', locationId).single();
    const org = data?.org_id || fallbackOrgId || null;
    if (org) orgCache[locationId] = org;
    return org;
  } catch { return fallbackOrgId || null; }
}

/** Invoke a Supabase edge function via the SDK (handles apikey + session auth)
 *  and surface the function's own {error} message rather than a generic one. */
async function invokeFn(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message || 'Request failed';
    try { const b = await error.context?.json?.(); if (b?.error) msg = b.error; } catch { /* keep generic */ }
    throw new Error(msg);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}

/** 5.12.221: payroll adjustments (workforce-compute adjust.*): owner, admin or manager of the site only.
 *  list answers { rows, closed, needsSql? }. */
export async function loadPayAdjustments(locationId, from, to) {
  if (isMock || !supabase) return { ok: true, rows: [], closed: false };
  return invokeFn('workforce-compute', { action: 'adjust.list', location_id: locationId, from, to });
}
export async function addPayAdjustment(locationId, adj) {
  return invokeFn('workforce-compute', { action: 'adjust.add', location_id: locationId, ...adj });
}
export async function deletePayAdjustment(locationId, id, reason) {
  return invokeFn('workforce-compute', { action: 'adjust.delete', location_id: locationId, id, reason });
}

/** Call the server-side compute edge function (tronc / pay / accrual / labour). */
export async function invokeCompute(action, payload = {}) {
  if (isMock || !supabase) return { ok: true, mock: true, action };
  return invokeFn('workforce-compute', { action, ...payload });
}

// ── Document storage (private bucket wf-documents; path = locationId/staffId/…) ──
const DOCS_BUCKET = 'wf-documents';
export async function uploadWfDocument(file, locationId, staffId, type) {
  if (isMock || !supabase || !locationId) return { path: null, name: file?.name || null };
  // 5.12.349: never an empty ending ("W4-123."), which the private file rule would not match.
  const ext = String(file.name).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'pdf';
  // 5.12.91: the file name prefix comes from the region pack, so a share code or visa check is stored
  // under a name the identity file rule (20261121a) already keeps private.
  const safeType = docFilePrefix(type);
  const path = `${locationId}/${staffId || 'general'}/${safeType}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw new Error(error.message);
  return { path, name: file.name };
}
/** 5.12.349: remove a picked file that will not be saved (best effort; a failure leaves it, never throws). */
export async function removeWfDocument(path) {
  if (isMock || !supabase || !path || /^https?:\/\//.test(path)) return;
  try { await supabase.storage.from(DOCS_BUCKET).remove([path]); } catch { /* left in place */ }
}
/** 5.12.350: the kept signed copy of an offer letter or contract, made now if it is not there yet
 *  (cases signed before copies were kept, or an offer a manager marked as accepted). Returns its path. */
export async function ensureSignedCopy(onboardingId, kind) {
  if (isMock || !supabase) return null;
  const data = await invokeFn('workforce-onboarding', { action: 'copy.save', onboarding_id: onboardingId, kind });
  if (!data?.ok) throw new Error(data?.error || 'Could not make the signed copy');
  return data.path;
}
/** Resolve a short-lived signed URL for a stored document path (or pass through a legacy full URL). */
export async function signedDocUrl(pathOrUrl, expiresIn = 120) {
  if (!pathOrUrl) return null;
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl; // legacy file_url
  if (isMock || !supabase) return null;
  const { data, error } = await supabase.storage.from(DOCS_BUCKET).createSignedUrl(pathOrUrl, expiresIn);
  if (error) { console.warn('[wf] signedDocUrl:', error.message); return null; }
  return data?.signedUrl || null;
}

/** Normalise a phone number to E.164 for send-sms (it refuses local numbers with a 400).
 *  v5.11.101: read with the VENUE's country (the region pack follows the venue's currency). It was
 *  UK only: a US local 801 555 1234 became +44801..., a number nobody has. A UK venue reads exactly
 *  as before: 07931129015 → +447931129015 · 00447… → +447… · +E.164 passes through.
 *  A US venue: 801 555 1234 / (801) 555-1234 → +18015551234. countryCode overrides ('44' | '1'). */
export function toE164(raw, countryCode) {
  return regionToE164(raw, countryCode);
}

/** Send one SMS via the send-sms edge function. Throws on failure; no-op in mock. */
export async function sendStaffSms(to, message, locationId, type = 'rota_notification', referenceId = null) {
  if (isMock || !supabase) return { ok: true, mock: true };
  // 5.12.311: read with the country of the site it is sent for, whatever another browser tab has open.
  const phone = toE164(to, siteCurrency(locationId) || undefined);
  if (!phone) return { ok: false, skipped: 'no-mobile' };
  const data = await invokeFn('send-sms', { to: phone, message, location_id: locationId, type, reference_id: referenceId });
  return { ok: true, ...(data || {}) };
}

/** 5.12.357: tell staff about their shifts through the server's one rule (manager-approve staff.notify):
 *  the staff app alert first, a text now when the shift is within 24 hours, else one text at 6pm.
 *  items: [{ staffId, message, shift: { date, start }, kind?: 'open', topic?, shiftId? }].
 *  Answers { told, pushed, texted, queued, failed, skipped, refused: [{ name, error }] (US staff not texted, and why), toldIds }. */
export async function notifyStaffShifts(locationId, items) {
  const list = (items || []).filter((i) => i && i.staffId && i.message && i.shift?.date);
  if (isMock || !supabase || !list.length) return { ok: true, told: 0, pushed: 0, texted: 0, queued: 0, failed: 0, skipped: 0, refused: [], toldIds: [], mock: isMock || !supabase };
  const out = { told: 0, pushed: 0, texted: 0, queued: 0, failed: 0, skipped: 0, refused: [], toldIds: [] };
  // 300 a call, the server's cap.
  for (let i = 0; i < list.length; i += 300) {
    const r = await invokeFn('manager-approve', {
      action: 'staff.notify', ops_location_id: locationId,
      items: list.slice(i, i + 300).map((x) => ({ staff_id: x.staffId, message: x.message, shift: { date: x.shift.date, start: x.shift.start || '00:00' }, kind: x.kind || null, topic: x.topic || null, shift_id: x.shiftId || null, ref: x.ref || null })),
    });
    for (const k of ['told', 'pushed', 'texted', 'queued', 'failed', 'skipped']) out[k] += Number(r?.[k]) || 0;
    out.refused.push(...(r?.refused || []));
    out.toldIds.push(...(r?.toldIds || []));
  }
  const byName = new Map(out.refused.filter((x) => x && x.name).map((x) => [x.name, x]));
  return { ok: true, ...out, refused: [...byName.values()], toldIds: [...new Set(out.toldIds)] };
}

/** Invite a staff member to the staff self-service app (?mode=staff).
 *  Server-side: stamps a one-use 7-day token on their record and emails the
 *  create-your-login link. The BO caller's JWT proves location access. */
export async function sendPortalInvite(staffId) {
  if (isMock || !supabase) return { ok: true, mock: true };
  return invokeFn('staff-portal', { action: 'invite', staff_id: staffId });
}

/** Offboard a leaver SERVER-side: marks the HR record, deactivates their POS
 *  PIN, revokes this venue's Back Office access (disabling the login entirely
 *  only when no venue remains), and kills any live app invite. Returns what
 *  was actually revoked so the screen can say so truthfully. */
export async function offboardStaff(staffId, why = {}) {
  if (isMock || !supabase) { lsDelete('staff', staffId); return { ok: true, mock: true }; }
  // 5.12.354: why they left (the type and reason picked in the archive dialog), kept on the record.
  return invokeFn('staff-portal', { action: 'offboard', staff_id: staffId, leaver_type: why.type || null, leaver_reason: why.reason || null });
}

/**
 * 5.12.220 (HR feedback, 5 Dec 2026): exit surveys (workforce-exit edge function; rules in
 * supabase/functions/_shared/exitSurvey.js). sendExitSurvey texts and emails a leaver the survey link;
 * auto: true is the call straight after archiving and does nothing when the site switched surveys off.
 * Answers { ok, via: ['email','text'], resent } or { ok, skipped: 'off' | 'no_contact' | 'answered' }.
 */
export async function sendExitSurvey(staffId, { auto = false } = {}) {
  if (isMock || !supabase) return { ok: true, mock: true, via: [] };
  return invokeFn('workforce-exit', { action: 'send', staff_id: staffId, auto });
}
/** The site's exit surveys: { canRead, surveys: [{ staffId, state, sentAt, completedAt, answers }], summary }. */
export async function loadExitSurveys(locationId) {
  if (isMock || !supabase || !locationId) return { ok: true, canRead: true, surveys: [], summary: null };
  return invokeFn('workforce-exit', { action: 'list', location_id: locationId });
}

/**
 * 5.12.89 (Peter, 23 Nov 2026): a leaver comes back. The mirror of offboardStaff, on the server: the
 * SAME record is made active again (its documents, timesheets and holiday ledger are theirs again)
 * and their own till user is switched back on unless somebody now uses that PIN. Back Office access
 * is not given back. Answers { till: 'restored' | 'pin_taken' | 'none' | 'failed' | 'unchanged' }.
 */
export async function reinstateStaff(staffId) {
  if (isMock || !supabase) { const a = lsGet('staff'); const i = a.findIndex(x => x.id === staffId); if (i >= 0) { a[i] = { ...a[i], status: 'active', leaverDate: null }; lsSet('staff', a); } return { ok: true, mock: true, till: 'none' }; }
  return invokeFn('staff-portal', { action: 'reinstate', staff_id: staffId });
}

/**
 * 5.12.91: the PINs active till users at a site hold, read from the database. The Back Office store
 * only has them after the Team page has been opened, so a check against the store alone let two
 * people end up on one PIN. Answers [{ id, name, pin }]; [] when it cannot be read (mock, no site).
 */
export async function loadTillPins(locationId) {
  if (isMock || !supabase || !locationId) return [];
  const { data, error } = await supabase.from('staff_members').select('id, name, pin, active').eq('location_id', locationId).eq('active', true);
  if (error) { console.warn('[wf] loadTillPins:', error.message); return []; }
  return (data || []).filter(m => m.pin).map(m => ({ id: m.id, name: m.name, pin: String(m.pin), active: true }));
}

/**
 * 5.12.91 (HR feedback batch 2, 24 Nov 2026): text someone their till PIN. By text only, never by
 * email: it goes to the mobile on their own Workforce record. Give `staff` ({ name, mobile,
 * locationId }) when the caller has the record, or `posUserId` to find the record the till user is
 * linked to. Answers { ok } or { ok: false, skipped: 'no-record' | 'no-mobile' }; throws if the text
 * itself fails.
 */
export async function textTillPin({ posUserId = null, staff = null, pin, name = '', venueName = '' } = {}) {
  if (isMock || !supabase) return { ok: true, mock: true };
  let rec = staff;
  if (!rec && posUserId) {
    // Exactly one live staff record must hold this till user. With two (records linked by hand long
    // ago) there is no telling whose mobile is right, so nothing is sent.
    const { data } = await supabase.from('wf_staff').select('name, mobile, location_id').eq('pos_user_id', posUserId).neq('status', 'leaver').limit(2);
    rec = data?.length === 1 ? { name: data[0].name, mobile: data[0].mobile, locationId: data[0].location_id } : null;
  }
  if (!rec) return { ok: false, skipped: 'no-record' };
  if (!String(rec.mobile || '').trim()) return { ok: false, skipped: 'no-mobile' };
  let venue = venueName;
  if (!venue && rec.locationId) {
    const { data: loc } = await supabase.from('locations').select('name').eq('id', rec.locationId).maybeSingle();
    venue = loc?.name || '';
  }
  return sendStaffSms(rec.mobile, pinMessage({ name: name || rec.name, pin, venueName: venue }), rec.locationId, 'custom');
}

/** Email a staff member that training has been assigned to them. */
export async function notifyTrainingAssigned(staffId, moduleName, due) {
  if (isMock || !supabase) return { ok: true, mock: true };
  return invokeFn('staff-portal', { action: 'notify_training', staff_id: staffId, module_name: moduleName, due });
}

/** Send a transactional email via the send-receipt edge function (generic html). */
export async function sendEmail(to, subject, html, locationId) {
  if (isMock || !supabase) return { ok: true, mock: true };
  if (!to) throw new Error('No email address on file for this person');
  const data = await invokeFn('send-receipt', { location_id: locationId, to, subject, html, text: html.replace(/<[^>]+>/g, ' ') });
  return { ok: true, ...(data || {}) };
}

/** Store bank details on the staff record — full sort code + account number
 *  (org-RLS-fenced, needed to actually pay staff) plus a masked copy for
 *  compact display. */
export async function saveStaffBank(staffId, sortCode, accountFull, accountName) {
  const digits = String(accountFull || '').replace(/\D/g, '');
  const masked = digits.length >= 4 ? `****${digits.slice(-4)}` : null;
  const sort = String(sortCode || '').replace(/[^0-9]/g, '').replace(/(\d{2})(\d{2})(\d{2})/, '$1-$2-$3') || null;
  // v5.5.973: account HOLDER name — checked against the bank's Confirmation of
  // Payee warning when paying manually, and often NOT the staff member's own
  // name (joint / parent accounts).
  const name = String(accountName || '').trim() || null;
  if (isMock || !supabase) { const a = lsGet('staff'); const i = a.findIndex(x => x.id === staffId); if (i >= 0) { a[i].bankMasked = masked; a[i].bankAccount = digits; a[i].bankSortCode = sort; a[i].bankAccountName = name; lsSet('staff', a); } return { masked, sort, account: digits, accountName: name }; }
  if (!staffId || !masked) throw new Error(activeText('Enter a valid [[sort code]] + account number'));
  // Full account is stored (org-RLS-fenced) so staff can actually be paid via BACS;
  // masked is kept for compact display.
  const { error } = await supabase.from('wf_staff').update({ bank_sort_code: sort, bank_account: digits, bank_account_masked: masked, bank_account_name: name }).eq('id', staffId);
  if (error) throw new Error(error.message);
  return { masked, sort, account: digits, accountName: name };
}

/** Call the Claude proxy (/api/ai). Returns the Anthropic Messages response.
 *  v5.11.104: the route checks who is asking; the call sends this session's token and the venue. */
export async function callAI(messages, mode = 'boh') {
  if (isMock) throw new Error('AI is only available on the live system');
  const res = await fetch('/api/ai', await aiRequestInit({ messages, mode }));
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'AI request failed');
  return j;
}

// ============================================================================
// STAFF (wf_staff — org-scoped PII; Workforce shows the current location's staff)
// ============================================================================
function mapStaff(r) {
  return {
    id: r.id, name: r.name, role: r.role_key, contractType: r.contract_type,
    mobile: r.mobile, email: r.email, dob: r.dob, startDate: r.start_date,
    status: r.status, posUserId: r.pos_user_id, sectionIds: r.section_ids || [], primaryVenueId: r.primary_venue_id || null,
    rateOverride: r.rate_override, contractedWeek: r.contracted_week,
    weeklyHoursTarget: r.weekly_hours_target != null ? Number(r.weekly_hours_target) : null,
    holidayEntitlementDays: r.holiday_entitlement_days != null ? Number(r.holiday_entitlement_days) : null,
    address: r.address || null, emergencyContact: r.emergency_contact || null,
    bankSortCode: r.bank_sort_code || null, bankAccount: r.bank_account || null, bankMasked: r.bank_account_masked || null,
    bankAccountName: r.bank_account_name || null,
    niNumber: r.ni_number || null,
    // v5.11.101: US payroll fields (region pack): the payroll provider's id and SSN last 4 only.
    payrollEmployeeId: r.payroll_employee_id || null, ssnLast4: r.ssn_last4 || null,
    // 5.12.36: one person, many sites. Records with the same personId are one person (20261111a).
    personId: r.person_id || null, locationId: r.location_id || null,
    // 5.12.56: head office staff (Workforce settings, Head office staff): salaried, no clock in, no rota.
    headOffice: r.head_office === true, salaryAnnual: r.salary_annual != null ? Number(r.salary_annual) : null,
    // The staff app: do they have a login yet, and is an invite still live? The
    // onboarding screen needs both to say "invite sent" or "send it again"
    // (21 Sep 2026: an invite only ever fired at the moment onboarding started,
    // so an email added afterwards meant nobody could ever send one).
    // The token HASH is never read here, and never leaves the server.
    portalUserId: r.portal_user_id || null,
    portalInviteExpires: r.portal_invite_expires || null,
    days: {},
  };
}
// 5.12.57: every staff column the Back Office reads, except the private ID numbers and bank details.
// 5.12.59: rate_override is read through the wf_staff_rates door (20261121a), never here.
const STAFF_COLS = 'id,name,role_key,contract_type,mobile,email,dob,start_date,status,pos_user_id,section_ids,contracted_week,weekly_hours_target,holiday_entitlement_days,address,emergency_contact,bank_account_masked,portal_user_id,portal_invite_expires,created_at';
export async function loadStaff(locationId) {
  if (isMock || !supabase) return lsGet('staff');
  if (!locationId) return [];
  // 5.12.57 (US basics batch 2): no ID numbers or bank details here (NI, SSN last 4, sort code, account
  // number, account name). They come only through the database door (src/staff/privateDetails.js), for
  // owners, admins and logins with Can see payroll details; after 20261120a the table refuses them.
  const COLS = STAFF_COLS;
  const read = (cols) => supabase.from('wf_staff').select(cols)
    .eq('location_id', locationId).neq('status', 'leaver').order('created_at', { ascending: true });
  // v5.11.101: the two US payroll columns come with 20261031a. Until it has run, read without them
  // (a missing column would otherwise empty the whole staff list).
  // 5.12.36: person_id comes with 20261111a; until it has run, read without it (same reason).
  // 5.12.56: head_office and salary_annual come with 20261119a; until it has run, read without them.
  let { data, error } = await read(COLS + ',location_id,payroll_employee_id,person_id,head_office,salary_annual');
  if (error && /head_office|salary_annual|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await read(COLS + ',location_id,payroll_employee_id,person_id'));
  if (error && /person_id|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await read(COLS + ',location_id,payroll_employee_id'));
  if (error && /payroll_employee_id|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await read(COLS));
  if (error) { console.warn('[wf] loadStaff:', error.message); return []; }
  // 5.12.59: the site's rate overrides come through the door (a login assigned to the site reads them).
  const rates = await loadSiteRates(locationId);
  return (data || []).map((r) => mapStaff({ ...r, rate_override: rates.byId[String(r.id)] ?? null }));
}
/**
 * 5.12.89 (HR feedback, 23 Nov 2026: "no way to view archived staff"): the site's leavers, newest
 * first. loadStaff leaves them out of every working list (rota, payroll, compliance); this is the
 * one read that shows them, for the Leavers list on the Staff page. The same columns and the same
 * privacy rule as loadStaff (no ID numbers or bank details here).
 */
export async function loadLeavers(locationId) {
  if (isMock || !supabase) return [];
  if (!locationId) return [];
  const read = (cols) => supabase.from('wf_staff').select(cols)
    .eq('location_id', locationId).eq('status', 'leaver').order('leaver_date', { ascending: false, nullsFirst: false }).limit(1000);
  // 5.12.354: why they left too (20270214a); before that SQL has run, read without it.
  const missing = (e) => e && /person_id|leaver_type|leaver_reason|42703|PGRST204/i.test(`${e.code || ''} ${e.message || ''}`);
  let { data, error } = await read(STAFF_COLS + ',location_id,person_id,leaver_date,leaver_type,leaver_reason');
  if (missing(error)) ({ data, error } = await read(STAFF_COLS + ',location_id,person_id,leaver_date'));
  if (missing(error)) ({ data, error } = await read(STAFF_COLS + ',location_id,leaver_date'));
  if (error) { console.warn('[wf] loadLeavers:', error.message); return []; }
  return (data || []).map(r => ({ ...mapStaff(r), leaverDate: r.leaver_date || null, leaverType: r.leaver_type || null, leaverReason: r.leaver_reason || null }));
}

export async function saveStaff(member, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('staff', { ...member, status: member.status || 'active' });
  if (!locationId) throw new Error('No location selected');
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, name: member.name, role_key: member.role || null,
    contract_type: member.contractType || 'partTime', mobile: member.mobile || null,
    email: member.email || null, dob: member.dob || null, start_date: member.startDate || null,
    address: member.address || null, emergency_contact: member.emergencyContact || null,
    venue_ids: [locationId], status: member.status || 'active',
  };
  // NI number: only write when the form actually carried the field (avoid
  // wiping it from save paths that don't know about it).
  if (member.niNumber !== undefined) row.ni_number = member.niNumber || null;
  // v5.11.101: US payroll fields, same "only when present" guard (the UK form never carries them).
  if (member.payrollEmployeeId !== undefined) row.payroll_employee_id = String(member.payrollEmployeeId || '').trim().slice(0, 40) || null;
  if (member.ssnLast4 !== undefined) {
    const d = String(member.ssnLast4 || '').replace(/\D/g, '');
    if (d && d.length !== 4) throw new Error('SSN last 4 must be exactly four digits');
    row.ssn_last4 = d || null;
  }
  // v5.5.993 — which section(s) this person works in. The column has existed
  // since the workforce build and was READ in three places, but no save path
  // ever wrote it and no screen ever offered it, so it was empty for every
  // staff member at every venue. That silently broke the Announcements
  // "By section" audience (it could never match anyone) and left the rota's
  // By-section view with nothing to fall back on. Same "only when present"
  // guard as the fields above, so save paths that don't know about it can't
  // wipe it.
  if (member.sectionIds !== undefined) row.section_ids = Array.isArray(member.sectionIds) ? member.sectionIds : [];
  // Per-staff pay-rate override: same "only when present" guard. Without this the override was NEVER
  // persisted, so resolveRate always fell back to the position's default rate (the "default takes over"
  // bug). '' / null clears it (→ back to the position default on purpose).
  if (member.rateOverride !== undefined) row.rate_override = (member.rateOverride === '' || member.rateOverride == null) ? null : Number(member.rateOverride);
  // 5.12.56: head office, same "only when present" guard (the form carries them only while Workforce
  // settings, Head office staff, is on, so a site without 20261119a never writes the columns).
  if (member.headOffice !== undefined) row.head_office = member.headOffice === true;
  if (member.salaryAnnual !== undefined) {
    const s = member.salaryAnnual === '' || member.salaryAnnual == null ? null : Number(member.salaryAnnual);
    if (s != null && (!Number.isFinite(s) || s < 0)) throw new Error('Annual salary must be a number of 0 or more');
    row.salary_annual = s;
  }
  const real = member.id && !String(member.id).startsWith('tmp-') && !String(member.id).startsWith('wf-');
  if (real) row.id = member.id;
  // 5.12.55: the primary location (holiday and PTO) is set once, when the record is made; after that only
  // the Sites panel changes it (setPrimaryLocation), so a save at another site never moves it.
  else row.primary_venue_id = locationId;
  // 5.12.90 (Peter, 23 Nov 2026: "Couldn't save Gina Lee: permission denied for table wf_staff"). An
  // edit was sent as an upsert (insert, on conflict update). Postgres only allows that when the login
  // may READ every column it writes, and since 20261120a and 20261121a the NI number, SSN last 4 and
  // the personal pay rate can be written but not read back by a Back Office login. So every edit of an
  // existing person was refused, while adding a new person worked. An edit is now a plain update of
  // that one record, which needs no read of the private columns. Proven on the live database with
  // EXPLAIN only (nothing written): the upsert is refused, the update and the insert are allowed.
  const { id: _editId, ...changes } = row;
  const q = real ? supabase.from('wf_staff').update(changes).eq('id', member.id) : supabase.from('wf_staff').insert(row);
  // 5.12.57: read back named columns only (a select of every column is refused once 20261120a hides the
  // private ones). The private ones the form sent are kept on the answer so the screen still shows them.
  const { data, error } = await q.select(`${STAFF_COLS},location_id,payroll_employee_id,person_id,head_office,salary_annual`).single();
  if (error) { console.warn('[wf] saveStaff:', error.message); throw new Error(error.message); }
  const out = mapStaff(data);
  if (row.rate_override !== undefined) out.rateOverride = row.rate_override;   // 5.12.59: not in the read back
  else if (member.rateOverride !== undefined) out.rateOverride = member.rateOverride === '' ? null : member.rateOverride;
  if (member.niNumber !== undefined) out.niNumber = row.ni_number ?? null;
  if (member.ssnLast4 !== undefined) out.ssnLast4 = row.ssn_last4 ?? null;
  return out;
}
export async function softDeleteStaff(id) {
  if (isMock || !supabase) return lsDelete('staff', id);
  const today = new Date().toISOString().slice(0, 10);
  // .select() so an RLS-blocked update can't "succeed" against 0 rows — the
  // person would vanish from the list and be back on the next refresh.
  const { data, error } = await supabase.from('wf_staff').update({ status: 'leaver', leaver_date: today }).eq('id', id).select('id');
  checkWrite('staff leaver', error || (!data?.length ? new Error(activeText('Marking them as a [[leaver]] matched 0 rows — RLS blocked it, or the record is gone')) : null));
}
export async function markPosUser(staffId, posUserId, reason = 'Workforce: set up on the POS') {
  if (isMock || !supabase) { const a = lsGet('staff'); const i = a.findIndex(x => x.id === staffId); if (i >= 0) { a[i].posUserId = posUserId; lsSet('staff', a); } return; }
  // v5.6.2: this used to console.warn and carry on — the caller then told the
  // operator the person was a POS user while pos_user_id stayed null, which
  // also kept their onboarding "Till access" step pending forever.
  // v5.11.104: pos_user_id is WHO the staff record is on the till (the Manager app PIN, clock
  // punches, sales, team chat). The database no longer lets any Back Office login write it
  // (20261104a: the column is revoked from the API and a trigger guards it). The one door is
  // wf_staff_set_pos_user: an owner of the company (or the super admin), past the second sign in
  // step; it checks the till user is this company's and not already somebody else's, and writes a
  // wf_audit row. A manager gets the server's own words back ("Only an owner of this company...").
  // Until the SQL has run the door does not exist (PGRST202 / 42883): write directly, as before.
  const { error } = await supabase.rpc('wf_staff_set_pos_user', { p_staff_id: staffId, p_pos_user_id: posUserId, p_reason: reason });
  if (error && (error.code === 'PGRST202' || error.code === '42883')) {
    const direct = await supabase.from('wf_staff').update({ pos_user_id: posUserId }).eq('id', staffId);
    checkWrite('staff', direct.error);
    return;
  }
  checkWrite('staff', error);
}

// ============================================================================
// ONE PERSON, MANY SITES (5.12.36, 20261111a)
// ============================================================================
// The company's sites, and its staff records at every site (for the Sites panel on a profile). Reads
// only: every change goes through the three database doors below, which check access to every site.
export async function loadCompanySites(orgId) {
  if (isMock || !supabase || !orgId) return [];
  const { data, error } = await supabase.from('locations').select('id, name').eq('org_id', orgId).order('name');
  if (error) { console.warn('[wf] loadCompanySites:', error.message); return []; }
  return data || [];
}
export async function loadCompanyStaffRecords(orgId, { strict = false } = {}) {
  if (isMock || !supabase || !orgId) return [];
  // 5.12.152: paged by id (one read answers at most 1000 rows). strict: a failed read throws,
  // so a payroll file is never built with people missing.
  const readAll = async (cols) => {
    const out = [];
    for (let off = 0; off < 50000; off += 1000) {
      const { data, error } = await supabase.from('wf_staff').select(cols).eq('org_id', orgId).order('id', { ascending: true }).range(off, off + 999);
      if (error) return { data: null, error };
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return { data: out, error: null };
  };
  // 5.12.59: no rate_override here; the Sites panel asks the door for each site (loadSiteRates).
  // 5.12.89: leaver_date too, so "already on the system" can say when they left.
  let { data, error } = await readAll('id, name, email, mobile, location_id, person_id, role_key, status, leaver_date');
  // Before 20261111a there is no person_id: nobody is linked yet, the suggestions still show.
  if (error && /person_id|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await readAll('id, name, email, mobile, location_id, role_key, status, leaver_date'));
  if (error) {
    if (strict) throw new Error(`Could not read the staff records: ${error.message}`);
    console.warn('[wf] loadCompanyStaffRecords:', error.message); return [];
  }
  return data || [];
}
/** A site's own positions, read only (never seeds defaults at another site). */
export async function loadSiteRoles(locationId) {
  if (isMock || !supabase || !locationId) return [];
  const { data, error } = await supabase.from('wf_roles').select('*').eq('location_id', locationId).order('sort_order');
  if (error) { console.warn('[wf] loadSiteRoles:', error.message); return []; }
  return (data || []).map(mapRole);
}
const peopleDoor = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) { const e = new Error(error.message || 'That did not save'); e.code = error.code; throw e; }
  return data;
};
/** "Also works at": a record at another site for the same person, and a till user there with the same PIN. */
export const addStaffSite = (staffId, locationId, roleKey = null, rate = null) =>
  peopleDoor('wf_staff_add_site', { p_staff_id: staffId, p_location_id: locationId, p_role_key: roleKey || null, p_rate: rate === '' || rate == null ? null : Number(rate) });
/** Join a record made by hand at another site: it takes this record's details and PIN. */
export const linkStaffRecords = (staffId, otherId) => peopleDoor('wf_staff_link', { p_staff_id: staffId, p_other_id: otherId });
/** This site only again. */
export const unlinkStaffRecord = (staffId) => peopleDoor('wf_staff_unlink', { p_staff_id: staffId });
/** 5.12.55: a person's primary location for holiday and PTO, on every linked record (20261118a). */
export const setPrimaryLocation = (staffId, locationId) => peopleDoor('wf_staff_set_primary', { p_staff_id: staffId, p_location: locationId });

// ============================================================================
// ROLES (wf_roles — editable rate card)
// ============================================================================
function mapRole(r) {
  return {
    id: r.id, key: r.key, lbl: r.label, grp: r.grp, payType: r.pay_type,
    // 5.12.342: a position sits in one of the site's own Sections, and "Manager or supervisor" is its
    // own box (the fixed Groups are gone from the screens). Before the SQL ran, the old group decides.
    sectionId: r.section_id ?? null,
    isManager: r.is_manager != null ? !!r.is_manager : r.grp === 'mgmt',
    rate: r.base_rate != null ? Number(r.base_rate) : null,
    salary: r.salary_annual != null ? Number(r.salary_annual) : null,
    contractedWeek: r.contracted_week != null ? Number(r.contracted_week) : 40,
    ageBands: r.age_bands || [], troncWeight: Number(r.tronc_weight ?? 1),
    requiresSIA: !!r.requires_sia, premiumEligible: !!r.premium_eligible, sortOrder: r.sort_order || 0,
  };
}
/** Returns { list:[roleObj], map:{key:roleObj} } for the location.
 *  5.12.50 (Peter, 3 Nov 2026: "when we start a new site it has positions and rates already there it
 *  shouldn't, they need to be blank"): a real venue with no positions stays blank and Positions and
 *  rates shows Add role. Before, the first open of Workforce wrote nine sample positions with UK pay
 *  (Server 12.21, Chef 15.50, Duty Manager 32,000) into the venue, a US venue too. Only the offline
 *  demo (no database) still shows the sample list. */
export async function loadRoles(locationId) {
  let list;
  if (isMock || !supabase) {
    list = lsGet('roles');
    if (!list.length) { list = seedRoleObjects(); lsSet('roles', list); }
  } else {
    if (!locationId) return { list: [], map: {} };
    const { data, error } = await supabase.from('wf_roles').select('*').eq('location_id', locationId).order('sort_order');
    if (error) { console.warn('[wf] loadRoles:', error.message); return { list: [], map: {} }; }
    list = (data || []).map(mapRole);
  }
  const map = {}; list.forEach(r => { map[r.key] = r; });
  return { list, map };
}
function seedRoleObjects() {
  return Object.entries(SEED_ROLES).map(([key, r], i) => ({
    id: `wf-role-${key}`, key, lbl: r.lbl, grp: r.grp, sectionId: null, isManager: r.grp === 'mgmt', payType: r.salary ? 'salaried' : r.band ? 'ageBanded' : 'hourly',
    rate: r.rate ?? null, salary: r.salary ?? null, contractedWeek: 40, ageBands: [], troncWeight: 1,
    requiresSIA: !!r.requiresSIA, premiumEligible: true, sortOrder: i,
  }));
}
/** The old group column is still NOT NULL and older app builds read it: keep it in step with the
 *  manager box (Management for a manager, otherwise the position's old group, else Floor). */
export function legacyGroupOf(role) {
  if (role?.isManager) return 'mgmt';
  const g = String(role?.grp || '');
  return g && g !== 'mgmt' ? g : 'floor';
}
export async function saveRole(role, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('roles', role);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, key: role.key, label: role.lbl, grp: legacyGroupOf(role),
    section_id: role.sectionId || null, is_manager: !!role.isManager,
    pay_type: role.payType || 'hourly', base_rate: role.rate ?? null, salary_annual: role.salary ?? null,
    contracted_week: role.contractedWeek ?? 40, tronc_weight: role.troncWeight ?? 1,
    requires_sia: !!role.requiresSIA, premium_eligible: role.premiumEligible !== false, sort_order: role.sortOrder || 0,
  };
  const real = role.id && !String(role.id).startsWith('wf-role-') && !String(role.id).startsWith('tmp-');
  if (real) row.id = role.id;
  const q = real ? supabase.from('wf_roles').upsert(row, { onConflict: 'id' }) : supabase.from('wf_roles').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapRole(data);
}
export async function deleteRole(id) {
  if (isMock || !supabase) return lsDelete('roles', id);
  const { error } = await supabase.from('wf_roles').delete().eq('id', id);
  if (error) {
    // Most common cause: staff/shifts still reference the role (FK).
    if (/foreign key|violates/i.test(error.message)) throw new Error('This position is still assigned to staff or shifts — move them to another position first');
    throw new Error(error.message);
  }
}

// ============================================================================
// SECTIONS (wf_sections)
// ============================================================================
const mapSection = r => ({ id: r.id, name: r.name, color: r.color, minCoverage: r.min_coverage, peakRules: r.peak_rules || [], sortOrder: r.sort_order || 0 });
export async function loadSections(locationId) {
  if (isMock || !supabase) return lsGet('sections');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_sections').select('*').eq('location_id', locationId).order('sort_order');
  if (error) { console.warn('[wf] loadSections:', error.message); return []; }
  return (data || []).map(mapSection);
}
export async function saveSection(section, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('sections', section);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, name: section.name, color: section.color || null, min_coverage: section.minCoverage ?? 1, sort_order: section.sortOrder || 0 };
  const real = section.id && !String(section.id).startsWith('wf-') && !String(section.id).startsWith('tmp-');
  if (real) row.id = section.id;
  const q = real ? supabase.from('wf_sections').upsert(row, { onConflict: 'id' }) : supabase.from('wf_sections').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapSection(data);
}
export async function deleteSection(id) {
  if (isMock || !supabase) return lsDelete('sections', id);
  const { error } = await supabase.from('wf_sections').delete().eq('id', id);
  checkWrite('section delete', error);
}

// ============================================================================
// VENUE SETTINGS (wf_venue_settings — PK location_id)
// ============================================================================
// 5.12.57: currency is the venue's own (the active currency), never a GBP default: a US venue's settings
// row was saved as GBP, and the Manager app and the trading report read it.
const DEFAULT_SETTINGS_BASE = { labourTargetPct: 0.28, accrualRate: 0.1207, premiums: {}, salesSource: 'pos', payPeriodType: 'monthly', payPeriodStartDay: 1, payPeriodAnchor: null, payDay: null, settings: {}, clockGeofence: {} };
const defaultSettings = () => ({ ...DEFAULT_SETTINGS_BASE, currency: getActiveCurrencyCode() });
const mapSettings = r => ({ currency: r.currency || getActiveCurrencyCode(), labourTargetPct: Number(r.labour_target_pct ?? 0.28), accrualRate: Number(r.accrual_rate ?? 0.1207), premiums: r.premiums || {}, salesSource: r.sales_source || 'pos', payPeriodType: r.pay_period_type || 'monthly', payPeriodStartDay: Number(r.pay_period_start_day ?? 1), payPeriodAnchor: r.pay_period_anchor || null, payDay: r.pay_day ?? null, settings: r.settings || {}, clockGeofence: r.clock_geofence || {} });
export async function loadSettings(locationId) {
  if (isMock || !supabase) { const a = lsGet('settings'); return a[0] || defaultSettings(); }
  if (!locationId) return defaultSettings();
  const { data, error } = await supabase.from('wf_venue_settings').select('*').eq('location_id', locationId).maybeSingle();
  if (error) { console.warn('[wf] loadSettings:', error.message); return defaultSettings(); }
  return data ? mapSettings(data) : defaultSettings();
}
export async function saveSettings(patch, locationId, orgId) {
  if (isMock || !supabase) { lsSet('settings', [{ ...defaultSettings(), ...patch }]); return { ...defaultSettings(), ...patch }; }
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org,
    currency: getActiveCurrencyCode(), labour_target_pct: patch.labourTargetPct ?? 0.28,
    accrual_rate: patch.accrualRate ?? 0.1207, premiums: patch.premiums || {}, sales_source: patch.salesSource || 'pos',
    pay_period_type: patch.payPeriodType || 'monthly', pay_period_start_day: patch.payPeriodStartDay ?? 1,
    pay_period_anchor: patch.payPeriodAnchor || null, pay_day: patch.payDay ?? null,
    settings: patch.settings || {}, updated_at: new Date().toISOString(),
    // clock_geofence is deliberately ABSENT: it is a security control with its own
    // writer (saveClockGeofence). Including it here would let an unrelated settings
    // save blank the venue's fence.
  };
  const { data, error } = await supabase.from('wf_venue_settings').upsert(row, { onConflict: 'location_id' }).select().single();
  if (error) throw new Error(error.message);
  return mapSettings(data);
}

// ============================================================================
// CLOCK GEOFENCE (wf_venue_settings.clock_geofence) — mobile clock-in fence.
// Its own column and its own writer, so saving the rest of the venue settings
// can never blank it. The phone NEVER reads this; the server is the only judge.
// ============================================================================
export const GEOFENCE_DEFAULTS = { enabled: false, lat: null, lng: null, radius_m: 150, accuracy_ceiling_m: 100, pos_login_clock_in: false };

/** Metres between two lat/lng points. Haversine; good to ~0.3% at venue scale. */
export function metresBetween(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

export async function saveClockGeofence(patch, locationId, orgId) {
  const clean = {
    ...GEOFENCE_DEFAULTS,
    ...patch,
    enabled: !!patch.enabled,
    lat: patch.lat == null ? null : Number(patch.lat),
    lng: patch.lng == null ? null : Number(patch.lng),
    // Floor of 50m: below that honest staff get refused on ordinary GPS drift.
    radius_m: fenceToSave(patch.radius_m, getActiveCurrencyCode()),   // metres; 5.12.311: to the centimetre at a US venue, which types feet
    accuracy_ceiling_m: Math.min(500, Math.max(20, parseInt(patch.accuracy_ceiling_m, 10) || 100)),
    // Independent of the fence: a till is inside the venue by definition, so
    // this works whether or not phone clocking is switched on.
    pos_login_clock_in: !!patch.pos_login_clock_in,
  };
  if (clean.enabled && (clean.lat == null || clean.lng == null)) {
    throw new Error('Pin the venue on the map before switching the fence on.');
  }
  if (clean.lat != null && (Math.abs(clean.lat) > 90 || Math.abs(clean.lng) > 180)) {
    throw new Error('That pin is not a real place. Set it again.');
  }
  if (isMock || !supabase) {
    const a = lsGet('settings'); const cur = a[0] || defaultSettings();
    lsSet('settings', [{ ...cur, clockGeofence: clean }]); return clean;
  }
  const org = await resolveOrgForLocation(locationId, orgId);
  const { data, error } = await supabase
    .from('wf_venue_settings')
    .upsert({ location_id: locationId, org_id: org, clock_geofence: clean, updated_at: new Date().toISOString() },
            { onConflict: 'location_id' })
    .select('clock_geofence').single();
  if (error) throw new Error(error.message);
  return data?.clock_geofence || clean;
}

// ============================================================================
// SHIFTS (wf_shifts) — rota. Pay rate is SNAPSHOTTED at save time.
// ============================================================================
const mapShift = r => ({
  id: r.id, staffId: r.staff_id, roleKey: r.role_key, sectionId: r.section_id, section: r.section,
  date: r.shift_date, start: (r.start_time || '').slice(0, 5), finish: (r.finish_time || '').slice(0, 5),
  breakMins: r.break_mins || 0, status: r.status, note: r.note,
  effectiveRate: r.effective_rate != null ? Number(r.effective_rate) : null, rateSource: r.rate_source,
  computedHours: r.computed_hours != null ? Number(r.computed_hours) : null,
  computedCost: r.computed_cost != null ? Number(r.computed_cost) : null,
});
// Mark a rota'd shift no-show (or put it back). status='no_show' deliberately
// drops the shift out of everything keyed on 'published': the clock can't check
// into it, it leaves the staff portal's upcoming list, and — the one that
// matters commercially — it earns no share of the tronc pool. Someone who
// didn't come in doesn't share the tips.
export async function setShiftStatus(id, status) {
  if (isMock || !supabase) { const a = lsGet('shifts'); const i = a.findIndex(x => x.id === id); if (i >= 0) { a[i].status = status; lsSet('shifts', a); } return; }
  const { data, error } = await supabase.from('wf_shifts').update({ status }).eq('id', id).select('id');
  checkWrite('shift status', error || (!data?.length ? new Error('The change matched 0 rows — RLS blocked it, or the shift is gone') : null));
}

export async function loadShifts(locationId, fromIso, toIso) {
  if (isMock || !supabase) return lsGet('shifts').filter(s => (!fromIso || s.date >= fromIso) && (!toIso || s.date <= toIso));
  if (!locationId) return [];
  let q = supabase.from('wf_shifts').select('*').eq('location_id', locationId);
  if (fromIso) q = q.gte('shift_date', fromIso);
  if (toIso) q = q.lte('shift_date', toIso);
  const { data, error } = await q.order('shift_date');
  if (error) { console.warn('[wf] loadShifts:', error.message); return []; }
  return (data || []).map(mapShift);
}
// 5.12.38: the shifts of this site's staff at their OTHER linked sites (wf_staff.person_id), raw:
// { records, shifts, siteNames } for crossSiteRota.mapLinkedShifts. Empty when nobody is linked, in
// mock mode, or before 20261111a (no person_id): the rota then reads exactly as before.
export async function loadLinkedShifts(locationId, orgId, staff, fromIso, toIso) {
  const empty = { records: [], shifts: [], siteNames: {} };
  const persons = [...new Set((staff || []).map(s => s.personId).filter(Boolean))];
  if (isMock || !supabase || !locationId || !orgId || !persons.length) return empty;
  const { data: records, error } = await supabase.from('wf_staff').select('id, person_id, location_id')
    .eq('org_id', orgId).in('person_id', persons).neq('location_id', locationId).neq('status', 'leaver');
  if (error || !records?.length) return empty;
  const locIds = [...new Set(records.map(r => r.location_id))];
  let q = supabase.from('wf_shifts').select('*').in('staff_id', records.map(r => r.id)).in('status', ['draft', 'published']);
  if (fromIso) q = q.gte('shift_date', fromIso);
  if (toIso) q = q.lte('shift_date', toIso);
  const [{ data: rows }, { data: locs }] = await Promise.all([q, supabase.from('locations').select('id, name').in('id', locIds)]);
  return { records, shifts: (rows || []).map(mapShift), siteNames: Object.fromEntries((locs || []).map(l => [l.id, l.name])) };
}
export async function saveShift(shift, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('shifts', shift);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, staff_id: shift.staffId, role_key: shift.roleKey || null,
    section_id: shift.sectionId || null, section: shift.section || null, shift_date: shift.date,
    start_time: shift.start, finish_time: shift.finish, break_mins: shift.breakMins || 0,
    status: shift.status || 'draft', note: shift.note || null,
    effective_rate: shift.effectiveRate ?? null, rate_source: shift.rateSource || null,
    currency: shift.currency || getActiveCurrencyCode(), computed_hours: shift.computedHours ?? null, computed_cost: shift.computedCost ?? null,
  };
  const real = shift.id && !String(shift.id).startsWith('tmp-') && !String(shift.id).startsWith('wf-');
  if (real) row.id = shift.id;
  const q = real ? supabase.from('wf_shifts').upsert(row, { onConflict: 'id' }) : supabase.from('wf_shifts').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapShift(data);
}
export async function deleteShift(id) {
  if (isMock || !supabase) return lsDelete('shifts', id);
  const { error } = await supabase.from('wf_shifts').delete().eq('id', id);
  checkWrite('shift delete', error);
}
export async function publishShifts(ids) {
  if (!ids?.length) return;
  if (isMock || !supabase) { const a = lsGet('shifts'); a.forEach(s => { if (ids.includes(s.id)) s.status = 'published'; }); lsSet('shifts', a); return; }
  // Staff get SMS + email off the back of this, so a publish that lands on FEWER
  // rows than asked (RLS matching nothing) has to fail loudly, not warn. .select()
  // is the only way to tell "updated nothing" from "updated everything".
  const { data, error } = await supabase.from('wf_shifts').update({ status: 'published' }).in('id', ids).select('id');
  const rows = data?.length || 0;
  checkWrite(activeText('[[rota]] publish'), error || (rows !== ids.length ? new Error(`Published ${rows} of ${ids.length} shift(s) — the rest were rejected`) : null));
}

// ============================================================================
// OPEN SHIFTS AND SWAPS (wf_swap_requests, v5.11.101). Back Office READS them
// (its select policy); every change goes through the database judge, from the
// staff app (staff-portal) or a manager's decision (manager-approve swap.decide,
// which proves the Back Office login and checks every rule again under a lock).
// ============================================================================
const mapSwap = r => ({
  id: r.id, shiftId: r.shift_id, kind: r.kind, status: r.status, fromStaffId: r.from_staff_id, toStaffId: r.to_staff_id,
  note: r.note || null, claimedAt: r.claimed_at || null, decidedAt: r.decided_at || null, decidedHow: r.decided_how || null,
  decidedByName: r.decided_by_name || null, snapshot: r.shift_snapshot || null, createdAt: r.created_at,
});
/** Live requests (open or waiting for a manager) at the venue. [] before 20261031a has run. */
export async function loadSwapRequests(locationId) {
  if (isMock || !supabase || !locationId) return [];
  const { data, error } = await supabase.from('wf_swap_requests')
    .select('id, shift_id, kind, status, from_staff_id, to_staff_id, note, claimed_at, decided_at, decided_how, decided_by_name, shift_snapshot, created_at')
    .eq('location_id', locationId).in('status', ['open', 'pending']).order('created_at', { ascending: true }).limit(500);
  if (error) { console.warn('[wf] loadSwapRequests:', error.message); return []; }
  return (data || []).map(mapSwap);
}
/** A manager approves or declines a waiting claim or swap (decision 'approved' | 'declined'). */
export async function decideSwap(locationId, requestId, decision) {
  if (isMock || !supabase) return { ok: true, mock: true };
  return invokeFn('manager-approve', { action: 'swap.decide', ops_location_id: locationId, target_id: requestId, decision });
}

/** 5.12.168: a shift taken off the rota closes every live request on it and tells those people
 *  (manager-approve shift.removed). target = the shift id, or 'orphans' for requests whose shift is
 *  already gone. Call BEFORE the delete: the delete empties shift_id on the requests. */
export async function shiftRemoved(locationId, target, shift = null) {
  if (isMock || !supabase || !locationId || !target) return { ok: true, mock: true };
  return invokeFn('manager-approve', { action: 'shift.removed', ops_location_id: locationId, target_id: target, shift });
}

/** 5.12.168: changes to the published rota of one week (wf_audit 'rota.change') not yet sent to the
 *  people on them. Everything before the last 'rota.changes_sent' of the week has been sent. */
export async function loadRotaChanges(locationId, weekStartIso) {
  if (isMock || !supabase || !locationId || !weekStartIso) return [];
  const { data, error } = await supabase.from('wf_audit').select('id, action, after, created_at')
    .eq('location_id', locationId).eq('entity_id', weekStartIso).in('action', ['rota.change', 'rota.changes_sent'])
    .order('created_at', { ascending: true }).limit(500);
  if (error) { console.warn('[wf] loadRotaChanges:', error.message); return []; }
  let out = [];
  for (const r of data || []) {
    if (r.action === 'rota.changes_sent') out = [];
    else if (r.after && typeof r.after === 'object') out.push({ id: r.id, ...r.after });
  }
  return out;
}

// ============================================================================
// TIMESHEETS (wf_timesheets)
// ============================================================================
const mapTs = r => ({
  id: r.id, shiftId: r.shift_id, staffId: r.staff_id, clockIn: r.clock_in, clockOut: r.clock_out,
  breakTaken: r.break_taken || 0, breaks: Array.isArray(r.breaks) ? r.breaks : [], paidBreakMins: r.paid_break_mins || 0,
  scheduledHours: Number(r.scheduled_hours ?? 0), actualHours: Number(r.actual_hours ?? 0),
  variance: r.variance != null ? Number(r.variance) : null, payAmount: r.pay_amount != null ? Number(r.pay_amount) : null,
  // 5.12.38: US overtime past 40 h in the work week, every linked site (kept by the database, 20261112a).
  overtimeHours: Number(r.overtime_hours ?? 0), overtimePremium: Number(r.overtime_premium ?? 0),
  // 5.12.49: cash tips declared at clock out (US); null when not asked.
  declaredCashTips: r.declared_cash_tips != null ? Number(r.declared_cash_tips) : null,
  effectiveRate: r.effective_rate != null ? Number(r.effective_rate) : null, rateSource: r.rate_source,
  status: r.status, approvedBy: r.approved_by, approvedAt: r.approved_at, payrollRunId: r.payroll_run_id || null,
});
/** Timesheets for a location. PASS A RANGE — wf_timesheets is append-only and
 *  grows forever; range queries are served by the (location_id, clock_in)
 *  index. Rows with NO clock_in (legacy) are always included so they can be
 *  surfaced and fixed rather than silently hidden. */
export async function loadTimesheets(locationId, fromIso, toIso) {
  if (isMock || !supabase) {
    const all = lsGet('timesheets');
    if (!fromIso || !toIso) return all;
    return all.filter(t => !t.clockIn || (String(t.clockIn).slice(0, 10) >= fromIso && String(t.clockIn).slice(0, 10) <= toIso));
  }
  if (!locationId) return [];
  let q = supabase.from('wf_timesheets').select('*').eq('location_id', locationId);
  if (fromIso && toIso) q = q.or(`and(clock_in.gte.${fromIso}T00:00:00,clock_in.lte.${toIso}T23:59:59),clock_in.is.null`);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(2000);
  if (error) { console.warn('[wf] loadTimesheets:', error.message); return []; }
  return (data || []).map(mapTs);
}
export async function saveTimesheet(ts, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('timesheets', ts);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, shift_id: ts.shiftId || null, staff_id: ts.staffId,
    clock_in: ts.clockIn || null, clock_out: ts.clockOut || null, break_taken: ts.breakTaken || 0,
    breaks: Array.isArray(ts.breaks) ? ts.breaks : [], paid_break_mins: ts.paidBreakMins || 0,
    scheduled_hours: ts.scheduledHours ?? null, actual_hours: ts.actualHours ?? null, variance: ts.variance ?? null,
    effective_rate: ts.effectiveRate ?? null, rate_source: ts.rateSource || null, currency: ts.currency || getActiveCurrencyCode(),
    pay_amount: ts.payAmount ?? null, status: ts.status || 'pending',
  };
  // 5.12.49: written only when a US editor set it (cashTipsSet), so no other save ever names the column.
  if (ts.cashTipsSet === true) row.declared_cash_tips = ts.declaredCashTips ?? null;
  // 5.12.147: the reason for a change goes into the timesheet history (SQL 20261223a).
  const reason = cleanReason(ts.editReason);
  if (reason) row.edit_reason = reason;
  const real = ts.id && !String(ts.id).startsWith('tmp-') && !String(ts.id).startsWith('wf-');
  if (real) row.id = ts.id;
  const run = (r) => {
    const q = real ? supabase.from('wf_timesheets').upsert(r, { onConflict: 'id' }) : supabase.from('wf_timesheets').insert(r);
    return q.select().single();
  };
  let { data, error } = await run(row);
  // Before SQL 20261223a is run the column is not there yet: save without the reason.
  if (error && reason && missingReasonColumn(error)) {
    const { edit_reason: _drop, ...rest } = row;
    ({ data, error } = await run(rest));
  }
  if (error) throw new Error(error.message);
  return mapTs(data);
}


/** 5.12.147: every change to one timesheet, oldest first (wf_timesheet_history, SQL 20261223a). */
export async function loadTimesheetHistory(timesheetId) {
  if (isMock || !supabase || !timesheetId) return [];
  const { data, error } = await supabase.from('wf_timesheet_history')
    .select('id, action, changed, before, after, reason, by_user, by_role, at')
    .eq('timesheet_id', timesheetId).order('at', { ascending: true }).limit(200);
  if (error) {
    if (/wf_timesheet_history/.test(error.message || '')) return null;   // SQL 20261223a not run yet
    throw new Error(error.message);
  }
  return data || [];
}
/** Approve a timesheet. `heal` may carry clockIn/clockOut — older generated
 *  rows had no clock times, which made them invisible to every per-day wage
 *  calc and payroll query (all keyed on clock_in); approving re-stamps them. */
export async function approveTimesheet(id, approvedBy, heal = {}) {
  if (isMock || !supabase) { const a = lsGet('timesheets'); const i = a.findIndex(x => x.id === id); if (i >= 0) { a[i] = { ...a[i], ...heal, status: 'approved' }; lsSet('timesheets', a); } return; }
  const patch = { status: 'approved', approved_by: approvedBy || null, approved_at: new Date().toISOString() };
  if (heal.clockIn) patch.clock_in = heal.clockIn;
  if (heal.clockOut) patch.clock_out = heal.clockOut;
  const { error } = await supabase.from('wf_timesheets').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function deleteTimesheet(id, reasonText = '') {
  if (isMock || !supabase) return lsDelete('timesheets', id);
  // 5.12.147: the reason is stamped first, so the history keeps it with the deleted row.
  // 5.12.152: always stamped (a blank reason clears it), so an earlier edit's reason is never
  // shown as the reason for the delete. An unchanged value writes no history row.
  const reason = cleanReason(reasonText);
  {
    const { error: rErr } = await supabase.from('wf_timesheets').update({ edit_reason: reason || null }).eq('id', id);
    if (rErr && !missingReasonColumn(rErr)) throw new Error(rErr.message);
  }
  const { error } = await supabase.from('wf_timesheets').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ============================================================================
// PAYROLL RUNS (wf_payroll_runs — immutable record of each closed pay period;
// created server-side by workforce-compute `payroll.close`, read-only here)
// ============================================================================
const mapPayrollRun = r => ({
  id: r.id, periodStart: r.period_start, periodEnd: r.period_end, payDate: r.pay_date,
  status: r.status, totals: r.totals || {}, lines: Array.isArray(r.lines) ? r.lines : [],
  policy: r.policy || {}, timesheetIds: r.timesheet_ids || [], createdAt: r.created_at,
});
export async function loadPayrollRuns(locationId) {
  if (isMock || !supabase) return lsGet('payrollruns');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_payroll_runs').select('*')
    .eq('location_id', locationId).order('period_start', { ascending: false }).limit(52);
  if (error) { console.warn('[wf] loadPayrollRuns:', error.message); return []; }
  return (data || []).map(mapPayrollRun);
}

// ============================================================================
// TIME OFF (wf_time_off) + AVAILABILITY (wf_availability)
// ============================================================================
const mapLeave = r => ({ id: r.id, staffId: r.staff_id, type: r.type, startDate: r.start_date, endDate: r.end_date, days: Number(r.days ?? 0), note: r.note, status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, paid: r.paid ?? null, deductedHours: r.deducted_hours != null ? Number(r.deducted_hours) : null });
export async function loadTimeOff(locationId) {
  if (isMock || !supabase) return lsGet('timeoff');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_time_off').select('*').eq('location_id', locationId).order('start_date', { ascending: false });
  if (error) { console.warn('[wf] loadTimeOff:', error.message); return []; }
  return (data || []).map(mapLeave);
}
export async function saveTimeOff(leave, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('timeoff', leave);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, staff_id: leave.staffId, type: leave.type, start_date: leave.startDate, end_date: leave.endDate, days: leave.days ?? null, note: leave.note || null, status: leave.status || 'pending' };
  const real = leave.id && !String(leave.id).startsWith('tmp-') && !String(leave.id).startsWith('wf-');
  if (real) row.id = leave.id;
  const q = real ? supabase.from('wf_time_off').upsert(row, { onConflict: 'id' }) : supabase.from('wf_time_off').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapLeave(data);
}
export async function decideTimeOff(id, status, decidedBy) {
  if (isMock || !supabase) { const a = lsGet('timeoff'); const i = a.findIndex(x => x.id === id); if (i >= 0) { a[i].status = status; lsSet('timeoff', a); } return; }
  const { data, error } = await supabase.from('wf_time_off').update({ status, decided_by: decidedBy || null, decided_at: new Date().toISOString() }).eq('id', id).select('id');
  checkWrite('leave decision', error || (!data?.length ? new Error('The decision matched 0 rows — RLS blocked it, or the request is gone') : null));
}
const mapAvail = r => ({ id: r.id, staffId: r.staff_id, weekStart: r.week_start, recurring: r.recurring, perDay: r.per_day || [] });
export async function loadAvailability(locationId) {
  if (isMock || !supabase) return lsGet('availability');
  if (!locationId) return [];
  // 5.12.91: read in pages. A person may now hold a pattern for each of 26 future weeks, and one read
  // is capped at 1,000 rows, so a big site would silently lose rows (and the rota its clash warnings).
  const rows = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from('wf_availability').select('*').eq('location_id', locationId).order('id').range(from, from + 999);
    if (error) { console.warn('[wf] loadAvailability:', error.message); break; }
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows.map(mapAvail);
}
export async function saveAvailability(av, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('availability', av);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, staff_id: av.staffId, week_start: av.weekStart || null, recurring: !!av.recurring, per_day: av.perDay || [] };
  const real = av.id && !String(av.id).startsWith('tmp-') && !String(av.id).startsWith('wf-');
  if (real) row.id = av.id;
  const q = real ? supabase.from('wf_availability').upsert(row, { onConflict: 'id' }) : supabase.from('wf_availability').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapAvail(data);
}

/** 5.12.89: one person's own timesheets, newest first (a leaver's profile: the site wide read may
 *  no longer reach back far enough to hold theirs). */
export async function loadTimesheetsFor(staffId, limit = 40) {
  if (isMock || !supabase) return lsGet('timesheets').filter(t => t.staffId === staffId).slice(0, limit);
  if (!staffId) return [];
  const { data, error } = await supabase.from('wf_timesheets').select('*').eq('staff_id', staffId)
    .order('clock_in', { ascending: false, nullsFirst: false }).limit(limit);
  if (error) { console.warn('[wf] loadTimesheetsFor:', error.message); return []; }
  return (data || []).map(mapTs);
}

// ============================================================================
// HOLIDAY ACCRUAL (wf_holiday_accrual — append-only ledger; balance = sum)
// ============================================================================
const mapAccrual = r => ({ id: r.id, staffId: r.staff_id, kind: r.kind, periodStart: r.period_start, accruedHours: Number(r.accrued_hours ?? 0), accruedPay: r.accrued_pay != null ? Number(r.accrued_pay) : null, accrualRate: r.accrual_rate != null ? Number(r.accrual_rate) : null, createdAt: r.created_at });
export async function loadAccrual(locationId) {
  if (isMock || !supabase) return lsGet('accrual');
  if (!locationId) return [];
  // 5.12.219: paged. The server hands back at most 1000 rows a call, so one read of a busy site's
  // ledger stopped short and balances (Staff page, payroll export) came out too low.
  const PAGE = 1000; const out = [];
  for (let from = 0; from < 50000; from += PAGE) {
    const { data, error } = await supabase.from('wf_holiday_accrual').select('id,staff_id,kind,accrued_hours,created_at').eq('location_id', locationId).order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) { console.warn('[wf] loadAccrual:', error.message); return out.map(mapAccrual); }
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out.map(mapAccrual);
}
/**
 * 5.12.89 (HR feedback, 23 Nov 2026): the Adjust balance box. holidaySources reads the person's
 * recent ledger here and the same person's balances at the company's other sites; adjustHoliday
 * writes a correction, or with fromStaffId moves hours over from that record (one line out there,
 * one line in here). Both run in workforce-compute: an owner, admin or manager of the site only.
 */
export async function holidaySources(locationId, staffId) {
  if (isMock || !supabase) return { ok: true, mock: true, balance: accrualBalances(lsGet('accrual'))[staffId] || 0, sources: [], hidden: 0, ledger: [] };
  return invokeFn('workforce-compute', { action: 'accrual.sources', location_id: locationId, staff_id: staffId });
}
export async function adjustHoliday(locationId, { staffId, hours, note, fromStaffId = null }) {
  if (isMock || !supabase) { lsUpsert('accrual', { staffId, kind: 'adjustment', accruedHours: Number(hours) || 0, createdAt: new Date().toISOString() }); return { ok: true, mock: true }; }
  return invokeFn('workforce-compute', { action: 'accrual.adjust', location_id: locationId, staff_id: staffId, hours, note, from_staff_id: fromStaffId });
}
// 5.12.219: holiday accrued / taken / remaining per person for the payroll export (pure, in its own file).
export { holidaySummary } from './holidaySummary.js';
/** Per-staff balance (hours) derived from the ledger. */
export function accrualBalances(rows) {
  const bal = {};
  rows.forEach(r => { bal[r.staffId] = (bal[r.staffId] || 0) + Number(r.accruedHours || 0); });
  return bal;
}

// ============================================================================
// TRONC (wf_tronc_runs + wf_tronc_lines) — runs are computed SERVER-SIDE.
// ============================================================================
const mapRun = r => ({ id: r.id, weekStart: r.week_start, currency: r.currency, pool: Number(r.pool ?? 0), unitsTotal: r.units_total != null ? Number(r.units_total) : null, pointValue: r.point_value != null ? Number(r.point_value) : null, totalPaid: Number(r.total_paid ?? 0), residual: Number(r.residual ?? 0), status: r.status, lines: r.lines || [], createdAt: r.created_at });
const mapLine = r => ({ id: r.id, runId: r.run_id, staffId: r.staff_id, hours: Number(r.hours ?? 0), points: Number(r.points ?? 0), units: Number(r.units ?? 0), sharePct: Number(r.share_pct ?? 0), payout: Number(r.payout ?? 0) });
export async function loadTroncRuns(locationId) {
  if (isMock || !supabase) return lsGet('tronc');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_tronc_runs').select('*').eq('location_id', locationId).order('week_start', { ascending: false }).limit(52);
  if (error) { console.warn('[wf] loadTroncRuns:', error.message); return []; }
  return (data || []).map(mapRun);
}
export async function loadTroncLines(runId) {
  if (isMock || !supabase) return [];
  const { data, error } = await supabase.from('wf_tronc_lines').select('*').eq('run_id', runId).order('payout', { ascending: false });
  if (error) { console.warn('[wf] loadTroncLines:', error.message); return []; }
  return (data || []).map(mapLine);
}

// ============================================================================
// DOCUMENTS (wf_documents — compliance vault)
// ============================================================================
// 5.12.89: reviewNote (why it was rejected) and requestedAt (a manager pressed Resend) arrive with 20261205a.
const mapDoc = r => ({ id: r.id, staffId: r.staff_id, type: r.type, fileUrl: r.file_url, status: r.status, issuedOn: r.issued_on, expiry: r.expiry, verifiedBy: r.verified_by, verifiedAt: r.verified_at, reviewNote: r.review_note || null, requestedAt: r.requested_at || null });
export async function loadDocuments(locationId) {
  if (isMock || !supabase) return lsGet('documents');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_documents').select('*').eq('location_id', locationId).order('expiry', { ascending: true, nullsFirst: false });
  if (error) { console.warn('[wf] loadDocuments:', error.message); return []; }
  return (data || []).map(mapDoc);
}
export async function saveDocument(doc, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('documents', doc);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, staff_id: doc.staffId, type: doc.type, file_url: doc.fileUrl || null, status: doc.status || 'missing', issued_on: doc.issuedOn || null, expiry: doc.expiry || null };
  const real = doc.id && !String(doc.id).startsWith('tmp-') && !String(doc.id).startsWith('wf-');
  if (real) row.id = doc.id;
  // 5.12.89: a manager saving the document answers any "send it again" (they have the paper in hand),
  // so the reason and the Resend stamp are cleared and the staff app stops asking. The columns arrive
  // with 20261205a; before it has run the write is made without them.
  const write = (r) => (real ? supabase.from('wf_documents').upsert(r, { onConflict: 'id' }) : supabase.from('wf_documents').insert(r)).select().single();
  let { data, error } = await write({ ...row, review_note: null, requested_at: null, requested_by: null });
  if (error && /review_note|requested_at|requested_by|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await write(row));
  if (error) throw new Error(error.message);
  return mapDoc(data);
}
export async function deleteDocument(id) {
  if (isMock || !supabase) return lsDelete('documents', id);
  const { error } = await supabase.from('wf_documents').delete().eq('id', id);
  checkWrite('document delete', error);
}

/** Bulk-insert shifts in ONE request — the AI rota builder was inserting one
 *  shift at a time (N sequential round-trips for an N-shift week). */
export async function saveShiftsBulk(shiftsArr, locationId, orgId) {
  if (!shiftsArr.length) return [];
  if (isMock || !supabase) return shiftsArr.map(s => lsUpsert('shifts', s));
  const org = await resolveOrgForLocation(locationId, orgId);
  const rows = shiftsArr.map(s => ({
    location_id: locationId, org_id: org, staff_id: s.staffId, role_key: s.roleKey || null,
    section_id: s.sectionId || null, section: s.section || null,
    shift_date: s.date, start_time: s.start, finish_time: s.finish, break_mins: s.breakMins || 0,
    status: s.status || 'draft', premiums_applied: [], effective_rate: s.effectiveRate ?? null,
    rate_source: s.rateSource || null, currency: getActiveCurrencyCode(),
    computed_hours: s.computedHours ?? null, computed_cost: s.computedCost ?? null,
  }));
  const { data, error } = await supabase.from('wf_shifts').insert(rows).select();
  if (error) throw new Error(error.message);
  return (data || []).map(mapShift);
}

/** Upsert a document by (staffId, type) — a person holds ONE current doc per
 *  type (except 'other'), so re-uploading replaces rather than duplicates. */
export async function upsertStaffDocument(doc, locationId, orgId) {
  if (doc.type !== 'other') {
    if (isMock || !supabase) {
      const existing = lsGet('documents').find(d => d.staffId === doc.staffId && d.type === doc.type);
      return lsUpsert('documents', existing ? { ...existing, ...doc, id: existing.id } : doc);
    }
    const { data: existing } = await supabase.from('wf_documents').select('id')
      .eq('staff_id', doc.staffId).eq('type', doc.type).eq('location_id', locationId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (existing?.id) doc = { ...doc, id: existing.id };
  }
  return saveDocument(doc, locationId, orgId);
}

/** Record a compliance review: set issued/expiry dates with a verdict —
 *  'approve' (→ valid, stamped with who/when), 'reject', or 'pending' (send
 *  back to review, clearing the verification stamp). Reviewer = signed-in BO user. */
export async function reviewDocument(id, { issuedOn, expiry, verdict = 'approve' }) {
  const status = verdict === 'approve' ? 'valid' : verdict === 'reject' ? 'rejected' : 'pending';
  const stamp = verdict === 'pending' ? null : new Date().toISOString();
  if (isMock || !supabase) {
    const a = lsGet('documents'); const i = a.findIndex(x => x.id === id);
    if (i >= 0) { a[i] = { ...a[i], issuedOn: issuedOn || null, expiry: expiry || null, status, verifiedAt: stamp }; lsSet('documents', a); return a[i]; }
    throw new Error('Document not found');
  }
  let reviewer = null;
  try { const { data } = await supabase.auth.getUser(); reviewer = data?.user?.id || null; } catch { /* anonymous */ }
  const base = {
    issued_on: issuedOn || null,
    expiry: expiry || null,
    status,
    verified_by: stamp ? reviewer : null,
    verified_at: stamp,
  };
  // 5.12.89: an approval answers any "send it again", so the reason and the Resend stamp are cleared.
  // The columns arrive with 20261205a; before it has run the write is made without them.
  const write = (row) => supabase.from('wf_documents').update(row).eq('id', id).select().single();
  let { data, error } = await write(verdict === 'approve' ? { ...base, review_note: null, requested_at: null, requested_by: null } : base);
  if (error && verdict === 'approve' && /review_note|requested_at|requested_by|42703|PGRST204/i.test(`${error.code || ''} ${error.message || ''}`)) ({ data, error } = await write(base));
  if (error) throw new Error(error.message);
  return mapDoc(data);
}

/**
 * 5.12.89 (HR feedback, 23 Nov 2026): ask a team member for a document again, through staff-portal
 * so the row, the email and the audit line are one action.
 *   { docId, verdict: 'reject', note }   the review refused it: the reason is required
 *   { docId, note? }                     Resend on a held document
 *   { staffId, type }                    a required document that was never sent
 * Answers { doc, reason, emailed, sentTo, hasLogin, kept }: kept is false until 20261205a has run
 * (the reason was emailed but could not be stored on the row).
 */
export async function requestDocument({ docId = null, staffId = null, type = null, verdict = null, note = '' } = {}) {
  if (isMock || !supabase) {
    const a = lsGet('documents'); const i = a.findIndex(x => x.id === docId);
    const stamp = new Date().toISOString();
    if (i >= 0) { a[i] = { ...a[i], ...(verdict === 'reject' ? { status: 'rejected' } : {}), reviewNote: note || a[i].reviewNote || null, requestedAt: stamp }; lsSet('documents', a); return { ok: true, mock: true, doc: a[i], emailed: false, hasLogin: false, kept: true }; }
    const doc = lsUpsert('documents', { staffId, type, status: 'missing', fileUrl: null, issuedOn: null, expiry: null, requestedAt: stamp });
    return { ok: true, mock: true, doc, emailed: false, hasLogin: false, kept: true };
  }
  const r = await invokeFn('staff-portal', { action: 'request_document', doc_id: docId, staff_id: staffId, type, verdict, note });
  return { ...r, doc: r?.doc ? mapDoc(r.doc) : null };
}

// ============================================================================
// ONBOARDING (wf_onboarding)
// ============================================================================
const mapOnb = r => ({ id: r.id, staffId: r.staff_id, roleKey: r.role_key, steps: r.steps || [], status: r.status, firstShiftDate: r.first_shift_date, meta: r.meta || {} });
export async function loadOnboarding(locationId) {
  if (isMock || !supabase) return lsGet('onboarding');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_onboarding').select('*').eq('location_id', locationId).order('created_at', { ascending: false });
  if (error) { console.warn('[wf] loadOnboarding:', error.message); return []; }
  return (data || []).map(mapOnb);
}
export async function saveOnboarding(onb, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('onboarding', onb);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, staff_id: onb.staffId, role_key: onb.roleKey || null, steps: onb.steps || [], status: onb.status || 'inProgress', first_shift_date: onb.firstShiftDate || null, meta: onb.meta || {} };
  const real = onb.id && !String(onb.id).startsWith('tmp-') && !String(onb.id).startsWith('wf-');
  if (real) row.id = onb.id;
  const q = real ? supabase.from('wf_onboarding').upsert(row, { onConflict: 'id' }) : supabase.from('wf_onboarding').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapOnb(data);
}

// ============================================================================
// DOCUMENT TEMPLATES (wf_doc_templates) — offer letters + contracts with {{tokens}}
// ============================================================================
const mapTemplate = r => ({ id: r.id, kind: r.kind, name: r.name, body: r.body || '', contractType: r.contract_type || null, isDefault: !!r.is_default, active: r.active !== false });

// 5.12.57: the built in templates live in docTemplates.js (pure), each with a country.
export { DEFAULT_TEMPLATES } from './docTemplates';

/** Replace {{token}} placeholders in a template body. Unknown tokens → blank. */
export function mergeTemplate(body, vars) {
  return String(body || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => (vars[k] != null && vars[k] !== '' ? String(vars[k]) : '—'));
}

/** A contract type in words. The stored key (zeroHours) never changes; a US venue reads Variable hours. */
const CONTRACT_LABEL = { zeroHours: 'Zero hours', partTime: 'Part time', fullTime: 'Full time', salaried: 'Salaried' };
export const contractWord = (key) => (CONTRACT_LABEL[key] ? activeWord(CONTRACT_LABEL[key]) : key);

/** Build the merge variables for a staff member. */
export function templateVars(staff, role, businessName) {
  // v5.11.101: the venue's money (a UK venue reads "£12.50 per hour" as before).
  const rate = staff.rateOverride != null && staff.rateOverride !== '' ? `${venueMoney(staff.rateOverride, 2)} per hour`
    : (role?.rate != null ? `${venueMoney(role.rate, 2)} per hour` : (role?.salary ? `${venueMoney(role.salary, 0)} per year` : 'to be confirmed'));
  // 5.12.57: contract dates the venue's way ("1 July 2026" UK as before, "July 1, 2026" US), and today
  // is the venue's day, not the laptop's
  const longDay = { day: 'numeric', month: 'long', year: 'numeric' };
  const zone = zoneOr(null);
  return {
    first_name: (staff.name || '').split(' ')[0] || 'there',
    full_name: staff.name || '',
    position: role?.lbl || staff.role || 'team member',
    rate,
    contract_type: contractWord(staff.contractType) || '—',
    start_date: staff.startDate ? localeDateString(new Date(staff.startDate + 'T00:00:00'), longDay) : 'to be confirmed',
    weekly_hours: staff.weeklyHoursTarget || staff.contractedWeek || '—',
    business_name: businessName || 'our team',
    today: localeDateString(new Date(), zone ? { ...longDay, timeZone: zone } : longDay),
  };
}

/** Load templates (merges built-in defaults with saved ones; saved override built-ins by kind+name).
 *  5.12.57: the built ins follow the venue's country (docTemplates.js templatesForVenue).
 *  5.12.58: the venue's own come first at every venue, the built ins last. */
export async function loadTemplates(locationId, kind) {
  let saved = [];
  if (isMock || !supabase) saved = lsGet('templates');
  else if (locationId) {
    const { data, error } = await supabase.from('wf_doc_templates').select('*').eq('location_id', locationId).eq('active', true).order('created_at');
    if (!error) saved = (data || []).map(mapTemplate);
  }
  return templatesForVenue(saved, { kind: kind || null, country: activeCountry() });
}
export async function saveTemplate(tpl, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('templates', { ...tpl, builtin: false });
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, kind: tpl.kind, name: tpl.name, body: tpl.body || '', contract_type: tpl.contractType || null, is_default: !!tpl.isDefault, active: true };
  const real = tpl.id && !String(tpl.id).startsWith('builtin-') && !String(tpl.id).startsWith('tmp-') && !String(tpl.id).startsWith('wf-');
  if (real) row.id = tpl.id;
  const q = real ? supabase.from('wf_doc_templates').upsert(row, { onConflict: 'id' }) : supabase.from('wf_doc_templates').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapTemplate(data);
}
export async function deleteTemplate(id) {
  if (String(id).startsWith('builtin-')) return; // can't delete built-ins
  if (isMock || !supabase) return lsDelete('templates', id);
  const { error } = await supabase.from('wf_doc_templates').delete().eq('id', id);
  if (error) console.warn('[wf] deleteTemplate:', error.message);
}

// ============================================================================
// ANNOUNCEMENTS (wf_announcements)
// ============================================================================
const mapAnn = r => ({ id: r.id, authorName: r.author_name, audience: r.audience || {}, channels: r.channels || [], body: r.body, sentAt: r.sent_at, createdAt: r.created_at });
export async function loadAnnouncements(locationId) {
  if (isMock || !supabase) return lsGet('announce');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_announcements').select('*').eq('location_id', locationId).order('created_at', { ascending: false }).limit(100);
  if (error) { console.warn('[wf] loadAnnouncements:', error.message); return []; }
  return (data || []).map(mapAnn);
}
export async function saveAnnouncement(ann, locationId, orgId, authorName) {
  if (isMock || !supabase) return lsUpsert('announce', { ...ann, createdAt: new Date().toISOString() });
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, author_name: authorName || null, audience: ann.audience || {}, channels: ann.channels || ['inApp'], body: ann.body, sent_at: new Date().toISOString() };
  const { data, error } = await supabase.from('wf_announcements').insert(row).select().single();
  if (error) throw new Error(error.message);
  return mapAnn(data);
}

/** Who an announcement is addressed to: the stored audience jsonb resolved
 *  against the location's staff. `{}` / `{kind:'all'}` means everyone. Pure, so
 *  the composer can show the recipient count BEFORE the operator hits Send. */
export function announcementRecipients(audience, staff) {
  // 5.12.168: a person on hold is not texted either (only leavers were left out).
  const list = (staff || []).filter(s => s && s.status !== 'leaver' && s.status !== 'onHold');
  const a = audience || {};
  if (!a.kind || a.kind === 'all') return list;
  if (a.kind === 'section') return list.filter(s => (s.sectionIds || []).includes(a.value));
  if (a.kind === 'role') return list.filter(s => s.role === a.value);
  return list;
}

/** Text an announcement to everyone in its audience who has a usable mobile.
 *
 *  Until v5.5.989 the SMS channel was a lie: the screen offered the toggle, the
 *  chosen channels were written to the row, and nothing was ever sent. This is
 *  the send. It never throws — the announcement row is already committed by the
 *  time this runs, so a texting failure must not read as "nothing was posted" —
 *  and it returns a per-recipient tally so the screen can report what actually
 *  happened instead of an unconditional "sent". */
export async function sendAnnouncementSms(ann, staff, locationId, venueName) {
  const recipients = announcementRecipients(ann?.audience, staff);
  const reachable = recipients.filter(s => toE164(s.mobile, siteCurrency(locationId) || undefined));
  const noMobile = recipients.length - reachable.length;
  const tally = { sent: 0, failed: 0, noMobile, total: recipients.length, notTexted: '' };
  if (!reachable.length) return tally;
  const body = `${venueName ? `${venueName}: ` : ''}${ann?.body || ''}`;
  // In parallel — a 30-person team sent one at a time is 30× a single send's latency.
  const results = await Promise.allSettled(reachable.map(s =>
    sendStaffSms(s.mobile, body, locationId, 'announcement', ann?.id || null)
  ));
  // A US person who has not turned texts on is named to the manager, not counted as a fault.
  const refused = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value?.ok) { tally.sent++; return; }
    const error = r.status === 'rejected' ? r.reason?.message : null;
    if (notTextedWords([{ name: reachable[i].name, error }])) refused.push({ name: reachable[i].name, error }); else tally.failed++;
  });
  tally.notTexted = notTextedWords(refused);
  return tally;
}

// ============================================================================
// TRAINING (wf_training_modules + wf_training_assignments) — v5.5.999
// A module is a course built in the BO; an assignment is one module for one
// person. Staff tick tasks from the staff app via the staff-portal fn (server-
// stamped); the BO reads/builds/assigns here under normal location RLS.
// ============================================================================
const mapModule = r => ({
  id: r.id, name: r.name, description: r.description || '',
  content: r.content || '',
  attachments: Array.isArray(r.attachments) ? r.attachments : [],
  tasks: Array.isArray(r.tasks) ? r.tasks : [], dueDays: r.due_days ?? 14,
  status: r.status, source: r.source,
  autoAssign: !!r.auto_assign, autoAssignRoles: r.auto_assign_roles || [],
  createdAt: r.created_at,
});
/** Upload one training material to the private wf-documents bucket. Staff open
 *  it via short-lived signed URLs served by the staff-portal fn — the raw path
 *  never reaches the staff client. */
export async function uploadTrainingFile(file, locationId) {
  if (isMock || !supabase || !locationId) return { path: null, name: file?.name || null };
  const ext = (String(file.name).split('.').pop() || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '');
  const safe = String(file.name).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 60) || 'material';
  const path = `${locationId}/training/${Date.now()}-${safe}.${ext}`;
  const { error } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw new Error(error.message);
  return { path, name: file.name };
}
export async function loadTrainingModules(locationId) {
  if (isMock || !supabase) return lsGet('train_mods');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_training_modules').select('*')
    .eq('location_id', locationId).neq('status', 'archived').order('created_at', { ascending: false });
  if (error) { console.warn('[wf] loadTrainingModules:', error.message); return []; }
  return (data || []).map(mapModule);
}
export async function saveTrainingModule(mod, locationId, orgId) {
  if (isMock || !supabase) return lsUpsert('train_mods', mod);
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, name: mod.name,
    description: mod.description || null,
    content: mod.content || null,
    attachments: (mod.attachments || []).filter(a => a && a.path),
    tasks: (mod.tasks || []).filter(t => t && t.title),
    due_days: Math.min(365, Math.max(1, parseInt(mod.dueDays, 10) || 14)),
    status: mod.status || 'active', source: mod.source || 'manual',
    auto_assign: !!mod.autoAssign, auto_assign_roles: mod.autoAssignRoles || [],
    updated_at: new Date().toISOString(),
  };
  const real = mod.id && !String(mod.id).startsWith('tmp-') && !String(mod.id).startsWith('wf-');
  if (real) row.id = mod.id;
  const q = real ? supabase.from('wf_training_modules').upsert(row, { onConflict: 'id' }) : supabase.from('wf_training_modules').insert(row);
  const { data, error } = await q.select().single();
  checkWrite('training module', error);
  return mapModule(data);
}
export async function archiveTrainingModule(id) {
  if (isMock || !supabase) return lsDelete('train_mods', id);
  const { error } = await supabase.from('wf_training_modules').update({ status: 'archived' }).eq('id', id);
  checkWrite('training module', error);
}
const mapAssignment = r => ({
  id: r.id, moduleId: r.module_id, staffId: r.staff_id,
  assignedAt: r.assigned_at, dueDate: r.due_date,
  tasksDone: Array.isArray(r.tasks_done) ? r.tasks_done : [],
  completedAt: r.completed_at, status: r.status,
});
export async function loadTrainingAssignments(locationId) {
  if (isMock || !supabase) return lsGet('train_assign');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_training_assignments').select('*').eq('location_id', locationId);
  if (error) { console.warn('[wf] loadTrainingAssignments:', error.message); return []; }
  return (data || []).map(mapAssignment);
}
/** Assign a module to a set of people. Already-assigned pairs are skipped
 *  (unique on module+staff), so re-assigning is safe and idempotent. */
export async function assignTraining(module, staffIds, locationId, orgId, assignedBy) {
  if (isMock || !supabase) return { assigned: staffIds.length };
  const org = await resolveOrgForLocation(locationId, orgId);
  const due = new Date(); due.setDate(due.getDate() + (module.dueDays || 14));
  const rows = (staffIds || []).map(sid => ({
    location_id: locationId, org_id: org, module_id: module.id, staff_id: sid,
    due_date: due.toISOString().slice(0, 10), assigned_by: assignedBy || null,
  }));
  if (!rows.length) return { assigned: 0 };
  const { error } = await supabase.from('wf_training_assignments')
    .upsert(rows, { onConflict: 'module_id,staff_id', ignoreDuplicates: true });
  checkWrite('training assignment', error);
  return { assigned: rows.length };
}
/** New-starter hook: assign every active auto-assign module that matches this
 *  person's position. Called when onboarding starts. Best-effort by design. */
export async function autoAssignTraining(member, locationId, orgId, assignedBy) {
  if (isMock || !supabase || !member?.id) return { assigned: 0 };
  const mods = (await loadTrainingModules(locationId)).filter(m =>
    m.status === 'active' && m.autoAssign &&
    (!m.autoAssignRoles.length || m.autoAssignRoles.includes(member.role)));
  let n = 0;
  for (const m of mods) { await assignTraining(m, [member.id], locationId, orgId, assignedBy); n++; }
  return { assigned: n };
}

// ============================================================================
// SALES FORECAST (wf_sales_forecast) + ACTUAL sales (closed_checks)
// ============================================================================
export async function loadForecast(locationId, fromIso, toIso) {
  if (isMock || !supabase) { const a = lsGet('forecast'); const m = {}; a.forEach(r => { m[r.date] = Number(r.amount || 0); }); return m; }
  if (!locationId) return {};
  // v5.11.96 (multi site stock Drop 3): the reason and who edited a day come too (the Forecast screen
  // writes them; the rota shows the reason under the amount). A database before Drop 3 has neither
  // column, so the read is asked again without them and every reason reads as null.
  const read = (cols) => {
    let q = supabase.from('wf_sales_forecast').select(cols).eq('location_id', locationId);
    if (fromIso) q = q.gte('forecast_date', fromIso);
    if (toIso) q = q.lte('forecast_date', toIso);
    return q;
  };
  let { data, error } = await read('forecast_date, amount, reason, edited_by_name');
  if (error && /reason|edited_by_name|column/i.test(error.message || '')) ({ data, error } = await read('forecast_date, amount'));
  if (error) { console.warn('[wf] loadForecast:', error.message); return {}; }
  const m = {}; (data || []).forEach(r => { m[r.forecast_date] = Number(r.amount || 0); });
  // the reasons ride on the map out of sight (not enumerable), so every sum of the map is unchanged
  const reasons = {}; (data || []).forEach(r => { reasons[r.forecast_date] = { reason: r.reason ?? null, editedByName: r.edited_by_name ?? null }; });
  Object.defineProperty(m, 'reasons', { value: reasons, enumerable: false });
  return m;
}
export async function saveForecast(dateIso, amount, locationId, orgId) {
  if (isMock || !supabase) { const a = lsGet('forecast').filter(r => r.date !== dateIso); a.push({ id: dateIso, date: dateIso, amount }); lsSet('forecast', a); return; }
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = { location_id: locationId, org_id: org, forecast_date: dateIso, amount: Number(amount) || 0 };
  const { error } = await supabase.from('wf_sales_forecast').upsert(row, { onConflict: 'location_id,forecast_date' });
  checkWrite('sales forecast', error);
}
/** Actual revenue per day (YYYY-MM-DD → £) from closed_checks (excludes voids). */
/**
 * Daily sales totals over a long range (the learned forecast reads 8 weeks). Paged: one
 * request returns at most 1000 checks, and a busy venue closes far more than that in 8 weeks.
 */
// 5.12.355: a food hall office site sells nothing; its takings are the rent from its kitchens
// (src/lib/foodHall/officeRent.js, the database's food_hall_office_rent), so its rota and labour %
// are measured against the rent. Added onto each business day here; any other site: nothing added
// (one cheap look, remembered). A rent read that fails adds nothing and is logged.
async function withOfficeRent(m, locationId, fromIso, toIso) {
  const r = await loadOfficeRentDays(locationId, fromIso, toIso);
  for (const [day, amount] of Object.entries(r.days)) m[day] = Math.round(((m[day] || 0) + amount) * 100) / 100;
  // A failed read is said on the screen (never rent of 0): not one of the days, so not enumerable.
  if (r.error) Object.defineProperty(m, 'rentError', { value: r.error, enumerable: false });
  return m;
}

/**
 * 5.12.355: a food hall office site's rent per business day, { days: { iso: amount }, office, error }.
 * Any other site: no days. error is 'Hall rent could not be read' when the read failed.
 */
export async function loadOfficeRentDays(locationId, fromIso, toIso) {
  const out = { days: {}, office: false, error: null };
  if (isMock || !supabase || !locationId) return out;
  try {
    const r = await officeRentFor(supabase, [String(locationId)], String(fromIso).slice(0, 10), String(toIso).slice(0, 10));
    if (r.error) { console.warn('[wf] food hall rent left out:', r.error); return { ...out, error: HALL_RENT_UNREAD }; }
    const office = r.offices?.[String(locationId)];
    if (!office) return out;
    for (const [day, v] of Object.entries(office.days || {})) if (v.rentPence) out.days[day] = v.rentPence / 100;
    return { ...out, office: true };
  } catch (e) {
    console.warn('[wf] food hall rent left out:', e?.message);
    return { ...out, error: HALL_RENT_UNREAD };
  }
}

export async function loadSalesHistory(locationId, fromIso, toIso) {
  if (isMock || !supabase || !locationId) return {};
  const m = {}; const PAGE = 1000;
  for (let from = 0; from < 80000; from += PAGE) {
    const { data, error } = await supabase.from('closed_checks')
      .select('total, closed_at, status')
      .eq('location_id', String(locationId))
      .gte('closed_at', `${fromIso}T00:00:00`).lte('closed_at', `${toIso}T23:59:59`)
      .neq('status', 'voided').order('closed_at', { ascending: true }).range(from, from + PAGE - 1);
    if (error) { console.warn('[wf] loadSalesHistory:', error.message); break; }
    (data || []).forEach(c => {
      const d = new Date(c.closed_at);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      m[iso] = (m[iso] || 0) + (Number(c.total) || 0);
    });
    if (!data || data.length < PAGE) break;
  }
  return withOfficeRent(m, locationId, fromIso, toIso);
}

export async function loadActualSales(locationId, fromIso, toIso) {
  if (isMock || !supabase || !locationId) return {};
  const { data, error } = await supabase.from('closed_checks')
    .select('total, closed_at, status')
    .eq('location_id', String(locationId))
    .gte('closed_at', `${fromIso}T00:00:00`).lte('closed_at', `${toIso}T23:59:59`)
    .neq('status', 'voided');
  if (error) { console.warn('[wf] loadActualSales:', error.message); return {}; }
  const m = {};
  (data || []).forEach(c => {
    const d = new Date(c.closed_at);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    m[iso] = (m[iso] || 0) + (Number(c.total) || 0);
  });
  return withOfficeRent(m, locationId, fromIso, toIso);
}

/**
 * Real tip pool from the POS for a period, mirroring the Tips report:
 * card tips (non-cash) + service charge are the troncable pool; cash tips are
 * shown for context. Excludes voided checks. Returns money rounded to 2dp.
 *
 * v5.6.79 (#108) — REFUNDED TIPS AND SERVICE ARE NOW NETTED OFF.
 *
 * This is the tronc clawback. `wf_tronc_lines` is not fed from checks directly:
 * `workforce-compute tronc.run` distributes a POOL NUMBER, and that number comes
 * from here — this function suggests it and WfTronc pre-fills the box with it. So
 * the pool was the venue's gross tips for the week, refunds and all.
 *
 * Which meant that once a tip became refundable (it never was before v5.6.79), a
 * refunded tip would be handed back to the customer AND still shared out to staff
 * — the venue paying it twice out of its own pocket. Netting it off here is the
 * safe, correct fix, and it needs no server-side run: it lands in the operator's
 * suggested pool before the run is created, rather than trying to unpick payouts
 * afterwards.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO: it cannot claw back a tronc run that has
 * ALREADY been run and paid. `wf_tronc_runs` is immutable once past 'draft' and
 * unpicking a paid distribution is a payroll decision, not a POS one. A refund
 * landing after that week's run shows up in `refundedTips` so the operator can
 * see it and adjust the next pool by hand.
 */
export async function loadTipPool(locationId, fromIso, toIso) {
  const empty = { cardTips: 0, cashTips: 0, serviceCharge: 0, suggestedPool: 0, totalTips: 0, refundedTips: 0, refundedService: 0 };
  if (isMock || !supabase || !locationId) return empty;
  const { data, error } = await supabase.from('closed_checks')
    .select('tip, service, method, closed_at, status, refunds')
    .eq('location_id', String(locationId))
    .gte('closed_at', `${fromIso}T00:00:00`).lte('closed_at', `${toIso}T23:59:59`)
    .neq('status', 'voided');
  if (error) { console.warn('[wf] loadTipPool:', error.message); return empty; }
  let cardTips = 0, cashTips = 0, serviceCharge = 0, refundedTips = 0, refundedService = 0;
  (data || []).forEach(c => {
    const isCash = (c.method || '').toLowerCase() === 'cash';
    // Refunds written before v5.6.79 carry no tipAmount/serviceAmount because no
    // tip could be refunded then — reading a missing split as zero is exactly
    // right for them, so historical weeks are unchanged.
    let rTip = 0, rSvc = 0;
    for (const r of (Array.isArray(c.refunds) ? c.refunds : [])) {
      rTip += Number(r?.tipAmount) || 0;
      rSvc += Number(r?.serviceAmount) || 0;
    }
    const tip = Math.max(0, (Number(c.tip) || 0) - rTip);
    if (isCash) cashTips += tip; else { cardTips += tip; refundedTips += rTip; }
    serviceCharge += Math.max(0, (Number(c.service) || 0) - rSvc);
    refundedService += rSvc;
  });
  const r2 = n => Math.round(n * 100) / 100;
  return {
    cardTips: r2(cardTips), cashTips: r2(cashTips), serviceCharge: r2(serviceCharge),
    suggestedPool: r2(cardTips + serviceCharge), totalTips: r2(cardTips + cashTips),
    refundedTips: r2(refundedTips), refundedService: r2(refundedService),
  };
}

// ============================================================================
// AUDIT (wf_audit — client writes non-financial events; financial chain is server-side)
// ============================================================================
export async function logAudit(entry, locationId, orgId, actor) {
  if (isMock || !supabase || !locationId) return;
  const org = await resolveOrgForLocation(locationId, orgId);
  const row = {
    location_id: locationId, org_id: org, actor_id: actor?.id || null, actor_name: actor?.name || null,
    action: entry.action, entity: entry.entity || null, entity_id: entry.entityId || null,
    amount: entry.amount ?? null, currency: entry.currency || null, reason: entry.reason || null,
    before: entry.before || null, after: entry.after || null,
  };
  const { error } = await supabase.from('wf_audit').insert(row);
  // Deliberately does NOT throw: the audit row is a record OF a business write
  // that has already landed, so throwing here would make a successful publish
  // report as failed. It does go up on the saveHealth banner — an audit trail
  // that silently misses entries is worse than no audit trail.
  reportSave('audit trail', error || null);
  return !error;
}

// ── v5.5.970 — Future-dated pay rate changes (wf_rate_changes) ───────────────
// Scheduled intents applied to the live rate card on their effective date by
// apply_due_wf_rate_changes() (pg_cron daily + lazily from the rates screen).
// The rota resolves rates date-aware against the 'scheduled' rows via
// labour.resolveRateOn so future weeks stamp the correct rate at publish.

const mapRateChange = (r) => ({
  id: r.id, targetKind: r.target_kind, roleKey: r.role_key, staffId: r.staff_id,
  newRate: r.new_rate != null ? Number(r.new_rate) : null,
  newSalaryAnnual: r.new_salary_annual != null ? Number(r.new_salary_annual) : null,
  effectiveFrom: r.effective_from, status: r.status, note: r.note || '',
  appliedAt: r.applied_at, createdAt: r.created_at, createdBy: r.created_by || null,
});

export async function loadRateChanges(locationId) {
  if (isMock || !supabase) return lsGet('rateChanges');
  if (!locationId) return [];
  const { data, error } = await supabase.from('wf_rate_changes')
    .select('*').eq('location_id', locationId)
    .order('effective_from', { ascending: true });
  if (error) { console.warn('[wf] loadRateChanges:', error.message); return []; }
  return (data || []).map(mapRateChange);
}

export async function scheduleRateChange(change, locationId, orgId, createdBy) {
  if (isMock || !supabase) {
    const list = lsGet('rateChanges');
    const row = { id: 'rc-' + Date.now(), status: 'scheduled', createdAt: new Date().toISOString(), ...change };
    lsSet('rateChanges', [...list, row]);
    return row;
  }
  const org = await resolveOrgForLocation(locationId, orgId);
  const { data, error } = await supabase.from('wf_rate_changes').insert({
    location_id: locationId, org_id: org,
    target_kind: change.targetKind, role_key: change.roleKey || null, staff_id: change.staffId || null,
    new_rate: change.newRate ?? null, new_salary_annual: change.newSalaryAnnual ?? null,
    effective_from: change.effectiveFrom, note: change.note || null, created_by: createdBy || null,
  }).select().single();
  if (error) throw new Error(error.message);
  return mapRateChange(data);
}

export async function cancelRateChange(id) {
  if (isMock || !supabase) {
    lsSet('rateChanges', lsGet('rateChanges').map(r => r.id === id ? { ...r, status: 'cancelled' } : r));
    return;
  }
  const { error } = await supabase.from('wf_rate_changes')
    .update({ status: 'cancelled' }).eq('id', id).eq('status', 'scheduled');
  if (error) throw new Error(error.message);
}

// Lazy same-day apply: cron runs 03:05, but a change scheduled for TODAY after
// that should land the moment the rates screen opens. Idempotent server-side.
export async function applyDueRateChanges() {
  if (isMock || !supabase) return 0;
  const { data, error } = await supabase.rpc('apply_due_wf_rate_changes');
  if (error) { console.warn('[wf] applyDueRateChanges:', error.message); return 0; }
  return Number(data) || 0;
}

/**
 * v5.8.21: a manager clocks a member of staff out from Back Office. Goes through
 * manager-approve (the signed-in Back Office user is the accountable operator)
 * which runs the real clock-out in workforce-clock, so hours/breaks/pay are
 * computed exactly as if the person had pressed Clock out themselves.
 */
export async function managerClockOut(locationId, timesheetId) {
  if (isMock || !supabase) { const a = lsGet('timesheets'); const i = a.findIndex(x => x.id === timesheetId); if (i >= 0) { a[i] = { ...a[i], clock_out: new Date().toISOString() }; lsSet('timesheets', a); } return { ok: true }; }
  const { data, error } = await supabase.functions.invoke('manager-approve', {
    body: { action: 'timesheet.clock_out', ops_location_id: locationId, target_id: timesheetId },
  });
  if (error) { let b = null; try { b = await error.context?.json?.(); } catch { /* keep */ } throw new Error(b?.error || error.message || 'Clock out failed'); }
  if (data?.error) throw new Error(data.error);
  return data;
}

// ============================================================================
// 5.12.148: PAYROLL EMPLOYERS (wf_employers, wf_venue_settings.employer_id, wf_payroll_ids;
// SQL 20261224a). The legal company that pays a site's staff. Rules in
// supabase/functions/_shared/payrollEmployers.js.
// ============================================================================
const mapEmployer = (r) => ({
  id: r.id, orgId: r.org_id, legalName: r.legal_name, country: r.country, taxRef: r.tax_ref || null,
  accountsOfficeRef: r.accounts_office_ref || null, payrollProvider: r.payroll_provider || 'none',
  providerName: r.provider_name || null, archived: !!r.archived,
});
/** True when the error says the employer tables are not there yet (SQL 20261224a not run). */
export function employersMissing(error) {
  const m = `${error?.code || ''} ${error?.message || ''}`;
  return /wf_employers|wf_payroll_ids|employer_id/.test(m) && /42P01|42703|PGRST20[0-9]|does not exist|schema cache|Could not find/i.test(m);
}
/** The organisation's employers, or null when SQL 20261224a is not run yet. */
export async function loadEmployers(orgId) {
  if (isMock || !supabase || !orgId) return [];
  const { data, error } = await supabase.from('wf_employers').select('*').eq('org_id', orgId).eq('archived', false).order('legal_name');
  if (error) { if (employersMissing(error)) return null; throw new Error(error.message); }
  return (data || []).map(mapEmployer);
}
/** Add or change an employer (already cleaned by cleanEmployer). */
export async function saveEmployer(emp, orgId) {
  const row = {
    org_id: orgId, legal_name: emp.legalName, country: emp.country, tax_ref: emp.taxRef ?? null,
    accounts_office_ref: emp.accountsOfficeRef ?? null, payroll_provider: emp.payrollProvider || 'none',
    provider_name: emp.providerName ?? null, updated_at: new Date().toISOString(),
  };
  const q = emp.id
    ? supabase.from('wf_employers').update(row).eq('id', emp.id).eq('org_id', orgId)
    : supabase.from('wf_employers').insert(row);
  const { data, error } = await q.select().single();
  if (error) throw new Error(error.message);
  return mapEmployer(data);
}
/** Every site of the organisation with its employer and pay period (for the checks). */
export async function loadOrgPayrollSites(orgId) {
  if (isMock || !supabase || !orgId) return [];
  const [{ data: locs, error: lErr }, { data: vs, error: vErr }] = await Promise.all([
    supabase.from('locations').select('id, name, currency').eq('org_id', orgId).order('name'),
    supabase.from('wf_venue_settings').select('location_id, employer_id, pay_period_type, pay_period_start_day, pay_period_anchor, pay_day').eq('org_id', orgId),
  ]);
  if (lErr) throw new Error(lErr.message);
  if (vErr) { if (employersMissing(vErr)) return null; throw new Error(vErr.message); }
  const by = new Map((vs || []).map((r) => [r.location_id, r]));
  return (locs || []).map((l) => {
    const v = by.get(l.id) || {};
    return { id: l.id, name: l.name, currency: l.currency || null, employerId: v.employer_id || null,
      payPeriodType: v.pay_period_type || null, payPeriodStartDay: v.pay_period_start_day ?? null,
      payPeriodAnchor: v.pay_period_anchor || null, payDay: v.pay_day ?? null };
  });
}
/** Set (or clear) the employer of one site. Its own writer: the settings save never touches it. */
export async function setSiteEmployer(locationId, orgId, employerId) {
  const org = await resolveOrgForLocation(locationId, orgId);
  const { error } = await supabase.from('wf_venue_settings')
    .upsert({ location_id: locationId, org_id: org, employer_id: employerId || null, updated_at: new Date().toISOString() }, { onConflict: 'location_id' });
  if (error) throw new Error(error.message);
}
/** Payroll IDs at one employer: Map person_key -> { payrollNumber, xeroEmployeeId, qboEmployeeId }. */
export async function loadPayrollIds(employerId) {
  if (isMock || !supabase || !employerId) return new Map();
  const { data, error } = await supabase.from('wf_payroll_ids').select('person_key, payroll_number, xero_employee_id, qbo_employee_id').eq('employer_id', employerId);
  if (error) { if (employersMissing(error)) return new Map(); throw new Error(error.message); }
  return new Map((data || []).map((r) => [r.person_key, { payrollNumber: r.payroll_number || '', xeroEmployeeId: r.xero_employee_id || null, qboEmployeeId: r.qbo_employee_id || null }]));
}
/**
 * 5.12.268: give every current person at this site an employee number, by itself. A number typed on
 * the person (Payroll employee ID) is kept; anyone with none gets the next free one at the site's
 * employer. Only ever fills a blank, so a number is never changed here. Returns Map personKey -> number
 * (empty when the site has no employer yet).
 */
export async function ensureSitePayrollNumbers(locationId, orgId, staffList = []) {
  if (isMock || !supabase || !locationId) return new Map();
  const { data: vs, error: vErr } = await supabase.from('wf_venue_settings').select('employer_id, org_id').eq('location_id', locationId).maybeSingle();
  if (vErr) { if (employersMissing(vErr)) return new Map(); throw new Error(vErr.message); }
  const employerId = vs?.employer_id;
  if (!employerId) return new Map();
  const org = vs.org_id || orgId;
  const ids = await loadPayrollIds(employerId);
  const current = (staffList || []).filter((x) => x && x.status !== 'leaver' && personKey(x) && !String(x.id).startsWith('tmp-'));
  const numbers = {};
  ids.forEach((v, k) => { if (v.payrollNumber) numbers[k] = v.payrollNumber; });
  const rows = [];
  for (const x of current) {   // a number already typed on the person is their number
    const k = personKey(x); const typed = String(x.payrollEmployeeId || '').trim();
    if (!numbers[k] && typed) { numbers[k] = typed; rows.push({ personKey: k, payrollNumber: typed }); }
  }
  const made = payrollNumberPlan(current.map((x) => ({ key: personKey(x), name: x.name, startDate: x.startDate })), numbers,
    (staffList || []).map((x) => x?.payrollEmployeeId).filter(Boolean));
  rows.push(...made);
  if (rows.length) {
    const now = new Date().toISOString();
    const fresh = rows.filter((r) => !ids.has(r.personKey)).map((r) => ({ org_id: org, employer_id: employerId, person_key: r.personKey, payroll_number: r.payrollNumber, updated_at: now }));
    if (fresh.length) {
      const { error } = await supabase.from('wf_payroll_ids').upsert(fresh, { onConflict: 'employer_id,person_key', ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    }
    for (const r of rows.filter((x) => ids.has(x.personKey))) {
      const { error } = await supabase.from('wf_payroll_ids').update({ payroll_number: r.payrollNumber, updated_at: now })
        .eq('employer_id', employerId).eq('person_key', r.personKey).is('payroll_number', null);
      if (error) throw new Error(error.message);
    }
  }
  const after = rows.length ? await loadPayrollIds(employerId) : ids;
  const out = new Map();
  after.forEach((v, k) => { if (v.payrollNumber) out.set(k, v.payrollNumber); });
  // Show it on the person too (Staff, Payroll employee ID), where that is still blank.
  for (const x of current) {
    const n = out.get(personKey(x));
    if (!n || String(x.payrollEmployeeId || '').trim()) continue;
    const { error } = await supabase.from('wf_staff').update({ payroll_employee_id: n }).eq('id', x.id).is('payroll_employee_id', null);
    if (error) console.warn('[wf] employee number on the person:', error.message);
  }
  return out;
}
/** A number changed by hand on the person (Staff, Payroll employee ID) becomes their number at the site's employer. */
export async function setSitePayrollNumber(locationId, orgId, staffMember) {
  const number = String(staffMember?.payrollEmployeeId || '').trim();
  const key = personKey(staffMember);
  if (isMock || !supabase || !locationId || !key || !number) return;
  const { data: vs } = await supabase.from('wf_venue_settings').select('employer_id, org_id').eq('location_id', locationId).maybeSingle();
  if (vs?.employer_id) await savePayrollNumbers(vs.employer_id, vs.org_id || orgId, [{ personKey: key, payrollNumber: number }]);
}
/** A number changed on the employer card shows on the person too. rows: [{ staffId, payrollNumber }]. */
export async function showPayrollNumbersOnPeople(rows = []) {
  if (isMock || !supabase) return;
  for (const r of rows) {
    const n = String(r.payrollNumber ?? '').trim().slice(0, 40);
    if (!r.staffId || !n) continue;
    const { error } = await supabase.from('wf_staff').update({ payroll_employee_id: n }).eq('id', r.staffId);
    if (error) console.warn('[wf] employee number on the person:', error.message);
  }
}
/** Save payroll numbers at one employer: rows [{ personKey, payrollNumber }]. A blank number is kept blank. */
export async function savePayrollNumbers(employerId, orgId, rows) {
  const clean = rows.filter((r) => r.personKey).map((r) => ({
    org_id: orgId, employer_id: employerId, person_key: r.personKey,
    payroll_number: String(r.payrollNumber ?? '').trim().slice(0, 40) || null, updated_at: new Date().toISOString(),
  }));
  if (!clean.length) return;
  const { error } = await supabase.from('wf_payroll_ids').upsert(clean, { onConflict: 'employer_id,person_key' });
  if (error) throw new Error(error.message);
}

// ============================================================================
// 5.12.149: TIPS PAID IN CASH (wf_tip_payouts, SQL 20261225a). Payroll's tip ledger
// (_shared/tipLedger.js) reports them as tips and takes them off what payroll pays.
// ============================================================================
/** Payouts in a pay period, newest first; null when SQL 20261225a is not run yet. */
export async function loadTipPayouts(locationId, fromIso, toIso) {
  if (isMock || !supabase || !locationId) return [];
  const { data, error } = await supabase.from('wf_tip_payouts').select('id, staff_id, amount, paid_on, note, created_at')
    .eq('location_id', locationId).gte('paid_on', fromIso).lte('paid_on', toIso).order('paid_on', { ascending: false }).limit(1000);
  if (error) {
    if (/wf_tip_payouts/.test(error.message || '') && /does not exist|schema cache|Could not find|42P01/i.test(`${error.code || ''} ${error.message || ''}`)) return null;
    throw new Error(error.message);
  }
  return (data || []).map((r) => ({ id: r.id, staffId: r.staff_id, amount: Number(r.amount), paidOn: r.paid_on, note: r.note || null }));
}
/** Record one payout (already checked by cleanTipPayout). */
export async function addTipPayout(p, locationId, orgId, userId) {
  const org = await resolveOrgForLocation(locationId, orgId);
  const { error } = await supabase.from('wf_tip_payouts').insert({ location_id: locationId, org_id: org, staff_id: p.staffId, amount: p.amount, paid_on: p.date, note: p.note || null, recorded_by: userId || null });
  if (error) throw new Error(error.message);
}
export async function deleteTipPayout(id) {
  const { error } = await supabase.from('wf_tip_payouts').delete().eq('id', id);
  if (error) throw new Error(error.message);
}
