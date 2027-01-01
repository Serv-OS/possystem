// officeRentTakings.test.js (5.12.355): a food hall office site's takings are the rent from its
// kitchens, everywhere and into the accounts. The worked example (owner request, 31 Dec 2026): Pizza
// 1,000.00, Tacos 800.00, Bar 1,200.00 net at 15% = 450.00 of takings; office staff
// 2 x 8 h x 12.00 = 192.00, so labour is 42.67% (about 43%).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fetchOfficeRent, rentSqlMissing, officeFromRow, rentOnDay, rentPenceBetween, addRentInto, addRentToDays, labourPct, OFFICE_RENT_RPC,
  HALL_RENT_UNREAD, SHARED_BOOKS_WORDS, qboRentHold,
} from '../../../supabase/functions/_shared/hallRentTakings.js';
import { officeRentFor, forgetOfficeRent } from './officeRent.js';
import { buildRentReport, buildRentReportFromDays, dayRentPence, rentReportCsv } from './hallRent.js';
import { rentFromDates, rentFromWords } from './foodHallAdmin.js';
import { addRentToDaySumRows, daySumRow } from '../reportDaySums.js';
import { planJournalDay, rentJournalLines } from '../../../supabase/functions/_shared/qboDailyPlan.js';
import { ACCOUNT_ROLES, setupGaps } from '../../../supabase/functions/_shared/qboPlan.js';
import { planXeroRentJournal, rentIdempotencyKey, RENT_KIND } from '../../../supabase/functions/_shared/xeroRentJournal.js';

const OFFICE = '11111111-1111-4111-8111-111111111111';
const KITCHEN = '22222222-2222-4222-8222-222222222222';
const DAY = '2026-12-30';

// The database's answer for the worked example (food_hall_office_rent).
const workedAnswer = { [OFFICE]: { org_id: 'org', currency: 'gbp', rent_pence: 45000, days: { [DAY]: { rent_pence: 45000, kitchens: 3 } } } };
const client = (answer, calls = []) => ({ rpc: async (name, args) => { calls.push({ name, args }); return typeof answer === 'function' ? answer(name, args) : answer; } });

test('worked example: three kitchens at 15% are 450.00 of office takings', () => {
  const kitchens = [['pizza', 100000], ['tacos', 80000], ['bar', 120000]];
  const rent = kitchens.reduce((s, [, net]) => s + dayRentPence(net, 15), 0);
  assert.equal(rent, 45000);
});

test('worked example: 192.00 of office labour on 450.00 of rent is 42.67% (about 43%)', () => {
  assert.equal(labourPct(2 * 8 * 12, 450), 42.67);
  assert.equal(Math.round(labourPct(192, 450)), 43);
  assert.equal(labourPct(192, 0), null, 'no takings: no percent, never a divide by nought');
});

test('the database answer becomes pence per office per day', async () => {
  const calls = [];
  const r = await fetchOfficeRent(client({ data: workedAnswer, error: null }, calls), [OFFICE, KITCHEN, 'loc-demo'], DAY, DAY);
  assert.equal(r.error, null);
  assert.deepEqual(Object.keys(r.offices), [OFFICE]);
  assert.equal(r.offices[OFFICE].currency, 'GBP');
  assert.equal(r.offices[OFFICE].rentPence, 45000);
  assert.equal(rentOnDay(r.offices[OFFICE], DAY), 450);
  assert.equal(rentPenceBetween(r.offices[OFFICE], DAY, DAY), 45000);
  assert.equal(calls[0].name, OFFICE_RENT_RPC);
  assert.deepEqual(calls[0].args.p_locations, [OFFICE, KITCHEN], 'a demo id is never sent');
});

test('a company with no food hall: nothing added anywhere', async () => {
  const r = await fetchOfficeRent(client({ data: {}, error: null }), [KITCHEN], DAY, DAY);
  assert.deepEqual(r, { offices: {}, missing: false, error: null });
  const byDay = { [DAY]: { net: 100, gross: 120 } };
  addRentToDays(byDay, r.offices[KITCHEN]);
  assert.deepEqual(byDay, { [DAY]: { net: 100, gross: 120 } });
});

