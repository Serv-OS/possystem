// node --test: the text of 20270120a_OPS_stock_forecast_plan.sql and its rollback (5.12.291).
// The behaviour was proved on a local PostgreSQL: made up sales with an answer worked out by hand
// (items by day, stock through recipes with unit changes, what a batch made item takes, a usual day
// when none is saved), a new site on a starting mix, the blend at 14 days, the 14 day cap, no sign
// in and no reach refused, the starting mix table closed to a signed in read, and the rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270120a_OPS_stock_forecast_plan.sql');
const DOWN = read('20270120a_OPS_stock_forecast_plan_ROLLBACK.sql');

test('both files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
  }
});

test('it only adds: one table and one function, safe to run twice', () => {
  assert.match(UP, /create table if not exists public\.stock_forecast_seed/);
  assert.match(UP, /create or replace function public\.stock_forecast_plan\(p_loc uuid, p_from date default null, p_days integer default 7\)/);
  assert.equal((UP.match(/create or replace function/g) || []).length, 1);
  assert.equal(/\b(alter table|drop table|drop function|pg_get_functiondef)\b/i.test(UP.replace(/alter table public\.stock_forecast_seed enable row level security;/, '')), false, 'nothing that exists is changed');
  assert.match(DOWN, /drop function if exists public\.stock_forecast_plan\(uuid, date, integer\);/);
  assert.match(DOWN, /drop table if exists public\.stock_forecast_seed;/);
});

test('the starting mix is closed: only the function reads it, and only a signed in login in reach may call the function', () => {
  assert.match(UP, /alter table public\.stock_forecast_seed enable row level security;/);
  assert.match(UP, /revoke all on table public\.stock_forecast_seed from public, anon, authenticated;/);
  assert.match(UP, /revoke all on function public\.stock_forecast_plan\(uuid, date, integer\) from public, anon;/);
  assert.match(UP, /grant execute on function public\.stock_forecast_plan\(uuid, date, integer\) to authenticated;/);
  assert.match(UP, /perform public\.stock_co__guard\(v_org, null, 'read', array\[p_loc\]\);/);
});

test('stock comes from the function a real sale uses, so any venue\'s own recipes decide it', () => {
  assert.match(UP, /cross join lateral public\.stock_explode_lines\(/);
  assert.match(UP, /cross join lateral public\._stock_explode_made\(p_loc, m\.item, 1, null, '\{\}'::uuid\[\]\) z/);
  assert.match(UP, /si\.supply_mode = 'batches'/);
  assert.equal(/pizza|dough|mozz/i.test(UP.split('create or replace function')[1]), false, 'nothing about one kind of venue in the function');
});

test('the mix is by day of the week per 1,000 of net sales, and a new site blends out of its starting mix over 28 days', () => {
  assert.match(UP, /o\.q \/ sd\.net \* 1000 as r/);
  assert.match(UP, /v_w := case when not v_seed then 1 when coalesce\(v_own, 0\) = 0 then 0 else least\(v_own, 28\) \/ 28\.0 end;/);
  assert.match(UP, /case when se\.r is null then coalesce\(orr\.r, 0\)\s+else v_w \* coalesce\(orr\.r, 0\) \+ \(1 - v_w\) \* se\.r end/);
  assert.match(UP, /v_n integer := least\(greatest\(coalesce\(p_days, 7\), 1\), 14\);/);
});

test('the screen asks once for the week and shows both views', () => {
  const api = fs.readFileSync(new URL('./companyData.js', import.meta.url), 'utf8');
  assert.match(api, /forecastPlan: \(locationId, fromDay, days = 7\) => read\('stock_forecast_plan', \{ p_loc: locationId, p_from: fromDay \|\| null, p_days: days \}\)/);
  const scr = fs.readFileSync(new URL('../../backoffice/sections/purchasing/Forecast.jsx', import.meta.url), 'utf8');
  assert.match(scr, /import \{ planDays, menuRows, stockRows, basisWords, qtyText, weekWords, findRows(, itemNote, addOnWords)? \} from/);
  assert.match(scr, /stockApi\.forecastPlan\(siteId, weekStart, 7\)/);
  assert.match(scr, /label: 'Items by day'/);
  assert.match(scr, /label: 'Stock needed by day'/);
});
