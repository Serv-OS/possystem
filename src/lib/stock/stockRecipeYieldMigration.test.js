// node --test: the text of 20270129a_OPS_stock_recipe_yield.sql and its rollback (5.12.304, the owner's
// rule of 14 Dec 2026: a recipe's Yield is how many portions it makes; a sale of 1 takes every line
// divided by it, and the plate cost is the total divided by it).
//
// What this proves from the text alone:
//   1. the bodies it starts from are the live ones: the md5 of the text between the dollar quotes of
//      stock_explode_lines (20261023a), _stock_explode_made (20261023a) and stock_recipe_cost (20261025a)
//      equals the md5 read on live, and the file refuses to run on any other text
//   2. each new body is the live body with exactly the listed edits and nothing else (security definer,
//      search path and grants word for word)
//   3. the rollback puts back the live bodies word for word (their md5 is the live md5)
//   4. a recipe of 1 portion takes exactly what it took: the 1 portion branch is the old expression
//   5. the SQL portions rule is the browser's (costing.js recipePortions)
//   6. theoretical cost, the forecast and the prep plan reach the rule through stock_explode_lines
// The behaviour (the worked example, Yield 1 the same to the last digit, the rollback) is run on a local
// PostgreSQL by supabase/tests/recipe_yield/run.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ALL_UNITS, DIMENSIONS } from './units.js';
import { recipePortions } from './costing.js';

const mig = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = mig('20270129a_OPS_stock_recipe_yield.sql');
const DOWN = mig('20270129a_OPS_stock_recipe_yield_ROLLBACK.sql');
const DRAINER = mig('20261023a_OPS_stock_drainer_v2.sql');
const NATIVE2 = mig('20261025a_OPS_stock_native_2.sql');
const md5 = (t) => crypto.createHash('md5').update(t).digest('hex');

/** The whole create statement of public.<name> in a file (the first one), from 'create or replace' to its ';'. */
function statementOf(sql, name, from = 0) {
  const i = sql.indexOf(`create or replace function public.${name}(`, from);
  assert.ok(i >= 0, `${name} is in the file`);
  const tag = sql.slice(i).match(/\bas\s+(\$[a-z_]*\$)/i);
  const start = i + tag.index + tag[0].length;
  const end = sql.indexOf(tag[1], start) + tag[1].length;
  return sql.slice(i, sql.indexOf(';', end) + 1);
}
/** The text between the dollar quotes: what pg_proc.prosrc holds. */
function bodyOf(statement) {
  const tag = statement.match(/\bas\s+(\$[a-z_]*\$)/i);
  const start = tag.index + tag[0].length;
  return statement.slice(start, statement.indexOf(tag[1], start));
}

// Read on live 14 Dec 2026 (md5 of prosrc) for the first three; the last two are the 20261025a text.
const LIVE = {
  stock_explode_lines: '437f972860fe2da0f55bb9c98d2e4dca',
  _stock_explode_made: 'd949ae001e11a6409b114cc47b2d13df',
  stock_recipe_cost: 'd2ad20dabdac0a050c726f6ac8edca51',
  stock_plate_costs: '807163794582a7ea0c59e903ffeb1bce',
  stock_co__cost_rows: '1c3d20f27439425cd1b730e7a7a10fd4',
};
const SOURCE = {
  stock_explode_lines: DRAINER, _stock_explode_made: DRAINER, stock_recipe_cost: NATIVE2, stock_plate_costs: NATIVE2, stock_co__cost_rows: NATIVE2,
};
const CHANGED = ['stock_explode_lines', 'stock_recipe_cost', 'stock_plate_costs', 'stock_co__cost_rows'];

