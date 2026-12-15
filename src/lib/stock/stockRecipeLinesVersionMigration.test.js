// node --test: the text of 20270129d_OPS_stock_recipe_lines_version.sql and its rollback (5.12.304 review:
// Swap an ingredient on the one site Recipes screen could be undone by an older Save from a second device or
// tab, because a change of lines only never moved the site recipe's version that the Save is checked with).
//
// What this proves from the text alone:
//   1. the body it starts from is the live one: stock_co__sync_recipes in 20261021a has the md5 (spaces
//      folded) that 20261024a and 20261025a checked on live, and the file refuses any other body
//   2. the new body is that body with exactly one edit: step 1 (the recipe columns, row_version + 1) also
//      runs where the lines differ; security definer, search path and who may run it word for word
//   3. the rollback puts the 20261021a body back word for word
//   4. the one site screen's Save is checked against the site version (recipeSaveArgs), the very version
//      this file now moves on a line change
// The behaviour (a swap then an older Save is refused, a Save still adds exactly 1, the rollback) is run on
// a local PostgreSQL by supabase/tests/recipe_lines_version/run.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { recipeSaveArgs } from './saveRules.js';

const mig = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = mig('20270129d_OPS_stock_recipe_lines_version.sql');
const DOWN = mig('20270129d_OPS_stock_recipe_lines_version_ROLLBACK.sql');
const NATIVE0A = mig('20261021a_OPS_stock_native_0a.sql');
const NATIVE1 = mig('20261024a_OPS_stock_native_1.sql');
const NATIVE2 = mig('20261025a_OPS_stock_native_2.sql');
const md5 = (t) => crypto.createHash('md5').update(t).digest('hex');
/** md5 of a body with spaces and new lines folded to one space: md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))). */
const folded = (t) => md5(t.replace(/\s+/g, ' ').trim());

function statementOf(sql, name, from = 0) {
  const i = sql.indexOf(`create or replace function public.${name}(`, from);
  assert.ok(i >= 0, `${name} is in the file`);
  const tag = sql.slice(i).match(/\bas\s+(\$[a-z_]*\$)/i);
  const start = i + tag.index + tag[0].length;
  const end = sql.indexOf(tag[1], start) + tag[1].length;
  return sql.slice(i, sql.indexOf(';', end) + 1);
}
function bodyOf(statement) {
  const tag = statement.match(/\bas\s+(\$[a-z_]*\$)/i);
  const start = tag.index + tag[0].length;
  return statement.slice(start, statement.indexOf(tag[1], start));
}
const count = (text, part) => text.split(part).length - 1;

const LIVE = '77d43d74e1791813cffdf82254f650ad';      // stock_co__sync_recipes, spaces folded (20261024a, 20261025a)
const PLAN = 'c5d4dabdbc022eba3bc29f6fac2c3f35';      // stock_co__plan_recipes, spaces folded (20261025a)
const SIG = 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)';
const OLD_WHERE = '   where t.id = p.vid and t.location_id = p_location and p.changed;\n';
const NEW_WHERE = '   where t.id = p.vid and t.location_id = p_location and (p.changed or p.lines_differ);\n';
const OLD_NOTE = '  -- 1. recipe columns\n';
const NEW_NOTE = "  -- 1. recipe columns. 20270129d: also every site recipe whose lines are replaced below (its columns are\n"
  + "  --    already the company's, so only its version and updated_at move), so a Save that read the recipe\n"
  + "  --    before a line change (a Swap an ingredient, a company Save) is refused as 'saved first'\n";

const live = statementOf(NATIVE0A, 'stock_co__sync_recipes');
const mine = statementOf(UP, 'stock_co__sync_recipes');

