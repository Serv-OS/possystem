// The item behind an option (menuRules rule 11, resolveOptionItem), 15 Dec 2026.
//
// Hot Chick & Twisted Burger: two sub items both called "Hot Chick Miso Mayo", each with its own
// picture. An option linked to the SECOND showed the first one's picture in Back Office and on the
// POS, because those screens found the item by its name. The same name lookup chose the allergens,
// the 86 and the stock count too. Every screen now asks one rule: the link first, the name only
// when the option has no link. Each test below is one screen's rule, with the pair.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveOptionItem, optionItemLookup, optionDescription, optionPicture, itemOptionGroups } from './menuRules.js';
import { optionAllergenList, kioskPickedOptionIds } from './kioskAllergens.js';
import { buildModsArray } from './kioskOptionGroups.js';
import { kioskLineNeed } from './kioskLine.js';
import { buildSiteMenu, lookupModItem } from './reportSiteMenu.js';
import { buildUpMenu } from '../../supabase/functions/_shared/urbanpiper-map.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The pair, in the store's shape. A is first in the list, so a name lookup finds A.
const mayoA = { id: 'm-a', type: 'subitem', name: 'Hot Chick Miso Mayo', menuName: 'Hot Chick Miso Mayo', soldAlone: true,
  image: 'https://img/a.png', description: 'The first mayo', allergens: ['egg'], pricing: { base: 0.5 } };
const mayoB = { id: 'm-b', type: 'subitem', name: 'Hot Chick Miso Mayo', menuName: 'Hot Chick Miso Mayo', soldAlone: true,
  image: 'https://img/b.png', description: 'The second mayo', allergens: ['soya', 'sesame'], pricing: { base: 0.5 } };
const burger = { id: 'p-burger', type: 'modifiable', name: 'Hot Chick Burger', cat: 'c-burgers', pricing: { base: 9 },
  assignedModifierGroups: [{ groupId: 'g-sauce' }] };
const items = [mayoA, mayoB, burger];
const linkedToB = { id: 'o-mayo', name: 'Hot Chick Miso Mayo', price: 0.5, itemId: 'm-b' };
const sauce = { id: 'g-sauce', name: 'Sauce', min: 0, max: 2, options: [linkedToB] };

test('the rule: a linked option finds the item it is linked to, never the first of the name', () => {
  const r = resolveOptionItem(linkedToB, items);
  assert.equal(r.linked, mayoB);
  assert.equal(r.item, mayoB);
  assert.equal(r.id, 'm-b');
  assert.equal(r.soldAloneMatch, null, 'a linked option never looks at the name');
  assert.equal(r.anyMatch, null);
  // A raw row's link (item_id) is a link too.
  assert.equal(resolveOptionItem({ name: 'Hot Chick Miso Mayo', item_id: 'm-b' }, items).item, mayoB);
  // The lookup can be built once and handed in.
  assert.equal(resolveOptionItem(linkedToB, optionItemLookup(items)).item, mayoB);
});

test('the rule: an option with no link still finds a sub item of its name (sold alone first)', () => {
  const plain = { name: 'hot chick miso mayo ' };
  assert.equal(resolveOptionItem(plain, items).item, mayoA, 'no link: the first of the name, as before');
  assert.equal(resolveOptionItem(plain, items).id, 'm-a');
  // Sold alone first, then any sub item: an option only sub item still gives its allergens and 86.
  const onlyOption = { id: 'm-c', type: 'subitem', name: 'Pickles', soldAlone: false, allergens: ['mustard'] };
  const r = resolveOptionItem({ name: 'Pickles' }, [onlyOption]);
  assert.equal(r.soldAloneMatch, null);
  assert.equal(r.anyMatch, onlyOption);
  assert.equal(r.id, 'm-c');
  // A link whose row is not in the list: the name gives the row, the link stays the id (86 and stock).
  const stale = resolveOptionItem({ name: 'Hot Chick Miso Mayo', itemId: 'm-gone' }, items);
  assert.equal(stale.item, mayoA);
  assert.equal(stale.id, 'm-gone');
  assert.deepEqual(resolveOptionItem(null, items).id, null);
  assert.equal(resolveOptionItem({ name: 'Nothing' }, null).item, null);
});

