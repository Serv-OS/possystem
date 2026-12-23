// 5.12.338: the BambooHR link. The spec's worked example (Jordan Lee, main site Sandy, second site
// Provo) as tests: exactly what is sent to BambooHR at each step, and that nothing is sent twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  companyDomain, groupPeople, splitName, suggestMatch, mainRecord, personJobs, payEffectiveDate, currentRow,
  rateValue, jobInfoPlan, compensationPlan, findPositionsTable, otherSitesPlan, timeOffAmount, timeOffPlan,
  documentsPlan, htmlToParagraphs, pdfSafe, wrapText, signatureLines, planPrint, retryDelayMinutes,
} from '../../supabase/functions/_shared/bamboohrPlan.js';

const SANDY = 'loc-sandy', PROVO = 'loc-provo';
const names = { [SANDY]: 'Sandy', [PROVO]: 'Provo' };
const roles = {
  [SANDY]: { server: { key: 'server', label: 'Server', base_rate: 14 } },
  [PROVO]: { lead: { key: 'lead', label: 'Shift lead', base_rate: 17 } },
};
const sandyRec = { id: 'r1', person_id: 'p1', location_id: SANDY, name: 'Jordan Lee', email: 'Jordan@Example.com', role_key: 'server', rate_override: 15, status: 'active', start_date: '2027-01-12', primary_venue_id: SANDY };
const provoRec = { id: 'r2', person_id: 'p1', location_id: PROVO, name: 'Jordan Lee', role_key: 'lead', rate_override: null, status: 'active', start_date: '2027-02-01', primary_venue_id: SANDY };
const ctxBase = {
  siteMap: {}, jobMap: {}, locationOptions: ['Sandy', 'Provo', 'Head Office'], jobTitleOptions: ['Server', 'Shift Lead'], currency: 'USD',
};
const TABLES = [
  { alias: 'jobInfo', fields: [{ name: 'Location', alias: 'location' }] },
  { alias: 'customServOSPositions', fields: [
    { id: 1, name: 'Position', alias: 'customPosition', type: 'text' }, { id: 2, name: 'Site', alias: 'customSite', type: 'text' },
    { id: 3, name: 'Rate', alias: 'customRate', type: 'currency' }, { id: 4, name: 'Start date', alias: 'customStartDate', type: 'date' },
    { id: 5, name: 'End date', alias: 'customEndDate', type: 'date' },
  ] },
];

test('company domain from what HR pastes', () => {
  assert.equal(companyDomain('mozz'), 'mozz');
  assert.equal(companyDomain('https://Mozz.bamboohr.com/home/'), 'mozz');
  assert.equal(companyDomain('mozz.bamboohr.com'), 'mozz');
  assert.equal(companyDomain('https://evil.com/x'), null);
  assert.equal(companyDomain(''), null);
});

test('one person across two sites; names split for a new BambooHR record', () => {
  const people = groupPeople([sandyRec, provoRec, { id: 'r9', name: 'Ali', status: 'leaver', location_id: SANDY }]);
  assert.equal(people.length, 2);
  const jordan = people.find((p) => p.key === 'p1');
  assert.equal(jordan.records.length, 2);
  assert.equal(jordan.startDate, '2027-01-12');
  assert.equal(people.find((p) => p.key === 'r9').active, false);
  assert.deepEqual(splitName('Jordan  Lee'), { firstName: 'Jordan', lastName: 'Lee' });
  assert.deepEqual(splitName('Mary Ann Smith'), { firstName: 'Mary', lastName: 'Ann Smith' });
});

test('matched by email first, then a unique full name, never to someone already taken', () => {
  const emps = [
    { id: '41', firstName: 'Jordan', lastName: 'Lee', workEmail: 'jordan@example.com' },
    { id: '42', firstName: 'Sam', lastName: 'Taylor', workEmail: null },
    { id: '43', firstName: 'Alex', lastName: 'Kim' }, { id: '44', firstName: 'Alex', lastName: 'Kim' },
  ];
  assert.deepEqual(suggestMatch({ email: 'JORDAN@example.com', name: 'J Lee' }, emps), { id: '41', by: 'email' });
  assert.deepEqual(suggestMatch({ email: null, name: 'Sam  Taylor' }, emps), { id: '42', by: 'name' });
  assert.equal(suggestMatch({ name: 'Alex Kim' }, emps), null, 'two with the same name: HR picks');
  assert.equal(suggestMatch({ email: 'jordan@example.com', name: 'Jordan Lee' }, emps, new Set(['41'])), null);
});

