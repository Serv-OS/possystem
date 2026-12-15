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
    // 15 Dec 2026 review: the option's own price (free) is kept and said, never lost.
    assert.deepEqual(plan.optionPrices, [{ name: 'Fries', price: 3.5, optionPrice: 0 }]);
    assert.equal(importNeedsAction(plan), true, 'the venue must set the option price');
    assert.equal(importNameWords(plan), '1 item is on sale and also an option in this menu, so it was added once, as a sub item that is sold alone: Fries. '
      + 'The menu gives it a different price as an option: Fries is 3.50 on its own and 0.00 as an option. When you put it in a modifier group, change the option price to 0.00.');
    assert.match(importNameWords(plan, { money: (v) => `$${Number(v).toFixed(2)}` }), /Fries is \$3\.50 on its own and \$0\.00 as an option\. .*change the option price to \$0\.00\.$/, 'the venue\'s currency');
    assert.doesNotMatch(importNameWords(plan), /twice|more than once/, 'an option and a product of one name is not "twice"');
  }
});

test('the option at the same price, or with no price of its own: nothing to set', () => {
  const same = planImportItems([burger, { ...friesOpt, price: 3.5 }, friesProd], []);
  assert.deepEqual(same.optionPrices, []);
  assert.equal(importNeedsAction(same), false, 'nothing for the venue to do');
  assert.equal(importNameWords(same), '1 item is on sale and also an option in this menu, so it was added once, as a sub item that is sold alone: Fries.');
  const none = planImportItems([burger, { ...friesOpt, price: null }, friesProd], []);
  assert.deepEqual(none.optionPrices, []);
});

test('an option offered in several groups is made once, without a word; two products of one name are "more than once"', () => {
  const opts = [1, 2, 3].map((i) => ({ ...friesOpt, id: `o${i}`, price: 0 }));
  const onlyOptions = planImportItems([burger, ...opts], []);
  assert.deepEqual(made(onlyOptions), ['Classic Burger:product', 'Fries:option']);
  assert.deepEqual(onlyOptions.twice, []);
  assert.equal(importNameWords(onlyOptions), '');
  const withProduct = planImportItems([burger, ...opts, friesProd], []);
  assert.deepEqual(made(withProduct), ['Classic Burger:product', 'Fries:both']);
  assert.deepEqual(withProduct.twice, []);
  const words = importNameWords(withProduct);
  assert.equal(words.split('Fries is').length - 1, 1);
  assert.doesNotMatch(words, /twice|more than once/);
  const products = planImportItems([{ name: 'Tea', kind: 'product' }, { name: 'tea', kind: 'product' }, { name: 'TEA ', kind: 'product' }], []);
  assert.deepEqual(products.twice, ['Tea']);
  assert.equal(importNameWords(products), '1 product was listed more than once in the menu, so it was added once: Tea.');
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
  assert.deepEqual(plan.sizedNotOption, ['Fries'], 'a product with sizes cannot be an option');
  assert.deepEqual(plan.notOption, [], 'so the words never say "tap Sub item" for it');
  assert.deepEqual(plan.twice, ['Tea'], 'named as it was made');
  assert.equal(importNameWords({ twice: ['a', 'b'] }), '2 products were listed more than once in the menu, so each was added once: a, b.');
  assert.equal(importNameWords({}), '');
});