test('pictures (Back Office option list, POS option step, kiosk, online): the second one\'s picture', () => {
  assert.equal(optionPicture(linkedToB, resolveOptionItem(linkedToB, items)), 'https://img/b.png');
  // B with no picture shows none: it never borrows A's by name.
  const bare = { ...mayoB, image: null };
  assert.equal(optionPicture(linkedToB, resolveOptionItem(linkedToB, [mayoA, bare])), null);
  // The option's own picture still wins.
  assert.equal(optionPicture({ ...linkedToB, image: 'https://img/own.png' }, resolveOptionItem(linkedToB, items)), 'https://img/own.png');
});

test('descriptions (kiosk): the linked one when it is a sold alone sub item, never the other of the name', () => {
  assert.equal(optionDescription(linkedToB, resolveOptionItem(linkedToB, items)), 'The second mayo');
  // B only an option: no description, even though A (sold alone) has one.
  const optionOnlyB = { ...mayoB, soldAlone: false };
  assert.equal(optionDescription(linkedToB, resolveOptionItem(linkedToB, [mayoA, optionOnlyB])), null);
  // No link: the sold alone rule as before.
  assert.equal(optionDescription({ name: 'Hot Chick Miso Mayo' }, resolveOptionItem({ name: 'Hot Chick Miso Mayo' }, items)), 'The first mayo');
  assert.equal(optionDescription({ name: 'Pickles' }, resolveOptionItem({ name: 'Pickles' }, [{ id: 'x', type: 'subitem', name: 'Pickles', soldAlone: false, description: 'hidden' }])), null);
  assert.equal(optionDescription({ ...linkedToB, description: 'Own words' }, resolveOptionItem(linkedToB, items)), 'Own words');
});

test('allergens (kiosk, online, QR, catering, booking pre orders): the second one\'s allergens', () => {
  const r = resolveOptionItem(linkedToB, items);
  assert.deepEqual(optionAllergenList(linkedToB, r.item), ['soya', 'sesame']);
  // The kiosk's basket walk asks the screen's resolveOpt: with the shared rule it reads B.
  const resolveOpt = (opt) => ({ allergens: optionAllergenList(opt, resolveOptionItem(opt, items).item) });
  const ids = kioskPickedOptionIds({ groups: [sauce], selections: { 'g-sauce': ['o-mayo'] }, nestedSelections: {}, subGroupsCache: {}, resolveOpt });
  assert.deepEqual(ids, ['soy', 'sesame']);
  assert.ok(!ids.some((id) => /^egg/.test(id)), 'never the other item\'s allergens');
});

test('86 and sold out (POS, bar, MPOS, kiosk, online, required group check): the second one decides', () => {
  const is86 = (opt, list) => { const id = resolveOptionItem(opt, items).id; return !!id && list.includes(id); };
  assert.equal(is86(linkedToB, ['m-a']), false, 'the other item being 86\'d leaves this option on');
  assert.equal(is86(linkedToB, ['m-b']), true, 'its own item 86\'d takes it off');
  // The POS item info lists the option under its own item, so 86 there is the right row.
  const groups = itemOptionGroups(burger, items, [sauce]);
  assert.deepEqual(groups, [{ id: 'g-sauce', name: 'Sauce', options: [{ itemId: 'm-b', name: 'Hot Chick Miso Mayo' }] }]);
});

test('stock counts (kiosk basket): the pick carries its link, a nested pick\'s too', () => {
  const kioskSauce = { ...sauce, options: [{ ...linkedToB, subGroupId: 'g-dip' }] };
  const dip = { id: 'g-dip', name: 'Dip', options: [{ id: 'o-dip', name: 'Hot Chick Miso Mayo', price: 0, item_id: 'm-b' }] };
  const mods = buildModsArray([kioskSauce], { 'g-sauce': ['o-mayo'] }, { 'g-sauce:o-mayo:0': { 'g-dip': ['o-dip'] } }, { 'g-dip': dip });
  assert.deepEqual(mods.map((m) => m.itemId), ['m-b', 'm-b'], 'both picks name B, so no name lookup is ever needed');
  const need = kioskLineNeed({ item: burger, variantItem: null, mods, qty: 2 });
  assert.equal(need['m-b'], 4);
  assert.equal(need['m-a'], undefined);
  // An option with no link is unchanged: no itemId on the pick (the screen matches its name).
  const plain = buildModsArray([{ id: 'g', name: 'G', options: [{ id: 'o', name: 'Ketchup', price: 0 }] }], { g: ['o'] }, {}, {});
  assert.equal('itemId' in plain[0], false);
});

