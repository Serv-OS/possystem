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
  keepOpen, holdsUnsavedChanges, SWAP_WAITS, allPortionsLabel, sizesNoteWords, sizesDoneWords, cloneProblemWords,
  cloneMadeItemWords, madeItemSharedWords, sellsAsHint, NO_FREE_PRODUCTS, afterRecipesRead, RECIPE_CLOSED_NOT_READ, RECIPES_NOT_READ,
  savedFirstWords, COST_UNREADABLE, yieldUnitForMade,
} from './oneSiteRecipeTools.js';
import { runRecipeSave } from './companyData.js';
import { setPortionsRuleLive } from './portionsRule.js';

// The rule as it is once 20270129a has run (the screens ask the database: portionsRule.js). Before it,
// a sale takes every line once: portionsRule.test.js proves the screens follow that.
setPortionsRuleLive(true);

const SRC = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, SRC), 'utf8');
const SITE_FILE = read('backoffice/sections/produce/RecipesSite.jsx');
const TOOLS_FILE = read('backoffice/sections/produce/OneSiteRecipeTools.jsx');
const CLONE_FILE = read('backoffice/sections/produce/OneSiteCloneModal.jsx');
const DETAILS_FILE = read('backoffice/sections/produce/RecipeDetailsTab.jsx');
const OPTIONS_FILE = read('backoffice/sections/produce/RecipeOptionsEditor.jsx');
const SIZES_FILE = read('backoffice/sections/produce/MakeSizesModal.jsx');
const MISSING_FILE = read('backoffice/sections/produce/RecipeMissing.jsx');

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