test('before the SQL runs every figure is as it was: only these functions missing (42883, PGRST202)', async () => {
  for (const code of ['42883', 'PGRST202']) {
    const r = await fetchOfficeRent(client({ data: null, error: { code, message: 'function public.food_hall_office_rent(uuid[], date, date) does not exist' } }), [OFFICE], DAY, DAY);
    assert.deepEqual(r, { offices: {}, missing: true, error: null }, code);
  }
  assert.equal(rentSqlMissing({ message: 'Could not find the function public.food_hall_office_rent' }), true);
  assert.equal(rentSqlMissing({ code: 'PGRST202', message: 'Could not find the function public.food_hall_rent_days(p_from, p_org, p_to)' }), true);
  assert.equal(rentSqlMissing({ code: '42501', message: 'permission denied' }), false);
});

test('review: a missing table or another function inside them is a failure, said, never "not run yet"', async () => {
  for (const error of [
    { code: '42P01', message: 'relation "public.food_hall_office_periods" does not exist' },
    { code: 'PGRST205', message: 'Could not find the table public.food_hall_rent_rates' },
    { code: '42883', message: 'function public.report_day_sums(text[], date, date, jsonb) does not exist' },
    { code: 'PGRST202', message: 'Could not find the function public.food_hall_office_rent_v2' },
  ]) {
    assert.equal(rentSqlMissing(error), false, error.message);
    const r = await fetchOfficeRent(client({ data: null, error }), [OFFICE], DAY, DAY);
    assert.equal(r.missing, false);
    assert.ok(r.error || r.unsure, error.message);
  }
  assert.equal(HALL_RENT_UNREAD, 'Hall rent could not be read');
});

// A table stand in for the second review's office check (food_hall_office_periods).
const periods = (rows, error = null) => ({ from: () => ({ select: () => ({ in: () => ({ limit: async () => ({ data: error ? null : rows, error }) }) }) }) });

test('any other failure at an office site is an error, never rent of nought', async () => {
  const office = periods([{ office_location_id: OFFICE }]);
  const r = await fetchOfficeRent({ ...client({ data: null, error: { code: '57014', message: 'timeout' } }), ...office }, [OFFICE], DAY, DAY);
  assert.equal(r.error, 'timeout');
  const thrown = await fetchOfficeRent({ rpc: async () => { throw new Error('offline'); }, ...office }, [OFFICE], DAY, DAY);
  assert.equal(thrown.error, 'offline');
});

test('a site nobody asked about is never added, and long ranges are asked in parts', async () => {
  const calls = [];
  const r = await fetchOfficeRent(client({ data: { ...workedAnswer, [KITCHEN]: workedAnswer[OFFICE] }, error: null }, calls), [OFFICE], '2025-01-01', '2026-12-31');
  assert.deepEqual(Object.keys(r.offices), [OFFICE]);
  assert.equal(calls.length, 2, '730 days in two asks of at most 401');
});

test('rent goes into net and gross, named as rent, and makes days an office has no sales on', () => {
  const byDay = { '2026-12-29': { net: 10, gross: 12 } };
  addRentToDays(byDay, officeFromRow({ days: { '2026-12-29': { rent_pence: 1000 }, [DAY]: { rent_pence: 45000 }, '2026-12-31': { rent_pence: 0 } } }), { make: () => ({ net: 0, gross: 0, orders: 0 }) });
  assert.deepEqual(byDay['2026-12-29'], { net: 20, gross: 22, rent: 10 });
  assert.deepEqual(byDay[DAY], { net: 450, gross: 450, orders: 0, rent: 450 });
  assert.equal(byDay['2026-12-31'], undefined, 'a day with no rent adds no row');
  assert.deepEqual(addRentInto({ net: 1, gross: 1 }, 0), { net: 1, gross: 1 });
});