test('reports (Item trend, multi site Product mix): a pick counts against the item it was linked to', () => {
  const site = buildSiteMenu({ id: 'leeds', items });
  assert.equal(lookupModItem({ id: 'o-mayo', name: 'Hot Chick Miso Mayo', itemId: 'm-b' }, site).id, 'm-b');
  assert.equal(lookupModItem({ id: 'o-mayo', name: 'Hot Chick Miso Mayo' }, site).id, 'm-a', 'no link: the name, as before');
  assert.equal(lookupModItem({ id: 'o-mayo', name: 'Hot Chick Miso Mayo', item_id: 'm-b' }, site).id, 'm-b');
});

test('delivery platforms (UrbanPiper menu): a raw option linked by item_id shares the second item\'s ref', () => {
  const rows = [
    { id: 'p-burger', name: 'Hot Chick Burger', cat: 'c1', type: 'modifiable', pricing: { base: 9 }, assigned_modifier_groups: [{ groupId: 'g-sauce' }] },
    { id: 'm-a', name: 'Hot Chick Miso Mayo', type: 'subitem', sold_alone: true, pricing: { base: 0.5 } },
    { id: 'm-b', name: 'Hot Chick Miso Mayo', type: 'subitem', sold_alone: true, pricing: { base: 0.5 } },
  ];
  const group = { id: 'g-sauce', name: 'Sauce', min: 0, max: 1, options: [{ id: 'o-mayo', name: 'Hot Chick Miso Mayo', price: 0.5, item_id: 'm-b' }] };
  const out = buildUpMenu({ categories: [{ id: 'c1', name: 'Burgers' }], items: rows, modifierGroups: [group] }, { platforms: ['deliveroo'] }).payload;
  const opts = out.options.filter((o) => (o.opt_grp_ref_ids || []).includes('g-sauce'));
  assert.equal(opts[0].ref_id, 'm-b');
});

test('wiring: every screen that turns an option into an item asks the one rule', () => {
  const pos = read('src/components/InlineItemFlow.jsx');
  assert.match(pos, /return resolveOptionItem\(opt, menuItems\)\.id;/, 'POS and bar option step: 86 and stock');
  const till = read('src/surfaces/POSSurface.jsx');
  assert.match(till, /const optItemId = resolveOptionItem\(opt, rawItems \|\| \[\]\)\.id;/, 'POS: a required group with every option 86\'d, read from the store\'s every row');
  assert.equal(till.includes('resolveOptionItem(opt, MENU_ITEMS'), false, 'never the product list, which has no option only sub items');
  assert.equal(till.includes("(i.menuName || i.name || '').toLowerCase() === name)?.id"), false);
  const kiosk = read('src/surfaces/KioskProductModal.jsx');
  assert.match(kiosk, /const resolveOptItemId = \(opt\) => resolveOptionItem\(opt, optionLookup\)\.id;/);
  assert.match(kiosk, /const id = resolveOptionItem\(\{ name: m\.label \}, optionLookup\)\.id;/, 'kiosk: an unlinked pick at checkout');
  const online = read('src/surfaces/online/OnlineItemSheet.jsx');
  assert.match(online, /optionAllergenList\(o, resolveOptionItem\(o, optionLookup\)\.item\)/);
  const mpos = read('src/surfaces/mpos/MItemDetail.jsx');
  assert.match(mpos, /const resolveOptItemId = \(opt\) => resolveOptionItem\(opt, optionLookup\)\.id;/);
  const bo = read('src/backoffice/sections/MenuManager.jsx');
  assert.match(bo, /optionPicture\(opt, resolveOptionItem\(opt, menuItems \|\| \[\]\)\)/);
  // The store's rename cascade: an unlinked option follows the item its name finds.
  const store = read('src/store/index.js');
  assert.match(store, /const nameFindsOther = byOldName && \(\(\) => \{ const r = resolveOptionItem\(o, s\.menuItems\)\.item; return !!r && r\.id !== id; \}\)\(\);/);
  assert.match(store, /\|\| \(byOldName && !nameFindsOther\);/);
  // No screen keeps a name map of its own any more.
  for (const [rel, src] of [['kiosk', kiosk], ['online', online], ['mpos', mpos]]) {
    assert.equal(src.includes('subitemNameIndex('), false, `${rel} builds no name map of its own`);
  }
});

