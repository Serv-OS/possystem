// node --test: 20270128b_OPS_stock_import_agreed_terms.sql and its rollback, and the import screen's
// side of it (importMappers: the Agreed until and Allowed difference % columns; agreedPriceRules:
// what the import says about them). No database here: the live import functions are rebuilt from
// the repo's files (fixtures/importFunctionsLive.js) and the file's pieces are swapped on them the
// way the file does it on the database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveImportBodies, migration, piece, swap, timesIn } from '../fixtures/importFunctionsLive.js';
import { parseCsv, mapFile, stageFile, dateOf, agreedRowCount, fieldWordsFor, unusedWords, AGREED_ALIASES } from './importMappers.js';
import { agreedImportWords, agreedFileWords, agreedPatch } from './agreedPriceRules.js';
import { importCountWords } from './itemListRules.js';

const UP = migration('20270128b_OPS_stock_import_agreed_terms.sql');
const DOWN = migration('20270128b_OPS_stock_import_agreed_terms_ROLLBACK.sql');
const CHECK = ['ck', 'act'];
const APPLY = ['decl', 'si', 'end'];
const upOn = (text, names) => names.reduce((t, n) => swap(t, piece(UP, `v_${n}_old`), piece(UP, `v_${n}_new`), n), text);
const downOn = (text, names) => [...names].reverse().reduce((t, n) => swap(t, piece(DOWN, `v_${n}_new`), piece(DOWN, `v_${n}_old`), n), text);

test('both files are plain ASCII, refuse any database but Ops, and carry no function text of their own', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal(/create or replace function/i.test(sql), false, `${name} patches the live functions`);
    assert.doesNotMatch(sql, /^\s*(alter table|create table|drop |grant |revoke )/im, `${name}: no table, no column, no grant changed`);
  }
  assert.match(UP, /Run 20270101a_OPS_stock_import_recipe_how\.sql first\. Nothing was changed\./);
  assert.match(UP, /if position\('Allowed difference must be a number from 0 to 100\.' in v_def\) = 0 then/, 'a second run changes nothing (check)');
  assert.match(UP, /if position\('v_agreed integer := 0;' in v_def\) = 0 then/, 'a second run changes nothing (apply)');
  for (const n of [...CHECK, ...APPLY]) {
    assert.equal(piece(UP, `v_${n}_old`), piece(DOWN, `v_${n}_old`), `the undo puts back the very same ${n} piece`);
    assert.equal(piece(UP, `v_${n}_new`), piece(DOWN, `v_${n}_new`), `the undo looks for the very same new ${n} piece`);
  }
});

test('on the live text: every piece once, and the undo gives both functions back word for word', () => {
  const { apply, check } = liveImportBodies();
  for (const n of CHECK) assert.equal(timesIn(check, piece(UP, `v_${n}_old`)), 1, `check: ${n} once`);
  for (const n of APPLY) assert.equal(timesIn(apply, piece(UP, `v_${n}_old`)), 1, `apply: ${n} once`);
  const c2 = upOn(check, CHECK);
  const a2 = upOn(apply, APPLY);
  assert.equal(downOn(c2, CHECK), check);
  assert.equal(downOn(a2, APPLY), apply);
  // the check's new lines sit in the supplier price branch, after the supplier is found, before the par branch
  const branch = c2.slice(c2.indexOf("elsif p_kind = 'supplier_item' then"), c2.indexOf("elsif p_kind = 'par' then"));
  assert.ok(branch.indexOf('Allowed difference must be a number from 0 to 100.') > branch.indexOf('select m.id into v_sup from stock_co_suppliers m'));
  assert.ok(branch.includes("then 'change'\n           -- 20270128b"), 'new terms are a Change');
  // the apply's new lines sit in the supplier price branch, after its price is written
  const si = a2.slice(a2.indexOf("elsif r.kind = 'supplier_item' then"), a2.indexOf("elsif r.kind = 'bridge' then"));
  assert.ok(si.indexOf('set agreed_until = coalesce(') > si.indexOf("'location_id', null, 'after', round((d ->> 'pack_price')::numeric, 4))));"));
  assert.ok(a2.indexOf("'agreed_terms'") < a2.indexOf('perform public.stock_co__import_flush(v_tl, v_ti, v_by, \'tick\');\n  perform public.stock_co__import_flush(v_ul'), 'counted before the step ends');
});

