// forecastPlan.test.js: the shaping behind Items by day and Stock needed by day on Purchasing >
// Forecast (v5.12.291). Synthetic names and amounts only. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planDays, qtyText, menuRows, stockRows, basisWords, planHasEmptyDay, weekWords, findRows, unitWord, needByItem, itemNote, addOnWords } from './forecastPlan.js';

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
  assert.deepEqual(rows[0], { id: 'm1', name: 'House pizza', hasRecipe: true, addOn: false, perDay: [237, 249], total: 486 });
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

test('an item kept as single things shows as that many, never as its pack (5.12.292)', () => {
  // live, 12 Dec 2026: dough balls counted by the dozen showed 95.4 for a week of 1,145
  const plan = { days: [{ k: 0, day: '2027-01-18', dow: 1, amount: 3740, source: 'saved' }],
    stock: [
      { inventory_item_id: 'd', name: 'Dough ball', unit: 'each', made: true, how: 'batches', on_hand: 24, count_pack: { name: 'Dozen', qty_in_base: 12 }, direct: { 0: 150 }, via: { 0: 11.4 }, total: 161.4 },
      { inventory_item_id: 'f', name: 'Flour', unit: 'oz', made: false, how: 'bought', on_hand: 800, count_pack: { name: 'LB', qty_in_base: 16 }, direct: null, via: { 0: 889.6 }, total: 889.6 },
    ] };
  const [dough, flour] = stockRows(plan);
  assert.deepEqual(dough.perDay, [161.4]);
  assert.equal(dough.unitWord, 'each');
  assert.equal(dough.onHand, 24);
  assert.equal(weekWords(dough.total, dough.unitWord), '161 each');
  assert.deepEqual(flour.perDay, [55.6]);
  assert.equal(weekWords(flour.total, flour.unitWord), '55.6 lb');
  assert.equal(weekWords(0, 'each'), '');
});

test('search finds rows by every word typed, in any order and case', () => {
  const rows = [{ name: 'Dough Balls 275G' }, { name: 'Pizza Dough Ball' }, { name: 'Flour Pizza' }];
  assert.deepEqual(findRows(rows, 'dough').map((r) => r.name), ['Dough Balls 275G', 'Pizza Dough Ball']);
  assert.deepEqual(findRows(rows, 'PIZZA dough').map((r) => r.name), ['Pizza Dough Ball']);
  assert.equal(findRows(rows, '  ').length, 3);
  assert.deepEqual(findRows(rows, 'cheese'), []);
  assert.deepEqual(findRows(null, 'x'), []);
});

test('a stored unit code reads the way a person says it (5.12.293)', () => {
  assert.equal(unitWord('floz_us'), 'fl oz');
  assert.equal(unitWord('pt_uk'), 'pt');
  assert.equal(unitWord('each'), 'each');
  assert.equal(unitWord('oz'), 'oz');
  assert.equal(unitWord('Case (6 x 5 LB)'), 'Case (6 x 5 LB)');
  assert.equal(unitWord(null), '');
  const plan = { days: [{ k: 0, day: '2027-01-18', dow: 1, amount: 1, source: 'saved' }], stock: [{ inventory_item_id: 's', name: 'Sauce', unit: 'floz_us', made: true, count_pack: null, direct: { 0: 258 }, total: 258 }] };
  assert.equal(stockRows(plan)[0].unitWord, 'fl oz');
  assert.equal(weekWords(258, stockRows(plan)[0].unitWord), '258 fl oz');
});

test('the Order pad gets each item\'s need per day in its base unit, made item use included (5.12.295)', () => {
  const need = needByItem(PLAN);
  assert.deepEqual(need.i2, [1306, 1372]);          // flour: all of it through the dough
  assert.deepEqual(need.i3, [660, 0]);              // cheese: 652 on the pizzas + 8 through a made item
  assert.deepEqual(need.i1, [237, 249]);
  assert.deepEqual(needByItem({ days: PLAN.days, stock: [{ inventory_item_id: 'z', direct: null, via: null }] }), {});
  assert.deepEqual(needByItem(null), {});
  const scr = fs.readFileSync(new URL('../../backoffice/sections/OrderPad.jsx', import.meta.url), 'utf8');
  assert.match(scr, /stockApi\.forecastPlan\(loc, null, 14\)\.then\(\(fp\) => setPlanNeed\(fp\.error \? \{\} : needByItem\(fp\.data\)\)\)\.catch\(\(\) => setPlanNeed\(\{\}\)\);/);
  assert.match(scr, /needByDay: planNeed\[it\.id\] \|\| null, \.\.\.multiSug\(it, sp\)/);
});

