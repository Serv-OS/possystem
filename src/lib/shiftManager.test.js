// 5.12.235: AI Shift manager (AI Manager release 3). The rules in _shared/shiftManager.js and the wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shiftFindings, timeWords, shiftLevelOf, SHIFT_AGENT } from '../../supabase/functions/_shared/shiftManager.js';
import { MANAGER_APPROVE_KINDS, AGENTS, approveBody } from '../../supabase/functions/_shared/aiActions.js';
import { isUrgent } from '../../supabase/functions/_shared/aiNotify.js';

const U = '11111111-2222-4333-8444-555555555555';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
// 8 Dec 2026 15:00 London (GMT, so UTC 15:00)
const NOW = Date.parse('2026-12-08T15:00:00Z');
const at = (hhmm, day = '2026-12-08') => new Date(`${day}T${hhmm}:00Z`).toISOString();
const staff = [
  { id: 's1', name: 'Sam Jones', status: 'active' },
  { id: 's2', name: 'Alex Brown', status: 'active' },
  { id: 's3', name: 'Jo Smith', status: 'active' },
  { id: 's4', name: 'Kim Lee', status: 'active' },
  { id: 's5', name: 'Old Leaver', status: 'left' },
];
const shift = (id, staff_id, start, finish, extra = {}) => ({ id, staff_id, shift_date: '2026-12-08', start_time: start, finish_time: finish, status: 'published', ...extra });
const run = (o) => shiftFindings({ staff, timeOff: [], nowMs: NOW, timeZone: 'Europe/London', uk: true, ...o });

test('no show: 30 min late, urgent, names who is free', () => {
  const out = run({ shifts: [shift('a', 's1', '14:30', '22:00'), shift('b', 's2', '09:00', '17:00')], timesheets: [{ id: 't2', staff_id: 's2', shift_id: 'b', clock_in: at('08:55') }] });
  const ns = out.find((i) => i.target_key === 'noshow:a');
  assert.ok(ns);
  assert.equal(ns.kind, 'note');
  assert.equal(ns.title, 'Sam has not clocked in for the 14:30 shift');
  assert.match(ns.why, /^30 min late\. Free today: Jo, Kim\./);
  assert.equal(isUrgent({ payload: ns.payload }), true);
  assert.equal(ns.expires_at, at('22:00'));
  assert.ok(!out.some((i) => i.target_key === 'noshow:b'));
});

test('no show: not before 15 minutes, not after 3 hours, not when on approved time off, not for a draft rota', () => {
  assert.equal(run({ shifts: [shift('a', 's1', '14:50', '22:00')], timesheets: [] }).length, 0);
  assert.equal(run({ shifts: [shift('a', 's1', '11:00', '22:00')], timesheets: [] }).length, 0);
  assert.equal(run({ shifts: [shift('a', 's1', '14:30', '22:00')], timesheets: [], timeOff: [{ staff_id: 's1', status: 'approved', start_date: '2026-12-08', end_date: '2026-12-08' }] }).length, 0);
  assert.equal(run({ shifts: [shift('a', 's1', '14:30', '22:00', { status: 'draft' })], timesheets: [] }).length, 0);
});

test('no show: a clock in without the shift link still counts', () => {
  assert.equal(run({ shifts: [shift('a', 's1', '14:30', '22:00')], timesheets: [{ id: 't', staff_id: 's1', clock_in: at('14:20') }] }).filter((i) => i.target_key.startsWith('noshow')).length, 0);
});

test('still clocked in 30 min after the shift: Yes clocks them out', () => {
  const out = run({ shifts: [shift('a', 's1', '06:00', '14:00')], timesheets: [{ id: 't1', staff_id: 's1', shift_id: 'a', clock_in: at('06:00'), break_taken: 30 }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'timesheet.clock_out');
  assert.equal(out[0].target_key, 'clockout:t1');
  assert.equal(out[0].payload.target_id, 't1');
  assert.equal(out[0].title, 'Clock Sam out? Still clocked in since 06:00');
  assert.match(out[0].why, /ended at 14:00, 1 h ago/);
  assert.equal(run({ shifts: [shift('a', 's1', '06:00', '14:40')], timesheets: [{ id: 't1', staff_id: 's1', shift_id: 'a', clock_in: at('06:00'), break_taken: 30 }] }).length, 0);
});

test('still clocked in with no shift: only after 14 hours', () => {
  assert.equal(run({ shifts: [], timesheets: [{ id: 't1', staff_id: 's1', clock_in: at('02:00'), break_taken: 1 }] }).length, 0);
  const out = run({ shifts: [], timesheets: [{ id: 't1', staff_id: 's1', clock_in: at('23:00', '2026-12-07'), break_taken: 1 }] });
  assert.equal(out[0].kind, 'timesheet.clock_out');
  assert.match(out[0].why, /16 h with no shift/);
});

test('break due after 5 h 30 min with no break, UK only', () => {
  const ts = [{ id: 't1', staff_id: 's1', shift_id: 'a', clock_in: at('09:00') }];
  const shifts = [shift('a', 's1', '09:00', '20:00')];
  const out = run({ shifts, timesheets: ts });
  assert.equal(out.length, 1);
  assert.equal(out[0].target_key, 'break:t1');
  assert.match(out[0].why, /needed by 15:00/);
  assert.equal(run({ shifts, timesheets: ts, uk: false }).length, 0);
  assert.equal(run({ shifts, timesheets: [{ ...ts[0], breaks: [{ s: 1 }] }] }).length, 0);
  assert.equal(run({ shifts, timesheets: [{ ...ts[0], clock_in: at('10:00') }] }).length, 0);
});

test('US venues read 12 hour times', () => {
  assert.equal(timeWords(Date.parse('2026-12-08T21:30:00Z'), 'America/Denver', true), '2:30 pm');
  assert.equal(timeWords(Date.parse('2026-12-08T14:30:00Z'), 'Europe/London', false), '14:30');
});

test('wiring: the new kind, the agent, the Yes, the switch and the cron', () => {
  assert.ok(MANAGER_APPROVE_KINDS.includes('timesheet.clock_out'));
  assert.ok(AGENTS.includes(SHIFT_AGENT));
  assert.equal(shiftLevelOf('off'), 'off');
  assert.equal(shiftLevelOf('heal'), 'suggest');
  const body = approveBody({ kind: 'timesheet.clock_out', location_id: U, payload: { target_id: U } });
  assert.equal(approveBody({ kind: 'timesheet.clock_out', location_id: U, payload: { target_id: 'not-a-uuid' } }), null);
  assert.equal(body.action, 'timesheet.clock_out');
  assert.equal(body.target_id, U);
  const fn = read('../../supabase/functions/ai-shift-manager/index.ts');
  assert.match(fn, /ai_shift_cron_ok/);
  assert.ok(!/\.delete\(/.test(fn));
  const sql = read('../../supabase/migrations/20270114a_OPS_ai_shift_manager.sql');
  assert.match(sql, /'timesheet\.clock_out'/);
  assert.match(sql, /cron\.schedule\('ai-shift-manager'/);
  assert.match(read('../backoffice/sections/AiManager.jsx'), /shift_manager/);
});
