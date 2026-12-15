// oneSiteCompanyRecord.test.js (5.12.304, owner's rule 14 Dec 2026: no feature only for many sites).
// The one site Recipes screen's tools (Options, Make sizes, Clone, Recipe card, Changes, Shelf life) read
// the recipe's COMPANY record; Recipe missing and Swap an ingredient need the company id. This file proves:
//   1. every way a recipe is made today writes its company record (the SQL, read as it ships);
//   2. a recipe with none (made while its venue was in no company, made before the company records at a
//      company with no stock that day, or one the orphan trigger could not join) is joined to its company
//      when the screen opens it or a save asks for it (stock_recipe_join_company, 20270129c), and its
//      tools then show;
//   3. when the stock scope was not read (its 6 s limit, an error) the screen asks stock_site_scope again
//      for its site, and Recipe missing, Swap and the company tools show only when that says a one site
//      company (5.12.304 review: a failed scope never gives a wider view, and a site manager at a many site
//      company would only be refused).
// The database is never touched: a stand in client records what would be sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createStockApi, runRecipeSave } from './companyData.js';
import { isNotFoundRefusal, NEEDS_UPDATE } from './saveRules.js';
import {
  toolsFor, detailKeyOf, readRecipeTools, toolsWaitWords, oneSiteToolsCompany, TOOLS_UNAVAILABLE, TOOLS_NEED_UPDATE,
  joinRefusalWords, JOIN_REFUSAL_CODES, joinBeforeSwap, swapJoinWords,
} from './oneSiteRecipeTools.js';
import { oneSiteScope, scopeAnswer } from './siteScope.js';

const SRC = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, SRC), 'utf8');
const MIG = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const SITE_FILE = read('backoffice/sections/produce/RecipesSite.jsx');
const TOOLS_FILE = read('backoffice/sections/produce/OneSiteRecipeTools.jsx');
const MISSING_FILE = read('backoffice/sections/produce/RecipeMissing.jsx');
const LIST_FILE = read('backoffice/sections/produce/RecipeList.jsx');
const ITEMS_FILE = read('backoffice/sections/stock/items/StockItemsSplit.jsx');
const RECIPES_LIB = read('lib/stock/recipes.js');
const JOIN_SQL = MIG('20270129c_OPS_stock_recipe_join_company.sql');
const JOIN_ROLLBACK = MIG('20270129c_OPS_stock_recipe_join_company_ROLLBACK.sql');

