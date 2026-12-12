// node --test: the text of 20270122a_OPS_stock_prep_plan.sql and its rollback (5.12.293).
// The behaviour was proved on a local PostgreSQL (12 Dec 2026), 27 cases with answers worked out by
// hand on a site that makes soup in 10 l batches and uses 7 l a day: whole batches less what is on
// hand; made 1 day ahead on Monday and Thursday (30 on Monday, 20 on Thursday, short until it can be
// ready); keeps for 2 days (never more than it keeps, Wednesday short by 1); a person's amount for a
// day sticks, says who, moves the days after it, and goes back to suggested; today scaled by the
// sales already taken; a fixed schedule and a planned batch count first; the Done tick shows; no
// sign in, no reach, another company, bad values and a direct table read all refused; rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270122a_OPS_stock_prep_plan.sql');
const DOWN = read('20270122a_OPS_stock_prep_plan_ROLLBACK.sql');

test('both files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
  }
  assert.match(UP, /Run 20270120a and 20270121a \(stock_forecast_plan\) first\. Nothing was changed\./);
});

test('it only adds: two tables and three functions, safe to run twice, nothing that exists is changed', () => {
  assert.equal((UP.match(/create table if not exists public\./g) || []).length, 2);
  assert.equal((UP.match(/create or replace function public\./g) || []).length, 3);
  for (const fn of ['stock_prep_plan\\(p_loc uuid, p_days integer default 7\\)', 'stock_prep_rule_save\\(', 'stock_prep_plan_set\\(']) assert.match(UP, new RegExp(`create or replace function public\\.${fn}`));
  const rest = UP.replace(/alter table public\.stock_prep_(rules|plan_changes) enable row level security;/g, '');
  assert.equal(/\b(alter table|drop table|drop function|pg_get_functiondef\('public\.stock_(?!forecast_plan))/i.test(rest), false);
  assert.equal(/create or replace function public\.(stock_prep_list|stock_prep_tick|stock_forecast_plan)\b/.test(UP), false, 'the prep list, the tick and the forecast plan are not replaced');
  for (const gone of ['stock_prep_plan(uuid, integer)', 'stock_prep_rule_save(uuid, uuid, integer, integer[], text)', 'stock_prep_plan_set(uuid, uuid, date, numeric, text)']) assert.ok(DOWN.includes(`drop function if exists public.${gone};`), gone);
  assert.match(DOWN, /drop table if exists public\.stock_prep_plan_changes;/);
  assert.match(DOWN, /drop table if exists public\.stock_prep_rules;/);
});

test('the two tables are closed: only the functions touch them, and only a signed in login in reach may call those', () => {
  for (const t of ['stock_prep_rules', 'stock_prep_plan_changes']) {
    assert.ok(UP.includes(`alter table public.${t} enable row level security;`), t);
    assert.ok(UP.includes(`revoke all on table public.${t} from public, anon, authenticated;`), t);
  }
  assert.equal((UP.match(/revoke all on function public\.stock_prep_\w+\([^)]*\) from public, anon;/g) || []).length, 3);
  assert.equal((UP.match(/grant execute on function public\.stock_prep_\w+\([^)]*\) to authenticated;/g) || []).length, 3);
  assert.equal((UP.match(/perform public\.stock_co__signed_in\(\);/g) || []).length, 3);
  assert.match(UP, /perform public\.stock_co__read_scope\(v_org, array\[p_loc\]\);/);
  assert.equal((UP.match(/public\.stock_co__guard\(v_org, public\.stock_co__section\(p_section, array\['produce', 'inventory'\]\), 'site_facts', array\[p_loc\]\)/g) || []).length, 2);
});

test('the plan is the forecast through the recipes, for any venue', () => {
  assert.match(UP, /v_fp := public\.stock_forecast_plan\(p_loc, v_today, v_h\);/);
  assert.match(UP, /si\.supply_mode = 'batches'/);
  assert.match(UP, /public\.stock_qty_to_base\(r\.yield_qty, r\.yield_unit, si\.site_item_id\)/);
  const fns = UP.slice(UP.indexOf('create or replace function'));
  assert.equal(/pizza|dough|mozz|sauce/i.test(fns), false, 'nothing about one kind of venue in the functions');
});

test('the rules of the plan: whole batches, made ahead, never more than it keeps, a person\'s amount wins', () => {
  assert.match(UP, /ceil\(v_gap \/ m\.batch - 0\.000001\) \* m\.batch/);
  assert.match(UP, /v_r := k \+ m\.lead;/);
  assert.match(UP, /if m\.keeps is not null then v_to := least\(v_to, v_r \+ m\.keeps - 1\); end if;/);
  assert.match(UP, /v_mk := case when v_chg \? k::text then \(v_chg -> k::text ->> 'qty'\)::numeric else v_sg end;/);
  assert.match(UP, /'late', v_ro is not null and \(v_first is null or v_ro < v_first\)/);
  assert.match(UP, /set qty = excluded\.qty, set_by = excluded\.set_by, set_by_name = excluded\.set_by_name, set_at = now\(\);/);
  assert.match(UP, /delete from stock_prep_plan_changes c where c\.location_id = p_loc and c\.recipe_id = v_id and c\.make_day = p_day;/);
});

test('the screen reads the plan first and falls back to today\'s list on a database without it', () => {
  const api = fs.readFileSync(new URL('./companyData.js', import.meta.url), 'utf8');
  assert.match(api, /prepPlan: \(locationId, days = 7, from = null\) => read\('stock_prep_plan', from \? \{ p_loc: locationId, p_days: days, p_from: from \} : \{ p_loc: locationId, p_days: days \}\)/);
  assert.match(api, /prepRuleSave: \(locationId, recipeId, leadDays, prepDays, section = 'produce'\) => save\('stock_prep_rule_save', \{ p_loc: locationId, p_recipe: recipeId, p_lead_days: leadDays, p_prep_days: prepDays, p_section: section \}\)/);
  assert.match(api, /prepPlanSet: \(locationId, recipeId, day, qty, section = 'produce'\) => save\('stock_prep_plan_set', \{ p_loc: locationId, p_recipe: recipeId, p_day: day, p_qty: qty, p_section: section \}\)/);
  const scr = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepList.jsx', import.meta.url), 'utf8');
  assert.match(scr, /const p = await stockApi\.prepPlan\(siteId, 7, from \|\| null\);/);
  assert.match(scr, /if \(!p\.needsUpdate\) return/);
  assert.match(scr, /const r = await stockApi\.prepList\(siteId\);/);
  assert.match(scr, /label: 'Next 7 days'/);
  assert.match(scr, /Back to suggested/);
});
