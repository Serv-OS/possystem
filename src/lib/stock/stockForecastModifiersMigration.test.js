// node --test: the text of 20270127a_OPS_stock_forecast_modifiers.sql and its rollback (the stock forecast
// counts add ons). The behaviour was proved on a local PostgreSQL 17 with the live function bodies cut word
// for word from the migrations (supabase/tests/forecast_modifiers/run.mjs, 64 cases, 14 Dec 2026): the
// worked example (Margherita 100 on Fridays, 30 with Extra mozzarella: 30 Extra mozzarella and 60 oz more
// Shred mozzarella on the next Friday); a removed add on and an instruction count nothing; the replace
// rule swaps the ingredient and its option takes nothing of its own; remove wins over replace on one line;
// 150 mixed orders over five order types give exactly what the sale took, item by item; the prep plan gets
// the add ons; a site with no add ons answers word for word as before; a young site blends an item over
// every order type as the screen says (20 Margheritas a day where its own sales and its starting mix both
// say 20, not 35), spread over its own order types, and every stock item is the sale's take of the same
// orders, on the weekdays it has not traded yet too (20 there 3 days in, not 17.86); a check with no
// order type is planned as dine in, as the sale takes it (the plates only dine in takes); every stock
// item's From add ons part covers what add ons take through made items too (the need less it is the need
// before, to 4 places); the job, the refusals, the rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270127a_OPS_stock_forecast_modifiers.sql');
const DOWN = read('20270127a_OPS_stock_forecast_modifiers_ROLLBACK.sql');
const WAS = read('20270124a_OPS_stock_prep_runouts.sql');
const fnOf = (sql, name, kind = 'function') => {
  const i = sql.indexOf(`create or replace ${kind} public.${name}(`);
  return i < 0 ? '' : sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length);
};
const NORM = read('20261018c_OPS_central_stock_depletion.sql');
const CORE = fnOf(UP, 'stock_forecast_plan_core');
const CORE_WAS = fnOf(WAS, 'stock_forecast_plan_core');
const REBUILD = fnOf(UP, 'stock_forecast_addons_rebuild');
const RUN = fnOf(UP, 'stock_forecast_addons_run', 'procedure');

test('both files are plain ASCII, refuse any database but Ops, and need the forecast and its runs first', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /Run 20270120a to 20270125a \(the forecast plan, the prep plan and the run out notes\) first\. Nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
  }
  assert.match(UP, /pg_cron is not there \(cron\.schedule\)\. Nothing was changed\./);
});

