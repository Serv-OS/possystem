// portionsRule.test.js (5.12.304, review: the release order). The screens divide a sale by the portions
// a recipe makes only once the database does (20270129a). The owner runs that file by hand and the app
// may go live first: on a database before it a sale takes every line once whatever the Yield says, so
// every figure must be the whole recipe there, the Portions box must wait, and an import must not save a
// dish of 4 portions whose every sale would take all 4. This file proves the old rule (the default) and
// the question the screens ask the database. recipeYield.test.js proves the rule once the file has run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  portionsRuleLive, setPortionsRuleLive, onPortionsRule, checkPortionsRule, portionsRuleFromAnswer, resetPortionsRule,
  PORTIONS_RULE_FN, PORTIONS_WAIT_WORDS, PORTIONS_ASK_AGAIN_MS,
} from './portionsRule.js';
import { recipePortions, salePortions, perPortion, recipeCost, costBreakdownByPurchasedItem } from './costing.js';
import { siteRowModel, wholeBatchSaleWords, withKind, detailsDraft } from './recipeRules.js';
import { costingDraft, portionsShown } from './oneSiteRecipeTools.js';
import { mapFile, parseCsv, stageFile, toStageRows, csvRowsFor } from './importMappers.js';

const SRC = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, SRC), 'utf8');
const near = (a, b, eps = 1e-9) => Math.abs(Number(a) - Number(b)) < eps;

/** A client that answers stock_recipe_portions as told, and counts the asks. */
const client = (answer) => {
  const calls = [];
  return { calls, rpc: async (fn, args) => { calls.push({ fn, args }); return typeof answer === 'function' ? answer() : answer; } };
};

// the worked example's lines (the Lasagne, Yield 4): pasta 1 kg, mozzarella 500 g
const ctx = () => ({ itemsById: {
  pasta: { id: 'pasta', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.004, itemConversions: [] },
  mozz: { id: 'mozz', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.012, itemConversions: [] },
} });
const lasagne = { yieldQty: 4, yieldUnit: 'each', wastagePct: 0, lines: [
  { componentItemId: 'pasta', qty: 1000, unit: 'g' }, { componentItemId: 'mozz', qty: 500, unit: 'g' },
] };

// ── the question the screens ask ───────────────────────────────────────────────────────────────────

test('until the database answers, the old rule holds: a sale takes every line once', () => {
  resetPortionsRule();
  assert.equal(portionsRuleLive(), false);
  assert.equal(PORTIONS_RULE_FN, 'stock_recipe_portions');
});

test('the answer: 4 for (4, each) is the new rule; no such function is the old one; anything else asks again', () => {
  assert.equal(portionsRuleFromAnswer({ data: 4, error: null }), 'live');
  assert.equal(portionsRuleFromAnswer({ data: '4', error: null }), 'live');
  assert.equal(portionsRuleFromAnswer({ data: 1, error: null }), 'old');
  assert.equal(portionsRuleFromAnswer({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }), 'old', 'a database before 20270129a');
  assert.equal(portionsRuleFromAnswer({ data: null, error: { code: '42883' } }), 'old');
  assert.equal(portionsRuleFromAnswer({ data: null, error: { code: '42501', message: 'permission denied' } }), 'unknown');
  assert.equal(portionsRuleFromAnswer({ data: null, error: { message: 'Failed to fetch' } }), 'unknown', 'no network: ask again later');
});

test('checkPortionsRule: one question for every screen, (4, each); the answer reaches every subscriber', async () => {
  resetPortionsRule();
  const c = client({ data: 4, error: null });
  let told = 0;
  const off = onPortionsRule(() => { told += 1; });
  const [a, b] = await Promise.all([checkPortionsRule(c), checkPortionsRule(c)]);
  assert.equal(a, true);
  assert.equal(b, true);
  assert.equal(await checkPortionsRule(c), true);
  assert.deepEqual(c.calls, [{ fn: 'stock_recipe_portions', args: { p_qty: 4, p_unit: 'each' } }], 'asked once');
  assert.equal(portionsRuleLive(), true);
  assert.equal(told, 1, 'a screen re-renders once when the answer comes in');
  off();
  resetPortionsRule();
  assert.equal(told, 1, 'an unsubscribed screen is not told');
});

