// oneSiteRecipeTools.test.js (5.12.304, owner's rule 14 Dec 2026: no feature only for many sites).
// A one site company's Recipes screen (RecipesSite) now has the tools the company recipe page has.
// Each tool is proven twice: the rule in plain assert, and the wiring by reading the source the way the
// neighbouring tests do. The database is never touched: a fake client records what would be sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recipeSaveArgs } from './saveRules.js';
import { createStockApi } from './companyData.js';
import { recipeCost, computeRecipe } from './costing.js';
import { recipeFields, detailsDraft, detailsPatch, swapSpec } from './recipeRules.js';
import {
  shelfLifeInput, usablePctInput, withUsableDefaults, unusablePctLine, toolsFor, draftIsSaved, unlinkedDishes, linkableProducts,
  cloneSites, cloneRequest, cloneDoneWords, portionsShown, portionsInput, costingDraft, siteLineCost,
} from './oneSiteRecipeTools.js';

const SRC = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, SRC), 'utf8');
const SITE_FILE = read('backoffice/sections/produce/RecipesSite.jsx');
const TOOLS_FILE = read('backoffice/sections/produce/OneSiteRecipeTools.jsx');
const CLONE_FILE = read('backoffice/sections/produce/OneSiteCloneModal.jsx');
const DETAILS_FILE = read('backoffice/sections/produce/RecipeDetailsTab.jsx');
const OPTIONS_FILE = read('backoffice/sections/produce/RecipeOptionsEditor.jsx');

const LOC = '11111111-0000-4000-8000-000000000001';
const ITEM = '22222222-0000-4000-8000-000000000001';
const CO = '33333333-0000-4000-8000-000000000001';

/** A client that records each rpc and answers ok. */
const fakeClient = () => {
  const calls = [];
  return { calls, rpc: async (fn, args) => { calls.push({ fn, args }); return { data: { ok: true, id: CO, recipes: [{}, {}] }, error: null }; } };
};

// ── 1. Shelf life (days) on a batch or prep recipe ──────────────────────────────────────────────

test('Shelf life: a batch or prep recipe sends shelf_life_days, and only when the screen holds a value', () => {
  const prep = { recipeType: 'PREP', id: 's1', name: 'Dough', outputItemId: ITEM, yieldQty: 5, yieldUnit: 'kg', lines: [] };
  assert.ok(!('shelf_life_days' in recipeSaveArgs(prep, LOC).p_recipe), 'not read yet: a save never clears it');
  assert.equal(recipeSaveArgs({ ...prep, shelfLifeDays: '3' }, LOC).p_recipe.shelf_life_days, 3);
  assert.equal(recipeSaveArgs({ ...prep, shelfLifeDays: '' }, LOC).p_recipe.shelf_life_days, null, 'a blank box is no limit');
  assert.equal(recipeSaveArgs({ ...prep, recipeType: 'BATCH', shelfLifeDays: 2 }, LOC).p_recipe.shelf_life_days, 2);
  assert.ok(!('shelf_life_days' in recipeSaveArgs({ recipeType: 'MENU', name: 'Pizza', shelfLifeDays: '4', lines: [] }, LOC).p_recipe), 'a dish has no shelf life');
  assert.deepEqual(shelfLifeInput('3'), { value: 3, error: null });
  assert.deepEqual(shelfLifeInput('  '), { value: null, error: null });
  assert.equal(shelfLifeInput('2.5').error, 'Shelf life is a whole number of days.');
  assert.equal(shelfLifeInput('-1').error, 'Shelf life is a whole number of days.');
});

