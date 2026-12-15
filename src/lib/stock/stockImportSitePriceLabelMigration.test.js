// node --test: 20270128c_OPS_stock_import_site_price_label.sql and its rollback. No database here: the live
// import check function is rebuilt from the repo's files (fixtures/importFunctionsLive.js), 20270128b's
// pieces are swapped on it as that file does on the database, and then this file's piece, the same way.
//
// The fault it puts right: a supplier price row that names a site sets the price AT THAT SITE (the apply
// hands the site to stock_co__price_apply), and a one site company's import names its site on every price
// row (importMappers.toStageRows). But the check screen's Same or Change was read against the company
// price, so a site with its own price could show Same when its price was about to change, or Change when
// nothing would change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveImportBodies, migration, piece, swap, timesIn } from '../fixtures/importFunctionsLive.js';
import { mapFile, parseCsv, stageFile } from './importMappers.js';

const B = migration('20270128b_OPS_stock_import_agreed_terms.sql');
const B_DOWN = migration('20270128b_OPS_stock_import_agreed_terms_ROLLBACK.sql');
const UP = migration('20270128c_OPS_stock_import_site_price_label.sql');
const DOWN = migration('20270128c_OPS_stock_import_site_price_label_ROLLBACK.sql');
const MARK = '-- 20270128c: a row that names a site sets the price at that site';

// the check function as it is once 20270128b has run (the text this file patches)
const checkAfterB = () => ['ck', 'act'].reduce((t, n) => swap(t, piece(B, `v_${n}_old`), piece(B, `v_${n}_new`), `b ${n}`), liveImportBodies().check);
const upC = (t) => swap(t, piece(UP, 'v_lbl_old'), piece(UP, 'v_lbl_new'), 'c up');
const downC = (t) => swap(t, piece(DOWN, 'v_lbl_new'), piece(DOWN, 'v_lbl_old'), 'c down');
const downB = (t) => ['ck', 'act'].reverse().reduce((x, n) => swap(x, piece(B_DOWN, `v_${n}_new`), piece(B_DOWN, `v_${n}_old`), `b down ${n}`), t);

test('both files are plain ASCII, refuse any database but Ops, patch the live text in place and change no table', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal(/create or replace function/i.test(sql), false, `${name} patches the live function`);
    assert.doesNotMatch(sql, /^\s*(alter table|create table|drop |grant |revoke |update |insert |delete )/im, `${name}: no table, no column, no grant, no row changed`);
    assert.match(sql, /perform set_config\('lock_timeout', '3s', true\);/);
    assert.match(sql, /raise exception 'stock_co__import_check_row holds the piece % times, 1 was expected\. Nothing was changed\.', n1;/, `${name}: refuses when the text is not as expected`);
    assert.match(sql, /not has_function_privilege\('authenticated', 'public\.stock_co__import_check_row\(uuid,text,jsonb\)', 'execute'\) as still_owner_only;/, `${name}: a check row at the end`);
    assert.doesNotMatch(sql, /\btill\b/i);
  }
  // runs after 20270128b and patches the text it leaves
  assert.match(UP, /if position\('Allowed difference must be a number from 0 to 100\.' in pg_get_functiondef\('public\.stock_co__import_check_row\(uuid,text,jsonb\)'::regprocedure\)\) = 0 then\n\s+raise exception 'Run 20270128b_OPS_stock_import_agreed_terms\.sql first\. Nothing was changed\.';/);
  assert.match(UP, new RegExp(`if position\\('${MARK}' in v_def\\) = 0 then`), 'a second run changes nothing');
  assert.match(DOWN, new RegExp(`if position\\('${MARK}' in v_def\\) > 0 then`), 'a second undo changes nothing');
  assert.equal(piece(UP, 'v_lbl_old'), piece(DOWN, 'v_lbl_old'), 'the undo puts back the very same piece');
  assert.equal(piece(UP, 'v_lbl_new'), piece(DOWN, 'v_lbl_new'), 'the undo looks for the very same new piece');
  assert.ok(piece(UP, 'v_lbl_new').includes(MARK), 'the marker a second run looks for is in the new piece');
  assert.match(UP, /label_reads_site_price, *\n?.*agreed_terms_still_in/s);
});