test('main record is the primary location, else the oldest', () => {
  assert.equal(mainRecord([provoRec, sandyRec]).id, 'r1');
  assert.equal(mainRecord([{ ...provoRec, primary_venue_id: null }, { ...sandyRec, primary_venue_id: null }]).id, 'r1');
  assert.equal(mainRecord([{ ...sandyRec, status: 'leaver' }]), null);
});

test('12 Jan: starts as Server at Sandy, $15.00 an hour', () => {
  const today = '2027-01-12';
  const { main, others } = personJobs([sandyRec], roles, names);
  assert.deepEqual(others, []);
  const job = jobInfoPlan(main, [], { ...ctxBase, today, startDate: '2027-01-12' });
  assert.deepEqual(job.row, { date: '2027-01-12', location: 'Sandy', jobTitle: 'Server' });
  const pay = compensationPlan(main, [], { ...ctxBase, today, startDate: '2027-01-12' });
  assert.deepEqual(pay.row, { startDate: '2027-01-12', rate: { value: '15.00', currency: 'USD' }, type: 'Hourly', paidPer: 'Hour' });
  // the next check: BambooHR now shows both rows, so nothing is sent again
  assert.equal(jobInfoPlan(main, [{ id: '1', date: '2027-01-12', location: 'Sandy', jobTitle: 'Server' }], { ...ctxBase, today }), null);
  assert.equal(compensationPlan(main, [{ id: '1', startDate: '2027-01-12', rate: { value: '15.00', currency: 'USD' }, type: 'Hourly' }], { ...ctxBase, today }), null);
});

test('job title matched by name ignoring case, or a saved choice; else blocked', () => {
  const { main } = personJobs([{ ...sandyRec, role_key: 'lead', location_id: SANDY }], { [SANDY]: { lead: { label: 'Shift lead', base_rate: 17 } } }, names);
  assert.equal(jobInfoPlan(main, [], { ...ctxBase, today: '2027-01-12' }).row.jobTitle, 'Shift Lead');
  const odd = personJobs([{ ...sandyRec, role_key: 'x' }], { [SANDY]: { x: { label: 'Pizzaiolo', base_rate: 16 } } }, names).main;
  assert.match(jobInfoPlan(odd, [], { ...ctxBase, today: '2027-01-12' }).blocked, /job title for Pizzaiolo/);
  assert.equal(jobInfoPlan(odd, [], { ...ctxBase, jobMap: { pizzaiolo: 'Server' }, today: '2027-01-12' }).row.jobTitle, 'Server');
  const elsewhere = { ...odd, site: 'Daybreak', locationId: 'loc-d' };
  assert.match(jobInfoPlan(elsewhere, [], { ...ctxBase, jobMap: { pizzaiolo: 'Server' }, today: '2027-01-12' }).blocked, /location for Daybreak/);
});

test('1 Feb: Provo added as Shift lead at $17.00; job information stays Server at Sandy', () => {
  const today = '2027-02-01';
  const { main, others } = personJobs([sandyRec, provoRec], roles, names);
  const jobRows = [{ id: '1', date: '2027-01-12', location: 'Sandy', jobTitle: 'Server' }];
  assert.equal(jobInfoPlan(main, jobRows, { ...ctxBase, today }), null);
  const table = findPositionsTable(TABLES);
  assert.equal(table.alias, 'customServOSPositions');
  const ops = otherSitesPlan(others, table, [], { today, currency: 'USD' });
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].add, { customPosition: 'Shift lead', customSite: 'Provo', customStartDate: '2027-02-01', customRate: { value: '17.00', currency: 'USD' } });
  // sent: nothing more
  const rows = [{ id: '7', customPosition: 'Shift lead', customSite: 'Provo', customRate: '17.00 USD', customStartDate: '2027-02-01', customEndDate: null }];
  assert.deepEqual(otherSitesPlan(others, table, rows, { today, currency: 'USD' }), []);
  // without the table: one clear line, not a failure per person
  assert.match(otherSitesPlan(others, null, [], { today }).blocked, /ServOS positions table/);
  assert.deepEqual(otherSitesPlan([], null, [], { today }), []);
});

