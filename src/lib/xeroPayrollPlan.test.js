// 5.12.150: the Xero Payroll UK sender's rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasPayrollScopes, calendarPeriods, timesheetRates, suggestMatches, timesheetLines, existingAction, sendGaps, venueYmd,
} from '../../supabase/functions/_shared/xeroPayrollPlan.js';

test('payroll scopes: all three needed; a write scope covers its read', () => {
  assert.ok(!hasPayrollScopes('openid accounting.invoices'));
  assert.ok(hasPayrollScopes('accounting.invoices payroll.employees payroll.timesheets payroll.settings.read'));
  assert.ok(hasPayrollScopes('payroll.employees payroll.timesheets payroll.settings'));
  assert.ok(!hasPayrollScopes('payroll.employees payroll.settings'));
});

test('calendar periods: current from Xero, previous by calendar type', () => {
  const m = calendarPeriods({ calendarType: 'Monthly', periodStartDate: '2026-12-01T00:00:00', periodEndDate: '2026-12-31T00:00:00', paymentDate: '2026-12-31T00:00:00' });
  assert.deepEqual(m, [{ key: 'current', start: '2026-12-01', end: '2026-12-31', payDate: '2026-12-31' }, { key: 'previous', start: '2026-11-01', end: '2026-11-30', payDate: null }]);
  const w = calendarPeriods({ calendarType: 'Weekly', periodStartDate: '2026-11-30', periodEndDate: '2026-12-06' });
  assert.deepEqual(w[1], { key: 'previous', start: '2026-11-23', end: '2026-11-29', payDate: null });
  const f = calendarPeriods({ calendarType: 'Fortnightly', periodStartDate: '2026-11-30', periodEndDate: '2026-12-13' });
  assert.equal(f[1].start, '2026-11-16');
  const m31 = calendarPeriods({ calendarType: 'Monthly', periodStartDate: '2027-03-31', periodEndDate: '2027-04-29' });
  assert.equal(m31[1].start, '2027-02-28', 'a 31st falls back to the month end');
  assert.deepEqual(calendarPeriods({}), []);
});

test('only rate per unit or multiple of ordinary rates go on a timesheet', () => {
  const r = timesheetRates([
    { earningsRateID: 'a', name: 'Ordinary Hours', rateType: 'RatePerUnit', currentRecord: true },
    { earningsRateID: 'b', name: 'Overtime', rateType: 'MultipleOfOrdinaryEarningsRate', currentRecord: true },
    { earningsRateID: 'c', name: 'Bonus', rateType: 'FixedAmount', currentRecord: true },
    { earningsRateID: 'd', name: 'Old', rateType: 'RatePerUnit', currentRecord: false },
  ]);
  assert.deepEqual(r.map((x) => x.earningsRateID), ['a', 'b']);
});

test('matching: NI number first, then name and date of birth; never one employee for two people', () => {
  const emps = [
    { employeeID: 'x1', firstName: 'Amy', lastName: 'Bar', dateOfBirth: '1990-01-02T00:00:00', nationalInsuranceNumber: 'QQ123456C' },
    { employeeID: 'x2', firstName: 'Ben', lastName: 'Cook', dateOfBirth: '1985-05-05T00:00:00' },
    { employeeID: 'x3', firstName: 'Cat', lastName: 'Lee', dateOfBirth: '2000-01-01' },
    { employeeID: 'x4', firstName: 'Cat', lastName: 'Lee', dateOfBirth: '2001-01-01' },
  ];
  const m = suggestMatches([
    { key: 'p1', name: 'Amelia Bar', niNumber: 'qq 12 34 56 c' },
    { key: 'p2', name: 'Ben Cook', dob: '1985-05-05' },
    { key: 'p3', name: 'Cat Lee' },
    { key: 'p4', name: 'Cat Lee', dob: '2001-01-01' },
    { key: 'p5', name: 'Ben Cook', dob: '1985-05-05' },
  ], emps);
  assert.deepEqual(m.p1, { employeeID: 'x1', how: 'ni' });
  assert.deepEqual(m.p2, { employeeID: 'x2', how: 'name_dob' });
  assert.equal(m.p3, undefined, 'two Cat Lees and no date of birth: no guess');
  assert.deepEqual(m.p4, { employeeID: 'x4', how: 'name_dob' });
  assert.equal(m.p5, undefined, 'x2 is already taken');
});

test('timesheet lines: hours per venue day across sites, paid break in, pending counted apart', () => {
  const sheets = [
    { clock_in: '2026-12-01T09:00:00Z', actual_hours: 7.5, paid_break_mins: 30, status: 'approved', tz: 'Europe/London' },
    { clock_in: '2026-12-01T18:00:00Z', actual_hours: 3, status: 'paid', tz: 'Europe/London' },
    { clock_in: '2026-12-02T23:30:00Z', actual_hours: 4, status: 'approved', tz: 'Europe/London' },
    { clock_in: '2026-12-03T09:00:00Z', actual_hours: 5, status: 'pending' },
    { clock_in: '2026-11-30T09:00:00Z', actual_hours: 8, status: 'approved' },
  ];
  const r = timesheetLines(sheets, { start: '2026-12-01', end: '2026-12-31', earningsRateID: 'ord' });
  assert.deepEqual(r.lines, [
    { date: '2026-12-01', earningsRateID: 'ord', numberOfUnits: 11 },
    { date: '2026-12-02', earningsRateID: 'ord', numberOfUnits: 4 },
  ]);
  assert.equal(r.hours, 15);
  assert.equal(r.pending, 1);
  assert.equal(venueYmd('2026-07-01T23:30:00Z', 'Europe/London'), '2026-07-02', 'summer time');
});

test('an existing Xero timesheet: draft replaced, approved reverted first, completed left alone; gaps in words', () => {
  assert.equal(existingAction(null), 'create');
  assert.equal(existingAction('Draft'), 'replace');
  assert.equal(existingAction('Approved'), 'revert_and_replace');
  assert.equal(existingAction('Completed'), 'leave');
  const g = sendGaps({ employer: { legalName: 'Coffee Boy Ltd', payrollProvider: 'other' }, connection: { scopes: 'accounting.invoices' }, settings: {} });
  assert.equal(g.length, 4);
  assert.match(g[0], /not set to Xero Payroll/);
  assert.match(g[1], /Connect Xero Payroll/);
  assert.deepEqual(sendGaps({ employer: { payrollProvider: 'xero' }, connection: { scopes: 'payroll.employees payroll.timesheets payroll.settings' }, settings: { calendarId: 'c', earningsRateId: 'e' } }), []);
});
