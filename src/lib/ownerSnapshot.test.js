/**
 * ownerSnapshot.test.js: the Owner app's numbers, built end to end (owner-snapshot).
 * Run: `npm test`, or `node --test src/lib/ownerSnapshot.test.js`.
 *
 * 2 Oct 2026, Peter: "On the owner app I want to be able to have quick filters for today, this
 * week, this month." The function's reads and sums are supabase/functions/_shared/
 * ownerSnapshot.js, with the database client handed in. Here it is handed a stand in that
 * behaves like PostgREST where it matters: it answers AT MOST 1000 rows a request whatever is
 * asked for, returns only the columns selected, and logs every request, so the tests can see
 * what was read as well as what was answered.
 *
 * What must hold:
 *   * Today answers exactly what the function answered before the filters.
 *   * A week or a month is every check in its dates once: none lost to the 1000 row cap, none
 *     counted twice where the ranges that are read overlap.
 *   * Each venue is on its own clock.
 *   * Items (the heavy column) are read for the period's own days, and (8 Oct 2026, the Sales
 *     mix) for the comparison span, never for the whole sales window.
 *   * A read that fails is an error, never a quiet zero.
 *   * 8 Oct 2026: each venue's sales mix (item sales by sales group) is the venue's own menu
 *     categories plus its Xero mapping through the one shared resolver (_shared/salesMix.js).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildOwnerSnapshot, buildOwnerDetail, detailScope, venueMeta, cmpCut, firstTradingDay, hasOpeningDay, MAX_READS, OWNER_FEATURES, OPENING_MIN_SALES, MIX_CMP_PERIODS, ownerVenueIds, stockBlockOf, stockBlocks, STOCK_LEAGUE, STOCK_DASHBOARD, STOCK_REASONS, STOCK_SITES_PER_CALL } from '../../supabase/functions/_shared/ownerSnapshot.js';
import { pagedEach, limiter } from '../../supabase/functions/_shared/pagedRows.js';
import { SALES_CHECK_COLS } from '../../supabase/functions/_shared/snapshotSales.js';
import { periodRange, addDays } from '../../supabase/functions/_shared/ownerPeriod.js';

// ── a PostgREST stand in ─────────────────────────────────────────────────────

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

// ── rows ─────────────────────────────────────────────────────────────────────

let seq = 0;
/** A UK card sale of £12 (£10 net, £2 VAT) unless told otherwise. */
const chk = (loc, closedAt, { gross = 12, items = [{ name: 'Latte', qty: 1, price: 12 }], ...rest } = {}) => ({
  id: `chk-${String(seq += 1).padStart(6, '0')}`, location_id: loc, closed_at: closedAt,
  subtotal: gross, total: gross, tax_amount: gross / 6, service: 0, tip: 0, status: 'closed', voided: false,
  discounts: [], tenders: [{ method: 'card', amount: gross, tip: 0, processor: 'adyen' }],
  method: 'card', payment_method: null, source: 'pos', processor: 'adyen', gift_card: null, loyalty: null, promo: null, payment_intents: null,
  items, ...rest,
});
const many = (n, loc, at, extra) => Array.from({ length: n }, () => chk(loc, at, extra));
// v5.11.92: locations and inventory_items are what the stock blocks read; empty, a venue is 'no_stock'.
const tables = (t) => ({ closed_checks: [], wf_sales_forecast: [], wf_timesheets: [], order_queue: [], active_sessions: [], menu_categories: [], wf_venue_settings: [], xero_config: [], locations: [], inventory_items: [], ...t });
// A day that starts at midnight (Barnsley Train Station's does). The 06:30 venues are further down.
const LEEDS = { name: 'Leeds', tz: 'Europe/London', currency: 'GBP', dayStart: '00:00' };
const PROVO = { name: 'Provo', tz: 'America/Denver', currency: 'USD', dayStart: '00:00' };
// The sales and items reads. The one small "first ever sale" read per venue is its own thing.
const isFirstSaleRead = (q) => q.table === 'closed_checks' && q.select === 'id, closed_at, status, voided';
const firstSaleReads = (ops) => ops.log.filter(isFirstSaleRead);
// 8 Oct 2026 (review): the one read per venue of OLDER checks that carry a refund (refunds <> '[]').
const isRefundRead = (q) => q.table === 'closed_checks' && q.filters.some((f) => f.col === 'refunds' && f.op === 'neq');
const refundReads = (ops) => ops.log.filter(isRefundRead);
// 29 Oct 2026 (Drop C): the light read per sales window of only the checks that sold a gift card (items @> ...).
const isGiftRead = (q) => q.table === 'closed_checks' && q.filters.some((f) => f.col === 'items' && f.op === 'contains');
const giftReads = (ops) => ops.log.filter(isGiftRead);
const checkReads = (ops, cols) => ops.log.filter((q) => q.table === 'closed_checks' && !isFirstSaleRead(q) && !isRefundRead(q) && !isGiftRead(q) && (cols === 'items' ? q.select.includes('items') : !q.select.includes('items')));
const bound = (q, op) => q.filters.find((f) => f.col === 'closed_at' && f.op === op)?.val;

// Friday 2 Oct 2026, 12:00 in Leeds (BST, UTC+1). The week began Monday 28 Sep.
const NOW = new Date('2026-10-02T11:00:00Z');
function leeds() {
  seq = 0;
  return tables({
    closed_checks: [
      // Today: three sales and a voided one.
      ...many(3, 'L', '2026-10-02T08:30:00Z', { items: [{ name: 'Latte', qty: 2, price: 3.5 }, { name: 'Brownie', qty: 1, price: 5 }] }),
      chk('L', '2026-10-02T09:00:00Z', { voided: true }),
      // 1 Oct, one of them at 00:30 on the venue's clock, which is still 30 Sep in UTC.
      chk('L', '2026-09-30T23:30:00Z', { items: [{ name: 'Flat White', qty: 4, price: 3 }] }),
      // 22:30 on 30 Sep on the venue's clock: September.
      chk('L', '2026-09-30T21:30:00Z'),
      chk('L', '2026-09-29T10:00:00Z'), chk('L', '2026-09-28T10:00:00Z'),
      // Last week: Monday, Tuesday, and two on the Friday (the same weekday as today).
      chk('L', '2026-09-21T10:00:00Z'), chk('L', '2026-09-22T10:00:00Z'), ...many(2, 'L', '2026-09-25T10:00:00Z'),
      // Saturday of last week: after the span that week to date compares with.
      chk('L', '2026-09-26T10:00:00Z'),
      // September's first days: five on the 1st, one on the 2nd, four on the 3rd.
      ...many(5, 'L', '2026-09-01T10:00:00Z'), chk('L', '2026-09-02T10:00:00Z'), ...many(4, 'L', '2026-09-03T10:00:00Z'),
      // Another venue entirely.
      ...many(7, 'ELSEWHERE', '2026-10-02T08:00:00Z'),
    ],
    wf_sales_forecast: [
      { id: 'f1', location_id: 'L', forecast_date: '2026-10-02', amount: 100 },
      { id: 'f2', location_id: 'L', forecast_date: '2026-10-01', amount: 50 },
      { id: 'f3', location_id: 'L', forecast_date: '2026-09-30', amount: 40 },
      { id: 'f4', location_id: 'L', forecast_date: '2026-09-28', amount: 40 },
      { id: 'f5', location_id: 'L', forecast_date: '2026-09-27', amount: 999 },
      { id: 'f6', location_id: 'L', forecast_date: '2026-10-03', amount: 999 },
    ],
    wf_timesheets: [
      { id: 't1', location_id: 'L', clock_in: '2026-10-02T06:00:00Z', pay_amount: 6, status: 'approved' },
      { id: 't2', location_id: 'L', clock_in: '2026-10-02T06:00:00Z', pay_amount: 99, status: 'pending' },
      { id: 't3', location_id: 'L', clock_in: '2026-10-01T06:00:00Z', pay_amount: 9, status: 'paid' },
      { id: 't4', location_id: 'L', clock_in: '2026-09-29T06:00:00Z', pay_amount: 5, status: 'approved' },
    ],
    order_queue: [
      { ref: 'R1', location_id: 'L', status: 'preparing' }, { ref: 'R2', location_id: 'L', status: 'Collected' }, { ref: 'R3', location_id: 'L', status: 'ready' },
    ],
    active_sessions: [{ id: 's1', location_id: 'L' }],
  });
}
const build = (ops, period, extra = {}) => buildOwnerSnapshot({ ops, opsIds: ['L'], meta: { L: LEEDS }, now: NOW, period, ...extra });

// ── Today ────────────────────────────────────────────────────────────────────

const TODAY_AS_BEFORE = {
  ops_location_id: 'L', name: 'Leeds', currency: 'GBP', tz: 'Europe/London',
  today: {
    net_sales: 30, vat: 6, gross_sales: 36, orders: 3, tips: 0, avg_check: 10,
    forecast: 100, forecast_pct: 30, labour: 6, labour_pct: 20, last_week_sales: 20,
    // Both of last Friday's sales were before 12:00, the time it is now.
    last_week_sales_by_now: 20,
    // 16 Oct 2026, the Net / Gross switch: the same including VAT (every sale here is 12 with 2 VAT).
    avg_check_gross: 12, last_week_gross_sales: 24, last_week_gross_sales_by_now: 24,
  },
  // Mon 28 Sep to today: 10 + 10 + 10 + 10 + 30. Last week Mon to Fri: 10 + 10 + 20.
  wtd: { net_sales: 70, last_week_net_sales: 40, vs_last_week_pct: 75, gross_sales: 84, last_week_gross_sales: 48, vs_last_week_pct_gross: 75 },
  live: { orders: 2, tables: 1 },
  top_items: [{ name: 'Latte', qty: 6, rev: 21 }, { name: 'Brownie', qty: 3, rev: 15 }],
};
// What 5 Oct 2026 (and the 8 Oct 2026 sales mix) added to a venue: taken off before the old shape is compared.
// v5.11.92: stock and stock_reason (the Owner app's Stock line) are added fields too.
// v5.11.99 (Reports align): and demo_left_out (true only when demo checks were left out).
const split = ({ day_start, first_sale_date, compare, week_compare, week_range, mix, stock, stock_reason, demo_left_out, ...old }) => ({ old, added: { day_start, first_sale_date, compare, week_compare, week_range, mix, stock, stock_reason, demo_left_out } });
const splitRollup = ({ compare, week_compare, currency, currencies, by_currency, mix, ...old }) => ({ old, added: { compare, week_compare, currency, currencies, by_currency, mix } });

test('Today (and an older app that sends no period) answers what the function always answered', async () => {
  for (const period of [undefined, 'today', 'nonsense']) {
    const snap = await build(fakeOps(leeds()), period);
    assert.equal(snap.period, 'today');
    assert.equal(snap.locations.length, 1);
    const { range, period_totals, period_top_items, ...before } = split(snap.locations[0]).old;
    assert.deepEqual(before, TODAY_AS_BEFORE);
    // The new fields say the same thing as the old ones. The comparison stops at 12:00 last Friday.
    assert.deepEqual(range, { from: '2026-10-02', to: '2026-10-02', cmp_from: '2026-09-25', cmp_to: '2026-09-25', days: 1, cmp_days: 1, cmp_until: '2026-09-25T11:00:00.000Z', cmp_time: '12:00' });
    assert.deepEqual(period_totals, {
      net_sales: 30, vat: 6, gross_sales: 36, orders: 3, tips: 0, avg_check: 10,
      forecast: 100, forecast_pct: 30, labour: 6, labour_pct: 20, cmp_net_sales: 20, vs_cmp_pct: 50,
      avg_check_gross: 12, cmp_gross_sales: 24, vs_cmp_pct_gross: 50,
    });
    assert.deepEqual(period_top_items, before.top_items);
    const { period_totals: group, ...rollup } = splitRollup(snap.rollup).old;
    assert.deepEqual(rollup, {
      locations: 1, net_sales: 30, forecast: 100, orders: 3, tips: 0, labour: 6, live_orders: 2, open_tables: 1,
      wtd_net: 70, wtd_last_week: 40, forecast_pct: 30, labour_pct: 20, wtd_vs_last_week_pct: 75,
      gross_sales: 36, vat: 6, wtd_gross: 84, wtd_last_week_gross: 48, wtd_vs_last_week_pct_gross: 75,
    });
    assert.deepEqual(group, {
      net_sales: 30, forecast: 100, orders: 3, tips: 0, labour: 6, cmp_net_sales: 20, forecast_pct: 30, labour_pct: 20, like_net_sales: 30, cmp_locations: 1, vs_cmp_pct: 50,
      gross_sales: 36, vat: 6, cmp_gross_sales: 24, like_gross_sales: 36, avg_check: 10, avg_check_gross: 12, vs_cmp_pct_gross: 50,
    });
  }
});

test('8 Oct 2026 (review): a sale from three weeks ago refunded TODAY comes off today, as Daily trading and the detail screen take it off', async () => {
  const t = leeds();
  // Closed 10 Sep (outside every window the snapshot reads for sales), refunded in full this morning.
  const old = chk('L', '2026-09-10T10:00:00Z', {
    refunds: [{ id: 'f-old', amount: 12, taxAmount: 2, tipAmount: 0, serviceAmount: 0, timestamp: '2026-10-02T09:30:00Z', tenderMethod: 'card', cardStatus: 'succeeded', isFullRefund: true, legs: [{ status: 'succeeded', amountMinor: 1200 }] }],
  });
  t.closed_checks.push(old);
  const snap = await build(fakeOps(t), 'today');
  const { period_totals } = split(snap.locations[0]).old;
  // Before: 30 net, 6 VAT (three sales of 12). The refund takes its 10 net and 2 VAT off today.
  assert.equal(period_totals.net_sales, 20);
  assert.equal(period_totals.vat, 4);
  assert.equal(period_totals.orders, 3, 'the old sale is not one of today\'s orders');
  // 16 Oct 2026 (the Net / Gross switch): gross is AFTER the refund too, so it is net plus VAT
  // (Daily trading's Net sales plus VAT), never takings before refunds (Daily trading's Gross
  // column would say 36 here, with 12 in its Refunds column). The app says 'after refunds'.
  assert.equal(period_totals.gross_sales, 24);
  assert.equal(period_totals.gross_sales, period_totals.net_sales + period_totals.vat);
  const loc = snap.locations[0];
  assert.equal(loc.today.gross_sales, loc.today.net_sales + loc.today.vat);
  assert.equal(loc.today.gross_sales, 24);
  assert.equal(snap.rollup.gross_sales, 24);
  // A refund made on a day outside the period changes nothing here (it belongs to that day).
  const t2 = leeds();
  t2.closed_checks.push(chk('L', '2026-09-10T10:00:00Z', { refunds: [{ id: 'f-old2', amount: 12, taxAmount: 2, timestamp: '2026-09-12T09:30:00Z', tenderMethod: 'card', cardStatus: 'succeeded', legs: [{ status: 'succeeded', amountMinor: 1200 }] }] }));
  const snap2 = await build(fakeOps(t2), 'today');
  assert.equal(split(snap2.locations[0]).old.period_totals.vat, 6);
});

test('Today reads one sales window, and items for today and for the same day last week only', async () => {
  const ops = fakeOps(leeds());
  await build(ops, 'today');
  const sales = checkReads(ops, 'sales'), items = checkReads(ops, 'items');
  assert.equal(sales.length, 1);
  // 8 Oct 2026 (review): plus ONE read of older checks that carry a refund, 400 days before the
  // sales window up to its start, fenced to the venue and paged like every other check read.
  const older = refundReads(ops);
  assert.equal(older.length, 1);
  assert.equal(bound(older[0], 'gte'), new Date(Date.parse('2026-09-20T23:00:00.000Z') - 400 * 86400000).toISOString());
  assert.equal(bound(older[0], 'lt'), '2026-09-20T23:00:00.000Z');
  assert.deepEqual(older[0].filters.find((f) => f.col === 'location_id'), { op: 'eq', col: 'location_id', val: 'L' });
  assert.deepEqual(older[0].orders, ['closed_at', 'id']);
  // Monday of last week to the end of today, midnight to midnight on the venue's clock (BST).
  assert.equal(bound(sales[0], 'gte'), '2026-09-20T23:00:00.000Z');
  assert.equal(bound(sales[0], 'lt'), '2026-10-02T23:00:00.000Z');
  // Items are the heavy column: today's own day, and (8 Oct 2026, the Sales mix) last Friday's
  // for each group's change in share. Never the whole sales window.
  assert.deepEqual(items.map((q) => [bound(q, 'gte'), bound(q, 'lt')]).sort(), [
    ['2026-09-24T23:00:00.000Z', '2026-09-25T23:00:00.000Z'],
    ['2026-10-01T23:00:00.000Z', '2026-10-02T23:00:00.000Z'],
  ]);
  // Every check read is fenced to the venue and ordered on a unique key.
  for (const q of [...sales, ...items]) {
    assert.deepEqual(q.filters.find((f) => f.col === 'location_id'), { op: 'eq', col: 'location_id', val: 'L' });
    assert.deepEqual(q.orders, ['closed_at', 'id']);
    assert.deepEqual(q.range, [0, 999]);
  }
});

