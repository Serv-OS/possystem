// node --test: the text of 20261231a_OPS_msm_recipe_scan_empty.sql, its rollback and the optional
// 20261231b (5.12.202). The behaviour is proved on a local PostgreSQL by
// supabase/tests/stock_native/msm_recipe_scan_proof.sh (37 checks); this pins what CI can see without
// a database: the files exist, are plain ASCII, guard themselves, swap the same one line both ways,
// and that line is in the Drop 2 function exactly once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20261231a_OPS_msm_recipe_scan_empty.sql');
const DOWN = read('20261231a_OPS_msm_recipe_scan_empty_ROLLBACK.sql');
const TIDY = read('20261231b_OPS_msm_recipe_scan_old_failed_rows.sql');
const DROP2 = read('20261025a_OPS_stock_native_2.sql');
const piece = (sql, name) => sql.split(`${name} constant text := $q$`)[1].split('$q$;')[0];
const count = (hay, needle) => hay.split(needle).length - 1;
const scan = DROP2.split('create or replace function public.stock_msm_recipe_scan()')[1].split('$fn$;')[0];

test('the three files are plain ASCII and refuse any database but Ops', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN], ['old rows', TIDY]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only (the SQL editor garbles anything else)`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./, `${name} refuses on Platform`);
    assert.equal(/create or replace function/i.test(sql), false, `${name} carries no function text of its own`);
  }
});

test('the fault: the scan read a record the loop may never have set', () => {
  assert.match(scan, /\n {2}v_last record;\n/, 'v_last is a plain record');
  assert.equal(count(scan, 'v_last := v;'), 1, 'set only inside the loop over finished site runs');
  assert.equal(count(scan, piece(UP, 'v_old')), 1, 'and read after it: the one line the migration swaps is there exactly once');
  assert.equal(count(scan, 'v_scanned := v_scanned + 1;'), 1, 'v_scanned counts the same loop, one line above');
  assert.ok(scan.indexOf('v_scanned := v_scanned + 1;') < scan.indexOf('v_last := v;'), 'so v_scanned > 0 exactly when v_last was set');
  assert.match(scan, /vs\.finished_at is not null/, 'and a row the loop reads always has a finished_at: the two tests agree on every row');
});

test('the migration swaps that one line in the live function: once, or not at all', () => {
  assert.equal(piece(UP, 'v_old'), '  if v_last.finished_at is not null then');
  assert.equal(piece(UP, 'v_new'), '  if v_scanned > 0 then');
  assert.equal(piece(DOWN, 'v_old'), piece(UP, 'v_old'), 'the rollback swaps the very same line');
  assert.equal(piece(DOWN, 'v_new'), piece(UP, 'v_new'));
  assert.match(UP, /Run 20261025a_OPS_stock_native_2\.sql first\. Nothing was changed\./, 'needs Drop 2');
  assert.match(UP, /if position\(v_new in v_def\) = 0 then/, 'a second run changes nothing');
  assert.match(UP, /holds the cursor test % times, 1 was expected\. Nothing was changed\./);
  assert.match(UP, /execute replace\(v_def, v_old, v_new\);/);
  assert.match(DOWN, /execute replace\(v_def, v_new, v_old\);/);
  for (const sql of [UP, DOWN]) {
    assert.equal(/\b(insert into|update|delete from|alter table|drop)\b/i.test(sql.replace(/^--.*$/gm, '')), false, 'no table and no row is changed');
  }
});

test('20261231b removes only the notes of this fault, and only once the fault is fixed', () => {
  const sql = TIDY.replace(/^--.*$/gm, '');
  assert.match(sql, /Run 20261231a_OPS_msm_recipe_scan_empty\.sql first\. Nothing was changed\./);
  assert.equal(count(sql, 'delete from'), 1, 'one delete');
  assert.match(sql, /delete from public\.stock_save_queue q\s+where q\.kind = 'msm_recipe'\s+and q\.status = 'failed'\s+and q\.location_id is null\s+and q\.payload = '\{"stage":"scan"\}'::jsonb\s+and q\.last_error = 'record "v_last" is not assigned yet'\s+returning q\.id/);
  assert.equal(/\bupdate\b|status = 'waiting'/i.test(sql), false, 'it never sets a row back to waiting: there is nothing in them to run');
});