test('Shelf life: the database accepts the field by this name, and the one site screen shows the box on Prep', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261025a_OPS_stock_native_2.sql', import.meta.url), 'utf8');
  assert.match(sql, /when 'recipe' then '\{[^\n]*"shelf_life_days":"int"/, 'stock_co__clean lists shelf_life_days for a recipe');
  assert.match(sql, /shelf_life_days, msm_product_id, row_version/, 'the recipe update writes it');
  assert.match(SITE_FILE, /aria-label="Shelf life \(days\)"/);
  assert.match(SITE_FILE, /upd\('shelfLifeDays', e\.target\.value\)/);
  assert.match(SITE_FILE, /shelfLifeInput\(draft\.shelfLifeDays\)/, 'checked in words before the save');
  assert.match(SITE_FILE, /shelfLifeDays: ''/, 'a new prep recipe starts with the box empty');
  // the box sits in the Prep branch of the form, not the dish one
  assert.ok(SITE_FILE.indexOf('>Shelf life (days)</label>') > SITE_FILE.indexOf('Recipe name</label>'));
});

// ── 2. Usable % on a line ───────────────────────────────────────────────────────────────────────

test('Usable %: a line sends its usable_pct; blank is 100; 0 and over 100 are refused in words', () => {
  const dish = { recipeType: 'MENU', name: 'Burger', menuItemId: 'm1', lines: [
    { componentItemId: ITEM, qty: 200, unit: 'g', usablePct: '80' },
    { componentItemId: ITEM, qty: 1, unit: 'each', usablePct: '' },
    { componentItemId: ITEM, qty: 1, unit: 'each' },
  ] };
  assert.deepEqual(recipeSaveArgs(dish, LOC).p_lines.map((l) => l.usable_pct), [80, 100, 100]);
  assert.deepEqual(usablePctInput('80'), { value: 80, error: null });
  assert.equal(usablePctInput('0').error, 'Usable % is a number above 0, up to 100.');
  assert.equal(usablePctInput('101').error, 'Usable % is a number above 0, up to 100.');
  assert.equal(unusablePctLine({ lines: [{ qty: 1, usablePct: '90' }, { qty: 2, usablePct: '0' }] }).index, 1);
  assert.equal(unusablePctLine({ lines: [{ qty: 0, usablePct: '0' }] }), null, 'a line with no amount is not saved, so it is not checked');
  assert.equal(withUsableDefaults({ lines: [{ usablePct: '' }, { usablePct: 70 }] }).lines[0].usablePct, 100);
});

test('Usable %: the plate cost counts it, and the screen has the box on every line', () => {
  const ctx = { itemsById: { beef: { id: 'beef', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.01, itemConversions: [] } } };
  const at = (usablePct) => recipeCost({ yieldQty: 1, yieldUnit: 'each', wastagePct: 0, lines: [{ componentItemId: 'beef', qty: 100, unit: 'g', usablePct }] }, ctx).totalCost;
  assert.equal(at(100), 1);
  assert.equal(at(50), 2, 'half usable costs twice as much');
  assert.match(SITE_FILE, /aria-label="Usable %"/);
  assert.match(SITE_FILE, /updLine\(i, 'usablePct', e\.target\.value\)/);
  assert.match(SITE_FILE, /unusablePctLine\(draft\)/, 'refused in words before the save');
  assert.match(SITE_FILE, /costRecipeWith\(costDraft, ctx\)/, 'a blank box never breaks the live cost');
});

