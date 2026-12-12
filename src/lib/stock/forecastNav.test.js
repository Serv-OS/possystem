// forecastNav.test.js: the week and month helpers behind Go to date and Forecast by month on
// Purchasing > Forecast (v5.12.288). Run: npm test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekStartOf, monthStartYmd, monthWords, forecastMonths, addDaysYmd, isYmd } from './forecastNav.js';

test('the week that holds a day, for a Monday week', () => {
  assert.equal(weekStartOf('2027-01-14', 1), '2027-01-11'); // a Thursday
  assert.equal(weekStartOf('2027-01-11', 1), '2027-01-11'); // the Monday itself
  assert.equal(weekStartOf('2027-01-17', 1), '2027-01-11'); // the Sunday
});

test('the week for a Sunday week, and across a year end', () => {
  assert.equal(weekStartOf('2027-01-14', 0), '2027-01-10');
  assert.equal(weekStartOf('2027-01-01', 1), '2026-12-28');
});

test('a date that is not a date is refused', () => {
  assert.equal(weekStartOf('', 1), null);
  assert.equal(weekStartOf('14/01/2027', 1), null);
  assert.equal(isYmd('2027-01-14'), true);
});

test('months and days step', () => {
  assert.equal(monthStartYmd('2026-12-11', 0), '2026-12-01');
  assert.equal(monthStartYmd('2026-12-11', 25), '2029-01-01');
  assert.equal(addDaysYmd('2026-12-31', 1), '2027-01-01');
  assert.equal(monthWords('2027-01'), 'Jan 2027');
  assert.equal(monthWords('nope'), '');
});

test('a year of days rolls up by month, oldest first', () => {
  const rows = forecastMonths({ '2027-02-01': 3000, '2027-01-14': 2910, '2027-01-15': 5470.5, '2027-03-28': 0, junk: 5 });
  assert.deepEqual(rows.map((r) => r.ym), ['2027-01', '2027-02', '2027-03']);
  assert.deepEqual(rows[0], { ym: '2027-01', label: 'Jan 2027', days: 2, total: 8380.5, firstDay: '2027-01-14' });
  assert.deepEqual(rows[2], { ym: '2027-03', label: 'Mar 2027', days: 1, total: 0, firstDay: '2027-03-28' });
  assert.deepEqual(forecastMonths(null), []);
});