const LOC = '11111111-0000-4000-8000-000000000001';
const ORG = '44444444-0000-4000-8000-000000000001';
const SITE_RECIPE = '55555555-0000-4000-8000-000000000001';
const CO = '33333333-0000-4000-8000-000000000001';
const NOT_FOUND = { code: '42501', message: 'That record was not found, or this login cannot change it.' };
const MISSING_FN = (fn) => ({ code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache` });

/** A stand in client: answers each rpc from `answers` (a list is answered in turn) and records the calls. */
function fakeClient(answers = {}, tables = {}) {
  const calls = [];
  const queries = [];
  const turn = {};
  return {
    calls, queries,
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      let a = answers[fn];
      if (Array.isArray(a)) { const i = turn[fn] || 0; turn[fn] = i + 1; a = a[Math.min(i, a.length - 1)]; }
      if (a === undefined) return { data: null, error: MISSING_FN(fn) };
      return typeof a === 'function' ? a(args) : a;
    },
    from: (table) => {
      const q = { table, steps: [] };
      queries.push(q);
      const chain = new Proxy({}, {
        get(_t, prop) {
          if (prop === 'then') return (res, rej) => Promise.resolve(tables[table] ?? { data: null, error: null }).then(res, rej);
          return (...args) => { q.steps.push([prop, ...args]); return chain; };
        },
      });
      return chain;
    },
  };
}

const dish = { recipeType: 'MENU', id: SITE_RECIPE, rowVersion: 3, name: 'Lasagne', yieldQty: 1, yieldUnit: 'each', menuItemId: 'm7',
  lines: [{ componentItemId: 'pasta', qty: 1, unit: 'kg' }] };
const SAVED = { data: { ok: true, id: CO, row_version: 4, site_recipe_id: SITE_RECIPE, site_row: { id: SITE_RECIPE, row_version: 4 }, cost: null, queued: [] }, error: null };
const JOINED = (made) => ({ data: { ok: true, id: CO, site_recipe_id: SITE_RECIPE, made }, error: null });

// ── 1. every way a recipe is made writes its company record ─────────────────────────────────────

test('made today: a save, the import, a clone and a Recipe tab all make the company record first', () => {
  // stock_save_recipe, newest body (20261027a): a new recipe is a company record, then its site row
  const native3 = MIG('20261027a_OPS_stock_native_3.sql');
  const at = native3.indexOf('CREATE OR REPLACE FUNCTION public.stock_save_recipe(p_recipe jsonb');
  assert.ok(at > 0, 'stock_save_recipe is in 20261027a');
  const save = native3.slice(at, native3.indexOf('$function$;', native3.indexOf('AS $function$', at)));
  assert.match(save, /insert into stock_co_recipes select \(v_new\)\.\*;/, 'the company record');
  assert.match(save, /v_sid := public\.stock_co__new_site_recipe\(v_id, v_loc\);/, 'the site row made from it');
  assert.match(save, /public\.stock_co__recipe_on_at\(v_id, v_s,/, 'on at more sites through the same rule');
  // a saved recipe is found through its link at the site; with none the save says 'not found'
  assert.match(save, /v_id := public\.stock_co__company_id\('recipe', coalesce\(\(v_d ->> 'id'\)::uuid, v_sid\)\);/);
  // no later file changes stock_save_recipe (a later body would need this test read again)
  for (const f of fs.readdirSync(new URL('../../../supabase/migrations/', import.meta.url))) {
    if (f.slice(0, 9) <= '20261027a' || /ROLLBACK/.test(f) || !f.endsWith('.sql')) continue;
    assert.doesNotMatch(MIG(f), /create or replace function public\.stock_save_recipe\(/i, `${f} changes stock_save_recipe`);
  }
  // the site row and its link row come from the company record (0a)
  const native0a = MIG('20261021a_OPS_stock_native_0a.sql');
  const nsr = native0a.slice(native0a.indexOf('create or replace function public.stock_co__new_site_recipe(p_recipe uuid, p_loc uuid)'));
  assert.match(nsr.slice(0, 3000), /method, photo, status, archived_at, company_ref\)/);
  assert.match(nsr.slice(0, 3000), /insert into stock_co_recipe_sites \(recipe_id, org_id, location_id, on_here, site_recipe_id\)/);
  // on at a site (the import, Clone's sites): a site row made from the company record when it has none
  const onAt = native3.slice(native3.indexOf('CREATE OR REPLACE FUNCTION public.stock_co__recipe_on_at('));
  assert.match(onAt.slice(0, 6000), /v_sid := public\.stock_co__new_site_recipe\(p_recipe, p_loc\);/);
  // the import: a company record first (stock_co__recipe_put), then on at the row's sites
  const imp = MIG('20261208a_OPS_stock_import_unit_bridges.sql');
  assert.match(imp, /v_put := public\.stock_co__recipe_put\(v_j\.org_id, null,/);
  assert.match(imp, /v_on := public\.stock_co__recipe_on_at\(v_id, v_s, null, 'Added by ' \|\| v_by, v_by\);/);
  // any other insert of a site recipe: the orphan trigger joins it, and never stops the insert
  assert.match(native0a, /create trigger stock_co_orphan after insert on public\.recipes\n\s+for each row when \(new\.company_ref is null\) execute function public\.stock_co__orphan\(\);/);
  assert.match(native0a, /perform public\.stock_co__orphan_row\(tg_table_name, new\.id, 0\);\n\s+exception when others then\n\s+raise warning 'stock_co__orphan: % row % was saved without a company record/,
    'the gap this file closes: the trigger warns and the recipe stays with none');
  // the screens: the one site Recipes save and a made item's Recipe tab both go through runRecipeSave
  assert.match(RECIPES_LIB, /return runRecipeSave\(\{ client: supabase \}, draft, locationId, opts\);/);
  assert.match(ITEMS_FILE, /saveRecipeWithLines\(/);
  assert.match(SITE_FILE, /saveRecipeWithLines\(/);
});

// ── 2. a recipe with no company record is joined ─────────────────────────────────────────────────

test('isNotFoundRefusal: only the database\'s "not found" (42501), never another refusal', () => {
  assert.equal(isNotFoundRefusal(NOT_FOUND), true);
  assert.equal(isNotFoundRefusal({ code: '42501', message: 'Not allowed: this screen cannot change recipes.' }), false);
  assert.equal(isNotFoundRefusal({ code: 'PGRST202', message: 'That record was not found' }), false);
  assert.equal(isNotFoundRefusal({ message: 'That record was not found, or this login cannot change it.' }), false, 'no code: not the database');
  assert.equal(isNotFoundRefusal(null), false);
  assert.equal(isNotFoundRefusal('That record was not found'), false);
});

test('save: a recipe with no company record is joined once, then saved once more (one site and a Recipe tab)', async () => {
  const c = fakeClient({ stock_save_recipe: [{ data: null, error: NOT_FOUND }, SAVED], stock_recipe_join_company: JOINED(true) });
  const r = await runRecipeSave({ client: c }, dish, LOC, { section: 'produce' });
  assert.deepEqual(c.calls.map((x) => x.fn), ['stock_save_recipe', 'stock_recipe_join_company', 'stock_save_recipe']);
  assert.deepEqual(c.calls[1].args, { p_site_recipe: SITE_RECIPE, p_section: 'produce' });
  assert.deepEqual(c.calls[2].args, c.calls[0].args, 'the very same save, once more');
  assert.equal(r.error, null); assert.equal(r.stage, null); assert.equal(r.data.id, SITE_RECIPE);
  // a made item's Recipe tab saves as Inventory: the join is asked as Inventory too
  const inv = fakeClient({ stock_save_recipe: [{ data: null, error: NOT_FOUND }, SAVED], stock_recipe_join_company: JOINED(true) });
  const batch = { ...dish, recipeType: 'BATCH', outputItemId: 'sauce', menuItemId: null };
  const r2 = await runRecipeSave({ client: inv }, batch, LOC, { section: 'inventory' });
  assert.equal(inv.calls[1].args.p_section, 'inventory'); assert.equal(r2.error, null);
});

test('save: the first refusal stands when the join made nothing, refused, or is not on the database yet', async () => {
  for (const [why, join] of [
    ['the record was there (a refusal for another reason)', JOINED(false)],
    ['the join refused', { data: null, error: { code: '42501', message: 'Not allowed: this login cannot change stock at this site.' } }],
    ['the site is in no company', { data: null, error: { code: '55000', message: 'This site is in no company yet, so its recipes cannot use the recipe tools.' } }],
    ['before 20270129c', undefined],
  ]) {
    const c = fakeClient({ stock_save_recipe: [{ data: null, error: NOT_FOUND }, SAVED], ...(join ? { stock_recipe_join_company: join } : {}) });
    const r = await runRecipeSave({ client: c }, dish, LOC);
    assert.equal(c.calls.length, 2, `${why}: the save, the join, no second save`);
    assert.equal(r.stage, 'recipe'); assert.equal(r.error.message, NOT_FOUND.message, `${why}: the save's own words`);
  }
  // a new recipe, another refusal, someone saving first, a database without the save: one call, as before
  for (const [what, d, answer] of [
    ['a new recipe', { ...dish, id: undefined, rowVersion: undefined }, { data: null, error: NOT_FOUND }],
    ['another refusal', dish, { data: null, error: { code: '42501', message: 'Not allowed: this screen cannot change recipes.' } }],
    ['saved first', dish, { data: { ok: false, conflict: { by_name: 'Sam' }, error: 'Sam saved this first. Reload to see the change, then save again.' }, error: null }],
  ]) {
    const c = fakeClient({ stock_save_recipe: answer, stock_recipe_join_company: JOINED(true) });
    const r = await runRecipeSave({ client: c }, d, LOC);
    assert.equal(c.calls.length, 1, `${what}: no join`); assert.equal(r.stage, 'recipe');
  }
  const none = fakeClient({});
  const gone = await runRecipeSave({ client: none }, dish, LOC);
  assert.equal(none.calls.length, 1); assert.equal(gone.error.message, NEEDS_UPDATE);
});