// The edits 20270129a makes, [old text, new text], each old text exactly once in the live body.
const EDITS = {
  stock_explode_lines: [
    ["  -- R3 and R4: each unit's live recipes at this site and their lines that apply to the order type\n  rl as (\n    select u.n, u.uid, u.line_mid, u.q, u.own, u.uq * coalesce(nullif(r.portion, 0), 1) as mult,\n",
      "  -- R3 and R4: each unit's live recipes at this site and their lines that apply to the order type;\n  -- yp is how many portions the recipe makes (its Yield, 20270129a): the stock_recipe_portions rule\n  -- written out word for word, so a sale calls no function for each recipe line it reads\n  rl as (\n    select u.n, u.uid, u.line_mid, u.q, u.own, u.uq * coalesce(nullif(r.portion, 0), 1) as mult,\n"
        + "           case when rc.yield_qty is null or not (rc.yield_qty > 0) or rc.yield_qty in ('NaN'::numeric, 'Infinity'::numeric) then 1::numeric\n"
        + "                when lower(btrim(coalesce(rc.yield_unit, ''))) in ('', 'each') then rc.yield_qty\n"
        + "                when lower(btrim(coalesce(rc.yield_unit, ''))) = 'dozen' then rc.yield_qty * 12\n"
        + "                else 1::numeric end as yp,\n"],
    ['    select rl.n, rl.uid, rl.line_mid, rl.q, rl.mult, rl.comp,', '    select rl.n, rl.uid, rl.line_mid, rl.q, rl.mult, rl.yp, rl.comp,'],
    ['    select o.n, o.uid, o.line_mid, o.q, o.mult, o.usable, o.comp as item,', '    select o.n, o.uid, o.line_mid, o.q, o.mult, o.yp, o.usable, o.comp as item,'],
    ['    select o.n, o.uid, o.line_mid, o.q, o.mult, o.usable, o.with_item,', '    select o.n, o.uid, o.line_mid, o.q, o.mult, o.yp, o.usable, o.with_item,'],
    ['  -- R8: per one unit of the line, exactly this expression order\n  contrib as (\n    select cv.n, cv.uid, cv.line_mid, cv.q, cv.item, (cv.b / (cv.usable / 100.0)) * cv.mult as cq\n',
      '  -- R8: per one unit of the line, exactly this expression order; then over the portions the recipe\n  -- makes (20270129a), only when that is not 1, so a recipe of 1 portion takes exactly what it took\n  contrib as (\n    select cv.n, cv.uid, cv.line_mid, cv.q, cv.item,\n           case when cv.yp = 1 then (cv.b / (cv.usable / 100.0)) * cv.mult\n                else (cv.b / (cv.usable / 100.0)) * cv.mult / cv.yp end as cq\n'],
  ],
  stock_recipe_cost: [
    ['  v_sum numeric := 0;\n  v_n integer := 0;\n', '  v_sum numeric := 0;\n  v_n integer := 0;\n  v_p numeric;\n  v_plate numeric;\n  v_psum numeric := 0;\n'],
    ['  select r.org_id into v_org from stock_co_recipes r where r.id = v_id;\n',
      '  select r.org_id, public.stock_recipe_portions(r.yield_qty, r.yield_unit) into v_org, v_p from stock_co_recipes r where r.id = v_id;\n'],
    ['    select * into t from public.stock_co__recipe_total(v_id, v_loc, p_order_type);\n',
      '    select * into t from public.stock_co__recipe_total(v_id, v_loc, p_order_type);\n    -- 20270129a: the plate is the recipe total over the portions it makes (what one sale takes)\n    v_plate := case when t.total is null or v_p = 1 then t.total else t.total / v_p end;\n'],
    ["      'location_id', v_loc, 'total', t.total, 'yield_base', t.yield_base, 'per_yield', t.per_yield,\n",
      "      'location_id', v_loc, 'total', t.total, 'yield_base', t.yield_base, 'per_yield', t.per_yield,\n      'portions', v_p, 'plate', v_plate,\n"],
    ['      v_sum := v_sum + t.total;\n', '      v_sum := v_sum + t.total;\n      v_psum := v_psum + v_plate;\n'],
    ["  return jsonb_build_object('rows', v_rows, 'avg', case when v_n > 0 then v_sum / v_n end);\n",
      "  return jsonb_build_object('rows', v_rows, 'avg', case when v_n > 0 then v_sum / v_n end,\n                            'avg_plate', case when v_n > 0 then v_psum / v_n end);\n"],
  ],
  stock_plate_costs: [
    ['    select m.menu_item_id, m.recipe_id as site_recipe_id, t.company_ref, m.portion\n',
      '    select m.menu_item_id, m.recipe_id as site_recipe_id, t.company_ref, m.portion,\n           public.stock_recipe_portions(t.yield_qty, t.yield_unit) as yp\n'],
    ['                                                         (select x.total * coalesce(p.portion, 1)\n',
      '                                                         (select case when p.yp = 1 then x.total * coalesce(p.portion, 1)\n                                                                      else x.total / p.yp * coalesce(p.portion, 1) end\n'],
  ],
  stock_co__cost_rows: [
    ['  v_gp numeric;\n  v_n integer := 0;\n', '  v_gp numeric;\n  v_n integer := 0;\n  v_plate numeric;\n'],
    ['    select rs.recipe_id, rs.location_id, rs.site_menu_item_id, c.kind\n',
      '    select rs.recipe_id, rs.location_id, rs.site_menu_item_id, c.kind,\n           public.stock_recipe_portions(c.yield_qty, c.yield_unit) as yp\n'],
    ["      from public.stock_co__recipe_total(r.recipe_id, r.location_id, case when r.kind = 'dish' then 'dine-in' end) t;\n",
      "      from public.stock_co__recipe_total(r.recipe_id, r.location_id, case when r.kind = 'dish' then 'dine-in' end) t;\n    -- 20270129a: the plate is the recipe total over the portions it makes (what one sale takes)\n    v_plate := case when v_total is null or r.yp = 1 then v_total else v_total / r.yp end;\n"],
    ['    v_gp := case when v_total is not null and v_net is not null and v_net > 0 then round((v_net - v_total) / v_net * 100, 4) end;\n',
      '    v_gp := case when v_plate is not null and v_net is not null and v_net > 0 then round((v_net - v_plate) / v_net * 100, 4) end;\n'],
    ['    values (r.location_id, r.recipe_id, v_day, v_total, v_per,',
      "    values (r.location_id, r.recipe_id, v_day, case when r.kind = 'dish' then v_plate else v_total end, v_per,"],
  ],
};
const count = (text, part) => text.split(part).length - 1;
const edited = (name) => {
  let s = statementOf(SOURCE[name], name);
  for (const [a, b] of EDITS[name]) {
    assert.equal(count(s, a), 1, `${name}: the edit "${a.trim().slice(0, 60)}" finds its live text exactly once`);
    s = s.replace(a, () => b);
  }
  return s;
};

