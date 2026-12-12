// node --test: the text of 20270121a_OPS_stock_forecast_plan_test_days.sql and its rollback (5.12.292).
// The behaviour was proved on a local PostgreSQL (12 Dec 2026): a site not open with a starting mix
// and one test sale of 1.00 (no day traded, nothing planned for the open price line, latte 20 a day
// worked out by hand, milk 5 + 0.7 for the soup); an open site where real days are learned and the
// 1.00 day is not; the blend at 2 of 28 days; no sign in refused; the same cases failing on the old
// function; and the rollback giving back 20270120a's text byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270121a_OPS_stock_forecast_plan_test_days.sql');
const DOWN = read('20270121a_OPS_stock_forecast_plan_test_days_ROLLBACK.sql');
const BEFORE = read('20270120a_OPS_stock_forecast_plan.sql');
const fnOf = (sql) => sql.slice(sql.indexOf('create or replace function public.stock_forecast_plan('), sql.indexOf('$function$;') + '$function$;'.length);

test('both files are plain ASCII, refuse any database but Ops, and need 20270120a first', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /Run 20270120a_OPS_stock_forecast_plan\.sql first\. Nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal((sql.match(/create or replace function/g) || []).length, 1);
    assert.equal(/\b(create table|alter table|drop table|drop function|insert into|delete from|update )\b/i.test(sql), false, `${name}: one function, no table, no data`);
    assert.match(sql, /revoke all on function public\.stock_forecast_plan\(uuid, date, integer\) from public, anon;/);
    assert.match(sql, /grant execute on function public\.stock_forecast_plan\(uuid, date, integer\) to authenticated;/);
  }
});

test('a day with almost no sales is not a trading day: under 5% of a normal day', () => {
  assert.match(UP, /select 0\.05 \* coalesce\(/);
  assert.match(UP, /f\.forecast_date >= v_from and f\.forecast_date < v_from \+ 28 and f\.amount > 0/);
  assert.match(UP, /having sum\(s\.net\) > 0 and sum\(s\.net\) >= v_floor/);
  assert.equal((UP.match(/s\.business_day = any\(v_good\)/g) || []).length, 3, 'the usual day, the weekday sales and the item mix all read trading days only');
});

test('only what is on the menu now is planned, from sales and from a starting mix', () => {
  assert.equal((UP.match(/exists \(select 1 from menu_items mi where mi\.id = s\.menu_item_id and mi\.location_id = p_loc::text\)/g) || []).length, 2);
});

test('the rollback is the function of 20270120a, and nothing else in the function moved', () => {
  assert.equal(fnOf(DOWN), fnOf(BEFORE));
  assert.match(UP, /perform public\.stock_co__guard\(v_org, null, 'read', array\[p_loc\]\);/);
  assert.match(UP, /cross join lateral public\.stock_explode_lines\(/);
  assert.match(UP, /v_w := case when not v_seed then 1 when coalesce\(v_own, 0\) = 0 then 0 else least\(v_own, 28\) \/ 28\.0 end;/);
  assert.equal(/pizza|dough|mozz/i.test(fnOf(UP)), false, 'nothing about one kind of venue in the function');
});

test('the screen: each items in units, the week figure says its unit, and a search box on both views', () => {
  const scr = fs.readFileSync(new URL('../../backoffice/sections/purchasing/Forecast.jsx', import.meta.url), 'utf8');
  assert.match(scr, /weekWords\(r\.total, r\.unitWord\)/);
  assert.match(scr, /findRows\(menuRows\(planNow\?\.data\), find\)/);
  assert.match(scr, /findRows\(stockRows\(planNow\?\.data, show\), find\)/);
  assert.match(scr, /type="search"/);
});
