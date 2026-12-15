// recipeYield.test.js (5.12.304, the owner's rule, 14 Dec 2026): "yield has no relevance to waste, you
// waste portions not a yield ... the trickle up math needs to work".
// A recipe's Yield is how many portions (or units) it makes. A sale of 1 takes every line divided by
// it, and the plate cost (and GP) is the recipe total divided by it. Every browser rule of that is
// proved here, with the worked example (Lasagne, Yield 4) and the proof that a Yield 1 recipe gives
// exactly what it gave before. The SQL twin is pinned in stockRecipeYieldMigration.test.js and run on a
// local PostgreSQL in supabase/tests/recipe_yield/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ALL_UNITS, DIMENSIONS } from './units.js';
import { recipePortions, isCountYieldUnit, perPortion, recipeCost, computeRecipe, costBreakdownByPurchasedItem, gpPct } from './costing.js';
import {
  detailsDraft, detailsPatch, recipeFields, cloneFields, dishPortions, totalLabel, plateLabel, yieldWords, wholeBatchSaleWords, siteRowModel,
  costViewWords,
} from './recipeRules.js';
import { plateCosts } from '../msm/msmMargin.js';
import { mapFile, mapNory, mapMarketMan, csvRowsFor, parseCsv, toStageRows, stageFile, missingWords } from './importMappers.js';
import { setPortionsRuleLive } from './portionsRule.js';

// The rule as it is once 20270129a has run (the screens ask the database: portionsRule.js). Before it,
// a sale takes every line once and every figure is the whole recipe: portionsRule.test.js proves that.
setPortionsRuleLive(true);

const near = (a, b, eps = 1e-9) => Math.abs(Number(a) - Number(b)) < eps;

// ── recipePortions: the one number a sale divides by ──────────────────────────────────────────────

test('recipePortions: a count is that many, a dozen 12 each, a weight or volume 1, nothing 1', () => {
  const cases = [
    [4, 'each', 4], ['4', 'each', 4], [4, '', 4], [4, null, 4], [4, undefined, 4], [4, ' EACH ', 4],
    [2, 'dozen', 24], [0.5, 'dozen', 6], [1, 'each', 1], [2.5, 'each', 2.5],
    [4, 'kg', 1], [10, 'l', 1], [500, 'g', 1], [3, 'pt', 1], [2, 'gal_us', 1],
    [4, 'portions', 1], [4, '@pack-id', 1],
    [0, 'each', 1], [-3, 'each', 1], [null, 'each', 1], ['', 'each', 1], [undefined, undefined, 1],
    [NaN, 'each', 1], [Infinity, 'each', 1], ['x', 'each', 1],
  ];
  for (const [q, u, want] of cases) assert.equal(recipePortions(q, u), want, `${q} ${u}`);
});

test('the count units are exactly each (1) and dozen (12): the SQL stock_recipe_portions writes the same two', () => {
  const counts = Object.entries(ALL_UNITS).filter(([, d]) => d.dimension === DIMENSIONS.COUNT).map(([c, d]) => [c, d.toCanonical]);
  assert.deepEqual(counts, [['each', 1], ['dozen', 12]], 'a new count unit needs adding to stock_recipe_portions too');
  assert.equal(isCountYieldUnit('each'), true);
  assert.equal(isCountYieldUnit(''), true);
  assert.equal(isCountYieldUnit(null), true);
  assert.equal(isCountYieldUnit('Dozen'), true);
  for (const u of ['kg', 'g', 'l', 'ml', 'pt', 'portion', '@x']) assert.equal(isCountYieldUnit(u), false, u);
});

test('perPortion: the total over the portions; the total itself (same number) for 1 portion', () => {
  assert.equal(perPortion(12, 4, 'each'), 3);
  assert.equal(perPortion(12, 2, 'dozen'), 0.5);
  assert.equal(perPortion(12, 10, 'l'), 12);
  assert.equal(perPortion(0.1 + 0.2, 1, 'each'), 0.1 + 0.2, 'not touched for 1 portion');
  assert.equal(perPortion(null, 4, 'each'), null);
  assert.equal(perPortion('', 4, 'each'), null);
  assert.equal(perPortion('x', 4, 'each'), null);
});

