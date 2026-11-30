// xeroPayrollPlan.js (5.12.150): the Xero Payroll UK sender's rules. ServOS never runs pay: it
// sends each person's APPROVED hours for one Xero pay period as a Xero timesheet, and the manager
// posts the pay run in Xero (Xero does not let an app create or post a UK pay run).
//
//   One payroll per EMPLOYER (wf_employers, 5.12.148): hours from every site of the employer go on
//   the person's one timesheet. One person = wf_staff.person_id (linked across sites) or the record.
//   The person's Xero employee id is kept per employer (wf_payroll_ids.xero_employee_id).
//   A timesheet covers exactly one period of the employee's Xero payroll calendar, one line per day
//   worked, on the ordinary earnings rate the site chose (Xero then pays its rate).
//   Tips (tronc) are not sent: Xero's timesheets carry hours only. They stay on the bureau file.
//
// Xero UK Payroll API: https://api.xero.com/payroll.xro/2.0 (needs partner permission from Xero and
// the payroll.employees, payroll.timesheets and payroll.settings scopes).
//
// PURE: no imports; runs under node --test and in Deno.

export const XERO_PAYROLL_SCOPES = ['payroll.employees', 'payroll.timesheets', 'payroll.settings.read'];

/** True when a stored scope string has every payroll scope the sender needs. */
export function hasPayrollScopes(scopes) {
  const have = new Set(String(scopes || '').split(/\s+/).filter(Boolean));
  return XERO_PAYROLL_SCOPES.every((s) => have.has(s) || (s.endsWith('.read') && have.has(s.slice(0, -5))));
}

const ymd = (d) => d.toISOString().slice(0, 10);
const day = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
const addDays = (s, n) => ymd(new Date(day(s).getTime() + n * 86400000));
const addMonths = (s, n) => {
  const d = day(s);
  const want = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(want, last));
  return ymd(t);
};

/**
 * The current and previous periods of a Xero payroll calendar.
 *   cal: { payrollCalendarID, name, calendarType: Weekly|Fortnightly|FourWeekly|Monthly|Annual|Quarterly,
 *          periodStartDate, periodEndDate, paymentDate }
 * Returns [{ key: 'current'|'previous', start, end, payDate|null }].
 */
export function calendarPeriods(cal) {
  if (!cal?.periodStartDate || !cal?.periodEndDate) return [];
  const start = String(cal.periodStartDate).slice(0, 10);
  const end = String(cal.periodEndDate).slice(0, 10);
  const type = String(cal.calendarType || '').toLowerCase();
  let pStart; let pEnd;
  if (type === 'weekly') { pStart = addDays(start, -7); pEnd = addDays(end, -7); }
  else if (type === 'fortnightly') { pStart = addDays(start, -14); pEnd = addDays(end, -14); }
  else if (type === 'fourweekly') { pStart = addDays(start, -28); pEnd = addDays(end, -28); }
  else if (type === 'quarterly') { pStart = addMonths(start, -3); pEnd = addDays(start, -1); }
  else if (type === 'annual') { pStart = addMonths(start, -12); pEnd = addDays(start, -1); }
  else { pStart = addMonths(start, -1); pEnd = addDays(start, -1); }
  return [
    { key: 'current', start, end, payDate: cal.paymentDate ? String(cal.paymentDate).slice(0, 10) : null },
    { key: 'previous', start: pStart, end: pEnd, payDate: null },
  ];
}