test('Provo rate rise ends the old row and adds a new one; leaving Provo ends it', () => {
  const today = '2027-04-01';
  const table = findPositionsTable(TABLES);
  const rows = [{ id: '7', customPosition: 'Shift lead', customSite: 'Provo', customRate: { value: '17.00', currency: 'USD' }, customStartDate: '2027-02-01', customEndDate: '' }];
  const { others } = personJobs([sandyRec, { ...provoRec, rate_override: 18 }], roles, names);
  const ops = otherSitesPlan(others, table, rows, { today, currency: 'USD' });
  assert.equal(ops.length, 2);
  assert.equal(ops[0].add.customStartDate, '2027-04-01');
  assert.deepEqual(ops[1], { end: '7', row: { customEndDate: '2027-04-01' }, summary: 'Other site ended: Shift lead at Provo', date: '2027-04-01' });
  const gone = otherSitesPlan([], table, rows, { today, currency: 'USD' });
  assert.deepEqual(gone.map((o) => o.end), ['7']);
});

test('1 Mar: Sandy pay rise to $16.00 dated the day it took effect; the $15.00 row stays', () => {
  const today = '2027-03-02';
  const { main } = personJobs([{ ...sandyRec, rate_override: 16 }, provoRec], roles, names);
  const changes = [
    { target_kind: 'staff', staff_id: 'r1', effective_from: '2027-03-01', status: 'applied', new_rate: 16 },
    { target_kind: 'staff', staff_id: 'r1', effective_from: '2027-04-01', status: 'scheduled', new_rate: 18 },
    { target_kind: 'staff', staff_id: 'r2', effective_from: '2027-03-02', status: 'applied', new_rate: 17 },
  ];
  const effective = payEffectiveDate(main, changes, today);
  assert.equal(effective, '2027-03-01');
  const rows = [{ id: '1', startDate: '2027-01-12', rate: { value: '15.00', currency: 'USD' }, type: 'Hourly' }];
  const pay = compensationPlan(main, rows, { ...ctxBase, today, effective });
  assert.deepEqual(pay.row, { startDate: '2027-03-01', rate: { value: '16.00', currency: 'USD' }, type: 'Hourly', paidPer: 'Hour' });
  // a job wide rise at the site counts too
  assert.equal(payEffectiveDate(main, [{ target_kind: 'role', role_key: 'server', location_id: SANDY, effective_from: '2027-02-20', status: 'applied', new_rate: 16 }], today), '2027-02-20');
  // no scheduled change: today
  assert.equal(compensationPlan(main, rows, { ...ctxBase, today, effective: null }).row.startDate, today);
});

test('a pay row is never dated before the row BambooHR shows now', () => {
  const { main } = personJobs([{ ...sandyRec, rate_override: 16 }], roles, names);
  const rows = [{ id: '3', startDate: '2027-03-05', rate: '15.50', type: 'Hourly' }];
  assert.equal(compensationPlan(main, rows, { ...ctxBase, today: '2027-03-06', effective: '2027-03-01' }).row.startDate, '2027-03-06');
  const same = compensationPlan(main, rows, { ...ctxBase, today: '2027-03-05', effective: '2027-03-01' });
  assert.equal(same.change, '3', 'BambooHR row dated today: corrected, not dated before it');
  assert.equal(same.row.startDate, '2027-03-05');
  // a future dated row in BambooHR is not the current one
  assert.equal(currentRow([{ id: '1', startDate: '2027-01-01' }, { id: '2', startDate: '2099-01-01' }], 'startDate', '2027-03-06').id, '1');
});

