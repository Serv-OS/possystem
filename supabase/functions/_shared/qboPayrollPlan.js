// supabase/functions/_shared/qboPayrollPlan.js (5.12.267)
//
// QuickBooks payroll, direct (Peter, 9 Dec 2026: "we need a full payroll integration ... no third
// parties"). The pure rules for the two things Intuit's Accounting API lets an app do for payroll:
//
//   1. THE EMPLOYEE RECORD: create it when a person starts, keep it in step, mark it when they
//      leave. Fields read first hand from Intuit's Employee page on 9 Dec 2026: GivenName,
//      FamilyName, PrimaryAddr, PrimaryEmailAddr, PrimaryPhone, Mobile, BirthDate, HiredDate,
//      ReleasedDate, EmployeeNumber. With QuickBooks Payroll on, the address must carry city,
//      state and ZIP, DisplayName is read only, and Title, Suffix, PrintOnCheckName and BillRate
//      are refused.
//   2. HOURS: one TimeActivity per person per day (NameOf Employee, EmployeeRef, TxnDate, Hours,
//      Minutes).
//
// NOT here, because Intuit has no field or call for it (the Employee page and the payroll
// mutations list, both read 9 Dec 2026): bank details, W-4 tax details, pay rate, pay schedule,
// tips, and running the pay run. Those are entered in QuickBooks.
//
// Server: supabase/functions/qbo-payroll. Tests: src/lib/qboPayrollPlan.test.js.

import { timesheetLines } from './xeroPayrollPlan.js';
import { nextPayrollNumbers } from './payrollEmployers.js';

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 'Maria de la Cruz' -> { given: 'Maria', family: 'de la Cruz' }. One word is the given name. */
export function splitName(name) {
  const parts = clean(name, 200).split(' ').filter(Boolean);
  if (!parts.length) return { given: '', family: '' };
  if (parts.length === 1) return { given: parts[0], family: '' };
  return { given: parts[0], family: parts.slice(1).join(' ') };
}

/**
 * A US address typed on one or several lines, read into QuickBooks' parts. It must end with the
 * state and the ZIP: '7640 S Union Park Ave, Midvale, UT 84047'. Returns null when it does not, so
 * the screen can ask for it to be put right (never a guess sent to a payroll record).
 */
// 5.12.270: the address finder in Workforce, Staff writes the state in full ("San Mateo, California
// 94404") and may end with the country. Both are read, so an address picked from the finder is
// never refused.
const US_STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};
const STATE_CODES = new Set(Object.values(US_STATES));
/** 'California' or 'ca' -> 'CA'; anything that is not a US state -> null. */
export function usStateCode(text) {
  const t = String(text ?? '').trim().replace(/\./g, '').replace(/\s+/g, ' ');
  if (/^[A-Za-z]{2}$/.test(t)) return STATE_CODES.has(t.toUpperCase()) ? t.toUpperCase() : null;
  return US_STATES[t.toLowerCase()] || null;
}
const COUNTRY_TAIL = /^(usa|us|u\.s\.a\.|u\.s\.|united states|united states of america)$/i;

export function usAddress(text) {
  const flat = String(text ?? '').replace(/\r/g, '').split(/\n|,/).map((s) => s.trim()).filter(Boolean);
  while (flat.length > 1 && COUNTRY_TAIL.test(flat[flat.length - 1])) flat.pop();
  if (flat.length < 2) return null;
  // The last part ends with the ZIP. Before it: the state alone, or the city then the state.
  const m = /^(.*?)\s*(\d{5}(?:-\d{4})?)$/.exec(flat[flat.length - 1]);
  if (!m) return null;
  const zip = m[2];
  const before = m[1].trim();
  let city = null, state = null, lines = null;
  if (!before) {
    // 'Midvale, UT, 84047': the state is its own part.
    state = usStateCode(flat[flat.length - 2]); city = flat[flat.length - 3]; lines = flat.slice(0, -3);
  } else if (usStateCode(before)) {
    state = usStateCode(before); city = flat[flat.length - 2]; lines = flat.slice(0, -2);
  } else {
    // 'Midvale UT 84047' or 'Salt Lake City New York 10001': the longest state name at the end wins.
    const words = before.split(/\s+/);
    for (let n = Math.min(3, words.length - 1); n >= 1 && !state; n -= 1) {
      const code = usStateCode(words.slice(-n).join(' '));
      if (code) { state = code; city = words.slice(0, -n).join(' '); }
    }
    lines = flat.slice(0, -1);
  }
  if (!state || !city || !lines || !lines.length) return null;
  return {
    Line1: clean(lines[0], 500), ...(lines[1] ? { Line2: clean(lines.slice(1).join(', '), 500) } : {}),
    City: clean(city, 255), CountrySubDivisionCode: state, PostalCode: zip,
  };
}

