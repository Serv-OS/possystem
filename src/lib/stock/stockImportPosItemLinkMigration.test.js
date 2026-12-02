// node --test: the text of 20261230a_OPS_stock_import_pos_item_link.sql and its rollback (5.12.200).
// The behaviour is proved on a local PostgreSQL by supabase/tests/stock_native/pos_item_link_proof.sh
// (30 checks); this pins what CI can see without a database: both files exist, are plain ASCII, guard
// themselves, swap the same pieces both ways, and the mapper still carries the POS item to the database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, mapFile, stageFile } from './importMappers.js';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20261230a_OPS_stock_import_pos_item_link.sql');
const DOWN = read('20261230a_OPS_stock_import_pos_item_link_ROLLBACK.sql');
const piece = (sql, name) => sql.split(`${name} constant text := $q$`)[1].split('$q$;')[0];

test('both files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only (the SQL editor garbles anything else)`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./, `${name} refuses on Platform`);
    assert.match(sql, /notify pgrst, 'reload schema';/, `${name} reloads the API schema`);
    assert.equal(/create or replace function/i.test(sql), false, `${name} carries no function text of its own: it patches the live one`);
  }
});

test('the migration patches the live functions in place: once, or not at all', () => {
  assert.match(UP, /Run 20261208a_OPS_stock_import_unit_bridges\.sql first\. Nothing was changed\./, 'needs the unit bridges import');
  assert.match(UP, /holds the recipe match % times, 1 was expected\. Nothing was changed\./);
  assert.match(UP, /holds the pieces % and % times, 1 and 1 were expected\. Nothing was changed\./);
  assert.match(UP, /if position\('stock_co__recipe_on_at\(v_id, v_s, v_menu,' in v_def\) = 0 then/, 'a second run changes nothing');
  for (const name of ['v_check_old', 'v_check_new', 'v_decl_old', 'v_decl_new', 'v_loop_old', 'v_loop_new']) {
    assert.equal(piece(UP, name), piece(DOWN, name), `the rollback swaps the very same ${name}`);
  }
  assert.ok(piece(UP, 'v_check_new').endsWith(piece(UP, 'v_check_old')), 'the check only gains lines in front of the recipe match');
});

test('what the two pieces do', () => {
  const check = piece(UP, 'v_check_new');
  const loop = piece(UP, 'v_loop_new');
  assert.ok(check.includes('No POS product called %s at any site. Correct it, or leave the POS item empty.'), 'a POS item no site has is a problem, in words');
  assert.match(check, /not coalesce\(m\.archived, false\)/, 'archived products do not count');
  assert.match(loop, /m\.location_id = v_s::text and m\.id = btrim\(d ->> 'till_product'\)/, 'by the product id at that site first');
  assert.match(loop, /lower\(btrim\(m\.name\)\) = lower\(btrim\(d ->> 'till_product'\)\)/, 'then by name, case blind');
  assert.match(loop, /if v_mn <> 1 then\s+v_menu := null;/, 'never a guess between two products of one name');
  assert.match(loop, /stock_co__recipe_on_at\(v_id, v_s, v_menu, 'Added by ' \|\| v_by, v_by\)/, 'the link is the existing recipe_on_at body');
  assert.equal(/insert into|update |delete from/i.test(loop), false, 'the piece writes nothing itself');
  assert.equal(/\btill\b/i.test(check.replace(/till_product/g, '') + loop.replace(/till_product/g, '')), false, 'the words say POS, never till');
});

test('the mapper carries a POS item to the database as typed (name or id)', () => {
  const csv = ['Recipe name,Kind,Ingredient,Qty,Unit,POS item', 'Margherita,Dish,Flour,8,oz,Margherita', ',,Tomato,3,oz,', 'Side Ranch,Dish,Ranch,2,floz_us,mi-0123-abc'].join('\n');
  const st = stageFile(mapFile(parseCsv(csv)), { currency: 'USD' });
  assert.deepEqual(st.problems, []);
  assert.deepEqual(st.rows.map((r) => [r.data.name, r.data.till_product, r.data.lines.length]), [['Margherita', 'Margherita', 2], ['Side Ranch', 'mi-0123-abc', 1]]);
});