test('salary is sent as a yearly amount; no pay set sends nothing', () => {
  const { main } = personJobs([{ ...sandyRec, contract_type: 'salaried', salary_annual: 52000, rate_override: null }], roles, names);
  const pay = compensationPlan(main, [], { ...ctxBase, today: '2027-01-12', startDate: '2027-01-12' });
  assert.deepEqual(pay.row.rate, { value: '52000.00', currency: 'USD' });
  assert.equal(pay.row.type, 'Salary');
  assert.equal(pay.row.paidPer, 'Year');
  const none = personJobs([{ ...sandyRec, rate_override: null, role_key: 'nobody' }], roles, names).main;
  assert.equal(compensationPlan(none, [], { ...ctxBase, today: '2027-01-12' }), null);
  assert.equal(rateValue('1,250.50 USD'), 1250.5);
});

const TYPES = { holiday: { id: '78', units: 'hours' }, sick: { id: '79', units: 'hours' }, unpaid: { id: '80', units: 'days' } };

test('10 Mar: 8 hours PTO approved goes to BambooHR approved; sent once', () => {
  const pto = { id: 't1', type: 'holiday', start_date: '2027-03-20', end_date: '2027-03-20', days: 1, deducted_hours: 8, status: 'approved', decided_at: '2027-03-10T16:00:00Z' };
  const { ops, blocked } = timeOffPlan([pto], {}, TYPES, '2027-03-01');
  assert.deepEqual(blocked, []);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].body, { status: 'approved', start: '2027-03-20', end: '2027-03-20', timeOffTypeId: '78', amount: 8, notes: [{ from: 'manager', note: 'Approved in ServOS' }] });
  const sent = { t1: { bamboo_id: '555', state: 'sent', detail: { print: ops[0].print } } };
  assert.deepEqual(timeOffPlan([pto], sent, TYPES, '2027-03-01').ops, []);
});

test('12 Mar: cancelled in ServOS cancels it in BambooHR; changed dates replace it', () => {
  const pto = { id: 't1', type: 'holiday', start_date: '2027-03-20', end_date: '2027-03-20', days: 1, deducted_hours: 8, status: 'approved', decided_at: '2027-03-10' };
  const first = timeOffPlan([pto], {}, TYPES, '2027-03-01').ops[0];
  const sent = { t1: { bamboo_id: '555', state: 'sent', detail: { print: first.print, words: '2027-03-20, 8 hours' } } };
  const cancelled = timeOffPlan([{ ...pto, status: 'cancelled' }], sent, TYPES, '2027-03-01').ops;
  assert.deepEqual(cancelled, [{ cancel: 't1', bambooId: '555', summary: 'Time off cancelled (was 2027-03-20, 8 hours)' }]);
  assert.equal(timeOffPlan([], sent, TYPES, '2027-03-01').ops[0].cancel, 't1', 'deleted in ServOS: cancelled too');
  const moved = timeOffPlan([{ ...pto, start_date: '2027-03-21', end_date: '2027-03-21' }], sent, TYPES, '2027-03-01').ops;
  assert.equal(moved[0].body.previousRequest, '555');
  assert.equal(moved[0].body.start, '2027-03-21');
});

test('time off from before going live is not sent; a missing type is blocked; units follow BambooHR', () => {
  const old = { id: 't0', type: 'holiday', start_date: '2027-03-20', end_date: '2027-03-20', days: 1, status: 'approved', decided_at: '2027-02-01' };
  assert.deepEqual(timeOffPlan([old], {}, TYPES, '2027-03-01').ops, []);
  const parental = { id: 't2', type: 'parental', start_date: '2027-05-01', end_date: '2027-05-10', days: 8, status: 'approved', decided_at: '2027-04-01' };
  assert.deepEqual(timeOffPlan([parental], {}, TYPES, '2027-03-01').blocked, ['Pick the BambooHR time off type for parental']);
  assert.equal(timeOffAmount({ days: 2, deducted_hours: null }, 'hours'), 16);
  assert.equal(timeOffAmount({ days: 2, deducted_hours: 13.5 }, 'hours'), 13.5);
  assert.equal(timeOffAmount({ days: 2, deducted_hours: 13.5 }, 'days'), 2);
  assert.deepEqual(timeOffPlan([{ ...old, status: 'pending', decided_at: '2027-03-05' }], {}, TYPES, '2027-03-01').ops, []);
});

