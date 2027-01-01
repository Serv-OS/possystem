// hallRentReview.test.js (5.12.355, review of PR 1067, 31 Dec 2026): the food hall office site's
// rent from its kitchens is its own takings, but it is money moving INSIDE the company, so:
//   1. every all sites / company / currency total leaves it out (and says how much);
//   2. it is posted to Xero or QuickBooks only when the office site has its own books;
//   3-4. QuickBooks holds a day whose rent cannot be read or is not mapped; Xero sends the rent only
//        where the day's own post went through, and corrects late changes with an adjustment;
//   7. a failed read says "Hall rent could not be read", never 0;
//   8. the office compares like with like, and its tenders reconcile with its net sales.
// The SQL side (5, 6: dates and fence) is proved on a scratch Postgres, see the migration notes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildOwnerSnapshot, buildOwnerDetail } from '../../../supabase/functions/_shared/ownerSnapshot.js';
import {
  officeSharesBooks, rentBooksVerdict, SHARED_BOOKS_WORDS, BOOKS_UNKNOWN_WORDS, OFFICE_BOOKS_RPC, dayLetsRentGo, HALL_RENT_UNREAD, sharesBooksFrom,
} from '../../../supabase/functions/_shared/hallRentTakings.js';
import { planXeroRentAdjustment, rentSentPence, planXeroRentJournal } from '../../../supabase/functions/_shared/xeroRentJournal.js';
import { fetchOfficeRent, isHallOffice, officeFromRow, RENT_NOT_FINAL_WORDS } from '../../../supabase/functions/_shared/hallRentTakings.js';
import { rentDayFinal, rentDaysDue, rentGaps, rentGapNotice, rentGapNoticeId, rentCatchUpFrom, RENT_CATCHUP_DAYS } from '../../../supabase/functions/_shared/hallRentCatchUp.js';
import { officeRentFor, forgetOfficeRent } from './officeRent.js';
import { combineByCurrency, sumTrading } from '../../../supabase/functions/_shared/aiAssistantCore.js';
import { sumTrading as sumTradingApp } from '../aiPeriod.js';
import { shapeDaySums, siteWithoutRent, addRentToDaySumRows, daySumRow } from '../reportDaySums.js';
import { isSplit, siteParts } from '../reportSplit.js';
import { figuresFrom } from '../reportScope.js';
import { breakdownFromDaySums } from '../salesBreakdown.js';
import { paymentRows, paymentLabel, HALL_RENT_METHOD } from '../paymentMethodRows.js';

// ── a PostgREST stand in (as ownerSnapshot.test.js) ─────────────────────────
const isTime = (v) => typeof v === 'string' && v.includes('T');
const cmp = (a, b) => {
  const [x, y] = isTime(a) && isTime(b) ? [Date.parse(a), Date.parse(b)] : [a, b];
  return x < y ? -1 : x > y ? 1 : 0;
};

