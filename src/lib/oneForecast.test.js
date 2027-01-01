// 5.12.322 (20270205a): ONE forecast everywhere. Peter, 18 Dec 2026: the rota's AI figure (from sales
// with VAT) and the Forecast page's (net) disagreed for the same site, and a site with no forecast set
// showed none on the Owner and Manager apps. These pin the shared helpers and every screen's way in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { forecastDayMap, aiSuggestions, actualByDay, fillForecast, AI_WORD } from '../../supabase/functions/_shared/oneForecast.js';
import { suggestForecast } from '../../supabase/functions/_shared/salesForecast.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ANSWER = { location_id: 'L', today: '2026-12-16', days: [
  { day: '2026-12-14', forecast: 1210, source: 'ai', saved: null, ai: 1210, samples: 12, actual: 1180.5 },
  { day: '2026-12-15', forecast: 900, source: 'saved', saved: 900, ai: 1280, samples: 12, actual: 950, reason: 'weather' },
  { day: '2026-12-16', forecast: null, source: 'none', saved: null, ai: null, samples: 0, actual: null },
  { day: 'not a day', ai: 5 },
] };

test('forecastDayMap: saved wins, else AI, else none; a bad day is dropped', () => {
  const m = forecastDayMap(ANSWER);
  assert.deepEqual(Object.keys(m), ['2026-12-14', '2026-12-15', '2026-12-16']);
  assert.equal(m['2026-12-14'].forecast, 1210); assert.equal(m['2026-12-14'].source, 'ai');
  assert.equal(m['2026-12-15'].forecast, 900); assert.equal(m['2026-12-15'].source, 'saved'); assert.equal(m['2026-12-15'].ai, 1280);
  assert.equal(m['2026-12-16'].forecast, null); assert.equal(m['2026-12-16'].source, 'none');
  assert.deepEqual(forecastDayMap(null), {});
  assert.deepEqual(forecastDayMap({ days: 'nope' }), {});
});

test('aiSuggestions has suggestForecast\'s own shape, so a screen swaps one for the other', () => {
  const ai = aiSuggestions(ANSWER);
  assert.deepEqual(ai, { '2026-12-14': { amount: 1210, samples: 12 }, '2026-12-15': { amount: 1280, samples: 12 } });
  const js = suggestForecast({ '2026-12-07': 100 }, ['2026-12-14']);
  assert.deepEqual(Object.keys(js['2026-12-14']).sort(), Object.keys(ai['2026-12-14']).sort());
});

test('actualByDay: net sales by day, days with none left out', () => {
  assert.deepEqual(actualByDay(ANSWER), { '2026-12-14': 1180.5, '2026-12-15': 950 });
});

test('fillForecast: the saved map wins, AI fills the gaps and is marked, a day with neither is left out', () => {
  const { amounts, ai } = fillForecast({ '2026-12-15': 900, '2026-12-20': 500 }, ANSWER);
  assert.deepEqual(amounts, { '2026-12-15': 900, '2026-12-20': 500, '2026-12-14': 1210 });
  assert.deepEqual(ai, { '2026-12-14': true });
  assert.deepEqual(fillForecast({ a: 1 }, null), { amounts: { a: 1 }, ai: {} });
  assert.equal(AI_WORD, 'AI');
});