/** A stockApi stand in: recipeDetail answers in turn; joinRecipeToCompany answers once per call. */
function fakeApi({ reads, join }) {
  const calls = [];
  let i = 0;
  return {
    calls,
    recipeDetail: async (key) => { calls.push(['read', key]); const a = reads[Math.min(i, reads.length - 1)]; i += 1; return a; },
    joinRecipeToCompany: async (key, section) => { calls.push(['join', key, section]); return typeof join === 'function' ? join() : join; },
  };
}
const READ_OK = { data: { recipe: { id: CO, org_id: ORG, kind: 'dish', shelf_life_days: null } }, error: null };
const READ_NOT_FOUND = { data: null, error: NOT_FOUND };

test('tools: a recipe with a company record reads it, by its own site id, with no join', async () => {
  assert.equal(detailKeyOf({ id: SITE_RECIPE, companyRef: CO }), SITE_RECIPE, 'the site recipe id, not company_ref');
  assert.equal(detailKeyOf({ id: SITE_RECIPE, companyRef: null }), SITE_RECIPE, 'a row whose company_ref was never stamped too');
  assert.equal(detailKeyOf({ name: 'New' }), null, 'a new recipe: nothing to read');
  const api = fakeApi({ reads: [READ_OK], join: JOINED(true) });
  const res = await readRecipeTools(api, SITE_RECIPE, { joins: new Map() });
  assert.deepEqual(api.calls, [['read', SITE_RECIPE]]);
  assert.equal(res.failed, false); assert.equal(res.data.recipe.id, CO); assert.equal(res.joined, false);
  // the tools show from the company read; company_ref on the site row is not needed
  assert.equal(toolsFor({ id: SITE_RECIPE, companyRef: null, recipeType: 'MENU' }, res.data).saved, true);
  assert.equal(toolsFor({ id: SITE_RECIPE, companyRef: CO, recipeType: 'MENU' }, null).saved, false, 'no company read, no tools');
  assert.equal(toolsFor({ companyRef: CO, recipeType: 'MENU' }, res.data).saved, false, 'not saved, no tools');
});