test('Usable %: the cost beside each line counts it too, so the lines add up to the plate', () => {
  // the proof that found it: pasta at 0.004 a g, 1 kg, Usable % 80 showed 4.00 beside the line and 5.00 in the plate
  const ctx = () => ({
    itemsById: {
      pasta: { id: 'pasta', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.004, itemConversions: [] },
      mozz: { id: 'mozz', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.012, itemConversions: [] },
      box: { id: 'box', kind: 'PURCHASED', baseUnit: 'each', currentCost: 0.25, itemConversions: [] },
    },
  });
  const c = ctx();
  const pasta = { componentItemId: 'pasta', qty: 1, unit: 'kg', usablePct: 80 };
  assert.equal(Math.round(siteLineCost(pasta, c.itemsById.pasta, c) * 100) / 100, 5, '1 kg at 80% usable is 1.25 kg bought: 5.00');
  assert.equal(siteLineCost({ ...pasta, usablePct: 100 }, c.itemsById.pasta, c), 4);
  assert.equal(siteLineCost({ ...pasta, usablePct: '' }, c.itemsById.pasta, c), 4, 'blank is 100, as the plate reads it');
  assert.equal(siteLineCost({ ...pasta, usablePct: null }, c.itemsById.pasta, c), 4);
  assert.equal(siteLineCost({ ...pasta, usablePct: undefined }, c.itemsById.pasta, c), 4);
  for (const bad of [0, '0', -5, 'x']) assert.equal(siteLineCost({ ...pasta, usablePct: bad }, c.itemsById.pasta, c), null, `${bad}: no cost (the save says why)`);
  assert.throws(() => siteLineCost({ ...pasta, unit: 'l' }, c.itemsById.pasta, c), 'a unit that cannot be read throws, as the plate does (unit?)');
  // the lines add up to the recipe total the plate is worked out from, to the last digit, whatever the Usable %
  const draft = { yieldQty: 4, yieldUnit: 'each', wastagePct: 0, lines: [
    pasta, { componentItemId: 'mozz', qty: 500, unit: 'g', usablePct: '' }, { componentItemId: 'box', qty: 4, unit: 'each', usablePct: 33.3 },
  ] };
  const costDraft = costingDraft({ ...draft, recipeType: 'MENU' });
  const sum = draft.lines.reduce((a, l) => a + siteLineCost(l, ctx().itemsById[l.componentItemId], c), 0);
  const plate = computeRecipe(costDraft, { baseUnit: 'each', itemConversions: [] }, ctx(), new Set());
  assert.ok(Math.abs(sum - plate.totalCost) < 1e-12, `lines ${sum} = recipe ${plate.totalCost}`);
  assert.ok(Math.abs(sum / 4 - plate.plateCost) < 1e-12, 'and over the 4 portions, the plate');
  // the screen shows that figure beside each line
  assert.match(SITE_FILE, /lc = siteLineCost\(l, comp, ctx\);/);
  assert.doesNotMatch(SITE_FILE, /toBase\(Number\(l\.qty\), l\.unit, comp\) \* componentUnitCost/, 'not the old figure that left out the Usable %');
});

// ── 3. Options and option rules ─────────────────────────────────────────────────────────────────