test('checkPortionsRule: a database before 20270129a is the old rule, asked once; a failed read asks again', async () => {
  resetPortionsRule();
  const before = client({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.stock_recipe_portions' } });
  assert.equal(await checkPortionsRule(before), false);
  assert.equal(await checkPortionsRule(before), false);
  assert.equal(before.calls.length, 1, 'the answer is kept');

  resetPortionsRule();
  let n = 0;
  const flaky = client(() => { n += 1; return n === 1 ? { data: null, error: { message: 'Failed to fetch' } } : { data: 4, error: null }; });
  assert.equal(await checkPortionsRule(flaky), false, 'no answer: the old rule, for now');
  assert.equal(await checkPortionsRule(flaky), true, 'the next screen asks again and is told');
  assert.equal(flaky.calls.length, 2);

  resetPortionsRule();
  const throws = { rpc: async () => { throw new Error('offline'); } };
  assert.equal(await checkPortionsRule(throws), false, 'a throw is a failed read, never a crash');
  assert.equal(await checkPortionsRule(null), false, 'no client (demo): the old rule');
  resetPortionsRule();
});

test('checkPortionsRule: an answer older than 5 minutes is asked again, so an open tab follows a rollback (review)', async () => {
  // A manager's Recipes tab was opened while 20270129a was live; the owner then runs its rollback. Before
  // the fix the tab kept the new rule until the page was reloaded (a quarter plate cost, an open Portions
  // box, an import that saves 'Qty per portion' times the portions).
  resetPortionsRule();
  let gone = false;
  const c = client(() => (gone ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.stock_recipe_portions' } } : { data: 4, error: null }));
  const t0 = 1_000_000;
  assert.equal(await checkPortionsRule(c, { now: t0 }), true);
  gone = true;   // the rollback runs
  assert.equal(await checkPortionsRule(c, { now: t0 + PORTIONS_ASK_AGAIN_MS - 1 }), true, 'within 5 minutes: the kept answer');
  assert.equal(c.calls.length, 1);
  assert.equal(await checkPortionsRule(c, { now: t0 + PORTIONS_ASK_AGAIN_MS }), false, 'after 5 minutes: asked again, the old rule');
  assert.equal(portionsRuleLive(), false);
  assert.equal(c.calls.length, 2);
  assert.equal(PORTIONS_ASK_AGAIN_MS, 5 * 60 * 1000);
  // and the other way: the file runs while a tab is open
  gone = false;
  assert.equal(await checkPortionsRule(c, { now: t0 + 2 * PORTIONS_ASK_AGAIN_MS }), true);
  // an open screen asks again on a timer, so it is told without being opened again
  const hook = read('backoffice/sections/produce/usePortionsRule.js');
  assert.match(hook, /setInterval\(\(\) => \{ checkPortionsRule\(supabase\); \}, PORTIONS_ASK_AGAIN_MS\);/);
  assert.match(hook, /return \(\) => clearInterval\(t\);/);
  resetPortionsRule();
});

// ── every figure follows the database ──────────────────────────────────────────────────────────────

test('the old rule: the Lasagne of 4 portions costs and takes the whole recipe a plate, as the database does', () => {
  resetPortionsRule();
  assert.equal(recipePortions(4, 'each'), 4, 'what the recipe makes (the Portions box)');
  assert.equal(salePortions(4, 'each'), 1, 'what a sale divides by on this database');
  assert.equal(salePortions(4, 'each', true), 4);
  assert.equal(perPortion(15.36, 4, 'each'), 15.36);
  assert.equal(perPortion(15.36, 4, 'each', true), 3.84);
  const c = recipeCost(lasagne, ctx());
  assert.ok(near(c.totalCost, 10));
  assert.ok(near(c.plateCost, 10), 'a sale takes all of it, so the plate is all of it');
  assert.equal(c.portions, 1);
  const bd = costBreakdownByPurchasedItem(lasagne, ctx());
  assert.ok(near(bd.plate, 10));
  assert.ok(near(costBreakdownByPurchasedItem(lasagne, ctx(), null, true).plate, 2.5), 'told the new rule: a quarter');
  // and once the database answers 4, the same recipe costs a quarter a plate
  setPortionsRuleLive(true);
  assert.ok(near(recipeCost(lasagne, ctx()).plateCost, 2.5));
  resetPortionsRule();
});

test('the old rule on the Sites tab: a batch sold here takes the whole batch, and says so', () => {
  const detail = (y, u) => ({ recipe: { id: 'r', kind: 'batch', yield_qty: y, yield_unit: u, gp_target_pct: null },
    sites: [{ location_id: 'a', on: true, menu_item_id: 'mi', sale_price: 12, sale_price_net: 10, cost: 20 }] });
  const site = { id: 'a', name: 'Site A' };
  const costs = new Map([['a', { total: 20, per_yield: 1, missing: [] }]]);
  const old = siteRowModel(site, detail(20, 'each'), costs, null, false);
  assert.equal(old.plate, 20, 'a sale takes the whole batch of 20 cookies here');
  assert.equal(old.wholeBatchSale, 'Each sale takes the whole batch (20 each) until a database update runs.');
  const now = siteRowModel(site, detail(20, 'each'), costs, null, true);
  assert.equal(now.plate, 1, 'once the database divides: 1 cookie');
  assert.equal(now.wholeBatchSale, null);
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 1, yield_unit: 'each' }, false), null, 'a batch of 1 takes 1 either way');
  assert.equal(wholeBatchSaleWords({ kind: 'dish', yield_qty: 4, yield_unit: 'each' }, false), null);
  assert.match(wholeBatchSaleWords({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }, true), /^Each sale takes the whole batch \(10 l\)\. To sell 1 of many/);
});

test('review: a weight or volume batch is told the truth before the update too (the update never divides it)', () => {
  // A soup batch of 10 l sold on the POS: 1 portion before 20270129a AND after it (stock_recipe_portions,
  // costing.js recipePortions), so a sale takes the whole 10 l either way. The words never promise that the
  // update changes it: they are the after update words, before it too.
  const after = 'Each sale takes the whole batch (10 l). To sell 1 of many, give the batch a count yield, such as 20 each.';
  assert.equal(recipePortions(10, 'l'), 1);
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }, false), after, 'before the update');
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }, true), after, 'after the update: the same words');
  for (const live of [false, true]) {
    assert.doesNotMatch(wholeBatchSaleWords({ kind: 'prep', yield_qty: 2, yield_unit: 'kg' }, live), /until a database update runs/, 'a prep of 2 kg');
    assert.match(wholeBatchSaleWords({ kind: 'prep', yield_qty: 2, yield_unit: 'kg' }, live), /^Each sale takes the whole batch \(2 kg\)\. To sell 1 of many/);
    assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 1, yield_unit: 'kg' }, live), null, 'a batch of exactly 1 kg: 1 is 1');
    assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: null, yield_unit: 'l' }, live), null, 'no yield: nothing to say');
  }
  // a count yield is the one the update changes: the words say so before it, and nothing after it
  for (const [q, u] of [[20, 'each'], [2, 'dozen'], [1, 'dozen'], [20, '']]) {
    assert.ok(recipePortions(q, u) > 1, `${q} ${u} is more than 1 portion`);
    assert.match(wholeBatchSaleWords({ kind: 'batch', yield_qty: q, yield_unit: u }, false), /until a database update runs\.$/, `${q} ${u} before`);
    assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: q, yield_unit: u }, true), null, `${q} ${u} after`);
  }
  // the Sites tab row of the soup, sold on the POS, says the same before and after
  const detail = { recipe: { id: 'r', kind: 'batch', yield_qty: 10, yield_unit: 'l', gp_target_pct: null },
    sites: [{ location_id: 'a', on: true, menu_item_id: 'mi', sale_price: 12, sale_price_net: 10, cost: 20 }] };
  const costs = new Map([['a', { total: 20, per_yield: 2, missing: [] }]]);
  assert.equal(siteRowModel({ id: 'a', name: 'Site A' }, detail, costs, null, false).wholeBatchSale, after);
  assert.equal(siteRowModel({ id: 'a', name: 'Site A' }, detail, costs, null, true).wholeBatchSale, after);
});