// ── the worked example ────────────────────────────────────────────────────────────────────────────
// Lasagne, Yield 4 portions: Pasta sheets 1 kg, Bolognese 2 l (made, a batch of 10 l), Mozzarella 500 g,
// Takeaway box 4 each (takeaway only). Bolognese: Beef mince 3 kg, Chopped tomatoes 5 kg, yield 10 l.
const lasagneCtx = () => ({
  itemsById: {
    pasta: { id: 'pasta', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.004, itemConversions: [] },     // 4.00 a kg
    mozz: { id: 'mozz', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.012, itemConversions: [] },      // 12.00 a kg
    box: { id: 'box', kind: 'PURCHASED', baseUnit: 'each', currentCost: 0.25, itemConversions: [] },
    beef: { id: 'beef', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.009, itemConversions: [] },      // 9.00 a kg
    tom: { id: 'tom', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.002, itemConversions: [] },        // 2.00 a kg
    bolo: { id: 'bolo', kind: 'MADE', baseUnit: 'ml', currentCost: null, itemConversions: [] },
  },
  recipesByOutputItem: {
    bolo: { outputItemId: 'bolo', yieldQty: 10, yieldUnit: 'l', wastagePct: 0,
      lines: [{ componentItemId: 'beef', qty: 3, unit: 'kg' }, { componentItemId: 'tom', qty: 5, unit: 'kg' }] },
  },
});
const lasagne = (yieldQty = 4) => ({
  name: 'Lasagne', recipeType: 'MENU', menuItemId: 'm-lasagne', yieldQty, yieldUnit: 'each', wastagePct: 0,
  lines: [
    { componentItemId: 'pasta', qty: 1, unit: 'kg', usablePct: 100, orderTypes: null },
    { componentItemId: 'bolo', qty: 2, unit: 'l', usablePct: 100, orderTypes: null },
    { componentItemId: 'mozz', qty: 500, unit: 'g', usablePct: 100, orderTypes: null },
    { componentItemId: 'box', qty: 4, unit: 'each', usablePct: 100, orderTypes: ['takeaway'] },
  ],
});

test('worked example: the plate is a quarter of the four lines, eat in and to go, and GP is on it', () => {
  // Bolognese: 3 kg beef 27.00 + 5 kg tomatoes 10.00 = 37.00 for 10 l, 0.0037 a ml; 2 l = 7.40
  // eat in: pasta 4.00 + Bolognese 7.40 + mozzarella 6.00 = 17.40, a plate 4.35
  // to go: the same + 4 boxes 1.00 = 18.40, a plate 4.60
  const ctx = lasagneCtx();
  const eatIn = recipeCost(lasagne(), ctx, 'dine-in');
  assert.ok(near(eatIn.totalCost, 17.4));
  assert.equal(eatIn.portions, 4);
  assert.ok(near(eatIn.plateCost, 4.35));
  const toGo = recipeCost(lasagne(), lasagneCtx(), 'takeaway');
  assert.ok(near(toGo.totalCost, 18.4));
  assert.ok(near(toGo.plateCost, 4.6));
  // GP against the plate price without tax: 12.00 with 20% VAT in = 10.00 net
  assert.ok(near(gpPct(10, eatIn.plateCost), 56.5));
  // the one site screen's call (recipes.js costRecipeWith: computeRecipe with a synthetic each output)
  const site = computeRecipe(lasagne(), { baseUnit: 'each', itemConversions: [] }, lasagneCtx(), new Set(), 'dine-in');
  assert.ok(near(site.plateCost, 4.35));
  // the Bolognese batch keeps its own yield: cost per ml unchanged by the dish's portions
  const bolo = recipeCost({ ...lasagneCtx().recipesByOutputItem.bolo }, lasagneCtx());
  assert.ok(near(bolo.costPerYieldBase, 0.0037));
  assert.equal(bolo.portions, 1, 'a batch of 10 l is 1 portion: a sale of it would take every line once, as today');
});