// 20270127a: the forecast counts add ons. Synthetic: Margherita 100 on a Friday, 30 with Extra mozzarella
// (2 oz Shred mozzarella each), so 60 oz more mozzarella; Vegan cheese swaps the mozzarella out on 20.
const ADD = {
  days: [{ k: 0, day: '2026-12-18', dow: 5, amount: 1000, source: 'saved' }],
  basis: { own_days: 40, window_days: 56, seed: false, own_weight: 1, add_ons: true, add_on_days: 38 },
  menu: [
    { menu_item_id: 'm-marg', name: 'Margherita', has_recipe: true, total: 100, by_day: { 0: 100 } },
    { menu_item_id: 'm-xmozz', name: 'Extra mozzarella', has_recipe: true, add_on: true, total: 30, by_day: { 0: 30 } },
    { menu_item_id: 'm-xmozz', name: 'Extra mozzarella', has_recipe: true, total: 4, by_day: { 0: 4 } },
    { menu_item_id: 'm-nap', name: 'Extra napkins', has_recipe: false, add_on: true, total: 12, by_day: { 0: 12 } },
  ],
  stock: [
    { inventory_item_id: 's1', name: 'Shred mozzarella', unit: 'oz', made: false, count_pack: null, direct: { 0: 380 }, via: null, add_ons: { 0: -20 }, total: 380 },
    { inventory_item_id: 's2', name: 'Vegan cheese', unit: 'oz', made: false, count_pack: null, direct: { 0: 80 }, via: null, add_ons: { 0: 80 }, total: 80 },
    { inventory_item_id: 's3', name: 'Dough ball', unit: 'each', made: true, count_pack: null, direct: { 0: 100 }, via: null, total: 100 },
  ],
  no_recipe: [],
};

test('add ons are rows of their own in Items by day, marked so a person can tell (20270127a)', () => {
  const rows = menuRows(ADD);
  assert.deepEqual(rows.map((r) => [r.id, r.addOn, r.total]), [['m-marg', false, 100], ['m-xmozz', true, 30], ['m-xmozz', false, 4], ['m-nap', true, 12]]);
  assert.equal(itemNote(rows[0]), '');
  assert.equal(itemNote(rows[1]), '(add on)');
  assert.equal(itemNote(rows[2]), '');
  assert.equal(itemNote(rows[3]), '(add on, no recipe)');
  assert.equal(itemNote({ hasRecipe: false, addOn: false }), '(no recipe)');
  assert.equal(itemNote(null), '');
  assert.deepEqual(findRows(rows, 'mozz').map((r) => r.addOn), [true, false], 'search finds the add on and the item');
});

test('stock needed carries the add ons in its figures, and says how much they take (20270127a)', () => {
  const [mozz, vegan, dough] = stockRows(ADD);
  assert.deepEqual(mozz.perDay, [380]);
  assert.deepEqual(mozz.addOnPerDay, [-20]);
  assert.equal(mozz.addOnTotal, -20);
  assert.equal(vegan.addOnTotal, 80);
  assert.equal(dough.addOnTotal, 0, 'no add ons: 0');
  assert.deepEqual(needByItem(ADD), { s1: [380], s2: [80], s3: [100] }, 'the Order pad gets the add ons through direct, no change of its own');
  assert.equal(addOnWords(60, 'oz'), '60 oz');
  assert.equal(addOnWords(-80, 'oz'), '80 oz less');
  assert.equal(addOnWords(0, 'oz'), '');
  assert.equal(addOnWords(-1.25, 'bags'), '1.3 bags less');
  // before the SQL runs the answer has no add_ons at all: every row is 0, so the column stays hidden
  assert.ok(stockRows(PLAN).every((r) => r.addOnTotal === 0 && r.addOnPerDay.every((v) => v === 0)));
});