// ── This week ────────────────────────────────────────────────────────────────

test('This week: Monday to today against the same days last week, and today is still there for an older app', async () => {
  const ops = fakeOps(leeds());
  const snap = await build(ops, 'week');
  assert.equal(snap.period, 'week');
  const { range, period_totals, period_top_items, ...before } = split(snap.locations[0]).old;
  assert.deepEqual(before, TODAY_AS_BEFORE);
  assert.deepEqual(range, { from: '2026-09-28', to: '2026-10-02', cmp_from: '2026-09-21', cmp_to: '2026-09-25', days: 5, cmp_days: 5, cmp_until: '2026-09-25T11:00:00.000Z', cmp_time: '12:00' });
  assert.deepEqual(period_totals, {
    // The same figure as the old week to date, with its VAT, orders and average.
    net_sales: 70, vat: 14, gross_sales: 84, orders: 7, tips: 0, avg_check: 10,
    // Forecast for 28 Sep, 30 Sep, 1 Oct and today (27 Sep and 3 Oct are outside the week).
    forecast: 230, forecast_pct: 30,
    // Approved and paid timesheets from Monday: 5 + 9 + 6. The pending one never counts.
    labour: 20, labour_pct: 28.57,
    cmp_net_sales: 40, vs_cmp_pct: 75,
    avg_check_gross: 12, cmp_gross_sales: 48, vs_cmp_pct_gross: 75,
  });
  // The week's sellers: today's lattes and brownies, the flat whites from 1 Oct, three plain lattes.
  assert.deepEqual(period_top_items, [{ name: 'Latte', qty: 9, rev: 57 }, { name: 'Flat White', qty: 4, rev: 12 }, { name: 'Brownie', qty: 3, rev: 15 }]);
  assert.equal(period_totals.net_sales, before.wtd.net_sales);
  // Items were read from Monday, and for the same days last week (the mix points): never the
  // week before that, which the sales read covers.
  assert.deepEqual(checkReads(ops, 'items').map((q) => [bound(q, 'gte'), bound(q, 'lt')]).sort(), [
    ['2026-09-20T23:00:00.000Z', '2026-09-25T23:00:00.000Z'],
    ['2026-09-27T23:00:00.000Z', '2026-10-02T23:00:00.000Z'],
  ]);
  assert.equal(checkReads(ops, 'sales').length, 1);
});

// ── This month ───────────────────────────────────────────────────────────────

test('This month: the 1st to today against the same number of days into last month', async () => {
  const ops = fakeOps(leeds());
  const snap = await build(ops, 'month');
  assert.equal(snap.period, 'month');
  const { range, period_totals, period_top_items, ...before } = split(snap.locations[0]).old;
  assert.deepEqual(before, TODAY_AS_BEFORE);
  assert.deepEqual(range, { from: '2026-10-01', to: '2026-10-02', cmp_from: '2026-09-01', cmp_to: '2026-09-02', days: 2, cmp_days: 2, cmp_until: '2026-09-02T11:00:00.000Z', cmp_time: '12:00' });
  assert.deepEqual(period_totals, {
    // 1 Oct is the 00:30 sale only (the 22:30 one the night before is September), plus today.
    net_sales: 40, vat: 8, gross_sales: 48, orders: 4, tips: 0, avg_check: 10,
    forecast: 150, forecast_pct: 27, labour: 15, labour_pct: 37.5,
    // 1 and 2 Sep: six sales. The four on 3 Sep are a day too far.
    cmp_net_sales: 60, vs_cmp_pct: -33,
    avg_check_gross: 12, cmp_gross_sales: 72, vs_cmp_pct_gross: -33,
  });
  assert.deepEqual(period_top_items, [{ name: 'Latte', qty: 6, rev: 21 }, { name: 'Flat White', qty: 4, rev: 12 }, { name: 'Brownie', qty: 3, rev: 15 }]);
  assert.deepEqual(snap.rollup.period_totals, {
    net_sales: 40, forecast: 150, orders: 4, tips: 0, labour: 15, cmp_net_sales: 60, forecast_pct: 27, labour_pct: 37.5, like_net_sales: 40, cmp_locations: 1, vs_cmp_pct: -33,
    gross_sales: 48, vat: 8, cmp_gross_sales: 72, like_gross_sales: 48, avg_check: 10, avg_check_gross: 12, vs_cmp_pct_gross: -33,
  });
});

test('This month reads only the days it needs: the comparison span, not the whole of last month; items for the period and that span only', async () => {
  const ops = fakeOps(leeds());
  await build(ops, 'month');
  const sales = checkReads(ops, 'sales').map((q) => [bound(q, 'gte'), bound(q, 'lt')]).sort();
  assert.deepEqual(sales, [
    ['2026-08-31T23:00:00.000Z', '2026-09-02T23:00:00.000Z'],   // 1 and 2 Sep
    ['2026-09-20T23:00:00.000Z', '2026-09-27T23:00:00.000Z'],   // week to date's own days, a week at a time
    ['2026-09-27T23:00:00.000Z', '2026-10-02T23:00:00.000Z'],
  ]);
  // No two windows share an instant: a check cannot be read twice.
  for (let i = 1; i < sales.length; i += 1) assert.ok(sales[i][0] >= sales[i - 1][1]);
  const items = checkReads(ops, 'items').map((q) => [bound(q, 'gte'), bound(q, 'lt')]).sort();
  assert.deepEqual(items, [
    ['2026-08-31T23:00:00.000Z', '2026-09-02T23:00:00.000Z'],   // 1 and 2 Sep: the comparison, for the mix points
    ['2026-09-30T23:00:00.000Z', '2026-10-02T23:00:00.000Z'],
  ]);
  // The sales read never drags the heavy column along.
  for (const q of checkReads(ops, 'sales')) assert.ok(!q.select.includes('items'));
});

test('a busy month is every check once: nothing lost to the 1000 row cap, nothing counted twice', async () => {
  // 31 Oct 2026, 20:00 in Leeds (GMT by then). 260 sales a day from 1 Sep, like Barnsley.
  seq = 0;
  const now = new Date('2026-10-31T20:00:00Z');
  const rows = [];
  for (let d = '2026-09-01'; d <= '2026-10-31'; d = addDays(d, 1)) {
    for (let i = 0; i < 260; i += 1) {
      const hh = String(8 + (i % 10)).padStart(2, '0'), mm = String(i % 60).padStart(2, '0');
      rows.push(chk('L', `${d}T${hh}:${mm}:00Z`, { items: [{ name: i % 4 ? 'Latte' : 'Mocha', qty: 1, price: 12 }] }));
    }
  }
  const ops = fakeOps(tables({ closed_checks: rows }));
  const snap = await buildOwnerSnapshot({ ops, opsIds: ['L'], meta: { L: LEEDS }, now, period: 'month' });
  const l = snap.locations[0];
  // 31 days against a 30 day September: no matching day, so whole days and no cut.
  assert.deepEqual(l.range, { from: '2026-10-01', to: '2026-10-31', cmp_from: '2026-09-01', cmp_to: '2026-09-30', days: 31, cmp_days: 30, cmp_until: null, cmp_time: null });
  assert.equal(l.period_totals.orders, 31 * 260);
  assert.equal(l.period_totals.net_sales, 31 * 260 * 10);
  assert.equal(l.period_totals.cmp_net_sales, 30 * 260 * 10);
  assert.equal(l.period_totals.vs_cmp_pct, 3);
  assert.equal(l.today.orders, 260);
  // Saturday 31 Oct: the week began Monday 26 Oct (six days), against 19 to 24 Oct.
  assert.deepEqual(l.wtd, { net_sales: 6 * 2600, last_week_net_sales: 6 * 2600, vs_last_week_pct: 0, gross_sales: 6 * 3120, last_week_gross_sales: 6 * 3120, vs_last_week_pct_gross: 0 });
  // 16 Oct 2026: gross is every check once too (12 a check, VAT inside).
  assert.equal(l.period_totals.gross_sales, 31 * 260 * 12);
  assert.equal(l.period_totals.cmp_gross_sales, 30 * 260 * 12);
  assert.deepEqual(l.period_top_items, [{ name: 'Latte', qty: 31 * 195, rev: 31 * 195 * 12 }, { name: 'Mocha', qty: 31 * 65, rev: 31 * 65 * 12 }]);
  assert.deepEqual(l.top_items, [{ name: 'Latte', qty: 195, rev: 2340 }, { name: 'Mocha', qty: 65, rev: 780 }]);
  // It really did page: no request came back with more than 1000 rows, and weeks of 1,820
  // checks took a second request each.
  assert.ok(checkReads(ops, 'sales').some((q) => q.range[0] === 1000));
  assert.ok(checkReads(ops, 'items').some((q) => q.range[0] === 1000));
  // Items were read for October and for the comparison span (1 to 30 Sep, the mix points): never
  // the week to date's own days before the period, and never a day twice.
  const itemWindows = [...new Set(checkReads(ops, 'items').map((q) => `${bound(q, 'gte')}|${bound(q, 'lt')}`))].sort().map((s) => s.split('|'));
  for (const [from, to] of itemWindows) assert.ok(from >= '2026-09-30T23:00:00.000Z' || (from >= '2026-08-31T23:00:00.000Z' && to <= '2026-09-30T23:00:00.000Z'), `${from} to ${to}`);
  for (let i = 1; i < itemWindows.length; i += 1) assert.ok(itemWindows[i][0] >= itemWindows[i - 1][1]);
  // Never more than MAX_READS requests in flight.
  assert.ok(ops.state.peak <= MAX_READS, `peak ${ops.state.peak}`);
  assert.ok(ops.state.peak > 1, 'the weeks are read side by side');
});

test('whatever the day and the period, the answer matches a plain count of the same rows', async () => {
  // 70 days of sales at a UK and a US venue, three a day at awkward local times.
  seq = 0;
  const rows = [];
  for (let d = '2026-01-20'; d <= '2026-03-31'; d = addDays(d, 1)) {
    for (const t of ['00:10:00Z', '06:55:00Z', '23:50:00Z']) { rows.push(chk('L', `${d}T${t}`)); rows.push(chk('P', `${d}T${t}`)); }
  }
  const dayIn = (iso, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const count = (loc, tz, from, to) => rows.filter((r) => r.location_id === loc && dayIn(r.closed_at, tz) >= from && dayIn(r.closed_at, tz) <= to).length;
  // The comparison: whole days, then its last day up to the same clock time as now (when the
  // two spans are the same length; a month against a shorter month is whole days).
  const clockIn = (iso, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const countCmp = (loc, tz, want, at) => (want.cmpDays !== want.days ? count(loc, tz, want.cmpFrom, want.cmpTo)
    : rows.filter((r) => r.location_id === loc && dayIn(r.closed_at, tz) >= want.cmpFrom
      && (dayIn(r.closed_at, tz) < want.cmpTo || (dayIn(r.closed_at, tz) === want.cmpTo && clockIn(r.closed_at, tz) < clockIn(at, tz)))).length);
  const meta = { L: LEEDS, P: PROVO };
  // 3 Mar (week to date and month to date overlap), 10 Feb, a Monday, a 1st, a month end, and
  // 29 Mar 2026 01:30 UTC, half an hour after the UK clocks go forward.
  for (const at of ['2026-03-03T12:00:00Z', '2026-02-10T03:00:00Z', '2026-03-02T09:00:00Z', '2026-03-01T15:00:00Z', '2026-03-31T22:00:00Z', '2026-03-29T01:30:00Z']) {
    for (const period of ['today', 'week', 'month']) {
      const ops = fakeOps(tables({ closed_checks: rows }));
      const snap = await buildOwnerSnapshot({ ops, opsIds: ['L', 'P'], meta, now: new Date(at), period });
      for (const l of snap.locations) {
        const tz = meta[l.ops_location_id].tz;
        const today = dayIn(at, tz);
        const want = periodRange(period, today);
        assert.equal(l.range.to, today, `${at} ${period}`);
        assert.equal(l.period_totals.orders, count(l.ops_location_id, tz, want.from, want.to), `${at} ${period} ${l.name} orders`);
        assert.equal(l.period_totals.cmp_net_sales, 10 * countCmp(l.ops_location_id, tz, want, at), `${at} ${period} ${l.name} comparison`);
        assert.equal(l.today.orders, count(l.ops_location_id, tz, today, today), `${at} ${period} ${l.name} today`);
        assert.equal(l.period_top_items[0]?.qty ?? 0, l.period_totals.orders, `${at} ${period} ${l.name} items`);
      }
    }
  }
});

// ── each venue on its own clock ──────────────────────────────────────────────

test('a UK venue already in October and a US venue still in September each get their own month', async () => {
  seq = 0;
  const now = new Date('2026-10-01T03:00:00Z'); // 04:00 Thursday in Leeds, 21:00 Wednesday in Provo
  const ops = fakeOps(tables({
    closed_checks: [
      chk('L', '2026-10-01T02:00:00Z'),                                    // Leeds, 1 Oct
      ...many(2, 'L', '2026-09-30T12:00:00Z'),                             // Leeds, September
      ...many(3, 'P', '2026-10-01T02:00:00Z'),                             // Provo, 20:00 on 30 Sep
      ...many(4, 'P', '2026-09-01T06:30:00Z'),                             // Provo, 00:30 on 1 Sep
      chk('P', '2026-09-01T05:30:00Z'),                                    // Provo, 23:30 on 31 Aug
    ],
    wf_sales_forecast: [
      { id: 'f1', location_id: 'P', forecast_date: '2026-09-15', amount: 500 },
      { id: 'f2', location_id: 'L', forecast_date: '2026-09-15', amount: 500 },
      { id: 'f3', location_id: 'L', forecast_date: '2026-10-01', amount: 20 },
    ],
  }));
  const snap = await buildOwnerSnapshot({ ops, opsIds: ['L', 'P'], meta: { L: LEEDS, P: PROVO }, now, period: 'month' });
  const [provo, leedsV] = snap.locations;
  // Sorted by the period's sales: Provo's September first.
  assert.equal(provo.name, 'Provo');
  assert.deepEqual(provo.range, { from: '2026-09-01', to: '2026-09-30', cmp_from: '2026-08-01', cmp_to: '2026-08-30', days: 30, cmp_days: 30, cmp_until: '2026-08-31T03:00:00.000Z', cmp_time: '21:00' });
  assert.equal(provo.period_totals.orders, 7);
  assert.equal(provo.period_totals.forecast, 500);
  assert.equal(provo.today.orders, 3);
  // 23:30 on 31 Aug is the 31st: outside September, and outside the first 30 days of August.
  assert.equal(provo.period_totals.cmp_net_sales, 0);
  assert.deepEqual(leedsV.range, { from: '2026-10-01', to: '2026-10-01', cmp_from: '2026-09-01', cmp_to: '2026-09-01', days: 1, cmp_days: 1, cmp_until: '2026-09-01T03:00:00.000Z', cmp_time: '04:00' });
  assert.equal(leedsV.period_totals.orders, 1);
  // Leeds' September forecast is not this month's.
  assert.equal(leedsV.period_totals.forecast, 20);
  // Provo's month starts at ITS midnight: 06:00 UTC on 1 Sep (MDT); its comparison (August,
  // read with items for the mix points) from 1 Aug 06:00 UTC.
  const provoItems = checkReads(ops, 'items').filter((q) => q.filters.some((f) => f.val === 'P')).map((q) => bound(q, 'gte')).sort();
  assert.equal(provoItems[0], '2026-08-01T06:00:00.000Z');
  assert.ok(provoItems.includes('2026-09-01T06:00:00.000Z'));
});

test('a venue with a time zone nobody recognises is read on UK time, not a crash', async () => {
  const snap = await buildOwnerSnapshot({ ops: fakeOps(leeds()), opsIds: ['L'], meta: { L: { ...LEEDS, tz: 'Mars/Olympus' } }, now: NOW, period: 'week' });
  assert.equal(snap.locations[0].period_totals.net_sales, 70);
  assert.equal(snap.locations[0].tz, 'Mars/Olympus');
});

// ── failing safe ─────────────────────────────────────────────────────────────

test('a read that fails is an error, never a period of zero sales', async () => {
  // The second page of a month's sales.
  seq = 0;
  const rows = many(1500, 'L', '2026-10-02T08:00:00Z');
  const ops = fakeOps(tables({ closed_checks: rows }), { failWhen: (q) => q.table === 'closed_checks' && q.range?.[0] === 1000 });
  await assert.rejects(build(ops, 'month'), /Could not read (closed checks|items sold): canceling statement/);
  await assert.rejects(build(fakeOps(leeds(), { failWhen: (q) => q.table === 'wf_sales_forecast' }), 'week'), /Could not read forecasts/);
  await assert.rejects(build(fakeOps(leeds(), { failWhen: (q) => q.table === 'wf_timesheets' }), 'month'), /Could not read timesheets/);
});

test('a login with no venues gets an empty answer that still names the period', async () => {
  const snap = await buildOwnerSnapshot({ ops: fakeOps(tables({})), opsIds: [], meta: {}, period: 'month' });
  assert.equal(snap.period, 'month');
  assert.deepEqual(snap.locations, []);
  assert.equal(snap.rollup.locations, 0);
  assert.equal(snap.rollup.period_totals.net_sales, 0);
});

test('the group totals add every venue\'s period; live counts are now', async () => {
  seq = 0;
  const t = leeds();
  t.closed_checks.push(...many(2, 'M', '2026-10-01T10:00:00Z'), ...many(1, 'M', '2026-09-01T10:00:00Z'));
  t.order_queue.push({ ref: 'M1', location_id: 'M', status: 'new' });
  const snap = await buildOwnerSnapshot({ ops: fakeOps(t), opsIds: ['M', 'L'], meta: { L: LEEDS, M: { ...LEEDS, name: 'Morley' } }, now: NOW, period: 'month' });
  assert.deepEqual(snap.locations.map((l) => l.name), ['Leeds', 'Morley']);
  assert.equal(snap.rollup.locations, 2);
  assert.equal(snap.rollup.net_sales, 30);               // today, for an older app
  assert.equal(snap.rollup.live_orders, 3);
  assert.deepEqual(snap.rollup.period_totals, {
    net_sales: 60, forecast: 150, orders: 6, tips: 0, labour: 15, cmp_net_sales: 70, forecast_pct: 40, labour_pct: 25, like_net_sales: 60, cmp_locations: 2, vs_cmp_pct: -14,
    gross_sales: 72, vat: 12, cmp_gross_sales: 84, like_gross_sales: 72, avg_check: 10, avg_check_gross: 12, vs_cmp_pct_gross: -14,
  });
});

test('the group comparison leaves out a venue that sold nothing in the comparison span', async () => {
  // 2 Oct 2026: four of five Coffee Boy venues opened this week. All five against the one that
  // traded last week read "+300000%". Leeds and Morley traded last month; Newtown is new.
  seq = 0;
  const t = leeds();
  t.closed_checks.push(...many(2, 'M', '2026-10-01T10:00:00Z'), ...many(1, 'M', '2026-09-01T10:00:00Z'), ...many(50, 'N', '2026-10-02T08:00:00Z'));
  const meta = { L: LEEDS, M: { ...LEEDS, name: 'Morley' }, N: { ...LEEDS, name: 'Newtown' } };
  const snap = await buildOwnerSnapshot({ ops: fakeOps(t), opsIds: ['M', 'L', 'N'], meta, now: NOW, period: 'month' });
  const [newtown] = snap.locations;
  assert.equal(newtown.name, 'Newtown');
  assert.equal(newtown.period_totals.net_sales, 500);
  assert.equal(newtown.period_totals.vs_cmp_pct, null);   // its own card shows no percent
  const g = snap.rollup.period_totals;
  assert.equal(g.net_sales, 560);                          // the headline is every venue
  assert.equal(g.cmp_net_sales, 70);
  assert.equal(g.like_net_sales, 60);                      // Leeds 40 + Morley 20
  assert.equal(g.cmp_locations, 2);
  assert.equal(g.vs_cmp_pct, -14);                         // the same as without Newtown, not +700%
  // 5 Oct 2026: the week to date an older app reads is like for like too. Only Leeds traded
  // last week (70 against 40). It was every venue's week against that 40: +1375%.
  assert.equal(snap.rollup.wtd_net, 590);
  assert.equal(snap.rollup.wtd_last_week, 40);
  assert.equal(snap.rollup.wtd_vs_last_week_pct, 75);
});

// ── the pager and the limiter ────────────────────────────────────────────────

test('pagedEach hands over each page as it arrives and keeps none of it', async () => {
  const rows = Array.from({ length: 2300 }, (_, i) => ({ id: i }));
  const ops = fakeOps({ t: rows });
  const sizes = [];
  const seen = await pagedEach('rows', () => ops.from('t').select('id').order('id'), (page) => sizes.push(page.length));
  assert.equal(seen, 2300);
  assert.deepEqual(sizes, [1000, 1000, 300]);
  assert.deepEqual(ops.log.map((q) => q.range), [[0, 999], [1000, 1999], [2000, 2999]]);
  // Exactly a page full asks once more and hands nothing over for the empty page.
  const exact = fakeOps({ t: rows.slice(0, 1000) });
  const calls = [];
  assert.equal(await pagedEach('rows', () => exact.from('t').select('id').order('id'), (page) => calls.push(page.length)), 1000);
  assert.deepEqual(calls, [1000]);
  assert.equal(exact.log.length, 2);
  await assert.rejects(pagedEach('closed checks', () => fakeOps({}).from('nope').select('id'), () => {}), /Could not read closed checks: relation "nope" does not exist/);
});

test('the limiter never lets more than its cap run at once, and one failure does not jam the queue', async () => {
  const gate = limiter(3);
  let running = 0, peak = 0;
  const job = (ms, fail) => gate(async () => {
    running += 1; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, ms));
    running -= 1;
    if (fail) throw new Error('boom');
    return ms;
  });
  const results = await Promise.allSettled([job(5), job(1, true), job(3), job(2), job(1), job(4), job(1, true), job(2)]);
  assert.equal(peak, 3);
  assert.deepEqual(results.map((r) => r.status === 'fulfilled' ? r.value : r.reason.message), [5, 'boom', 3, 2, 1, 4, 'boom', 2]);
  // A gate hands a lazy query (a thenable, like the PostgREST builder) on to be run.
  let asked = 0;
  const lazy = { then: (ok) => { asked += 1; return Promise.resolve({ data: [1] }).then(ok); } };
  assert.deepEqual(await limiter(1)(() => lazy), { data: [1] });
  assert.equal(asked, 1);
});

