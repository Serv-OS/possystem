// 5.12.221: payroll adjustments (HR feedback, 5 Dec 2026). Rules in supabase/functions/_shared/payAdjust.js.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanAdjustment, adjustmentsForPeriod, adjustmentSums, adjTypeLabel, adjLineWords, adjDetails, adjFileNote, ADJ_TYPES,
} from '../../supabase/functions/_shared/payAdjust.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const good = { staff_id: 's1', type: 'advance', direction: 'deduct', amount: '50', tax: 'after', apply_on: '2026-12-10', note: 'Advance paid back, 1 of 2' };

describe('checking what the manager typed', () => {
  it('a deduction is stored negative, an addition positive, to the penny', () => {
    assert.deepEqual(cleanAdjustment(good), { ok: true, adj: { staff_id: 's1', apply_on: '2026-12-10', type: 'advance', amount: -50, tax: 'after', note: 'Advance paid back, 1 of 2' } });
    assert.equal(cleanAdjustment({ ...good, direction: 'add', amount: '12.345' }).adj.amount, 12.35);
    assert.equal(cleanAdjustment({ ...good, amount: '£1,250.50' }).adj.amount, -1250.5);
  });
  it('refuses anything missing or wrong, in plain words', () => {
    for (const bad of [
      { ...good, staff_id: '' }, { ...good, type: 'made-up' }, { ...good, direction: 'sideways' },
      { ...good, amount: '0' }, { ...good, amount: 'abc' }, { ...good, amount: '200000' }, { ...good, tax: 'maybe' },
      { ...good, apply_on: '10/12/2026' }, { ...good, note: '' }, { ...good, note: ' a ' },
    ]) {
      const r = cleanAdjustment(bad);
      assert.equal(r.ok, false);
      assert.ok(r.error.length > 10);
    }
  });
  it('tidies the note (spaces, control characters, length)', () => {
    const r = cleanAdjustment({ ...good, note: `  two\u0007   spaces\n${'x'.repeat(400)}` });
    assert.equal(r.ok, true);
    assert.ok(r.adj.note.startsWith('two spaces x'));
    assert.equal(r.adj.note.length, 300);
  });
});

describe('which pay period an adjustment is paid in', () => {
  const rows = [
    { id: 'a', staff_id: 's1', apply_on: '2026-12-03', amount: 10, tax: 'before', payroll_run_id: null },
    { id: 'b', staff_id: 's1', apply_on: '2026-11-20', amount: -5, tax: 'after', payroll_run_id: null },   // missed, paid next
    { id: 'c', staff_id: 's2', apply_on: '2027-01-02', amount: 7, tax: 'before', payroll_run_id: null },   // later period
    { id: 'd', staff_id: 's2', apply_on: '2026-11-03', amount: 9, tax: 'before', payroll_run_id: 'run1' }, // paid already
    { id: 'e', staff_id: 's2', apply_on: '2026-12-03', amount: 9, tax: 'before', payroll_run_id: null, deleted_at: '2026-12-04T10:00:00Z' },
  ];
  it('an open period takes the unpaid ones up to its last day, never deleted or already paid', () => {
    assert.deepEqual(adjustmentsForPeriod(rows, { to: '2026-12-31', runId: null }).map((r) => r.id), ['a', 'b']);
  });
  it('a closed period shows exactly what its run paid', () => {
    assert.deepEqual(adjustmentsForPeriod(rows, { to: '2026-11-30', runId: 'run1' }).map((r) => r.id), ['d']);
  });
  it('sums per person, before and after tax kept apart, signed', () => {
    const s = adjustmentSums(adjustmentsForPeriod(rows, { to: '2026-12-31', runId: null }));
    assert.deepEqual(Object.keys(s), ['s1']);
    assert.equal(s.s1.before, 10);
    assert.equal(s.s1.after, -5);
    assert.deepEqual(s.s1.lines.map((l) => l.id), ['b', 'a']);   // oldest first
  });
});

describe('words', () => {
  it('US venues read their own words', () => {
    assert.equal(adjTypeLabel('attachment', 'UK'), 'Attachment of earnings (HMRC, DWP, council, court)');
    assert.equal(adjTypeLabel('attachment', 'US'), 'Wage garnishment');
    assert.equal(adjTypeLabel('sacrifice', 'US'), 'Pre-tax deduction');
    assert.equal(adjTypeLabel('nope', 'UK'), 'Adjustment');
  });
  it('every type has a sign and a tax rule', () => {
    for (const t of ADJ_TYPES) { assert.ok(['add', 'deduct', 'either'].includes(t.sign)); assert.ok(['before', 'after'].includes(t.tax)); }
  });
  it('the payroll file cell says what, how much, which tax and why', () => {
    const lines = [{ type: 'advance', amount: -50, tax: 'after', note: 'paid back' }, { type: 'bonus', amount: 25, tax: 'before', note: '' }];
    assert.equal(adjLineWords(lines[0], 'UK'), 'Advance paid back -50.00 (after tax): paid back');
    assert.equal(adjDetails(lines, 'UK'), 'Advance paid back -50.00 (after tax): paid back; Bonus or commission +25.00 (before tax)');
    assert.match(adjFileNote('UK'), /not in Gross total/);
    assert.match(adjFileNote('UK'), /National Minimum Wage/);
    assert.match(adjFileNote('US'), /not in Total/);
  });
});

describe('wiring', () => {
  const fn = read('../../supabase/functions/workforce-compute/index.ts');
  const sql = read('../../supabase/migrations/20270107a_OPS_wf_pay_adjustments.sql');
  it('the server checks the role, keeps adjustments out of total, and stamps them on close', () => {
    assert.match(fn, /action === 'adjust\.list' \|\| action === 'adjust\.add' \|\| action === 'adjust\.delete'/);
    assert.match(fn, /\['owner', 'admin', 'manager'\]\.includes\(myRole\)/);
    assert.match(fn, /line\.adj_before_tax = /);
    assert.doesNotMatch(fn, /line\.total = round2\(line\.total \+ (a\?\.|line\.adj)/);
    assert.match(fn, /from\('wf_pay_adjustments'\)\s*\.update\(\{ payroll_run_id: run\.id \}\)/);
    assert.match(fn, /cannot be deleted/);
  });
  it('payroll still works before the SQL is run', () => {
    assert.match(fn, /tableMissing\(error\) \? \{ rows: \[\] as any\[\], missing: true \}/);
  });
  it('the table is closed to browsers', () => {
    assert.match(sql, /enable row level security/);
    assert.match(sql, /revoke all on public\.wf_pay_adjustments from anon, authenticated/);
    assert.doesNotMatch(sql, /create policy/i);
  });
  it('Payroll and Timesheets open the adjustments, and the files carry the columns', () => {
    const pay = read('../backoffice/sections/workforce/WfPayroll.jsx');
    const ts = read('../backoffice/sections/workforce/WfTimesheets.jsx');
    assert.match(pay, /<PayAdjustmentsModal/);
    assert.match(ts, /<PayAdjustmentsModal/);
    assert.match(pay, /'Adjustments before tax', 'Adjustments after tax', 'Adjustment details'/);
  });
});