test('20270129d starts from the live body: the 20261021a text has the md5 live was checked with', () => {
  assert.equal(folded(bodyOf(live)), LIVE, 'the repo text is the live text (spaces folded)');
  assert.ok(NATIVE1.includes(`('${SIG}', '${LIVE}')`), '20261024a checked this md5 on live');
  assert.ok(NATIVE2.includes(`('${SIG}', '${LIVE}')`), '20261025a checked this md5 on live');
  assert.equal(folded(bodyOf(statementOf(NATIVE0A, 'stock_co__plan_recipes'))), PLAN, 'the plan it reads lines_differ from is the live one');
  assert.equal(count(NATIVE0A, 'create or replace function public.stock_co__sync_recipes('), 1);
  for (const f of fs.readdirSync(new URL('../../../supabase/migrations/', import.meta.url))) {
    if (!f.endsWith('.sql') || f.startsWith('20261021a_OPS_stock_native_0a') || f.startsWith('20270129d_')) continue;
    assert.ok(!/create\s+or\s+replace\s+function\s+public\.stock_co__sync_recipes\s*\(/i.test(mig(f)), `${f} does not redefine it`);
  }
  // the guard holds the live and the new md5 and refuses anything else in words, before anything is made
  assert.ok(UP.includes(`('${SIG}', '${LIVE}', '${folded(bodyOf(mine))}')`));
  assert.ok(UP.includes(`('public.stock_co__plan_recipes(uuid,uuid[])', '${PLAN}', '${PLAN}')`));
  assert.match(UP, /where p\.oid is null or md5\(btrim\(regexp_replace\(p\.prosrc, '\\s\+', ' ', 'g'\)\)\) not in \(e\.was, e\.now\);/);
  assert.match(UP, /raise exception 'A stock function changed since this file was written\. Ask Claude for a new file\. Changed: %\. Nothing was changed\.', v_bad;/);
  assert.ok(UP.indexOf('$bodies$;') < UP.indexOf('create or replace function'), 'checked before anything is made');
});

test('the new body is the live body with exactly one edit: the site version moves when the lines change', () => {
  assert.equal(count(live, OLD_WHERE), 1);
  assert.equal(count(live, OLD_NOTE), 1);
  assert.equal(mine, live.replace(OLD_NOTE, () => NEW_NOTE).replace(OLD_WHERE, () => NEW_WHERE), 'word for word, plus the edit');
  assert.equal(folded(bodyOf(mine)), 'b07d642cda3efa6ee702631839fcde28');
  // step 1 is the one update that moves row_version; it now runs for a change of lines too, once
  const step1 = bodyOf(mine).slice(bodyOf(mine).indexOf('-- 1. recipe columns'), bodyOf(mine).indexOf('-- 2. lines'));
  assert.match(step1, /row_version = t\.row_version \+ 1, updated_at = now\(\)/);
  assert.match(step1, /and \(p\.changed or p\.lines_differ\);/);
  assert.equal(count(bodyOf(mine), 'row_version = '), 1, 'one place moves the version, so a change of columns and lines together adds 1');
  // the lines step, the POS product link step and the read mode are untouched
  assert.ok(bodyOf(mine).includes("v_lines := array(select p.vid from public.stock_co__plan_recipes(p_location, p_recipe_ids) p where p.lines_differ);"));
  assert.equal(bodyOf(mine).slice(bodyOf(mine).indexOf('-- 2. lines')), bodyOf(live).slice(bodyOf(live).indexOf('-- 2. lines')));
  assert.equal(bodyOf(mine).slice(0, bodyOf(mine).indexOf('-- 1. recipe columns')), bodyOf(live).slice(0, bodyOf(live).indexOf('-- 1. recipe columns')));
  // security definer, the search path and who may run it, word for word
  const head = (s) => s.slice(0, s.search(/\bas \$fn\$/));
  assert.equal(head(mine), head(live));
  assert.match(head(mine), /security definer\nset search_path = public, pg_temp\n$/);
  for (const sql of [UP, DOWN]) {
    assert.match(sql, /revoke all on function public\.stock_co__sync_recipes\(uuid, uuid\[\], boolean, boolean\) from public, anon, authenticated, service_role;/);
    assert.doesNotMatch(sql, /grant execute/, 'owner only, as live');
    // outside the function body (which writes recipe lines when the sync runs, as live): no table, no row
    const top = sql.replace(statementOf(sql, 'stock_co__sync_recipes'), '').replace(/--[^\n]*/g, '');
    assert.doesNotMatch(top, /\b(alter table|drop table|drop function|create table|insert into|delete from|update)\b/i, 'no table and no row');
    assert.match(sql, /tbetcegmszzotrwdtqhi/, 'the Ops database only');
  }
  assert.equal(count(UP, 'create or replace function'), 1, 'one function, nothing else');
  assert.match(UP, /md5\(btrim\(regexp_replace\(p\.prosrc, '\\s\+', ' ', 'g'\)\)\) = 'b07d642cda3efa6ee702631839fcde28'\) = 1 as body_ok,/);
});