test('the check: the pack sheet\'s rules, in words', () => {
  const ck = piece(UP, 'v_ck_new');
  assert.ok(ck.includes("'Allowed difference must be a number from 0 to 100.'"), 'the same words as the pack sheet (agreedPatch)');
  assert.equal(agreedPatch({ allowed_diff_pct: '101' }, true).problem, 'Allowed difference must be a number from 0 to 100.');
  assert.match(ck, /case when btrim\(p_data ->> 'allowed_diff_pct'\) !~ '\^\[0-9\]\+\(\\\.\[0-9\]\+\)\?\$' then true\n\s+else btrim\(p_data ->> 'allowed_diff_pct'\)::numeric > 100 end/, 'never cast before the shape is known');
  assert.ok(ck.includes("'Agreed until must be a date, such as 2027-03-31.'"));
  assert.match(ck, /begin\n\s+perform btrim\(p_data ->> 'agreed_until'\)::date;\n\s+exception when others then\n\s+return jsonb_build_object\('action', 'problem', 'problem', 'Agreed until is not a real date\. Check the day and the month\.'\);/);
  assert.match(ck, /and not coalesce\(\(select not m\.accepts_price_changes from stock_co_suppliers m where m\.id = v_sup\), false\) then/, 'a supplier that accepts price changes, or one new in the file, has no agreed prices');
  assert.ok(ck.includes("' accepts price changes, so it has no agreed prices. Untick Accept price changes on the supplier first, or leave Agreed until and Allowed difference empty.'"));
  // a supplier new in this file (v_sup is null) is not on the list yet, so it cannot be unticked: its own words say the order
  const fresh = ck.indexOf('if v_sup is null then');
  assert.ok(fresh > ck.indexOf('and not coalesce((select not m.accepts_price_changes') && fresh < ck.indexOf("' accepts price changes, so it has no agreed prices."), 'checked first, inside the refusal');
  assert.ok(ck.includes("' is new in this file, so it has no agreed prices yet. Import the file with Agreed until and Allowed difference empty first. Then untick Accept price changes on the supplier and import the terms.'"));
  const act = piece(UP, 'v_act_new');
  assert.match(act, /when case when nullif\(btrim\(coalesce\(p_data ->> 'agreed_until', ''\)\), ''\) is null then false\n\s+else btrim\(p_data ->> 'agreed_until'\)::date is distinct from v_x\.agreed_until end then 'change'/);
  assert.match(act, /when case when nullif\(btrim\(coalesce\(p_data ->> 'allowed_diff_pct', ''\)\), ''\) is null then false\n\s+else btrim\(p_data ->> 'allowed_diff_pct'\)::numeric is distinct from v_x\.allowed_diff_pct end then 'change'/);
  for (const words of [ck, act]) assert.doesNotMatch(words, /\btill\b/i);
});

test('the apply: an empty cell leaves the pack as it is, a change is logged as the pack sheet logs it, the count goes on the job', () => {
  const si = piece(UP, 'v_si_new');
  assert.match(si, /set agreed_until = coalesce\(nullif\(btrim\(coalesce\(d ->> 'agreed_until', ''\)\), ''\)::date, si\.agreed_until\),/);
  assert.match(si, /allowed_diff_pct = coalesce\(nullif\(btrim\(coalesce\(d ->> 'allowed_diff_pct', ''\)\), ''\)::numeric, si\.allowed_diff_pct\),/);
  assert.match(si, /row_version = si\.row_version \+ 1, updated_at = now\(\)/);
  assert.match(si, /and \(si\.agreed_until, si\.allowed_diff_pct\) is distinct from/, 'no write and no log when nothing changes');
  assert.match(si, /perform public\.stock_co__log_diff\(v_j\.org_id, null, 'supplier_item', v_id,/, 'one change log line per field, as stock_save_supplier_item writes');
  assert.match(si, /, 'import'\);/);
  assert.ok(si.indexOf('v_agreed := v_agreed + 1;') > si.indexOf('stock_co__log_diff('), 'counted once the row\'s terms are in');
  const end = piece(UP, 'v_end_new');
  assert.match(end, /if coalesce\(p_after, 0\) = 0 or v_agreed > 0 then/, 'the first step always writes it, so the screen can tell');
  assert.match(end, /jsonb_build_object\('agreed_terms', coalesce\(\(j\.counts ->> 'agreed_terms'\)::integer, 0\) \+ v_agreed\)/);
  assert.match(DOWN, /set counts = j\.counts - 'agreed_terms'[\s\S]*where j\.status in \('queued', 'running'\) and j\.counts \? 'agreed_terms';/);
});

