// 5.12.152: fixes from the payroll review of 5.12.147 to 5.12.151.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tipLedger, sellerIndex } from '../../supabase/functions/_shared/tipLedger.js';
import { employerPayroll, uploadCsv, checkSheetCsv } from '../../supabase/functions/_shared/qboPayrollFile.js';

const W = { fromMs: Date.parse('2026-12-01T00:00:00Z'), toMs: Date.parse('2026-12-16T00:00:00Z') };
const sellerOf = sellerIndex([{ id: 'sam', name: 'Sam Lee', pos_user_id: 'pos-sam' }]);
const chk = (refunds, closed = '2026-12-05T19:00:00Z') => ({ id: 'b', staff_id: 'pos-sam', tip: 6, total: 36, subtotal: 30, status: 'refunded', closed_at: closed,
  tenders: [{ method: 'card', amount: 30, tip: 6 }], refunds });
const refund = (timestamp) => ({ id: 'r1', amount: 36, tipAmount: 6, isFullRefund: true, timestamp, tenderMethod: 'card', cardStatus: 'ok', legs: [] });

test('a POS refund (number timestamp) takes its tip off, like an ISO one', () => {
  for (const ts of [Date.parse('2026-12-06T10:00:00Z'), '2026-12-06T10:00:00Z', String(Date.parse('2026-12-06T10:00:00Z'))]) {
    const rows = [chk([refund(ts)])];
    const L = tipLedger({ saleRows: rows, refundRows: rows, window: W, sellerOf, directShare: 1 });
    assert.equal(L.lines.sam.refunded, 6, `timestamp ${typeof ts}`);
    assert.equal(L.lines.sam.direct, 0);
  }
});

test('a refund of an earlier period tip never makes tips negative; it is flagged', () => {
  const old = chk([refund('2026-12-06T10:00:00Z')], '2026-11-20T19:00:00Z');
  const L = tipLedger({ saleRows: [], refundRows: [old], window: W, sellerOf, directShare: 1 });
  assert.equal(L.lines.sam.direct, 0);
  assert.equal(L.lines.sam.onPayroll, 0);
  assert.deepEqual(L.flags, [{ staffId: 'sam', code: 'refund_over_tips', amount: 6 }]);
  assert.deepEqual(L.lines.sam.byRole, {});
});

test('pool mode: a pooled share handed over in cash is not flagged when the pool share is passed', () => {
  const L = tipLedger({ saleRows: [], refundRows: [], window: W, sellerOf, directShare: 0, tronc: { sam: 40 }, payouts: [{ staff_id: 'sam', amount: 40 }] });
  assert.equal(L.lines.sam.overPaid, 0);
  assert.deepEqual(L.flags, []);
  const over = tipLedger({ saleRows: [], refundRows: [], window: W, sellerOf, directShare: 0, tronc: { sam: 30 }, payouts: [{ staff_id: 'sam', amount: 40 }] });
  assert.equal(over.lines.sam.overPaid, 10);
});

test('workforce-compute passes the pool share to the ledger and pages checks with an id tie break', () => {
  const src = readFileSync(new URL('../../supabase/functions/workforce-compute/index.ts', import.meta.url), 'utf8');
  assert.match(src, /tipLedger\(\{[^\n]*tronc: troncTips/);
  assert.match(src, /\.order\('closed_at'\)\.order\('id'\)\.range/);
  assert.match(src, /if \(pack\.country === 'US'\) line\.paid_hours/);
});

test('QuickBooks file: paid breaks and exempt hours are regular hours; PTO, premiums, salary are carried', () => {
  const run = { ok: true, pendingTimesheets: 0, unattributedTips: 0, staff: [
    { staff_id: 'a', paid_hours: 38.5, regular_hours: 30, overtime_hours: 0, pay: 450, holiday_hours: 8, holiday_pay: 120, premium_pay: 25, tips: 0 },
    { staff_id: 'b', paid_hours: 0, regular_hours: 0, overtime_hours: 0, pay: 0, holiday_hours: 40, holiday_pay: 600, tips: 0 },
    { staff_id: 'c', hours: 0, pay: 0, head_office: true, salary: 2500, tips: 0 },
    { staff_id: 'd', paid_hours: 46, regular_hours: 40, overtime_hours: 4, double_time_hours: 2, pay: 700, tips: 0 },
  ] };
  const records = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `${id.toUpperCase()} Person` }));
  const rep = employerPayroll({ sites: [{ locationId: 's', name: 'S', run }], records });
  const by = Object.fromEntries(rep.people.map((p) => [p.key, p]));
  assert.deepEqual(Object.keys(by).sort(), ['a', 'b', 'c', 'd']);
  assert.equal(by.a.regular, 38.5, 'paid break and exempt hours are paid hours');
  assert.equal(by.d.regular, 40, 'regular = paid less overtime less double time');
  assert.equal(by.b.ptoHours, 40);
  const up = uploadCsv(rep).split('\n');
  assert.equal(up[0], '"Employee","Employee ID","Regular Pay","Overtime Pay","Double Overtime Pay","Vacation Pay","Paycheck Tips","Cash Tips"');
  assert.ok(rep.checks.some((c) => c.level === 'warn' && /other pay that is not in the upload file/.test(c.text)));
  assert.match(checkSheetCsv(rep), /"Paid time off hours".*"Salary"/);
  assert.match(checkSheetCsv(rep), /"2500\.00"/);
  assert.ok(rep.ready);
});

test('QuickBooks file stops when a payroll line has no staff record', () => {
  const run = { ok: true, pendingTimesheets: 0, unattributedTips: 0, staff: [{ staff_id: 'a', regular_hours: 30, tips: 0 }] };
  const rep = employerPayroll({ sites: [{ locationId: 's', name: 'S', run }], records: [] });
  assert.equal(rep.ready, false);
  assert.ok(rep.checks.some((c) => c.level === 'stop' && /no staff record/.test(c.text)));
});

test('QuickBooks file words a refund over tips flag on its own', () => {
  const run = { ok: true, pendingTimesheets: 0, unattributedTips: 0, tipFlags: [{ staffId: 'a', code: 'refund_over_tips', amount: 6 }], staff: [{ staff_id: 'a', regular_hours: 30, tips: 0 }] };
  const rep = employerPayroll({ sites: [{ locationId: 's', name: 'S', run }], records: [{ id: 'a', name: 'A' }] });
  assert.ok(rep.checks.some((c) => /more tips refunded/.test(c.text)));
});

test('xero-payroll: timesheets paged, one Xero employee per person, a sent timesheet with no hours now is taken out', () => {
  const src = readFileSync(new URL('../../supabase/functions/xero-payroll/index.ts', import.meta.url), 'utf8');
  assert.match(src, /\.order\('id', \{ ascending: true \}\)\.range\(off, off \+ 999\)/);
  assert.doesNotMatch(src, /\.limit\(20000\)/);
  assert.match(src, /already matched to someone else here/);
  assert.match(src, /result: 'shared_employee'/);
  assert.match(src, /result: 'removed'/);
});