test('the rollback puts the 20261021a body back word for word', () => {
  assert.equal(statementOf(DOWN, 'stock_co__sync_recipes'), live);
  assert.equal(count(DOWN, 'create or replace function'), 1);
  assert.ok(DOWN.includes(`('${SIG}', 'b07d642cda3efa6ee702631839fcde28', '${LIVE}')`), 'it runs over 20270129d or over the live body (a second run)');
  assert.match(DOWN, /md5\(btrim\(regexp_replace\(p\.prosrc, '\\s\+', ' ', 'g'\)\)\) = '77d43d74e1791813cffdf82254f650ad'\) = 1 as body_back,/);
});

test('the one site Save is checked against the site version, the very one this file moves', () => {
  const args = recipeSaveArgs({ id: 'site-r1', rowVersion: 7, recipeType: 'MENU', name: 'Latte', menuItemId: 'm1', lines: [{ componentItemId: 'oat', qty: 200, unit: 'ml' }] }, 'loc-1');
  assert.equal(args.p_recipe.site_recipe_id, 'site-r1');
  assert.equal(args.p_version, 7);
  // stock_save_recipe (newest text, 20261027a) checks p_version against the site recipe's row_version
  const save = statementOf(mig('20261027a_OPS_stock_native_3.sql').replace(/CREATE OR REPLACE FUNCTION/g, 'create or replace function'), 'stock_save_recipe');
  assert.match(save, /select t\.row_version into v_srv from recipes t where t\.id = v_sid;/);
  assert.match(save, /v_rv := case when v_sid is not null then v_srv else v_old\.row_version end;/);
  // and it moves the site version itself only when the sync did not, so a Save still adds exactly 1
  assert.match(save, /if v_rv is not distinct from v_srv then\n\s+update recipes t set row_version = t\.row_version \+ 1 where t\.id = v_sid returning t\.row_version into v_rv;/);
});

test('the files are plain ASCII with no long dashes, and the rig proof runs the file and its rollback', () => {
  for (const sql of [UP, DOWN]) {
    assert.ok([...sql].every((ch) => ch.charCodeAt(0) < 128), 'ASCII only');
    assert.ok(!sql.includes('\u2014') && !sql.includes('\u2013'));
  }
  const rig = fs.readFileSync(new URL('../../../supabase/tests/recipe_lines_version/run.sh', import.meta.url), 'utf8');
  assert.match(rig, /20270129d_OPS_stock_recipe_lines_version\.sql/);
  assert.match(rig, /20270129d_OPS_stock_recipe_lines_version_ROLLBACK\.sql/);
  assert.match(rig, /device A's older Save is refused/);
});

test('the file says it runs before 5.12.304 goes live, so the one site Swap is never undone by an older Save (review)', () => {
  assert.match(UP, /RUN IT BEFORE 5\.12\.304 GOES LIVE \(step 1 of the release order below\)/);
  assert.match(UP, /1\. Run 20270129d\. It writes no row and changes nothing on live/);
  assert.match(UP, /-- HOW IT RUNS\n-- {3}Before 5\.12\.304 is merged \(step 1 above\)\./);
});