test('the rota reads the AI figure and the actual sales from forecast_days, net, with the old reads as the fallback', () => {
  const s = read('src/backoffice/sections/workforce/WfRota.jsx');
  assert.match(s, /stockApi\.forecastDays\(ctx\.locationId, w\.startIso, w\.endIso\)/);
  assert.match(s, /fdays \? aiSuggestions\(fdays\) : suggestForecast\(history/);
  // 5.12.355: a food hall office site's rent is added onto the forecast days' actuals (loadActualSales has it already)
  assert.match(s, /setActual\(fd && !fd\.error \? addRentDays\(actualByDay\(fd\.data\), hallRent\?\.days\) : \(ac \|\| \{\}\)\)/);
  // a day with none set uses the AI one in the budget and the plan labour %
  assert.match(s, /const budget = fcOf\(d\.iso\) \* targetPct/);
  assert.match(s, /const sales = fcOf\(d\.iso\) \|\| actual\[d\.iso\] \|\| 0/);
  assert.match(s, /In use: /);
});

test('the Forecast page names its site, reads forecast_days, and shows the AI figure where none is set', () => {
  const s = read('src/backoffice/sections/purchasing/Forecast.jsx');
  assert.match(s, /title=\{sc\.siteName\?\.\(siteId\) \? `Forecast: \$\{sc\.siteName\(siteId\)\}` : 'Forecast'\}/);
  assert.match(s, /stockApi\.forecastDays\(siteId, weekStart, addDays\(weekStart, 6\)\)/);
  assert.match(s, /fdays \? aiSuggestions\(fdays\) : suggestForecast/);
  assert.match(s, />AI forecast<\/Th>/);
  assert.doesNotMatch(s, />Suggested<\/Th>/);
});

test('the Order pad, the trading report, the Manager app and the Owner app use the same answer', () => {
  assert.match(read('src/backoffice/sections/OrderPad.jsx'), /f\.error \? suggestForecast\(history, days\) : aiSuggestions\(f\.data\)/);
  assert.match(read('src/lib/stock/companyData.js'), /forecastDays: \(locationId, from, to\) => read\('forecast_days', \{ p_loc: locationId, p_from: from, p_to: to \}\)/);
  const tr = read('supabase/functions/trading-report/index.ts');
  assert.match(tr, /rpc\('forecast_days_many', \{ p_locs: \[ops\], p_from: from, p_to: to \}\)/);
  assert.match(tr, /forecast_saved: saved\[d\] != null/);
  const ms = read('supabase/functions/manager-snapshot/index.ts');
  assert.match(ms, /rpc\('forecast_days_many', \{ p_locs: \[loc\], p_from: bizDay, p_to: bizDay \}\)/);
  assert.match(ms, /forecastSource,/);
  assert.match(read('supabase/functions/manager-approve/index.ts'), /ai: ai\[d\] \?\? null/);
  assert.match(read('supabase/functions/_shared/ownerSnapshot.js'), /rpc\('forecast_days_many'/);
  assert.match(read('supabase/functions/_shared/aiAssistantCore.js'), /forecast_source: mo\.forecastSource \?\? null/);
});

test('20270205a: the four functions, who may call them, the stock plan on the AI forecast, and a rollback', () => {
  const up = read('supabase/migrations/20270205a_OPS_one_forecast.sql');
  const down = read('supabase/migrations/20270205a_OPS_one_forecast_ROLLBACK.sql');
  assert.ok([...up, ...down].every((c) => c.charCodeAt(0) < 128), 'ASCII only, for the SQL page');
  for (const fn of ['forecast__ai', 'forecast__days', 'forecast_days', 'forecast_days_many']) {
    assert.match(up, new RegExp(`create or replace function public\\.${fn}\\(`));
    assert.match(down, new RegExp(`drop function if exists public\\.${fn}\\(`));
  }
  assert.match(up, /grant execute on function public\.forecast_days\(uuid, date, date\) to authenticated, service_role/);
  assert.match(up, /revoke all on function public\.forecast_days_many\(uuid\[\], date, date\) from public, anon, authenticated/);
  assert.match(up, /coalesce\(auth\.role\(\), ''\) <> 'service_role'/);
  assert.match(up, /stock_co__guard\(v_org, null, 'read', array\[p_loc\]\)/);
  assert.match(up, /'amount', coalesce\(f\.amount, \(v_ai -> to_char\(d\.day, 'YYYY-MM-DD'\) ->> 'amount'\)::numeric, round\(u\.net, 2\), 0\)/);
  assert.match(up, /when v_ai \? to_char\(d\.day, 'YYYY-MM-DD'\) then 'ai'/);
  assert.doesNotMatch(down, /v_ai/);
});

test('review fixes: the rota never falls back to sales with VAT; a saved 0 is a closed day everywhere on it', () => {
  const s = read('src/backoffice/sections/workforce/WfRota.jsx');
  assert.doesNotMatch(s, /wf\.loadSalesHistory\(/, 'the gross history read is gone from the rota');
  assert.match(s, /stockApi\.salesHistory\(ctx\.locationId, 84\)\.then\(h => \{ if \(alive\) setHistory\(h\?\.error \? \{\} : historyFromRows\(h\?\.data\?\.rows\)\)/);
  assert.match(s, /forecastSales: Math\.round\(fcOf\(d\.iso\)\)/);
  assert.match(s, /if \(\(forecast\[d\.iso\] == null \|\| forecast\[d\.iso\] === ''\) && suggested\[d\.iso\]\) await saveForecastCell/);
  // fcOf is defined beside suggested, before any early return (never used before it is defined)
  assert.ok(s.indexOf('const fcOf = ') < s.indexOf('if (loading) return'));
});

test('review fixes: Daily Trading never saves a 0 from a blank box', () => {
  const s = read('src/backoffice/sections/reports/DailyTrading.jsx');
  assert.match(s, /const savedOf = \(r\) => \(r\.forecast_source === undefined \? \(r\.forecast \|\| null\) : r\.forecast_saved \?\? null\);/);
  assert.match(s, /onKeyDown=\{e => \{ if \(e\.key === 'Enter'\) e\.currentTarget\.blur\(\); \}\}/);
  assert.match(s, /if \(n == null\) \{ e\.target\.value = was \?\? ''; return; \} if \(was == null \|\| n !== was\) setForecast\(r\.date, n\);/);
  // the typed figure, read the way a person types it
  const m = s.match(/const typedAmount = (\(v\) => \{.*\});/);
  const typedAmount = eval(m[1]);
  assert.deepEqual(['', '  ', 'abc', '-5', '1,200', '£500', '$1 200', '0', '12.5'].map(typedAmount), [null, null, null, null, 1200, 500, 1200, 0, 12.5]);
});

test('review fixes: the stock budgets use the AI forecast too, and head office names it', () => {
  const up = read('supabase/migrations/20270205a_OPS_one_forecast.sql');
  assert.match(up, /create or replace function public\.stock_co__forecast_amount\(p_loc uuid, p_day date\)/);
  assert.match(up, /\(public\.forecast__ai\(p_loc, p_day, p_day\) -> to_char\(p_day, 'YYYY-MM-DD'\) ->> 'amount'\)::numeric,/);
  assert.match(read('supabase/migrations/20270205a_OPS_one_forecast_ROLLBACK.sql'), /create or replace function public\.stock_co__forecast_amount\(p_loc uuid, p_day date\)/);
  assert.match(read('src/lib/hq/systemDay.js'), /trading\?\.forecast_source === 'ai' \? 'Day forecast \(AI, none set\)' : 'Day forecast'/);
});

test('the budgets read the forecast for a range once, not once per day', () => {
  const up = read('supabase/migrations/20270205a_OPS_one_forecast.sql');
  assert.match(up, /create or replace function public\.stock_co__forecast_sum\(p_loc uuid, p_from date, p_to date\)/);
  assert.match(up, /v_forecast := public\.stock_co__forecast_sum\(p_site, v_start, v_start \+ 6\);/);
  assert.match(up, /v_f := public\.stock_co__forecast_sum\(p_site, p_from, p_to\);/);
  assert.match(up, /revoke all on function public\.stock_co__forecast_sum\(uuid, date, date\) from public, anon, authenticated, service_role;/);
  const down = read('supabase/migrations/20270205a_OPS_one_forecast_ROLLBACK.sql');
  assert.match(down, /select coalesce\(sum\(public\.stock_co__forecast_amount\(p_site, v_start \+ k\)\), 0\) into v_forecast from generate_series\(0, 6\) k;/);
  assert.match(down, /drop function if exists public\.stock_co__forecast_sum\(uuid, date, date\);/);
});
