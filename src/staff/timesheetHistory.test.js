// 5.12.147: the words Back Office shows for a timesheet's history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeChange, whoWords, valueWords, cleanReason, missingReasonColumn } from './timesheetHistory.js';

test('an edit reads as field: before to after, with the reason and who', () => {
  const d = describeChange({
    action: 'update', changed: ['actual_hours', 'clock_out', 'updated_at'],
    before: { actual_hours: null, clock_out: null }, after: { actual_hours: 8, clock_out: '2026-12-01T17:00:00Z' },
    reason: 'Forgot to clock out', by_role: 'authenticated', at: '2026-12-02T09:00:00Z',
  }, { tz: 'America/Denver', locale: 'en-US' });
  assert.equal(d.action, 'Changed');
  assert.equal(d.who, 'Back Office user');
  assert.equal(d.reason, 'Forgot to clock out');
  assert.equal(d.lines[0], 'Hours worked: none to 8');
  assert.match(d.lines[1], /^Clock out: none to Dec 1, 10:00 AM$/);
  assert.equal(d.lines.length, 2, 'updated_at is never a line');
});

test('made and deleted show the main facts; status and who in words', () => {
  const made = describeChange({ action: 'insert', after: { clock_in: '2026-12-01T09:00:00Z', role_key: 'server', status: 'pending' }, by_role: 'service_role' });
  assert.equal(made.action, 'Made');
  assert.equal(made.who, 'Time Clock, POS or Manager app');
  assert.ok(made.lines.includes('Job: server'));
  assert.ok(made.lines.includes('Status: Pending'));
  const gone = describeChange({ action: 'delete', before: { status: 'approved' }, reason: 'Duplicate' });
  assert.equal(gone.action, 'Deleted');
  assert.deepEqual(gone.lines, ['Status: Approved']);
  assert.equal(whoWords({ by_role: 'postgres' }), 'Database (by hand)');
  assert.equal(valueWords('status', 'paid'), 'Paid (closed pay run)');
});

test('the reason is trimmed and capped, and a missing column is recognised', () => {
  assert.equal(cleanReason('  late  '), 'late');
  assert.equal(cleanReason(null), '');
  assert.equal(cleanReason('x'.repeat(600)).length, 500);
  assert.ok(missingReasonColumn({ message: "Could not find the 'edit_reason' column of 'wf_timesheets' in the schema cache" }));
  assert.ok(!missingReasonColumn({ message: 'This timesheet is in a closed pay run' }));
});