// ── 5 Oct 2026: the business day, the fair comparison, the reason word ───────
//
// Peter's decisions on multi site reporting. What every percent compares to: "same day last
// week, then for the week the week before and the month view the month before." The Owner app
// day: "the BUSINESS day, same as Back Office, Daily trading and Xero."

const CB = { name: 'Coffee Boy Leeds', tz: 'Europe/London', currency: 'GBP', dayStart: '06:30' };
const one = (ops, meta, now, period = 'today') => buildOwnerSnapshot({ ops, opsIds: Object.keys(meta), meta, now: new Date(now), period });

test('a day is the venue business day: a sale after midnight belongs to the night before', async () => {
  seq = 0;
  const rows = [
    chk('L', '2026-10-01T23:40:00Z'),              // 00:40 on Friday's clock: still Thursday's business
    chk('L', '2026-10-02T05:40:00Z'),              // 06:40 Friday: Friday
    ...many(2, 'L', '2026-10-02T23:10:00Z'),       // 00:10 Saturday: still Friday
    chk('L', '2026-09-24T23:40:00Z'),              // last week's Thursday night
    chk('L', '2026-08-01T10:00:00Z'),
  ];
  // 01:00 on Saturday 3 Oct on the clock. Friday's day is still running until 06:30.
  const snap = await one(fakeOps(tables({ closed_checks: rows })), { L: CB }, '2026-10-03T00:00:00Z');
  const l = snap.locations[0];
  assert.equal(l.day_start, '06:30');
  assert.equal(l.range.to, '2026-10-02');                    // Today is the day still finishing
  assert.equal(l.today.orders, 3);                           // 06:40, and the two after midnight
  assert.equal(l.wtd.net_sales, 40);                         // Thursday night's sale is in the week too
  const mid = await one(fakeOps(tables({ closed_checks: rows })), { L: { ...CB, dayStart: '00:00' } }, '2026-10-03T00:00:00Z');
  // Midnight to midnight said Saturday, an hour old, with only the two sales since midnight.
  assert.equal(mid.locations[0].range.to, '2026-10-03');
  assert.equal(mid.locations[0].today.orders, 2);
  // No day start handed in reads as 06:00, the Back Office default.
  const dflt = await one(fakeOps(tables({ closed_checks: rows })), { L: { name: 'Leeds', tz: 'Europe/London', currency: 'GBP' } }, '2026-10-03T00:00:00Z');
  assert.equal(dflt.locations[0].day_start, '06:00');
  assert.equal(dflt.locations[0].range.to, '2026-10-02');
});

test('the reads run from day start to day start on the venue clock', async () => {
  const ops = fakeOps(leeds());
  await one(ops, { L: CB }, NOW);
  const [sales] = checkReads(ops, 'sales'), items = checkReads(ops, 'items');
  // Monday of last week 06:30 BST to tomorrow 06:30 BST.
  assert.equal(bound(sales, 'gte'), '2026-09-21T05:30:00.000Z');
  assert.equal(bound(sales, 'lt'), '2026-10-03T05:30:00.000Z');
  // Today's items from its 06:30, and last Friday's (the mix points) from its own 06:30.
  assert.deepEqual(items.map((q) => bound(q, 'gte')).sort(), ['2026-09-25T05:30:00.000Z', '2026-10-02T05:30:00.000Z']);
  // One small read for the first ever sale, the oldest rows of that venue only.
  const [first] = firstSaleReads(ops);
  assert.equal(firstSaleReads(ops).length, 1);
  assert.deepEqual(first.range, [0, 59]);
  assert.deepEqual(first.orders, ['closed_at', 'id']);
  assert.deepEqual(first.filters, [{ op: 'eq', col: 'location_id', val: 'L' }, { op: 'not.is', col: 'voided', val: true }]);
});

test('a day start that is not on a quarter hour still puts every sale on the right day', async () => {
  seq = 0;
  const rows = [chk('L', '2026-10-02T05:09:30Z'), chk('L', '2026-10-02T05:10:00Z'), chk('L', '2026-10-02T05:14:59Z'), chk('L', '2026-09-01T10:00:00Z')];
  // The day starts at 06:10 BST, which is 05:10 UTC.
  const snap = await one(fakeOps(tables({ closed_checks: rows })), { L: { ...CB, dayStart: '06:10' } }, '2026-10-02T11:00:00Z');
  assert.equal(snap.locations[0].today.orders, 2);
});

test('mornings are fair: the comparison stops at the same time of day last week', async () => {
  seq = 0;
  // Monday 5 Oct 2026, 10:00 in Leeds. Last Monday took 3 sales by 10:00 and 20 more after.
  const rows = [
    ...many(4, 'L', '2026-10-05T07:30:00Z'),
    ...many(3, 'L', '2026-09-28T07:30:00Z'), chk('L', '2026-09-28T09:00:00Z'), ...many(19, 'L', '2026-09-28T12:00:00Z'),
    chk('L', '2026-09-01T10:00:00Z'),
  ];
  const now = '2026-10-05T09:00:00Z';
  const today = (await one(fakeOps(tables({ closed_checks: rows })), { L: CB }, now)).locations[0];
  assert.equal(today.range.cmp_time, '10:00');
  assert.equal(today.range.cmp_until, '2026-09-28T09:00:00.000Z');
  // 40 against the 30 taken by 10:00 last Monday: +33%. It was 40 against 230: -83%, every morning.
  // (One stray check on 1 Sep is not an opening: the first day with ten sales or more is.)
  assert.deepEqual(today.compare, { period: 'today', reason: 'ok', pct: 33, net_sales: 40, cmp_net_sales: 30, first_sale_date: '2026-09-28', gross_sales: 48, cmp_gross_sales: 36, pct_gross: 33 });
  assert.equal(today.period_totals.cmp_net_sales, 30);
  assert.equal(today.period_totals.vs_cmp_pct, 33);
  assert.equal(today.today.last_week_sales, 230);             // the whole day, as it always was
  assert.equal(today.today.last_week_sales_by_now, 30);
  // BUG 1: on a Monday, Today and This week are the same day. They now give the same answer,
  // on the venue card and on the group card, and so does the week to date chip an older app shows.
  const snapT = await one(fakeOps(tables({ closed_checks: rows })), { L: CB }, now, 'today');
  const snapW = await one(fakeOps(tables({ closed_checks: rows })), { L: CB }, now, 'week');
  for (const s of [snapT, snapW]) {
    assert.equal(s.locations[0].wtd.vs_last_week_pct, 33);
    assert.equal(s.locations[0].period_totals.vs_cmp_pct, 33);
    assert.equal(s.rollup.wtd_vs_last_week_pct, 33);
    assert.equal(s.rollup.period_totals.vs_cmp_pct, 33);
    assert.equal(s.rollup.compare.pct, 33);
    // BUG 3: the group line's pounds are always the comparison period's.
    assert.equal(s.rollup.period_totals.cmp_net_sales, 30);
    assert.equal(s.rollup.compare.cmp_net_sales, 30);
  }
  // BUG 2: under Today the period totals are sent as well, and they are Today's own.
  assert.equal(snapT.locations[0].compare.period, 'today');
  assert.equal(snapT.locations[0].week_compare.period, 'week');
  assert.deepEqual(snapT.locations[0].week_range, snapW.locations[0].range);
});

test('the cut follows the clock after midnight on a late venue, and a shorter last month is not cut', () => {
  const late = { tz: 'Europe/London', dayStart: '06:30' };
  // 01:15 on Saturday 3 Oct: business day Friday 2 Oct. Last week's cut is 01:15 on Saturday 26 Sep.
  const range = { from: '2026-10-02', to: '2026-10-02', cmpFrom: '2026-09-25', cmpTo: '2026-09-25', days: 1, cmpDays: 1 };
  const cut = cmpCut({ range, today: '2026-10-02', nowMs: Date.parse('2026-10-03T00:15:20Z'), ...late });
  assert.deepEqual(cut, { day: '2026-09-25', untilMs: Date.parse('2026-09-26T00:15:20Z'), time: '01:15' });
  // 31 Oct against a 30 day September: the comparison stopped early, so whole days.
  const month = periodRange('month', '2026-10-31');
  assert.equal(cmpCut({ range: month, today: '2026-10-31', nowMs: Date.parse('2026-10-31T12:00:00Z'), ...late }), null);
  // The clocks went back on 25 Oct 2026: 10:00 on Mon 26 Oct (GMT) against 10:00 on Mon 19 Oct (BST).
  const wk = periodRange('today', '2026-10-26');
  assert.equal(cmpCut({ range: wk, today: '2026-10-26', nowMs: Date.parse('2026-10-26T10:00:00Z'), ...late }).untilMs, Date.parse('2026-10-19T09:00:00Z'));
});