test('the bodies it starts from are the live ones: md5 of the text between the dollar quotes', () => {
  for (const [name, want] of Object.entries(LIVE)) {
    assert.equal(md5(bodyOf(statementOf(SOURCE[name], name))), want, `${name}: the repo text is the live text`);
  }
  // the guard holds those, and refuses anything else in words, changing nothing
  for (const [name, want] of Object.entries(LIVE)) assert.ok(UP.includes(`'${want}'`), `${name}: the guard names the live md5`);
  assert.match(UP, /where p\.oid is null or md5\(p\.prosrc\) not in \(e\.was, e\.now\);/);
  assert.match(UP, /raise exception 'A stock function changed since this file was written\. Ask Claude for a new file\. Changed: %\. Nothing was changed\.', v_bad;/);
  assert.ok(UP.indexOf('$bodies$;') < UP.indexOf('create or replace function'), 'the bodies are checked before anything is made');
});

test('each new body is the live body with exactly the listed edits, nothing else', () => {
  for (const name of CHANGED) {
    const mine = statementOf(UP, name);
    assert.equal(mine, edited(name), `${name}: the live text plus the edits, word for word`);
    assert.equal(count(UP, `create or replace function public.${name}(`), 1);
    // the guard knows this file's own body, so a second paste is allowed and anything else is not
    assert.ok(UP.includes(`'${md5(bodyOf(mine))}'`), `${name}: the guard and the check row name the new md5`);
    assert.ok(DOWN.includes(`'${md5(bodyOf(mine))}'`), `${name}: the rollback knows the new md5`);
  }
  // security definer and the search path stay, word for word (they are outside the edited text)
  for (const name of CHANGED) {
    const head = statementOf(UP, name).slice(0, statementOf(UP, name).search(/\bas \$fn\$/));
    assert.equal(head, statementOf(SOURCE[name], name).slice(0, statementOf(SOURCE[name], name).search(/\bas \$fn\$/)), `${name}: same header`);
    assert.match(head, /security definer\nset search_path = public, pg_temp\n$/);
  }
  assert.equal(count(UP, 'create or replace function'), 5, 'four changed and one new, nothing else');
  assert.doesNotMatch(UP, /\b(alter table|drop table|drop function|create table|pg_get_functiondef)\b/i);
  assert.doesNotMatch(UP, /create or replace function public\._stock_explode_made/, 'made to order is not touched: it already divides by the batch yield');
  assert.match(bodyOf(statementOf(UP, 'stock_explode_lines')), /cross join lateral public\._stock_explode_made\(p_loc, k\.item, k\.cq, p_order_type, '\{\}'::uuid\[\]\) z/,
    'made to order is handed the quantity already over the portions (0.5 l of a 10 l batch: 0.05 of its lines)');
});