test('worked example: a half portion menu link is half the plate; supplier GP is on the plate', () => {
  const ctx = lasagneCtx();
  const recipes = new Map([['r1', lasagne()]]);
  const costs = plateCosts([{ menu_item_id: 'm-lasagne', recipe_id: 'r1', portion: 1 }, { menu_item_id: 'm-half', recipe_id: 'r1', portion: 0.5 }], recipes, ctx);
  assert.ok(near(costs.get('m-lasagne'), 4.35));
  assert.ok(near(costs.get('m-half'), 2.175));
  const bd = costBreakdownByPurchasedItem(lasagne(), lasagneCtx());
  assert.ok(near(bd.total, 17.4));
  assert.equal(bd.portions, 4);
  assert.ok(near(bd.plate, 4.35));
  assert.ok(near(Object.values(bd.byItem).reduce((a, b) => a + b, 0), bd.total), 'the parts are still of the whole recipe');
});

test('Yield 1: every recipe costs exactly what it cost before (the plate is the total, the same number)', () => {
  const ctx = lasagneCtx();
  for (const ot of [null, 'dine-in', 'takeaway', 'delivery']) {
    const c = recipeCost(lasagne(1), ctx, ot);
    assert.equal(c.portions, 1);
    assert.equal(c.plateCost, c.totalCost, `${ot}: the very same number`);
  }
  const bd = costBreakdownByPurchasedItem(lasagne(1), lasagneCtx());
  assert.equal(bd.plate, bd.total);
  const recipes = new Map([['r1', lasagne(1)]]);
  const before = recipeCost(lasagne(1), lasagneCtx()).totalCost;
  assert.equal(plateCosts([{ menu_item_id: 'm', recipe_id: 'r1', portion: 1 }], recipes, lasagneCtx()).get('m'), before);
});

// ── the company screens ───────────────────────────────────────────────────────────────────────────

test('a dish shows and saves portions; an old dish in another unit shows what its sale divides by', () => {
  const dz = { id: 'r', name: 'Wings', kind: 'dish', yield_qty: 2, yield_unit: 'dozen' };
  const kg = { id: 'r', name: 'Stew', kind: 'dish', yield_qty: 4, yield_unit: 'kg' };
  assert.equal(dishPortions(dz), 24);
  assert.equal(dishPortions(kg), 1);
  assert.equal(detailsDraft(dz).yield_qty, '24');
  assert.equal(detailsDraft(dz).yield_unit, 'each');
  assert.equal(detailsDraft(kg).yield_qty, '1');
  // untouched: nothing is sent, so the sale keeps dividing by what it did
  assert.deepEqual(detailsPatch(detailsDraft(dz), dz).patch, {});
  assert.deepEqual(detailsPatch(detailsDraft(kg), kg).patch, {});
  // typed: the number goes with each, so the number typed is the number a sale divides by
  assert.deepEqual(detailsPatch({ ...detailsDraft(kg), yield_qty: '4' }, kg).patch, { yield_qty: 4, yield_unit: 'each' });
  assert.deepEqual(detailsPatch({ ...detailsDraft(dz), yield_qty: '12' }, dz).patch, { yield_qty: 12, yield_unit: 'each' });
  // a copy keeps the portions
  const copy = cloneFields({ recipe: dz }, 'Wings 2');
  assert.equal(copy.yield_qty, 24);
  assert.equal(copy.yield_unit, 'each');
  // a batch keeps its unit, whatever it is
  const batch = { id: 'b', name: 'Bolognese', kind: 'batch', output_item_id: 'x', yield_qty: 10, yield_unit: 'l' };
  assert.equal(detailsDraft(batch).yield_qty, '10');
  assert.equal(detailsDraft(batch).yield_unit, 'l');
  assert.equal(recipeFields(detailsDraft(batch)).fields.yield_unit, 'l');
});