test('5 Jan: signed offer letter and contract go to the folder HR picked, once each', () => {
  const onb = { id: 'o1', meta: {
    offerHtml: '<p>Dear Jordan</p>', offerAccepted: { acceptedAt: '2027-01-05T10:00:00Z', ip: '1.2.3.4' },
    contractHtml: '<h1>Contract</h1>', signature: { name: 'Jordan Lee', signedAt: '2027-01-05T10:05:00Z', ip: '1.2.3.4' },
  } };
  const { ops } = documentsPlan([onb], {}, '17', { name: 'Jordan Lee' });
  assert.deepEqual(ops.map((o) => [o.upload, o.fileName]), [
    ['o1:offer', 'Offer letter - Jordan Lee - signed 2027-01-05.pdf'],
    ['o1:contract', 'Contract - Jordan Lee - signed 2027-01-05.pdf'],
  ]);
  assert.deepEqual(documentsPlan([onb], { 'o1:offer': {}, 'o1:contract': {} }, '17', { name: 'Jordan Lee' }).ops, []);
  assert.match(documentsPlan([onb], {}, null, { name: 'Jordan Lee' }).blocked, /file folder/);
  assert.deepEqual(documentsPlan([{ id: 'o2', meta: { contractHtml: '<p>x</p>' } }], {}, '17', {}).ops, [], 'not signed yet: nothing');
  const uploaded = documentsPlan([{ id: 'o3', meta: { contractPath: 'a/b.pdf', signature: { name: 'X', signedAt: '2027-01-02T00:00:00Z' } } }], {}, '17', { name: 'A/B' }).ops;
  assert.equal(uploaded[0].fileName, 'Contract - A B - signed 2027-01-02.pdf');
});

test('letters become clean paragraphs and lines for the PDF', () => {
  const paras = htmlToParagraphs('<h1>Offer</h1><p>Dear&nbsp;Jordan,<br>Welcome &amp; hello</p><ul><li>Pay: $15</li><li>Start: 12 Jan</li></ul><script>x()</script>');
  assert.deepEqual(paras, ['Offer', 'Dear Jordan,\nWelcome & hello', '- Pay: $15', '- Start: 12 Jan']);
  assert.equal(pdfSafe('It\u2019s \u201Cfine\u201D \u2014 ok \u2026 \u{1F600}'), 'It\'s "fine" - ok ... ');
  const lines = wrapText('one two three four five', 9, (s) => s.length);
  assert.deepEqual(lines, ['one two', 'three', 'four five']);
  assert.deepEqual(wrapText('abcdefghijkl', 5, (s) => s.length), ['abcde', 'fghij', 'kl']);
  assert.deepEqual(signatureLines('contract', { signature: { name: 'Jordan Lee', signedAt: '2027-01-05T10:05:00Z', ip: '1.2.3.4' } }, { name: 'Jordan Lee' }, 'Sandy'),
    ['Signed online through ServOS', 'Signed by: Jordan Lee', 'Signed: 2027-01-05T10:05:00Z (UTC)', 'From IP address: 1.2.3.4', 'Site: Sandy']);
});

test('preview logs only a changed plan; failures wait longer each time', () => {
  const a = planPrint([{ summary: 'Pay: 16.00 USD an hour', date: '2027-03-01' }], []);
  assert.equal(a, planPrint([{ summary: 'Pay: 16.00 USD an hour', date: '2027-03-01' }], []));
  assert.notEqual(a, planPrint([{ summary: 'Pay: 16.50 USD an hour', date: '2027-03-01' }], []));
  assert.deepEqual([1, 2, 3, 4, 9].map(retryDelayMinutes), [5, 30, 120, 1440, 1440]);
});

