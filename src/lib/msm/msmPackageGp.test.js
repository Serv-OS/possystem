// Multi site menu, 5.12.207: a package (a combo of other products) has a GP, from the products in it.
// Peter, 2 Dec 2026 (Mozz Sandy): "the packages that are made up of other products havent got GPs, its
// a combo with products included so it should have a GP". Synthetic figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comboCost, marginFor, gpCellWords, gpHoverWords, gpWordsWithTarget, gpTone, siteMargins, withCompanyTarget } from './msmMargin.js';

const money = (n) => '$' + Number(n).toFixed(2);
const COSTS = new Map([['pz-a', 1.5], ['pz-b', 2.5], ['pz-c', 4], ['bread', 1], ['salad', 2], ['dessert', 3]]);
const costOf = (id) => COSTS.get(id) ?? null;
const included = (products) => ({ included: true, pricing: 'set', min: products.length, max: products.length, selectionType: 'quantity', products });
const choose = (min, ids, selectionType = 'quantity', pricing = 'set') => ({ min, max: min, pricing, selectionType, products: ids.map((itemId) => ({ itemId, bump: 0 })) });
const optional = (ids) => ({ min: 0, max: 99, pricing: 'own', selectionType: 'multiple', products: ids.map((itemId) => ({ itemId })) });

test('a package of fixed products costs exactly what is in it, times each qty', () => {
  const family = { v: 1, steps: [included([{ itemId: 'pz-a', qty: 2 }, { itemId: 'pz-b', qty: 2 }, { itemId: 'pz-c', qty: 1 }]), included([{ itemId: 'bread', qty: 4 }]), optional(['dessert'])] };
  assert.deepEqual(comboCost(family, costOf), { low: 16, high: 16, pack: true }, '3 + 5 + 4 + 4, the optional dessert is not counted');
  const m = marginFor({ price: 124, vatPct: 0, cost: comboCost(family, costOf), target: 70 });
  assert.deepEqual([m.pack, m.range, m.cost, m.gpPct, m.under, m.words], [true, false, 16, 87.1, false, '87% GP']);
  assert.equal(gpTone(m), 'good');
  assert.equal(gpCellWords(m), '87% GP · target 70%');
  assert.equal(gpHoverWords(m, money), 'A package: the products in it cost $16.00. At or above its target of 70%.');
  assert.equal(gpWordsWithTarget(m, money), '87% GP · cost $16.00 · target 70%');
});

test('a package with a choice in it is a range: the cheapest picks to the dearest, judged on the lowest GP', () => {
  const own = { v: 1, steps: [choose(5, ['pz-a', 'pz-b', 'pz-c']), choose(2, ['bread']), choose(1, ['salad', 'dessert'], 'single'), optional(['dessert'])] };
  assert.deepEqual(comboCost(own, costOf), { low: 5 * 1.5 + 2 + 2, high: 5 * 4 + 2 + 3, pack: true });
  const m = marginFor({ price: 50, vatPct: 0, cost: comboCost(own, costOf), target: withCompanyTarget(new Map(), 70).get('any') });
  assert.deepEqual([m.pack, m.range, m.costLow, m.costHigh, m.gpPct, m.gpPctHigh, m.under, m.targetFrom], [true, true, 11.5, 25, 50, 77, true, 'company']);
  assert.equal(m.words, '50 to 77% GP');
  assert.equal(gpTone(m), 'low', 'under target at its lowest GP');
  assert.equal(gpCellWords(m), '50 to 77% GP · target 70%');
  assert.equal(gpHoverWords(m, money), 'A package: the products in it cost $11.50 to $25.00, by what is chosen. Judged on its lowest GP. Under the Head office target of 70% GP (Head office, Targets: COGS up to 30%).');
  assert.equal(gpWordsWithTarget(m, money), '50 to 77% GP · cost $11.50 to $25.00 · target 70% (Head office)');
  // each product once ("multiple"): the two cheapest, and the two dearest
  assert.deepEqual(comboCost({ steps: [choose(2, ['pz-a', 'pz-b', 'pz-c'], 'multiple')] }, costOf), { low: 4, high: 6.5, pack: true });
});

test('what a package cannot be costed from', () => {
  assert.equal(comboCost({ steps: [included([{ itemId: 'pz-a', qty: 1 }, { itemId: 'no-recipe', qty: 1 }])] }, costOf), null, 'a fixed product with no recipe: no figure, never a part one');
  assert.equal(comboCost({ steps: [choose(1, ['no-recipe', 'none'])] }, costOf), null, 'a choice where nothing has a recipe');
  assert.deepEqual(comboCost({ steps: [choose(1, ['no-recipe', 'pz-b'])] }, costOf), { low: 2.5, high: 2.5, pack: true }, 'choices with no recipe are left out of the range');
  assert.equal(comboCost({ steps: [optional(['dessert'])] }, costOf), null, 'only optional steps: nothing to cost');
  assert.equal(comboCost({ steps: [choose(1, ['salad'], 'single', 'own')] }, costOf), null, 'products that carry their own price are not in the package price');
  assert.equal(comboCost(null, costOf), null);
  assert.equal(comboCost({ steps: [included([{ itemId: 'pk' }])] }, () => ({ low: 1, high: 2, pack: true })), null, 'never costed from another package');
  assert.equal(marginFor({ price: 10, cost: { low: 'x', high: 2 } }).noRecipe, true);
});

test('the grid, the product sheet and Change prices read a package through the same costs', () => {
  const central = { products: [{ id: 'p', default_price: 100, tax_rate_percent: 0 }], productSites: [{ product_id: 'p', location_id: 'L', venue_item_id: 'pk', price: null }] };
  const m = siteMargins(central, { L: new Map([['pk', { low: 20, high: 40, pack: true }]]) }, {}, { L: new Map() }).get('p').get('L');
  assert.deepEqual([m.gpPct, m.gpPctHigh, m.words], [60, 80, '60 to 80% GP']);
  const hook = readFileSync(new URL('../../backoffice/sections/msm/useSiteCosts.js', import.meta.url), 'utf8');
  assert.match(hook, /readAllRows\(\(\) => supabase\.from\('menu_items'\)\.select\('id, combo'\)\.eq\('location_id', loc\)\.eq\('type', 'combo'\)\.order\('id'\)\)/);
  assert.match(hook, /if \(!row \|\| costs\.has\(row\.id\)\) continue;/, 'a package with its own recipe keeps that cost');
  assert.match(hook, /await addPackageCosts\(loc, costs\);/);
  const prices = readFileSync(new URL('../../backoffice/sections/msm/MsmChangePrices.jsx', import.meta.url), 'utf8');
  assert.match(prices, /m\.range \? `\$\{m\.gpPct\} to \$\{m\.gpPctHigh\}%` : `\$\{m\.gpPct\}%`/);
});