test('the Ingredients tab words, the yield words and the whole batch warning', () => {
  assert.equal(totalLabel({ kind: 'dish', yield_qty: 1, yield_unit: 'each' }), 'Cost (eat in)', 'Yield 1: the words of today');
  assert.equal(totalLabel({ kind: 'dish', yield_qty: 4, yield_unit: 'each' }), 'Cost of all 4 portions (eat in)');
  assert.equal(totalLabel({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }), 'Batch cost');
  assert.equal(plateLabel(), 'Cost of 1 portion (eat in)');
  assert.equal(yieldWords({ kind: 'dish', yield_qty: 4, yield_unit: 'each' }), '4 portions');
  assert.equal(yieldWords({ kind: 'dish', yield_qty: 1, yield_unit: 'each' }), '1 plate');
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }), 'Each sale takes the whole batch (10 l). To sell 1 of many, give the batch a count yield, such as 20 each.');
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 20, yield_unit: 'each' }), null, 'a count: a sale takes 1 of 20');
  assert.equal(wholeBatchSaleWords({ kind: 'batch', yield_qty: 1, yield_unit: 'kg' }), null, 'a batch of exactly 1');
  assert.equal(wholeBatchSaleWords({ kind: 'dish', yield_qty: 4, yield_unit: 'kg' }), null);
  for (const w of [totalLabel({ kind: 'dish', yield_qty: 4 }), plateLabel(), wholeBatchSaleWords({ kind: 'prep', yield_qty: 2, yield_unit: 'kg' })]) {
    assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i);
  }
});