const csvOf = (lines) => parseCsv(lines.join('\n'));
const priceRows = (st) => st.rows.filter((r) => r.kind === 'supplier_item');

test('the file: Agreed until and Allowed difference % on a price list, read the venue\'s way', () => {
  const uk = stageFile(mapFile(csvOf([
    'Supplier,Item,Price,Unit of the pack,Agreed until,Allowed difference %',
    'Brakes,Flour,10,kg,31/03/2027,2%',
    'Brakes,Sugar,5,kg,,',
    'Brakes,Salt,1,kg,30/02/2027,150',
    'Brakes,Rice,3,kg,2027-06-30,0',
  ])), { currency: 'GBP' });
  const rows = priceRows(uk);
  assert.deepEqual(rows.map((r) => [r.data.item, r.data.agreed_until, r.data.allowed_diff_pct]), [
    ['Flour', '2027-03-31', 2], ['Sugar', undefined, undefined], ['Salt', undefined, undefined], ['Rice', '2027-06-30', 0],
  ], 'an empty cell sends nothing: the pack keeps what it has; 0% is a value');
  assert.ok(!('agreed_until' in rows[1].data) && !('allowed_diff_pct' in rows[1].data), 'a row without terms is staged exactly as before');
  assert.deepEqual(uk.problems.map((p) => p.words), [
    'Row 4: "30/02/2027" is not a date such as 31/03/2027. Agreed until is left empty.',
    'Row 4: "150" is not a number from 0 to 100. Allowed difference is left empty.',
  ]);
  assert.equal(agreedRowCount(uk.rows), 2);
  // a US venue: a day of numbers is month first, and the example says so
  const us = stageFile(mapFile(csvOf(['Supplier,Item,Price,Unit of the pack,Agreed until,Allowed diff %', 'Sysco,Flour,10,lb,03/31/2027,1.5', 'Sysco,Salt,1,lb,31/03/2027,'])), { currency: 'USD' });
  assert.deepEqual(priceRows(us).map((r) => [r.data.agreed_until, r.data.allowed_diff_pct]), [['2027-03-31', 1.5], [undefined, undefined]]);
  assert.match(us.problems[0].words, /is not a date such as 03\/31\/2027\./);
  assert.equal(fieldWordsFor('USD').agreed_until, 'Agreed until');
  assert.equal(fieldWordsFor('GBP').allowed_diff_pct, 'Allowed difference %');
});

test('only headings that can mean nothing else: a file\'s own Tolerance or Agreed to column is not used, as before', () => {
  assert.deepEqual([...AGREED_ALIASES.agreed_until], ['agreed until', 'agreed price until', 'price agreed until']);
  assert.deepEqual([...AGREED_ALIASES.allowed_diff_pct], ['allowed difference %', 'allowed difference', 'allowed diff %', 'allowed diff']);
  for (const [source, head] of [['csv', 'Supplier,Item,Pack size,Price'], ['csv', 'Supplier,Item,Price,Unit of the pack']]) {
    for (const extra of ['Tolerance', 'Tolerance %', 'Price tolerance', 'Agreed to', 'Fixed until', 'Price fixed until', 'Agreement ends']) {
      const m = mapFile(csvOf([`${head},${extra}`, `Brakes,Milk,${head.includes('Pack size') ? '6 x 1l,' : ''}7.20${head.includes('Unit') ? ',l' : ''},5`]), { source });
      const st = stageFile(m, { currency: 'GBP' });
      const row = priceRows(st)[0];
      assert.ok(row, `${extra}: the price row is read`);
      assert.ok(!('allowed_diff_pct' in row.data) && !('agreed_until' in row.data), `${extra}: never read as agreed terms (a normal supplier's price list would be blocked)`);
      assert.equal(agreedRowCount(st.rows), 0);
      assert.match(unusedWords(m.unknown), new RegExp(extra), `${extra}: listed as not used, as on live`);
    }
  }
  // the pack sheet's own words are read, whatever their case
  const ok = stageFile(mapFile(csvOf(['Supplier,Item,Price,Unit of the pack,AGREED UNTIL,allowed difference', 'Brakes,Flour,10,kg,31/03/2027,2'])), { currency: 'GBP' });
  assert.deepEqual([priceRows(ok)[0].data.agreed_until, priceRows(ok)[0].data.allowed_diff_pct], ['2027-03-31', 2]);
});