test('From add ons shows what add ons take through a made item: the Garlic in a garlic sauce (20270127a)', () => {
  // the rig's site L2: garlic dip add ons take 198 fl oz of a garlic sauce made in batches (0.4 oz Garlic a
  // fl oz), so 79.2 oz of the Garlic's 88 oz. Garlic is never taken straight: its whole need is via.
  const plan = {
    days: [{ k: 0, day: '2026-12-17', dow: 4, amount: 1500, source: 'saved' }],
    basis: { own_days: 1, window_days: 56, seed: false, own_weight: 1, add_ons: true, add_on_days: 1 },
    menu: [],
    stock: [
      { inventory_item_id: 'g1', name: 'Garlic sauce', unit: 'floz', made: true, how: 'batches', count_pack: null, direct: { 0: 220 }, via: null, add_ons: { 0: 198 }, total: 220 },
      { inventory_item_id: 'g2', name: 'Garlic', unit: 'oz', made: false, count_pack: null, direct: null, via: { 0: 88 }, add_ons: { 0: 79.2 }, total: 88 },
    ],
    no_recipe: [],
  };
  const [sauce, garlic] = stockRows(plan);
  assert.equal(sauce.addOnTotal, 198);
  assert.deepEqual(garlic.perDay, [88]);
  assert.equal(garlic.viaTotal, 88);
  assert.equal(garlic.addOnTotal, 79.2, 'not 0: the column is not blank for it');
  assert.equal(addOnWords(garlic.addOnTotal, garlic.unitWord), `79.2 ${garlic.unitWord}`);
});

test('what it is worked out from says how add ons are counted, and when they are not yet (20270127a)', () => {
  assert.match(basisWords(ADD), /^Worked out from this site's own sales over the last 8 weeks, by day of the week\. Add ons such as extra cheese are counted at the rate each was picked with its item\.$/);
  assert.match(basisWords({ basis: { ...ADD.basis, add_on_days: 0 } }), /show here once past sales are counted\. That runs every hour for sites with recipes\.$/);
  // the database update not run yet: the old answer has add_ons false
  assert.match(basisWords({ basis: { own_days: 30, seed: false, own_weight: 1, add_ons: false } }), /Add ons such as extra cheese are not counted in these numbers yet\.$/);
  assert.match(basisWords({ basis: { own_days: 14, seed: true, own_weight: 0.5, add_ons: true, add_on_days: 14 } }), /^A new site: 50% from its own sales so far.*counted at the rate each was picked/);
  // a new site on its starting mix alone (Mozz Sandy before it opens): the SQL plans no add ons (they are
  // learned from its own sales), and the screen says so; before the SQL runs, the same as every other site
  const seedOnly = basisWords({ basis: { own_days: 0, seed: true, own_weight: 0, add_ons: true, add_on_days: 0 } });
  assert.equal(seedOnly, 'A new site: the items come from its starting mix. Its own sales take over as it trades. Add ons such as extra cheese are not in these numbers until the site has sales of its own.');
  assert.match(basisWords({ basis: { own_days: 0, seed: true, own_weight: 0, add_ons: false } }), /starting mix\..*Add ons such as extra cheese are not counted in these numbers yet\.$/);
  // no sales and no starting mix: no items at all, so nothing about add ons
  assert.doesNotMatch(basisWords({ basis: { own_days: 0, seed: false, own_weight: 1, add_ons: true, add_on_days: 0 } }), /add ons/i);
  // every way the line can read says something about add ons once there are items to plan
  for (const basis of [{ own_days: 0, seed: true }, { own_days: 0, seed: true, add_ons: true }, { own_days: 7, seed: true, own_weight: 0.25, add_ons: true, add_on_days: 0 },
    { own_days: 7, seed: true, own_weight: 0.25, add_ons: true, add_on_days: 7 }, { own_days: 30, seed: false, own_weight: 1 }, { own_days: 30, seed: false, own_weight: 1, add_ons: true, add_on_days: 0 }]) {
    assert.match(basisWords({ basis }), /Add ons such as extra cheese/, JSON.stringify(basis));
  }
  for (const w of [basisWords(ADD), basisWords({ basis: { own_days: 3 } }), seedOnly, itemNote({ addOn: true }), addOnWords(-3, 'each')]) {
    assert.equal(/[\u2013\u2014]|\btill\b/i.test(w), false, `plain words: ${w}`);
  }
});