test('review: the cost rows name the order type the Ingredients tab shows, as their figures count its lines', () => {
  // Lasagne makes 4. Takeaway adds a box line, so the takeaway figures are not the eat in figures: the
  // words follow the order type picked, never a fixed '(eat in)'.
  const lasagne = { kind: 'dish', yield_qty: 4, yield_unit: 'each' };
  assert.equal(costViewWords('all'), 'eat in', 'the base recipe is costed as eat in');
  assert.equal(costViewWords('dine-in'), 'eat in');
  assert.equal(costViewWords(), 'eat in');
  assert.equal(costViewWords(null), 'eat in');
  assert.equal(costViewWords('takeaway'), 'takeaway');
  assert.equal(costViewWords('collection'), 'collection');
  assert.equal(costViewWords('delivery'), 'delivery');
  assert.equal(costViewWords('drive-thru'), 'drive thru');
  assert.equal(totalLabel(lasagne, 'takeaway'), 'Cost of all 4 portions (takeaway)');
  assert.equal(plateLabel('takeaway'), 'Cost of 1 portion (takeaway)');
  assert.equal(totalLabel(lasagne, 'delivery'), 'Cost of all 4 portions (delivery)');
  assert.equal(totalLabel({ kind: 'dish', yield_qty: 1, yield_unit: 'each' }, 'takeaway'), 'Cost (takeaway)', 'Yield 1 too');
  assert.equal(totalLabel(lasagne, 'dine-in'), 'Cost of all 4 portions (eat in)');
  assert.equal(totalLabel({ kind: 'batch', yield_qty: 10, yield_unit: 'l' }, 'takeaway'), 'Batch cost', 'a batch has no order type');
  for (const v of ['all', 'dine-in', 'takeaway', 'collection', 'delivery', 'drive-thru']) {
    assert.doesNotMatch(totalLabel(lasagne, v) + plateLabel(v), /[\u2013\u2014]|\btill\b|-/i, v);
  }
  // the tab passes the order type it shows to both rows
  const tab = fs.readFileSync(new URL('../../backoffice/sections/produce/RecipeIngredientsTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /\{totalLabel\(recipe, isDish \? view : 'all'\)\}/);
  assert.match(tab, /\{plateLabel\(view\)\}/);
  assert.doesNotMatch(tab, /plateLabel\(\)|totalLabel\(recipe\)\}/);
});

test('the Sites tab: cost here and GP are on the plate, from the database or worked out the same way', () => {
  const site = { id: 'S1', name: 'Provo', currency: 'GBP' };
  const row = { location_id: 'S1', on: true, menu_item_id: 'm1', sale_price: 12, sale_price_net: 10, cost: 4.35, gp_pct: 56.5 };
  const dish = { recipe: { id: 'r', kind: 'dish', yield_qty: 4, yield_unit: 'each', gp_target_pct: 70 }, sites: [row] };
  // the database answers plate (20270129a)
  const a = siteRowModel(site, dish, new Map([['S1', { total: 17.4, plate: 4.35, missing: [] }]]));
  assert.ok(near(a.cost, 4.35));
  assert.ok(near(a.gpPct, 56.5));
  assert.equal(a.under, true);
  assert.equal(a.priceForTarget, 14.5, 'the price for target is on the plate: 4.35 over 30%');
  // a database before 20270129a answers total only: the plate is worked out with the recipe's yield
  const b = siteRowModel(site, dish, new Map([['S1', { total: 17.4, missing: [] }]]));
  assert.ok(near(b.cost, 4.35));
  // no live cost: the daily row's cost is already a dish's plate
  assert.ok(near(siteRowModel(site, dish).cost, 4.35));
  // a batch sold here with a count yield: cost here and GP are 1 of 20; not sold here: the batch cost
  const batch = { recipe: { id: 'b', kind: 'batch', yield_qty: 20, yield_unit: 'each' }, sites: [{ ...row, cost: 10 }, { ...row, location_id: 'S2', menu_item_id: null, cost: 10 }] };
  const sold = siteRowModel(site, batch, new Map([['S1', { total: 10, missing: [] }]]));
  assert.ok(near(sold.cost, 0.5));
  assert.ok(near(sold.gpPct, 95));
  assert.equal(sold.wholeBatchSale, null);
  const notSold = siteRowModel({ id: 'S2', name: 'Two' }, batch, new Map([['S2', { total: 10, missing: [] }]]));
  assert.equal(notSold.cost, 10);
  // a batch sold here in litres says so
  const litres = { recipe: { id: 'b', kind: 'batch', yield_qty: 10, yield_unit: 'l' }, sites: [{ ...row, cost: 37 }] };
  assert.match(siteRowModel(site, litres).wholeBatchSale, /^Each sale takes the whole batch \(10 l\)\./);
  // Yield 1: exactly the figures of today
  const one = { recipe: { id: 'r', kind: 'dish', yield_qty: 1, yield_unit: 'each', gp_target_pct: 80 }, sites: [{ ...row, cost: 0.41, sale_price_net: 2.6667 }] };
  const m = siteRowModel(site, one, new Map([['S1', { total: 0.9, missing: [] }]]));
  assert.equal(m.cost, 0.9);
  assert.equal(m.gpPct, ((2.6667 - 0.9) / 2.6667) * 100);
});

// ── the import ────────────────────────────────────────────────────────────────────────────────────

test('import: a Nory dish keeps its Portions as its Yield, and every amount as typed (nothing divided)', () => {
  const csv = [
    'Recipe name,Recipe type,Ingredient,Quantity,UOM,Portions',
    'Lasagne,Dish,Pasta sheets,1,kg,4',
    'Lasagne,Dish,Bolognese,2,l,4',
    'Lasagne,Dish,Mozzarella,500,g,4',
    'Lasagne,Dish,Takeaway box,4,each,4',
  ].join('\n');
  const mapped = mapNory('recipes', parseCsv(csv));
  assert.deepEqual(mapped.missing, []);
  const [r] = toStageRows('recipes', mapped.rows, {});
  assert.equal(r.data.kind, 'dish');
  assert.equal(r.data.yield_qty, 4, 'Portions is the Yield');
  assert.ok(!r.data.yield_unit, 'no unit: the database saves each');
  assert.deepEqual(r.data.lines.map((l) => [l.item, l.qty, l.unit]), [['Pasta sheets', 1, 'kg'], ['Bolognese', 2, 'l'], ['Mozzarella', 500, 'g'], ['Takeaway box', 4, 'each']]);
});

test('the Sites tab: a batch sold here with a count yield prices for target on the plate, as its GP is', () => {
  // the proof that found it (rig, after 20270129a): RX Cookie batch, Yield 20 each, 1 kg flour at 0.002 a g, so the
  // batch costs 2.00 and a cookie 0.10. Target GP 95. Sold as Cookie at 1.20 with VAT in (1.00 net). The daily row
  // keeps the batch cost (2.0000) and GP on the plate (90%); stock_recipe_detail's price_for_target is on the batch:
  // 2.00 / 0.05 x 1.2 = 48.00. The right price is on the plate: 0.10 / 0.05 x 1.2 = 2.40.
  const site = { id: 'S1', name: 'Provo', currency: 'GBP' };
  const row = { location_id: 'S1', on: true, menu_item_id: 'm-cookie', sale_price: 1.2, sale_price_net: 1, cost: 2, gp_pct: 90, price_for_target: 48 };
  const cookie = { recipe: { id: 'c', kind: 'batch', yield_qty: 20, yield_unit: 'each', gp_target_pct: 95 }, sites: [row] };
  const live = new Map([['S1', { total: 2, plate: 0.1, portions: 20, missing: [] }]]);
  for (const costs of [live, null]) {
    const m = siteRowModel(site, cookie, costs);
    assert.ok(near(m.cost, 0.1), 'cost here: 1 cookie');
    assert.ok(near(m.gpPct, 90), 'GP on 1 cookie');
    assert.equal(m.under, true);
    assert.equal(m.priceForTarget, 2.4, `price for target on 1 cookie, with VAT: 2.40, never the batch's 48.00 (${costs ? 'live' : 'daily row'})`);
  }
  // a Head office target is worked out the same way
  const ho = siteRowModel(site, { recipe: { ...cookie.recipe, gp_target_pct: null }, sites: [row] }, live, 95);
  assert.equal(ho.priceForTarget, 2.4);
  // 2 dozen is 24 cookies: 2.00 / 24 / 0.05 x 1.2 = 2.00
  const dz = siteRowModel(site, { recipe: { ...cookie.recipe, yield_qty: 2, yield_unit: 'dozen' }, sites: [row] }, new Map([['S1', { total: 2, missing: [] }]]));
  assert.equal(dz.priceForTarget, 2);
  // a dish: its daily row is the plate, so the database's figure stays, as before
  const dish = siteRowModel(site, { recipe: { id: 'd', kind: 'dish', yield_qty: 4, yield_unit: 'each', gp_target_pct: 95 }, sites: [{ ...row, cost: 0.5, gp_pct: 50, price_for_target: 12 }] },
    new Map([['S1', { total: 2, plate: 0.5, missing: [] }]]));
  assert.equal(dish.priceForTarget, 12);
  // a batch of 1 portion (a 10 l batch sold whole): the daily row is the plate, so the database's figure stays, as today
  const whole = siteRowModel(site, { recipe: { id: 'b', kind: 'batch', yield_qty: 10, yield_unit: 'l', gp_target_pct: 95 }, sites: [{ ...row, cost: 2, price_for_target: 48 }] },
    new Map([['S1', { total: 2, missing: [] }]]));
  assert.equal(whole.priceForTarget, 48);
  const one = siteRowModel(site, { recipe: { id: 'b', kind: 'batch', yield_qty: 1, yield_unit: 'each', gp_target_pct: 95 }, sites: [{ ...row, cost: 2, price_for_target: 48 }] });
  assert.equal(one.priceForTarget, 48, 'Yield 1: the figure of today');
});

test('import: a ServOS file with Qty per portion and Portions saves each amount times the portions, so a sale takes the amount typed', () => {
  // the proof that found it: this file staged 250 g with Yield 4, so a sale took 62.5 g and the plate cost a quarter of the truth
  const csv = [
    'Recipe,Kind,Ingredient,Qty per portion,Unit,Portions',
    'Lasagne,Dish,Pasta sheets,250,g,4',
    'Lasagne,Dish,Bolognese,0.5,l,4',
    'Lasagne,Dish,Mozzarella,125,g,4',
    'Lasagne,Dish,Takeaway box,1,each,4',
  ].join('\n');
  const mapped = mapFile(parseCsv(csv));
  assert.equal(mapped.source, 'csv');
  assert.deepEqual(mapped.order, ['recipes']);
  assert.deepEqual(mapped.unknown, [], 'every column is read');
  assert.deepEqual(mapped.kinds.recipes.missing, []);
  const { rows: [r], problems } = stageFile(mapped);
  assert.deepEqual(problems, []);
  assert.equal(r.data.kind, 'dish');
  assert.equal(r.data.yield_qty, 4, 'Portions is the Yield');
  assert.deepEqual(r.data.lines.map((l) => [l.item, l.qty, l.unit]), [['Pasta sheets', 1000, 'g'], ['Bolognese', 2, 'l'], ['Mozzarella', 500, 'g'], ['Takeaway box', 4, 'each']],
    'the worked example: the recipe as the owner writes it');
  // what a sale of 1 takes (every line over the portions the recipe makes): the amount typed per portion
  const p = recipePortions(r.data.yield_qty, r.data.yield_unit);
  assert.equal(p, 4);
  assert.deepEqual(r.data.lines.map((l) => l.qty / p), [250, 0.5, 125, 1]);
  // and the plate costs what 1 portion costs
  const ctx = lasagneCtx();
  const ids = { 'Pasta sheets': 'pasta', Bolognese: 'bolo', Mozzarella: 'mozz', 'Takeaway box': 'box' };
  const recipe = { yieldQty: r.data.yield_qty, yieldUnit: r.data.yield_unit || 'each', wastagePct: 0,
    lines: r.data.lines.map((l) => ({ componentItemId: ids[l.item], qty: l.qty, unit: l.unit, orderTypes: l.item === 'Takeaway box' ? ['takeaway'] : null })) };
  assert.ok(near(recipeCost(recipe, ctx, 'dine-in').plateCost, 4.35), 'the plate: 4.35, as the worked example');
});

test('import: Qty per portion in every shape a file comes in', () => {
  const lines = (csv, map = mapFile) => {
    const m = map === mapFile ? mapFile(parseCsv(csv)).kinds.recipes : map('recipes', parseCsv(csv));
    return toStageRows('recipes', m.rows, {}).map((r) => [r.data.yield_qty, r.data.lines.map((l) => l.qty)]);
  };
  // no Portions column: the recipe makes 1, so the amount is the line as typed
  assert.deepEqual(lines('Recipe,Ingredient,Qty per portion,Unit\nToast,Bread,2,each'), [[null, [2]]]);
  // a Qty column is the whole recipe's amount and is kept as typed, beside a per portion column or not
  assert.deepEqual(lines('Recipe,Ingredient,Qty,Unit,Portions\nLasagne,Pasta sheets,1000,g,4'), [[4, [1000]]]);
  assert.deepEqual(lines('Recipe,Ingredient,Qty,Qty per portion,Unit,Portions\nLasagne,Pasta sheets,1000,250,g,4\nLasagne,Mozzarella,,125,g,4'), [[4, [1000, 500]]],
    'Qty wins on a row that has it; a row with only the per portion amount is multiplied');
  // a yield in dozens is that many each: 2 dozen is 24 portions
  assert.deepEqual(lines('Recipe,Ingredient,Quantity per portion,Unit,Yield,Yield unit\nCookies,Flour,50,g,2,dozen'), [[2, [1200]]]);
  // a yield in weight or volume is 1 portion (a sale takes every line once), so nothing is multiplied
  assert.deepEqual(lines('Recipe,Kind,Ingredient,Amount per portion,Unit,Yield,Yield unit\nStock,Batch,Bones,2,kg,10,l'), [[10, [2]]]);
  // decimals stay tidy: 0.1 a portion of 3 is 0.3, not 0.30000000000000004
  assert.deepEqual(lines('Recipe,Ingredient,Qty per portion,Unit,Portions\nSoup,Salt,0.1,g,3'), [[3, [0.3]]]);
  // Nory and MarketMan files with the same column read it the same way
  assert.deepEqual(lines('Recipe name,Ingredient,Qty per portion,UOM,Portions\nLasagne,Pasta sheets,250,g,4', mapNory), [[4, [1000]]]);
  assert.deepEqual(lines('Menu item,Ingredient,Qty per portion,UOM,Portions\nLasagne,Pasta sheets,250,g,4', mapMarketMan), [[4, [1000]]]);
  // a per portion amount that cannot be read says so in words, and is left empty
  const said = [];
  const bad = toStageRows('recipes', csvRowsFor('recipes', parseCsv('Recipe,Ingredient,Qty per portion,Unit,Portions\nSoup,Salt,lots,g,3')).rows, { problems: said });
  assert.equal(bad[0].data.lines[0].qty, null);
  assert.deepEqual(said.map((x) => x.words), ['Row 2: "lots" is not an amount. Left empty.']);
  // a file with no amount column at all names both it could have used
  assert.equal(missingWords(csvRowsFor('recipes', parseCsv('Recipe,Ingredient,Unit\nSoup,Onion,kg')).missing), 'These columns are missing: Amount or Amount per portion.');
});