test('the check screen headline: a file with agreed terms says "changes to prices or agreed terms", never "price changes" when no price changed', () => {
  // 20270128b counts a row whose terms changed and price did not as a 'change', and stock_import_stage counts it in price_changes
  const counts = { new_items: 0, price_changes: 200, problem: 0 };
  assert.equal(importCountWords(counts, { agreedTerms: true }), '0 new items, 200 changes to prices or agreed terms, 0 problems');
  assert.equal(importCountWords({ ...counts, price_changes: 1 }, { agreedTerms: true }), '0 new items, 1 change to prices or agreed terms, 0 problems');
  assert.equal(importCountWords(counts), '0 new items, 200 price changes, 0 problems', 'a file with no terms reads exactly as before');
  assert.equal(importCountWords(counts, { agreedTerms: false }), '0 new items, 200 price changes, 0 problems');
});

test('dateOf: a real day or nothing, never a guess', () => {
  for (const [t, cur, want] of [
    ['2027-03-31', null, '2027-03-31'], ['2027/3/1', null, '2027-03-01'], ['31/03/2027', 'GBP', '2027-03-31'], ['03/31/2027', 'USD', '2027-03-31'],
    ['1/4/27', 'GBP', '2027-04-01'], ['1/4/27', 'USD', '2027-01-04'], ['31 Mar 2027', 'USD', '2027-03-31'], ['Mar 31, 2027', 'GBP', '2027-03-31'],
    ['1st April 2027', null, '2027-04-01'], ['29/02/2028', null, '2028-02-29'],
  ]) assert.equal(dateOf(t, cur), want, `${t} ${cur}`);
  for (const t of ['31/02/2027', '2027-13-01', '03/31/2027', 'soon', '31 Smarch 2027', '12/12/1999']) assert.equal(dateOf(t, 'GBP'), undefined, t);
  assert.equal(dateOf('', null), null);
  assert.equal(dateOf(null, null), null);
});

test('what the import says about the terms: read, or the database needs its update', () => {
  assert.equal(agreedFileWords(0), '');
  assert.equal(agreedFileWords(1), '1 price row carries Agreed until or Allowed difference %, for a supplier with agreed prices only. When the import has finished, it says whether they were saved.');
  assert.doesNotMatch(agreedFileWords(5), /are saved|will be saved/, 'never promised before the import: until 20270128b runs the database does not read them');
  assert.match(agreedFileWords(1200), /^1,200 price rows carry/);
  assert.equal(agreedImportWords(0, { agreed_terms: 3 }), null, 'no terms in the file: nothing to say');
  assert.equal(agreedImportWords(3, null), null, 'counts not read: nothing claimed');
  assert.deepEqual(agreedImportWords(3, { agreed_terms: 3 }), { tone: 'good', words: 'Agreed until and Allowed difference % read for 3 packs.' });
  assert.deepEqual(agreedImportWords(1, { agreed_terms: 1, refused_total: 0 }), { tone: 'good', words: 'Agreed until and Allowed difference % read for 1 pack.' });
  const before = agreedImportWords(3, { done: 40, refused: 0 });
  assert.equal(before.tone, 'warn', 'a job without the count ran before 20270128b: the terms were left out');
  assert.equal(before.words, 'Agreed until and Allowed difference % were not saved from this file: the database needs an update for them first. Until then, set them on the supplier\'s Items tab with Set agreed terms.');
  for (const w of [agreedFileWords(2), before.words]) { assert.doesNotMatch(w, /[–—]/); assert.doesNotMatch(w, /\btill\b/i); }
});