test('the reason word: new, no sales yet, nothing then, ok, and what the group percent covers', async () => {
  seq = 0;
  // Monday 5 Oct 2026, 14:00. Last Monday was 28 Sep.
  const rows = [
    // OLD traded both Mondays.
    ...many(6, 'OLD', '2026-10-05T09:00:00Z'), ...many(5, 'OLD', '2026-09-28T09:00:00Z'), chk('OLD', '2026-09-01T09:00:00Z'),
    // NEW opened on Thursday 1 Oct. A voided test check from 20 Sep is not its first sale.
    chk('NEW', '2026-09-20T09:00:00Z', { voided: true }), ...many(50, 'NEW', '2026-10-01T09:00:00Z'), ...many(40, 'NEW', '2026-10-05T09:00:00Z'),
    // PART opened on Monday 28 Sep at 13:00, so it does have sales last Monday: a full day to compare.
    ...many(2, 'PART', '2026-09-28T12:00:00Z'), ...many(3, 'PART', '2026-10-05T09:00:00Z'),
    // QUIET has traded for weeks, sold last Monday, and nothing yet today.
    ...many(4, 'QUIET', '2026-09-28T09:00:00Z'), chk('QUIET', '2026-09-01T09:00:00Z'),
    // SHUT has traded for weeks but was closed last Monday.
    ...many(2, 'SHUT', '2026-10-05T09:00:00Z'), chk('SHUT', '2026-09-01T09:00:00Z'),
  ];
  const meta = Object.fromEntries(['OLD', 'NEW', 'PART', 'QUIET', 'SHUT'].map((id) => [id, { ...CB, name: id }]));
  const snap = await one(fakeOps(tables({ closed_checks: rows })), meta, '2026-10-05T13:00:00Z');
  const by = Object.fromEntries(snap.locations.map((l) => [l.name, l]));
  assert.deepEqual(by.OLD.compare, { period: 'today', reason: 'ok', pct: 20, net_sales: 60, cmp_net_sales: 50, first_sale_date: '2026-09-01', gross_sales: 72, cmp_gross_sales: 60, pct_gross: 20 });
  assert.deepEqual(by.NEW.compare, { period: 'today', reason: 'new', pct: null, net_sales: 400, cmp_net_sales: 0, first_sale_date: '2026-10-01', gross_sales: 480, cmp_gross_sales: 0, pct_gross: null });
  assert.deepEqual(by.PART.compare, { period: 'today', reason: 'ok', pct: 50, net_sales: 30, cmp_net_sales: 20, first_sale_date: '2026-09-28', gross_sales: 36, cmp_gross_sales: 24, pct_gross: 50 });
  // Never a red -100%: no percent, and the word says why.
  assert.deepEqual(by.QUIET.compare, { period: 'today', reason: 'no_sales_now', pct: null, net_sales: 0, cmp_net_sales: 40, first_sale_date: '2026-09-01', gross_sales: 0, cmp_gross_sales: 48, pct_gross: null });
  assert.equal(by.QUIET.period_totals.vs_cmp_pct, null);
  assert.deepEqual(by.SHUT.compare, { period: 'today', reason: 'no_sales_then', pct: null, net_sales: 20, cmp_net_sales: 0, first_sale_date: '2026-09-01', gross_sales: 24, cmp_gross_sales: 0, pct_gross: null });
  // The group: every venue in the headline; OLD, PART and QUIET in the percent, on both sides.
  assert.deepEqual(snap.rollup.compare, {
    reason: 'ok', pct: -18, net_sales: 510, like_net_sales: 90, cmp_net_sales: 110,
    venues: 5, venues_compared: 3, venues_new: 1, venues_no_sales_then: 1, venues_no_sales_now: 1,
    gross_sales: 612, like_gross_sales: 108, cmp_gross_sales: 132, pct_gross: -18,
  });
  assert.equal(snap.rollup.period_totals.vs_cmp_pct, -18);
  assert.equal(snap.rollup.period_totals.cmp_locations, 3);
  assert.equal(snap.rollup.period_totals.cmp_net_sales, 110);
  assert.equal(snap.rollup.period_totals.net_sales, 510);
  // This week (Monday only so far) says the same. PART opened ON the first day of the span, so it counts.
  const week = await one(fakeOps(tables({ closed_checks: rows })), meta, '2026-10-05T13:00:00Z', 'week');
  assert.deepEqual(week.rollup.compare, snap.rollup.compare);
  // This month: 1 to 5 Oct against 1 to 5 Sep. PART opened on 28 Sep, after that span began: New.
  const month = await one(fakeOps(tables({ closed_checks: rows })), meta, '2026-10-05T13:00:00Z', 'month');
  const m = Object.fromEntries(month.locations.map((l) => [l.name, l.compare.reason]));
  assert.deepEqual(m, { OLD: 'ok', NEW: 'new', PART: 'new', QUIET: 'no_sales_now', SHUT: 'ok' });
});

test('training tickets rung and voided before opening never hide the opening day', async () => {
  // 5 Oct 2026: the first sale read took the oldest 60 checks, voided ones included. Sixty voided
  // training tickets ahead of the opening day left no first day at all: "New" for ever.
  seq = 0;
  const voids = many(60, 'V', '2026-08-30T10:00:00Z', { voided: true, status: 'void' });
  const trading = [...many(40, 'V', '2026-09-01T10:00:00Z'), ...many(30, 'V', '2026-09-28T10:00:00Z'), ...many(33, 'V', '2026-10-05T10:00:00Z')];
  const ops = fakeOps(tables({ closed_checks: [...voids, ...trading] }));
  const snap = await one(ops, { V: LEEDS }, '2026-10-05T16:00:00Z');
  assert.equal(snap.locations[0].first_sale_date, '2026-09-01');
  assert.equal(snap.locations[0].compare.reason, 'ok');
  assert.equal(snap.locations[0].compare.pct, 10);
  // The database is asked to leave the voided ones out, and one read was enough.
  assert.equal(firstSaleReads(ops).length, 1);
  assert.ok(firstSaleReads(ops)[0].filters.some((f) => f.op === 'not.is' && f.col === 'voided' && f.val === true));
});

test('more test sales than one read holds: the next checks are read until a real day shows', async () => {
  // 70 small test sales over two weeks (5 a day, never 10), then the doors open on 28 Sep.
  seq = 0;
  const tests = [];
  for (let i = 0; i < 14; i += 1) tests.push(...many(5, 'T', `${addDays('2026-09-10', i)}T10:00:00Z`, { gross: 1.2 }));
  const ops = fakeOps(tables({ closed_checks: [...tests, ...many(200, 'T', '2026-09-29T10:00:00Z'), ...many(100, 'T', '2026-10-05T10:00:00Z')] }));
  const snap = await one(ops, { T: LEEDS }, '2026-10-05T16:00:00Z');
  assert.equal(snap.locations[0].first_sale_date, '2026-09-29');
  assert.equal(snap.locations[0].compare.reason, 'new');     // not a huge percent against £6 of tests
  assert.equal(firstSaleReads(ops).length, 2);
  // A venue that never has a ten sale day stops at the cap and opens on its first sale.
  seq = 0;
  const quiet = [];
  for (let i = 0; i < 80; i += 1) quiet.push(...many(5, 'Q', `${addDays('2026-06-01', i)}T10:00:00Z`));
  const qOps = fakeOps(tables({ closed_checks: quiet }));
  const q = await one(qOps, { Q: LEEDS }, '2026-10-05T16:00:00Z');
  assert.equal(q.locations[0].first_sale_date, '2026-06-01');
  assert.equal(firstSaleReads(qOps).length, 5);
  // The rule the loop stops on.
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const at = (d, n, extra = {}) => Array.from({ length: n }, () => ({ closed_at: `${d}T10:00:00Z`, ...extra }));
  assert.equal(hasOpeningDay([...at('2026-09-27', 9), ...at('2026-09-28', 10)], day), true);
  assert.equal(hasOpeningDay([...at('2026-09-27', 9), ...at('2026-09-28', 12, { voided: true })], day), false);
  assert.equal(hasOpeningDay([], day), false);
});

test('a few test sales before the doors open are not the opening day', async () => {
  // Huddersfield, live, Monday 5 Oct 2026: three £0 checks on 27 Sep, five worth £8 on Mon 28 Sep,
  // then 247 sales on the 29th. Today read about +22,000% against that £8.
  seq = 0;
  const rows = [
    ...many(3, 'H', '2026-09-27T11:00:00Z', { gross: 0 }), ...many(5, 'H', '2026-09-28T11:00:00Z', { gross: 1.6 }),
    ...many(247, 'H', '2026-09-29T09:00:00Z'), ...many(150, 'H', '2026-10-05T09:00:00Z'),
  ];
  const snap = await one(fakeOps(tables({ closed_checks: rows })), { H: { ...CB, name: 'Huddersfield' } }, '2026-10-05T16:00:00Z');
  const h = snap.locations[0];
  assert.equal(h.first_sale_date, '2026-09-29');
  assert.deepEqual(h.compare, { period: 'today', reason: 'new', pct: null, net_sales: 1500, cmp_net_sales: 6.65, first_sale_date: '2026-09-29', gross_sales: 1800, cmp_gross_sales: 8, pct_gross: null });
  assert.equal(h.period_totals.vs_cmp_pct, null);
  assert.equal(h.wtd.vs_last_week_pct, null);
  assert.equal(snap.rollup.compare.reason, 'new');
  assert.equal(snap.rollup.wtd_vs_last_week_pct, null);
  // The rule on its own.
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const at = (d, n, extra = {}) => Array.from({ length: n }, () => ({ closed_at: `${d}T10:00:00Z`, ...extra }));
  assert.equal(OPENING_MIN_SALES, 10);
  assert.equal(firstTradingDay([...at('2026-09-27', 3), ...at('2026-09-28', 9), ...at('2026-09-29', 10)], day), '2026-09-29');
  // Voided checks do not make a day.
  assert.equal(firstTradingDay([...at('2026-09-28', 12, { voided: true }), ...at('2026-09-29', 10)], day), '2026-09-29');
  // A quiet venue that has never had ten sales in a day opened on its first sale.
  assert.equal(firstTradingDay([...at('2026-09-27', 3), ...at('2026-09-28', 4)], day), '2026-09-27');
  assert.equal(firstTradingDay([...at('2026-09-27', 2, { status: 'voided' })], day), null);
  assert.equal(firstTradingDay([], day), null);
});

test('a venue that opened part way through the comparison span is New even though it sold in it', async () => {
  seq = 0;
  // Friday 9 Oct. This week Mon 5 to Fri 9 against Mon 28 Sep to Fri 2 Oct. N opened Thu 1 Oct.
  const rows = [
    ...many(10, 'N', '2026-10-01T09:00:00Z'), ...many(10, 'N', '2026-10-02T09:00:00Z'), ...many(100, 'N', '2026-10-06T09:00:00Z'),
    ...many(10, 'O', '2026-09-29T09:00:00Z'), ...many(11, 'O', '2026-10-06T09:00:00Z'), ...many(10, 'O', '2026-08-01T09:00:00Z'),
  ];
  const meta = { N: { ...CB, name: 'N' }, O: { ...CB, name: 'O' } };
  const snap = await one(fakeOps(tables({ closed_checks: rows })), meta, '2026-10-09T13:00:00Z', 'week');
  const n = snap.locations.find((l) => l.name === 'N');
  assert.equal(n.compare.reason, 'new');
  assert.equal(n.compare.cmp_net_sales, 200);              // sent, but not a fair week to set against
  assert.equal(n.period_totals.vs_cmp_pct, null);          // it was +400%
  // The group percent is O's alone: +10%, with N's pounds on neither side.
  assert.equal(snap.rollup.compare.pct, 10);
  assert.equal(snap.rollup.compare.cmp_net_sales, 100);
  assert.equal(snap.rollup.period_totals.cmp_net_sales, 100);
  assert.equal(snap.rollup.period_totals.like_net_sales, 110);
  assert.equal(snap.rollup.compare.venues_new, 1);
});

test('pounds and dollars are never one total: one group per currency', async () => {
  seq = 0;
  const rows = [...many(3, 'L', '2026-10-02T09:00:00Z'), ...many(2, 'P', '2026-10-02T16:00:00Z'), chk('L', '2026-09-25T09:00:00Z'), chk('L', '2026-08-01T09:00:00Z')];
  const snap = await one(fakeOps(tables({ closed_checks: rows })), { L: LEEDS, P: PROVO }, '2026-10-02T18:00:00Z');
  assert.equal(snap.rollup.currency, null);
  assert.deepEqual(snap.rollup.currencies, ['GBP', 'USD']);
  assert.deepEqual(snap.rollup.by_currency.map((g) => [g.currency, g.locations, g.net_sales, g.period_totals.net_sales, g.compare.reason]),
    [['GBP', 1, 30, 30, 'ok'], ['USD', 1, 20, 20, 'new']]);
  // The plain fields are what the live app reads: every venue added up, as before.
  assert.equal(snap.rollup.net_sales, 50);
  // One currency: it is named, and the one group is the whole rollup.
  const uk = await one(fakeOps(tables({ closed_checks: rows })), { L: LEEDS }, '2026-10-02T18:00:00Z');
  assert.equal(uk.rollup.currency, 'GBP');
  const { old } = splitRollup(uk.rollup);
  const { currency, compare, week_compare, mix, ...group } = uk.rollup.by_currency[0];
  assert.equal(currency, 'GBP');
  assert.deepEqual(group, old);
  assert.deepEqual(compare, uk.rollup.compare);
  assert.deepEqual(week_compare, uk.rollup.week_compare);
  // 8 Oct 2026: one currency, the sales mix is the one group's. Two currencies: the plain rollup
  // has none (item sales in pounds and dollars are never added), each group carries its own.
  assert.deepEqual(mix, uk.rollup.mix);
  assert.equal(uk.rollup.mix.total, 36);
  assert.equal(snap.rollup.mix, null);
  assert.deepEqual(snap.rollup.by_currency.map((g) => [g.currency, g.mix.total]), [['GBP', 36], ['USD', 24]]);
});

test('the currency and the day start come from the Platform locations row', () => {
  const platform = [
    // The Cabin: a dollar venue with no workforce settings row. It was labelled GBP.
    { id: 'p-cabin', ops_location_id: 'cabin', name: 'The Cabin', timezone: 'America/New_York', currency: 'usd', business_day_start: '06:00' },
    { id: 'p-leeds', ops_location_id: 'leeds', name: 'Coffee Boy Leeds', timezone: 'Europe/London', currency: 'GBP', business_day_start: '06:30' },
    // A legacy row whose id is the ops id.
    { id: 'legacy', ops_location_id: null, name: 'Huddersfield', timezone: 'Europe/London', currency: null, business_day_start: null },
    // Somebody else's row that happens to come back: ignored.
    { id: 'other', ops_location_id: 'not-asked-for', name: 'Other', timezone: 'Asia/Tokyo', currency: 'JPY', business_day_start: '04:00' },
  ];
  const settings = [{ location_id: 'legacy', currency: 'EUR' }, { location_id: 'leeds', currency: 'GBP' }, { location_id: 'orphan', currency: 'USD' }];
  const meta = venueMeta(['cabin', 'leeds', 'legacy', 'orphan', 'nothing'], platform, settings);
  assert.deepEqual(meta.cabin, { name: 'The Cabin', tz: 'America/New_York', currency: 'USD', dayStart: '06:00', found: true });
  assert.deepEqual(meta.leeds, { name: 'Coffee Boy Leeds', tz: 'Europe/London', currency: 'GBP', dayStart: '06:30', found: true });
  // No currency on the Platform row: the workforce one. No day start: 06:00, as Back Office.
  assert.deepEqual(meta.legacy, { name: 'Huddersfield', tz: 'Europe/London', currency: 'EUR', dayStart: '06:00', found: true });
  // No Platform row at all: London, 06:00, and the workforce currency when there is one.
  assert.deepEqual(meta.orphan, { name: 'Location', tz: 'Europe/London', currency: 'USD', dayStart: '06:00', found: false });
  assert.deepEqual(meta.nothing, { name: 'Location', tz: 'Europe/London', currency: 'GBP', dayStart: '06:00', found: false });
  assert.deepEqual(Object.keys(meta).sort(), ['cabin', 'leeds', 'legacy', 'nothing', 'orphan']);
});

test('top items by pounds never add the extras twice: the line price already holds them', async () => {
  seq = 0;
  const latte = { name: 'Latte', qty: 2, price: 4.4, cat: 'c1', mods: [{ name: 'Caramel Syrup', price: 0.7 }, { name: 'Oat Milk', price: 0.5 }, { name: 'Decaf', price: 0 }] };
  const rows = [chk('L', '2026-10-02T09:00:00Z', { items: [latte, { name: 'Brownie', qty: 1, price: 3 }] })];
  const snap = await one(fakeOps(tables({ closed_checks: rows })), { L: LEEDS }, '2026-10-02T11:00:00Z');
  // 4.40 x 2 = 8.80, the same as the check's subtotal. Adding the mods made it 11.20.
  assert.deepEqual(snap.locations[0].top_items, [{ name: 'Latte', qty: 2, rev: 8.8 }, { name: 'Brownie', qty: 1, rev: 3 }]);
  assert.deepEqual(snap.locations[0].period_top_items, snap.locations[0].top_items);
});

// ── 8 Oct 2026: the sales mix ────────────────────────────────────────────────
//
// Peter: "the ability to report on bigger categories like say what is Food/drink/other split".
// Each venue's items are rolled up by sales group (_shared/salesMix.js) over the venue's OWN
// menu categories plus its Xero mapping: the one resolver the Back Office report and the Xero
// invoice build too (D2). The money is till price times qty (D3). A line whose category has no
// group is "Other sales", never an error (D6). The comparison span is read with items and cut at
// the same time of day as the percent beside it.

