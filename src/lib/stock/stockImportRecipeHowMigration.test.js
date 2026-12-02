// node --test: the text of 20270101a_OPS_stock_import_recipe_how.sql and its rollback (5.12.206).
// The behaviour is proved on a local PostgreSQL by supabase/tests/stock_native/recipe_how_proof.sh
// (41 checks); this pins what CI can see without a database: both files exist, are plain ASCII, guard
// themselves, swap the same pieces both ways, and the mapper carries a How to the database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, mapFile, stageFile } from './importMappers.js';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270101a_OPS_stock_import_recipe_how.sql');
const DOWN = read('20270101a_OPS_stock_import_recipe_how_ROLLBACK.sql');
const piece = (sql, name) => sql.split(`${name} constant text := $q$`)[1].split('$q$;')[0];
const NAMES = ['v_check_old', 'v_check_new', 'v_loop_old', 'v_loop_new', 'v_det_old', 'v_det_new', 'v_cost_old', 'v_cost_new'];

test('both files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only (the SQL editor garbles anything else)`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./, `${name} refuses on Platform`);
    assert.match(sql, /notify pgrst, 'reload schema';/, `${name} reloads the API schema`);
    assert.equal(/create or replace function/i.test(sql), false, `${name} carries no function text of its own: it patches the live one`);
  }
});

test('the migration patches the four live functions in place: once, or not at all', () => {
  assert.match(UP, /Run 20261230a_OPS_stock_import_pos_item_link\.sql first\. Nothing was changed\./, 'needs the POS item link import');
  for (const words of ['holds the POS item comment % times, 1 was expected. Nothing was changed.', 'holds the recipe on at piece % times, 1 was expected. Nothing was changed.',
    'holds the recipe piece % times, 1 was expected. Nothing was changed.', 'holds the price piece % times, 1 was expected. Nothing was changed.']) assert.ok(UP.includes(words), words);
  assert.match(UP, /if position\('How must be Made here, Made to order or Bought in\.' in v_def\) = 0 then/, 'a second run changes nothing (check)');
  assert.match(UP, /if position\('public\.stock_co__set_how\(v_id, v_s,' in v_def\) = 0 then/, 'a second run changes nothing (apply)');
  for (const name of NAMES) assert.equal(piece(UP, name), piece(DOWN, name), `the rollback swaps the very same ${name}`);
  assert.ok(piece(UP, 'v_check_new').endsWith(piece(UP, 'v_check_old')), 'the check only gains lines in front of the POS item check');
  assert.ok(piece(UP, 'v_loop_new').startsWith(piece(UP, 'v_loop_old')), 'the apply only gains lines after the recipe is on at the site');
});

test('what the pieces do', () => {
  const check = piece(UP, 'v_check_new');
  const loop = piece(UP, 'v_loop_new');
  assert.ok(check.includes("not in ('batches', 'to_order', 'bought')"), 'the three Hows');
  assert.ok(check.includes('Only a Prep or Batch recipe has a How. Leave it empty for a dish.'), 'a How on a dish is a problem, in words');
  assert.match(loop, /perform public\.stock_co__set_how\(v_id, v_s, lower\(btrim\(d ->> 'how'\)\), v_j\.org_id\);/, 'the How goes through the function the Sites tab uses');
  assert.match(loop, /exception when others then[\s\S]*left\(sqlerrm, 300\)/, 'a refused How is said in the notes and the rest stands');
  assert.match(loop, /where c\.id = v_id and c\.msm_product_id is null/, 'the Menu product is only filled when the recipe has none');
  assert.match(loop, /o\.msm_product_id = x\.product_id\)/, 'and never taken from another live recipe');
  assert.match(loop, /stock_co__log\(v_j\.org_id, null, 'recipe', v_id, 'msm_product_id'/, 'the change log says so');
  assert.ok(piece(UP, 'v_det_new').includes("jsonb_build_object('output_item_name', (select i.name from stock_co_items i where i.id = v_r.output_item_id))"), 'the recipe read names its made item');
  assert.ok(piece(UP, 'v_cost_new').includes('and q.qb > 0 and n.net >= 0'), 'a price of 0 is a price');
  assert.ok(piece(UP, 'v_cost_old').includes('n.net > 0 and round(n.net / q.qb, 8) > 0'), 'where it used to be dropped');
  assert.match(UP, /sp\.pack_price = 0 and sp\.archived_at is null and i\.archived_at is null and i\.current_cost is null/, 'only free items with no cost yet are costed again');
  assert.equal(/\btill\b/i.test((check + loop).replace(/till_product/g, '')), false, 'the words say POS, never till');
});

test('the mapper carries a How to the database as batches, to_order or bought', () => {
  const csv = ['Recipe name,Kind,Ingredient,Qty,Unit,Yield,Yield unit,Made item,How', 'Prep dough,Prep,Flour,8,oz,10,each,Prep dough,Made here',
    'Yield cheese,Prep,Cheese,1,lb,1,lb,Yield cheese,Made to order', 'Side sauce,Prep,Tomato,3,oz,3,oz,Side sauce,'].join('\n');
  const st = stageFile(mapFile(parseCsv(csv)), { currency: 'USD' });
  assert.deepEqual(st.problems, []);
  assert.deepEqual(st.rows.map((r) => [r.data.name, r.data.how]), [['Prep dough', 'batches'], ['Yield cheese', 'to_order'], ['Side sauce', null]]);
});
