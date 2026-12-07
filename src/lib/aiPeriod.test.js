// 5.12.223: the assistant's dates are venue business days on the venue's clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePeriod, comparePeriod, chunkDays, sumTrading, periodBreakdown, pctChange, asksForPeriod, normCheck } from './aiPeriod.js';

const LEEDS = { timezone: 'Europe/London', businessDayStart: '04:00' };
const PROVO = { timezone: 'America/Denver', businessDayStart: '00:00' };
// Sun 7 Dec 2026 18:00 UTC
const NOW = Date.parse('2026-12-07T18:00:00Z');

test('yesterday, last month, this year on the venue clock', () => {
  assert.deepEqual(
    (({ fromDay, toDay, days }) => ({ fromDay, toDay, days }))(resolvePeriod({ period: 'yesterday' }, LEEDS, NOW)),
    { fromDay: '2026-12-06', toDay: '2026-12-06', days: 1 });
  const lm = resolvePeriod({ period: 'last_month' }, LEEDS, NOW);
  assert.equal(lm.fromDay, '2026-11-01'); assert.equal(lm.toDay, '2026-11-30');
  const ty = resolvePeriod({ period: 'this_year' }, LEEDS, NOW);
  assert.equal(ty.fromDay, '2026-01-01'); assert.equal(ty.toDay, '2026-12-07'); assert.equal(ty.days, 341);
  const ly = resolvePeriod({ period: 'last_year' }, LEEDS, NOW);
  assert.equal(ly.fromDay, '2025-01-01'); assert.equal(ly.toDay, '2025-12-31');
});

test('before the 4am day start it is still yesterday\'s business day', () => {
  const early = Date.parse('2026-12-07T03:30:00Z');
  assert.equal(resolvePeriod({ period: 'today' }, LEEDS, early).fromDay, '2026-12-06');
  assert.equal(resolvePeriod({ period: 'yesterday' }, LEEDS, early).fromDay, '2026-12-05');
});

test('a US venue reads its own date', () => {
  const lateUk = Date.parse('2026-12-08T02:00:00Z'); // 7 Dec 19:00 in Utah
  assert.equal(resolvePeriod({ period: 'today' }, PROVO, lateUk).fromDay, '2026-12-07');
});

test('custom dates, one date, backwards dates, future and bad input', () => {
  const one = resolvePeriod({ date: '2026-11-03' }, LEEDS, NOW);
  assert.equal(one.fromDay, '2026-11-03'); assert.equal(one.toDay, '2026-11-03');
  const back = resolvePeriod({ from: '2026-11-10', to: '2026-11-01' }, LEEDS, NOW);
  assert.equal(back.fromDay, '2026-11-01'); assert.equal(back.toDay, '2026-11-10');
  assert.equal(resolvePeriod({ from: '2026-12-01', to: '2027-01-31' }, LEEDS, NOW).toDay, '2026-12-07');
  assert.equal(resolvePeriod({ date: '2027-01-01' }, LEEDS, NOW).ok, false);
  assert.equal(resolvePeriod({ date: '3 Nov' }, LEEDS, NOW).ok, false);
  assert.equal(resolvePeriod({ period: 'fortnight' }, LEEDS, NOW).ok, false);
});

test('compare: the period before, and last year (weekday kept for a week or less)', () => {
  const lw = resolvePeriod({ period: 'last_week' }, LEEDS, NOW);
  const prev = comparePeriod(lw, 'previous_period', LEEDS);
  assert.equal(prev.toDay, '2026-11-29'); assert.equal(prev.days, 7);
  const y = resolvePeriod({ period: 'yesterday' }, LEEDS, NOW); // Sun 6 Dec 2026
  assert.equal(comparePeriod(y, 'same_period_last_year', LEEDS).fromDay, '2025-12-07'); // Sun
  const nov = resolvePeriod({ period: 'last_month' }, LEEDS, NOW);
  const novLy = comparePeriod(nov, 'same_period_last_year', LEEDS);
  assert.equal(novLy.fromDay, '2025-11-01'); assert.equal(novLy.toDay, '2025-11-30');
});