function fakeOps(tables, { cap = 1000, failWhen = null, wait = 0, rpc = null } = {}) {
  const log = [];
  const state = { inFlight: 0, peak: 0 };
  const run = async (q) => {
    state.inFlight += 1; state.peak = Math.max(state.peak, state.inFlight);
    await new Promise((r) => setTimeout(r, wait));
    state.inFlight -= 1;
    log.push(q);
    if (failWhen?.(q)) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
    if (!(q.table in tables)) return { data: null, error: { message: `relation "${q.table}" does not exist` } };
    let rows = tables[q.table].filter((row) => q.tests.every((t) => t(row)));
    rows = [...rows].sort((a, b) => { for (const c of q.orders) { const d = cmp(a[c], b[c]); if (d) return d; } return 0; });
    const [from, to] = q.range ?? [0, Infinity];
    rows = rows.slice(from, to + 1).slice(0, Math.min(cap, q.limit ?? Infinity));
    const cols = q.select.split(',').map((c) => c.trim());
    return { data: rows.map((row) => Object.fromEntries(cols.map((c) => [c, row[c]]))), error: null };
  };
  const from = (table) => {
    const q = { table, select: '*', tests: [], filters: [], orders: [], range: null };
    const where = (op, col, val, t) => { q.filters.push({ op, col, val }); q.tests.push(t); return b; };
    const b = {
      select: (cols) => { q.select = cols; return b; },
      eq: (c, v) => where('eq', c, v, (r) => r[c] === v),
      in: (c, vs) => where('in', c, vs, (r) => vs.includes(r[c])),
      gte: (c, v) => where('gte', c, v, (r) => cmp(r[c], v) >= 0),
      lte: (c, v) => where('lte', c, v, (r) => cmp(r[c], v) <= 0),
      lt: (c, v) => where('lt', c, v, (r) => cmp(r[c], v) < 0),
      // PostgREST compares a jsonb column with the text it is given: '[]' is the empty list.
      // .not(col, 'is', true): every row where the column is not true, null included.
      not: (c, op, v) => where(`not.${op}`, c, v, (r) => r[c] !== v),
      neq: (c, v) => where('neq', c, v, (r) => r[c] != null && JSON.stringify(r[c]) !== v),
      // jsonb @>: a list column holds every object given (each matched by its keys), as PostgREST's `cs` does.
      // 30 Oct 2026: as supabase-js: a jsonb containment filter must be JSON TEXT. An array would be sent
      // as a Postgres array literal and the database says "invalid input syntax for type json".
      contains: (c, v) => { if (typeof v !== 'string') throw new Error(`invalid input syntax for type json (contains on ${c} got a ${Array.isArray(v) ? 'JavaScript array' : typeof v})`);
        const want = JSON.parse(v);
        return where('contains', c, v, (r) => Array.isArray(r[c]) && (Array.isArray(want) ? want : [want]).every((o) => r[c].some((x) => x && typeof x === 'object' && Object.entries(o).every(([k, val]) => x[k] === val)))); },
      limit: (n) => { q.limit = n; return b; },
      order: (c) => { q.orders.push(c); return b; },
      range: (a, z) => { q.range = [a, z]; return b; },
      then: (ok, bad) => run(q).then(ok, bad),
    };
    return b;
  };
  // v5.11.92: a database function call (the stock blocks). Logged as { rpc, args }; with no `rpc`
  // stand in the function is missing (PGRST202), as a database before 20261026a answers.
  const rpcCall = async (fn, args) => {
    log.push({ rpc: fn, args });
    if (!rpc) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache` } };
    return await rpc(fn, args);
  };
  return { from, log, state, rpc: rpcCall };
}

const OFFICE = '11111111-1111-4111-8111-111111111111';
const PIZZA = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-10-02T11:00:00Z');   // Friday, 12:00 in London
const META = {
  [OFFICE]: { name: 'Hall office', tz: 'Europe/London', currency: 'GBP', dayStart: '00:00' },
  [PIZZA]: { name: 'Pizza', tz: 'Europe/London', currency: 'GBP', dayStart: '00:00' },
};
let seq = 0;
const chk = (loc, closedAt, gross = 12) => ({
  id: `chk-${String(seq += 1).padStart(6, '0')}`, location_id: loc, closed_at: closedAt,
  subtotal: gross, total: gross, tax_amount: gross / 6, service: 0, tip: 0, status: 'closed', voided: false,
  discounts: [], tenders: [{ method: 'card', amount: gross, tip: 0, processor: 'adyen' }],
  method: 'card', payment_method: null, source: 'pos', processor: 'adyen', gift_card: null, loyalty: null, promo: null, payment_intents: null,
  items: [{ name: 'Pizza', qty: 1, price: gross }],
});
const tables = () => ({
  closed_checks: [chk(PIZZA, '2026-10-02T09:00:00Z', 120), chk(PIZZA, '2026-09-25T09:00:00Z', 60)],
  wf_sales_forecast: [], wf_timesheets: [], order_queue: [], active_sessions: [], menu_categories: [], wf_venue_settings: [], xero_config: [], locations: [], inventory_items: [],
});
// The office takes 15.00 today (2 Oct) and 30.00 on the same weekday last week (whole day).
const rentRpc = (fn) => (fn === 'food_hall_office_rent'
  ? { data: { [OFFICE]: { org_id: 'org', currency: 'GBP', rent_pence: 4500, days: { '2026-10-02': { rent_pence: 1500, kitchens: 1 }, '2026-09-25': { rent_pence: 3000, kitchens: 1 } } } }, error: null }
  : { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } });

test('1. owner: the office row shows its rent; the company total leaves it out and says how much', async () => {
  seq = 0;
  const snap = await buildOwnerSnapshot({ ops: fakeOps(tables(), { rpc: rentRpc }), opsIds: [OFFICE, PIZZA], meta: META, now: NOW, period: 'today' });
  const office = snap.locations.find((l) => l.ops_location_id === OFFICE);
  const pizza = snap.locations.find((l) => l.ops_location_id === PIZZA);
  assert.equal(office.today.net_sales, 15, 'the office row: its takings are the rent');
  assert.equal(office.hall_office, true);
  assert.equal(pizza.today.net_sales, 100);
  assert.equal(snap.rollup.net_sales, 100, 'the company total is the kitchens only: no double count');
  assert.equal(snap.rollup.by_currency[0].net_sales, 100);
  assert.deepEqual(snap.rollup.hall_rent_left_out, { today: 15, period: 15 });
});

test('8. owner: at the office, last week is compared with rent in it too (like with like)', async () => {
  seq = 0;
  const snap = await buildOwnerSnapshot({ ops: fakeOps(tables(), { rpc: rentRpc }), opsIds: [OFFICE], meta: META, now: NOW, period: 'today' });
  const office = snap.locations[0];
  assert.equal(office.today.net_sales, 15);
  assert.equal(office.today.last_week_sales_by_now, 30, 'the comparison day carries its rent as well');
});

test('7. owner: rent that cannot be read is said, on the company total too', async () => {
  seq = 0;
  const bad = (fn) => (fn === 'food_hall_office_rent' ? { data: null, error: { code: '57014', message: 'timeout' } } : rentRpc(fn));
  const snap = await buildOwnerSnapshot({ ops: fakeOps({ ...tables(), food_hall_office_periods: [{ office_location_id: OFFICE }] }, { rpc: bad }), opsIds: [OFFICE, PIZZA], meta: META, now: NOW, period: 'today' });
  assert.equal(snap.rollup.hall_rent_error, HALL_RENT_UNREAD);
  assert.equal(snap.rollup.by_currency[0].hall_rent_error, HALL_RENT_UNREAD);
});

test('second review 3: a company with no food hall is never warned when the rent read fails', async () => {
  seq = 0;
  const bad = (fn) => (fn === 'food_hall_office_rent' ? { data: null, error: { code: '57014', message: 'timeout' } } : rentRpc(fn));
  const snap = await buildOwnerSnapshot({ ops: fakeOps({ ...tables(), food_hall_office_periods: [] }, { rpc: bad }), opsIds: [OFFICE, PIZZA], meta: META, now: NOW, period: 'today' });
  assert.equal(snap.rollup.hall_rent_error, undefined);
  assert.equal(snap.rollup.by_currency[0].hall_rent_error, undefined);
});

test('1. owner detail: the group leaves the rent out; the office on its own has a Rent from kitchens tender', async () => {
  seq = 0;
  const { detail: group } = await buildOwnerDetail({ ops: fakeOps(tables(), { rpc: rentRpc }), opsIds: [OFFICE, PIZZA], meta: META, target: 'group', now: NOW, period: 'today' });
  assert.equal(group.totals.net_sales, 100);
  assert.equal(group.totals.hall_rent_left_out, 15);
  seq = 0;
  const { detail: one } = await buildOwnerDetail({ ops: fakeOps(tables(), { rpc: rentRpc }), opsIds: [OFFICE, PIZZA], meta: META, target: OFFICE, now: NOW, period: 'today' });
  assert.equal(one.totals.net_sales, 15);
  const rentRow = (one.payments || []).find((p) => p.method === 'hall_rent' || p.kind === 'hall_rent' || p.label === 'Rent from kitchens');
  assert.ok(rentRow, 'a Rent from kitchens row in the tenders');
});

test('1. BO reports: several sites leave the rent out of the total and every column; one site keeps it', () => {
  const rows = [daySumRow({ location_id: PIZZA, business_day: '2026-12-30', currency: 'GBP', checks: 3, net_sales: 1200, tax: 200 })];
  addRentToDaySumRows(rows, { [OFFICE]: { currency: 'GBP', days: { '2026-12-30': { rentPence: 15000 } } } });
  const office = rows.find((r) => r.locationId === OFFICE);
  assert.equal(office.rent, 150);
  const site = { id: OFFICE, totals: { stats: { gross: 150, net: 150, total: 150 }, rent: 150 }, days: [{ day: '2026-12-30', stats: { gross: 150, net: 150, total: 150 }, rent: 150 }] };
  const plain = siteWithoutRent(site);
  assert.equal(plain.totals.stats.net, 0);
  assert.equal(plain.totals.rentLeftOut, 150);
  assert.equal(plain.days[0].stats.net, 0);
  assert.equal(site.totals.stats.net, 150, 'the original is not changed');
  assert.equal(typeof shapeDaySums, 'function');
});

test('8. BO reports: one food hall office site takes the day sums view, so the rent is in its figures', () => {
  assert.equal(isSplit([{ id: OFFICE, hallOffice: true }]), true);
  assert.equal(isSplit([{ id: PIZZA }]), false, 'any other single site is unchanged');
  assert.equal(isSplit([{ id: PIZZA }, { id: OFFICE }]), true);
  const day = { fromDay: '2026-12-30', toDay: '2026-12-30' };
  assert.equal(figuresFrom('summary', [{ id: OFFICE }], day, { available: true }, { hallOffice: true }), 'sums');
  assert.equal(figuresFrom('summary', [{ id: OFFICE }], day, { available: true }), 'rows');
  assert.equal(figuresFrom('summary', [{ id: OFFICE }], day, { available: false }, { hallOffice: true }), 'rows', 'no sums: the rows, with the note');
  assert.equal(typeof siteParts, 'function');
});

test('8. tenders reconcile: a Rent from kitchens row makes the Payments rows add up to the net', () => {
  const b = breakdownFromDaySums({ gross: 150, count: 0 }, { card: 0, cash: 0 }, { currency: 'GBP', rent: 150 });
  const r = paymentRows(b);
  const rent = r.rows.find((x) => x.method === HALL_RENT_METHOD);
  assert.equal(rent.revenue, 150);
  assert.equal(r.total, 150);
  assert.equal(paymentLabel(HALL_RENT_METHOD), 'Rent from kitchens');
  assert.equal(paymentRows(breakdownFromDaySums({ gross: 10 }, { card: 10 })).rows.some((x) => x.method === HALL_RENT_METHOD), false);
});

test('1. AI: several venues leave the rent out of the combined total; one venue keeps it', () => {
  const office = { currency: 'GBP', totals: sumTrading([{ rows: [{ date: '2026-12-30', actual_sales: 450, gross_sales: 450, rent_income: 450, labour_actual: 192 }] }]) };
  const pizza = { currency: 'GBP', totals: sumTrading([{ rows: [{ date: '2026-12-30', actual_sales: 1000, gross_sales: 1200, labour_actual: 300 }] }]) };
  assert.equal(office.totals.rent, 450);
  const [both] = combineByCurrency([office, pizza]);
  assert.equal(both.net_sales, 1000);
  assert.equal(both.hall_rent_left_out, 450);
  const [alone] = combineByCurrency([office]);
  assert.equal(alone.net_sales, 450);
  assert.equal(alone.labour_pct, 42.7, 'the worked example: 192 on 450');
  const err = sumTradingApp([{ rows: [], rent_error: 'x' }]);
  assert.equal(err.rent_error, HALL_RENT_UNREAD);
});

test('2. books: rent is posted only when the office has its own; shared or unknown never posts', async () => {
  const calls = [];
  const sb = (data, error = null) => ({ rpc: async (name, args) => { calls.push({ name, args }); return { data, error }; } });
  assert.equal(rentBooksVerdict(await officeSharesBooks(sb({ office: true, xero_shared: false, qbo_shared: true }), OFFICE, 'xero')), 'post');
  assert.equal(rentBooksVerdict(await officeSharesBooks(sb({ office: true, xero_shared: false, qbo_shared: true }), OFFICE, 'qbo')), 'shared');
  assert.equal(rentBooksVerdict(await officeSharesBooks(sb(null, { message: 'timeout' }), OFFICE, 'xero')), 'unknown');
  assert.equal(rentBooksVerdict(await officeSharesBooks(sb({}), OFFICE, 'xero')), 'unknown');
  assert.equal(rentBooksVerdict(await officeSharesBooks({ rpc: async () => { throw new Error('offline'); } }, OFFICE, 'qbo')), 'unknown');
  assert.deepEqual(calls[0], { name: OFFICE_BOOKS_RPC, args: { p_office: OFFICE } });
  assert.equal(SHARED_BOOKS_WORDS, 'Rent is not posted: the hall and its kitchens share these books, so the rent is inside one company.');
  assert.match(BOOKS_UNKNOWN_WORDS, /tries again/);
  // the card note
  assert.equal(sharesBooksFrom({ office: true, xero_shared: true }, 'xero'), true);
  assert.equal(sharesBooksFrom({ office: true, xero_shared: true }, 'qbo'), false);
  assert.equal(sharesBooksFrom({}, 'xero'), false);
});

test('2. books: both edge functions check before posting, and the SQL compares tenant and realm with every kitchen', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings.sql', import.meta.url), 'utf8');
  assert.match(sql, /create or replace function public\.food_hall_office_books\(p_office uuid\)/);
  assert.match(sql, /x\.tenant_id::text = v_tenant and x\.location_id <> p_office/);
  assert.match(sql, /q\.realm_id::text = v_realm and q\.location_id <> p_office/);
  const xs = readFileSync(new URL('../../../supabase/functions/xero-sales/index.ts', import.meta.url), 'utf8');
  assert.match(xs, /if \(books === 'shared'\) return \{ ok: true, shared: true, code: 'shared_books'/);
  const qs = readFileSync(new URL('../../../supabase/functions/qbo-sales/index.ts', import.meta.url), 'utf8');
  assert.match(qs, /if \(books === 'shared'\) return \{ rent: null/);
});

test('4. Xero: the rent goes only where the day itself went through', () => {
  assert.equal(dayLetsRentGo(200, { ok: true, lines: [] }), true, 'posted');
  assert.equal(dayLetsRentGo(200, { ok: true, already: true }), true, 'already in Xero');
  assert.equal(dayLetsRentGo(200, { ok: true, empty: true }), true, 'an office with no checks');
  assert.equal(dayLetsRentGo(200, { ok: true, held: true }), false, 'held after a sign in');
  assert.equal(dayLetsRentGo(400, { error: 'This site\'s Xero setup was made for another Xero organisation' }), false);
  assert.equal(dayLetsRentGo(400, { error: 'still trading', code: 'day_open' }), false);
  assert.equal(dayLetsRentGo(409, { busy: true, error: 'busy' }), false);
  assert.equal(dayLetsRentGo(500, { error: 'boom' }), false);
  assert.equal(dayLetsRentGo(200, { ok: true, dryRun: true }, true), true, 'a preview');
});

test('4. Xero: late checks or refunds after the rent was sent: an adjustment journal for the difference', () => {
  const mapping = { rentIncomeAccount: { code: '210' }, rentDueAccount: { code: '610' } };
  const first = planXeroRentJournal({ rent: { pence: 45000, kitchens: 3 }, mapping, date: '2026-12-30', siteName: 'Hall' });
  assert.deepEqual(first.payload.JournalLines.map((l) => l.LineAmount), [-450, 450]);
  const more = planXeroRentAdjustment({ sentPence: 45000, nowPence: 46500, mapping, date: '2026-12-30', siteName: 'Hall', n: 1 });
  assert.equal(more.send, true);
  assert.equal(more.diffPence, 1500);
  assert.deepEqual(more.payload.JournalLines.map((l) => l.LineAmount), [-15, 15], 'more rent: credit Rent income again');
  assert.match(more.narration, /adjustment 1$/);
  const less = planXeroRentAdjustment({ sentPence: 45000, nowPence: 42000, mapping, date: '2026-12-30', siteName: 'Hall', n: 2 });
  assert.equal(less.diffPence, -3000);
  assert.deepEqual(less.payload.JournalLines.map((l) => l.LineAmount), [30, -30], 'less rent: Rent income debited back');
  assert.equal(planXeroRentAdjustment({ sentPence: 45000, nowPence: 45000, mapping, date: '2026-12-30' }).send, false);
  assert.equal(rentSentPence({ rent: { status: 'posted', pence: 45000 }, adj1: { status: 'posted', diffPence: 1500 }, adj2: { status: 'sending', diffPence: -100 } }), 46500);
});

test('7. Manager app, Workforce and AI say when the rent could not be read', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('../../../supabase/functions/manager-snapshot/index.ts'), /rentError: HALL_RENT_UNREAD/);
  assert.match(read('../../surfaces/manager/ManagerHome.jsx'), /m\.rentError/);
  assert.match(read('../../surfaces/manager/ManagerReports.jsx'), /m\.rentError/);
  assert.match(read('../../../supabase/functions/workforce-compute/index.ts'), /rent_error: HALL_RENT_UNREAD/);
  assert.match(read('../../staff/wfData.js'), /error: HALL_RENT_UNREAD/);
  assert.match(read('../../backoffice/sections/workforce/WfRota.jsx'), /rentError \? `\$\{rentError\}\.`/);
  assert.match(read('../../../supabase/functions/ai-morning-brief/index.ts'), /figures\.hall_rent_error/);
  assert.match(read('../../surfaces/OwnerSurface.jsx'), /hall_rent_error/);
});

test('5-6. SQL: rates and the office site count from today; each day stays with its office; the fence', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(sql, /interval '1 day'/, 'no rate is back dated');
  assert.match(sql, /create table if not exists public\.food_hall_office_periods/);
  assert.match(sql, /update public\.food_hall_office_periods p set valid_to = v_today - 1/);
  assert.match(sql, /case when ok\.readable then d\.rent_pence end/, 'no rent for a kitchen this login cannot open');
  assert.match(sql, /case when ok\.readable then d\.rent_percent end/);
  assert.match(sql, /if not public\._food_hall_can_open\(c\.office\) then\s+continue;/, 'office rent only to a login that can open the office site');
  assert.match(sql, /jsonb_build_object\('rent_pence', t\.rent, 'kitchens', t\.n\)/, 'no net_pence');
  assert.match(sql, /count\(\*\) filter \(where d\.rent_pence > 0\)/, 'kitchens: only those paying rent that day');
  const rb = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings_ROLLBACK.sql', import.meta.url), 'utf8');
  for (const name of ['food_hall_office_periods', 'food_hall_office_books', '_food_hall_office_track', '_food_hall_can_open']) assert.match(rb, new RegExp(name));
});

// ── second review (after 7252744a) ──────────────────────────────────────────

test('second review 1: deleting a kitchen site or a company never writes a rate for a row that is gone', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings.sql', import.meta.url), 'utf8');
  assert.match(sql, /if not exists \(select 1 from public\.locations l where l\.id = v_loc\)\s+or not exists \(select 1 from public\.organisations o where o\.id = v_org\) then\s+return old;/);
  assert.match(sql, /if tg_op = 'DELETE' and not exists \(select 1 from public\.organisations o where o\.id = v_org\) then\s+return old;/);
});

test('second review 2: an office site is in the answer whatever the dates, and is never remembered as not one', async () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings.sql', import.meta.url), 'utf8');
  assert.match(sql, /not exists \(select 1 from public\.food_hall_office_periods h where h\.office_location_id = any \(p_locations\)\) then/);
  assert.match(sql, /where c\.overlaps and d\.office_location_id = c\.office/);
  assert.match(sql, /'since', c\.since/);
  // the answer for dates before the office history: the office, no days
  forgetOfficeRent();
  const calls = [];
  const before = { [OFFICE]: { org_id: 'org', currency: 'GBP', since: '2026-12-31', kitchens_today: '2027-01-02', rent_pence: 0, days: {} } };
  const c = { rpc: async (name, args) => { calls.push(args); return { data: args.p_from >= '2026-12-31' ? { [OFFICE]: { ...before[OFFICE], rent_pence: 100, days: { '2026-12-31': { rent_pence: 100, kitchens: 1 } } } } : before, error: null }; } };
  const cmp = await officeRentFor(c, [OFFICE], '2026-12-01', '2026-12-07', { nowMs: 1000 });
  assert.ok(cmp.offices[OFFICE], 'the comparison read keeps the office');
  assert.equal(cmp.offices[OFFICE].since, '2026-12-31');
  assert.equal(cmp.offices[OFFICE].kitchensToday, '2027-01-02');
  const now = await officeRentFor(c, [OFFICE], '2026-12-31', '2026-12-31', { nowMs: 2000 });
  assert.equal(now.offices[OFFICE].rentPence, 100, 'and the next read is asked, not answered from the cache');
  assert.equal(calls.length, 2);
  forgetOfficeRent();
  assert.equal(officeFromRow({ since: 'bad' }).since, null);
});

test('second review 3: a failed read warns only a site that is or was a hall office', async () => {
  const periods = (rows, error = null) => ({ from: () => ({ select: () => ({ in: () => ({ limit: async () => ({ data: error ? null : rows, error }) }) }) }) });
  const fail = { rpc: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
  assert.deepEqual(await fetchOfficeRent({ ...fail, ...periods([]) }, [PIZZA], '2026-12-30', '2026-12-30'), { offices: {}, missing: false, error: null }, 'no hall: quiet');
  assert.equal((await fetchOfficeRent({ ...fail, ...periods([{ office_location_id: OFFICE }]) }, [OFFICE], '2026-12-30', '2026-12-30')).error, 'timeout');
  const unsure = await fetchOfficeRent({ ...fail, ...periods(null, { code: '57014', message: 'down' }) }, [OFFICE], '2026-12-30', '2026-12-30');
  assert.equal(unsure.error, null, 'cannot tell: screens stay quiet');
  assert.equal(unsure.unsure, 'timeout');
  assert.equal(await isHallOffice(periods(null, { code: '42P01', message: 'relation "public.food_hall_office_periods" does not exist' }), [OFFICE]), false, 'before the SQL runs: no hall');
  const qs = readFileSync(new URL('../../../supabase/functions/qbo-sales/index.ts', import.meta.url), 'utf8');
  assert.match(qs, /if \(rentRead\.unsure\) throw new Error/, 'QuickBooks: not known, the day fails like any failed read');
  assert.match(qs, /if \(rentRead\.error\) return \{ rent: null, hold: `\$\{HALL_RENT_UNREAD\}/, 'held only when known to be an office');
  assert.match(readFileSync(new URL('./officeRent.js', import.meta.url), 'utf8'), /if \(!res\.error && !res\.unsure\)/);
});

