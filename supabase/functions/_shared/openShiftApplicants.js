// supabase/functions/_shared/openShiftApplicants.js
//
// 5.12.174 (Mozz feedback, 30 Nov 2026): OPEN SHIFT APPLICANTS. At a venue where a manager approves
// claims, several people can ask for one open shift (20261227a). A manager sees them in the order
// they asked, with each one's pay rate and what the shift would cost with them on it, and picks one.
// Picking declines the rest (wf_swap_decide) and every one of them is told.
//
// One copy of the rules for Back Office (WfOpenShifts), the Manager app (manager-snapshot) and the
// staff app (staff-portal). PURE: imports only the pay premium rule.

import { plannedPremium } from './payPremiums.js';

/** "1st", "2nd", "3rd", "4th", "11th", "21st". */
export function placeWords(n) {
  const k = Math.max(1, Math.floor(Number(n) || 1));
  const teen = k % 100 >= 11 && k % 100 <= 13;
  const end = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[k % 10] || 'th');
  return `${k}${end}`;
}

/** When a request was asked: claimedAt, else createdAt (as an ISO string or ''). */
const askedAt = (r) => String(r?.claimedAt || r?.claimed_at || r?.createdAt || r?.created_at || '');

/**
 * The asks waiting on each OPEN shift, in the order they were asked.
 * @param {object[]} requests  live requests ({ id, shiftId, kind, status, toStaffId, claimedAt, createdAt })
 * @returns {Record<string, object[]>} shiftId -> [{ ...request, place }]
 */
export function applicantsByShift(requests) {
  const out = {};
  for (const r of requests || []) {
    if (!r || r.kind !== 'claim' || r.status !== 'pending' || !r.shiftId) continue;
    (out[r.shiftId] ||= []).push(r);
  }
  for (const k of Object.keys(out)) {
    out[k].sort((a, b) => askedAt(a).localeCompare(askedAt(b)) || String(a.id).localeCompare(String(b.id)));
    out[k] = out[k].map((r, i) => ({ ...r, place: i + 1 }));
  }
  return out;
}

/**
 * A person's hourly rate on a date: the Back Office rule (src/staff/labour.js resolveRateOn), so the
 * Manager app shows the same figure. A scheduled change for the person, then their own rate, then a
 * scheduled change for the position, then the position's rate, then the salary as an hourly figure.
 *   staff:   { id, rateOverride, contractedWeek }
 *   role:    { key, rate, salary, contractedWeek }
 *   changes: wf_rate_changes as { status, effectiveFrom, targetKind, staffId, roleKey, newRate, newSalaryAnnual }
 * @returns {{ rate:number, source:string }}
 */
export function applicantRate(staff, role, dateIso, changes) {
  const cw = (staff && staff.contractedWeek) || (role && role.contractedWeek) || 40;
  let base;
  if (staff && staff.rateOverride != null) base = { rate: Number(staff.rateOverride), source: 'override' };
  else if (role && role.rate != null) base = { rate: Number(role.rate), source: 'base' };
  else if (role && role.salary) base = { rate: role.salary / 52 / cw, source: 'salaried' };
  else base = { rate: 0, source: 'none' };
  if (!dateIso || !Array.isArray(changes) || !changes.length) return base;
  const due = changes.filter(c => c.status === 'scheduled' && c.effectiveFrom && c.effectiveFrom <= dateIso)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : a.effectiveFrom > b.effectiveFrom ? -1 : 0));
  const mine = staff ? due.find(c => c.targetKind === 'staff' && c.staffId === staff.id && c.newRate != null) : null;
  if (mine) return { rate: Number(mine.newRate), source: 'scheduled' };
  if (staff && staff.rateOverride != null) return base;
  const rc = role ? due.find(c => c.targetKind === 'role' && c.roleKey === role.key) : null;
  if (rc && rc.newRate != null) return { rate: Number(rc.newRate), source: 'scheduled' };
  if (rc && rc.newSalaryAnnual != null) return { rate: Number(rc.newSalaryAnnual) / 52 / cw, source: 'scheduled' };
  return base;
}

/** Paid hours of a planned shift: its span less its break. */
export function plannedHours(sh) {
  const toM = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const s = toM(sh?.start); let f = toM(sh?.finish); if (f <= s) f += 1440;
  return Math.max(0, (f - s - (Number(sh?.breakMins) || 0)) / 60);
}

/**
 * What the shift costs with this person on it: hours x rate plus the venue's pay premiums (the rota's
 * rule; with no premiums set it adds nothing). Rounded to the cent.
 */
export function applicantCost(sh, rate, { premiums = null, country = 'UK', eligible = true, source = 'base' } = {}) {
  const r = Number(rate) || 0;
  const base = plannedHours(sh) * r;
  const prem = premiums ? plannedPremium({ date: sh.date, start: sh.start, finish: sh.finish, breakMins: sh.breakMins }, r, premiums,
    { country, eligible, hourly: source !== 'salaried' }).pay : 0;
  return Math.round((base + prem) * 100) / 100;
}

/** The lowest cost applicant's id, or null when there is no clear lowest (none, or a tie). */
export function cheapestApplicant(list) {
  const priced = (list || []).filter(a => Number.isFinite(a?.cost) && a.cost > 0);
  if (priced.length < 2) return null;
  const min = Math.min(...priced.map(a => a.cost));
  const at = priced.filter(a => Math.abs(a.cost - min) < 0.005);
  return at.length === 1 ? at[0].id : null;
}

/** "Mon 30 Nov, 14:05" (UK) or "Mon, Nov 30, 2:05 PM" (US), on the venue's clock. */
export function askedWords(iso, tz, country = 'UK') {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(country === 'US' ? 'en-US' : 'en-GB', { timeZone: tz || undefined, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hourCycle: country === 'US' ? 'h12' : 'h23' }).format(d);
  } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
}