test('a second change the same day corrects BambooHR\'s row dated today, never adds a clashing row', () => {
  const today = '2027-03-01';
  const { main } = personJobs([{ ...sandyRec, rate_override: 16 }], roles, names);
  const pay = compensationPlan(main, [{ id: '7', startDate: today, rate: { value: '15.00', currency: 'USD' }, type: 'Hourly' }], { ...ctxBase, today });
  assert.equal(pay.change, '7');
  assert.equal(pay.row.startDate, today);
  assert.equal(pay.row.rate.value, '16.00');
  const job = jobInfoPlan(main, [{ id: '8', date: today, location: 'Provo', jobTitle: 'Server' }], { ...ctxBase, today });
  assert.equal(job.change, '8');
  assert.equal(job.row.location, 'Sandy');
  // an earlier row: a new dated row as before
  const later = compensationPlan(main, [{ id: '7', startDate: '2027-02-01', rate: { value: '15.00' }, type: 'Hourly' }], { ...ctxBase, today });
  assert.equal(later.change, undefined);
  assert.equal(later.row.startDate, today);
});

test('review fixes: name match needs agreeing emails; 0000-00-00 is no date; pay date only from the change that set it', () => {
  const emps = [{ id: '51', firstName: 'Alex', lastName: 'Kim', workEmail: 'alex.kim@office.com' }];
  assert.equal(suggestMatch({ email: 'alexk@gmail.com', name: 'Alex Kim' }, emps), null, 'emails differ: no name match');
  assert.deepEqual(suggestMatch({ email: null, name: 'Alex Kim' }, emps), { id: '51', by: 'name' });
  // a positions row BambooHR shows with an empty end date is still open
  assert.equal(currentRow([{ id: '1', startDate: '0000-00-00' }], 'startDate', '2027-03-06'), null);
  const job = { recordId: 'r1', roleKey: 'server', locationId: SANDY, kind: 'hourly', amount: 18 };
  const changes = [{ status: 'applied', target_kind: 'staff', staff_id: 'r1', effective_from: '2026-06-15', new_rate: 16 }];
  assert.equal(payEffectiveDate(job, changes, '2027-01-10'), null, '$18 set by hand later: not dated 15 Jun');
  assert.equal(payEffectiveDate({ ...job, amount: 16 }, changes, '2027-01-10'), '2026-06-15');
});

test('review fixes: a new dated row keeps department, division and pay schedule from BambooHR', () => {
  const today = '2027-03-10';
  const { main } = personJobs([{ ...sandyRec, rate_override: 16 }], roles, names);
  const job = jobInfoPlan(main, [{ id: '1', date: '2027-01-12', location: 'Provo', jobTitle: 'Server', department: 'Front of house', division: 'Utah', reportsTo: 'Smith, Pat' }], { ...ctxBase, today });
  assert.equal(job.row.department, 'Front of house');
  assert.equal(job.row.division, 'Utah');
  assert.equal(job.row.reportsTo, undefined, 'a name, not an employee number: left alone');
  const pay = compensationPlan(main, [{ id: '2', startDate: '2027-01-12', rate: { value: '15.00' }, type: 'Hourly', paySchedule: 'Bi-weekly', exempt: 'Non-exempt' }], { ...ctxBase, today });
  assert.equal(pay.row.paySchedule, 'Bi-weekly');
  assert.equal(pay.row.exempt, 'Non-exempt');
});

test('review fixes: time off goes by the moment it was decided, never a later edit; a cut off send is never sent again', () => {
  const map = { holiday: { id: '78', units: 'hours' } };
  const goLive = '2027-03-01T15:00:00.000Z';
  const before = { id: 't1', type: 'holiday', status: 'approved', start_date: '2027-04-01', end_date: '2027-04-01', days: 1, created_at: '2027-02-01T10:00:00Z', updated_at: '2027-03-05T10:00:00Z' };
  assert.equal(timeOffPlan([before], {}, map, goLive).ops.length, 0, 'edited after go live, decided before');
  const sameDayEarlier = { ...before, id: 't2', decided_at: '2027-03-01T09:00:00Z' };
  assert.equal(timeOffPlan([sameDayEarlier], {}, map, goLive).ops.length, 0, 'decided earlier the same day');
  const after = { ...before, id: 't3', decided_at: '2027-03-01T16:00:00Z' };
  assert.equal(timeOffPlan([after], {}, map, goLive).ops.length, 1);
  const r = timeOffPlan([after], { t3: { state: 'sending', bamboo_id: null } }, map, goLive);
  assert.equal(r.ops.length, 0);
  assert.match(r.blocked[0], /may already be in BambooHR/);
});