// 15 Dec 2026 review: the POS's required group check read MENU_ITEMS, which has no option only sub
// items. An option with no link whose sub item was 86'd counted as still on sale, so the product
// could be tapped and every choice was grey. It now reads the store's rows, as the option step does.
test('POS required group: an unlinked option whose option only sub item is 86\'d counts as 86\'d', () => {
  const pickles = { id: 'm-p', type: 'subitem', name: 'Pickles', soldAlone: false };
  const onions = { id: 'm-o', type: 'subitem', name: 'Onions', soldAlone: false };
  const rawItems = [burger, pickles, onions];
  const eightySixIds = ['m-p', 'm-o'];
  const opts = [{ name: 'Pickles' }, { name: 'Onions' }];
  const onSale = (list) => opts.filter((o) => { const id = resolveOptionItem(o, list).id; return !id || !eightySixIds.includes(id); });
  assert.equal(onSale(rawItems.filter((i) => !(i.type === 'subitem' && !i.soldAlone))).length, 2, 'the product list misses them');
  assert.equal(onSale(rawItems).length, 0, 'the store rows see both 86\'d');
});

// 15 Dec 2026 review: the name lookup keyed every alias at once (kitchen and receipt names too),
// first row winning, sold alone first. "Extra Cheese" with the kitchen name "Cheese" beat the sub
// item called "Cheese". The POS used to match the button name only; now every screen asks the
// button name first, and the other names only when no button shows that name.
test('an unlinked option finds the sub item whose button shows its name before a kitchen or receipt name', () => {
  const extra = { id: 'm-extra', type: 'subitem', name: 'Extra Cheese', menuName: 'Extra Cheese', kitchenName: 'Cheese', soldAlone: false, image: 'https://img/extra.png' };
  const cheese = { id: 'm-cheese', type: 'subitem', name: 'Cheese', menuName: 'Cheese', soldAlone: false, image: 'https://img/cheese.png' };
  for (const list of [[extra, cheese], [cheese, extra]]) {
    const r = resolveOptionItem({ name: 'Cheese' }, list);
    assert.equal(r.id, 'm-cheese', 'row order does not matter');
    assert.equal(optionPicture({ name: 'Cheese' }, r), 'https://img/cheese.png');
  }
  // A sold alone item's receipt name never beats an option only item's own button name.
  const mayo = { id: 'm-a', type: 'subitem', name: 'Mayo', soldAlone: false };
  const garlic = { id: 'm-b', type: 'subitem', name: 'Garlic Mayo', receiptName: 'Mayo', soldAlone: true };
  assert.equal(resolveOptionItem({ name: 'Mayo' }, [mayo, garlic]).id, 'm-a');
  // Among button names a sold alone one still comes first, as before.
  const mayoSold = { ...mayo, id: 'm-c', soldAlone: true };
  assert.equal(resolveOptionItem({ name: 'Mayo' }, [mayo, mayoSold]).id, 'm-c');
  // With no button name to match, the other names still find an item (older options).
  assert.equal(resolveOptionItem({ name: 'Cheese' }, [extra]).id, 'm-extra');
  assert.equal(resolveOptionItem({ name: 'Cheese' }, [extra]).soldAloneMatch, null, 'not sold alone: no sold alone match');
});
