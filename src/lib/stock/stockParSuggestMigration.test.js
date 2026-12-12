// node --test: the text of 20270125a_OPS_stock_par_suggest.sql and its rollback (5.12.297).
// The behaviour was proved on a local PostgreSQL (12 Dec 2026), 15 cases with answers worked out by
// hand: milk needed 2.5 l a day and 5 l on Saturday; deliveries Monday and Thursday give Sun 5,
// Mon 10, Tue 7.5, Wed 5, Thu 15, Fri 12.5, Sat 10; the site's order rules win over the supplier's
// days; no delivery days, no supplier and no need each say why and suggest nothing; the company id
// and the site id give one answer; a site not open yet is worked out from its first forecast day;
// no sign in, another company and an item not at the site refused; rollback and re-apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270125a_OPS_stock_par_suggest.sql');
const DOWN = read('20270125a_OPS_stock_par_suggest_ROLLBACK.sql');

test('both files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
  }
  assert.match(UP, /Run 20270124a_OPS_stock_prep_runouts\.sql first\. Nothing was changed\./);
});

test('it adds one function, changes nothing that exists, and writes nothing', () => {
  assert.equal((UP.match(/create or replace function public\./g) || []).length, 1);
  assert.match(UP, /create or replace function public\.stock_par_suggest\(p_loc uuid, p_item uuid\)/);
  assert.match(UP, /stable security definer/);
  const fn = UP.slice(UP.indexOf('create or replace function'), UP.indexOf('$function$;'));
  assert.equal(/\b(insert into|update |delete from|create table|alter table|drop )\b/i.test(fn), false, 'a read: a suggestion is never saved here');
  assert.match(DOWN, /drop function if exists public\.stock_par_suggest\(uuid, uuid\);/);
  assert.equal(/drop table|drop function if exists public\.stock_(prep|forecast)/.test(DOWN), false);
});

test('only a signed in login in reach of the site may ask', () => {
  assert.match(UP, /perform public\.stock_co__signed_in\(\);/);
  assert.match(UP, /perform public\.stock_co__read_scope\(v_org, array\[p_loc\]\);/);
  assert.match(UP, /revoke all on function public\.stock_par_suggest\(uuid, uuid\) from public, anon;/);
  assert.match(UP, /grant execute on function public\.stock_par_suggest\(uuid, uuid\) to authenticated;/);
});

test('the rule: the forecast need by weekday, up to the next delivery plus the delivery day', () => {
  assert.match(UP, /v_plan := public\.stock_forecast_plan_core\(p_loc, v_from, 14\);/);
  assert.match(UP, /from stock_order_rules r where r\.location_id = p_loc and r\.supplier_id = v_sup/);
  assert.match(UP, /jsonb_array_elements_text\(case when jsonb_typeof\(to_jsonb\(s\.delivery_days\)\) = 'array'/, 'delivery_days is jsonb on live');
  assert.match(UP, /exit when v_j = any\(v_dows\);/);
  assert.match(UP, /when not v_any then 'no_need' when v_sup is null then 'no_supplier' when v_dows is null then 'no_delivery_days'/);
  const fn = UP.slice(UP.indexOf('create or replace function'));
  assert.equal(/pizza|dough|mozz|flour/i.test(fn), false, 'nothing about one kind of venue');
});

test('the screen: a Suggest button on the Par by day sheet that only fills the boxes', () => {
  const api = fs.readFileSync(new URL('./companyData.js', import.meta.url), 'utf8');
  assert.match(api, /parSuggest: \(locationId, itemId\) => read\('stock_par_suggest', \{ p_loc: locationId, p_item: itemId \}\)/);
  const pop = fs.readFileSync(new URL('../../backoffice/sections/stock/items/ParByWeekdayPopover.jsx', import.meta.url), 'utf8');
  assert.match(pop, /Suggest from the forecast/);
  assert.match(pop, /if \(s\.typed\) setTyped\(s\.typed\);/);
  assert.equal(/onSave\?\.\(/.test(pop.slice(pop.indexOf('const suggest'), pop.indexOf('const save'))), false, 'suggesting never saves');
  const tab = fs.readFileSync(new URL('../../backoffice/sections/stock/items/ItemSitesTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /onSuggest=\{\(\) => stockApi\.parSuggest\(m\.siteId, item\.id\)\}/);
});