test('second review: no BambooHR number means a hand change; a cut off send whose request is gone is flagged; a change without an amount never dates pay', () => {
  const map = { holiday: { id: '78', units: 'hours' } };
  const goLive = '2027-03-01T15:00:00.000Z';
  const req = { id: 't1', type: 'holiday', status: 'approved', start_date: '2027-04-01', end_date: '2027-04-01', days: 1, decided_at: '2027-03-02T10:00:00Z' };
  // sent, confirmed by hand, no number: a cancel asks for a hand cancel, never a call with no number
  let r = timeOffPlan([{ ...req, status: 'cancelled' }], { t1: { state: 'sent', bamboo_id: null, detail: { words: '1 Apr' } } }, map, goLive);
  assert.equal(r.ops.length, 0); assert.match(r.blocked[0], /by hand/);
  // changed dates, no number: by hand
  r = timeOffPlan([{ ...req, end_date: '2027-04-02', days: 2 }], { t1: { state: 'sent', bamboo_id: null, detail: { print: 'old' } } }, map, goLive);
  assert.equal(r.ops.length, 0); assert.match(r.blocked[0], /by hand/);
  // a cut off send whose request was then cancelled
  r = timeOffPlan([], { t1: { state: 'sending', bamboo_id: null } }, map, goLive);
  assert.equal(r.ops.length, 0); assert.match(r.blocked[0], /may already be in BambooHR/);
  const job = { recordId: 'r1', roleKey: 'server', locationId: SANDY, kind: 'hourly', amount: 16 };
  assert.equal(payEffectiveDate(job, [{ status: 'applied', target_kind: 'staff', staff_id: 'r1', effective_from: '2026-06-15', new_rate: null, new_salary_annual: 40000 }], '2027-01-10'), null);
});

// ── 5.12.343: new starters and leavers ──
import { autoAddDecision, leaverPlan, rehirePlan, NEW_STARTER_WAIT_MIN, LEFT_NOTE, BACK_NOTE } from '../../supabase/functions/_shared/bamboohrPlan.js';

test('5.12.343 a new starter is added only if first added after sending went On, after the wait', () => {
  const live = '2027-01-01T10:00:00.000Z';
  const p = (createdAt, extra = {}) => ({ name: 'Riley Stone', active: true, createdAt, ...extra });
  assert.deepEqual(autoAddDecision(p('2026-12-01T10:00:00.000Z'), { goLiveAt: live, now: '2027-01-02T00:00:00.000Z' }), { no: 'before' }, 'there before going On: by hand');
  assert.deepEqual(autoAddDecision(p('2027-01-01T11:00:00.000Z'), { goLiveAt: null }), { no: 'before' }, 'never On: nothing added');
  assert.ok('wait' in autoAddDecision(p('2027-01-01T11:00:00.000Z'), { goLiveAt: live, now: '2027-01-01T11:10:00.000Z' }));
  assert.equal(NEW_STARTER_WAIT_MIN, 30);
  assert.deepEqual(autoAddDecision(p('2027-01-01T11:00:00.000Z'), { goLiveAt: live, now: '2027-01-01T11:31:00.000Z' }), { add: true });
  assert.deepEqual(autoAddDecision(p('2027-01-01T11:00:00.000Z'), { autoAdd: false, goLiveAt: live, now: '2027-01-02T00:00:00.000Z' }), { no: 'off' });
  assert.deepEqual(autoAddDecision(p('2027-01-01T11:00:00.000Z', { active: false }), { goLiveAt: live, now: '2027-01-02T00:00:00.000Z' }), { no: 'leaver' });
});

test('5.12.343 groupPeople keeps when a person was first added and their last day', () => {
  const [p] = groupPeople([
    { id: 'a', person_id: 'x', name: 'Jo', status: 'leaver', leaver_date: '2027-02-01', created_at: '2027-01-05T00:00:00Z' },
    { id: 'b', person_id: 'x', name: 'Jo', status: 'leaver', leaver_date: '2027-03-01', created_at: '2027-01-02T00:00:00Z' },
  ]);
  assert.equal(p.active, false); assert.equal(p.leaverDate, '2027-03-01'); assert.equal(p.createdAt, '2027-01-02T00:00:00.000Z');
});