test('the old rule on the one site screen: the dish costs as 1 portion, the box shows what is saved', () => {
  const dish = { recipeType: 'MENU', yieldQty: 4, yieldUnit: 'each', lines: [] };
  assert.equal(costingDraft(dish, false).yieldQty, 1, 'costed as the database takes it');
  assert.equal(costingDraft(dish, true).yieldQty, 4);
  assert.equal(portionsShown(dish), '4', 'the box still shows what the recipe says');
  assert.equal(costingDraft({ recipeType: 'PREP', yieldQty: 5, yieldUnit: 'kg', lines: [] }, false).yieldQty, 5, 'a prep is costed as typed');
});

test('the Kind box: a batch made a dish keeps its count as portions, or 1 while the box waits', () => {
  const batch = { ...detailsDraft({ id: 'r', name: 'Cookies', kind: 'batch', yield_qty: 20, yield_unit: 'each' }) };
  assert.equal(withKind(batch, 'dish', true).yield_qty, '20');
  assert.equal(withKind(batch, 'dish', false).yield_qty, '1', 'nothing saved that the box cannot show');
  assert.equal(withKind(batch, 'dish', false).yield_unit, 'each');
  assert.equal(withKind({ ...batch, yield_qty: '10', yield_unit: 'l' }, 'dish', true).yield_qty, '1', 'a volume is 1 portion');
  assert.equal(withKind(batch, 'prep', false).yield_qty, batch.yield_qty, 'batch to prep keeps the yield');
  const dish = detailsDraft({ id: 'd', name: 'Lasagne', kind: 'dish', yield_qty: 1, yield_unit: 'each' });
  assert.equal(withKind(dish, 'dish', false).yield_qty, dish.yield_qty);
});

// ── the import ─────────────────────────────────────────────────────────────────────────────────────

