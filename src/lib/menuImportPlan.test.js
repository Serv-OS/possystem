// The AI menu importer under rule 12, one name one item at a site (lib/menuImportPlan.js, 15 Dec 2026).
//
// The review found: a menu that offers "Choose your side: Fries" under Burgers before it sells
// "Fries 3.50" under Sides made Fries an option only sub item, then dropped the product, and the
// words said Fries was already on the menu. Fries was not on sale on the POS, kiosk or online.
// These tests run the plan in both orders, against an empty site and a site that has items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { planImportItems, importNameWords, importNeedsAction } from './menuImportPlan.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const burger = { id: 'd1', name: 'Classic Burger', kind: 'product', categoryId: 'c-burgers', price: 9 };
const friesOpt = { id: 'd2', name: 'Fries', kind: 'option', categoryId: 'c-burgers', price: 0 };
const friesProd = { id: 'd3', name: 'Fries', kind: 'product', categoryId: 'c-sides', price: 3.5 };
const made = (plan) => plan.steps.map((s) => `${s.row.name}:${s.make}`);

test('the option read before the product: Fries is made once, on sale AND an option', () => {
  for (const order of [[burger, friesOpt, friesProd], [burger, friesProd, friesOpt]]) {
    const plan = planImportItems(order, []);
    assert.deepEqual(made(plan), ['Classic Burger:product', 'Fries:both'], 'either order');
    const fries = plan.steps[1];
    assert.equal(fries.row, friesProd, 'the product row gives the category and the price');
    assert.equal(fries.optionRow, friesOpt);
    assert.deepEqual(plan.merged, ['Fries']);
    assert.equal(importNeedsAction(plan), false, 'nothing for the venue to do');
    assert.equal(importNameWords(plan), '1 item is on sale and also an option in this menu, so it was added once, as a sub item that is sold alone: Fries.');
  }
});

test('the site already has Fries only as an option: the product is not made, and the words say how to sell it', () => {
  const existing = [{ id: 'm-f', name: 'Fries', menuName: 'Fries', type: 'subitem', soldAlone: false }];
  const plan = planImportItems([burger, friesProd], existing);
  assert.deepEqual(made(plan), ['Classic Burger:product']);
  assert.deepEqual(plan.optionOnly, ['Fries']);
  assert.deepEqual(plan.kept, [], 'never "already on the menu" for an item that is not on sale');
  assert.equal(importNeedsAction(plan), true);
  const words = importNameWords(plan);
  assert.match(words, /^1 item is already a sub item here, used only as an option, so it is not on sale and was not added again: Fries\. To sell it, open it on the Items tab, switch on Also sell standalone and check its price\.$/);
  assert.doesNotMatch(words, /already on the menu/);
});

test('names already on sale are kept; an option meeting a sub item there is kept; an option meeting a product says how', () => {
  const existing = [
    { id: 'm-1', name: 'Cola', menuName: 'Cola', type: 'simple' },
    { id: 'm-2', name: 'Mayo', menuName: 'Mayo', type: 'subitem', soldAlone: false },
    { id: 'm-3', name: 'Onion rings', menuName: 'Onion rings', type: 'subitem', soldAlone: true },
  ];
  const rows = [
    { name: 'Cola', kind: 'product' }, { name: 'mayo', kind: 'option' }, { name: 'Onion Rings', kind: 'product' },
    { name: 'cola', kind: 'option' }, { name: 'Tea', kind: 'product' },
  ];
  const plan = planImportItems(rows, existing);
  assert.deepEqual(made(plan), ['Tea:product']);
  assert.deepEqual(plan.kept, ['Cola', 'Onion Rings', 'mayo']);
  assert.deepEqual(plan.notOption, ['cola']);
  const words = importNameWords(plan);
  assert.match(words, /3 items were already on the menu, so the ones already there were kept and not added again: Cola, Onion Rings, mayo\./);
  assert.match(words, /1 option was not made, because a product already has its name: cola\. To use that product as an option too, open it, tap Sub item and switch Sold alone on\./);
});

test('sizes, a name twice in the file, and a blank name', () => {
  const sized = { name: 'Fries', kind: 'option', variants: [{ name: 'Small', price: 2 }, { name: 'Large', price: 3 }] };
  const plan = planImportItems([friesOpt, sized, { name: 'Tea', kind: 'product' }, { name: 'tea', kind: 'product' }, { name: ' ', kind: 'product' }], []);
  assert.deepEqual(made(plan), ['Fries:variants', 'Tea:product', ' :product'], 'a row with sizes is a product whatever its kind says; a blank name is left to the store');
  assert.deepEqual(plan.notOption, ['Fries'], 'a product with sizes cannot be an option');
  assert.deepEqual(plan.twice, ['tea']);
  assert.equal(importNameWords({ twice: ['a', 'b'] }), '2 items were in the menu twice, so each was added once: a, b.');
  assert.equal(importNameWords({}), '');
});

test('words are plain: no dashes, never "till"', () => {
  const all = importNameWords({ merged: ['a', 'b'], twice: ['c'], kept: ['d'], optionOnly: ['e', 'f'], notOption: ['g', 'h'] });
  assert.doesNotMatch(all, /[–—]|\btill\b/i);
  assert.match(all, /2 items are on sale and also options in this menu, so each was added once/);
  assert.match(all, /2 items are already sub items here, used only as options, so they are not on sale and were not added again: e, f\. To sell one/);
  assert.match(all, /2 options were not made, because products already have their names: g, h\./);
});

test('wiring: the importer runs the plan, makes "both" as a sold alone sub item, and says the words', () => {
  const src = readFileSync(path.join(here, '../backoffice/components/MenuImportModal.jsx'), 'utf8');
  assert.match(src, /const plan = planImportItems\(rows, useStore\.getState\(\)\.menuItems\);/);
  assert.match(src, /for \(const step of plan\.steps\) \{/);
  const both = src.slice(src.indexOf("step.make === 'both'"), src.indexOf('} else {', src.indexOf("step.make === 'both'")));
  assert.match(both, /type: 'subitem',\s+soldAlone: true,/);
  assert.match(both, /visibility: \{ pos:true, kiosk:true, online:true, onlineDelivery:true \},/);
  assert.match(both, /pricing: pricingOf\(it\.price\),/, 'the product\'s price');
  assert.match(src, /const nameWords = importNameWords\(plan\);/);
  assert.equal(src.includes('findNameClash('), false, 'no item by item check of its own');
});
