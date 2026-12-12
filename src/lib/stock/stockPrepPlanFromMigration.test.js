// node --test: the text of 20270123a_OPS_stock_prep_plan_from.sql and its rollback (5.12.294).
// The behaviour was proved on a local PostgreSQL (12 Dec 2026): the 27 cases of 20270122a give the
// same answers on the new function; a site that opens on 18 Jan shows nothing from today and its
// opening week from 18 Jan (worked out by hand, on what is on hand now, the whole first day, no
// Done tick); prep days follow the weekdays of the week looked at; a day set by hand sits on the
// right day; today given equals today left out; yesterday and over 400 days ahead refused; no sign
// in, no reach and another company refused; the rollback gives back 20270122a's text byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270123a_OPS_stock_prep_plan_from.sql');
const DOWN = read('20270123a_OPS_stock_prep_plan_from_ROLLBACK.sql');
const BEFORE = read('20270122a_OPS_stock_prep_plan.sql');
const planOf = (sql) => { const i = sql.indexOf('create or replace function public.stock_prep_plan('); return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length); };

test('both files are plain ASCII, refuse any database but Ops, and need 20270122a first', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /Run 20270122a_OPS_stock_prep_plan\.sql first\. Nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal((sql.match(/create or replace function/g) || []).length, 1);
    assert.equal(/\b(create table|alter table|drop table|insert into|delete from|update )\b/i.test(sql), false, `${name}: one function, no table, no data`);
  }
});

test('one function at a time: the old one is dropped in the same step, so a call is never ambiguous', () => {
  assert.match(UP, /drop function if exists public\.stock_prep_plan\(uuid, integer\);/);
  assert.match(UP, /create or replace function public\.stock_prep_plan\(p_loc uuid, p_days integer default 7, p_from date default null\)/);
  assert.match(UP, /revoke all on function public\.stock_prep_plan\(uuid, integer, date\) from public, anon;/);
  assert.match(UP, /grant execute on function public\.stock_prep_plan\(uuid, integer, date\) to authenticated;/);
  assert.match(DOWN, /drop function if exists public\.stock_prep_plan\(uuid, integer, date\);/);
  assert.match(DOWN, /grant execute on function public\.stock_prep_plan\(uuid, integer\) to authenticated;/);
  assert.equal(planOf(DOWN), planOf(BEFORE), 'the rollback is the function of 20270122a');
});

test('the first day: today when it is not given, never the past, and every day counts from it', () => {
  const fn = planOf(UP);
  assert.match(fn, /v_from := coalesce\(p_from, v_today\);/);
  assert.match(fn, /if v_from < v_today or v_from > v_today \+ 400 then/);
  assert.match(fn, /v_fp := public\.stock_forecast_plan\(p_loc, v_from, v_h\);/);
  assert.match(fn, /v_share := case when v_from = v_today then coalesce\(v_share, 1\) else 1 end;/);
  assert.match(fn, /t\.business_day = v_today and v_from = v_today and t\.recipe_id = m\.recipe_id/);
  assert.equal(/v_today \+/.test(fn.replace('v_today + 400', '')), false, 'no day still counts from today');
  assert.match(fn, /'from', v_from, 'ahead', v_from - v_today/);
  assert.match(fn, /perform public\.stock_co__read_scope\(v_org, array\[p_loc\]\);/);
});

test('the screen asks for a later week only when one is picked, and never shows today\'s list for it', () => {
  const api = fs.readFileSync(new URL('./companyData.js', import.meta.url), 'utf8');
  assert.match(api, /from \? \{ p_loc: locationId, p_days: days, p_from: from \} : \{ p_loc: locationId, p_days: days \}/);
  const scr = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepList.jsx', import.meta.url), 'utf8');
  assert.match(scr, /if \(from && p\.error\) return \{[^}]*aheadFailed: true \};/);
  assert.match(scr, /aria-label="Start the plan from"/);
  assert.match(scr, /const shown = ahead \? 'week' : view;/);
  assert.match(scr, /canChange\(d\) \? \(/);
});