test('tools: a recipe with no company record is joined once, read again, and its tools show', async () => {
  const api = fakeApi({ reads: [READ_NOT_FOUND, READ_OK], join: { data: { ok: true, id: CO, made: true }, error: null } });
  const res = await readRecipeTools(api, SITE_RECIPE, { joins: new Map() });
  assert.deepEqual(api.calls, [['read', SITE_RECIPE], ['join', SITE_RECIPE, 'produce'], ['read', SITE_RECIPE]]);
  assert.equal(res.failed, false); assert.equal(res.joined, true);
  assert.equal(toolsFor({ id: SITE_RECIPE, recipeType: 'PREP' }, res.data).sizes, true, 'Make sizes, Clone, card, Changes');
  // two reads at once (the screen's reload and its own read): ONE join, both wait for it
  const joins = new Map();
  let release;
  const gate = new Promise((r) => { release = r; });
  const both = fakeApi({ reads: [READ_NOT_FOUND, READ_NOT_FOUND, READ_OK, READ_OK], join: () => gate.then(() => ({ data: { ok: true, made: true }, error: null })) });
  const a = readRecipeTools(both, SITE_RECIPE, { joins });
  const b = readRecipeTools(both, SITE_RECIPE, { joins });
  await new Promise((r) => setTimeout(r, 0));
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(both.calls.filter((x) => x[0] === 'join').length, 1, 'never a second join');
  assert.equal(ra.failed, false); assert.equal(rb.failed, false);
  assert.equal([ra.joined, rb.joined].filter(Boolean).length, 1);
});

test('tools: when the join cannot make the record, the screen says why in the database\'s words', async () => {
  // refused (a login with no Produce, a many sites login without Stock control all, a site in no company)
  const words = 'This site is in no company yet, so its recipes cannot use the recipe tools. Ask ServOS to add the site to its company.';
  const joins = new Map();
  const api = fakeApi({ reads: [READ_NOT_FOUND], join: { data: null, error: { code: '55000', message: words } } });
  const res = await readRecipeTools(api, SITE_RECIPE, { joins });
  assert.equal(res.failed, true); assert.equal(res.why, words);
  assert.equal(toolsWaitWords('error', res.why), `The recipe tools are not available for this recipe. ${words}`);
  // read again (Save, Make sizes, any reload): the same words, never a second join in this visit
  const again = await readRecipeTools(api, SITE_RECIPE, { joins });
  assert.equal(again.why, words);
  assert.equal(api.calls.filter((x) => x[0] === 'join').length, 1);
  // before 20270129c: the database needs an update, said plainly
  const old = fakeApi({ reads: [READ_NOT_FOUND], join: { data: null, error: new Error(NEEDS_UPDATE), needsUpdate: true } });
  const r2 = await readRecipeTools(old, SITE_RECIPE, { joins: new Map() });
  assert.equal(r2.why, 'update'); assert.equal(toolsWaitWords('error', r2.why), TOOLS_NEED_UPDATE);
  // the join never reached the database (the network): no words of its own, asked again next time
  const netJoins = new Map();
  const net = fakeApi({ reads: [READ_NOT_FOUND, READ_NOT_FOUND, READ_OK], join: { data: null, error: new TypeError('Failed to fetch') } });
  const r3 = await readRecipeTools(net, SITE_RECIPE, { joins: netJoins });
  assert.equal(r3.why, null); assert.equal(toolsWaitWords('error', r3.why), TOOLS_UNAVAILABLE);
  assert.equal(netJoins.has(SITE_RECIPE), false);
  await readRecipeTools(net, SITE_RECIPE, { joins: netJoins });
  assert.equal(net.calls.filter((x) => x[0] === 'join').length, 2);
  // a read that failed for any other reason is never a join
  const down = fakeApi({ reads: [{ data: null, error: new TypeError('Failed to fetch') }], join: JOINED(true) });
  const r4 = await readRecipeTools(down, SITE_RECIPE, { joins: new Map() });
  assert.equal(r4.failed, true); assert.equal(r4.why, null);
  assert.deepEqual(down.calls, [['read', SITE_RECIPE]]);
});

test('tools: a join that failed in passing (a timeout, a lock, a deadlock, the pool, a login) is asked again, in plain words (review)', async () => {
  // These carry a code, but they are not the join refusing: before the fix their Postgres text was shown
  // as the reason and the failure was kept for the whole visit, so the tools and Shelf life stayed off.
  for (const error of [
    { code: '57014', message: 'canceling statement due to statement timeout' },
    { code: '55P03', message: 'canceling statement due to lock timeout' },
    { code: '40P01', message: 'deadlock detected' },
    { code: 'PGRST003', message: 'Timed out acquiring connection from connection pool.' },
    { code: 'PGRST303', message: 'JWT expired' },
  ]) {
    assert.equal(joinRefusalWords(error), '', `${error.code} is a passing failure`);
    const joins = new Map();
    let n = 0;
    const api = fakeApi({ reads: [READ_NOT_FOUND, READ_NOT_FOUND, READ_OK], join: () => (n++ === 0 ? { data: null, error } : { data: { ok: true, made: true }, error: null }) });
    const r1 = await readRecipeTools(api, SITE_RECIPE, { joins });
    assert.equal(r1.failed, true); assert.equal(r1.why, null, `${error.code}: never the database's text`);
    assert.equal(toolsWaitWords('error', r1.why), TOOLS_UNAVAILABLE);
    assert.equal(joins.has(SITE_RECIPE), false, `${error.code}: not kept`);
    const r2 = await readRecipeTools(api, SITE_RECIPE, { joins });
    assert.equal(r2.failed, false, `${error.code}: the next read joins and the tools show`);
    assert.equal(api.calls.filter((x) => x[0] === 'join').length, 2);
  }
  // the join's own refusals are kept, with their words
  assert.deepEqual([...JOIN_REFUSAL_CODES], ['42501', '55000', '22023']);
  for (const code of JOIN_REFUSAL_CODES) assert.equal(joinRefusalWords({ code, message: ' Words. ' }), 'Words.');
  assert.equal(joinRefusalWords(null), '');
});