function mixTables() {
  seq = 0;
  const line = (name, cat, qty, price, extra = {}) => ({ name, itemId: `m-${name.toLowerCase()}`, cat, qty, price, ...extra });
  return tables({
    closed_checks: [
      // Friday 2 Oct (today; it is 12:00). Lattes sit under Coffee, a child of Hot drinks (Drinks).
      chk('L', '2026-10-02T08:00:00Z', { gross: 7, items: [line('Latte', 'cat-coffee_L', 2, 3.5)] }),
      chk('L', '2026-10-02T08:30:00Z', { gross: 6, items: [line('Bagel', 'cat-food_L', 1, 6)] }),
      // A gift wrap under Misc: no accounting group, but Xero step 3 puts Misc in 'retail'.
      chk('L', '2026-10-02T09:00:00Z', { gross: 3, items: [line('Wrap', 'cat-misc_L', 1, 3)] }),
      // A loose item with no category at all: Other sales, not resolved.
      chk('L', '2026-10-02T09:30:00Z', { gross: 4, items: [line('Loose', null, 1, 4)] }),
      // A voided check, and a voided line on a live check: neither counts.
      chk('L', '2026-10-02T10:00:00Z', { gross: 50, voided: true, status: 'void', items: [line('Bagel', 'cat-food_L', 5, 10)] }),
      chk('L', '2026-10-02T10:30:00Z', { gross: 0, items: [line('Bagel', 'cat-food_L', 1, 6, { voided: true })] }),
      // Last Friday (the comparison): before 12:00 a latte and two bagels; after 12:00 ten bagels the cut leaves out.
      chk('L', '2026-09-25T08:00:00Z', { gross: 3.5, items: [line('Latte', 'cat-coffee_L', 1, 3.5)] }),
      chk('L', '2026-09-25T09:00:00Z', { gross: 12, items: [line('Bagel', 'cat-food_L', 2, 6)] }),
      chk('L', '2026-09-25T14:00:00Z', { gross: 60, items: [line('Bagel', 'cat-food_L', 10, 6)] }),
      // Long ago: the venue is not new.
      chk('L', '2026-08-01T10:00:00Z'),
    ],
    menu_categories: [
      { id: 'cat-hot_L', location_id: 'L', parent_id: null, label: 'Hot drinks', accounting_group: 'Drinks', master_id: 'cat-hot' },
      { id: 'cat-coffee_L', location_id: 'L', parent_id: 'cat-hot_L', label: 'Coffee', accounting_group: '', master_id: 'cat-coffee' },
      { id: 'cat-food_L', location_id: 'L', parent_id: null, label: 'Food', accounting_group: 'Food', master_id: 'cat-food' },
      { id: 'cat-misc_L', location_id: 'L', parent_id: null, label: 'Misc', accounting_group: '', master_id: 'cat-misc' },
      // Another venue's row is never read into Leeds' resolver.
      { id: 'cat-food_M', location_id: 'M', parent_id: null, label: 'Food', accounting_group: 'Kitchen', master_id: 'cat-food' },
    ],
    xero_config: [
      { location_id: 'L', mapping: { groups: { retail: { name: 'Retail shelf', account: '220' } }, categoryGroups: { 'cat-misc_L': 'retail' } } },
    ],
  });
}
const mixOf = (ops, period = 'today', extra = {}) => buildOwnerSnapshot({ ops, opsIds: ['L'], meta: { L: LEEDS }, now: NOW, period, ...extra });

test('the sales mix: item sales by group, shares that add to 100, the comparison cut at the same time of day', async () => {
  const snap = await mixOf(fakeOps(mixTables()));
  const mix = snap.locations[0].mix;
  assert.equal(mix.basis, 'item_sales');
  // 7 + 6 + 3 + 4: the voided check and the voided line add nothing; the check with only a voided line is still a check.
  assert.deepEqual([mix.total, mix.cmp_total, mix.qty, mix.lines, mix.checks, mix.items, mix.unresolved, mix.unresolved_share], [20, 15.5, 5, 4, 5, 4, 4, 20]);
  // Money desc, "Other sales" last whatever its size. Coffee resolves through its parent; Misc
  // through Xero step 3 (named there); the loose line is Other sales and counts as unresolved.
  // The comparison is last Friday by 12:00 (3.50 of drinks, 12 of food; the 60 after noon is cut).
  assert.deepEqual(mix.groups.map((g) => [g.key, g.name, g.tone, g.money, g.share, g.cmp_money, g.cmp_share, g.pts]), [
    ['drinks', 'Drinks', 'blu', 7, 35, 3.5, 23, 12],
    ['food', 'Food', 'acc', 6, 30, 12, 77, -47],
    ['retail', 'Retail shelf', 'orn', 3, 15, 0, 0, 15],
    ['other', 'Other sales', 't3', 4, 20, 0, 0, 20],
  ]);
  assert.equal(mix.groups.reduce((s, g) => s + g.share, 0), 100);
  assert.equal(mix.groups.reduce((s, g) => s + g.cmp_share, 0), 100);
  assert.deepEqual(mix.groups.map((g) => g.categories), [
    [{ id: 'cat-coffee_L', label: 'Coffee', money: 7, qty: 2, share: 100 }],
    [{ id: 'cat-food_L', label: 'Food', money: 6, qty: 1, share: 100 }],
    [{ id: 'cat-misc_L', label: 'Misc', money: 3, qty: 1, share: 100 }],
    [{ id: null, label: 'No category', money: 4, qty: 1, share: 100 }],
  ]);
  assert.deepEqual(mix.groups.map((g) => [g.qty, g.items, g.avg_price, g.unresolved]), [[2, 1, 3.5, 0], [1, 1, 6, 0], [1, 1, 3, 0], [1, 1, 4, 4]]);
  // One currency: the rollup's mix is the venue's, added per group, with the categories left out.
  assert.deepEqual(snap.rollup.mix.groups.map((g) => [g.key, g.name, g.money, g.share, g.pts]), mix.groups.map((g) => [g.key, g.name, g.money, g.share, g.pts]));
  assert.deepEqual(snap.rollup.mix.groups.map((g) => g.categories), [[], [], [], []]);
  assert.deepEqual(snap.rollup.by_currency[0].mix, snap.rollup.mix);
  // This week compares with the same rows (last Monday to Friday by 12:00); this month with 1 and
  // 2 Sep, where nothing sold: the comparison was read, so cmp_total is 0 and there are no points.
  const week = (await mixOf(fakeOps(mixTables()), 'week')).locations[0].mix;
  assert.deepEqual([week.total, week.cmp_total, week.groups[0].pts], [20, 15.5, 12]);
  const month = (await mixOf(fakeOps(mixTables()), 'month')).locations[0].mix;
  assert.equal(month.cmp_total, 0);
  assert.ok(month.groups.every((g) => g.pts === null && g.cmp_share === 0));
});

test('no groups set anywhere: every line is Other sales with the whole share, never an error', async () => {
  // leeds() has no menu categories and no xero_config row at all.
  const snap = await build(fakeOps(leeds()), 'today');
  const mix = snap.locations[0].mix;
  assert.equal(mix.total, 36);                             // 3 x (2 x 3.50 + 5), what the till rang
  assert.equal(mix.unresolved_share, 100);
  // Last Friday was all Other sales too: the comparison exists and nothing moved, so 0 points, not none.
  assert.deepEqual(mix.groups.map((g) => [g.key, g.name, g.share, g.cmp_share, g.pts]), [['other', 'Other sales', 100, 100, 0]]);
  assert.deepEqual(mix.groups[0].categories, [{ id: null, label: 'No category', money: 36, qty: 9, share: 100 }]);
  assert.equal(snap.rollup.mix.unresolved_share, 100);
});

test('a venue with no xero_config row resolves from its categories alone; a failed read of either table is an error', async () => {
  const t = mixTables();
  t.xero_config = [];
  const snap = await mixOf(fakeOps(t));
  // Without Xero step 3, Misc has no group: the wrap joins the loose line in Other sales.
  assert.deepEqual(snap.locations[0].mix.groups.map((g) => [g.key, g.money]), [['drinks', 7], ['food', 6], ['other', 7]]);
  assert.equal(snap.locations[0].mix.unresolved, 7);
  await assert.rejects(mixOf(fakeOps(mixTables(), { failWhen: (q) => q.table === 'xero_config' })), /Could not read sales groups: canceling statement/);
  await assert.rejects(mixOf(fakeOps(mixTables(), { failWhen: (q) => q.table === 'menu_categories' })), /Could not read menu categories: canceling statement/);
  // The two reads happen once each, for every venue at once, through the queue.
  const ops = fakeOps(mixTables());
  await mixOf(ops, 'today', { opsIds: ['L', 'M'], meta: { L: LEEDS, M: { ...LEEDS, name: 'Morley' } } });
  const cats = ops.log.filter((q) => q.table === 'menu_categories'), cfg = ops.log.filter((q) => q.table === 'xero_config');
  assert.equal(cats.length, 1);
  assert.equal(cats[0].select, 'id, location_id, parent_id, label, accounting_group, master_id');
  assert.deepEqual(cats[0].filters, [{ op: 'in', col: 'location_id', val: ['L', 'M'] }]);
  assert.equal(cfg.length, 1);
  assert.equal(cfg[0].select, 'location_id, mapping');
  assert.deepEqual(cfg[0].filters, [{ op: 'in', col: 'location_id', val: ['L', 'M'] }]);
  assert.ok(ops.state.peak <= MAX_READS);
});

test('the comparison items are read for every period in MIX_CMP_PERIODS', async () => {
  // The coordinator may take 'month' out after a live timing; a period left out sends
  // cmp_total null and no points (mixView with no comparison, src/lib/salesMix.test.js).
  assert.deepEqual(MIX_CMP_PERIODS, ['today', 'week', 'month']);
  for (const period of MIX_CMP_PERIODS) {
    const ops = fakeOps(mixTables());
    const snap = await mixOf(ops, period);
    assert.notEqual(snap.locations[0].mix.cmp_total, null, period);
    assert.ok(checkReads(ops, 'items').length >= 2, `${period}: the period and its comparison`);
  }
});

// ── the detail call ──────────────────────────────────────────────────────────

const mod = (name, price) => ({ name, price });
function detailTables() {
  seq = 0;
  const latte = (qty, mods = []) => ({ name: 'Latte', qty, price: 4, cat: 'cat-hot_L', mods });
  const bagel = (qty) => ({ name: 'Bagel', qty, price: 6, cat: 'cat-food_L' });
  const manager = { id: 'm1', name: 'Bryony', role: 'Manager' };
  return tables({
    closed_checks: [
      // Friday 2 Oct (today). 08:10: card, takeaway, a latte with a syrup. £5.40.
      chk('L', '2026-10-02T07:10:00Z', { gross: 5.4, order_type: 'takeaway', items: [latte(1, [mod('Caramel Syrup', 0.7), mod('Oat Milk', 0.7)])] }),
      // 08:40: cash, dine in, two bagels. £12.
      chk('L', '2026-10-02T07:40:00Z', { gross: 12, order_type: 'dine-in', items: [bagel(2)], tenders: [{ method: 'cash', amount: 12, tip: 0 }], method: 'cash' }),
      // 11:20: kiosk, half gift card half card, with a 10% staff discount of £1.20 on £12 of goods.
      chk('L', '2026-10-02T10:20:00Z', {
        gross: 10.8, subtotal: 12, order_type: 'takeaway', source: 'kiosk', items: [latte(3)],
        discounts: [{ label: 'Staff 10%', amount: 1.2, manager }],
        tenders: [{ method: 'gift_card', amount: 5.4, tip: 0 }, { method: 'card', amount: 5.4, tip: 0, processor: 'adyen' }],
      }),
      // 11:30: drive thru sent to the card reader (a till sale, not its own channel), part paid by a loyalty reward.
      chk('L', '2026-10-02T10:30:00Z', {
        gross: 6, subtotal: 10, order_type: 'drive-thru', source: 'pos_send_to_terminal', items: [latte(1), bagel(1)],
        tenders: [{ method: 'loyalty', amount: 4, tip: 0 }, { method: 'card', amount: 6, tip: 0, processor: 'adyen' }],
      }),
      // A void tombstone: total 0, its lines say what it was worth.
      chk('L', '2026-10-02T09:00:00Z', { gross: 0, voided: true, status: 'voided', items: [{ name: 'Latte', qty: 2, price: 4, voided: true, status: 'voided' }] }),
      // A 100% comp: an order at £0, and its phantom cash tender is not takings.
      chk('L', '2026-10-02T09:30:00Z', { gross: 6, subtotal: 6, order_type: 'dine-in', items: [bagel(1)], discounts: [{ label: 'Manager comp', amount: 6, manager: 'Lucy' }], tenders: [{ method: 'cash', amount: 6, tip: 0 }], method: 'cash' }),
      // Earlier this week: Tuesday, with a refund made TODAY, and one that failed.
      chk('L', '2026-09-29T08:00:00Z', {
        gross: 24, order_type: 'dine-in', items: [bagel(4)],
        refunds: [
          { id: 'r1', amount: 6, reason: 'Wrong item served', manager: 'Bryony', timestamp: Date.parse('2026-10-02T08:00:00Z'), tenderMethod: 'cash', cardStatus: 'none', taxAmount: 1 },
          { id: 'r2', amount: 6, reason: 'Card declined', manager: 'Bryony', timestamp: Date.parse('2026-10-02T08:05:00Z'), tenderMethod: 'card', failed: true },
        ],
      }),
      // An old check whose refund was made last week: not this period's.
      chk('L', '2026-08-10T08:00:00Z', { refunds: [{ id: 'r3', amount: 12, reason: 'Old', manager: 'Bryony', timestamp: Date.parse('2026-09-24T08:00:00Z'), tenderMethod: 'cash', cardStatus: 'none' }] }),
      // Last Friday: 08:30 (before now) and 15:00 (after now).
      ...many(2, 'L', '2026-09-25T07:30:00Z'), ...many(3, 'L', '2026-09-25T14:00:00Z'),
      // Last Tuesday.
      chk('L', '2026-09-22T08:00:00Z'),
    ],
    menu_categories: [
      { id: 'cat-hot_L', location_id: 'L', parent_id: null, label: 'Hot drinks', accounting_group: 'Drinks', master_id: null },
      { id: 'cat-food_L', location_id: 'L', parent_id: null, label: 'Food', accounting_group: 'Food', master_id: null },
      { id: 'cat-x', location_id: 'ELSEWHERE', label: 'Not ours' },
    ],
    wf_venue_settings: [{ location_id: 'L', labour_target_pct: '0.2800' }],
  });
}
const NOON = '2026-10-02T11:00:00Z';   // 12:00 Friday in Leeds
const detailOf = (ops, extra = {}) => buildOwnerDetail({ ops, opsIds: ['L'], meta: { L: CB }, target: 'L', now: new Date(NOON), period: 'today', ...extra });