test('nothing a sale runs is changed: no take off, no drain, no sales day total, no trigger, no existing table', () => {
  const made = [...UP.matchAll(/create or replace (function|procedure) public\.([a-z_0-9]+)\(/g)].map((m) => m[2]).sort();
  assert.deepEqual(made, ['_stock_forecast_addons_catch_up', 'stock_forecast_addons_rebuild', 'stock_forecast_addons_run', 'stock_forecast_plan_core']);
  assert.equal(/\bcreate (or replace )?trigger\b/i.test(UP), false, 'no trigger');
  const altered = [...UP.matchAll(/alter table (public\.[a-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(altered)].sort(), ['public.stock_forecast_addon_built', 'public.stock_forecast_addon_days'], 'only the new tables');
  assert.equal(/\b(update|delete from|insert into) (public\.)?(closed_checks|sales_day_sums|stock_outbox|stock_sale_takes|inventory_items)\b/i.test(UP), false, 'no write to a sale table');
  // the writer only reads finished orders
  assert.match(REBUILD, /from closed_checks c\n/);
  assert.equal(/\b(update|delete from|insert into) closed_checks\b/i.test(REBUILD), false);
});

test('the forecast body is the 20270124a body with the add ons added and the two item mix faults mended, and nothing else moved', () => {
  assert.ok(CORE && CORE_WAS);
  // every line of the old body is in the new one, in order, except these deliberate changes
  const changed = new Set([
    // a check with no order type: read as a sale takes it (dine in), not as 'unknown'
    '    select s.menu_item_id as mid, public.stock_norm_order_type(s.order_type) as ot,',
    // a new site's blend: per item over every order type, then spread over its own order types; on a weekday
    // it has not traded yet, its own rates read over every trading day (rd -1), not as 0
    '    select o.mid, o.ot from own_rate o union select s.mid, s.ot from seed s',
    '    select x.k, x.dow, x.amount from jsonb_to_recordset(v_days) as x(k integer, dow integer, amount numeric)',
    '                       else v_w * coalesce(orr.r, 0) + (1 - v_w) * se.r end) * d.amount / 1000, 3) as q',
    '      left join own_rate orr on orr.mid = kx.mid and orr.ot = kx.ot and orr.dow = d.dow',
    '      left join seed se on se.mid = kx.mid and se.ot = kx.ot',
    // the add ons
    "           'direct', t.direct, 'via', t.via, 'total', t.total)",
    '    left join stock_co_item_sites si on si.site_item_id = i.id and si.location_id = p_loc;',
    '  -- items forecast to sell that no recipe takes any stock for (the most sold first)',
    "    from (select m from jsonb_array_elements(v_menu) m where not (m ->> 'has_recipe')::boolean limit 20) z;",
    "    'basis', jsonb_build_object('own_days', coalesce(v_own, 0), 'window_days', v_win, 'seed', v_seed, 'own_weight', round(v_w, 3), 'add_ons', false, 'quiet_day_floor', round(v_floor, 2)),",
  ]);
  const oldLines = CORE_WAS.split('\n'), newLines = CORE.split('\n');
  let j = 0;
  const skipped = [];
  for (const line of oldLines) {
    const at = newLines.indexOf(line, j);
    if (at < 0 || changed.has(line)) { skipped.push(line); continue; }
    j = at + 1;
  }
  assert.deepEqual(skipped, [...changed], 'only the eleven lines named above differ from the old body');
  assert.match(CORE, /'direct', t\.direct, 'via', t\.via, 'total', t\.total\)\n\s+-- 20270127a: how much of the need the add ons take, straight and through made items \(below 0\n\s+-- where an option swaps this item out\)\n\s+\|\| case when ad\.am is not null then jsonb_build_object\('add_ons', ad\.am\) else '\{\}'::jsonb end/);
  // each forecast row is as it was: one figure per day, item and order type, nothing beside it
  assert.match(CORE, /select coalesce\(jsonb_agg\(jsonb_build_object\('k', q\.k, 'mid', q\.mid, 'ot', q\.ot, 'q', q\.q\)\), '\[\]'::jsonb\)\n\s+into v_qty from q where q\.q > 0;/);
  assert.match(CORE, /'add_ons', true, 'add_on_days', coalesce\(v_adays, 0\)/);
  assert.match(CORE, /where not \(m ->> 'has_recipe'\)::boolean and not coalesce\(\(m ->> 'add_on'\)::boolean, false\) limit 20/);
});

test('same settings as before: definer, stable, its search path, closed to anon and a signed in login', () => {
  assert.match(CORE, /^create or replace function public\.stock_forecast_plan_core\(p_loc uuid, p_from date default null, p_days integer default 7\)\n returns jsonb\n language plpgsql\n stable security definer\n set search_path to 'public', 'pg_temp'\n/);
  assert.ok(UP.includes('revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;'));
  for (const sig of ['stock_forecast_addons_rebuild(uuid, date, date)', '_stock_forecast_addons_catch_up(uuid)']) {
    assert.ok(UP.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig);
  }
  assert.ok(UP.includes('revoke all on procedure public.stock_forecast_addons_run(integer) from public, anon, authenticated;'));
  assert.equal(/grant [a-z, ]+ on (function|procedure|table) public\.(stock_forecast_addon|stock_forecast_plan_core|_stock_forecast)/i.test(UP), false, 'nothing new is granted');
  assert.equal(/create or replace function public\.stock_forecast_plan\(/.test(UP), false, 'the screen function (its sign in check and grant) is not touched');
  assert.match(REBUILD, /in \('authenticated', 'anon'\) then\n\s+raise exception 'Add on counts are made by the hourly stock job only\.'/);
});

test('the two new tables are closed: row level security on, every grant taken away; the rollback drops them', () => {
  for (const t of ['stock_forecast_addon_days', 'stock_forecast_addon_built']) {
    assert.match(UP, new RegExp(`create table if not exists public\\.${t} \\(`));
    assert.ok(UP.includes(`alter table public.${t} enable row level security;`), t);
    assert.ok(UP.includes(`revoke all on table public.${t} from public, anon, authenticated, service_role;`), t);
    assert.ok(DOWN.includes(`drop table if exists public.${t};`), t);
  }
  assert.match(UP, /primary key \(location_id, business_day, menu_item_id, order_type, kind, key\)/, 'the forecast reads it by site and day: the key');
});

test('the count reads the orders the sales day totals read, and each add on as the sale take off does', () => {
  assert.match(REBUILD, /where c\.location_id = p_location::text and c\.closed_at >= v_lo and c\.closed_at < v_hi/, 'by the site and close time index');
  assert.match(REBUILD, /and not \(c\.voided is true or coalesce\(c\.status, ''\) in \('void', 'voided'\)\)\n\s+and not public\._sales_is_demo\(c\.id\)/);
  assert.match(REBUILD, /coalesce\(c\.order_type, 'unknown'\) as ot/, 'the order type as the sales day totals store it');
  assert.match(REBUILD, /where jsonb_typeof\(o\.l\) = 'object' and not public\.stock_js_truthy\(o\.l -> 'voided'\)/);
  assert.match(REBUILD, /and not public\.stock_js_truthy\(md -> 'removed'\)/, 'a removed add on is left out');
  assert.match(REBUILD, /'x', public\.stock_js_truthy\(md -> '_instruction'\)/);
  assert.match(REBUILD, /where e\.v ->> 'i' is not null and not \(e\.v ->> 'x'\)::boolean and \(e\.v ->> 'q'\)::numeric > 0/, 'a unit: a menu item, not an instruction, above 0 (rule R2)');
  assert.match(REBUILD, /where l\.mid is not null and l\.q > 0/);
});

test('the forecast counts add ons over the same trading days, by weekday, through the function a real sale uses', () => {
  assert.match(CORE, /a\.business_day = any\(v_good\) and a\.kind in \('p', 'u'\)/, 'the same days as the item mix');
  assert.match(CORE, /left join pd pw on pw\.mid = q\.mid and pw\.ot = q\.ot and pw\.dw = dd\.dow\n\s+left join pd pa on pa\.mid = q\.mid and pa\.ot = q\.ot and pa\.dw = -1/, 'that weekday, else every counted day');
  assert.match(CORE, /cross join lateral public\.stock_explode_lines\(p_loc, \(select jsonb_agg\(ln\.l\) from ln where ln\.ot = o\.ot\), o\.ot, 'qty'\) e/, 'one call per order type');
  assert.equal((CORE.match(/public\.stock_explode_lines\(/g) || []).length, 2, 'the items, and the add ons: no call per item');
  assert.match(CORE, /join stock_co_option_rule_sites rs on rs\.rule_id = ru\.id and rs\.location_id = p_loc and rs\.site_modifier_id is not null/, 'the take off\'s own rule match');
  assert.match(CORE, /select pk\.k, pc\.item, pk\.q \* pc\.c \/ pk\.p/, 'one division per item, order type and day');
  assert.match(CORE, /select s\.mid, s\.ot, s\.ro, s\.dw, d\.item, -\(s\.n \* d\.u\) from sn s join du d/, 'a rule line in place of the item\'s own take');
  assert.match(CORE, /el\.i in \(select mn\.id from mn\)|a\.key in \(select mn\.id from mn\)/, 'only add ons on the menu now');
  assert.equal(/pizza|dough|mozz/i.test(CORE), false, 'nothing about one kind of venue in the function');
});

test('a young site: an item is blended over every order type, as the screen says, then spread over its own order types', () => {
  // the starting mix row says nothing of order types: its dine in row is only for an item with no sales of its own yet
  assert.match(CORE, /select s\.menu_item_id as mid, 'dine-in'::text as ot, s\.per_1000 as r from stock_forecast_seed s/);
  assert.match(CORE, /select o\.mid, o\.ot from own_rate o union select s\.mid, s\.ot from seed s where not exists \(select 1 from own o where o\.mid = s\.mid\)/);
  // the item's own rate that weekday over every order type, and its order type mix over every trading day
  assert.match(CORE, /\), own_day as \(\n(\s+--[^\n]*\n)*\s+select o\.mid, o\.dow, sum\(o\.r\) as r from own_rate o group by 1, 2\n/);
  assert.match(CORE, /\), own_mix as \(\n(\s+--[^\n]*\n)*\s+select o\.mid, o\.ot, sum\(o\.q\) \/ sum\(sum\(o\.q\)\) over \(partition by o\.mid\) as f from own o group by 1, 2\n/);
  // v_w x its own rate + (1 - v_w) x the starting mix, the second spread as it sells that weekday, else over
  // every trading day, else as dine in; an item the starting mix never had at its own rate in full, as before
  assert.match(CORE, /round\(\(case when se\.r is null then coalesce\(orr\.r, 0\)\n\s+else v_w \* coalesce\(orr\.r, 0\)\n\s+\+ \(1 - v_w\) \* se\.r \* case when od\.r > 0 then coalesce\(orr\.r, 0\) \/ od\.r else coalesce\(om\.f, 1\) end end\) \* d\.amount \/ 1000, 3\) as q/);
  assert.match(CORE, /left join own_rate orr on orr\.mid = kx\.mid and orr\.ot = kx\.ot and orr\.dow = d\.rd\n\s+left join seed se on se\.mid = kx\.mid\n\s+left join own_day od on od\.mid = kx\.mid and od\.dow = d\.rd\n\s+left join own_mix om on om\.mid = kx\.mid and om\.ot = kx\.ot\n/);
  // a weekday a new site with a starting mix has not traded yet: its own share is not known there yet, not 0,
  // so its own rates are read over every trading day (rd -1; 17.86 Margheritas 3 days in where both said 20).
  // Only while a site with a starting mix is new: a site with no starting mix, and a weekday traded, as before.
  assert.match(CORE, /select o\.mid, o\.ot, o\.dow, o\.q \/ sd\.net \* 1000 as r from own o join sdow sd on sd\.dow = o\.dow\n\s+union all\n(\s+--[^\n]*\n)*\s+select o\.mid, o\.ot, -1, sum\(o\.q\) \/ \(select sum\(sd\.net\) from sdow sd\) \* 1000 from own o where v_seed and v_w < 1 group by 1, 2\n/);
  assert.match(CORE, /case when v_seed and v_w < 1 and not exists \(select 1 from sdow sd where sd\.dow = x\.dow\) then -1 else x\.dow end as rd\n/);
  assert.equal(/\b(orr|od)\.dow = d\.dow\b/.test(CORE), false, 'the item rates are read by rd, never by the plan day\'s own weekday alone');
  // no row is split in two any more: both shares go at the rate of the row's own order type
  assert.equal(/\bq\.s\b|\bq\.part\b|'s', q\.s/.test(CORE), false, 'no starting mix share of its own');
  // a forecast row's count: its own order type that weekday, else every counted day, else the item over every
  // order type ('') that weekday, else every counted day
  assert.match(CORE, /case when coalesce\(pw\.n, pa\.n\) is not null then q\.ot else '' end as ro,/, 'an own count always wins');
  assert.match(CORE, /case when pw\.n is not null then pw\.dw when pa\.n is not null then pa\.dw when xw\.n is not null then xw\.dw else xa\.dw end as dw,\n\s+coalesce\(pw\.n, pa\.n, xw\.n, xa\.n\) as p\n\s+from qk q\n/);
  assert.match(CORE, /left join pd xw on xw\.mid = q\.mid and xw\.ot = '' and xw\.dw = dd\.dow\n\s+left join pd xa on xa\.mid = q\.mid and xa\.ot = '' and xa\.dw = -1\n\s+where coalesce\(pw\.n, pa\.n, xw\.n, xa\.n\) is not null\n/);
  // the rows over every order type only for the items forecast under an order type they have no count of their own for
  assert.match(CORE, /select distinct q\.mid from qk q\n\s+where not exists \(select 1 from sd where sd\.t = 'p' and sd\.mid = q\.mid and sd\.ot = q\.ot\)/);
  assert.equal((CORE.match(/select sd\.t, sd\.mid, '', (sd\.dw|-1), sd\.i, sd\.rsig, sum\(sd\.n\), bool_or\(sd\.br\) from sd\n\s+where sd\.mid in \(select nf\.mid from nf\)/g) || []).length, 2);
  // the counts it goes by, with the take through the forecast row's own order type (r.ot), not the count's (ro)
  assert.match(CORE, /select s\.t, s\.mid, r\.ot, s\.ot as ro, s\.dw, s\.i, s\.rsig, case when s\.t = 'r' then md5\(s\.rsig::text\) end as sk, s\.n, s\.br\n\s+from st s\n\s+join \(select distinct pk\.mid, pk\.ot, pk\.ro, pk\.dw from pk\) r on r\.mid = s\.mid and r\.ro = s\.ot and r\.dw = s\.dw/);
  assert.match(CORE, /from pk join sn s on s\.t = 'c' and s\.mid = pk\.mid and s\.ot = pk\.ot and s\.ro = pk\.ro and s\.dw = pk\.dw/);
  assert.match(CORE, /from pk join pc on pc\.mid = pk\.mid and pc\.ot = pk\.ot and pc\.ro = pk\.ro and pc\.dw = pk\.dw/);
  assert.match(CORE, /select y\.mid, y\.ot, y\.ro, y\.dw, y\.item, sum\(y\.c\) as c/);
  // '' can never be a real order type: the order type rule makes a blank one dine in
  assert.match(NORM, /select case when p is null or btrim\(p\) = '' then 'dine-in'/);
});

test('a check with no order type is planned as a sale takes it: dine in', () => {
  // a sale passes the check's own order type, none included, and the take off makes none or a blank one dine in
  const DRAIN = read('20261023a_OPS_stock_drainer_v2.sql');
  assert.match(DRAIN, /public\.stock_line_applies\(x\.order_types, public\.stock_norm_order_type\(p_order_type\),/);
  assert.match(DRAIN, /v_ot := c\.order_type;/);
  // the sales day totals (and the add on counts) keep a check with no order type as 'unknown'
  const SUMS = read('20261029a_OPS_reports_align.sql');
  const sums = SUMS.slice(SUMS.indexOf('create or replace function public.sales_day_sums_rebuild('), SUMS.indexOf('create or replace function public.sales_day_sums_check('));
  assert.match(sums, /coalesce\(c\.order_type, 'unknown'\) as ot,/);
  assert.match(REBUILD, /coalesce\(c\.order_type, 'unknown'\) as ot/);
  // so the forecast reads 'unknown' as no order type, in the item mix and in the add on counts, and nowhere else
  const norms = CORE.match(/public\.stock_norm_order_type\([^)]*\)\)?/g) || [];
  assert.deepEqual(norms, ["public.stock_norm_order_type(nullif(s.order_type, 'unknown'))", "public.stock_norm_order_type(nullif(o.rot, 'unknown'))"]);
});

test('From add ons covers what add ons take through made items too (Garlic in a garlic sauce made in batches)', () => {
  // the add on stock goes through the same made item coefficients as 'via', after 'via' itself
  const via = CORE.indexOf('    into v_via\n');
  const addVia = CORE.indexOf('      into v_addvia\n');
  assert.ok(via > 0 && addVia > via, 'worked out after via, from the same v_coef');
  assert.match(CORE, /if v_add <> '\[\]'::jsonb then\n\s+with recursive base as \(\n\s+select x\.made, x\.comp, x\.c from jsonb_to_recordset\(v_coef\) as x\(made uuid, comp uuid, c numeric\)/);
  assert.match(CORE, /from \(select a\.k, cl\.comp as item, sum\(a\.q \* cl\.c\) as q\n\s+from jsonb_to_recordset\(v_add\) as a\(k integer, item uuid, q numeric\)\n\s+join cl on cl\.made = a\.item\n\s+group by 1, 2\) z\n\s+where z\.q <> 0;/);
  // and the 'add_ons' map of a stock item is both parts together
  assert.match(CORE, /from \(select a\.k, a\.item, a\.q from jsonb_to_recordset\(v_add\) as a\(k integer, item uuid, q numeric\)\n\s+union all\n\s+select v\.k, v\.item, v\.q from jsonb_to_recordset\(v_addvia\) as v\(k integer, item uuid, q numeric\)\) y/);
  assert.match(CORE, /v_addvia jsonb := '\[\]';/);
  // the screen's hint says so
  const scr = fs.readFileSync(new URL('../../backoffice/sections/purchasing/Forecast.jsx', import.meta.url), 'utf8');
  assert.match(scr, /hint="Part of the week that add ons such as extra cheese take, straight or in made items like a sauce\. Less where an option swaps this item for another\."/);
});

test('the run order is in the box Peter reads first: the new Forecast screen live, then this SQL', () => {
  const box = UP.slice(0, UP.indexOf('-- WHY:'));
  assert.match(box, /ORDER: run this AFTER the release with the new Forecast screen is {7}#\n-- # {2}live, and 5 minutes after it \(open Back Office tabs take up to 5/);
  assert.match(box, /The old screen would list add ons as if they {8}#\n-- # {2}were items sold\. The new screen is safe before this runs: it says/);
  const order = box.split('\n').slice(box.split('\n').findIndex((l) => l.includes('ORDER:'))).filter((l) => l.startsWith('-- #  ')).slice(0, 5);
  assert.equal(order.length, 5);
  for (const line of order) assert.equal(line.length, 79, `the box stays square: ${line}`);
});

test('the hourly job: its own, at minute 17, one site at a time, the fill bounded', () => {
  assert.match(UP, /for j in select c\.jobid from cron\.job c where c\.jobname = 'stock-forecast-addons' loop\n\s+perform cron\.unschedule\(j\.jobid\);/);
  assert.match(UP, /perform cron\.schedule\('stock-forecast-addons', '17 \* \* \* \*', 'call public\.stock_forecast_addons_run\(\);'\);/);
  assert.match(RUN, /if not pg_try_advisory_xact_lock\(v_lock\) then\n\s+return;/);
  assert.match(RUN, /exception when others then\n\s+raise warning/, 'one site in trouble never stops the others');
  assert.match(RUN, /commit;\n\s+end loop;/);
  assert.match(UP, /exit when clock_timestamp\(\) - v_t0 > interval '90 seconds';/);
  assert.match(UP, /generate_series\(\(v_today - 57\)::timestamp, \(v_today - 3\)::timestamp, interval '1 day'\)/);
  assert.match(UP, /analyze public\.stock_forecast_addon_days;/);
});

test('the rollback puts the 20270124a body back word for word and takes everything new away', () => {
  assert.equal(fnOf(DOWN, 'stock_forecast_plan_core'), CORE_WAS);
  assert.ok(DOWN.includes('revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;'));
  assert.match(DOWN, /for j in select c\.jobid from cron\.job c where c\.jobname = 'stock-forecast-addons' loop\n\s+perform cron\.unschedule\(j\.jobid\);/);
  for (const d of ['drop procedure if exists public.stock_forecast_addons_run(integer);', 'drop function if exists public._stock_forecast_addons_catch_up(uuid);',
    'drop function if exists public.stock_forecast_addons_rebuild(uuid, date, date);']) assert.ok(DOWN.includes(d), d);
  assert.ok(DOWN.indexOf('create or replace function public.stock_forecast_plan_core(') < DOWN.indexOf('drop table if exists'), 'the body stops reading the tables before they go');
});

test('the rig proof is in the repo', () => {
  for (const f of ['run.mjs', 'schema.sql', 'fixtures.sql', 'rig_test.sql', 'rollback_test.sql', 'perf.sql']) {
    assert.ok(fs.existsSync(new URL(`../../../supabase/tests/forecast_modifiers/${f}`, import.meta.url)), f);
  }
});
