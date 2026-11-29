// src/staff/availabilityPeriod.test.js: the Availability week and month picker (5.12.145).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { periodStart, periodDays, shiftPeriod, dayIndexOf, availabilityOn, availableCount, PERIOD_MODES } from './availabilityPeriod.js';

const here = dirname(fileURLToPath(import.meta.url));

test('a week is 7 days from the site week start; a month is every day of it', () => {
  // Sun 29 Nov 2026
  assert.equal(periodStart('week', '2026-11-29', 1), '2026-11-23');
  assert.equal(periodStart('week', '2026-11-29', 0), '2026-11-29', 'a Sunday week starts that Sunday');
  assert.deepEqual(periodDays('week', '2026-11-29', 1), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  assert.equal(periodDays('month', '2026-11-29').length, 30);
  assert.equal(periodDays('month', '2028-02-10').length, 29, 'leap year February');
  assert.equal(periodDays('month', '2026-12-05')[0], '2026-12-01');
  assert.deepEqual(periodDays('week', 'nope'), []);
});

test('back and next move a whole week or month', () => {
  assert.equal(shiftPeriod('week', '2026-11-29', 1, 1), '2026-11-30');
  assert.equal(shiftPeriod('week', '2026-11-29', -1, 1), '2026-11-16');
  assert.equal(shiftPeriod('month', '2026-12-31', 1), '2027-01-01');
  assert.equal(shiftPeriod('month', '2026-01-31', -1), '2025-12-01');
});

test('day index: Monday 0 to Sunday 6, the editor columns', () => {
  assert.equal(dayIndexOf('2026-11-23'), 0);
  assert.equal(dayIndexOf('2026-11-29'), 6);
});

const avail = [
  { staffId: 'a', weekStart: null, perDay: [{ day: 1, state: 'unavailable' }, { day: 4, state: 'partial', note: 'Mornings only' }] },
  // filed for the week of Mon 7 Dec: Tuesday back on, Wednesday off
  { staffId: 'a', weekStart: '2026-12-07', perDay: [{ day: 2, state: 'unavailable' }] },
  { staffId: 'b', weekStart: null, perDay: [{ day: 0, state: 'preferred' }] },
];
const leave = [
  { staffId: 'b', startDate: '2026-12-01', endDate: '2026-12-02', status: 'approved' },
  { staffId: 'b', startDate: '2026-12-03', endDate: '2026-12-03', status: 'pending' },
  { staffId: 'a', startDate: '2026-12-01', endDate: '2026-12-01', status: 'denied' },
];

test('each date reads the pattern in effect that week, future patterns from their week on', () => {
  assert.equal(availabilityOn({ avail, leave, staffId: 'a', ymd: '2026-12-01' }).state, 'unavailable', 'Tue 1 Dec: the current pattern');
  assert.deepEqual(availabilityOn({ avail, leave, staffId: 'a', ymd: '2026-12-04' }), { state: 'partial', note: 'Mornings only', leave: null });
  assert.equal(availabilityOn({ avail, leave, staffId: 'a', ymd: '2026-12-08' }).state, 'available', 'Tue 8 Dec: the filed pattern took over');
  assert.equal(availabilityOn({ avail, leave, staffId: 'a', ymd: '2026-12-09' }).state, 'unavailable', 'Wed 9 Dec: off in the filed pattern');
  assert.equal(availabilityOn({ avail, leave, staffId: 'c', ymd: '2026-12-09' }).state, 'available', 'no pattern = available');
});

test('approved leave is On leave, pending is Asked off, denied is ignored', () => {
  assert.equal(availabilityOn({ avail, leave, staffId: 'b', ymd: '2026-12-02' }).leave, 'approved');
  assert.equal(availabilityOn({ avail, leave, staffId: 'b', ymd: '2026-12-03' }).leave, 'pending');
  assert.equal(availabilityOn({ avail, leave, staffId: 'a', ymd: '2026-12-01' }).leave, null);
});

test('the count per day leaves out people off or on approved leave', () => {
  const staff = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(availableCount({ avail, leave, staff, ymd: '2026-12-01' }), 1, 'a off, b on leave');
  assert.equal(availableCount({ avail, leave, staff, ymd: '2026-12-03' }), 3, 'pending leave still counts as can work');
});

test('the screen has the picker and no em or en dash in the new words', () => {
  assert.deepEqual(PERIOD_MODES.map((m) => m.lbl), ['Now', 'Week', 'Month']);
  const src = readFileSync(join(here, 'availabilityPeriod.js'), 'utf8');
  assert.ok(!/[–—]/.test(src));
  const screen = readFileSync(join(here, '../backoffice/sections/workforce/WfLeave.jsx'), 'utf8');
  assert.match(screen, /PERIOD_MODES/);
  assert.match(screen, /<AvailPeriod /);
});