test('Swap: each recipe here with no company record is joined first, and one that cannot be is named (review)', async () => {
  // Swap reads company records only (stock_co__swap_plan, stock_swap_ingredient), so a recipe with none
  // would keep the old ingredient while the count said the recipes changed.
  const recipes = [
    { id: 'r-latte', name: 'Latte', companyRef: CO },
    { id: 'r-mocha', name: 'Mocha', companyRef: null },
    { id: 'r-flat', name: 'Flat white', companyRef: null },
    { id: 'r-old', name: 'Old cup', companyRef: null, archivedAt: '2026-12-01' },
  ];
  const joins = new Map();
  const calls = [];
  const api = { joinRecipeToCompany: async (key, section) => { calls.push([key, section]); return key === 'r-flat'
    ? { data: null, error: { code: '55000', message: 'That recipe could not be joined to its company.' } }
    : { data: { ok: true, made: true }, error: null }; } };
  const ans = await joinBeforeSwap(api, recipes, { joins });
  assert.deepEqual(calls, [['r-mocha', 'produce'], ['r-flat', 'produce']], 'only live recipes with no company record');
  assert.equal(ans.made, 1);
  assert.deepEqual(ans.left, [{ name: 'Flat white', why: 'That recipe could not be joined to its company.' }]);
  assert.equal(swapJoinWords(ans), 'Swap cannot change these recipes yet: Flat white. That recipe could not be joined to its company.');
  // the same joins as the tools: a second Swap asks again only for what failed in passing
  await joinBeforeSwap(api, recipes, { joins });
  assert.equal(calls.length, 2, 'a made join and a refusal are kept');
  // every recipe ready: no words
  assert.equal(swapJoinWords({ made: 0, left: [] }), null);
  // before 20270129c, and a passing failure
  assert.equal(swapJoinWords({ left: [{ name: 'Mocha', why: 'update' }] }), 'Swap cannot change these recipes until a database update runs: Mocha. Ask ServOS to run it.');
  assert.equal(swapJoinWords({ left: [{ name: 'Mocha', why: null }] }), 'Swap cannot change these recipes yet: Mocha. Check the connection, then press Swap an ingredient again.');
  const many = { left: ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => ({ name, why: null })) };
  assert.match(swapJoinWords(many), /^Swap cannot change these recipes yet: A, B, C, D, E and 2 more\./);
  for (const w of [swapJoinWords(many), swapJoinWords({ left: [{ name: 'Mocha', why: 'update' }] })]) {
    assert.doesNotMatch(w, /[–—]/); assert.doesNotMatch(w, /\btill\b/i);
  }
  // the screen: joins before the dialog opens, reloads when it made records, and shows the words in it
  const open = SITE_FILE.slice(SITE_FILE.indexOf('const openSwap = async'), SITE_FILE.indexOf('const archive = async'));
  assert.match(open, /if \(holdsUnsavedChanges\(/, 'unsaved changes still wait first');
  assert.match(open, /const ans = await joinBeforeSwap\(stockApi, recipes, \{ joins: joins\.current \}\);/);
  assert.match(open, /notice = swapJoinWords\(ans\);/);
  assert.match(open, /if \(ans\.made > 0\) await reload\(keepOpen\(draft\)\);/);
  assert.ok(open.indexOf('joinBeforeSwap') < open.indexOf('setSwapOpen(true)'), 'joined before the dialog opens');
  assert.match(SITE_FILE, /<SwapIngredientModal orgId=\{orgId\} notice=\{swapNotice\}/);
  assert.match(read('backoffice/sections/produce/SwapIngredientModal.jsx'), /\{notice && <Notice tone="warn">\{notice\}<\/Notice>\}/);
});

test('tools: the words a person reads while the tools are not shown', () => {
  assert.equal(toolsWaitWords('loading'), 'Loading the recipe tools…');
  assert.equal(toolsWaitWords('error'), TOOLS_UNAVAILABLE);
  assert.equal(toolsWaitWords('error', 'update'), TOOLS_NEED_UPDATE);
  assert.equal(toolsWaitWords('error', '  '), TOOLS_UNAVAILABLE);
  for (const w of [TOOLS_UNAVAILABLE, TOOLS_NEED_UPDATE, toolsWaitWords('error', 'x')]) {
    assert.doesNotMatch(w, /[–—]/, 'no long dashes'); assert.doesNotMatch(w, /\btill\b/i, 'POS, never till');
  }
});

test('the screen: the tools read by the site recipe id, through readRecipeTools, and say why (source)', () => {
  assert.match(SITE_FILE, /const detailKey = toolsOn \? detailKeyOf\(draft\) : null;/);
  assert.match(SITE_FILE, /readRecipeTools\(stockApi, detailKey, \{ joins: joins\.current \}\)/);
  assert.match(SITE_FILE, /const joins = useRef\(new Map\(\)\);/, 'one join per recipe for the visit');
  assert.doesNotMatch(SITE_FILE, /draft\?\.companyRef \|\| null/, 'the read no longer waits for company_ref');
  assert.doesNotMatch(SITE_FILE, /stockApi\.recipeDetail\(companyId\)/);
  assert.match(SITE_FILE, /\}, \[detailKey, detailTick\]\);/, 'read again after every reload (detailTick)');
  assert.match(SITE_FILE, /state=\{toolsState\} why=\{toolsOn \? \(mine\?\.why \?\? null\) : null\}/);
  assert.match(TOOLS_FILE, /\{toolsWaitWords\(state === 'loading' \? 'loading' : 'error', why\)\}/);
  assert.doesNotMatch(TOOLS_FILE, /'The recipe tools are not available for this recipe right now\. Reload the page to try again\.'/, 'the words live in one place');
  // the screen keeps its signature (siteIdWiring.test.js pins it)
  assert.match(SITE_FILE, /export default function RecipesSite\(\{ siteId = null \} = \{\}\)/);
});

