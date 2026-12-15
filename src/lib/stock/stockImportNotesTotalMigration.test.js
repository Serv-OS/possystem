// node --test: 20270128a_OPS_stock_import_notes_total.sql and its rollback. The import's apply
// function counts EVERY note of a step, past the 50 the queue row keeps, onto the import job
// (counts.refused_total), so the screen can say "Showing the first 50 of 73 notes".
// No database here (Claude never runs SQL; Peter runs the file): this pins what CI can see. The
// live function text is rebuilt from the repo's files (fixtures/importFunctionsLive.js), and the
// file's pieces are swapped on it the way the file does on the database: each is there exactly
// once, the result counts at every note, and the undo gives the live text back word for word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveImportBodies, migration, piece, swap, timesIn } from '../fixtures/importFunctionsLive.js';

const UP = migration('20270128a_OPS_stock_import_notes_total.sql');
const DOWN = migration('20270128a_OPS_stock_import_notes_total_ROLLBACK.sql');
const B_UP = migration('20270128b_OPS_stock_import_agreed_terms.sql');
const NAMES = ['decl', 'pos', 'on', 'how', 'row', 'end'];
const up = (text) => NAMES.reduce((t, n) => swap(t, piece(UP, `v_${n}_old`), piece(UP, `v_${n}_new`), n), text);
const down = (text) => [...NAMES].reverse().reduce((t, n) => swap(t, piece(DOWN, `v_${n}_new`), piece(DOWN, `v_${n}_old`), n), text);

test('both files are plain ASCII, refuse any database but Ops, and carry no function text of their own', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only (the SQL editor garbles anything else)`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal(/create or replace function/i.test(sql), false, `${name} patches the live function, it carries none of its own`);
    assert.doesNotMatch(sql, /^\s*(alter table|create table|drop |grant |revoke )/im, `${name}: no table, no column, no grant changed`);
  }
  assert.match(UP, /Run 20270101a_OPS_stock_import_recipe_how\.sql first\. Nothing was changed\./);
  assert.match(UP, /if position\('v_noted integer := 0;' in v_def\) = 0 then/, 'a second run changes nothing');
  assert.match(UP, /1 each was expected\. Nothing was changed\./, 'a piece not there exactly once: nothing changes');
  for (const n of NAMES) {
    assert.equal(piece(UP, `v_${n}_old`), piece(DOWN, `v_${n}_old`), `the undo puts back the very same ${n} piece`);
    assert.equal(piece(UP, `v_${n}_new`), piece(DOWN, `v_${n}_new`), `the undo looks for the very same new ${n} piece`);
  }
});

test('on the live text: every piece is there exactly once, and the undo gives it back word for word', () => {
  const { apply } = liveImportBodies();
  for (const n of NAMES) assert.equal(timesIn(apply, piece(UP, `v_${n}_old`)), 1, `${n} is in the live function once`);
  const made = up(apply);
  for (const n of NAMES) assert.equal(timesIn(made, piece(UP, `v_${n}_new`)), 1, `${n} is in the new function once`);
  assert.equal(down(made), apply, 'the undo restores the live body word for word');
  assert.ok(made.includes('v_noted integer := 0;'), 'the marker the second run looks for');
  // with 20270128b in either order: the two files never touch each other's pieces
  const bPieces = [['decl', 'v_decl'], ['si', 'v_si'], ['end', 'v_end']].map(([, v]) => [piece(B_UP, `${v}_old`), piece(B_UP, `${v}_new`)]);
  const withB = (t) => bPieces.reduce((x, [o, nw]) => swap(x, o, nw), t);
  const both = up(withB(apply));
  assert.equal(both, withB(up(apply)), 'the same function whichever file runs first');
  assert.equal(down(both), withB(apply), 'this undo leaves 20270128b as it was');
});

test('what the function now does: every note counted, the 50 kept as before, the total on the import job', () => {
  const made = up(liveImportBodies().apply);
  // the four places a note is made, each counted before (and whatever) the cap of 50
  assert.equal(timesIn(made, 'v_noted := v_noted + 1;'), 4, 'POS product not matched, recipe not on, How refused, row refused');
  assert.equal(timesIn(made, 'jsonb_array_length(v_refused) < 50'), 4, 'the queue row still keeps the first 50 only');
  const posAt = made.indexOf('if v_mn <> 1 then');
  assert.ok(made.indexOf('v_noted := v_noted + 1;', posAt) < made.indexOf('if jsonb_array_length(v_refused) < 50 then', posAt), 'counted before the cap is asked');
  const howAt = made.indexOf('exception when others then\n              v_noted := v_noted + 1;');
  assert.ok(howAt > made.indexOf('public.stock_co__set_how(v_id, v_s,'), 'the How refusal is counted in its own handler');
  const rowAt = made.indexOf("update stock_co_import_rows x set done = true, problem = left(sqlerrm, 300)");
  assert.equal(made.slice(rowAt).split('\n')[1].trim(), 'v_noted := v_noted + 1;', 'a refused row is counted where its problem is written');
  // the total: started by the first step, added to by every step after it, never begun mid job
  const end = piece(UP, 'v_end_new');
  assert.match(end, /if coalesce\(p_after, 0\) = 0 or v_j\.counts \? 'refused_total' then/);
  assert.match(end, /jsonb_build_object\('refused_total', coalesce\(\(j\.counts ->> 'refused_total'\)::integer, 0\) \+ v_noted\)/);
  assert.match(end, /row_version = j\.row_version \+ 1, updated_at = now\(\)/);
  assert.ok(made.indexOf("'refused_total'") < made.indexOf("return jsonb_build_object('last_row', v_last, 'rows', v_rows, 'refused', v_refused,"), 'written before the step answers');
  assert.match(made, /return jsonb_build_object\('last_row', v_last, 'rows', v_rows, 'refused', v_refused,\n\s+'finished', /, 'the answer to the queue step is exactly as before');
});

test('the total reaches the screen with no new read, and survives the end of the job', () => {
  const d1 = migration('20261024a_OPS_stock_native_1.sql');
  // stock_import_check, the read the screen already makes, hands back the job's counts
  const check = d1.slice(d1.indexOf('create or replace function public.stock_import_check('), d1.indexOf('-- STEP 8. THE BULK HELPERS'));
  assert.match(check, /'counts', v_j\.counts/);
  // stock_co__d1_step adds to the counts when the job is done, never replaces them
  const step = d1.slice(d1.indexOf('create or replace function public.stock_co__d1_step('), d1.indexOf('-- STEP 9. THE SAVES OF THE COMPANY LIST'));
  assert.match(step, /counts = ij\.counts \|\| jsonb_build_object\('done', /);
  // the undo of a running job takes the key away rather than leave a total that would come up short
  assert.match(DOWN, /set counts = j\.counts - 'refused_total'[\s\S]*where j\.status in \('queued', 'running'\) and j\.counts \? 'refused_total';/);
});