// 15 Dec 2026 review: the words told a venue to tap Sub item on a product with sizes or a combo,
// which hides its sizes or its steps, and dropped a file's sizes without a word.
test('a product with sizes or a combo is never told to become a sub item; sizes are never dropped without words', () => {
  const sizedFile = { name: 'Burger', kind: 'product', variants: [{ name: 'Small', price: 8 }, { name: 'Large', price: 10 }] };
  const fromFile = planImportItems([sizedFile, { name: 'burger', kind: 'option', price: 2 }], []);
  assert.deepEqual(fromFile.sizedNotOption, ['burger']);
  const fileWords = importNameWords(fromFile);
  assert.match(fileWords, /^1 option was not made, because a product with sizes or a combo already has its name: burger\. That product cannot also be an option\. To offer it as an option, add a sub item with a different name on the Items tab, then put it in a modifier group\.$/);
  assert.doesNotMatch(fileWords, /tap Sub item/);
  const existing = [
    { id: 'm-b', name: 'Burger', menuName: 'Burger', type: 'variants' },
    { id: 'm-b-s', name: 'Small', menuName: 'Small', type: 'simple', parentId: 'm-b' },
    { id: 'm-d', name: 'Meal Deal', menuName: 'Meal Deal', type: 'combo' },
    { id: 'm-p', name: 'Pizza', menu_name: 'Pizza', type: 'simple' },
    { id: 'm-p-l', name: 'Large', menu_name: 'Large', type: 'simple', parent_id: 'm-p' },
    { id: 'm-c', name: 'Cola', menuName: 'Cola', type: 'simple' },
  ];
  const here = planImportItems(['Burger', 'Meal Deal', 'Pizza', 'Cola'].map((name) => ({ name, kind: 'option' })), existing);
  assert.deepEqual(here.sizedNotOption, ['Burger', 'Meal Deal', 'Pizza'], 'type variants, a combo, or a product that has sizes under it');
  assert.deepEqual(here.notOption, ['Cola'], 'a plain product keeps the Sub item advice');
  assert.equal(importNeedsAction(here), true);
  // A file product WITH SIZES whose name is an option only sub item here: said, never dropped quietly.
  const sub = [{ id: 'm-f', name: 'Fries', menuName: 'Fries', type: 'subitem', soldAlone: false }];
  const sizesOnSub = planImportItems([{ name: 'Fries', kind: 'product', variants: [{ name: 'Regular', price: 3 }, { name: 'Large', price: 4 }] }], sub);
  assert.deepEqual(sizesOnSub.sizesOnOption, ['Fries']);
  assert.deepEqual(sizesOnSub.optionOnly, []);
  assert.deepEqual(sizesOnSub.steps, []);
  const subWords = importNameWords(sizesOnSub);
  assert.match(subWords, /^1 product has sizes in this menu, but its name is already a sub item here, used only as an option\. A sub item cannot have sizes, so it and its sizes were not added: Fries\. To sell it in sizes, rename the sub item on the Items tab first, then add the product with its sizes\.$/);
  assert.doesNotMatch(subWords, /Also sell standalone/);
  assert.equal(importNeedsAction(sizesOnSub), true);
});

test('words are plain: no dashes, never "till"', () => {
  const all = importNameWords({ merged: ['a', 'b'], twice: ['c'], kept: ['d'], optionOnly: ['e', 'f'], notOption: ['g', 'h'],
    sizesOnOption: ['i', 'j'], sizedNotOption: ['k', 'l'], optionPrices: [{ name: 'a', price: 3, optionPrice: 0 }, { name: 'b', price: 2, optionPrice: 1 }] });
  assert.doesNotMatch(all, /[–—]|\btill\b/i);
  assert.match(all, /2 items are on sale and also options in this menu, so each was added once/);
  assert.match(all, /2 items are already sub items here, used only as options, so they are not on sale and were not added again: e, f\. To sell one/);
  assert.match(all, /2 options were not made, because products already have their names: g, h\./);
  assert.match(all, /2 products have sizes in this menu, but their names are already a sub item here, used only as an option\. A sub item cannot have sizes, so they and their sizes were not added: i, j\. To sell one in sizes/);
  assert.match(all, /2 options were not made, because products with sizes or combos already have their names: k, l\. Those products cannot also be an option\./);
  assert.match(all, /The menu gives 2 of them a different price as an option: a is 3\.00 on its own and 0\.00 as an option; b is 2\.00 on its own and 1\.00 as an option\. When you put them in a modifier group/);
});

test('wiring: the importer runs the plan, makes "both" as a sold alone sub item, and says the words', () => {
  const src = readFileSync(path.join(here, '../backoffice/components/MenuImportModal.jsx'), 'utf8');
  assert.match(src, /const plan = planImportItems\(rows, useStore\.getState\(\)\.menuItems\);/);
  assert.match(src, /for \(const step of plan\.steps\) \{/);
  const both = src.slice(src.indexOf("step.make === 'both'"), src.indexOf('} else {', src.indexOf("step.make === 'both'")));
  assert.match(both, /type: 'subitem',\s+soldAlone: true,/);
  assert.match(both, /visibility: \{ pos:true, kiosk:true, online:true, onlineDelivery:true \},/);
  assert.match(both, /pricing: pricingOf\(it\.price\),/, 'the product\'s price');
  assert.match(src, /const nameWords = importNameWords\(plan, \{ money \}\);/, 'prices in the venue\'s currency');
  assert.equal(src.includes('findNameClash('), false, 'no item by item check of its own');
});