test('second review 4: missed, failed or changed rent days are caught up, oldest first, a few a run', () => {
  const office = { since: '2026-12-20', kitchensToday: '2026-12-31', days: {
    '2026-12-20': { rentPence: 1000 }, '2026-12-21': { rentPence: 0 }, '2026-12-22': { rentPence: 2000 }, '2026-12-23': { rentPence: 3000 },
    '2026-12-24': { rentPence: 4000 }, '2026-12-25': { rentPence: 5000 } } };
  const nowMs = Date.parse('2026-12-31T12:00:00Z');
  const rows = [
    { ref_date: '2026-12-20', status: 'ok', sent: 1000 },                                   // in, same amount
    { ref_date: '2026-12-22', status: 'ok', sent: 1800 },                                   // in, rent changed since
    { ref_date: '2026-12-23', status: 'error', updated_at: '2026-12-31T11:40:00Z' },        // failed 20 minutes ago
    { ref_date: '2026-12-24', status: 'error', updated_at: '2026-12-30T11:40:00Z' },        // failed yesterday
  ];
  const due = rentDaysDue({ office, rows, sentOf: (r) => r.sent, lastDay: '2026-12-30', nowMs });
  assert.deepEqual(due, ['2026-12-22', '2026-12-24', '2026-12-25']);
  assert.deepEqual(rentDaysDue({ office, rows, sentOf: (r) => r.sent, lastDay: '2026-12-30', nowMs, perRun: 1 }), ['2026-12-22']);
  // never before the office history, never more than 60 days back
  assert.equal(rentCatchUpFrom({ since: '2026-12-20' }, '2026-12-30'), '2026-12-20');
  assert.equal(rentCatchUpFrom({ since: '2025-01-01' }, '2026-12-30'), '2026-11-01');
  assert.equal(RENT_CATCHUP_DAYS, 60);
  // the gap notice: rent days not in the books, older than two days
  const gaps = rentGaps({ office, rows, lastDay: '2026-12-30' });
  assert.deepEqual(gaps.map((g) => [g.date, g.notice]), [['2026-12-23', true], ['2026-12-24', true], ['2026-12-25', true]], 'a day in the books (even for an old amount) is no gap');
  const n = rentGapNotice({ siteName: 'Hall office', gap: gaps[0], currency: 'GBP', system: 'Xero' });
  assert.match(n.body, /£30\.00, is not in Xero/);
  assert.notEqual(rentGapNoticeId(OFFICE, '2026-12-22', 'xero'), rentGapNoticeId(OFFICE, '2026-12-22', 'quickbooks'));
  const xs = readFileSync(new URL('../../../supabase/functions/xero-sales/index.ts', import.meta.url), 'utf8');
  assert.match(xs, /if \(auto && !dryRun\) await hallRentCatchUp\(/);
  assert.match(xs, /noticeRentGaps\(sb, locationId/);
  const qs = readFileSync(new URL('../../../supabase/functions/qbo-sales/index.ts', import.meta.url), 'utf8');
  assert.match(qs, /rentDaysDue\(\{ office, rows, sentOf: qboRentSent, lastDay: newest, nowMs, perRun: 1 \}\)/);
  assert.match(qs, /noticeRentGaps\(sb, locationId, '', rentGaps/);
});

test('second review 5: rent is sent only once every kitchen has closed the day; QuickBooks corrects a changed day by itself', () => {
  const office = { kitchensToday: '2026-12-31', days: { '2026-12-30': { rentPence: 100 }, '2026-12-31': { rentPence: 200 } } };
  assert.equal(rentDayFinal(office, '2026-12-30'), true);
  assert.equal(rentDayFinal(office, '2026-12-31'), false, 'a kitchen is still trading on the 31st');
  assert.equal(rentDayFinal({ kitchensToday: null }, '2026-12-31'), true, 'no kitchens: final');
  assert.deepEqual(rentDaysDue({ office, rows: [], lastDay: '2026-12-31', nowMs: 0 }), ['2026-12-30'], 'a day not final is never caught up yet');
  assert.match(RENT_NOT_FINAL_WORDS, /every food hall kitchen/);
  const xs = readFileSync(new URL('../../../supabase/functions/xero-sales/index.ts', import.meta.url), 'utf8');
  assert.match(xs, /if \(!dryRun && !rentDayFinal\(office, date\)\) return \{ ok: true, waiting: true/);
  const qs = readFileSync(new URL('../../../supabase/functions/qbo-sales/index.ts', import.meta.url), 'utf8');
  assert.match(qs, /if \(!rentDayFinal\(office, date\)\) return \{ rent: null, hold: RENT_NOT_FINAL_WORDS/);
  assert.match(qs, /if \(body\.auto && prior\?\.qbo_id && prior\.status === 'ok' && !rentFix\)/, 'a changed rent day is sent again by the hourly run');
  const sql = readFileSync(new URL('../../../supabase/migrations/20270215a_OPS_food_hall_rent_takings.sql', import.meta.url), 'utf8');
  assert.match(sql, /'kitchens_today', \(select min\(public\._food_hall_kitchen_today\(k\.location_id\)\)/);
});