test('5.12.343 a leaver is ended once, dated their last day, with the type HR picked', () => {
  const ctx = { today: '2027-03-05', goLiveDate: '2027-01-01', statusOptions: ['Full-Time', 'Terminated'], terminationType: '31' };
  const op = leaverPlan({ leaverDate: '2027-03-01' }, [{ id: '1', date: '2026-06-01', employmentStatus: 'Full-Time' }], ctx);
  assert.deepEqual(op.row, { date: '2027-03-01', employmentStatus: 'Terminated', comment: LEFT_NOTE, terminationTypeId: '31' });
  assert.equal(leaverPlan({ leaverDate: '2027-03-01' }, [{ date: '2026-06-01', employmentStatus: 'Full-Time' }, { date: '2027-03-01', employmentStatus: 'Terminated' }], ctx), null, 'already ended');
  assert.ok(leaverPlan({ leaverDate: '2026-12-01' }, [], ctx).skip, 'left before going On');
  assert.ok(leaverPlan({ leaverDate: '2027-03-01' }, [], { ...ctx, statusOptions: ['Full-Time'] }).blocked, 'no Terminated status');
  assert.equal(leaverPlan({ leaverDate: null }, [], ctx).row.date, '2027-03-05', 'no last day: today');
});

test('5.12.343 back at work undoes only a ServOS end, never one HR typed', () => {
  const rows = [{ date: '2026-06-01', employmentStatus: 'Part-Time' }, { date: '2027-03-01', employmentStatus: 'Terminated', comment: LEFT_NOTE }];
  assert.deepEqual(rehirePlan(rows, { today: '2027-04-01' }).row, { date: '2027-04-01', employmentStatus: 'Part-Time', comment: BACK_NOTE });
  assert.equal(rehirePlan([rows[0], { ...rows[1], comment: 'HR' }], { today: '2027-04-01' }), null);
  assert.equal(rehirePlan([rows[0]], { today: '2027-04-01' }), null);
  assert.ok(rehirePlan([rows[1]], { today: '2027-04-01' }).blocked);
});

// ── 5.12.343 review fixes ──
import { autoAddClash } from '../../supabase/functions/_shared/bamboohrPlan.js';

test('5.12.343 a new starter who may already be in BambooHR (any status) or in ServOS is left to HR', () => {
  const p = { key: 'n1', name: 'Riley Stone', email: 'riley@example.com' };
  assert.match(autoAddClash(p, [{ id: '9', firstName: 'R', lastName: 'S', workEmail: 'RILEY@example.com' }], []), /this email/);
  assert.match(autoAddClash(p, [{ id: '9', firstName: 'Riley', lastName: 'Stone' }], []), /called Riley Stone/);
  assert.match(autoAddClash(p, [], [{ key: 'old', name: 'Riley Stone', email: null }]), /Another ServOS record/);
  assert.equal(autoAddClash(p, [{ id: '9', firstName: 'Sam', lastName: 'Taylor', workEmail: 'sam@example.com' }], [p]), null);
});

test('5.12.343 staff imported after going On with an old start date are not new starters', () => {
  const d = autoAddDecision({ name: 'Old Hand', active: true, createdAt: '2027-01-02T00:00:00.000Z', startDate: '2025-05-01' }, { goLiveAt: '2027-01-01T00:00:00.000Z', goLiveDate: '2027-01-01', now: '2027-01-03T00:00:00.000Z' });
  assert.deepEqual(d, { no: 'before' });
});

test('5.12.343 a leaver status HR picked (not Terminated) is still undone, and never added twice', () => {
  const rows = [{ date: '2026-06-01', employmentStatus: 'Full-Time' }, { date: '2027-03-01', employmentStatus: 'Inactive', comment: LEFT_NOTE }];
  assert.equal(rehirePlan(rows, { today: '2027-04-01', leaverStatus: 'Inactive' }).row.employmentStatus, 'Full-Time');
  assert.equal(leaverPlan({ leaverDate: '2027-03-01' }, rows, { today: '2027-03-05', goLiveDate: '2027-01-01', leaverStatus: 'Inactive', statusOptions: [] }), null);
});
