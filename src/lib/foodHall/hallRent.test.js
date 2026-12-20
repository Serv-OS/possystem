import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRentReport, rentReportCsv, rentRanges, dayNetPence, rentPercentOf, taxInsidePrice } from './hallRent.js';
import { rentProblem, rentText } from './foodHallAdmin.js';

const day = (locationId, currency, net, tax, count = 1) => ({ locationId, currency, stats: { net, tax, count } });

test('UK: VAT is inside the price, so it is taken off (the plan example: £8 pizza, 15%)', () => {
  const r = buildRentReport({
    kitchens: [{ location_id: 'pizza', name: 'Pizza', rent_percent: 15 }],
    rows: [day('pizza', 'GBP', 8, 1.33)],
  });
  assert.equal(r.lines[0].netPence, 667);
  assert.equal(r.lines[0].rentPence, 100);   // 15% of £6.67 = £1.0005 -> £1.00
  assert.equal(r.lines[0].keepsPence, 567);
});

test('US: sales tax is added on top, so net already has none', () => {
  assert.equal(taxInsidePrice('USD'), false);
  assert.equal(dayNetPence(day('a', 'USD', 100, 7.25)), 10000);
  const r = buildRentReport({ kitchens: [{ location_id: 'a', name: 'Tacos', rent_percent: '12.5' }], rows: [day('a', 'USD', 100, 7.25)] });
  assert.equal(r.lines[0].rentPence, 1250);
});

test('days add up in pence and the rent is rounded once, on the period', () => {
  const rows = [day('a', 'GBP', 10.01, 0), day('a', 'GBP', 10.01, 0), day('a', 'GBP', 10.01, 0)];
  const r = buildRentReport({ kitchens: [{ location_id: 'a', rent_percent: 10 }], rows });
  assert.equal(r.lines[0].netPence, 3003);
  assert.equal(r.lines[0].rentPence, 300);   // 300.3 -> 300, not 3 x 100
  assert.equal(r.lines[0].days, 3);
  assert.equal(r.lines[0].checks, 3);
});

test('a kitchen with no rent set shows its sales and no rent, and is counted', () => {
  const r = buildRentReport({ kitchens: [{ location_id: 'a', rent_percent: null }, { location_id: 'b', rent_percent: 20 }], rows: [day('a', 'GBP', 50, 0), day('b', 'GBP', 50, 0)] });
  assert.equal(r.unset, 1);
  assert.equal(r.lines[0].rentPence, 0);
  assert.equal(r.lines[0].keepsPence, 5000);
  assert.equal(r.totals[0].rentPence, 1000);
});

test('more refunds than sales: rent is nil, never negative', () => {
  const r = buildRentReport({ kitchens: [{ location_id: 'a', rent_percent: 20 }], rows: [day('a', 'GBP', -12, -2)] });
  assert.equal(r.lines[0].netPence, -1000);
  assert.equal(r.lines[0].rentPence, 0);
});

test('a kitchen with no sales still shows, and currencies are never added together', () => {
  const r = buildRentReport({
    kitchens: [{ location_id: 'a', rent_percent: 10 }, { location_id: 'b', rent_percent: 10 }, { location_id: 'c', rent_percent: 10 }],
    rows: [day('a', 'GBP', 100, 0), day('b', 'USD', 100, 0)],
  });
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[2].netPence, 0);
  assert.deepEqual(r.totals.map((t) => [t.currency, t.netPence]), [['GBP', 10000], ['USD', 10000]]);
});

test('rent percent and the admin box', () => {
  assert.equal(rentPercentOf(''), null);
  assert.equal(rentPercentOf('101'), null);
  assert.equal(rentPercentOf('12.5'), 12.5);
  assert.equal(rentProblem(''), '');
  assert.equal(rentProblem('15'), '');
  assert.equal(rentProblem('12.55'), '');
  assert.match(rentProblem('101'), /0 to 100/);
  assert.match(rentProblem('12.555'), /2 decimal/);
  assert.match(rentProblem('abc'), /percent/);
  assert.equal(rentText(15), '15');
  assert.equal(rentText('12.50'), '12.5');
  assert.equal(rentText(null), '');
});

test('CSV: one row per kitchen and a total, names quoted when needed', () => {
  const r = buildRentReport({ kitchens: [{ location_id: 'a', name: 'Fish, Chips', rent_percent: 15 }], rows: [day('a', 'GBP', 8, 1.33)] });
  const csv = rentReportCsv(r, { from: '2026-12-01', to: '2026-12-07' }).split('\n');
  assert.equal(csv[0], 'Kitchen,From,To,Currency,Checks,Net sales,Rent %,Rent,Kitchen keeps');
  assert.equal(csv[1], '"Fish, Chips",2026-12-01,2026-12-07,GBP,1,6.67,15,1.00,5.67');
  assert.equal(csv[2], 'Total,2026-12-01,2026-12-07,GBP,1,6.67,,1.00,5.67');
});

test('quick ranges: weeks start Monday, last month is whole', () => {
  const r = Object.fromEntries(rentRanges('2026-12-20').map((x) => [x.id, [x.from, x.to]]));   // a Sunday
  assert.deepEqual(r.this_week, ['2026-12-14', '2026-12-20']);
  assert.deepEqual(r.last_week, ['2026-12-07', '2026-12-13']);
  assert.deepEqual(r.this_month, ['2026-12-01', '2026-12-20']);
  assert.deepEqual(r.last_month, ['2026-11-01', '2026-11-30']);
  assert.deepEqual(Object.fromEntries(rentRanges('2027-01-04').map((x) => [x.id, [x.from, x.to]])).last_month, ['2026-12-01', '2026-12-31']);
});