test('grants exactly as live: the two reads for signed in logins, the sale rule owner only, the portions helper open', () => {
  for (const sql of [UP, DOWN]) {
    assert.match(sql, /revoke all on function public\.stock_explode_lines\(uuid, jsonb, text, text\) from public, anon, authenticated, service_role;/);
    assert.match(sql, /revoke all on function public\.stock_co__cost_rows\(uuid\[\], uuid\[\], date\) from public, anon, authenticated, service_role;/);
    assert.match(sql, /revoke all on function public\.stock_recipe_cost\(uuid, uuid\[\], text\) from public, anon, authenticated, service_role;/);
    assert.match(sql, /revoke all on function public\.stock_plate_costs\(uuid, text, integer\) from public, anon, authenticated, service_role;/);
    assert.match(sql, /grant execute on function public\.stock_recipe_cost\(uuid, uuid\[\], text\) to authenticated;/);
    assert.match(sql, /grant execute on function public\.stock_plate_costs\(uuid, text, integer\) to authenticated;/);
  }
  assert.equal(count(DOWN, 'grant execute'), 2, 'the rollback grants what live has, nothing else');
  // 5.12.304: the new helper is open to signed in logins (never anon): the screens ask it whether this
  // file has run (src/lib/stock/portionsRule.js). It reads no table. That is the one grant added.
  assert.match(UP, /revoke all on function public\.stock_recipe_portions\(numeric, text\) from public, anon, authenticated, service_role;\ngrant execute on function public\.stock_recipe_portions\(numeric, text\) to authenticated;/);
  assert.equal(count(UP, 'grant execute'), 3, 'the two reads and the portions helper, nothing else');
  assert.doesNotMatch(statementOf(UP, 'stock_recipe_portions'), /security definer|\bfrom\b/i, 'the helper reads nothing and runs as the caller');
  // the check row: the sale rule closed, the helper closed to anon, open to signed in logins
  assert.match(UP, /not has_function_privilege\('anon', 'public\.stock_recipe_portions\(numeric,text\)', 'execute'\) as explode_closed,/);
  assert.match(UP, /and has_function_privilege\('authenticated', 'public\.stock_recipe_portions\(numeric,text\)', 'execute'\) as cost_reads_open;/);
  // the same grants the source files gave
  assert.match(DRAINER, /revoke all on function public\.stock_explode_lines\(uuid, jsonb, text, text\) from public, anon, authenticated, service_role;/);
  assert.match(NATIVE2, /grant execute on function public\.stock_recipe_cost\(uuid, uuid\[\], text\) to authenticated;/);
  assert.match(NATIVE2, /grant execute on function public\.stock_plate_costs\(uuid, text, integer\) to authenticated;/);
});