// ── 3. Recipe missing, Swap and the company tools when the scope was not read ────────────────────

/** stock_site_scope's answer for this site: a company of one open site, or of two. */
const scopeRow = (multi) => ({ data: { org_id: ORG, home_site: LOC, open_count: multi ? 2 : 1, multi, level: 'sites',
  sites: [{ id: LOC, name: 'Here', status: 'active' }, ...(multi ? [{ id: 'other-site', name: 'There', status: 'active' }] : [])] }, error: null });
const readScope = (multi, level = 'all') => scopeAnswer({ scope: { ...scopeRow(multi).data, orgId: ORG, homeSite: LOC, multi, level, sites: scopeRow(multi).data.sites, ready: true, failed: false } });
const failedScope = scopeAnswer({ scope: oneSiteScope(LOC) });

test('company tools: the scope that was read decides, and its company is used', () => {
  assert.deepEqual(oneSiteToolsCompany({ scope: readScope(false), check: null, siteId: LOC }), { orgId: ORG, tools: 'ready' }, 'a one site company');
  assert.deepEqual(oneSiteToolsCompany({ scope: { ...readScope(false), orgId: null }, siteId: LOC }), { orgId: null, tools: 'ready' },
    'a venue in no company: the tools say why (the join answers in words), Recipe missing and Swap wait');
  // the check is never used while the scope was read, whatever it says
  assert.deepEqual(oneSiteToolsCompany({ scope: readScope(false), check: scopeRow(true), siteId: LOC }), { orgId: ORG, tools: 'ready' });
});

test('company tools: a scope that was not read is checked again, and only a one site company gets them (review)', () => {
  assert.equal(failedScope.failed, true); assert.equal(failedScope.multi, false); assert.equal(failedScope.orgId, null);
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: null, siteId: LOC }), { orgId: null, tools: 'checking' }, 'the check is on its way: the tools wait');
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: scopeRow(false), siteId: LOC }), { orgId: ORG, tools: 'ready' }, 'one site: the tools show in its company');
  // the review case: a MANY site company whose scope was not read lands on this screen (Recipes.jsx sends any
  // multi false scope here). Its company tools would only meet 'Not allowed: this is set by head office.'
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: scopeRow(true), siteId: LOC }), { orgId: null, tools: 'none' }, 'many sites: no company tools');
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: { data: null, error: { message: 'timeout' } }, siteId: LOC }), { orgId: null, tools: 'none' }, 'the check failed too');
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: MISSING_FN('stock_site_scope') && { data: null, error: MISSING_FN('stock_site_scope') }, siteId: LOC }), { orgId: null, tools: 'none' });
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: { data: { junk: true }, error: null }, siteId: LOC }), { orgId: null, tools: 'none' }, 'an answer that is not a scope');
  assert.deepEqual(oneSiteToolsCompany({ scope: failedScope, check: { data: { ...scopeRow(false).data, org_id: null }, error: null }, siteId: LOC }), { orgId: null, tools: 'none' }, 'one site in no company');
  assert.deepEqual(oneSiteToolsCompany(), { orgId: null, tools: 'checking' });
});

