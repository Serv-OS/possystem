// 5.12.151: the QuickBooks Payroll (US) file, one per employer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { employerPayroll, uploadCsv, checkSheetCsv } from '../../supabase/functions/_shared/qboPayrollFile.js';

const records = [
  { id: 'sam-sandy', name: 'Sam Lee', person_id: 'P-SAM', location_id: 'sandy' },
  { id: 'sam-provo', name: 'Sam Lee', person_id: 'P-SAM', location_id: 'provo' },
  { id: 'jo', name: 'Jo Hart', person_id: null, location_id: 'sandy' },
  { id: 'kim', name: '=Kim', person_id: null, location_id: 'provo' },
];
const sandy = { ok: true, pendingTimesheets: 0, unattributedTips: 0, staff: [
  { staff_id: 'sam-sandy', regular_hours: 28, overtime_hours: 0, pay: 59.64, regular_rate: 10.28, tips_direct: 120, tips_tronc: 0, tips: 120, tips_cash_declared: 15, tips_by_role: { server: 120 } },
  { staff_id: 'jo', regular_hours: 30, overtime_hours: 0, pay: 450, tips_direct: 0, tips_tronc: 0, tips: 0, tip_credit_topup: 4.5 },
] };
const provo = { ok: true, pendingTimesheets: 0, unattributedTips: 2, staff: [
  { staff_id: 'sam-provo', regular_hours: 12, overtime_hours: 6, overtime_premium: 30.84, pay: 270, regular_rate: 10.28, tips_direct: 40, tips_tronc: 10, tips: 50, tips_paid_cash: 20, tips_on_payroll: 30, tips_by_role: { server: 40 } },
  { staff_id: 'kim', regular_hours: 0, overtime_hours: 0, pay: 0, tips: 0 },
] };

test('one line per person across the employer\'s sites; tips split into Paycheck and Cash', () => {
  const rep = employerPayroll({ sites: [{ locationId: 'sandy', name: 'Sandy', run: sandy }, { locationId: 'provo', name: 'Provo', run: provo }], records, ids: new Map([['P-SAM', { payrollNumber: 'E12' }]]) });
  const sam = rep.people.find((p) => p.key === 'P-SAM');
  assert.deepEqual([sam.regular, sam.overtime, sam.overtimePremium], [40, 6, 30.84]);
  assert.equal(sam.paycheckTips, 150, 'Sandy 120 + Provo 30 still owed');
  assert.equal(sam.paidCash, 20);
  assert.equal(sam.declaredCash, 15);
  assert.equal(sam.cashTips, 35);
  assert.deepEqual(sam.byRole, { server: 160 });
  assert.deepEqual(sam.sites, ['Sandy', 'Provo']);
  assert.equal(sam.employeeId, 'E12');
  assert.equal(sam.blendedRate, 10.28);
  assert.equal(rep.people.length, 2, 'Kim has nothing in the period');
  assert.ok(rep.ready);
  assert.match(rep.checks.find((c) => /no known server/.test(c.text)).text, /^Provo: \$2\.00/);
  assert.ok(rep.checks.some((c) => /Tip credit make up is owed to 1 person/.test(c.text)));
  assert.ok(rep.checks.some((c) => /1 person works at more than one site/.test(c.text)));
  assert.equal(rep.totals.paycheckTips, 150);
});

test('pending timesheets or a failed site stop the file', () => {
  const rep = employerPayroll({ sites: [{ name: 'Sandy', run: { ...sandy, pendingTimesheets: 2 } }, { name: 'Provo', run: { ok: false, error: 'boom' } }], records });
  assert.equal(rep.ready, false);
  assert.match(rep.checks[0].text, /Sandy: 2 timesheets are still pending/);
  assert.match(rep.checks.find((c) => c.level === 'stop' && /Provo/.test(c.text)).text, /could not be worked out \(boom\)/);
});

test('the upload file has only QuickBooks pay columns; the check sheet has the rest, safe from formulas', () => {
  const rep = employerPayroll({ sites: [{ name: 'Sandy', run: sandy }, { name: 'Provo', run: provo }], records });
  const up = uploadCsv(rep).split('\n');
  assert.equal(up[0], '"Employee","Employee ID","Regular Pay","Overtime Pay","Paycheck Tips","Cash Tips"');
  assert.equal(up[2], '"Sam Lee","","40.00","6.00","150.00","35.00"');
  const sheet = checkSheetCsv(rep, { employerName: 'Mozz Sandy LLC', from: '2026-12-01', to: '2026-12-15' });
  assert.match(sheet, /"Mozz Sandy LLC payroll 2026-12-01 to 2026-12-15"/);
  assert.match(sheet, /"Jo Hart","","Sandy","30.00".*"4.50"/);
  assert.match(sheet, /Add from file/);
  const withKim = employerPayroll({ sites: [{ name: 'Provo', run: { ...provo, staff: [{ staff_id: 'kim', regular_hours: 2, pay: 20 }] } }], records });
  assert.match(uploadCsv(withKim), /"'=Kim"/);
});