/** Earnings rates a timesheet can use (Xero: rate per unit or a multiple of the ordinary rate). */
export function timesheetRates(rates = []) {
  return rates.filter((r) => r && r.currentRecord !== false
    && ['RatePerUnit', 'MultipleOfOrdinaryEarningsRate'].includes(r.rateType));
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const ni = (s) => String(s || '').toUpperCase().replace(/\s+/g, '');
const splitName = (full) => {
  const p = String(full || '').trim().split(/\s+/).filter(Boolean);
  return { first: p.slice(0, -1).join(' ') || p[0] || '', last: p.length > 1 ? p[p.length - 1] : '' };
};

/**
 * Suggest the Xero employee for each ServOS person.
 *   people: [{ key, name, dob, niNumber }]   employees: Xero [{ employeeID, firstName, lastName, dateOfBirth, nationalInsuranceNumber }]
 * Returns { [key]: { employeeID, how: 'ni'|'name_dob'|'name' } } for clear matches only; an
 * employee is never suggested for two people.
 */
export function suggestMatches(people = [], employees = []) {
  const out = {};
  const taken = new Set();
  const take = (key, e, how) => { if (e && !taken.has(e.employeeID)) { out[key] = { employeeID: e.employeeID, how }; taken.add(e.employeeID); } };
  for (const p of people) {
    const n = ni(p.niNumber);
    if (n) take(p.key, employees.find((e) => ni(e.nationalInsuranceNumber) === n), 'ni');
  }
  for (const p of people) {
    if (out[p.key]) continue;
    const { first, last } = splitName(p.name);
    const same = employees.filter((e) => !taken.has(e.employeeID) && norm(e.firstName) === norm(first) && norm(e.lastName) === norm(last));
    const dob = String(p.dob || '').slice(0, 10);
    const byDob = dob ? same.filter((e) => String(e.dateOfBirth || '').slice(0, 10) === dob) : [];
    if (byDob.length === 1) take(p.key, byDob[0], 'name_dob');
    else if (same.length === 1 && !dob) take(p.key, same[0], 'name');
  }
  return out;
}

/** The venue day (YYYY-MM-DD) an instant falls on, in a time zone. */
export function venueYmd(iso, tz = 'Europe/London') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/**
 * One person's Xero timesheet lines for a period: hours per day (worked + paid break), from the
 * APPROVED or paid timesheets of every site of the employer. Pending ones are counted apart so the
 * screen can say so; nothing pending is ever sent.
 *   sheets: [{ staff_id, clock_in, actual_hours, paid_break_mins, status, tz }]
 * Returns { lines: [{ date, earningsRateID, numberOfUnits }], hours, pending }.
 */
export function timesheetLines(sheets = [], { start, end, earningsRateID }) {
  const byDay = new Map();
  let pending = 0;
  for (const t of sheets) {
    if (!t?.clock_in) continue;
    const d = venueYmd(t.clock_in, t.tz || 'Europe/London');
    if (!d || d < start || d > end) continue;
    if (t.status === 'pending') { pending += 1; continue; }
    if (t.status !== 'approved' && t.status !== 'paid') continue;
    const hrs = Math.max(0, Number(t.actual_hours) || 0) + Math.max(0, Number(t.paid_break_mins) || 0) / 60;
    byDay.set(d, (byDay.get(d) || 0) + hrs);
  }
  const lines = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, h]) => ({ date, earningsRateID, numberOfUnits: Math.round(h * 100) / 100 }))
    .filter((l) => l.numberOfUnits > 0);
  const hours = Math.round(lines.reduce((s, l) => s + l.numberOfUnits, 0) * 100) / 100;
  return { lines, hours, pending };
}

/** What to do with a person's existing Xero timesheet for the period (Xero statuses). */
export function existingAction(status) {
  const s = String(status || '').toLowerCase();
  if (!s) return 'create';
  if (s === 'draft') return 'replace';
  if (s === 'approved') return 'revert_and_replace';
  return 'leave';   // Completed: in a posted pay run, never touched
}

/** Gaps that stop a send, in words. */
export function sendGaps({ employer, connection, settings }) {
  const gaps = [];
  if (!employer) gaps.push('Choose this site\'s employer in Workforce, Settings, Employer for payroll.');
  else if (employer.payrollProvider !== 'xero') gaps.push(`${employer.legalName}'s payroll is not set to Xero Payroll (Workforce, Settings, Employer for payroll).`);
  if (!connection) gaps.push('Connect this site to Xero first (Back Office, Xero).');
  else if (!hasPayrollScopes(connection.scopes)) gaps.push('Connect Xero Payroll: ServOS needs permission to read the payroll settings and send timesheets.');
  if (!settings?.calendarId) gaps.push('Choose the Xero payroll calendar.');
  if (!settings?.earningsRateId) gaps.push('Choose the earnings rate the hours are paid on.');
  return gaps;
}