/** A phone number as QuickBooks keeps it (free text, 21 characters at most). */
const phone = (v) => { const s = clean(v, 21); return s ? { FreeFormNumber: s } : null; };
const email = (v) => { const s = clean(v, 100); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? { Address: s } : null; };
const ymd = (v) => { const s = String(v ?? '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };

/**
 * What stops a person being made in QuickBooks, in plain words (empty = ready).
 *   person: { name, address }   payrollOn: the company has QuickBooks Payroll
 */
export function employeeGaps(person, { payrollOn = false } = {}) {
  const out = [];
  const { given, family } = splitName(person?.name);
  if (!given) out.push('They have no name.');
  else if (!family) out.push('QuickBooks needs a first and a last name. Add the last name in Workforce, Staff.');
  if (payrollOn && !usAddress(person?.address)) {
    out.push('QuickBooks Payroll needs their home address with city, state and ZIP, for example "12 Main St, Sandy, UT 84070". Put it right in Workforce, Staff.');
  }
  return out;
}

/**
 * The Employee body for QuickBooks.
 *   person: { name, address, email, mobile, dob, startDate, leaverDate, payrollNumber }
 *   existing: the QuickBooks Employee when updating ({ Id, SyncToken }), else null (create)
 * An update is sparse: only what ServOS knows is sent, so a detail typed in QuickBooks (bank, tax
 * forms, a middle name) is never blanked. A field ServOS holds empty is left out, never cleared.
 */
export function employeeBody(person, { payrollOn = false, existing = null } = {}) {
  const { given, family } = splitName(person?.name);
  const body = {};
  if (existing) { body.Id = String(existing.Id); body.SyncToken = String(existing.SyncToken ?? '0'); body.sparse = true; }
  if (given) body.GivenName = clean(given, 100);
  if (family) body.FamilyName = clean(family, 100);
  const addr = usAddress(person?.address);
  if (addr) body.PrimaryAddr = addr;
  else if (!payrollOn && clean(person?.address, 500)) body.PrimaryAddr = { Line1: clean(person.address, 500) };
  const em = email(person?.email); if (em) body.PrimaryEmailAddr = em;
  const mob = phone(person?.mobile); if (mob) { body.Mobile = mob; if (!existing) body.PrimaryPhone = mob; }
  const dob = ymd(person?.dob); if (dob) body.BirthDate = dob;
  const hired = ymd(person?.startDate); if (hired) body.HiredDate = hired;
  const left = ymd(person?.leaverDate); if (left) body.ReleasedDate = left;
  const num = clean(person?.payrollNumber, 100); if (num) body.EmployeeNumber = num;
  return body;
}

/**
 * 5.12.268: the employee number one person should carry, decided before they are sent.
 *   QuickBooks already has a number for them: that number is kept and copied into ServOS (unless
 *   somebody else in ServOS holds it). ServOS has one: it is sent. Neither: the next free number.
 *   book: { servos: { [number]: personKey }, quickbooks: [numbers on QuickBooks employees] }
 * Returns { number, save } where save means ServOS must keep it.
 */
export function employeeNumberFor(person, employee, book = {}) {
  const servos = book.servos || {};
  const mine = clean(person?.payrollNumber, 40);
  const theirs = clean(employee?.EmployeeNumber, 40);
  if (theirs && theirs !== mine && (!servos[theirs] || servos[theirs] === person?.key)) return { number: theirs, save: true };
  if (mine) return { number: mine, save: false };
  const [number] = nextPayrollNumbers([...Object.keys(servos), ...(book.quickbooks || [])], 1);
  return { number, save: true };
}

/** True when the QuickBooks record already says what ServOS would send (so nothing is sent). */
export function employeeInStep(person, employee) {
  if (!employee) return false;
  const want = employeeBody(person, { payrollOn: true, existing: employee });
  const same = (a, b) => norm(a) === norm(b);
  if (want.GivenName && !same(want.GivenName, employee.GivenName)) return false;
  if (want.FamilyName && !same(want.FamilyName, employee.FamilyName)) return false;
  if (want.PrimaryEmailAddr && !same(want.PrimaryEmailAddr.Address, employee.PrimaryEmailAddr?.Address)) return false;
  if (want.Mobile && !same(want.Mobile.FreeFormNumber, employee.Mobile?.FreeFormNumber)) return false;
  if (want.BirthDate && want.BirthDate !== String(employee.BirthDate || '').slice(0, 10)) return false;
  if (want.HiredDate && want.HiredDate !== String(employee.HiredDate || '').slice(0, 10)) return false;
  if (want.ReleasedDate && want.ReleasedDate !== String(employee.ReleasedDate || '').slice(0, 10)) return false;
  if (want.EmployeeNumber && !same(want.EmployeeNumber, employee.EmployeeNumber)) return false;
  if (want.PrimaryAddr) {
    const a = employee.PrimaryAddr || {};
    for (const k of ['Line1', 'City', 'CountrySubDivisionCode', 'PostalCode']) if (want.PrimaryAddr[k] && !same(want.PrimaryAddr[k], a[k])) return false;
  }
  return true;
}

/**
 * Suggest the QuickBooks employee for each ServOS person: the same first and last name, and the
 * same date of birth when both have one. Clear matches only; an employee is never suggested twice.
 *   people: [{ key, name, dob }]   employees: QuickBooks [{ Id, GivenName, FamilyName, BirthDate }]
 * Returns { [key]: { employeeId, how: 'name_dob' | 'name' } }.
 */
export function suggestQboMatches(people = [], employees = []) {
  const out = {};
  const taken = new Set();
  for (const p of people) {
    const { given, family } = splitName(p.name);
    if (!given || !family) continue;
    const same = employees.filter((e) => !taken.has(String(e.Id)) && norm(e.GivenName) === norm(given) && norm(e.FamilyName) === norm(family));
    const dob = ymd(p.dob);
    const byDob = dob ? same.filter((e) => String(e.BirthDate || '').slice(0, 10) === dob) : [];
    let pick = null, how = null;
    if (byDob.length === 1) { pick = byDob[0]; how = 'name_dob'; }
    else if (same.length === 1 && !(dob && same[0].BirthDate && String(same[0].BirthDate).slice(0, 10) !== dob)) { pick = same[0]; how = 'name'; }
    if (pick) { out[p.key] = { employeeId: String(pick.Id), how }; taken.add(String(pick.Id)); }
  }
  return out;
}

/**
 * One person's hours per venue day for a pay period, from APPROVED or paid timesheets only (the
 * same rule as the Xero sender): [{ date, hours }], the total, and how many are still pending.
 */
export function dayHours(sheets = [], { start, end }) {
  const tl = timesheetLines(sheets, { start, end, earningsRateID: null });
  return { days: tl.lines.map((l) => ({ date: l.date, hours: l.numberOfUnits })), hours: tl.hours, pending: tl.pending };
}

/** 7.75 hours -> { Hours: 7, Minutes: 45 } (QuickBooks takes whole hours and minutes). */
export function hoursMinutes(hours) {
  const mins = Math.max(0, Math.round((Number(hours) || 0) * 60));
  return { Hours: Math.floor(mins / 60), Minutes: mins % 60 };
}

/** The TimeActivity body for one person's hours on one day. */
export function timeActivityBody({ employeeId, date, hours, note = '' }) {
  return {
    NameOf: 'Employee', EmployeeRef: { value: String(employeeId) }, TxnDate: date,
    ...hoursMinutes(hours), BillableStatus: 'NotBillable',
    Description: clean(note || 'Hours from ServOS', 4000),
  };
}

/**
 * What to do so QuickBooks holds exactly this period's hours for a person.
 *   sent: what ServOS sent before, { [date]: { id, hours } }   days: [{ date, hours }] now
 * A day whose hours are unchanged is left alone; a changed day is taken out and sent again; a day
 * with no hours now is taken out. Nothing ServOS did not send is ever touched.
 */
export function hoursPlan(sent = {}, days = []) {
  const now = new Map(days.filter((d) => d.hours > 0).map((d) => [d.date, d.hours]));
  const create = [], remove = [], keep = [];
  for (const [date, prev] of Object.entries(sent || {})) {
    if (!prev?.id) continue;
    const h = now.get(date);
    if (h != null && Math.abs(h - Number(prev.hours)) < 0.005) keep.push({ date, id: String(prev.id), hours: h });
    else remove.push({ date, id: String(prev.id) });
  }
  const kept = new Set(keep.map((k) => k.date));
  for (const [date, hours] of now) if (!kept.has(date)) create.push({ date, hours });
  create.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { create, remove, keep };
}

/** What stops the send, in plain words (empty = ready). */
export function qboPayrollGaps({ employer, link }) {
  const out = [];
  if (!employer) out.push('Choose this site\'s employer first: Workforce, Workforce settings, Employer for payroll.');
  else if (employer.country !== 'US') out.push('Sending payroll to QuickBooks is for US employers. This site\'s employer is not set to the United States.');
  if (!link?.connection_id) out.push('This site is not connected to QuickBooks yet: Settings, QuickBooks (accounting), Connect.');
  return out;
}

// ── 5.12.281: PAY TO COPY INTO QUICKBOOKS ──────────────────────────────────────────────────────
// Intuit gives no software a way to set a pay rate, a salary or a job in QuickBooks Payroll
// (confirmed by Intuit Developer Support, read 10 Dec 2026). So ServOS keeps a list: for each
// person in QuickBooks, the pay ServOS holds, and whether someone has confirmed that QuickBooks
// holds the same. A new starter, and any change of rate, salary or job, opens a task until it is
// ticked "Done in QuickBooks". Peter, 10 Dec 2026: "pay rate updating it doesnt sync which is a
// huge gap". This closes it as far as Intuit allows: nothing changes silently.

const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * What one person is paid, one line per job (staff record) at the employer's sites.
 *   records: the person's active wf_staff rows { id, location_id, role_key, contract_type, rate_override, salary_annual }
 *   rolesByLoc: { [locationId]: { [roleKey]: { label, base_rate, salary_annual } } }
 *   siteNames: { [locationId]: name }
 * Returns [{ site, job, kind: 'hourly'|'salary'|'none', amount }], in a fixed order.
 */
export function payJobs(records = [], rolesByLoc = {}, siteNames = {}) {
  const out = records.map((r) => {
    const role = (rolesByLoc[r.location_id] || {})[r.role_key] || null;
    const job = clean(role?.label || r.role_key || 'No job set', 100);
    const site = clean(siteNames[r.location_id] || '', 100);
    return { site, job, ...payOf(r, role) };
  });
  return out.sort((a, b) => `${a.site}|${a.job}`.localeCompare(`${b.site}|${b.job}`));
}

/**
 * 5.12.338: what one staff record is paid, { kind: 'hourly'|'salary'|'none', amount }. Shared by the
 * QuickBooks pay list and the BambooHR link so both always agree.
 *   r: wf_staff row { contract_type, rate_override, salary_annual }; role: wf_roles row or null
 */
export function payOf(r = {}, role = null) {
  const ownRate = r.rate_override != null;
  // Salaried: the contract says so, the person has their own salary, or the job is salary only.
  const salaried = r.contract_type === 'salaried' || (r.salary_annual != null && !ownRate)
    || (!ownRate && role?.base_rate == null && role?.salary_annual != null);
  if (salaried) {
    const salary = r.salary_annual ?? role?.salary_annual ?? null;
    return salary != null ? { kind: 'salary', amount: money2(salary) } : { kind: 'none', amount: 0 };
  }
  const rate = r.rate_override ?? role?.base_rate ?? null;
  return rate != null ? { kind: 'hourly', amount: money2(rate) } : { kind: 'none', amount: 0 };
}

/** One line of text that changes whenever the pay to copy changes. */
export function payFingerprint(jobs = []) {
  return jobs.map((j) => `${norm(j.site)}|${norm(j.job)}|${j.kind}|${Number(j.amount).toFixed(2)}`).join(';');
}

/**
 * Is there something to copy into QuickBooks for this person?
 *   confirmed: { fingerprint, jobs } as kept when someone last ticked "Done in QuickBooks", or null
 * Returns null (nothing to do) or { kind: 'new' | 'changed', jobs, before }.
 */
export function payTask(jobs = [], confirmed = null) {
  if (!jobs.length) return null;
  const now = payFingerprint(jobs);
  if (!confirmed?.fingerprint) return { kind: 'new', jobs, before: [] };
  if (confirmed.fingerprint === now) return null;
  return { kind: 'changed', jobs, before: Array.isArray(confirmed.jobs) ? confirmed.jobs : [] };
}

/** "Server at Mozz - Sandy: $15.00 an hour". */
export function payJobWords(j) {
  const where = j.site ? `${j.job} at ${j.site}` : j.job;
  if (j.kind === 'salary') return `${where}: $${Number(j.amount).toFixed(2)} a year (salary)`;
  if (j.kind === 'hourly') return `${where}: $${Number(j.amount).toFixed(2)} an hour`;
  return `${where}: no pay rate set in ServOS`;
}