test('Options: shown under a saved dish only, through the company editor and stock_save_option_rule', async () => {
  const detail = { recipe: { id: CO, kind: 'dish' } };
  assert.equal(toolsFor({ id: 's1', companyRef: CO, recipeType: 'MENU' }, detail).options, true);
  assert.equal(toolsFor({ id: 's1', companyRef: CO, recipeType: 'PREP' }, detail).options, false);
  assert.equal(toolsFor({ id: 's1', companyRef: CO, recipeType: 'MENU' }, null).saved, false, 'no company read, no tools');
  assert.equal(toolsFor({ id: 's1', companyRef: null, recipeType: 'MENU' }, detail).saved, false, 'a recipe with no company record has none');
  assert.match(TOOLS_FILE, /<RecipeOptionsEditor detail=\{detail\} editable=\{!locked\} reload=\{onChanged\} oneSite \/>/);
  assert.match(TOOLS_FILE, />Options<\/Btn>/);
  const c = fakeClient();
  await createStockApi(c).saveOptionRule({ recipe_id: CO, kind: 'replace', option_name: 'Oat milk' }, null);
  assert.equal(c.calls[0].fn, 'stock_save_option_rule');
  assert.equal(c.calls[0].args.p_rule.recipe_id, CO, 'the rule belongs to the company recipe');
  // a one site company has no Multi site menu: its box is left out, every other box stays
  assert.match(OPTIONS_FILE, /\{!oneSite && \(\n\s+<Field label="Menu product \(optional\)"/);
  assert.match(OPTIONS_FILE, /label="Option name"/);
});

// ── 4. Make sizes ───────────────────────────────────────────────────────────────────────────────

test('Make sizes: the company modal, waiting for a save, through stock_make_sizes', async () => {
  assert.match(TOOLS_FILE, /<MakeSizesModal detail=\{detail\}/);
  assert.match(TOOLS_FILE, /disabled=\{waits \|\| !\(detail\?\.lines \|\| \[\]\)\.length\} onClick=\{\(\) => setModal\('sizes'\)\}/);
  const c = fakeClient();
  const r = await createStockApi(c).makeSizes(CO, [{ name: 'Large', factor: 1.4 }], 3);
  assert.equal(c.calls[0].fn, 'stock_make_sizes');
  assert.deepEqual(c.calls[0].args.p_sizes, [{ name: 'Large', factor: 1.4 }]);
  assert.equal(r.error, null);
});

// ── 5. Clone ────────────────────────────────────────────────────────────────────────────────────

const dishDetail = () => ({
  recipe: { id: CO, name: 'Margherita', kind: 'dish', food_kind: 'food', yield_qty: 1, yield_unit: 'each', wastage_pct: 0, gp_target_pct: 70 },
  lines: [{ id: 'l1', component_item_id: ITEM, name: 'Mozzarella', qty: 125, unit: 'g', usable_pct: 100 }],
});

test('Clone: a copy with every line, on the one site, sold as a POS product with no recipe', async () => {
  assert.deepEqual(cloneSites(LOC, 'mi-9'), [{ location_id: LOC, on: true, menu_item_id: 'mi-9' }]);
  assert.deepEqual(cloneSites(LOC), [{ location_id: LOC, on: true, menu_item_id: null }]);
  assert.deepEqual(cloneSites(null), []);
  const req = cloneRequest(dishDetail(), '', LOC, 'mi-9');
  assert.equal(req.recipe.name, 'Margherita (copy)');
  assert.equal(req.recipe.location_id, LOC);
  assert.equal(req.recipe.recipe_type, 'MENU');
  assert.deepEqual(req.lines.map((l) => [l.component_item_id, l.qty, l.unit]), [[ITEM, 125, 'g']]);
  assert.deepEqual(req.sites, [{ location_id: LOC, on: true, menu_item_id: 'mi-9' }]);
  assert.equal(req.version, null);
  // a batch copy never names a POS product
  const batch = { recipe: { id: CO, name: 'Sauce', kind: 'batch', output_item_id: ITEM, yield_qty: 5, yield_unit: 'l' }, lines: dishDetail().lines };
  assert.equal(cloneRequest(batch, 'Sauce 2', LOC, 'mi-9').sites[0].menu_item_id, null);
  assert.equal(cloneRequest(dishDetail(), 'x', null), null, 'no site, no copy');
  const c = fakeClient();
  await createStockApi(c).saveRecipe(req);
  assert.equal(c.calls[0].fn, 'stock_save_recipe');
  assert.equal(c.calls[0].args.p_recipe.sites[0].location_id, LOC);
  assert.equal(c.calls[0].args.p_lines.length, 1);
  assert.match(cloneDoneWords('Margherita (copy)', 'Margherita 12 inch'), /sells as Margherita 12 inch/);
  assert.match(cloneDoneWords('Margherita (copy)', ''), /Recipes with no POS product yet/);
  assert.match(CLONE_FILE, /stockApi\.saveRecipe\(req\)/);
  assert.match(TOOLS_FILE, /<OneSiteCloneModal detail=\{detail\} siteId=\{siteId\}/);
});

test('Clone and Make sizes make a dish with no POS product: the screen lists it and lets it be sold as one', () => {
  const recipes = [
    { id: 'a', recipeType: 'MENU', menuItemId: null, name: 'Zed' },
    { id: 'b', recipeType: 'MENU', menuItemId: 'mi-1', name: 'Linked' },
    { id: 'c', recipeType: 'PREP', menuItemId: null, name: 'Dough' },
    { id: 'd', recipeType: 'MENU', menuItemId: null, name: 'Alpha' },
    { id: 'e', recipeType: 'MENU', menuItemId: null, name: 'Gone', archivedAt: '2026-12-01' },
  ];
  assert.deepEqual(unlinkedDishes(recipes).map((r) => r.id), ['d', 'a']);
  const products = [{ m: { id: 1 }, label: 'Margherita', recipe: { id: 'x' } }, { m: { id: 2 }, label: 'Pepperoni', recipe: null }];
  assert.deepEqual(linkableProducts(products), [{ id: '2', label: 'Pepperoni' }], 'a product with a recipe is never offered: linking it would take it off that recipe');
  assert.match(SITE_FILE, /Recipes with no POS product yet/);
  assert.match(SITE_FILE, /aria-label="Sells as"/);
  assert.match(SITE_FILE, /upd\('menuItemId', e\.target\.value\)/);
});

// ── 6. Swap an ingredient ───────────────────────────────────────────────────────────────────────

test('Swap an ingredient: the company dialog, from the Recipes header, through stock_swap_ingredient', async () => {
  assert.match(SITE_FILE, /Swap an ingredient<\/Btn>/);
  assert.match(SITE_FILE, /<SwapIngredientModal orgId=\{sc\.orgId\}/);
  const spec = swapSpec({ mode: 'swap', fromItemId: ITEM, toItemId: '22222222-0000-4000-8000-000000000002', scope: 'all', recipes: [], amountHow: 'qty', qty: '', unit: '', factor: '', recipeIds: [] });
  assert.equal(spec.error, null);
  const c = fakeClient();
  await createStockApi(c).swapIngredient(spec.spec, { preview: true });
  assert.equal(c.calls[0].fn, 'stock_swap_ingredient');
  assert.equal(c.calls[0].args.p_preview, true, 'a preview first');
});

// ── 7. Recipe missing ───────────────────────────────────────────────────────────────────────────

test('Recipe missing: a third mode on the one site screen, the company list through stock_recipe_missing', async () => {
  assert.match(SITE_FILE, /\['missing', 'Recipe missing'\]/);
  assert.match(SITE_FILE, /<RecipeMissing \/>/);
  assert.match(SITE_FILE, /mode === 'missing' && id !== 'missing'\) reload\(\)/, 'back on Dishes the list is read again, so a new link shows');
  const c = fakeClient();
  await createStockApi(c).recipeMissing({ orgId: 'o1', sites: [LOC] });
  assert.equal(c.calls[0].fn, 'stock_recipe_missing');
  // the list reads the one site from the scope, as the many sites list does when one site is picked
  assert.match(read('backoffice/sections/produce/RecipeMissing.jsx'), /const oneId = sc\.oneSite\?\.id \|\| null;/);
});

// ── 8. Recipe card and Changes ──────────────────────────────────────────────────────────────────

test('Recipe card and Changes: the company tabs, read for this recipe at this site', async () => {
  assert.match(TOOLS_FILE, /<RecipeCardTab detail=\{detail\} focusSiteId=\{siteId\} \/>/);
  assert.match(TOOLS_FILE, /<RecipeChangesTab recipeId=\{detail\.recipe\.id\} \/>/);
  assert.match(SITE_FILE, /<OneSiteRecipeTools draft=\{draft\} detail=\{detail\}[^>]*siteId=\{locId\}/);
  const c = fakeClient();
  const api = createStockApi(c);
  await api.recipeCard(LOC, { recipeId: CO });
  await api.changesPage('recipe', CO);
  assert.deepEqual(c.calls.map((x) => x.fn), ['stock_recipe_card', 'stock_changes_page']);
  assert.equal(c.calls[0].args.p_recipe, CO);
});

// ── the tools wait for a save ───────────────────────────────────────────────────────────────────

test('draftIsSaved: Make sizes and Clone wait while the screen holds changes that are not saved', () => {
  const saved = { name: 'Pizza', yieldQty: 1, yieldUnit: 'each', wastagePct: 0, gpTargetPct: 70, method: null, outputItemId: null, menuItemId: 'm1',
    lines: [{ componentItemId: ITEM, qty: 1, unit: 'each', usablePct: 100, orderTypes: null, note: null }] };
  const draft = () => ({ ...structuredClone(saved), gpTargetPct: '70', method: '' });
  assert.equal(draftIsSaved(draft(), saved), true);
  assert.equal(draftIsSaved({ ...draft(), name: 'Pizza 2' }, saved), false);
  const edited = draft(); edited.lines[0].usablePct = '80';
  assert.equal(draftIsSaved(edited, saved), false, 'a new Usable % is not saved yet');
  const added = draft(); added.lines.push({ componentItemId: ITEM, qty: 2, unit: 'g', usablePct: 100 });
  assert.equal(draftIsSaved(added, saved), false);
  assert.equal(draftIsSaved({ ...draft(), shelfLifeDays: '4' }, saved, '3'), false, 'a new Shelf life is not saved yet');
  assert.equal(draftIsSaved({ ...draft(), shelfLifeDays: '3' }, saved, '3'), true);
  assert.equal(draftIsSaved(null, saved), false);
});

// ── 3 (the owner's rule, 14 Dec 2026). A recipe's Yield is how many portions it makes ──────────────

test('Dish Yield: a dish keeps its Yield as portions, and the plate cost is the lines over the portions', () => {
  const dish = { ...detailsDraft({ id: CO, name: 'Lasagne', kind: 'dish' }), yield_qty: '4' };
  const f = recipeFields(dish).fields;
  assert.equal(f.yield_qty, 4);
  assert.equal(f.yield_unit, 'each', 'a dish yield is always a count');
  const ctx = { itemsById: { beef: { id: 'beef', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.01, itemConversions: [] } } };
  const lines = [{ componentItemId: 'beef', qty: 600, unit: 'g', usablePct: 100 }];
  const one = recipeCost({ yieldQty: 1, yieldUnit: 'each', wastagePct: 0, lines }, ctx);
  const four = recipeCost({ yieldQty: 4, yieldUnit: 'each', wastagePct: 0, lines }, ctx);
  assert.equal(one.totalCost, 6);
  assert.equal(one.plateCost, 6, 'Yield 1: the plate is the lines once, as before');
  assert.equal(four.totalCost, 6, 'the whole recipe costs the same');
  assert.equal(four.plateCost, 1.5, 'Yield 4: the plate is a quarter of the lines');
  // a dish that says 4 keeps 4 on its next Details save; a batch keeps its yield as typed
  const old = { id: CO, name: 'Lasagne', kind: 'dish', yield_qty: 4, yield_unit: 'each' };
  assert.deepEqual(detailsPatch(detailsDraft(old), old).patch, {});
  assert.deepEqual(detailsPatch({ ...detailsDraft(old), yield_qty: '6' }, old).patch, { yield_qty: 6 });
  assert.equal(recipeFields({ ...detailsDraft(old), yield_qty: '0' }).error, 'Portions is a number above 0.');
  const batch = { id: CO, name: 'Sauce', kind: 'batch', output_item_id: ITEM, yield_qty: 10, yield_unit: 'l' };
  assert.deepEqual(detailsPatch(detailsDraft(batch), batch).patch, {});
  assert.equal(recipeFields({ ...detailsDraft(batch) }).fields.yield_qty, 10);
  assert.equal(recipeFields({ ...detailsDraft(batch) }).fields.yield_unit, 'l');
});

test('Dish Yield: the one site Portions box shows what a sale divides by and refuses nothing silly', () => {
  assert.equal(portionsShown({ recipeType: 'MENU', yieldQty: 4, yieldUnit: 'each' }), '4');
  assert.equal(portionsShown({ recipeType: 'MENU', yieldQty: '', yieldUnit: 'each' }), '', 'a box being typed in stays as typed');
  assert.equal(portionsShown({ recipeType: 'MENU', yieldQty: 2, yieldUnit: 'dozen' }), '24', 'an old 2 dozen is 24 portions');
  assert.equal(portionsShown({ recipeType: 'MENU', yieldQty: 4, yieldUnit: 'kg' }), '1', 'an old 4 kg is 1 portion: the sale takes the lines once');
  assert.equal(portionsShown({ recipeType: 'MENU' }), '1');
  assert.deepEqual(portionsInput('4'), { value: 4, error: null });
  for (const bad of ['', '0', '-2', 'x', null]) assert.equal(portionsInput(bad).error, 'Portions is a number above 0.', String(bad));
  // while a person types, a blank box costs as 1 portion; a typed 4 costs a quarter
  assert.equal(costingDraft({ recipeType: 'MENU', yieldQty: '', yieldUnit: 'each', lines: [] }).yieldQty, 1);
  assert.equal(costingDraft({ recipeType: 'MENU', yieldQty: '4', yieldUnit: 'each', lines: [] }).yieldQty, '4');
  assert.equal(costingDraft({ recipeType: 'PREP', yieldQty: '', yieldUnit: 'kg', lines: [] }).yieldQty, '', 'a prep is costed as typed');
  assert.equal(costingDraft({ recipeType: 'MENU', yieldQty: 2, lines: [{ componentItemId: ITEM, qty: 1, usablePct: '' }] }).lines[0].usablePct, 100);
  // the one site save: the Yield goes as typed, in each
  const args = recipeSaveArgs({ recipeType: 'MENU', name: 'Lasagne', menuItemId: 'm1', yieldQty: '4', yieldUnit: 'each', lines: [] }, LOC).p_recipe;
  assert.equal(args.yield_qty, 4);
  assert.equal(args.yield_unit, 'each');
});

test('Dish Yield: the Details tab and the one site dish form both ask for the portions a recipe makes', () => {
  assert.match(DETAILS_FILE, /<Field label="Portions this recipe makes" hint="A sale takes 1 portion: each ingredient amount divided by this number\.">/);
  assert.match(DETAILS_FILE, /onChange=\{\(e\) => onChange\?\.\(\{ \.\.\.d, yield_qty: e\.target\.value, yield_unit: 'each' \}\)\}/, 'typing portions saves a count');
  assert.match(DETAILS_FILE, /\{made \? \(\s+<Field label="Yield" hint="How much one batch makes \(10 l, 20 each\)\.">/, 'a batch or prep keeps its Yield and unit');
  assert.doesNotMatch(DETAILS_FILE, /A dish is 1 plate unless it makes more/);
  assert.match(SITE_FILE, /<label style=\{lbl\}>Portions this recipe makes<\/label>/);
  assert.match(SITE_FILE, /A sale takes 1 portion: each amount below divided by this number\./);
  assert.match(SITE_FILE, /value=\{portionsShown\(draft\)\} onChange=\{e => setDraft\(d => \(\{ \.\.\.d, yieldQty: e\.target\.value, yieldUnit: 'each' \}\)\)\}/);
  assert.match(SITE_FILE, /portionsInput\(portionsShown\(draft\)\)/, 'refused in words before the save');
  assert.ok(SITE_FILE.indexOf('Portions this recipe makes</label>') < SITE_FILE.indexOf('>Recipe name</label>'), 'the box is in the dish branch');
  assert.equal((SITE_FILE.match(/Yield qty/g) || []).length, 1, 'one Yield qty box, in the prep branch');
  // the plate cost and GP read the plate (1 portion), never the whole recipe
  assert.match(SITE_FILE, /const plate = draft\.recipeType === 'MENU' \? cost\?\.plateCost : cost\?\.costPerYieldBase;/);
  assert.match(SITE_FILE, /const plate = c && !c\.error \? c\.plateCost : null;/);
  assert.doesNotMatch(SITE_FILE, /\.totalCost\b/);
});

// ── no long dashes in anything a person reads, no "till" ────────────────────────────────────────

test('the new files say POS, never till, and carry no long dashes', () => {
  for (const [name, text] of [['tools', TOOLS_FILE], ['clone', CLONE_FILE], ['rules', read('lib/stock/oneSiteRecipeTools.js')]]) {
    assert.doesNotMatch(text, /[–—]/, `${name}: no em or en dash`);
    assert.doesNotMatch(text, /\btill\b/i, `${name}: no till`);
  }
});