test('detail, one venue, Today: the seven reports', async () => {
  const ops = fakeOps(detailTables());
  const { period, detail: d } = await detailOf(ops);
  assert.equal(period, 'today');
  assert.deepEqual(d.scope, {
    kind: 'venue', currency: 'GBP', other_currencies: [],
    locations: [{
      ops_location_id: 'L', name: 'Coffee Boy Leeds',
      range: { from: '2026-10-02', to: '2026-10-02', cmp_from: '2026-09-25', cmp_to: '2026-09-25', days: 1, cmp_days: 1, cmp_until: '2026-09-25T11:00:00.000Z', cmp_time: '12:00' },
      // 8 Oct 2026: today's refund (5.00 of net sales) comes off net sales and the comparison.
      compare: { period: 'today', reason: 'ok', pct: 19, net_sales: 23.9, cmp_net_sales: 20, first_sale_date: '2026-08-10', gross_sales: 28.2, cmp_gross_sales: 24, pct_gross: 17 },
    }],
  });
  assert.deepEqual(d.range, d.scope.locations[0].range);
  assert.deepEqual(d.compare, d.scope.locations[0].compare);
  // Gross 5.40 + 12 + 10.80 + 6 = 34.20; five orders (the comp is one, at £0); the void is none.
  // 8 Oct 2026: the refund made today (6.00 with 1.00 of VAT) comes off today's sales and VAT, as
  // Daily trading and Xero take it; the sales with no VAT recorded are counted and named (none here).
  assert.deepEqual(d.totals, { net_sales: 23.9, vat: 4.3, gross_sales: 28.2, orders: 5, tips: 0, avg_check: 4.78, avg_check_gross: 5.64, refunds: 6, refund_vat: 1, vat_missing: 0, vat_missing_refs: [] });
  // 1. By hour, on the venue's clock, with last Friday's whole day beside it (not cut at now).
  // 8 Oct 2026: the refund made at 09:00 (5.00 of net sales) comes off that hour, as its sale added at its own.
  assert.deepEqual(d.hours, [
    { hour: 8, net: 14.5, orders: 2, cmp_net: 20, gross: 17.4, cmp_gross: 24 },
    { hour: 9, net: -5, orders: 0, cmp_net: 0, gross: -6, cmp_gross: 0 },
    { hour: 10, net: 0, orders: 1, cmp_net: 0, gross: 0, cmp_gross: 0 },
    { hour: 11, net: 14.4, orders: 2, cmp_net: 0, gross: 16.8, cmp_gross: 0 },
    { hour: 12, net: 0, orders: 0, cmp_net: 0, gross: 0, cmp_gross: 0 }, { hour: 13, net: 0, orders: 0, cmp_net: 0, gross: 0, cmp_gross: 0 }, { hour: 14, net: 0, orders: 0, cmp_net: 0, gross: 0, cmp_gross: 0 },
    { hour: 15, net: 0, orders: 0, cmp_net: 30, gross: 0, cmp_gross: 36 },
  ]);
  // 16 Oct 2026, the Net / Gross switch: the hours add up to the totals both ways.
  assert.equal(r2sum(d.hours.map((h) => h.gross)), d.totals.gross_sales);
  assert.equal(r2sum(d.hours.map((h) => h.net)), d.totals.net_sales);
  // 2. Monday to Sunday against last week. Saturday and Sunday have not happened: null, not £0.
  assert.deepEqual(d.week.map((w) => [w.dow, w.date, w.net, w.last_date, w.last_net]), [
    ['Mon', '2026-09-28', 0, '2026-09-21', 0], ['Tue', '2026-09-29', 20, '2026-09-22', 10], ['Wed', '2026-09-30', 0, '2026-09-23', 0],
    // last Thursday: the 12.00 refund made that day (10.00 of net sales) comes off it, as a sale would add (8 Oct 2026)
    ['Thu', '2026-10-01', 0, '2026-09-24', -10], ['Fri', '2026-10-02', 23.9, '2026-09-25', 50], ['Sat', '2026-10-03', null, '2026-09-26', 0], ['Sun', '2026-10-04', null, '2026-09-27', 0],
  ]);
  // 3. Payment mix: the money kinds add up to gross sales; the loyalty reward is listed apart.
  assert.deepEqual(d.payments, [
    { kind: 'card', amount: 16.8, checks: 3, money: true },
    { kind: 'cash', amount: 12, checks: 1, money: true },
    { kind: 'gift_card', amount: 5.4, checks: 1, money: true },
    { kind: 'loyalty', amount: 4, checks: 1, money: false },
  ]);
  // The money kinds are what the tenders TOOK; the refund went back after, so they add up to gross sales plus refunds (8 Oct 2026).
  assert.equal(r2sum(d.payments.filter((p) => p.money).map((p) => p.amount)), r2sum([d.totals.gross_sales, d.totals.refunds]));
  // 4. Order types and channels. The reader's payment stamp is a till sale.
  assert.deepEqual(d.order_types, [{ type: 'takeaway', net: 13.5, orders: 2, gross: 16.2 }, { type: 'dine-in', net: 10, orders: 2, gross: 12 }, { type: 'drive-thru', net: 5.4, orders: 1, gross: 6 }]);
  assert.deepEqual(d.channels, [{ channel: 'pos', net: 19.9, orders: 4, gross: 23.4 }, { channel: 'kiosk', net: 9, orders: 1, gross: 10.8 }]);
  // 5. Discounts, voids and refunds.
  assert.deepEqual(d.exceptions.discounts, {
    count: 2, amount: 7.2,
    reasons: [{ reason: 'Manager comp', count: 1, amount: 6 }, { reason: 'Staff 10%', count: 1, amount: 1.2 }],
    approved_by: [{ name: 'Lucy', count: 1, amount: 6 }, { name: 'Bryony', count: 1, amount: 1.2 }],
  });
  // The database keeps no reason for a void: null, never a made up one.
  assert.deepEqual(d.exceptions.voids, { count: 1, amount: 8, reasons: null, approved_by: null });
  // The refund made today on Tuesday's check counts today. The failed one and last week's do not.
  assert.deepEqual(d.exceptions.refunds, { count: 1, amount: 6, reasons: [{ reason: 'Wrong item served', count: 1, amount: 6 }], approved_by: [{ name: 'Bryony', count: 1, amount: 6 }] });
  // 6. Top items, by quantity and by pounds (the line price, extras never added twice), with their categories.
  assert.deepEqual(d.items.by_qty, [{ name: 'Latte', qty: 5, rev: 20, category: 'Hot drinks' }, { name: 'Bagel', qty: 4, rev: 24, category: 'Food' }]);
  assert.deepEqual(d.items.by_rev, [{ name: 'Bagel', qty: 4, rev: 24, category: 'Food' }, { name: 'Latte', qty: 5, rev: 20, category: 'Hot drinks' }]);
  assert.deepEqual(d.items.categories, [{ name: 'Food', qty: 4, rev: 24 }, { name: 'Hot drinks', qty: 5, rev: 20 }]);
  // 7. No timesheets: hidden.
  assert.equal(d.labour, null);
});
const r2sum = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

test('detail reads the period with the heavy columns once, the comparison span with items for the mix, and every other day with the sales columns', async () => {
  const ops = fakeOps(detailTables());
  await detailOf(ops);
  const reads = ops.log.filter((q) => q.table === 'closed_checks' && !isFirstSaleRead(q) && !isGiftRead(q));
  const refunds = reads.filter((q) => q.filters.some((f) => f.op === 'neq'));
  const heavy = reads.filter((q) => q.select.includes('items') && !refunds.includes(q));
  const light = reads.filter((q) => !q.select.includes('items') && !refunds.includes(q));
  // Today, 06:30 to 06:30, with every detail column; and last Friday (the comparison) with the
  // sales columns and items, for the Sales mix points (8 Oct 2026).
  assert.deepEqual(heavy.map((q) => [bound(q, 'gte'), bound(q, 'lt'), q.select]).sort(), [
    ['2026-09-25T05:30:00.000Z', '2026-09-26T05:30:00.000Z', `${SALES_CHECK_COLS}, items`],
    ['2026-10-02T05:30:00.000Z', '2026-10-03T05:30:00.000Z', `${SALES_CHECK_COLS}, order_type, refunds, items`],
  ]);
  // Monday of last week up to today's start, less the comparison day: never a day twice.
  assert.deepEqual(light.map((q) => [bound(q, 'gte'), bound(q, 'lt')]).sort(), [
    ['2026-09-21T05:30:00.000Z', '2026-09-25T05:30:00.000Z'],
    ['2026-09-26T05:30:00.000Z', '2026-10-02T05:30:00.000Z'],
  ]);
  // Older checks only where they carry a refund, and only before the period (its own days bring theirs).
  assert.equal(refunds.length, 1);
  assert.equal(bound(refunds[0], 'lt'), '2026-10-02T05:30:00.000Z');
  assert.deepEqual(refunds[0].filters.find((f) => f.op === 'neq'), { op: 'neq', col: 'refunds', val: '[]' });
  for (const q of reads) {
    assert.deepEqual(q.filters.find((f) => f.col === 'location_id'), { op: 'eq', col: 'location_id', val: 'L' });
    assert.deepEqual(q.orders, ['closed_at', 'id']);
  }
  // Nothing about orders or tables: the detail is not the snapshot.
  assert.ok(!ops.log.some((q) => q.table === 'order_queue' || q.table === 'active_sessions'));
});

test('detail, This week: every day of the week, hours added up, labour against the target', async () => {
  const t = detailTables();
  t.wf_timesheets = [
    { id: 't1', location_id: 'L', clock_in: '2026-10-02T05:00:00Z', clock_out: '2026-10-02T13:00:00Z', pay_amount: 6, actual_hours: 8, status: 'approved' },
    { id: 't2', location_id: 'L', clock_in: '2026-09-29T06:00:00Z', clock_out: '2026-09-29T10:00:00Z', pay_amount: 4.5, actual_hours: 4, status: 'paid' },
    { id: 't3', location_id: 'L', clock_in: '2026-10-01T06:00:00Z', clock_out: null, pay_amount: 99, actual_hours: 0, status: 'pending' },
    // Sunday's close: last week's.
    { id: 't4', location_id: 'L', clock_in: '2026-09-27T12:00:00Z', clock_out: '2026-09-27T18:00:00Z', pay_amount: 50, actual_hours: 6, status: 'approved' },
  ];
  const { detail: d } = await detailOf(fakeOps(t), { period: 'week' });
  assert.equal(d.range.from, '2026-09-28');
  assert.equal(d.totals.net_sales, 43.9);                     // Tuesday's 20 and today's 28.90, less today's refund of 5.00 net (8 Oct 2026)
  // Last week Monday to Friday by 12:00: Tuesday's 10 and the two before noon on Friday, less the
  // 12.00 refund made last Thursday (10.00 of net sales): a refund comes off the week it was made in (8 Oct 2026).
  assert.deepEqual(d.compare, { period: 'week', reason: 'ok', pct: 119, net_sales: 43.9, cmp_net_sales: 20, first_sale_date: '2026-08-10', gross_sales: 52.2, cmp_gross_sales: 24, pct_gross: 118 });
  // 09:00 is Tuesday's sale this week less Friday's 09:00 refund, and last Tuesday's sale less last Thursday's 09:00 refund beside it.
  assert.deepEqual(d.hours.find((h) => h.hour === 9), { hour: 9, net: 15, orders: 1, cmp_net: 0, gross: 18, cmp_gross: 0 });
  // The refund made on Friday on Tuesday's check is counted once, though Tuesday is in the period too.
  assert.equal(d.exceptions.refunds.count, 1);
  assert.equal(d.items.by_qty[0].name, 'Bagel');
  // The opener who clocked in at 06:00 for a 06:30 day is on that day (the middle of the shift).
  assert.deepEqual(d.labour, { cost: 10.5, hours: 12, shifts: 2, net_sales: 43.9, pct: 23.92, target_pct: 28 });
});

test('detail for the group: one currency added up, each venue on its own day, never a venue that is not yours', async () => {
  seq = 0;
  const rows = [
    ...many(3, 'L', '2026-10-02T09:00:00Z', { order_type: 'takeaway' }), ...many(2, 'L', '2026-09-25T09:00:00Z'), chk('L', '2026-08-01T09:00:00Z'),
    ...many(4, 'M', '2026-10-02T09:30:00Z', { order_type: 'dine-in' }),
    ...many(5, 'P', '2026-10-02T16:00:00Z'),
    ...many(9, 'ELSEWHERE', '2026-10-02T09:00:00Z'),
  ];
  const meta = { L: CB, M: { ...CB, name: 'Morley' }, P: PROVO };
  const call = (extra) => buildOwnerDetail({ ops: fakeOps(tables({ closed_checks: rows, wf_venue_settings: [{ location_id: 'L', labour_target_pct: 0.3 }] })), opsIds: ['L', 'M', 'P'], meta, now: new Date('2026-10-02T18:00:00Z'), period: 'today', ...extra });
  const { detail: g } = await call({ target: 'group' });
  // Pounds: the currency most venues use. Dollars are named, never added in.
  assert.equal(g.scope.kind, 'group');
  assert.equal(g.scope.currency, 'GBP');
  assert.deepEqual(g.scope.other_currencies, ['USD']);
  assert.deepEqual(g.scope.locations.map((l) => [l.name, l.compare.reason]), [['Coffee Boy Leeds', 'ok'], ['Morley', 'new']]);
  assert.equal(g.totals.orders, 7);
  assert.equal(g.totals.net_sales, 70);
  // Like for like: Leeds 30 against 20. Morley is new.
  assert.deepEqual(g.compare, { period: 'today', reason: 'ok', pct: 50, net_sales: 70, like_net_sales: 30, cmp_net_sales: 20, venues: 2, venues_compared: 1, venues_new: 1, venues_no_sales_then: 0, venues_no_sales_now: 0, gross_sales: 84, like_gross_sales: 36, cmp_gross_sales: 24, pct_gross: 50 });
  assert.deepEqual(g.order_types, [{ type: 'dine-in', net: 40, orders: 4, gross: 48 }, { type: 'takeaway', net: 30, orders: 3, gross: 36 }]);
  assert.deepEqual(g.hours, [{ hour: 10, net: 70, orders: 7, cmp_net: 20, gross: 84, cmp_gross: 24 }]);
  // The dollar group on its own.
  const { detail: usd } = await call({ target: 'group', currency: 'usd' });
  assert.equal(usd.scope.currency, 'USD');
  assert.deepEqual(usd.scope.other_currencies, ['GBP']);
  assert.equal(usd.totals.orders, 5);
  assert.equal(usd.range.to, '2026-10-02');
  // A venue this login cannot see: nothing at all (index.ts answers 403).
  assert.equal(await call({ target: 'ELSEWHERE' }), null);
  assert.equal(detailScope({ target: 'group', opsIds: [], meta: {} }), null);
});

test('detail: the sales mix for one venue with its top categories, and for the group with each venue\'s copies merged', async () => {
  // Today at Leeds (detailTables): lattes under Hot drinks (Drinks), bagels under Food. Last
  // Friday's two sales before noon carry no category (Other sales); the three after noon are cut.
  const { detail: d } = await detailOf(fakeOps(detailTables()));
  assert.deepEqual([d.mix.basis, d.mix.total, d.mix.cmp_total, d.mix.checks, d.mix.unresolved_share], ['item_sales', 44, 24, 5, 0]);
  assert.deepEqual(d.mix.groups.map((g) => [g.key, g.name, g.tone, g.money, g.share, g.cmp_share, g.pts]), [
    ['food', 'Food', 'acc', 24, 55, 0, 55],
    ['drinks', 'Drinks', 'blu', 20, 45, 0, 45],
    // Sold then, not now: it stays in the list at nothing, so the points add up.
    ['other', 'Other sales', 't3', 0, 0, 100, -100],
  ]);
  assert.deepEqual(d.mix.groups[0].categories, [{ id: 'cat-food_L', label: 'Food', money: 24, qty: 4, share: 100 }]);
  assert.deepEqual(d.mix.groups[1].categories, [{ id: 'cat-hot_L', label: 'Hot drinks', money: 20, qty: 5, share: 100 }]);
  assert.deepEqual(d.mix.groups[2].categories, []);
  // Till prices: the 1.20 staff discount, the 6.00 comp and the 4.00 loyalty reward (2.60 of VAT in) are not taken off (D3).
  // 11 Oct 2026 (v5.11.48): refunds made in the period come off gross_sales on the day they were made;
  // the mix is item sales BEFORE refunds, so they go back on here (d.totals.refunds, as the payments tie above).
  assert.equal(d.mix.total, r2sum([d.totals.gross_sales, d.totals.refunds, 1.2, 6, 2.6]));

  // The group: each venue's own copy of one category (cat-food_L, cat-food_M, one master) is ONE
  // line in the group's top three, and a key is named by whichever venue names it in Xero.
  seq = 0;
  const rows = [
    chk('L', '2026-10-02T09:00:00Z', { gross: 6, items: [{ name: 'Bagel', itemId: 'm-bagel_L', cat: 'cat-food_L', qty: 1, price: 6 }] }),
    chk('M', '2026-10-02T09:30:00Z', { gross: 9, items: [{ name: 'Bagel', itemId: 'm-bagel_M', cat: 'cat-food_M', qty: 1, price: 9 }] }),
    chk('M', '2026-10-02T09:40:00Z', { gross: 2, items: [{ name: 'Tea', itemId: 'm-tea_M', cat: 'cat-tea_M', qty: 1, price: 2 }] }),
  ];
  const cats = [
    { id: 'cat-food_L', location_id: 'L', parent_id: null, label: 'Food', accounting_group: 'Food', master_id: 'cat-food' },
    { id: 'cat-food_M', location_id: 'M', parent_id: null, label: 'Kitchen', accounting_group: 'Food', master_id: 'cat-food' },
    { id: 'cat-tea_M', location_id: 'M', parent_id: null, label: 'Tea', accounting_group: '', master_id: null },
  ];
  const cfg = [{ location_id: 'M', mapping: { groups: { food: { name: 'Kitchen sales', account: '200' } } } }];
  const meta = { L: CB, M: { ...CB, name: 'Morley' } };
  const { detail: g } = await buildOwnerDetail({ ops: fakeOps(tables({ closed_checks: rows, menu_categories: cats, xero_config: cfg })), opsIds: ['L', 'M'], meta, target: 'group', now: new Date(NOON), period: 'today' });
  assert.deepEqual(g.mix.groups.map((x) => [x.key, x.name, x.money, x.share]), [['food', 'Kitchen sales', 15, 88], ['other', 'Other sales', 2, 12]]);
  assert.equal(g.mix.groups[0].categories.length, 1, 'one line for the two copies');
  const [fam] = g.mix.groups[0].categories;
  assert.deepEqual([fam.money, fam.qty, fam.share], [15, 2, 100]);
  assert.ok(['Food', 'Kitchen'].includes(fam.label));
  assert.deepEqual(g.mix.groups[1].categories, [{ id: 'cat-tea_M', label: 'Tea', money: 2, qty: 1, share: 100 }]);
  // The group was asked for with items for the comparison too, and nothing then: no points.
  assert.equal(g.mix.cmp_total, 0);
  assert.ok(g.mix.groups.every((x) => x.pts === null));
});