test('company tools: the check is one read of stock_site_scope for this site, and nothing reads locations.org_id', async () => {
  const c = fakeClient({ stock_site_scope: scopeRow(false) });
  const r = await createStockApi(c).siteScope(LOC);
  assert.equal(r.error, null); assert.equal(r.data.org_id, ORG);
  assert.deepEqual(c.calls, [{ fn: 'stock_site_scope', args: { p_location_id: LOC } }]);
  assert.equal(c.queries.length, 0, 'no table read');
  const none = await createStockApi(fakeClient()).siteScope(LOC);
  assert.ok(none.error, 'a database without it: an answer with an error, never a throw');
  assert.equal(typeof createStockApi(c).siteCompany, 'undefined', 'the site\'s company alone cannot tell one site from many: gone');
  // the screen: asked only when the scope was not read, kept per site, and it gates every company tool
  assert.match(SITE_FILE, /if \(!sc\.failed \|\| !locId\) return undefined;/);
  assert.match(SITE_FILE, /stockApi\.siteScope\(locId\)\.then\(\(r\) => \{ if \(live\) setScopeCheck\(\{ loc: locId, answer: r \}\); \}\);/);
  assert.match(SITE_FILE, /const company = oneSiteToolsCompany\(\{ scope: sc, check: scopeCheck\.loc === locId \? scopeCheck\.answer : null, siteId: locId \}\);/);
  assert.match(SITE_FILE, /const orgId = company\.orgId;/);
  assert.match(SITE_FILE, /const toolsOn = company\.tools === 'ready';/);
  assert.match(SITE_FILE, /const detailKey = toolsOn \? detailKeyOf\(draft\) : null;/, 'no company read, and so no join, unless the tools show');
  assert.match(SITE_FILE, /const toolsState = toolsOn \? detailState : company\.tools === 'checking' \? 'loading' : 'error';/);
  assert.match(SITE_FILE, /state=\{toolsState\} why=\{toolsOn \? \(mine\?\.why \?\? null\) : null\}/);
  assert.doesNotMatch(SITE_FILE, /siteCompany|recipeToolsOrg|detail\?\.recipe\?\.org_id/, 'never the open recipe\'s company, never locations.org_id');
  // what a person sees under a saved recipe while the tools do not show
  assert.equal(toolsWaitWords('loading'), 'Loading the recipe tools…');
  assert.equal(toolsWaitWords('error', null), TOOLS_UNAVAILABLE);
});

