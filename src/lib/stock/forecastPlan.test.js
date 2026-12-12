// forecastPlan.test.js: the shaping behind Items by day and Stock needed by day on Purchasing >
// Forecast (v5.12.291). Synthetic names and amounts only. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDays, qtyText, menuRows, stockRows, basisWords, planHasEmptyDay } from './forecastPlan.js';

const PLAN = {
  days: [{ k: 1, day: '2027-01-16', dow: 6, amount: 5750, source: 'saved' }, { k: 0, day: '2027-01-15', dow: 5, amount: 5470, source: 'saved' }],
  basis: { own_days: 0, window_days: 56, seed: true, own_weight: 0 },
  menu: [
    { menu_item_id: 'm1', name: 'House pizza', has_recipe: true, total: 486, by_day: { 0: 237, 1: 249 } },
    { menu_item_id: 'm2', name: 'Soft drink', has_recipe: false, total: 90.4, by_day: { 1: 90.4 } },
  ],
  stock: [
    { inventory_item_id: 'i1', name: 'Dough ball', unit: 'each', category: 'Prep', on_hand: 40, made: true, how: 'batches', count_pack: null, direct: { 0: 237, 1: 249 }, via: null, total: 486 },
    { inventory_item_id: 'i2', name: 'Flour', unit: 'oz', category: 'Grocery', on_hand: 1600, made: false, how: 'bought', count_pack: { name: 'Bag', qty_in_base: 800 }, direct: null, via: { 0: 1306, 1: 1372 }, total: 2678 },
    { inventory_item_id: 'i3', name: 'Cheese', unit: 'oz', category: 'Dairy', on_hand: null, made: false, how: null, count_pack: null, direct: { 0: 652 }, via: { 0: 8 }, total: 660 },
  ],
  no_recipe: [{ menu_item_id: 'm2', name: 'Soft drink', total: 90.4 }],
};

test('the days come out in order', () => {
  assert.deepEqual(planDays(PLAN).map((d) => [d.k, d.day, d.amount]), [[0, '2027-01-15', 5470], [1, '2027-01-16', 5750]]);
  assert.deepEqual(planDays(null), []);
  assert.equal(planHasEmptyDay(PLAN), false);
  assert.equal(planHasEmptyDay({ days: [{ k: 0, day: '2027-01-15', dow: 5, amount: 0, source: 'none' }] }), true);
});

test('amounts read plainly', () => {
  assert.equal(qtyText(237), '237');
  assert.equal(qtyText(1.632), '1.6');
  assert.equal(qtyText(1297.3), '1,297');
  assert.equal(qtyText(0.04), 'under 0.1');
  assert.equal(qtyText(0), '');
  assert.equal(qtyText(null), '');
});

test('items by day line up with the days, missing days are 0', () => {
  const rows = menuRows(PLAN);
  assert.deepEqual(rows[0], { id: 'm1', name: 'House pizza', hasRecipe: true, perDay: [237, 249], total: 486 });
  assert.deepEqual(rows[1].perDay, [0, 90.4]);
  assert.equal(rows[1].hasRecipe, false);
});

test('stock needed is in the pack people count in, and adds what made items take', () => {
  const rows = stockRows(PLAN);
  const flour = rows.find((r) => r.id === 'i2');
  assert.deepEqual(flour.perDay.map((v) => Math.round(v * 1000) / 1000), [1.633, 1.715]);   // 1,306 oz and 1,372 oz in 800 oz bags
  assert.equal(flour.unitWord, 'bags');
  assert.equal(Math.round(flour.viaTotal * 100) / 100, 3.35);
  assert.equal(flour.onHand, 2);
  const cheese = rows.find((r) => r.id === 'i3');
  assert.deepEqual(cheese.perDay, [660, 0]);                                              // direct and through made items together
  assert.equal(cheese.onHand, null);
  assert.deepEqual(stockRows(PLAN, 'made').map((r) => r.id), ['i1']);
  assert.deepEqual(stockRows(PLAN, 'bought').map((r) => r.id), ['i2', 'i3']);
});

test('what it is worked out from is said in plain words', () => {
  assert.match(basisWords(PLAN), /^A new site: the items come from its starting mix/);
  assert.match(basisWords({ basis: { own_days: 14, seed: true, own_weight: 0.5 } }), /50% from its own sales so far/);
  assert.match(basisWords({ basis: { own_days: 40, seed: true, own_weight: 1 } }), /own sales over the last 8 weeks/);
  assert.match(basisWords({ basis: { own_days: 30, seed: false, own_weight: 1 } }), /own sales over the last 8 weeks/);
  assert.match(basisWords({ basis: { own_days: 0, seed: false, own_weight: 1 } }), /no sales yet and no starting mix/);
});