test('the rollback puts back the live bodies word for word (md5 equals live), then the helper goes', () => {
  for (const name of CHANGED) {
    const back = statementOf(DOWN, name);
    assert.equal(back, statementOf(SOURCE[name], name), `${name}: the source text, word for word`);
    assert.equal(md5(bodyOf(back)), LIVE[name], `${name}: md5 is the live md5`);
    assert.ok(DOWN.includes(`md5(p.prosrc) = '${LIVE[name]}'`), `${name}: the check row reads the live md5 back`);
  }
  assert.equal(count(DOWN, 'create or replace function'), 4);
  assert.ok(DOWN.indexOf('drop function if exists public.stock_recipe_portions(numeric, text);') > DOWN.lastIndexOf('create or replace function'),
    'the helper goes after every body that called it is back');
  assert.doesNotMatch(DOWN.slice(DOWN.indexOf('create temp table')), /public\.stock_recipe_portions\(c\./, 'a second rollback (the helper gone) still reads');
  assert.match(DOWN, /select public\.stock_co__cost_rows\(array\(select x\.id from _yield_rollback_ids x order by x\.id\), null, null\)/);
});

test('a recipe of 1 portion takes and costs exactly what it did: the 1 portion branch is the old expression', () => {
  const live = bodyOf(statementOf(DRAINER, 'stock_explode_lines'));
  const oldExpr = '(cv.b / (cv.usable / 100.0)) * cv.mult';
  assert.ok(live.includes(`${oldExpr} as cq`));
  const mine = bodyOf(statementOf(UP, 'stock_explode_lines'));
  assert.ok(mine.includes(`case when cv.yp = 1 then ${oldExpr}\n                else ${oldExpr} / cv.yp end as cq`));
  assert.match(bodyOf(statementOf(UP, 'stock_plate_costs')), /case when p\.yp = 1 then x\.total \* coalesce\(p\.portion, 1\)/);
  assert.match(bodyOf(statementOf(UP, 'stock_co__cost_rows')), /v_plate := case when v_total is null or r\.yp = 1 then v_total else v_total \/ r\.yp end;/);
  assert.match(bodyOf(statementOf(UP, 'stock_recipe_cost')), /v_plate := case when t\.total is null or v_p = 1 then t\.total else t\.total \/ v_p end;/);
  // the sale reads the site recipe's own yield, beside the portion on the menu link
  assert.match(mine, /join recipes rc on rc\.id = r\.recipe_id and rc\.location_id = p_loc and rc\.archived_at is null/);
  assert.match(mine, /when lower\(btrim\(coalesce\(rc\.yield_unit, ''\)\)\) in \('', 'each'\) then rc\.yield_qty\n/);
  // the check row tells the owner how many POS links are not 1 portion (0 on live: nothing changes)
  assert.match(UP, /as pos_links_not_1_portion,/);
  assert.match(UP, /as pos_links_weight_volume_yield,/);
});

test('a sale calls no function for the portions: R3 writes the stock_recipe_portions rule out, word for word', () => {
  // stock_recipe_portions has a search path (set search_path), so Postgres cannot inline it: every call goes
  // through the function manager (about 2 microseconds). stock_explode_lines reads it once for every recipe
  // line of every sale, refund, void, dish waste and forecast, so there the rule is written out instead.
  const explode = bodyOf(statementOf(UP, 'stock_explode_lines'));
  assert.doesNotMatch(explode, /stock_recipe_portions\s*\(/, 'no call to the helper in the sale');
  for (const name of ['_stock_explode_made', 'stock_js_key', 'stock_js_num', 'stock_js_qty', 'stock_js_truthy', 'stock_line_applies', 'stock_norm_order_type', 'stock_qty_to_base']) {
    assert.equal(count(explode, `public.${name}(`), count(bodyOf(statementOf(DRAINER, 'stock_explode_lines')), `public.${name}(`), `${name}: called as often as live`);
  }
  const calls = (t) => [...t.matchAll(/public\.([a-z_0-9]+)\(/g)].map((m) => m[1]).sort();
  assert.deepEqual(calls(explode), calls(bodyOf(statementOf(DRAINER, 'stock_explode_lines'))), 'the sale calls exactly the functions it called before, no new one');
  // the written out rule is the helper's body with p_qty as rc.yield_qty and p_unit as rc.yield_unit
  const flat = (t) => t.replace(/\s+/g, ' ').trim();
  const helper = bodyOf(statementOf(UP, 'stock_recipe_portions'));
  const rule = flat(helper).replace(/^select /, '').replace(/;$/, '').replace(/\bp_qty\b/g, 'rc.yield_qty').replace(/\bp_unit\b/g, 'rc.yield_unit');
  assert.match(rule, /^case when rc\.yield_qty is null .* else 1::numeric end$/);
  assert.ok(flat(explode).includes(`${rule} as yp,`), 'R3 holds the helper rule, word for word');
  // the reads called once a recipe (not once a line) keep the helper
  for (const name of ['stock_recipe_cost', 'stock_plate_costs', 'stock_co__cost_rows']) {
    assert.match(bodyOf(statementOf(UP, name)), /public\.stock_recipe_portions\(/, `${name}: one call a recipe`);
  }
});

test('the SQL portions rule is the browser rule: each or no unit, a dozen 12, anything else 1', () => {
  const fn = statementOf(UP, 'stock_recipe_portions');
  assert.match(fn, /returns numeric\nlanguage sql\nimmutable\nparallel safe\nset search_path = public, pg_temp\n/);
  assert.match(fn, /when p_qty is null or not \(p_qty > 0\) or p_qty in \('NaN'::numeric, 'Infinity'::numeric\) then 1::numeric/);
  assert.match(fn, /when lower\(btrim\(coalesce\(p_unit, ''\)\)\) in \('', 'each'\) then p_qty/);
  assert.match(fn, /when lower\(btrim\(coalesce\(p_unit, ''\)\)\) = 'dozen' then p_qty \* 12/);
  assert.match(fn, /else 1::numeric end;/);
  // the browser's count units are those two, with those factors
  const counts = Object.entries(ALL_UNITS).filter(([, d]) => d.dimension === DIMENSIONS.COUNT).map(([c, d]) => `${c}:${d.toCanonical}`);
  assert.deepEqual(counts, ['each:1', 'dozen:12']);
  // and the check row's spot values agree with the browser
  assert.match(UP, /public\.stock_recipe_portions\(4, 'each'\) = 4 and public\.stock_recipe_portions\(2, 'dozen'\) = 24/);
  assert.equal(recipePortions(4, 'each'), 4);
  assert.equal(recipePortions(2, 'dozen'), 24);
  assert.equal(recipePortions(10, 'l'), 1);
  assert.equal(recipePortions(null, null), 1);
});

test('theoretical cost, the forecast and the prep plan reach the rule through stock_explode_lines', () => {
  // the drainer: the sale's takes come from stock_explode_lines, the line cost c is the value its movements
  // booked, and sales_day_sums.theo_cost is the sum of c: so theo_cost follows the yield with no change
  assert.match(DRAINER, /from public\.stock_explode_lines\(e\.location_id, c\.items, v_ot\) x;/);
  assert.match(DRAINER, /'c', trim_scale\(coalesce\(cl\.cost, 0\)\)\)/);
  assert.match(DRAINER, /sum\(s\.c\), v_known, now\(\)/);
  // dish waste and every refund read the same rule (stock_explode is its per item total)
  assert.match(DRAINER, /from public\.stock_explode_lines\(p_loc, p_lines, p_order_type, p_qty_key\) x\n {3}where x\.inventory_item_id is not null/);
  // the forecast core (and so the prep plan, which plans from it) takes what one of each item takes from it
  const core = mig('20270124a_OPS_stock_prep_runouts.sql');
  assert.match(core, /cross join lateral public\.stock_explode_lines\(\n\s+p_loc, \(select jsonb_agg\(jsonb_build_object\('itemId', kk\.mid, 'qty', 1\)\) from kk where kk\.ot = o\.ot\), o\.ot, 'qty'\) e/);
  assert.match(core, /'u', e\.unit_qty_base/);
  assert.match(core, /public\.stock_forecast_plan_core\(p_loc, p_from, v_n\)|stock_forecast_plan_core/);
  assert.doesNotMatch(UP, /stock_forecast_plan|stock_prep_plan|sales_day_sums_rebuild|_stock_outbox_apply/, 'none of them is changed');
});

test('both files are plain ASCII, Ops only, one paste each, and say what they do in plain words', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.doesNotMatch(sql, /^\s*(begin|commit);/im, 'one paste is one transaction');
    assert.doesNotMatch(sql, /\btill\b/i);
  }
  assert.match(UP, /^-- 20270129a_OPS_stock_recipe_yield\.sql\n/);
  assert.match(UP, /ROLLBACK: 20270129a_OPS_stock_recipe_yield_ROLLBACK\.sql/);
  assert.match(UP, /NOTHING ON LIVE CHANGES WHEN THIS RUNS/);
});

test('the release order is in the file: 5.12.304 live before 20270129a, 20270129d before the deploy (review)', () => {
  // The 5.12.303 screens show the whole recipe as the plate and their import saves 'Qty per portion' as the
  // whole line, so the file must not run before 5.12.304 is live; and the one site Swap needs 20270129d.
  const C = mig('20270129c_OPS_stock_recipe_join_company.sql');
  const D = mig('20270129d_OPS_stock_recipe_lines_version.sql');
  const B = mig('20270129b_OPS_stock_recipe_card_portions.sql');
  for (const [name, sql] of [['20270129a', UP], ['20270129d', D]]) {
    const order = sql.slice(sql.indexOf('-- RELEASE ORDER'), sql.indexOf('-- HOW IT RUNS'));
    assert.ok(order.length > 0, `${name}: the release order`);
    const steps = ['1. Run 20270129d', '2. Merge and deploy 5.12.304', '3. Reload the Back Office and check it shows 5.12.304', '4. Run 20270129a', '5. Run 20270129b'];
    let at = -1;
    for (const step of steps) { const i = order.indexOf(step); assert.ok(i > at, `${name}: ${step}, in order`); at = i; }
    assert.match(order, /20270129c can run at any time after step 2/);
  }
  assert.match(UP, /-- HOW IT RUNS\n-- {3}Only once 5\.12\.304 is live \(step 4 above\)\./);
  assert.match(D, /RUN IT BEFORE 5\.12\.304 GOES LIVE/);
  assert.match(B, /AFTER 20270129a \(step 5 of the release order/);
  assert.match(C, /Run it any time after 5\.12\.304 is live/);
});

test('the rollback check row counts and names the dishes of more than 1 portion it makes take every line in full (review)', () => {
  // After the rollback a dish saved as 4 portions (its lines the amounts for all 4) takes every line on each
  // sale. The forward file counts those POS links (pos_links_not_1_portion); the rollback must too.
  const check = DOWN.slice(DOWN.indexOf('-- THE CHECK ROW'));
  assert.match(check, /\(select count\(\*\) from _yield_rollback_links\)::integer as pos_links_not_1_portion,/);
  assert.match(check, /as not_1_portion_dishes;/);
  assert.match(check, /limit 20/);
  // counted before any body changes and before stock_recipe_portions goes, with the rule written out
  const links = DOWN.indexOf('create temp table _yield_rollback_links on commit drop as');
  assert.ok(links > 0 && links < DOWN.indexOf('create or replace function public.stock_explode_lines('));
  assert.ok(links < DOWN.indexOf('drop function if exists public.stock_recipe_portions'));
  const rule = DOWN.slice(links, DOWN.indexOf(';', links));
  assert.match(rule, /from menu_item_recipes m\s+join recipes r on r\.id = m\.recipe_id and r\.archived_at is null/);
  assert.doesNotMatch(rule, /stock_recipe_portions\(/, 'a second run with the function gone still reads');
  // the written out rule is the browser's for every yield the screens save
  const portionsOf = (qty, unit) => {
    const u = String(unit ?? '').trim().toLowerCase();
    if (!(qty > 0)) return 1;
    if (u === '' || u === 'each') return qty;
    if (u === 'dozen') return qty * 12;
    return 1;
  };
  for (const [q, u] of [[4, 'each'], [1, 'each'], [2, 'dozen'], [10, 'l'], [4, 'kg'], [0, 'each'], [null, null], [3, ''], [1, 'EACH ']]) {
    assert.equal(portionsOf(q, u) !== 1, recipePortions(q, u) !== 1, `${q} ${u}`);
  }
  // the header says what to do first
  assert.match(DOWN, /BEFORE YOU RUN IT/);
  assert.match(DOWN, /set each one back to 1 portion with the amounts for 1 plate/);
});