test('company id: Swap, the Recipe missing tab and its list all use it; many sites keep the scope\'s (source)', async () => {
  assert.match(SITE_FILE, /\{orgId && !locked && <Btn kind="soft" onClick=\{openSwap\} disabled=\{swapJoining\}>/);
  assert.match(SITE_FILE, /<SwapIngredientModal orgId=\{orgId\}/);
  assert.match(SITE_FILE, /\.\.\.\(orgId \? \[\['missing', 'Recipe missing'\]\] : \[\]\)/);
  assert.match(SITE_FILE, /\{mode === 'missing' && orgId && \(/);
  assert.match(SITE_FILE, /<RecipeMissing orgId=\{orgId\} \/>/);
  assert.doesNotMatch(SITE_FILE, /sc\.orgId && !locked/);
  assert.doesNotMatch(SITE_FILE, /orgId=\{sc\.orgId\}/);
  // the list: the scope's company first, the one given second
  assert.match(MISSING_FILE, /export default function RecipeMissing\(\{ onOpen = null, orgId: companyOrg = null \} = \{\}\)/);
  assert.match(MISSING_FILE, /const orgId = sc\.orgId \|\| companyOrg \|\| null;/);
  assert.match(LIST_FILE, /<RecipeMissing orgCtx=\{orgCtx\} onOpen=\{onOpen\} \/>/, 'many sites: unchanged, the scope\'s company');
  // the list and Swap send that company id to the database, which checks it (stock_recipe_missing, recipes page)
  const c = fakeClient({ stock_recipe_missing: { data: { rows: [] }, error: null } });
  await createStockApi(c).recipeMissing({ orgId: ORG, sites: [LOC] });
  assert.equal(c.calls[0].args.p_org, ORG);
});

// ── 4. the SQL file (20270129c) as it ships ─────────────────────────────────────────────────────

/** The SQL with its comment lines left out (what runs). */
const code = (sql) => sql.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
const bodyOf = (sql) => {
  const a = sql.indexOf('AS $function$') + 'AS $function$'.length;
  return sql.slice(a, sql.indexOf('$function$;', a));
};

test('20270129c: one new function, OPS only, the guard of a save, grants to signed in logins only', () => {
  assert.match(JOIN_SQL, /OPS DB ONLY {3}project ref {2}tbetcegmszzotrwdtqhi/);
  assert.match(JOIN_SQL, /if to_regclass\('public\.user_locations'\) is null or to_regclass\('public\.billing_state'\) is not null then/);
  for (const dep of ['stock_co__orphan_row(text,uuid,integer)', 'stock_co__company_id(text,uuid)', 'stock_co__guard(uuid,text,text,uuid[])',
    'stock_co__section(text,text[])', 'stock_co__signed_in()'])
    assert.ok(JOIN_SQL.includes(`to_regprocedure('public.${dep}') is null`), `checks ${dep} is there first`);
  assert.match(JOIN_SQL, /set local lock_timeout = '3s';\nset local statement_timeout = '60s';/);
  assert.match(JOIN_SQL, /CREATE OR REPLACE FUNCTION public\.stock_recipe_join_company\(p_site_recipe uuid, p_section text DEFAULT NULL::text\)\n RETURNS jsonb\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO 'public', 'pg_temp'\nAS \$function\$/);
  assert.equal((JOIN_SQL.match(/CREATE OR REPLACE FUNCTION/gi) || []).length, 1, 'adds one function, changes no other');
  assert.doesNotMatch(code(JOIN_SQL), /\b(alter|drop|truncate|create)\s+table\b|\binsert\s+into\b|\bupdate\s+\w+\s+set\b|\bdelete\s+from\b|\bdrop\b/i, 'no table and no row is touched by the file itself');
  assert.match(JOIN_SQL, /revoke all on function public\.stock_recipe_join_company\(uuid, text\) from public, anon, authenticated, service_role;/);
  assert.match(JOIN_SQL, /grant execute on function public\.stock_recipe_join_company\(uuid, text\) to authenticated;/);
  assert.equal((JOIN_SQL.match(/grant execute/g) || []).length, 1, 'never anon');
  assert.match(JOIN_SQL, /notify pgrst, 'reload schema';/);
  // the body: signed in, the section, the site row, its company, the guard of a save, then the orphan rule
  const body = bodyOf(JOIN_SQL);
  const order = ['perform public.stock_co__signed_in();',
    "v_section := public.stock_co__section(p_section, array['produce', 'inventory']);",
    'select r.location_id, r.company_ref into v_loc, v_ref from recipes r where r.id = p_site_recipe;',
    'select l.org_id into v_org from locations l where l.id = v_loc;',
    "perform public.stock_co__guard(v_org, v_section, 'company', array[v_loc]);",
    "v_id := public.stock_co__company_id('recipe', p_site_recipe);",
    "v_made := public.stock_co__orphan_row('recipes', p_site_recipe, 0);"];
  let at = -1;
  for (const step of order) { const i = body.indexOf(step); assert.ok(i > at, `in order: ${step}`); at = i; }
  // a recipe that has its company record is answered with it, and nothing is written
  assert.match(body, /if v_id is not null then\n\s+return jsonb_build_object\('ok', true, 'id', v_id, 'site_recipe_id', p_site_recipe, 'made', false\);/);
  // the guard runs before any answer that says a company record exists (no peeking without reach)
  assert.ok(body.indexOf('stock_co__guard(') < body.indexOf("'made', false"));
  // the same 'not found' words the screens look for; a site in no company says so plainly
  assert.ok(body.includes(`raise exception '${NOT_FOUND.message}' using errcode = '42501';`));
  assert.ok(isNotFoundRefusal(NOT_FOUND));
  assert.match(body, /This site is in no company yet, so its recipes cannot use the recipe tools\. Ask ServOS to add the site to its company\./);
  // a site row that names a record with no link is never guessed at; a lock wait is never hidden
  assert.match(body, /if v_ref is not null then\n\s+raise exception 'This recipe could not be joined to its company\. Ask ServOS to check it\.'/);
  assert.match(body, /when lock_not_available or deadlock_detected or query_canceled then\n\s+raise;/);
  assert.match(body, /if v_made is null or v_id is distinct from v_made then/);
});

test('20270129c: the body check matches the body, the rollback drops only it, both ASCII with no long dashes', () => {
  const md5 = crypto.createHash('md5').update(bodyOf(JOIN_SQL)).digest('hex');
  assert.equal((JOIN_SQL.match(new RegExp(md5, 'g')) || []).length, 2, 'the second run check and the check row');
  assert.ok(JOIN_ROLLBACK.includes(`md5(p.prosrc) <> '${md5}'`), 'the rollback stops if the function changed since');
  assert.match(JOIN_ROLLBACK, /drop function if exists public\.stock_recipe_join_company\(uuid, text\);/);
  assert.equal((code(JOIN_ROLLBACK).match(/\bdrop\b/gi) || []).length, 1, 'drops nothing else');
  assert.match(JOIN_ROLLBACK, /if to_regclass\('public\.user_locations'\) is null or to_regclass\('public\.billing_state'\) is not null then/);
  assert.match(JOIN_ROLLBACK, /select to_regprocedure\('public\.stock_recipe_join_company\(uuid,text\)'\) is null as function_gone;/);
  for (const [name, sql] of [['file', JOIN_SQL], ['rollback', JOIN_ROLLBACK]]) {
    assert.ok(![...sql].some((ch) => ch.charCodeAt(0) > 127), `${name}: ASCII only`);
    assert.doesNotMatch(sql, /\btill\b/i, `${name}: POS, never till`);
  }
  // the name is new: no other file makes a function of this name
  for (const f of fs.readdirSync(new URL('../../../supabase/migrations/', import.meta.url))) {
    if (!f.endsWith('.sql') || f.startsWith('20270129c_')) continue;
    assert.doesNotMatch(MIG(f), /function public\.stock_recipe_join_company/i, `${f} has one too`);
  }
  // the screens ask for it by that name and those arguments
  const c = fakeClient({ stock_recipe_join_company: JOINED(true) });
  return createStockApi(c).joinRecipeToCompany(SITE_RECIPE).then((r) => {
    assert.deepEqual(c.calls, [{ fn: 'stock_recipe_join_company', args: { p_site_recipe: SITE_RECIPE, p_section: 'produce' } }]);
    assert.equal(r.data.made, true);
  });
});