test('a year is read in pieces of at most 120 days, none missed, none twice', () => {
  const parts = chunkDays('2026-01-01', '2026-12-07');
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], ['2026-01-01', '2026-04-30']);
  assert.equal(parts[1][0], '2026-05-01');
  assert.equal(parts[2][1], '2026-12-07');
  assert.deepEqual(chunkDays('2026-12-06', '2026-12-06'), [['2026-12-06', '2026-12-06']]);
});

test('pieces add up, best and worst day, labour percent', () => {
  const t = sumTrading([
    { rows: [{ date: '2026-12-01', actual_sales: 100, labour_actual: 30, gross_sales: 120, vat: 20 }, { date: '2026-12-02', actual_sales: 0 }] },
    { rows: [{ date: '2026-12-03', actual_sales: 300.5, labour_actual: 60, gross_sales: 360.6, vat: 60.1 }] },
  ]);
  assert.equal(t.net_sales, 400.5); assert.equal(t.labour, 90); assert.equal(t.labour_pct, 22.5);
  assert.equal(t.trading_days, 2); assert.equal(t.best_day.date, '2026-12-03'); assert.equal(t.worst_day.date, '2026-12-01');
  assert.equal(pctChange(120, 100), 20); assert.equal(pctChange(5, 0), null);
});

test('a long range is read out by month', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ date: i < 30 ? `2026-11-${String(i + 1).padStart(2, '0')}` : `2026-12-${String(i - 29).padStart(2, '0')}`, actual_sales: 10, labour_actual: 1 }));
  const b = periodBreakdown(rows);
  assert.equal(b.by, 'month'); assert.equal(b.rows.length, 2); assert.equal(b.rows[0].net_sales, 300);
  assert.equal(periodBreakdown(rows.slice(0, 7)).by, 'day');
});

test('only a non today ask takes the new path; checks read the same either way', () => {
  assert.equal(asksForPeriod({}), false);
  assert.equal(asksForPeriod({ period: 'today' }), false);
  assert.equal(asksForPeriod({ period: 'yesterday' }), true);
  assert.equal(asksForPeriod({ date: '2026-11-03' }), true);
  const a = normCheck({ total: 10, covers: 2, payment_method: 'card', closed_at: '2026-12-06T12:00:00.000Z' });
  const b = normCheck({ total: 10, covers: 2, method: 'card', closedAt: Date.parse('2026-12-06T12:00:00Z') });
  assert.deepEqual(a, b);
});

// Wiring: the assistant's sales tools all read through the period helper, the P&L tool is Back
// Office only, and the server tells the model the venue's date.
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('every sales tool reads through checksFor or the trading report', () => {
  const src = read('./aiTools.js');
  for (const t of ['get_sales_summary', 'get_top_items', 'search_item_sales', 'get_hourly_breakdown', 'get_payment_breakdown', 'get_server_performance', 'get_covers_report']) {
    const body = src.slice(src.indexOf(`case '${t}': {`), src.indexOf('\n    }\n', src.indexOf(`case '${t}': {`)));
    assert.match(body, /checksFor\(toolInput, locationId, storeState/, `${t} takes a period`);
  }
  assert.match(src, /case 'get_sales_for_period'[\s\S]*?tradingFor\(range, locationId\)/);
});

test('the server offers periods, keeps profit and labour to Back Office, and says the date', () => {
  const src = read('../../api/ai.js');
  const foh = src.slice(src.indexOf('const ALLOWED_TOOLS_FOH'), src.indexOf('];', src.indexOf('const ALLOWED_TOOLS_FOH')));
  const boh = src.slice(src.indexOf('const ALLOWED_TOOLS_BOH'), src.indexOf('];', src.indexOf('const ALLOWED_TOOLS_BOH')));
  assert.doesNotMatch(foh, /get_sales_for_period/);
  assert.match(boh, /get_sales_for_period/);
  for (const t of ['get_sales_summary', 'get_top_items', 'search_item_sales', 'get_hourly_breakdown', 'get_payment_breakdown', 'get_server_performance', 'get_covers_report', 'get_sales_for_period']) {
    const def = src.slice(src.indexOf(`  ${t}: {`), src.indexOf('\n  },\n', src.indexOf(`  ${t}: {`)));
    assert.match(def, /\.\.\.PERIOD_PROPS/, `${t} takes a period`);
  }
  assert.match(src, /Today at this venue is/);
  assert.match(src, /\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(venue_today\)/);
});