test('on the text 20270128b leaves: the piece once, and the undo gives the function back word for word', () => {
  const b = checkAfterB();
  assert.equal(timesIn(b, piece(UP, 'v_lbl_old')), 1);
  const c = upC(b);
  assert.notEqual(c, b);
  assert.equal(timesIn(c, piece(UP, 'v_lbl_new')), 1);
  assert.equal(downC(c), b, 'the undo gives back exactly what 20270128b left');
  // the piece sits in the supplier price branch, after the pack is found and before Same or Change
  const branch = c.slice(c.indexOf("elsif p_kind = 'supplier_item' then"), c.indexOf("elsif p_kind = 'par' then"));
  assert.ok(branch.includes(MARK), 'in the supplier price branch');
  assert.ok(branch.indexOf('select * into v_x from stock_co_supplier_items si where si.id = v_id;') < branch.indexOf(MARK));
  assert.ok(branch.indexOf('v_x.pack_price := coalesce(') < branch.indexOf("case when (p_data ->> 'pack_price')::numeric is distinct from v_x.pack_price then 'change'"),
    'the price at the site is in place before Same or Change is worked out');
  assert.ok(branch.indexOf("case when (p_data ->> 'pack_price')::numeric is distinct from v_x.pack_price then 'change'\n           -- 20270128b") > 0,
    "20270128b's own lines are untouched");
});

test('the two undos do not depend on each other: the lines of 20270128b and of this file do not overlap', () => {
  const live = liveImportBodies().check;
  const c = upC(checkAfterB());
  // 20270128b's undo still finds each of its pieces once with this file in, and takes only its own lines out
  for (const n of ['ck', 'act']) assert.equal(timesIn(c, piece(B_DOWN, `v_${n}_new`)), 1, `b ${n}`);
  const bGone = downB(c);
  assert.equal(timesIn(bGone, piece(DOWN, 'v_lbl_new')), 1, 'this file\'s lines are still whole');
  assert.equal(downC(bGone), live, 'b undone first, then this: the function as it was before both');
  assert.equal(downB(downC(c)), live, 'this undone first, then b: the same');
});

test('Same or Change: read against the price the site pays, found as the apply finds the site', () => {
  const lbl = piece(UP, 'v_lbl_new');
  const { apply } = liveImportBodies();
  // the site lookup is the apply's own (same name rule, same order, one site)
  const applySite = apply.slice(apply.indexOf("elsif r.kind = 'supplier_item' then"), apply.indexOf("elsif r.kind = 'bridge' then"));
  assert.ok(applySite.includes("where l.org_id = v_j.org_id and nullif(btrim(coalesce(d ->> 'site', '')), '') is not null and lower(l.name) = lower(btrim(d ->> 'site'))\n         order by l.id limit 1;"));
  assert.ok(lbl.includes("where l.org_id = v_org and nullif(btrim(coalesce(p_data ->> 'site', '')), '') is not null and lower(l.name) = lower(btrim(p_data ->> 'site'))\n     order by l.id limit 1;"));
  // the apply sets the site's own price when the row names a site
  assert.ok(applySite.includes("elsif v_loc is not null then\n          perform public.stock_co__price_apply(v_j.org_id, jsonb_build_array(jsonb_build_object('supplier_item_id', v_id, 'item_id', v_item,\n                    'location_id', v_loc,"));
  // the label: the site's own price, else the company price it follows; no site or no pack there: the company price
  assert.match(lbl, /if v_loc is not null then\n\s+v_x\.pack_price := coalesce\(\(select x\.price_here from stock_co_supplier_item_sites x\n\s+where x\.supplier_item_id = v_id and x\.location_id = v_loc\), v_x\.pack_price\);\n\s+end if;/);
  // the declared variable it uses is the check's own (no new declare piece is needed)
  assert.match(liveImportBodies().check, /^ {2}v_loc uuid;$/m);
  assert.match(liveImportBodies().check, /^ {2}v_x record;$/m, 'v_x is a record, so its field can take the price at the site');
});

test('a one site import names its site on every price row, so this is the label its rows get', () => {
  const site = { id: 'site-1', name: 'Joes Pizza' };
  const st = stageFile(mapFile(parseCsv(['Supplier,Item,Price,Unit of the pack', 'Brakes,Flour,10,kg', 'Brakes,Milk,1.2,l'].join('\n')), { oneSite: site }), { oneSite: site, currency: 'GBP' });
  const rows = st.rows.filter((r) => r.kind === 'supplier_item');
  assert.equal(rows.length, 2);
  for (const r of rows) assert.equal(r.data.site, 'Joes Pizza', 'the site the check reads the price at');
});