test('detail pages like the snapshot: a busy week is every check once, and a failed read is an error', async () => {
  seq = 0;
  const rows = [];
  for (let d = '2026-09-21'; d <= '2026-10-02'; d = addDays(d, 1)) rows.push(...many(400, 'L', `${d}T10:00:00Z`, { items: [{ name: 'Latte', qty: 1, price: 12, mods: [] }] }));
  const ops = fakeOps(tables({ closed_checks: rows }));
  const { detail: d } = await detailOf(ops, { period: 'week' });
  assert.equal(d.totals.orders, 5 * 400);
  assert.equal(d.items.by_qty[0].qty, 5 * 400);
  assert.equal(d.week[4].net, 4000);
  assert.equal(d.week[0].last_net, 4000);
  assert.equal(d.compare.cmp_net_sales, 5 * 4000);
  assert.ok(ops.log.some((q) => q.table === 'closed_checks' && q.range?.[0] === 1000));
  assert.ok(ops.state.peak <= MAX_READS);
  await assert.rejects(detailOf(fakeOps(tables({ closed_checks: rows }), { failWhen: (q) => q.table === 'closed_checks' && q.range?.[0] === 1000 }), { period: 'week' }), /Could not read closed checks: canceling statement/);
  await assert.rejects(detailOf(fakeOps(detailTables(), { failWhen: (q) => q.table === 'menu_categories' })), /Could not read menu categories/);
  await assert.rejects(detailOf(fakeOps(detailTables(), { failWhen: (q) => q.table === 'xero_config' })), /Could not read sales groups/);
});

test('the function says what it can do, so an app can tell an old one', () => {
  // An owner-snapshot from before 5 Oct 2026 sends no `features`, no `compare` and ignores
  // `detail`. The app looks for these names before it shows the screens that need them.
  for (const f of ['period', 'business_day', 'compare', 'by_currency', 'detail', 'mix', 'gross', 'stock']) assert.ok(OWNER_FEATURES.includes(f), f);
});

// ── 16 Oct 2026: the Net / Gross switch ─────────────────────────────────────
//
// Peter: "the owner app needs a switch to show net or gross sales". Every sales figure the app
// shows now also comes including VAT, from the same check parts: gross is what the customer paid
// for the goods after discounts, tips and service charge out; net is gross less the VAT RECORDED
// on each sale (never a flat 20%); a refund comes off both on the day it was made.

test('16 Oct 2026: gross rides beside net, from the VAT each sale recorded, refunds off both', async () => {
  const t = leeds();
  // A zero rated sale today (cold takeaway food): 6.00 taken, 0.00 VAT. A flat 20% would call it 5.00 net.
  t.closed_checks.push(chk('L', '2026-10-02T09:10:00Z', { gross: 6, tax_amount: 0, items: [{ name: 'Sandwich', qty: 1, price: 6 }] }));
  // A refund made today on an old sale: 12.00 back, 2.00 of it VAT.
  t.closed_checks.push(chk('L', '2026-09-10T10:00:00Z', {
    refunds: [{ id: 'g-old', amount: 12, taxAmount: 2, tipAmount: 0, serviceAmount: 0, timestamp: '2026-10-02T09:30:00Z', tenderMethod: 'card', cardStatus: 'succeeded', isFullRefund: true, legs: [{ status: 'succeeded', amountMinor: 1200 }] }],
  }));
  const snap = await build(fakeOps(t), 'today');
  const l = snap.locations[0];
  // Three sales of 12 (2 VAT each) and the sandwich, less the refund: gross 36 + 6 - 12 = 30, VAT 6 - 2 = 4.
  assert.equal(l.today.gross_sales, 30);
  assert.equal(l.today.vat, 4);
  assert.equal(l.today.net_sales, 26);
  assert.equal(l.today.net_sales, Math.round((l.today.gross_sales - l.today.vat) * 100) / 100);
  // Four orders: the average check both ways.
  assert.equal(l.today.avg_check, 6.5);
  assert.equal(l.today.avg_check_gross, 7.5);
  // The period totals and the comparison carry the same gross.
  assert.equal(l.period_totals.gross_sales, 30);
  assert.equal(l.period_totals.avg_check_gross, 7.5);
  assert.equal(l.compare.gross_sales, 30);
  assert.equal(l.compare.cmp_gross_sales, 24);
  assert.equal(l.compare.pct_gross, 25);
  assert.equal(l.period_totals.vs_cmp_pct_gross, 25);
  assert.equal(l.compare.pct, 30);   // net: 26 against 20
  // The forecast and labour percents stay on net sales, as Daily trading.
  assert.equal(l.today.forecast_pct, 26);
  assert.equal(l.today.labour_pct, Math.round(6 / 26 * 10000) / 100);
  // The group card: gross, VAT and the week to date including VAT.
  assert.equal(snap.rollup.gross_sales, 30);
  assert.equal(snap.rollup.vat, 4);
  assert.equal(snap.rollup.period_totals.gross_sales, 30);
  assert.equal(snap.rollup.period_totals.vs_cmp_pct_gross, 25);
  assert.equal(snap.rollup.wtd_gross, l.wtd.gross_sales);
  assert.equal(snap.rollup.wtd_vs_last_week_pct_gross, l.wtd.vs_last_week_pct_gross);
  assert.ok(OWNER_FEATURES.includes('gross'));
});

test('16 Oct 2026: the detail call sends every chart and list including VAT too', async () => {
  const { detail: d } = await detailOf(fakeOps(detailTables()), { period: 'week' });
  // The week by day, both ways; a day still to come is null both ways.
  for (const w of d.week) {
    if (w.net == null) assert.equal(w.gross, null);
    else assert.equal(typeof w.gross, 'number');
    assert.equal(typeof w.last_gross, 'number');
  }
  // The hours add up to the totals both ways (refunds off at the hour they were made).
  assert.equal(r2sum(d.hours.map((h) => h.gross)), d.totals.gross_sales);
  assert.equal(r2sum(d.hours.map((h) => h.net)), d.totals.net_sales);
  // Order types and channels before refunds, as the net rows: gross is never below net.
  for (const r of [...d.order_types, ...d.channels]) assert.ok(r.gross >= r.net, JSON.stringify(r));
  assert.equal(d.totals.avg_check_gross, Math.round(d.totals.gross_sales / d.totals.orders * 100) / 100);
  assert.equal(d.compare.gross_sales, d.totals.gross_sales);
});

// ── the stock blocks (v5.11.92, multi site stock Drop 4a, contract section 5) ─────────────────
//
// Each venue carries `stock` (the Owner app's Stock line) from ONE stock_report_league call per
// company over the period's business days, as the service role; the venue detail carries
// `detail.stock` from stock_report_dashboard. The numbers are the database's; here the stand in
// answers them. A venue with nothing true to show gets stock null and the reason, and the snapshot
// never fails because of stock.

const ORG = 'org-00000000-0000-4000-8000-000000000001';
const ORG2 = 'org-00000000-0000-4000-8000-000000000002';
const leagueRow = (id, extra = {}) => ({
  location_id: id, site: 'Site A', currency: 'GBP', sales_net: 18420, gp_pct_theo: 74.1, gp_pct_actual: 72.8, gap_pct: 1.3, waste_pct: 1.9, comps_pct: 0.8,
  purchases: 4880, budget: null, stock_value_now: '3210.00', days_on_hand: 6.2, last_full_count_day: '2026-09-28', last_full_count_words: 'Mon 28 Sep',
  no_recipe_pct: 2.1, below_par_count: 4, negative_count: 0, kitchen: false,
  rag: { gp_pct: 'green', gap_pct: 'green', waste_pct: 'green', comps_pct: 'green', days_on_hand: 'green' }, ...extra,
});
// The block the app reads for leagueRow('L'): numbers as numbers, the database's colours, nothing worked out.
const BLOCK = {
  value: 3210, gp_pct_theo: 74.1, gp_pct_actual: 72.8, gap_pct: 1.3, waste_pct: 1.9, comps_pct: 0.8, days_on_hand: 6.2,
  last_full_count_day: '2026-09-28', last_full_count_words: 'Mon 28 Sep', below_par_count: 4, negative_count: 0, no_recipe_pct: 2.1, sales_net: 18420,
  purchases: 4880, budget: null, kitchen: false, rag: { gp_pct: 'green', gap_pct: 'green', waste_pct: 'green', comps_pct: 'green', days_on_hand: 'green' }, currency: 'GBP',
};
const stockTables = (t, ids = ['L']) => ({ ...t, locations: ids.map((id) => ({ id, org_id: ORG })), inventory_items: ids.map((id) => ({ id: `item-${id}`, location_id: id })) });
const missingFn = (fn) => ({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } });
const leagueFor = (rowsBy) => (fn, args) => {
  if (fn !== STOCK_LEAGUE) return missingFn(fn);
  const rows = args.p_sites.map((id) => rowsBy[id]).filter(Boolean);
  return { data: { meta: { demo_left_out: true, mixed_currency: false }, totals: [], rows, next: null }, error: null };
};

test('v5.11.92: the stock block per venue comes from one stock_report_league call per company over the period\'s business days', async () => {
  assert.ok(OWNER_FEATURES.includes('stock'));
  assert.deepEqual(STOCK_REASONS, ['not_installed', 'no_stock', 'failed']);
  const ops = fakeOps(stockTables(leeds()), { rpc: leagueFor({ L: leagueRow('L') }) });
  const snap = await build(ops, 'week');
  const l = snap.locations[0];
  const calls = ops.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many');
  assert.deepEqual(calls, [{ rpc: 'stock_report_league', args: { p_org: ORG, p_sites: ['L'], p_from: l.range.from, p_to: l.range.to, p_opts: { between_counts: false } } }],
    'one call for the company, over the venue\'s own business days for the period');
  assert.equal(l.stock_reason, null);
  assert.deepEqual(l.stock, { ...BLOCK, demo_left_out: true });
  // the reads behind it: the venues' companies once, one small stock items read per venue
  assert.equal(ops.log.filter((q) => q.table === 'locations').length, 1);
  assert.deepEqual(ops.log.filter((q) => q.table === 'inventory_items').map((q) => [q.filters[0].col, q.filters[0].val, q.limit]), [['location_id', 'L', 1]]);
  // every request still goes through the one gate
  assert.ok(ops.state.peak <= MAX_READS);
  // the sales figures beside it are untouched
  assert.equal(l.today.orders, 3);
});

test('v5.11.92: the reasons: not installed, no stock, failed; the snapshot never fails because of stock', async (t) => {
  // A failed stock read is named in the function log; here the log is kept quiet and counted.
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  t.after(() => { console.warn = realWarn; });
  // before 20261026a the function is missing: said so (the app shows "Stock reports need a ServOS update")
  const old = await build(fakeOps(stockTables(leeds())), 'today');
  assert.deepEqual([old.locations[0].stock, old.locations[0].stock_reason], [null, 'not_installed']);
  assert.equal(old.locations[0].today.orders, 3, 'the sales are answered as ever');
  // the report failed: said so, never a zero
  const bad = await build(fakeOps(stockTables(leeds()), { rpc: () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }) }), 'today');
  assert.deepEqual([bad.locations[0].stock, bad.locations[0].stock_reason], [null, 'failed']);
  // the call itself threw
  const threw = await build(fakeOps(stockTables(leeds()), { rpc: () => { throw new Error('socket closed'); } }), 'today');
  assert.equal(threw.locations[0].stock_reason, 'failed');
  // no stock item at the venue: no call is made at all
  const none = fakeOps({ ...stockTables(leeds()), inventory_items: [] }, { rpc: leagueFor({ L: leagueRow('L') }) });
  assert.equal((await build(none, 'today')).locations[0].stock_reason, 'no_stock');
  assert.equal(none.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many').length, 0);
  // a venue in no company: no call
  const noOrg = fakeOps({ ...stockTables(leeds()), locations: [{ id: 'L', org_id: null }] }, { rpc: leagueFor({ L: leagueRow('L') }) });
  assert.equal((await build(noOrg, 'today')).locations[0].stock_reason, 'no_stock');
  assert.equal(noOrg.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many').length, 0);
  // the companies read failed: the venue says failed, the sales are still answered
  const broken = fakeOps(stockTables(leeds()), { rpc: leagueFor({ L: leagueRow('L') }), failWhen: (q) => q.table === 'locations' });
  const b = await build(broken, 'today');
  assert.equal(b.locations[0].stock_reason, 'failed');
  assert.equal(b.locations[0].today.orders, 3);
  // the stock items read failed for the venue
  const items = await build(fakeOps(stockTables(leeds()), { rpc: leagueFor({ L: leagueRow('L') }), failWhen: (q) => q.table === 'inventory_items' }), 'today');
  assert.equal(items.locations[0].stock_reason, 'failed');
  // the venue is not in the answer's rows: failed, never another venue's row
  const missing = await build(fakeOps(stockTables(leeds()), { rpc: leagueFor({ OTHER: leagueRow('OTHER') }) }), 'today');
  assert.equal(missing.locations[0].stock_reason, 'failed');
  // the plain tables (no venue holds stock) keep the shape with the reason
  const plain = await build(fakeOps(leeds()), 'today');
  assert.deepEqual([plain.locations[0].stock, plain.locations[0].stock_reason], [null, 'no_stock']);
  // every failed read was named in the log, with the function and the database's words; a missing function was not
  // 5.12.322: the AI forecast read goes through the same rpc, so a failing rpc is named for it too; counted apart
  const stockWarned = warned.filter((w) => !w.includes('AI forecast left out'));
  assert.equal(stockWarned.length, 3, stockWarned.join('\n'));
  assert.ok(warned.some((w) => w.includes('stock_report_league') && w.includes('statement timeout')));
  assert.ok(warned.some((w) => w.includes('socket closed')));
  assert.ok(warned.some((w) => w.includes('Could not read venue companies')));
  assert.ok(!warned.some((w) => w.includes('Could not find the function')), 'not installed is a reason, not a warning');
});

test('v5.11.92: venues of one company share a call, another company gets its own, and each venue takes its own row and currency', async () => {
  const t = {
    ...leeds(),
    locations: [{ id: 'L', org_id: ORG }, { id: 'M', org_id: ORG }, { id: 'P', org_id: ORG2 }],
    inventory_items: [{ id: 'i1', location_id: 'L' }, { id: 'i2', location_id: 'M' }, { id: 'i3', location_id: 'P' }],
  };
  const ops = fakeOps(t, { rpc: leagueFor({
    L: leagueRow('L'),
    M: leagueRow('M', { site: 'Site B', stock_value_now: 2050, gap_pct: 3.1, waste_pct: 2.8, rag: { gap_pct: 'red', waste_pct: 'amber' } }),
    P: leagueRow('P', { site: 'Site C', currency: 'USD', stock_value_now: 900, kitchen: true, rag: 'not an object', below_par_count: '2' }),
  }) });
  const snap = await buildOwnerSnapshot({ ops, opsIds: ['L', 'M', 'P'], meta: { L: LEEDS, M: { ...LEEDS, name: 'Morley' }, P: PROVO }, now: NOW, period: 'today' });
  const calls = ops.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many');
  assert.equal(calls.length, 2, 'one call per company');
  const sitesByOrg = Object.fromEntries(calls.map((c) => [c.args.p_org, c.args.p_sites]));
  assert.deepEqual(sitesByOrg[ORG], ['L', 'M']);
  assert.deepEqual(sitesByOrg[ORG2], ['P']);
  const by = Object.fromEntries(snap.locations.map((l) => [l.ops_location_id, l]));
  assert.equal(by.L.stock.value, 3210);
  assert.deepEqual([by.M.stock.value, by.M.stock.gap_pct, by.M.stock.waste_pct, by.M.stock.rag], [2050, 3.1, 2.8, { gap_pct: 'red', waste_pct: 'amber' }]);
  assert.deepEqual([by.P.stock.value, by.P.stock.currency, by.P.stock.kitchen, by.P.stock.rag, by.P.stock.below_par_count], [900, 'USD', true, {}, 2]);
  for (const id of ['L', 'M', 'P']) assert.equal(by[id].stock_reason, null);
});

test('v5.11.92: a company with more than 50 venues is asked in groups of 50 (the report functions take 1 to 50 sites)', async () => {
  assert.equal(STOCK_SITES_PER_CALL, 50);
  const ids = Array.from({ length: 51 }, (_, i) => `V${String(i).padStart(2, '0')}`);
  const ops = fakeOps({ locations: ids.map((id) => ({ id, org_id: ORG })), inventory_items: ids.map((id) => ({ id: `item-${id}`, location_id: id })) },
    { rpc: leagueFor(Object.fromEntries(ids.map((id) => [id, leagueRow(id)]))) });
  const plan = Object.fromEntries(ids.map((id) => [id, { range: { from: '2026-10-13', to: '2026-10-19' } }]));
  const out = await stockBlocks({ ops, opsIds: ids, meta: {}, plan, gate: (fn) => fn() });
  const calls = ops.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many');
  assert.deepEqual(calls.map((c) => c.args.p_sites.length).sort((a, b) => a - b), [1, 50]);
  assert.deepEqual(calls.flatMap((c) => c.args.p_sites).sort(), ids, 'every venue asked once');
  for (const id of ids) assert.equal(out[id].stock_reason, null, id);
  assert.equal(out.V50.stock.value, 3210);
});

