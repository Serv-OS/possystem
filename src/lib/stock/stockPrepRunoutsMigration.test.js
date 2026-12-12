// node --test: the text of 20270124a_OPS_stock_prep_runouts.sql and its rollback (5.12.296).
// The behaviour was proved on a local PostgreSQL (12 Dec 2026): the 41 earlier cases of the forecast
// plan and the prep plan give the same answers on the split functions; the screens' answers equal
// the bodies' answers; an owner and anon are refused the run outs and both bodies (by grant, and the
// run outs by the check inside too); the service role gets the site that makes in batches and
// nothing for the others; soup holding 5 l that needs 7 l runs out today, make 10; 100 l on hand
// gives no rows; made 2 days ahead is short today and tomorrow and late; the rollback gives back
// both functions byte for byte and is safe to run twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270124a_OPS_stock_prep_runouts.sql');
const DOWN = read('20270124a_OPS_stock_prep_runouts_ROLLBACK.sql');
const fnOf = (sql, name) => { const i = sql.indexOf(`create or replace function public.${name}(`); return i < 0 ? '' : sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length); };

test('both files are plain ASCII, refuse any database but Ops, and need the plans first', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /Run 20270120a to 20270123a \(the forecast plan and the prep plan\) first\. Nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal(/\b(create table|alter table|drop table|insert into|delete from|update )\b/i.test(sql), false, `${name}: functions only, no table, no data`);
  }
});

test('the two bodies are the live functions word for word, less the sign in check', () => {
  const fcBody = fnOf(UP, 'stock_forecast_plan_core'), ppBody = fnOf(UP, 'stock_prep_plan_core');
  const fcWas = fnOf(read('20270121a_OPS_stock_forecast_plan_test_days.sql'), 'stock_forecast_plan');
  const ppWas = fnOf(read('20270123a_OPS_stock_prep_plan_from.sql'), 'stock_prep_plan');
  assert.equal(fcBody, fcWas.replace('public.stock_forecast_plan(', 'public.stock_forecast_plan_core(').replace("  perform public.stock_co__guard(v_org, null, 'read', array[p_loc]);\n", ''));
  assert.equal(ppBody, ppWas.replace('public.stock_prep_plan(', 'public.stock_prep_plan_core(').replace('  perform public.stock_co__signed_in();\n', '')
    .replace('  perform public.stock_co__read_scope(v_org, array[p_loc]);\n', '').replace('public.stock_forecast_plan(p_loc, v_from, v_h)', 'public.stock_forecast_plan_core(p_loc, v_from, v_h)'));
  assert.equal(/stock_co__(guard|signed_in|read_scope)/.test(fcBody + ppBody), false);
});

test('the screens keep the same check: sign in and reach first, then the body', () => {
  const fc = fnOf(UP, 'stock_forecast_plan'), pp = fnOf(UP, 'stock_prep_plan');
  assert.match(fc, /perform public\.stock_co__guard\(v_org, null, 'read', array\[p_loc\]\);\n {2}return public\.stock_forecast_plan_core\(p_loc, p_from, p_days\);/);
  assert.match(pp, /perform public\.stock_co__signed_in\(\);/);
  assert.match(pp, /perform public\.stock_co__read_scope\(v_org, array\[p_loc\]\);\n {2}return public\.stock_prep_plan_core\(p_loc, p_days, p_from\);/);
  assert.ok(pp.indexOf('stock_co__signed_in') < pp.indexOf('stock_prep_plan_core'), 'the check comes before the body');
  assert.match(UP, /grant execute on function public\.stock_forecast_plan\(uuid, date, integer\) to authenticated;/);
  assert.match(UP, /grant execute on function public\.stock_prep_plan\(uuid, integer, date\) to authenticated;/);
});

test('the server only: no browser role may call the bodies or the run outs, and the run outs check inside too', () => {
  for (const sig of ['stock_forecast_plan_core(uuid, date, integer)', 'stock_prep_plan_core(uuid, integer, date)', 'stock_prep_runouts(uuid[])']) {
    assert.ok(UP.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig);
  }
  assert.match(UP, /grant execute on function public\.stock_prep_runouts\(uuid\[\]\) to service_role;/);
  assert.equal(/grant execute on function public\.stock_(forecast_plan_core|prep_plan_core|prep_runouts)\([^)]*\) to (authenticated|anon|public)/.test(UP), false);
  const ro = fnOf(UP, 'stock_prep_runouts');
  assert.match(ro, /if coalesce\(auth\.role\(\), ''\) <> 'service_role' then\n {4}raise exception 'Not allowed\.' using errcode = '42501';/);
  assert.match(ro, /exception when others then/, 'one site in trouble never stops the others');
  assert.equal(/\b(insert|update|delete)\b/i.test(ro), false, 'it reads, it writes nothing');
});

test('the rollback puts both functions back as they were and takes the three new ones away', () => {
  assert.equal(fnOf(DOWN, 'stock_forecast_plan'), fnOf(read('20270121a_OPS_stock_forecast_plan_test_days.sql'), 'stock_forecast_plan'));
  assert.equal(fnOf(DOWN, 'stock_prep_plan'), fnOf(read('20270123a_OPS_stock_prep_plan_from.sql'), 'stock_prep_plan'));
  for (const sig of ['stock_prep_runouts(uuid[])', 'stock_prep_plan_core(uuid, integer, date)', 'stock_forecast_plan_core(uuid, date, integer)']) assert.ok(DOWN.includes(`drop function if exists public.${sig};`), sig);
});