test('the old rule on import: a dish of 4 portions comes in as 1 portion, each amount for 1 portion, and says so', () => {
  const csv = [
    'Recipe,Kind,Ingredient,Qty per portion,Qty,Unit,Portions',
    'Lasagne,Dish,Pasta sheets,250,,g,4',
    'Lasagne,Dish,Mozzarella,,500,g,4',
    'Toast,Dish,Bread,,2,each,1',
    'Stock,Batch,Bones,,2,kg,10',
  ].join('\n');
  const problems = [];
  const rows = toStageRows('recipes', csvRowsFor('recipes', parseCsv(csv)).rows, { problems, portionsLive: false });
  const by = Object.fromEntries(rows.map((r) => [r.data.name, r.data]));
  assert.equal(by.Lasagne.yield_qty, 1);
  assert.equal(by.Lasagne.yield_unit, 'each');
  assert.deepEqual(by.Lasagne.lines.map((l) => [l.item, l.qty]), [['Pasta sheets', 250], ['Mozzarella', 125]],
    'the amount per portion as typed; the whole recipe amount over the 4 portions');
  assert.equal(by.Toast.yield_qty, 1);
  assert.deepEqual(by.Toast.lines.map((l) => l.qty), [2], 'a dish of 1 portion as typed');
  assert.equal(by.Stock.yield_qty, 10, 'a batch keeps its yield: a dish that uses it divides by it, as today');
  assert.deepEqual(by.Stock.lines.map((l) => l.qty), [2]);
  assert.deepEqual(problems.map((p) => p.words), ['Row 2: Lasagne makes 4 portions. Until a database update runs it is saved as 1 portion, each amount for 1 portion, so every sale takes 1 portion.']);
  // once the database divides, the same file keeps 4 portions and the whole recipe
  const live = toStageRows('recipes', csvRowsFor('recipes', parseCsv(csv)).rows, { portionsLive: true });
  assert.equal(live[0].data.yield_qty, 4);
  assert.deepEqual(live[0].data.lines.map((l) => l.qty), [1000, 500]);
  // stageFile passes it on, and reads the rule here when not told (the old rule: nothing answered yet)
  resetPortionsRule();
  assert.equal(stageFile(mapFile(parseCsv(csv))).rows[0].data.yield_qty, 1);
  assert.equal(stageFile(mapFile(parseCsv(csv)), { portionsLive: true }).rows[0].data.yield_qty, 4);
});

// ── the wiring ─────────────────────────────────────────────────────────────────────────────────────

test('the screens ask the database and follow its answer', () => {
  const hook = read('backoffice/sections/produce/usePortionsRule.js');
  assert.match(hook, /useSyncExternalStore\(onPortionsRule, portionsRuleLive, portionsRuleLive\)/);
  assert.match(hook, /useEffect\(\(\) => \{ checkPortionsRule\(supabase\); \}, \[\]\);/);
  assert.match(read('backoffice/BackOfficeApp.jsx'), /checkPortionsRule\(supabase\);/, 'asked once at sign in');
  // the one site screen: costed as the database takes it, the box waits with words
  const site = read('backoffice/sections/produce/RecipesSite.jsx');
  assert.match(site, /const costDraft = useMemo\(\(\) => costingDraft\(draft, yieldLive\), \[draft, yieldLive\]\);/);
  assert.match(site, /aria-label="Portions this recipe makes" value=\{portionsShown\(draft\)\}[^\n]*disabled=\{frozen \|\| !yieldLive\}/);
  assert.match(site, /\{yieldLive \? 'A sale takes 1 portion: each amount below divided by this number\.' : PORTIONS_WAIT_WORDS\}/);
  // the company screens
  const details = read('backoffice/sections/produce/RecipeDetailsTab.jsx');
  assert.match(details, /const portionsLocked = locked \|\| !yieldLive;/);
  assert.match(details, /aria-label="Portions this recipe makes"/);
  assert.match(details, /disabled=\{portionsLocked\}/);
  assert.match(details, /onChange=\{\(e\) => onChange\?\.\(withKind\(d, e\.target\.value, yieldLive\)\)\}/);
  const ingredients = read('backoffice/sections/produce/RecipeIngredientsTab.jsx');
  assert.match(ingredients, /const portions = isDish \? salePortions\(recipe\.yield_qty, recipe\.yield_unit, yieldLive\) : 1;/);
  assert.match(ingredients, /perPortion\(t, recipe\.yield_qty, recipe\.yield_unit, yieldLive\)/);
  assert.match(read('backoffice/sections/StockReports.jsx'), /costBreakdownByPurchasedItem\(r, ctx, null, yieldLive\)/);
  // the import asks before it reads a file's recipes
  assert.match(read('backoffice/sections/stock/items/ImportModal.jsx'), /const portionsLive = await askPortionsRule\(\);/);
  assert.match(PORTIONS_WAIT_WORDS, /^Waiting for a database update\. Until it runs, each sale takes every amount in full\.$/);
});