test('v5.11.92: stockBlockOf reads one league row as the app\'s block: numbers as numbers, a missing figure null, never 0', () => {
  assert.deepEqual(stockBlockOf(leagueRow('L')), BLOCK);
  const bare = stockBlockOf({ location_id: 'L' }, 'usd');
  assert.deepEqual(bare, {
    value: null, gp_pct_theo: null, gp_pct_actual: null, gap_pct: null, waste_pct: null, comps_pct: null, days_on_hand: null,
    last_full_count_day: null, last_full_count_words: null, below_par_count: 0, negative_count: 0, no_recipe_pct: null, sales_net: null,
    purchases: null, budget: null, kitchen: false, rag: {}, currency: 'USD',
  });
  assert.equal(stockBlockOf({ location_id: 'L', currency: 'gbp' }, 'USD').currency, 'GBP', 'the row\'s own currency wins');
  assert.equal(stockBlockOf({ gp_pct_actual: 'not a number' }).gp_pct_actual, null);
  assert.equal(stockBlockOf({ last_full_count_day: '2026-09-28T00:00:00' }).last_full_count_day, '2026-09-28');
  assert.equal(stockBlockOf(null), null);
  assert.equal(stockBlockOf('x'), null);
});

test('v5.11.92: the venue screen\'s Stock card: one stock_report_dashboard call for the venue, its league row, its attention rows, the not posted count; the group has none', async () => {
  const dash = (fn, args) => {
    if (fn !== STOCK_DASHBOARD) return missingFn(fn);
    assert.deepEqual(args.p_sites, ['L']);
    return { data: {
      meta: { demo_left_out: false },
      totals: [{ location_id: 'L', site: 'Site A', currency: 'GBP', not_posted_count: 2, not_posted_value: '24.50' }, { location_id: null, currency: 'GBP', not_posted_count: 2, not_posted_value: 24.5 }],
      rows: {
        league: [leagueRow('L')], by_type: [], key_items: [],
        attention: [
          { kind: 'below_minimum', location_id: 'L', site: 'Site A', count: 3, words: '3 items below minimum', ref: null },
          { kind: 'negative_stock', location_id: 'OTHER', site: 'Elsewhere', count: 9, words: 'never this venue\'s' },
          { kind: 'demo_history', location_id: null, count: 1, words: 'Demo history left out', ref: { a: 1 } },
        ],
      },
      next: null,
    }, error: null };
  };
  const ops = fakeOps(stockTables(detailTables()), { rpc: dash });
  const { detail: d } = await detailOf(ops);
  const calls = ops.log.filter((q) => q.rpc && q.rpc !== 'forecast_days_many');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { p_org: ORG, p_sites: ['L'], p_from: d.range.from, p_to: d.range.to, p_opts: { between_counts: false } });
  assert.equal(d.stock_reason, null);
  assert.deepEqual(d.stock, {
    ...BLOCK, demo_left_out: false, not_posted: { count: 2, value: 24.5 },
    attention: [
      { kind: 'below_minimum', count: 3, words: '3 items below minimum', ref: null },
      { kind: 'demo_history', count: 1, words: 'Demo history left out', ref: { a: 1 } },
    ],
  });
  // the seven reports are still there beside it
  assert.equal(typeof d.totals.net_sales, 'number');
  assert.ok(Array.isArray(d.hours));
  // the group: no card and no call (companies and currencies are never added together)
  const g = fakeOps(stockTables(detailTables()), { rpc: dash });
  const { detail: gd } = await detailOf(g, { target: 'group' });
  assert.deepEqual([gd.stock, gd.stock_reason], [null, null]);
  assert.equal(g.log.filter((q) => q.rpc).length, 0);
  // before 20261026a
  const { detail: od } = await detailOf(fakeOps(stockTables(detailTables())));
  assert.deepEqual([od.stock, od.stock_reason], [null, 'not_installed']);
  // no stock at the venue
  const { detail: nd } = await detailOf(fakeOps({ ...stockTables(detailTables()), inventory_items: [] }, { rpc: dash }));
  assert.deepEqual([nd.stock, nd.stock_reason], [null, 'no_stock']);
  // the venue missing from the league
  const { detail: md } = await detailOf(fakeOps(stockTables(detailTables()), { rpc: (fn) => (fn === STOCK_DASHBOARD ? { data: { rows: { league: [], attention: [] }, totals: [] }, error: null } : missingFn(fn)) }));
  assert.deepEqual([md.stock, md.stock_reason], [null, 'failed']);
});

test('v5.11.92: ownerVenueIds is the office reach rule as a list: links, plus the whole company for an owner, everything handed in for a super admin, nothing for a device', () => {
  const user = { id: 'u1' };
  const company = [{ id: 'A', org_id: ORG }, { id: 'B', org_id: ORG }, { id: 'C', org_id: ORG2 }];
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'manager', org_id: ORG }, linkedIds: ['A'], companyVenues: company }), ['A'], 'a manager sees their links only');
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'manager', org_id: ORG, stock_control: 'all' }, linkedIds: ['A'], companyVenues: company }), ['A'], 'Stock control all never widens the Owner app: it shows sales');
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'owner', org_id: ORG }, linkedIds: ['A'], companyVenues: company }), ['A', 'B'], 'an owner sees every venue of their own company, once each, never another company\'s');
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'owner', org_id: ORG }, linkedIds: ['C'], companyVenues: company }), ['C', 'A', 'B'], 'a link into another company stays a link');
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'owner', org_id: null }, linkedIds: ['A'], companyVenues: company }), ['A'], 'an owner with no company is their links');
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'super_admin' }, linkedIds: [], companyVenues: company }), ['A', 'B', 'C']);
  assert.deepEqual(ownerVenueIds({ user: { id: 'd', is_anonymous: true }, profile: { role: 'owner', org_id: ORG }, linkedIds: ['A'], companyVenues: company }), [], 'a device session sees nothing');
  assert.deepEqual(ownerVenueIds({ user: null, profile: null, linkedIds: ['A'], companyVenues: company }), []);
  assert.deepEqual(ownerVenueIds({}), []);
  assert.deepEqual(ownerVenueIds({ user, profile: { role: 'owner', org_id: ORG }, linkedIds: ['A', 'A', null, 7], companyVenues: [{ id: 'A', org_id: ORG }, { org_id: ORG }, null] }), ['A'], 'junk and repeats are dropped');
  // index.ts builds the list this way and reads the two things it needs, never the Stock control branch
  const src = fs.readFileSync(new URL('../../supabase/functions/owner-snapshot/index.ts', import.meta.url), 'utf8');
  assert.match(src, /select\('role, org_id'\)\.eq\('id', user\.id\)/);
  assert.match(src, /from\('locations'\)\.select\('id, org_id'\)\.eq\('org_id', prof\.org_id\)/);
  assert.match(src, /if \(prof\?\.role === 'owner' && prof\?\.org_id\) \{/);
  assert.match(src, /opsIds = ownerVenueIds\(\{ user, profile: prof \?\? null, linkedIds, companyVenues \}\);/);
  assert.doesNotMatch(src, /stock_control/);
});

// 29 Oct 2026 (v5.11.118, Drop C): gift cards sold at the till. Money in, not sales: the Owner app
// gets gift_cards_sold beside net_sales (never inside it) on Today, the period totals and the
// rollup, only when any were sold (an app that never saw the key sees the same snapshot as before).
test('gift cards sold today: 20.00 beside net sales 8.33, in the period totals and the rollup, never a top item', async () => {
  seq = 0;
  const giftLine = { itemId: 'gift_card', kind: 'gift_card_sale', name: 'Gift card', price: 20, qty: 1, taxExempt: true, noDiscount: true };
  const t = tables({ closed_checks: [
    chk('L', '2026-10-02T08:30:00Z', { gross: 30, tax_amount: 1.67, items: [{ name: 'Latte', qty: 1, price: 10 }, giftLine] }),
    chk('L', '2026-10-01T10:00:00Z'),
  ] });
  const snap = await build(fakeOps(t), 'today');
  const l = snap.locations[0];
  assert.equal(l.today.net_sales, 8.33); assert.equal(l.today.vat, 1.67); assert.equal(l.today.gross_sales, 10);
  assert.equal(l.today.gift_cards_sold, 20);
  assert.equal(l.period_totals.net_sales, 8.33); assert.equal(l.period_totals.gift_cards_sold, 20);
  assert.equal(snap.rollup.net_sales, 8.33); assert.equal(snap.rollup.gift_cards_sold, 20);
  assert.deepEqual(l.top_items.map((x) => x.name), ['Latte']);
  // Yesterday sold no gift card: the key is not there (an older app reads what it always read).
  const yesterday = await buildOwnerSnapshot({ ops: fakeOps(t), opsIds: ['L'], meta: { L: LEEDS }, now: new Date('2026-10-01T11:00:00Z'), period: 'today' });
  assert.equal(yesterday.locations[0].today.net_sales, 10);
  assert.ok(!('gift_cards_sold' in yesterday.locations[0].today));
  assert.ok(!('gift_cards_sold' in yesterday.locations[0].period_totals));
  assert.ok(!('gift_cards_sold' in yesterday.rollup));
});

test('gift cards sold: one light read per sales window of only the checks that sold one, never items for the whole window', async () => {
  const ops = fakeOps(leeds());
  await build(ops, 'today');
  const sales = checkReads(ops, 'sales'), gifts = giftReads(ops);
  assert.equal(sales.length, 1);
  assert.equal(gifts.length, 1, 'one gift read for the one sales window');
  assert.equal(gifts[0].select, 'id, items');
  assert.deepEqual(gifts[0].filters.find((f) => f.op === 'contains'), { op: 'contains', col: 'items', val: '[{"kind":"gift_card_sale"}]' });
  assert.deepEqual([bound(gifts[0], 'gte'), bound(gifts[0], 'lt')], [bound(sales[0], 'gte'), bound(sales[0], 'lt')], 'the same window as the sales read');
  assert.deepEqual(gifts[0].filters.find((f) => f.col === 'location_id'), { op: 'eq', col: 'location_id', val: 'L' });
  assert.deepEqual(gifts[0].orders, ['closed_at', 'id']);
  assert.deepEqual(gifts[0].range, [0, 999]);
  for (const q of sales) assert.ok(!q.select.includes('items'), 'the sales window still leaves the heavy column out');
  // The detail call: its other days (the sales columns only) get the same light read; the period and the comparison carry items already.
  const d = fakeOps(detailTables());
  await detailOf(d);
  assert.ok(giftReads(d).length >= 1);
  for (const q of giftReads(d)) assert.equal(q.select, 'id, items');
});

// 30 Oct 2026 (5.11.122): the gift cards sold read filters jsonb with the JSON TEXT. A JavaScript array
// here becomes a Postgres array literal ({[object Object]}) and the whole Owner app failed with
// "Could not read gift cards sold: invalid input syntax for type json".
test('gift cards sold: the jsonb containment filter is JSON text, never a JavaScript array', () => {
  const src = fs.readFileSync(new URL('../../supabase/functions/_shared/ownerSnapshot.js', import.meta.url), 'utf8');
  assert.match(src, /const GIFT_SALE_FILTER = JSON\.stringify\(\[\{ kind: GIFT_SALE_KIND \}\]\);/);
  assert.match(src, /\.contains\('items', GIFT_SALE_FILTER\)/);
  for (const m of src.matchAll(/\.contains\('(\w+)', ([^)]+)\)/g)) {
    assert.ok(/^JSON\.stringify\(|^GIFT_SALE_FILTER$/.test(m[2]), `contains on ${m[1]} passes a string: ${m[2]}`);
  }
});

// ── 5.12.56: head office staff ───────────────────────────────────────────────

test('5.12.56 head office: its own company line, on the venue days, never in the venue labour or labour %', async () => {
  const withHo = (settings) => ({
    ...leeds(),
    wf_venue_settings: [{ location_id: 'L', settings }],
    wf_staff: [
      { id: 'h1', location_id: 'L', head_office: true, salary_annual: 36500 },                          // 100 a day
      { id: 'h2', location_id: 'L', head_office: true, salary_annual: 73000, start_date: '2026-10-02' }, // 200 a day from today
      { id: 'h3', location_id: 'L', head_office: true, salary_annual: 36500, leaver_date: '2026-09-01' }, // left long ago
      { id: 's1', location_id: 'L', head_office: false, salary_annual: 99999 },                         // not head office
    ],
  });
  const today = await build(fakeOps(withHo({ headOffice: true })), 'today');
  assert.deepEqual(today.rollup.head_office, { today: 300, period: 300, people: 2, shared: false });
  assert.deepEqual(today.rollup.by_currency[0].head_office, today.rollup.head_office);
  // The venue's labour and the company's labour % are exactly what they were (timesheets only).
  assert.equal(today.locations[0].today.labour, 6);
  assert.equal(today.rollup.labour, 6);
  assert.equal(today.rollup.labour_pct, 20);
  assert.equal('head_office' in today.locations[0], false, 'never on a venue: it is not that venue\'s cost');
  // This week, Mon 28 Sep to Fri 2 Oct: h1 five days (500), h2 today only (200).
  const week = await build(fakeOps(withHo({ headOffice: true })), 'week');
  assert.equal(week.rollup.head_office.period, 700);
  assert.equal(week.rollup.head_office.today, 300);
  // Head office staff switched off: no key at all, the company reads exactly as before.
  const off = await build(fakeOps(withHo({})), 'today');
  assert.equal('head_office' in off.rollup, false);
  assert.equal('head_office' in off.rollup.by_currency[0], false);
  // A database before 20261119a (no wf_staff table in the fake): no line, no error, the rest as before.
  const old = await build(fakeOps({ ...leeds(), wf_venue_settings: [{ location_id: 'L', settings: { headOffice: true } }] }), 'today');
  assert.equal('head_office' in old.rollup, false);
  assert.equal(old.rollup.labour, 6);
});

// 5.12.322 (20270205a, one forecast): a day with no forecast set takes the AI forecast from
// forecast_days_many; a saved one always wins; before the SQL runs, the saved figures only, quietly.
const aiRpc = (days) => (fn, args) => {
  if (fn !== 'forecast_days_many') return missingFn(fn);
  return { data: Object.fromEntries(args.p_locs.map((id) => [id, { location_id: id, days: days[id] || [] }])), error: null };
};
const AI_DAYS = { L: [
  { day: '2026-09-29', forecast: 70, source: 'ai', saved: null, ai: 70, samples: 8 },
  { day: '2026-10-02', forecast: 100, source: 'saved', saved: 100, ai: 555, samples: 8 },
] };

test('5.12.322: the week fills a day with no forecast set from the AI forecast; a saved day keeps its own', async () => {
  const ops = fakeOps(leeds(), { rpc: aiRpc(AI_DAYS) });
  const snap = await build(ops, 'week');
  const l = snap.locations[0];
  // Mon 28 Sep to Fri 2 Oct: 40 + AI 70 (29th, none set) + 40 + 50 + 100; never the AI 555 under today's saved 100
  assert.equal(l.period_totals.forecast, 300);
  assert.equal(l.period_totals.forecast_ai, true);
  assert.equal(l.today.forecast, 100);
  assert.equal('forecast_source' in l.today, false, 'today has its own forecast: no AI mark');
  assert.equal(snap.rollup.forecast_ai, undefined);
  assert.equal(snap.rollup.period_totals.forecast_ai, true);
  const call = ops.log.find((q) => q.rpc === 'forecast_days_many');
  assert.deepEqual(call.args.p_locs, ['L']);
});

test('5.12.322: today with no forecast set shows the AI forecast, marked, on the venue and the group', async () => {
  const t = leeds();
  t.wf_sales_forecast = t.wf_sales_forecast.filter((f) => f.forecast_date !== '2026-10-02');
  const snap = await build(fakeOps(t, { rpc: aiRpc(AI_DAYS) }), 'today');
  const l = snap.locations[0];
  assert.equal(l.today.forecast, 555);
  assert.equal(l.today.forecast_source, 'ai');
  assert.equal(snap.rollup.forecast_ai, true);
  assert.ok(l.today.forecast_pct > 0);
});

test('5.12.322: before the SQL runs (function missing) or when it fails, the saved figures only, and the snapshot never fails', async (t) => {
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  t.after(() => { console.warn = realWarn; });
  const missing = await build(fakeOps(leeds()), 'week');
  assert.equal(missing.locations[0].period_totals.forecast, 230);
  assert.equal(missing.locations[0].period_totals.forecast_ai, undefined);
  assert.equal(warned.filter((w) => w.includes('AI forecast')).length, 0, 'a missing function is not a warning');
  const bad = await build(fakeOps(leeds(), { rpc: () => ({ data: null, error: { code: '57014', message: 'statement timeout' } }) }), 'week');
  assert.equal(bad.locations[0].period_totals.forecast, 230);
  const threw = await build(fakeOps(leeds(), { rpc: () => { throw new Error('socket closed'); } }), 'week');
  assert.equal(threw.locations[0].period_totals.forecast, 230);
  assert.equal(warned.filter((w) => w.includes('AI forecast left out')).length, 2);
});