test('Usable % of 0 or a minus number: the header shows plain words, never the engine error with an item id (review)', () => {
  // A person types 0 (or 00 on the way to 0.5, or -5): the live cost reads it as 100, the line shows a dash,
  // and Save stops with plain words. Before the fix computeRecipe threw 'usablePct must be > 0 (line "<id>")'
  // and the header printed it where Plate cost and GP go.
  const ctx = { itemsById: { beef: { id: 'beef', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.01, itemConversions: [] } }, recipesByOutputItem: {} };
  for (const v of ['0', '00', '-5', 0]) {
    const d = { recipeType: 'MENU', yieldQty: 1, yieldUnit: 'each', wastagePct: 0, lines: [{ componentItemId: 'beef', qty: 100, unit: 'g', usablePct: v }] };
    assert.equal(withUsableDefaults(d).lines[0].usablePct, 100, `${v} reads as 100 for the live cost`);
    const r = computeRecipe(costingDraft(d, true), { baseUnit: 'each' }, ctx, new Set(), 'dine-in');
    assert.equal(r.plateCost.toFixed(2), '1.00', `${v}: the plate still costs`);
    assert.equal(unusablePctLine(d).error, 'Usable % is a number above 0, up to 100.', `${v}: Save stops with words`);
  }
  assert.equal(withUsableDefaults({ lines: [{ usablePct: '80' }] }).lines[0].usablePct, '80', 'a real value is kept');
  // the header never prints the engine's own text
  assert.equal(COST_UNREADABLE, 'The cost cannot be worked out yet. Check the amount and unit of each line, and the Yield.');
  assert.match(SITE_FILE, /if \(cost\?\.error\) return <div[^>]*>\{COST_UNREADABLE\}<\/div>;/);
  assert.doesNotMatch(SITE_FILE, /\{cost\.error\}/);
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
  assert.equal(toolsFor({ id: 's1', recipeType: 'MENU' }, null).saved, false, 'a recipe with no company record has none');
  // 5.12.304: the company read decides, not the site row's company_ref (read by the site recipe id; a
  // recipe with no record is joined first: oneSiteCompanyRecord.test.js)
  assert.equal(toolsFor({ id: 's1', companyRef: null, recipeType: 'MENU' }, detail).saved, true, 'a company_ref never stamped');
  // a saved option rule refreshes only the company read: the recipe on screen (and any change to it that
  // is not saved) stays as it is (review: a reload of the screen put the saved row over unsaved edits)
  assert.match(TOOLS_FILE, /<RecipeOptionsEditor detail=\{detail\} editable=\{!locked\} reload=\{onDetailChanged\} oneSite \/>/);
  assert.doesNotMatch(TOOLS_FILE, /reload=\{onChanged\}/);
  assert.match(SITE_FILE, /onDetailChanged=\{\(\) => setDetailTick\(t => t \+ 1\)\}/, 'the company read only, never setDraft');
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
  assert.match(TOOLS_FILE, /<MakeSizesModal detail=\{detail\} oneSite /);
  assert.match(TOOLS_FILE, /disabled=\{waits \|\| stepsWait \|\| !\(detail\?\.lines \|\| \[\]\)\.length\} onClick=\{\(\) => setModal\('sizes'\)\}/);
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
  // review: a batch or prep copy starts with no made item (as Make sizes makes its copies), so the
  // original made item keeps its own cost and what its sales take until the chef picks another
  assert.equal(cloneRequest(batch, 'Sauce 2', LOC).recipe.output_item_id, null);
  assert.equal(cloneRequest(batch, 'Sauce 2', LOC).recipe.recipe_type, 'BATCH');
  assert.equal(batch.recipe.output_item_id, ITEM, 'the recipe copied keeps its made item');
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

test('Clone: one reload opens the copy, and the newest reload always wins', () => {
  // review: onChanged() and onOpenRecipe() both reloaded, unawaited, so the screen could land on the original
  assert.match(TOOLS_FILE, /onDone=\{\(companyRef\) => \{ setModal\(null\); onOpenRecipe\?\.\(companyRef\); \}\}/);
  assert.doesNotMatch(TOOLS_FILE, /onChanged\?\.\(\); onOpenRecipe/);
  assert.match(SITE_FILE, /onOpenRecipe=\{\(companyRef\) => reload\(\{ companyRef \}\)\}/);
  // the reload counts itself and an older answer never lands over a newer one
  assert.match(SITE_FILE, /const reloadSeq = useRef\(0\);/);
  assert.match(SITE_FILE, /const seq = \+\+reloadSeq\.current;/);
  const end = SITE_FILE.indexOf('}, [locId, showToast]);');
  assert.ok(end > 0, 'the reload ends where the test looks');
  const body = SITE_FILE.slice(SITE_FILE.indexOf('const reload = useCallback'), end);
  assert.ok(body.indexOf('if (seq !== reloadSeq.current) return;') > body.indexOf('await Promise.all('), 'checked after the reads come back');
  assert.ok(body.indexOf('if (seq !== reloadSeq.current) return;') < body.indexOf('setRecipes('), 'and before anything is set');
});

test('Clone: a recipe that cannot be copied says why, in words', () => {
  assert.equal(cloneProblemWords(dishDetail(), 'Margherita 2'), null, 'a dish copies');
  // a size made on one site from a prep has no made item yet: the words say what to do
  const size = { recipe: { id: CO, name: 'Dough (Large)', kind: 'prep', output_item_id: null, yield_qty: 7, yield_unit: 'kg' }, lines: [] };
  assert.equal(cloneRequest(size, 'Dough 2', LOC), null);
  assert.equal(cloneProblemWords(size, 'Dough 2'), 'This recipe makes no item yet. Pick the made item it produces and save it, then clone it.');
  const bad = { recipe: { ...dishDetail().recipe, portion_weight_g: -5 } };
  assert.equal(cloneRequest(bad, '', LOC), null);
  assert.equal(cloneProblemWords(bad, ''), 'This recipe cannot be copied yet. Portion weight is 0 or more.');
  assert.equal(cloneProblemWords(null, 'x'), 'This recipe is not read yet. Reload the page and try again.');
  assert.match(CLONE_FILE, /setProblem\(cloneProblemWords\(detail, name\) \|\| /);
  assert.doesNotMatch(CLONE_FILE, /check it first/);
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

test('Clone of a prep or batch: the copy starts with no made item, and the box and the toast say so (review)', () => {
  // The database costs a made item, and makes it to order, from the newest saved recipe that makes it
  // (_stock_explode_made, stock_co__made_cost), so a copy that kept the made item would set the original
  // item's cost and what its sales take once saved. The copy waits under Prep for its own made item.
  assert.equal(cloneDoneWords('Bolognese (copy)', '', { kind: 'batch', madeName: 'Bolognese' }),
    'Bolognese (copy) saved under Prep with no made item yet. Open it, pick the made item it produces and save it.');
  assert.match(cloneDoneWords('Dough 2', '', { kind: 'prep', madeName: 'Pizza dough' }), /^Dough 2 saved under Prep with no made item yet\./);
  assert.doesNotMatch(cloneDoneWords('Sauce 2', '', { kind: 'batch' }), /with no POS product/, 'a batch is never sold as a POS product');
  assert.equal(cloneDoneWords('Margherita (copy)', 'Margherita 12 inch', { kind: 'dish', madeName: 'x' }), 'Margherita (copy) saved. It sells as Margherita 12 inch.');
  assert.equal(cloneMadeItemWords('Bolognese'), 'The copy starts with no made item, so Bolognese keeps its own cost and prep plan. Once the copy is saved, open it under Prep and pick the made item it produces.');
  assert.match(cloneMadeItemWords(''), /^The copy starts with no made item, so the item this recipe makes keeps its own cost/);
  // the copy is listed under Prep asking for its made item, and its Save waits for one
  assert.match(SITE_FILE, /'No made item yet: open it and pick one'/);
  assert.match(SITE_FILE, /if \(draft\.recipeType !== 'MENU' && !draft\.outputItemId\) \{ showToast/);
  // picking the made item keeps the copy's own yield unit when it is the same measure (10 l of Bolognese
  // kept in ml stays 10 l); a new prep at 1 each takes the item's unit, as before
  assert.equal(yieldUnitForMade('l', 'ml'), 'l');
  assert.equal(yieldUnitForMade('kg', 'g'), 'kg');
  assert.equal(yieldUnitForMade('each', 'g'), 'g');
  assert.equal(yieldUnitForMade('', 'ml'), 'ml');
  assert.match(SITE_FILE, /if \(it\) setDraft\(d => \(\{ \.\.\.d, yieldUnit: yieldUnitForMade\(d\.yieldUnit, it\.baseUnit\) \}\)\);/);
  // the modal: the warning shows for a prep or batch only, and the toast is a warning for one
  assert.match(CLONE_FILE, /\{!isDish && <Notice tone="warn">\{cloneMadeItemWords\(madeName\)\}<\/Notice>\}/);
  assert.match(CLONE_FILE, /say\(cloneDoneWords\(name\.trim\(\), soldAs, \{ kind, madeName \}\), isDish \? 'success' : 'warning'\)/);
  assert.match(TOOLS_FILE, /<OneSiteCloneModal detail=\{detail\} siteId=\{siteId\} products=\{products\} madeName=\{madeName\}/);
  assert.match(SITE_FILE, /madeName=\{draft\.recipeType !== 'MENU' && draft\.outputItemId \? madeNameOf\(draft\.outputItemId\) : ''\}/);
});

test('a prep or batch whose made item another recipe here makes too says so under the made item (review)', () => {
  const name = (id) => ({ bol: 'Bolognese', dough: 'Pizza dough' }[id] || '');
  const recipes = [
    { id: 'a', name: 'Bolognese', recipeType: 'BATCH', outputItemId: 'bol' },
    { id: 'b', name: 'Bolognese (copy)', recipeType: 'BATCH', outputItemId: 'bol' },
    { id: 'c', name: 'Dough', recipeType: 'PREP', outputItemId: 'dough' },
    { id: 'd', name: 'Old Bolognese', recipeType: 'BATCH', outputItemId: 'bol', archivedAt: '2026-12-01' },
    { id: 'e', name: 'Spag bol', recipeType: 'MENU', outputItemId: 'bol' },
  ];
  assert.equal(madeItemSharedWords(recipes[1], recipes, name),
    'Another recipe here, Bolognese, makes Bolognese too, so the prep plan asks for Bolognese twice, and its cost and what its sales take follow whichever of them was saved last. Pick another made item, or remove the recipe you do not use.');
  assert.equal(madeItemSharedWords(recipes[2], recipes, name), null, 'the only recipe making dough');
  assert.equal(madeItemSharedWords({ id: null, recipeType: 'BATCH', outputItemId: 'bol' }, recipes, name)?.startsWith('2 other recipes here make Bolognese too, so the prep plan asks for Bolognese 3 times,'), true, 'a new recipe');
  assert.equal(madeItemSharedWords(recipes[4], recipes, name), null, 'a dish makes no item');
  assert.equal(madeItemSharedWords({ id: 'z', recipeType: 'PREP', outputItemId: null }, recipes, name), null, 'no made item yet');
  assert.equal(madeItemSharedWords(null, recipes, name), null);
  assert.match(madeItemSharedWords(recipes[1], recipes, () => ''), /makes this item too/, 'a name not read yet');
  assert.match(SITE_FILE, /const sharedMade = useMemo\(\(\) => madeItemSharedWords\(draft, recipes, madeNameOf\), \[draft, recipes, madeNameOf\]\);/);
  assert.match(SITE_FILE, /\{sharedMade && <div[^>]*>\{sharedMade\}<\/div>\}/);
});

test('Sells as: the picker says which products it lists, and why it is empty (review)', () => {
  assert.equal(sellsAsHint(0), NO_FREE_PRODUCTS);
  assert.equal(NO_FREE_PRODUCTS, 'Every POS product has a recipe. Add the product in Menu manager first, then pick it here.');
  assert.match(sellsAsHint(3), /^Only POS products with no recipe yet are listed\. A new product, such as a Large size, is added in Menu manager first\.$/);
  assert.equal(sellsAsHint(2, { clone: true }), 'A POS product with no recipe yet. You can leave this empty and pick it later.');
  assert.match(sellsAsHint(0, { clone: true }), /^Every POS product has a recipe, so the copy waits under Recipes with no POS product yet\./);
  assert.match(SITE_FILE, /\{sellsAsHint\(freeProducts\.length\)\}/);
  assert.match(CLONE_FILE, /<Field label="Sells as" hint=\{sellsAsHint\(products\.length, \{ clone: true \}\)\}>/);
});

test('a read of the recipes that failed keeps the lists, makes saving wait, and closes a recipe a tool changed (review)', () => {
  // Swap on this device, then the reload fails: the open recipe still holds the old lines. A Save of it
  // would put the old ingredient back, so it is closed; and an empty list never replaces the real one.
  assert.deepEqual(afterRecipesRead({ keep: { companyRef: 'x' }, failed: false }), { closeDraft: false, saveWaits: false, toast: null });
  assert.deepEqual(afterRecipesRead({ failed: false }), { closeDraft: false, saveWaits: false, toast: null });
  assert.deepEqual(afterRecipesRead({ keep: { siteId: 'r1' }, failed: true }), { closeDraft: true, saveWaits: true, toast: RECIPE_CLOSED_NOT_READ });
  assert.deepEqual(afterRecipesRead({ keep: undefined, failed: true }), { closeDraft: false, saveWaits: true, toast: RECIPES_NOT_READ }, 'the first read: nothing open');
  assert.equal(RECIPE_CLOSED_NOT_READ, 'The recipes could not be read again, so the open recipe is closed. Check the connection, then press Try again.');
  // the screen
  const end = SITE_FILE.indexOf('}, [locId, showToast]);');
  const body = SITE_FILE.slice(SITE_FILE.indexOf('const reload = useCallback'), end);
  assert.match(body, /const \[\{ data: recs, error: recsError \}, \{ data: its \}, c\] = await Promise\.all\(/);
  assert.match(body, /const after = afterRecipesRead\(\{ keep, failed: !!recsError \}\);/);
  assert.ok(body.indexOf('if (recsError) {') < body.indexOf('setRecipes('), 'a failed read returns before the lists are set');
  assert.match(body, /if \(after\.closeDraft && !stepsDirty\.current\) \{ setDraft\(null\); setSelectedKey\(null\); \}/);
  assert.match(body, /showToast\?\.\(after\.toast, 'error'\);/);
  assert.match(SITE_FILE, /if \(locked \|\| readFailed\) return;/, 'Save waits');
  assert.match(SITE_FILE, /disabled=\{saving \|\| frozen\}/);
  // review: every box of the open recipe waits too (frozen), so Try again, which puts the saved recipe on
  // screen, never throws away what was typed while the read was failing
  assert.equal(RECIPES_NOT_READ, 'The recipes could not be read, so changes wait. Check the connection, then press Try again.');
  assert.match(SITE_FILE, /const frozen = locked \|\| readFailed \|\| stepsSaving;/);
  const editor = SITE_FILE.slice(SITE_FILE.indexOf('aria-label="Sells as"') - 200, SITE_FILE.indexOf('<OneSiteRecipeTools draft='));
  for (const box of ['aria-label="Sells as"', 'aria-label="Portions this recipe makes"', "upd('gpTargetPct'", "upd('name'", "upd('outputItemId'", "upd('yieldQty'", "upd('wastagePct'", "upd('shelfLifeDays'",
    "updLine(i, 'qty'", "updLine(i, 'unit'", "updLine(i, 'usablePct'", 'rmLine(i)', "updLine(i, 'orderTypes'", 'onPick={addLine}', "upd('method'"]) {
    const at = editor.indexOf(box);
    assert.ok(at > -1, box);
    const tag = editor.slice(editor.lastIndexOf('<', at), at + 400);
    assert.match(tag.slice(tag.indexOf('disabled=')), /^disabled=\{frozen/, `${box} is read only while the read failed`);
  }
  assert.doesNotMatch(editor, /disabled=\{locked/, 'no box in the editor is gated by locked alone');
  assert.match(SITE_FILE, /\{readFailed && <div[^>]*><Notice tone="bad" actions=\{\[\{ label: 'Try again', onClick: \(\) => reload\(keepOpen\(draft\)\) \}\]\}>\{RECIPES_NOT_READ\}<\/Notice><\/div>\}/);
});

test('a Save refused as saved first reads the saved recipe again, so the next Save works (review)', async () => {
  // The kitchen tablet had the Latte open at version 7; a Swap on the office PC moved it to 8 (20270129d).
  // The tablet's Save is refused. Before the fix the screen kept the old copy, so every Save failed again.
  const refused = { message: 'Owner saved this first at 14:17. Reload to see the change, then save again.' };
  assert.equal(savedFirstWords(refused),
    'Owner saved this first at 14:17. Your changes were not saved. The recipe now shows what is saved: make your change again, then save.');
  assert.match(savedFirstWords(null), /^Someone saved this recipe first\. /);
  // the save path answers the conflict
  const client = { rpc: async () => ({ data: { ok: false, conflict: { by: 'Owner', at: '14:17' }, error: refused.message }, error: null }) };
  const res = await runRecipeSave({ client }, { id: 'r1', recipeType: 'MENU', name: 'Latte', menuItemId: 'm1', rowVersion: 7, yieldQty: 1, yieldUnit: 'each', lines: [] }, LOC, { section: 'produce' });
  assert.equal(res.stage, 'recipe');
  assert.ok(res.conflict, 'the conflict comes back');
  assert.equal(res.error.code, 'conflict');
  // the screen: on a conflict it says so and reads the saved recipe again, keeping it open
  const save = SITE_FILE.slice(SITE_FILE.indexOf('const save = async'), SITE_FILE.indexOf('const openSwap'));
  assert.match(save, /if \(res\.conflict \|\| error\.code === 'conflict'\) \{ showToast\?\.\(savedFirstWords\(error\), 'error'\); await reload\(keepOpen\(draft\)\); return; \}/);
});

// ── 6. Swap an ingredient ───────────────────────────────────────────────────────────────────────

test('Swap an ingredient: the company dialog, from the Recipes header, through stock_swap_ingredient', async () => {
  assert.match(SITE_FILE, /<Btn kind="soft" onClick=\{openSwap\} disabled=\{swapJoining\}>\{swapJoining \? 'Getting recipes ready…' : 'Swap an ingredient'\}<\/Btn>/);
  // 5.12.304: the scope's company, else the site's own (recipeToolsOrg: oneSiteCompanyRecord.test.js)
  assert.match(SITE_FILE, /<SwapIngredientModal orgId=\{orgId\}/);
  const spec = swapSpec({ mode: 'swap', fromItemId: ITEM, toItemId: '22222222-0000-4000-8000-000000000002', scope: 'all', recipes: [], amountHow: 'qty', qty: '', unit: '', factor: '', recipeIds: [] });
  assert.equal(spec.error, null);
  const c = fakeClient();
  await createStockApi(c).swapIngredient(spec.spec, { preview: true });
  assert.equal(c.calls[0].fn, 'stock_swap_ingredient');
  assert.equal(c.calls[0].args.p_preview, true, 'a preview first');
});

test('Swap an ingredient: the open recipe is read again after the swap, and Swap waits while it holds changes', () => {
  // review: after a swap reload() left the open draft with the old ingredient, and the next Save put it back
  assert.match(SITE_FILE, /onDone=\{\(\) => \{ setSwapOpen\(false\); reload\(keepOpen\(draft\)\); \}\}/);
  assert.doesNotMatch(SITE_FILE, /setSwapOpen\(false\); reload\(\); /);
  // keepOpen: the open dish by its POS product, else the open recipe by its id, else nothing to keep
  assert.deepEqual(keepOpen({ recipeType: 'MENU', id: 's1', menuItemId: 42 }), { menuItemId: '42' });
  assert.deepEqual(keepOpen({ recipeType: 'MENU', id: 's1', menuItemId: null }), { recipeId: 's1' }, 'a dish with no POS product yet');
  assert.deepEqual(keepOpen({ recipeType: 'PREP', id: 'p1', menuItemId: null }), { recipeId: 'p1' });
  assert.equal(keepOpen({ recipeType: 'PREP', name: 'New' }), undefined, 'a new recipe: nothing saved to keep');
  assert.equal(keepOpen(null), undefined);
  // the reload with that key puts the saved recipe (the swapped line) back on screen
  assert.match(SITE_FILE, /if \(keep\?\.menuItemId\) \{ const r = \(recs \|\| \[\]\)\.find\(x => String\(x\.menuItemId\) === String\(keep\.menuItemId\)\); if \(r\) \{ setDraft\(structuredClone\(r\)\);/);
  assert.match(SITE_FILE, /else if \(keep\?\.recipeId\) \{ const r = \(recs \|\| \[\]\)\.find\(x => x\.id === keep\.recipeId\); if \(r\) \{ setDraft\(structuredClone\(r\)\);/);
  // Save, Make sizes and Swap keep the open recipe the same way
  assert.match(SITE_FILE, /await reload\(keepOpen\(\{ \.\.\.draft, id: rid \}\)\);/);
  assert.match(SITE_FILE, /onChanged=\{\(\) => reload\(keepOpen\(draft\)\)\}/);
  // Swap waits while the open recipe holds changes that are not saved: they would be lost, or undo the swap
  const saved = { id: 's1', name: 'Pizza', yieldQty: 1, yieldUnit: 'each', wastagePct: 0, gpTargetPct: 70, method: null, outputItemId: null, menuItemId: 'm1',
    lines: [{ componentItemId: ITEM, qty: 1, unit: 'each', usablePct: 100 }] };
  assert.equal(holdsUnsavedChanges(structuredClone(saved), saved), false);
  assert.equal(holdsUnsavedChanges({ ...structuredClone(saved), name: 'Pizza 2' }, saved), true);
  assert.equal(holdsUnsavedChanges({ recipeType: 'MENU', name: 'New', lines: [{ componentItemId: ITEM, qty: 1 }] }, null), false, 'a new recipe is not touched by a swap');
  assert.equal(holdsUnsavedChanges(null, saved), false);
  assert.match(SITE_FILE, /if \(holdsUnsavedChanges\(draft, recipes\.find\(x => x\.id === draft\?\.id\), detailShelf\)\) \{ showToast\?\.\(SWAP_WAITS, 'warning'\); return; \}/);
  assert.match(SWAP_WAITS, /^Save this recipe first/);
});

// ── 7. Recipe missing ───────────────────────────────────────────────────────────────────────────

test('Recipe missing: a third mode on the one site screen, the company list through stock_recipe_missing', async () => {
  assert.match(SITE_FILE, /\['missing', 'Recipe missing'\]/);
  assert.match(SITE_FILE, /<RecipeMissing orgId=\{orgId\} \/>/);
  // review: with no company read the list showed Loading for ever. The tab shows only with a company,
  // and the list says it could not be read when it has none
  // 5.12.304: "a company" is the scope's, else the site's own when the scope could not be read
  assert.match(SITE_FILE, /\.\.\.\(orgId \? \[\['missing', 'Recipe missing'\]\] : \[\]\)/);
  assert.match(SITE_FILE, /\{mode === 'missing' && orgId && \(/);
  assert.match(MISSING_FILE, /\{!orgId \? <div style=\{card\}><EmptyLine>\{NO_COMPANY_WORDS\}<\/EmptyLine><\/div> : loading \?/);
  assert.match(MISSING_FILE, /export const NO_COMPANY_WORDS = 'This list could not be read\. Reload the page to try again\.';/);
  assert.match(SITE_FILE, /mode === 'missing' && id !== 'missing'\) reload\(\)/, 'back on Dishes the list is read again, so a new link shows');
  const c = fakeClient();
  await createStockApi(c).recipeMissing({ orgId: 'o1', sites: [LOC] });
  assert.equal(c.calls[0].fn, 'stock_recipe_missing');
  // the list reads the one site from the scope, as the many sites list does when one site is picked
  assert.match(read('backoffice/sections/produce/RecipeMissing.jsx'), /const oneId = sc\.oneSite\?\.id \|\| null;/);
});

// ── 8. Recipe card and Changes ──────────────────────────────────────────────────────────────────

test('Recipe card and Changes: the company tabs, read for this recipe at this site', async () => {
  assert.match(TOOLS_FILE, /<RecipeCardTab detail=\{detail\} focusSiteId=\{siteId\} onSteps=/);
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
  assert.match(DETAILS_FILE, /<Field label="Portions this recipe makes" hint=\{yieldLive \? 'A sale takes 1 portion: each ingredient amount divided by this number\.' : PORTIONS_WAIT_WORDS\}>/);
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
  // the whole recipe shows only as its own stat, beside the plate, when the dish makes more than 1 portion
  assert.equal((SITE_FILE.match(/\.totalCost\b/g) || []).length, 1, 'only in the Cost of all portions stat');
  assert.match(SITE_FILE, /\{cost\?\.portions != null && cost\.portions !== 1 && stat\(allPortionsLabel\(cost\.portions\), money\(cost\.totalCost, cur\)\)\}/);
});

test('Dish Yield: the one site dish shows what all its portions cost, beside the plate', () => {
  // review: a dish of 4 portions showed only the plate; the Lasagne's 4 lines cost 15.36, its plate 3.84
  assert.equal(allPortionsLabel(4), 'Cost of all 4 portions');
  assert.equal(allPortionsLabel(2.5), 'Cost of all 2.5 portions');
  assert.equal(allPortionsLabel(1 / 3), 'Cost of all 0.333 portions');
  const ctx = { itemsById: { beef: { id: 'beef', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.01, itemConversions: [] } } };
  const c = recipeCost({ yieldQty: 4, yieldUnit: 'each', wastagePct: 0, lines: [{ componentItemId: 'beef', qty: 1536, unit: 'g' }] }, ctx);
  assert.equal(Math.round(c.totalCost * 100) / 100, 15.36, 'the stat: all 4 portions');
  assert.equal(Math.round(c.plateCost * 100) / 100, 3.84, 'Plate cost: 1 portion');
  assert.equal(c.portions, 4);
});

// ── Make sizes and Clone on one site: words that say what to do next ────────────────────────────

test('Make sizes on one site: no Sites tab in the words, and a prep size is told to pick its made item', () => {
  // review: the box told a one site company to link each size on a Sites tab it does not have
  assert.doesNotMatch(sizesNoteWords('dish'), /Sites tab/);
  assert.match(sizesNoteWords('dish'), /Recipes with no POS product yet/);
  assert.match(sizesNoteWords('prep'), /under Prep, pick the made item it produces and save it/);
  assert.match(sizesNoteWords('batch'), /pick the made item/);
  assert.match(SIZES_FILE, /export default function MakeSizesModal\(\{ detail, onDone, onClose, oneSite = false \}\)/);
  assert.match(SIZES_FILE, /const note = oneSite \? sizesNoteWords\(recipe\.kind\) : NOTE;/);
  assert.match(SIZES_FILE, /sub=\{note\}/);
  assert.match(SIZES_FILE, /Link each to its POS product on the Sites tab\./, 'the many sites words stay as they were');
  // the toast after it says where each size waits and what it needs
  assert.equal(sizesDoneWords(2, 'dish'), '2 sizes made. Each waits under Recipes with no POS product yet.');
  assert.equal(sizesDoneWords(1, 'prep'), '1 size made. Open each one under Prep, pick the made item it produces and save it.');
  assert.match(TOOLS_FILE, /say\(sizesDoneWords\(\(res\?\.recipes \|\| \[\]\)\.length, kind\), kind === 'dish' \? 'success' : 'warning'\)/);
  // the Prep list names a size that has no made item yet, and the save asks for one in words
  assert.match(SITE_FILE, /'No made item yet: open it and pick one'/);
  assert.doesNotMatch(SITE_FILE, /→ \{itemName\(r\.outputItemId\)\}/);
  assert.match(SITE_FILE, /if \(draft\.recipeType !== 'MENU' && !draft\.outputItemId\) \{ showToast\?\.\(`Choose the made item this \$\{draft\.recipeType === 'BATCH' \? 'batch' : 'prep'\} produces, then save\.`, 'error'\); return; \}/);
});

// ── no long dashes in anything a person reads, no "till" ────────────────────────────────────────

test('the new files say POS, never till, and carry no long dashes', () => {
  for (const [name, text] of [['tools', TOOLS_FILE], ['clone', CLONE_FILE], ['rules', read('lib/stock/oneSiteRecipeTools.js')],
    ['portions rule', read('lib/stock/portionsRule.js')], ['portions hook', read('backoffice/sections/produce/usePortionsRule.js')]]) {
    assert.doesNotMatch(text, /[–—]/, `${name}: no em or en dash`);
    assert.doesNotMatch(text, /\btill\b/i, `${name}: no till`);
  }
});