test('the browser asks once per site: a site that is not an office is remembered', async () => {
  forgetOfficeRent();
  const calls = [];
  const c = client({ data: {}, error: null }, calls);
  await officeRentFor(c, [KITCHEN], DAY, DAY, { nowMs: 1000 });
  const again = await officeRentFor(c, [KITCHEN], DAY, DAY, { nowMs: 2000 });
  assert.equal(calls.length, 1);
  assert.deepEqual(again.offices, {});
  // A failed read is not remembered.
  forgetOfficeRent();
  const bad = { ...client({ data: null, error: { code: '57014', message: 'timeout' } }, calls), ...periods([{ office_location_id: KITCHEN }]) };
  await officeRentFor(bad, [KITCHEN], DAY, DAY, { nowMs: 1000 });
  await officeRentFor(bad, [KITCHEN], DAY, DAY, { nowMs: 2000 });
  assert.equal(calls.length, 3);
  // Before the SQL runs, nothing is asked again for 10 minutes.
  forgetOfficeRent();
  const missing = client({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.food_hall_office_rent' } }, calls);
  await officeRentFor(missing, [OFFICE], DAY, DAY, { nowMs: 1000 });
  const r = await officeRentFor(missing, [OFFICE], DAY, DAY, { nowMs: 5000 });
  assert.equal(calls.length, 4);
  assert.equal(r.missing, true);
  forgetOfficeRent();
});

test('reports: the office site gets a day row of rent; kitchens unchanged', () => {
  const rows = [daySumRow({ location_id: KITCHEN, business_day: DAY, currency: 'GBP', net_sales: 1000, checks: 10 })];
  const before = JSON.stringify(rows[0]);
  addRentToDaySumRows(rows, { [OFFICE]: officeFromRow(workedAnswer[OFFICE]) }, { fromDay: DAY, toDay: DAY });
  assert.equal(JSON.stringify(rows[0]), before, 'the kitchen row is not touched');
  const off = rows.find((r) => r.locationId === OFFICE);
  assert.equal(off.rent, 450);
  assert.equal(off.stats.net, 450);
  assert.equal(off.stats.gross, 450);
  assert.equal(off.stats.count, 0, 'rent is not a check');
  assert.equal(addRentToDaySumRows([], { [OFFICE]: officeFromRow(workedAnswer[OFFICE]) }, { fromDay: '2026-12-31', toDay: '2026-12-31' }).length, 0, 'outside the dates: nothing');
});

test('rent report: day by day, the same rule as the database', () => {
  const day = (net) => ({ locationId: 'a', currency: 'GBP', stats: { net, tax: 0, count: 1 } });
  const r = buildRentReport({ kitchens: [{ location_id: 'a', rent_percent: 10 }], rows: [day(10.05), day(10.05), day(-5)] });
  // 100.5 -> 101 (half away from nought, as Postgres numeric), twice; a refund day pays nought, never minus.
  assert.equal(r.lines[0].rentPence, 202);
  assert.equal(r.lines[0].netPence, 1510);
});

test('rent report from the database days: the % each day; a kitchen this login cannot open shows nothing', () => {
  const days = [
    { location_id: 'p', business_day: '2026-12-30', currency: 'GBP', checks: 4, net_pence: 100000, rent_percent: 15, rent_pence: 15000, readable: true },
    { location_id: 'p', business_day: '2026-12-31', currency: 'GBP', checks: 2, net_pence: 10000, rent_percent: 20, rent_pence: 2000, readable: true },
    // what the database sends now for a kitchen this login cannot open (review 31 Dec)
    { location_id: 'b', business_day: '2026-12-30', currency: 'GBP', checks: null, net_pence: null, rent_percent: null, rent_pence: null, readable: false },
  ];
  const r = buildRentReportFromDays({ kitchens: [{ location_id: 'p', name: 'Pizza', rent_percent: 20 }, { location_id: 'b', name: 'Bar', rent_percent: 15 }, { location_id: 'x', name: 'Empty', rent_percent: 10 }], days });
  const [p, b, x] = r.lines;
  assert.equal(p.rentPence, 17000);
  assert.equal(p.percent, 20);
  assert.equal(p.percentChanged, true);
  assert.equal(p.keepsPence, 93000);
  assert.equal(b.blocked, true);
  assert.equal(b.rentPence, 0, 'no rent shown for a kitchen this login cannot open');
  assert.equal(b.percent, null, 'nor its %');
  assert.equal(b.netPence, 0);
  assert.equal(x.days, 0);
  assert.deepEqual(r.totals, [{ currency: 'GBP', netPence: 110000, rentPence: 17000, keepsPence: 93000, checks: 6 }], 'blocked kitchens are in no total');
  assert.equal(r.blocked, 1);
  assert.match(rentReportCsv(r), /Bar,,,GBP,No access,,,,/);
});

test('admin card: the % counts from its dated rate', () => {
  const rates = [
    { location_id: 'p', valid_from: '2026-12-01', rent_percent: 15 },
    { location_id: 'p', valid_from: '2026-12-31', rent_percent: 20 },
    { location_id: 'q', valid_from: '2027-01-05', rent_percent: 12 },
  ];
  assert.deepEqual(rentFromDates(rates, '2026-12-30').p, { from: '2026-12-01', percent: 15 });
  assert.deepEqual(rentFromDates(rates, '2026-12-31').p, { from: '2026-12-31', percent: 20 });
  assert.deepEqual(rentFromDates(rates, '2026-12-31').q, { from: '2027-01-05', percent: 12 });
  assert.equal(rentFromWords('2026-12-31'), '31 Dec 2026');
  assert.equal(rentFromWords('bad'), '');
});

// ── accounts ──────────────────────────────────────────────────────────────────

const emptyDay = { summary: { sales: { totals: { gross: 0, tip: 0, service: 0 }, byMethod: [] }, refunds: { totals: { gross: 0, tip: 0, service: 0 }, byMethod: [] } }, groups: {} };

test('QuickBooks: an office site with no checks still sends its rent, balanced', () => {
  const plan = planJournalDay(emptyDay, { mapping: { accounts: { rentIncome: '81', rentDue: '82' } }, date: DAY, locationId: OFFICE, rent: { pence: 45000, kitchens: 3 } });
  assert.equal(plan.empty, false);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(plan.lines.map((l) => [l.account, l.amount]), [['81', 45000], ['82', -45000]]);
  assert.equal(plan.totals.credit, plan.totals.debit);
  assert.equal(plan.totals.rent, 45000);
  const [cr, dr] = plan.payload.Line;
  assert.equal(cr.JournalLineDetail, undefined);
  assert.equal(cr.JournalEntryLineDetail.PostingType, 'Credit');
  assert.equal(cr.Amount, 450);
  assert.equal(dr.JournalEntryLineDetail.PostingType, 'Debit');
  assert.match(cr.Description, /3 kitchens/);
});

test('QuickBooks: rent accounts not chosen: no rent lines, and the day WAITS (never logged empty)', () => {
  const plan = planJournalDay(emptyDay, { mapping: { accounts: { rentIncome: '81' } }, date: DAY, locationId: OFFICE, rent: { pence: 45000, kitchens: 3 } });
  assert.equal(plan.lines.length, 0);
  assert.deepEqual(plan.blocked, []);
  assert.equal(plan.warnings[0].code, 'rent_not_mapped');
  assert.match(plan.warnings[0].message, /Map Rent income/);
  assert.match(plan.warnings[0].message, /waits until they are chosen/);
  // qbo-sales holds the day with these words (status not_ready), so the catch up comes back to it
  assert.equal(qboRentHold(null, plan.warnings), plan.warnings[0].message);
  assert.equal(qboRentHold('Hall rent could not be read, so this day is held.', []), 'Hall rent could not be read, so this day is held.');
  assert.equal(qboRentHold(null, [{ code: 'other' }]), null);
});

test('QuickBooks: a site that is not a hall office is unchanged', () => {
  const a = planJournalDay(emptyDay, { mapping: {}, date: DAY, locationId: KITCHEN });
  const b = planJournalDay(emptyDay, { mapping: {}, date: DAY, locationId: KITCHEN, rent: null });
  assert.deepEqual(a, b);
  assert.equal(rentJournalLines({ pence: 0 }, { rentIncome: '1', rentDue: '2' }).lines.length, 0);
});

test('QuickBooks: the rent rows are optional, never a setup gap and never made', () => {
  const roles = ACCOUNT_ROLES.filter((r) => r.key === 'rentIncome' || r.key === 'rentDue');
  assert.equal(roles.length, 2);
  assert.ok(roles.every((r) => r.optional && r.make === false));
  assert.ok(!roles.find((r) => r.key === 'rentDue').allow.includes('Accounts Receivable'), 'a journal cannot post to receivables without a customer');
  const accounts = Object.fromEntries(ACCOUNT_ROLES.filter((r) => !r.optional).map((r) => [r.key, '1']));
  const gaps = setupGaps({ mapping: { accounts, tenders: {} } }, [], { trackLocations: false }, { siteCurrency: 'USD', homeCurrency: 'USD', sharedSites: 0 });
  assert.ok(!gaps.some((g) => /rent/i.test(g)), gaps.join(' '));
});

test('Xero: one manual journal, debit Rent due, credit Rent income, no tax', () => {
  const plan = planXeroRentJournal({ rent: { pence: 45000, kitchens: 3 }, mapping: { rentIncomeAccount: '260', rentDueAccount: '615', tracking: { categoryName: 'Site', optionName: 'Hall' } }, date: DAY, siteName: 'Office' });
  assert.equal(plan.send, true);
  assert.equal(plan.payload.LineAmountTypes, 'NoTax');
  assert.equal(plan.payload.Date, DAY);
  assert.equal(plan.payload.Status, 'POSTED');
  assert.deepEqual(plan.payload.JournalLines.map((l) => [l.AccountCode, l.LineAmount]), [['260', -450], ['615', 450]]);
  assert.equal(plan.payload.JournalLines.reduce((s, l) => s + l.LineAmount, 0), 0);
  assert.deepEqual(plan.payload.JournalLines[0].Tracking, [{ Name: 'Site', Option: 'Hall' }]);
  assert.match(plan.narration, /30 Dec 2026/);
  assert.equal(RENT_KIND, 'hall_rent');
  assert.notEqual(rentIdempotencyKey(OFFICE, DAY, 45000), rentIdempotencyKey(OFFICE, DAY, 45100), 'a changed amount is a new send');
});

test('Xero: an account not chosen sends nothing and says map Rent income', () => {
  const plan = planXeroRentJournal({ rent: { pence: 45000 }, mapping: { rentIncomeAccount: '260' }, date: DAY });
  assert.equal(plan.send, false);
  assert.equal(plan.payload, null);
  assert.match(plan.warning.message, /Map Rent income .* in Xero Setup/);
  assert.equal(planXeroRentJournal({ rent: null, mapping: {}, date: DAY }).pence, 0);
});

test('the edge functions read the rent through the one door and keep the day as it was', () => {
  const xs = readFileSync(new URL('../../../supabase/functions/xero-sales/index.ts', import.meta.url), 'utf8');
  assert.match(xs, /const withRent = await withHallRent\(answer, /);
  assert.match(xs, /if \(o\.replacing\) return answer;/);
  assert.match(xs, /kind: RENT_KIND/);
  // review: the rent step runs only where the day's own post went through, and checks the sign in hold
  assert.match(xs, /if \(!dayLetsRentGo\(answer\.status, body, o\.dryRun\)\) return answer;/);
  assert.match(xs, /if \(o\.auto && await autoHeldAfterSignIn\(locationId\)\) return null;/);
  assert.match(xs, /officeSharesBooks\(sb, locationId, 'xero'\)/);
  assert.match(xs, /planXeroRentAdjustment\(/);
  const qs = readFileSync(new URL('../../../supabase/functions/qbo-sales/index.ts', import.meta.url), 'utf8');
  assert.match(qs, /fetchOfficeRent\(sb, \[locationId\], date, date\)/);
  // review: a day held for the rent is never logged 'empty', and the hold stops the post
  assert.match(qs, /const empty = d\.plan\.empty && !d\.rentHold;/);
  assert.match(qs, /if \(d\.rentHold\) return d\.rentHold;/);
  assert.match(qs, /officeSharesBooks\(sb, locationId, 'qbo'\)/);
  assert.doesNotMatch(qs, /rent_unread/, 'an unread rent is no longer a warning on a posted day');
  for (const f of ['manager-snapshot/index.ts', 'trading-report/index.ts', 'workforce-compute/index.ts', 'ai-shift-manager/index.ts', '_shared/ownerSnapshot.js']) {
    assert.match(readFileSync(new URL(`../../../supabase/functions/${f}`, import.meta.url), 'utf8'), /hallRentTakings\.js/, f);
  }
});
