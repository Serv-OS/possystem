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

test('review 20 Dec: a refund counts on the day it was made, with its own VAT taken back', () => {
  // UK. Sale day: £12 inc £2 VAT, later refunded. The day sums take the refund off the SALE day
  // (net 0, tax 0, refundsItems 12, refundsTax 2); the refund day carries refundsMade.
  const saleDay = { locationId: 'a', day: '2026-11-30', currency: 'GBP', stats: { net: 0, tax: 0, refundsItems: 12, refundsTax: 2, count: 1 }, refundsMade: {} };
  const refundDay = { locationId: 'a', day: '2026-12-02', currency: 'GBP', stats: { net: 0, tax: 0, refundsItems: 0, refundsTax: 0, count: 0 }, refundsMade: { amount: 12, tip: 0, service: 0, tax: 2 } };
  assert.equal(dayNetPence(saleDay), 1000, 'November keeps its £10 sale');
  assert.equal(dayNetPence(refundDay), -1000, 'December carries the refund');
  // A refund made on another POS saved no VAT on the check: the made-day figure still takes off only goods ex VAT.
  const k = [{ location_id: 'a', name: 'A', rent_percent: 10 }];
  assert.equal(buildRentReport({ kitchens: k, rows: [saleDay] }).lines[0].rentPence, 100);
  // US: tax added on top; a refund of $10.80 with $0.80 tax takes $10 off.
  const us = { locationId: 'u', currency: 'USD', stats: { net: 50, tax: 4, refundsItems: 0, refundsTax: 0 }, refundsMade: { amount: 10.8, tax: 0.8 } };
  assert.equal(dayNetPence(us), 4000);
});

test('review 20 Dec: a site with no currency on its day rows uses its own currency setting', () => {
  const rows = [{ locationId: 'u', currency: null, stats: { net: 100, tax: 8, count: 3 }, refundsMade: {} }];
  const r = buildRentReport({ kitchens: [{ location_id: 'u', rent_percent: 10 }], rows, currencyOf: { u: 'usd' } });
  assert.equal(r.lines[0].currency, 'USD');
  assert.equal(r.lines[0].netPence, 10000, 'US tax is not taken off');
  assert.deepEqual(r.totals.map((t) => [t.currency, t.netPence]), [['USD', 10000]]);
});

test('review 20 Dec: a kitchen this login may not read says so, and is left out of the totals', () => {
  const rows = [{ locationId: 'a', currency: 'GBP', stats: { net: 12, tax: 2, count: 1 }, refundsMade: {} }];
  const r = buildRentReport({ kitchens: [{ location_id: 'a', rent_percent: 10 }, { location_id: 'b', name: 'B', rent_percent: 20, readable: false }], rows, currencyOf: { b: 'GBP' } });
  assert.equal(r.blocked, 1);
  assert.equal(r.lines[1].blocked, true);
  assert.deepEqual(r.totals.map((t) => t.netPence), [1000]);
  assert.match(rentReportCsv(r, { from: '2026-12-01', to: '2026-12-07' }), /\nB,2026-12-01,2026-12-07,GBP,No access,,20,,\n/);
});

test('Peter 20 Dec: the report shows only at the sites ticked on the admin portal (wiring)', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../../../supabase/migrations/20261224a_OPS_food_hall_rent_basic.sql', import.meta.url), 'utf8');
  assert.match(sql, /where c\.enabled and p_location = any\(c\.rent_report_sites\)/, 'hall on, and this site ticked');
  assert.match(sql, /p_location::text not in \(select public\.user_accessible_locations\(\)\)/, 'and this login can open the site');
  assert.match(sql, /'readable', v\.location_id::text in \(select public\.user_accessible_locations\(\)\)/);
  assert.match(sql, /rent_report_sites uuid\[\] not null default '\{\}'/, 'no site ticked to start');
  assert.ok([...sql].every((ch) => ch.charCodeAt(0) < 128), 'ASCII only');
  const bo = readFileSync(new URL('../../backoffice/BackOfficeApp.jsx', import.meta.url), 'utf8');
  assert.match(bo, /supabase\.rpc\('food_hall_rent_rules', \{ p_location: foodHallLocId \}\)/, 'Back Office asks about its own site');
  const admin = readFileSync(new URL('../../admin/sections/AdminFoodHall.jsx', import.meta.url), 'utf8');
  assert.match(admin, /Show the rent report at/);
  assert.match(admin, /api\.saveReportSites\(orgId, d\.reportSites\)/);
});

test('Peter 20 Dec: the office site is left out of every customer list of sites, and never empties one on a fault', async () => {
  const { readOfficeSites, withoutOfficeSites, dropOfficeSites } = await import('./officeSites.js');
  const A = '00000000-0000-0000-0000-000000000001';
  const B = '00000000-0000-0000-0000-000000000002';
  const list = [{ id: 'p1', ops_location_id: A, name: 'Office' }, { id: 'p2', ops_location_id: B, name: 'Pizza' }];
  let asked = null;
  const client = { rpc: async (n, a) => { asked = [n, a]; return { data: [A], error: null }; } };
  assert.deepEqual((await dropOfficeSites(client, list)).map((v) => v.name), ['Pizza']);
  assert.deepEqual(asked, ['food_hall_office_sites', { p_locations: [A, B] }]);
  // Ops rows (the website snapshot carries ops_location_id; Ops lists carry id)
  assert.deepEqual(withoutOfficeSites([{ id: A }, { id: B }], new Set([A])), [{ id: B }]);
  // Faults: the list shows as it always did.
  assert.equal((await dropOfficeSites(null, list)).length, 2);
  assert.equal((await dropOfficeSites({ rpc: async () => ({ data: null, error: { message: 'Could not find the function' } }) }, list)).length, 2);
  assert.equal((await dropOfficeSites({ rpc: async () => { throw new Error('offline'); } }, list)).length, 2);
  assert.equal((await readOfficeSites({ rpc: () => new Promise(() => {}) }, [A], 20)).size, 0, 'a slow database never holds the page');
  const { readFileSync } = await import('node:fs');
  for (const f of ['../../surfaces/GroupOrderSurface.jsx', '../online/siblingVenues.js', '../../../api/site.js']) {
    assert.match(readFileSync(new URL(f, import.meta.url), 'utf8'), /dropOfficeSites\(/, `${f} leaves the office site out`);
  }
});
