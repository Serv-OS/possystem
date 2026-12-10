// 5.12.267: QuickBooks payroll, direct. The employee record and hours (Peter, 9 Dec 2026: "when we
// on board a new member of staff it sends the record", "no third parties").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  splitName, usAddress, employeeGaps, employeeBody, employeeInStep, suggestQboMatches, dayHours, hoursMinutes, timeActivityBody, hoursPlan, qboPayrollGaps,
} from '../../supabase/functions/_shared/qboPayrollPlan.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const SAM = { key: 'p1', name: 'Sam Rivera', address: '12 Main St\nSandy, UT 84070', email: 'sam@example.com', mobile: '(801) 555-1234', dob: '1998-04-02', startDate: '2027-01-20', payrollNumber: '104' };

test('names: first word is the first name, the rest the last name', () => {
  assert.deepEqual(splitName('Sam Rivera'), { given: 'Sam', family: 'Rivera' });
  assert.deepEqual(splitName('  Maria  de la Cruz '), { given: 'Maria', family: 'de la Cruz' });
  assert.deepEqual(splitName('Cher'), { given: 'Cher', family: '' });
  assert.deepEqual(splitName(''), { given: '', family: '' });
});

test('a US address is read into street, city, state and ZIP, or not at all', () => {
  assert.deepEqual(usAddress('12 Main St, Sandy, UT 84070'), { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' });
  assert.deepEqual(usAddress('12 Main St\nSandy, UT 84070'), { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' });
  assert.deepEqual(usAddress('12 Main St\nApt 4\nSalt Lake City ut 84101-1234'), { Line1: '12 Main St', Line2: 'Apt 4', City: 'Salt Lake City', CountrySubDivisionCode: 'UT', PostalCode: '84101-1234' });
  for (const bad of ['', null, '12 Main St', '12 Main St, Sandy', 'Sandy, UT 84070', '12 Main St, Sandy, Utah', '12 High Street, Leeds, LS1 4AB']) assert.equal(usAddress(bad), null, String(bad));
});

test('what stops a person being made is said in words', () => {
  assert.deepEqual(employeeGaps(SAM, { payrollOn: true }), []);
  assert.match(employeeGaps({ name: 'Cher', address: SAM.address }, { payrollOn: true })[0], /first and a last name/);
  assert.match(employeeGaps({ name: 'Sam Rivera', address: '12 Main St' }, { payrollOn: true })[0], /city, state and ZIP/);
  assert.deepEqual(employeeGaps({ name: 'Sam Rivera', address: '12 Main St' }, { payrollOn: false }), [], 'no payroll: the address is not required');
});

test('the new employee carries what ServOS knows and nothing Intuit refuses', () => {
  const b = employeeBody(SAM, { payrollOn: true });
  assert.deepEqual(b, {
    GivenName: 'Sam', FamilyName: 'Rivera',
    PrimaryAddr: { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' },
    PrimaryEmailAddr: { Address: 'sam@example.com' }, Mobile: { FreeFormNumber: '(801) 555-1234' }, PrimaryPhone: { FreeFormNumber: '(801) 555-1234' },
    BirthDate: '1998-04-02', HiredDate: '2027-01-20', EmployeeNumber: '104',
  });
  // Refused or read only when QuickBooks Payroll is on (Intuit's Employee page, 9 Dec 2026), and
  // the things no app may send.
  for (const k of ['DisplayName', 'Title', 'Suffix', 'PrintOnCheckName', 'BillRate', 'SSN', 'CostRate']) assert.equal(k in b, false, k);
});

test('an update is sparse and never blanks what was typed in QuickBooks', () => {
  const b = employeeBody({ name: 'Sam Rivera', email: '', mobile: null, leaverDate: '2027-06-30' }, { payrollOn: true, existing: { Id: 55, SyncToken: 3 } });
  assert.deepEqual(b, { Id: '55', SyncToken: '3', sparse: true, GivenName: 'Sam', FamilyName: 'Rivera', ReleasedDate: '2027-06-30' });
  assert.equal('PrimaryPhone' in employeeBody(SAM, { existing: { Id: 1, SyncToken: 0 } }), false, 'the work phone in QuickBooks is left alone');
});

test('nothing is sent when QuickBooks already says the same', () => {
  const inQbo = { Id: '55', SyncToken: '1', GivenName: 'sam', FamilyName: 'RIVERA', PrimaryAddr: { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' },
    PrimaryEmailAddr: { Address: 'Sam@Example.com' }, Mobile: { FreeFormNumber: '(801) 555-1234' }, BirthDate: '1998-04-02', HiredDate: '2027-01-20', EmployeeNumber: '104' };
  assert.equal(employeeInStep(SAM, inQbo), true);
  assert.equal(employeeInStep({ ...SAM, address: '99 New Rd, Provo, UT 84601' }, inQbo), false);
  assert.equal(employeeInStep({ ...SAM, leaverDate: '2027-06-30' }, inQbo), false);
  assert.equal(employeeInStep(SAM, null), false);
});

test('matching: same name (and date of birth when both have one), never one employee twice', () => {
  const emps = [{ Id: 1, GivenName: 'Sam', FamilyName: 'Rivera', BirthDate: '1998-04-02' }, { Id: 2, GivenName: 'Jo', FamilyName: 'Lee' }, { Id: 3, GivenName: 'Jo', FamilyName: 'Lee' }, { Id: 4, GivenName: 'Ana', FamilyName: 'Diaz', BirthDate: '1990-01-01' }];
  const m = suggestQboMatches([{ key: 'a', name: 'Sam Rivera', dob: '1998-04-02' }, { key: 'b', name: 'Jo Lee' }, { key: 'c', name: 'Ana Diaz', dob: '1985-05-05' }, { key: 'd', name: 'sam rivera' }], emps);
  assert.deepEqual(m.a, { employeeId: '1', how: 'name_dob' });
  assert.equal(m.b, undefined, 'two Jo Lees: no guess');
  assert.equal(m.c, undefined, 'same name, another date of birth: not them');
  assert.equal(m.d, undefined, 'Sam is already taken');
});

test('hours: approved and paid only, per venue day, whole hours and minutes', () => {
  const sheets = [
    { clock_in: '2027-01-21T16:00:00Z', actual_hours: 7.75, paid_break_mins: 0, status: 'approved', tz: 'America/Denver' },
    { clock_in: '2027-01-21T23:30:00Z', actual_hours: 2, paid_break_mins: 15, status: 'paid', tz: 'America/Denver' },
    { clock_in: '2027-01-22T16:00:00Z', actual_hours: 5, status: 'pending', tz: 'America/Denver' },
    { clock_in: '2027-02-05T16:00:00Z', actual_hours: 5, status: 'approved', tz: 'America/Denver' },
  ];
  const r = dayHours(sheets, { start: '2027-01-18', end: '2027-01-31' });
  assert.deepEqual(r, { days: [{ date: '2027-01-21', hours: 10 }], hours: 10, pending: 1 });
  assert.deepEqual(hoursMinutes(7.75), { Hours: 7, Minutes: 45 });
  assert.deepEqual(hoursMinutes(0.99), { Hours: 0, Minutes: 59 });
  assert.deepEqual(timeActivityBody({ employeeId: 55, date: '2027-01-21', hours: 7.75, note: 'Hours from ServOS (Mozz - Sandy)' }),
    { NameOf: 'Employee', EmployeeRef: { value: '55' }, TxnDate: '2027-01-21', Hours: 7, Minutes: 45, BillableStatus: 'NotBillable', Description: 'Hours from ServOS (Mozz - Sandy)' });
});

test('sending again: unchanged days are left, changed days replaced, emptied days taken out', () => {
  const sent = { '2027-01-21': { id: 'T1', hours: 8 }, '2027-01-22': { id: 'T2', hours: 6 }, '2027-01-23': { id: 'T3', hours: 4 } };
  const p = hoursPlan(sent, [{ date: '2027-01-21', hours: 8 }, { date: '2027-01-22', hours: 6.5 }, { date: '2027-01-24', hours: 3 }]);
  assert.deepEqual(p.keep, [{ date: '2027-01-21', id: 'T1', hours: 8 }]);
  assert.deepEqual(p.remove, [{ date: '2027-01-22', id: 'T2' }, { date: '2027-01-23', id: 'T3' }]);
  assert.deepEqual(p.create, [{ date: '2027-01-22', hours: 6.5 }, { date: '2027-01-24', hours: 3 }]);
  assert.deepEqual(hoursPlan({}, []), { create: [], remove: [], keep: [] });
  assert.deepEqual(hoursPlan(sent, []).remove.length, 3, 'no approved hours now: everything ServOS sent comes out');
});

test('the gaps before anything can be sent', () => {
  assert.match(qboPayrollGaps({ employer: null, link: { connection_id: 'c' } })[0], /employer first/);
  assert.match(qboPayrollGaps({ employer: { country: 'GB' }, link: { connection_id: 'c' } })[0], /US employers/);
  assert.match(qboPayrollGaps({ employer: { country: 'US' }, link: null })[0], /not connected to QuickBooks/);
  assert.deepEqual(qboPayrollGaps({ employer: { country: 'US' }, link: { connection_id: 'c' } }), []);
});

test('the server only touches what ServOS sent, and a person is never made twice', () => {
  const fn = read('supabase/functions/qbo-payroll/index.ts');
  assert.match(fn, /const plan = hoursPlan\(r\.sentDays, r\.days\);/);
  assert.match(fn, /params: \{ operation: 'delete' \}, body: \{ Id: String\(cur\.Id\), SyncToken:/);
  assert.match(fn, /suggestQboMatches\(\[p\], employees\.filter\(\(e\) => e\.Active !== false && !taken\.has\(String\(e\.Id\)\)\)\)/, 'looked for by name (among people still in QuickBooks) before being made');
  // 5.12.273: QuickBooks can answer "made" and remove the person seconds later. ServOS looks again, and never matches a removed record.
  assert.match(fn, /function removedAtBirth\(e: any\)/);
  assert.match(fn, /if \(!r\.kept\) \{[\s\S]*?result: 'removed'/);
  assert.match(fn, /wasRemoved \? again\(\) : guard\.requestId/, 'a try after a removal is a new request');
  assert.match(fn, /requestId: `emp-\$\{p\.key\}`/, "Intuit's repeat guard on the create");
  assert.match(fn, /if \(gaps\.length \|\| !ctx\.settings\.auto\) return json\(\{ ok: true, skipped:/, 'automatic only when the switch is on');
  assert.match(fn, /if \(perEmployee\[r\.employeeId\] > 1\)/);
  assert.doesNotMatch(fn, /SSN|bank_account|ssn_last4/, 'nothing sensitive is read or sent');
});

test('Workforce sends a new starter, a change and a leaver, at US sites, without blocking the save', () => {
  const wf = read('src/backoffice/sections/Workforce.jsx');
  assert.match(wf, /const qboAuto = \(staffId\) => \{ if \(wfActiveCountry\(\) === 'US'\) qboPayrollAuto\(locationId, staffId\); \};/);
  assert.equal((wf.match(/qboAuto\(/g) || []).length, 3, 'called after add, edit and leaver');
  assert.match(wf, /wfActiveCountry\(\) === 'US' && <WfQboPayrollCard ctx=\{ctx\} settings=\{settings\} showToast=\{showToast\} \/>/);
  const lib = read('src/lib/qbo.js');
  assert.match(lib, /String\(staffId\)\.startsWith\('tmp-'\)\) return null;/);
  assert.match(lib, /catch \(e\) \{ console\.warn\('\[qbo-payroll\] auto:'/);
  const card = read('src/backoffice/sections/workforce/WfQboPayrollCard.jsx');
  assert.match(card, /QuickBooks gives no software a way to send bank details, the W-4, pay rate, tips or the pay run itself/);
});

// 5.12.268: employee numbers give themselves.
import { nextPayrollNumbers, payrollNumberPlan } from '../../supabase/functions/_shared/payrollEmployers.js';
import { employeeNumberFor } from '../../supabase/functions/_shared/qboPayrollPlan.js';

test('next employee numbers: start at 1001, carry on from the highest, never reuse', () => {
  assert.deepEqual(nextPayrollNumbers([], 2), ['1001', '1002']);
  assert.deepEqual(nextPayrollNumbers(['1', '2', '3'], 1), ['4']);
  assert.deepEqual(nextPayrollNumbers(['A17', '', null, '0007'], 2), ['8', '9']);
  assert.deepEqual(nextPayrollNumbers(['1001', '1003'], 2), ['1004', '1005']);
});

test('number plan: only blanks, same order every time, typed numbers are avoided', () => {
  const people = [{ key: 'b', name: 'Bea', startDate: '2026-02-01' }, { key: 'a', name: 'Al', startDate: '2026-03-01' }, { key: 'c', name: 'Cy' }, { key: 'b', name: 'Bea', startDate: '2026-02-01' }];
  const plan = payrollNumberPlan(people, { c: '1001' }, ['1002']);
  assert.deepEqual(plan, [{ personKey: 'b', payrollNumber: '1003' }, { personKey: 'a', payrollNumber: '1004' }]);
  assert.deepEqual(payrollNumberPlan([...people].reverse(), { c: '1001' }, ['1002']), plan);
});

test('QuickBooks employee number: theirs is kept, ours is sent, neither gets the next free one', () => {
  const book = { servos: { '1001': 'x' }, quickbooks: ['1002', '77'] };
  assert.deepEqual(employeeNumberFor({ key: 'p' }, null, book), { number: '1003', save: true });
  assert.deepEqual(employeeNumberFor({ key: 'p', payrollNumber: '1005' }, { EmployeeNumber: '' }, book), { number: '1005', save: false });
  assert.deepEqual(employeeNumberFor({ key: 'p', payrollNumber: '1005' }, { EmployeeNumber: '77' }, book), { number: '77', save: true });
  // QuickBooks' number is held by someone else in ServOS: ours stands.
  assert.deepEqual(employeeNumberFor({ key: 'p', payrollNumber: '1005' }, { EmployeeNumber: '1001' }, book), { number: '1005', save: false });
});


// 5.12.270: addresses as the Workforce address finder writes them (Peter, 10 Dec 2026: "but added my address already").
test('usAddress reads a state written in full, a trailing country, and keeps refusing what is not a US address', async () => {
  const { usAddress, usStateCode } = await import('../../supabase/functions/_shared/qboPayrollPlan.js');
  const assert = (await import('node:assert/strict')).default;
  assert.deepEqual(usAddress('12 Main Drive, San Mateo, California 94404'), { Line1: '12 Main Drive', City: 'San Mateo', CountrySubDivisionCode: 'CA', PostalCode: '94404' });
  assert.deepEqual(usAddress('12 Main St, Sandy, UT 84070'), { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' });
  assert.deepEqual(usAddress('12 Main St, Sandy, Utah 84070, USA'), { Line1: '12 Main St', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070' });
  assert.deepEqual(usAddress('12 Main St\nApt 4\nSandy ut 84070-1234'), { Line1: '12 Main St', Line2: 'Apt 4', City: 'Sandy', CountrySubDivisionCode: 'UT', PostalCode: '84070-1234' });
  assert.deepEqual(usAddress('5 Broadway, New York, New York 10001, United States'), { Line1: '5 Broadway', City: 'New York', CountrySubDivisionCode: 'NY', PostalCode: '10001' });
  assert.deepEqual(usAddress('5 Broadway, New York New York 10001'), { Line1: '5 Broadway', City: 'New York', CountrySubDivisionCode: 'NY', PostalCode: '10001' });
  assert.deepEqual(usAddress('9 Elm St, Charleston, West Virginia, 25301'), { Line1: '9 Elm St', City: 'Charleston', CountrySubDivisionCode: 'WV', PostalCode: '25301' });
  assert.equal(usAddress('12 Main Drive, San Mateo, 94404'), null);          // no state
  assert.equal(usAddress('12 Main Drive, San Mateo, Narnia 94404'), null);    // not a state
  assert.equal(usAddress('12 Main Drive, San Mateo, ZZ 94404'), null);        // two letters, not a state
  assert.equal(usAddress('1 High St, Leeds, LS1 4AB'), null);
  assert.equal(usStateCode('california'), 'CA');
  assert.equal(usStateCode('D.C.'), 'DC');
});

// 5.12.270: the address search shows whole addresses and keeps the state as its code.
test('address search: suggestions read in full, the state is kept as a code, a US pick is saved the way payroll reads it', async () => {
  const { suggestionLabel, regionCode, normalizeMapboxFeature } = await import('./address/mapbox.js');
  const { fromLookup, joinAddress } = await import('../../supabase/functions/_shared/staffAddress.js');
  const { usAddress } = await import('../../supabase/functions/_shared/qboPayrollPlan.js');
  // Two streets with one name can be told apart.
  assert.equal(suggestionLabel({ name: '12 Main Street', place_formatted: 'Sandy, Utah 84070, United States', feature_type: 'address' }), '12 Main Street, Sandy, Utah 84070, United States');
  assert.equal(suggestionLabel({ name: '12 Main Street', place_formatted: 'Provo, Utah 84601, United States', feature_type: 'address' }), '12 Main Street, Provo, Utah 84601, United States');
  assert.equal(suggestionLabel({ name: '12 Main Street', full_address: '12 Main Street, Sandy, Utah 84070, United States', place_formatted: 'Sandy, Utah 84070, United States' }), '12 Main Street, Sandy, Utah 84070, United States');
  assert.equal(suggestionLabel({ name: 'Main Street', feature_type: 'street' }), 'Main Street');
  assert.match(suggestionLabel({ name: 'Mozz Pizza', place_formatted: 'Sandy, Utah', feature_type: 'poi' }), /^Mozz Pizza . Sandy, Utah$/);
  assert.equal(regionCode({ region_code: 'ca', name: 'California' }), 'CA');
  assert.equal(regionCode({ region_code_full: 'US-UT' }), 'UT');
  assert.equal(regionCode({ name: 'California' }), '');
  assert.equal(regionCode(null), '');
  assert.equal(normalizeMapboxFeature({ properties: { context: { address: { name: '12 Main St' }, place: { name: 'Sandy' }, region: { region_code: 'UT' }, postcode: { name: '84070' } } }, geometry: { coordinates: [-111.8, 40.5] } }).state, 'UT');
  // A US pick with its parts is saved as street, city, ST and the ZIP, and payroll reads it back whole.
  const got = fromLookup({ line1: '12 Main Drive', city: 'San Mateo', state: 'CA', postcode: '94404', full: '12 Main Drive, San Mateo, California 94404, United States' }, 'US');
  assert.deepEqual(got, { street: '12 Main Drive, San Mateo, CA', postcode: '94404' });
  assert.deepEqual(usAddress(joinAddress(got.street, got.postcode, 'US')), { Line1: '12 Main Drive', City: 'San Mateo', CountrySubDivisionCode: 'CA', PostalCode: '94404' });
  // No state from the search: as before, the search's own full text (payroll still reads 'California').
  const old = fromLookup({ line1: '12 Main Drive', city: 'San Mateo', postcode: '94404', full: '12 Main Drive, San Mateo, California 94404, United States' }, 'US');
  assert.equal(usAddress(joinAddress(old.street, old.postcode, 'US')).CountrySubDivisionCode, 'CA');
  // The UK is untouched.
  assert.deepEqual(fromLookup({ line1: '12 High Street', city: 'Leeds', state: 'ENG', postcode: 'LS1 4AP' }, 'UK'), { street: '12 High Street, Leeds', postcode: 'LS1 4AP' });
});

// 5.12.275: pay to copy into QuickBooks (rates, salary and jobs never change silently).
test('pay to copy into QuickBooks: a new starter and any change open a task; an unchanged person does not', async () => {
  const { payJobs, payFingerprint, payTask, payJobWords } = await import('../../supabase/functions/_shared/qboPayrollPlan.js');
  const roles = { A: { server: { label: 'Server', base_rate: 15, salary_annual: null }, gm: { label: 'General Manager', base_rate: null, salary_annual: 65000 } }, B: { bar: { label: 'Bartender', base_rate: 17.5, salary_annual: null } } };
  const sites = { A: 'Sandy', B: 'Provo' };
  const two = payJobs([{ id: 1, location_id: 'B', role_key: 'bar' }, { id: 2, location_id: 'A', role_key: 'server' }], roles, sites);
  assert.deepEqual(two, [{ site: 'Provo', job: 'Bartender', kind: 'hourly', amount: 17.5 }, { site: 'Sandy', job: 'Server', kind: 'hourly', amount: 15 }]);
  assert.equal(payJobWords(two[1]), 'Server at Sandy: $15.00 an hour');
  // The person's own rate beats the job's rate.
  assert.equal(payJobs([{ location_id: 'A', role_key: 'server', rate_override: 16.25 }], roles, sites)[0].amount, 16.25);
  // Salary: from the job, or the person's own.
  assert.deepEqual(payJobs([{ location_id: 'A', role_key: 'gm' }], roles, sites)[0], { site: 'Sandy', job: 'General Manager', kind: 'salary', amount: 65000 });
  assert.deepEqual(payJobs([{ location_id: 'A', role_key: 'server', contract_type: 'salaried', salary_annual: 52000 }], roles, sites)[0], { site: 'Sandy', job: 'Server', kind: 'salary', amount: 52000 });
  assert.equal(payJobs([{ location_id: 'A', role_key: 'gone' }], roles, sites)[0].kind, 'none');
  // Tasks.
  assert.equal(payTask([], null), null);
  assert.equal(payTask(two, null).kind, 'new');
  const kept = { fingerprint: payFingerprint(two), jobs: two };
  assert.equal(payTask(two, kept), null);
  const raised = payJobs([{ location_id: 'B', role_key: 'bar' }, { location_id: 'A', role_key: 'server', rate_override: 16 }], roles, sites);
  const t = payTask(raised, kept);
  assert.equal(t.kind, 'changed');
  assert.equal(t.before[1].amount, 15);
  assert.equal(t.jobs[1].amount, 16);
  // A new job at another site is a change too.
  assert.equal(payTask(payJobs([{ location_id: 'A', role_key: 'server' }], roles, sites), kept).kind, 'changed');
});
