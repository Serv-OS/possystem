// One name, one item at a site (lib/menuRules.js rule 12, 15 Dec 2026).
//
// Hot Chick & Twisted Burger had two sub items both called "Hot Chick Miso Mayo". The v5.5.797 rule
// only kept PRODUCT names apart, so two sub items (or a sub item and a product) could share one.
// Products and sub items now share one name space at a site; sizes, spacers and archived items are
// left out. These tests prove the rule and that every Back Office path uses it (one site). The
// Multi site menu paths are proved in msm/msmNameRule.test.js (many sites).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findNameClash, inNameRule, nameToCheckForEdit, nameTakenWords, unarchiveNameWords, itemDisplayName, importKeptWords } from './menuRules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, rel), 'utf8');

// Store shape (Back Office) and raw rows (snake_case), both.
const sauceA = { id: 'sub-mayo-1', name: 'Hot Chick Miso Mayo', menuName: 'Hot Chick Miso Mayo', type: 'subitem', soldAlone: false };
const burger = { id: 'p-burger', name: 'Hot Chick', menuName: 'Hot Chick', type: 'modifiable' };
const small = { id: 's-small', name: 'Small', menuName: 'Small', type: 'simple', parentId: 'p-burger' };
const spacer = { id: 'sp-1', name: 'Spacer', menuName: '', type: 'spacer' };
const oldOne = { id: 'old-1', name: 'Old sauce', menuName: 'Old sauce', type: 'subitem', archived: true };
const rawRow = { id: 'raw-1', name: 'Fries', menu_name: 'Skin on fries', type: 'simple', parent_id: null, archived: false };
const items = [sauceA, burger, small, spacer, oldOne, rawRow];

test('a sub item name is taken: products and sub items share one name space', () => {
  assert.equal(findNameClash(items, 'hot chick miso mayo ')?.id, 'sub-mayo-1', 'a second sub item of the name is refused');
  assert.equal(findNameClash(items, 'HOT CHICK')?.id, 'p-burger', 'a sub item may not take a product name either');
  assert.equal(findNameClash(items, 'Skin on fries')?.id, 'raw-1', 'raw rows: the POS button name (menu_name) counts');
  assert.equal(findNameClash(items, 'Hot Chick Miso Mayo', { excludeId: 'sub-mayo-1' }), null, 'never clashes with itself');
});

test('sizes, spacers and archived items are left out, and a blank name is never a clash', () => {
  assert.equal(findNameClash(items, 'Small'), null, 'sizes repeat across products');
  assert.equal(findNameClash(items, 'Spacer'), null);
  assert.equal(findNameClash(items, 'Old sauce'), null, 'an archived item frees its name');
  assert.equal(findNameClash(items, '   '), null);
  assert.equal(inNameRule(small), false);
  assert.equal(inNameRule({ ...rawRow, parent_id: 'x' }), false, 'raw size');
  assert.equal(inNameRule(sauceA), true);
  assert.equal(itemDisplayName(rawRow), 'Skin on fries');
});

test('an edit is checked only when the name changes or the item comes into the rule', () => {
  assert.equal(nameToCheckForEdit(sauceA, { menuName: 'Hot Chick' }), 'Hot Chick', 'a rename');
  assert.equal(nameToCheckForEdit(sauceA, { menuName: 'HOT CHICK MISO MAYO' }), null, 'a new case only is no new name');
  assert.equal(nameToCheckForEdit(sauceA, { price: 0.5 }), null, 'an item that already shares its name stays editable');
  assert.equal(nameToCheckForEdit(sauceA, { type: 'simple' }), null, 'sub item to product keeps its name: no check');
  assert.equal(nameToCheckForEdit(oldOne, { archived: false }), 'Old sauce', 'brought back');
  assert.equal(nameToCheckForEdit(small, { parentId: null }), 'Small', 'a size made a product');
  assert.equal(nameToCheckForEdit({ ...spacer, menuName: 'Dips' }, { type: 'simple' }), 'Dips', 'a spacer made an item');
  assert.equal(nameToCheckForEdit(sauceA, { archived: true }), null, 'archiving is never refused');
  assert.equal(nameToCheckForEdit(rawRow, { menu_name: 'Fries' }), 'Fries', 'raw rows too');
});

test('the words are plain and name the item that has the name', () => {
  const sold = { ...sauceA, soldAlone: true };
  const w = nameTakenWords('hot chick miso mayo', sold);
  assert.equal(w, '"Hot Chick Miso Mayo" is already the name of a sub item at this site. Two items cannot share a name, so choose a different one.');
  assert.match(nameTakenWords('Hot Chick', burger), /a product at this site/);
  assert.doesNotMatch(w + nameTakenWords('x', null), /[–—]|\btill\b/i, 'no dashes, never "till"');
});

// 15 Dec 2026 review: "choose a different one" alone sent a venue that already had Fries as an
// option only sub item to make "Fries 2" as a separate product. The words now name the Sold alone
// switch first, and a new name second.
test('a name held by a sub item that is only an option: the words say how to sell THAT one', () => {
  const w = nameTakenWords('Hot Chick Miso Mayo', sauceA);
  assert.equal(w, '"Hot Chick Miso Mayo" is already a sub item at this site, used only as an option. Two items cannot share a name. To sell it on its own, open it and switch Sold alone on. Or choose a different name.');
  assert.match(nameTakenWords('Fries', { name: 'Fries', type: 'subitem', sold_alone: false }), /switch Sold alone on/, 'raw rows too');
  assert.doesNotMatch(w, /[–—]|\btill\b/i);
});

test('Unarchive has its own words: nothing is being named there', () => {
  const w = unarchiveNameWords('Fries', burger);
  assert.equal(w, '"Hot Chick" is already the name of a live product at this site, so this one stays archived. Two items cannot share a name. Rename one of them, then unarchive it.');
  assert.doesNotMatch(w, /choose a different one/);
  assert.match(unarchiveNameWords('x', sauceA), /a live sub item at this site/);
});

test('"New item 2" auto naming still works when a SUB ITEM is called "New item"', () => {
  const list = [{ id: 'a', name: 'New item', menuName: 'New item', type: 'subitem' }, { id: 'b', name: 'New item 2', type: 'simple' }];
  let n = 'New item', i = 2;
  while (findNameClash(list, n)) n = `New item ${i++}`;
  assert.equal(n, 'New item 3');
  const mm = read('../backoffice/sections/MenuManager.jsx');
  assert.equal((mm.match(/while \(findDuplicateProductName\(menuItems, n\)\) n=`New item \$\{i\+\+\}`/g) || []).length, 2, 'both + Item buttons pick a free name');
});

test('the store: one rule for adds and edits, sub items included, an edit refusal said in words', () => {
  const store = read('../store/index.js');
  assert.match(store, /export const findDuplicateProductName = \(items, name, excludeId = null\) => findNameClash\(items, name, \{ excludeId \}\);/);
  const add = store.slice(store.indexOf('addMenuItem: item => {'), store.indexOf('getItemPrice:'));
  assert.match(add, /if \(inNameRule\(item\)\) \{/, 'a sub item is checked on add');
  assert.doesNotMatch(add, /\['subitem','spacer'\]\.includes/, 'sub items are no longer exempt');
  const upd = store.slice(store.indexOf('updateMenuItem: (id, patch, opts = {}) => {'), store.indexOf('addMenuItem: item => {'));
  assert.match(upd, /const nextDisplay = cur \? nameToCheckForEdit\(cur, patch\) : null;/);
  assert.match(upd, /blocked = nameTakenWords\(nextDisplay, dup\);/);
  assert.match(upd, /if \(!opts\.quiet\) useStore\.getState\(\)\.showToast\?\.\(blocked, 'error', MENU_TOAST_MS\);/, 'never only in the console, and long enough to read');
  assert.match(upd, /return Promise\.resolve\(\{ ok: false, outcome: 'blocked', words: blocked \}\);/);
});

test('Back Office Menu: the name box, clone, + Item and Unarchive all use the rule and say it', () => {
  const mm = read('../backoffice/sections/MenuManager.jsx');
  assert.match(mm, /const nameGuarded = !item\.parentId && \(item\.type \|\| 'simple'\) !== 'spacer';/, 'sub items are guarded in the name box');
  assert.match(mm, /\{nameTakenWords\(nameDraft, nameDup\)\}/);
  assert.match(mm, /window\.alert\(nameTakenWords\(name, dup\)\);/, 'clone');
  assert.equal((mm.match(/if \(!created\) \{ window\.alert\(nameTakenWords\(freshName,/g) || []).length, 2, '+ Item, both tabs');
  const unarchive = mm.slice(mm.indexOf("const clash = inNameRule({ ...item, archived:false })"), mm.indexOf("restored`, 'success')"));
  assert.match(unarchive, /if \(clash\) \{ showToast\(unarchiveNameWords\(item\.menuName \|\| item\.name, clash\), 'error', 9000\); return; \}/,
    'a refused restore never says "restored", and stays up long enough to read');
  // The store's own refusal (its list may be newer than the screen's) never gets "restored" on top.
  assert.match(mm, /if \(r && r\.outcome === 'blocked'\) return;\s+showToast\(`\$\{item\.menuName\|\|item\.name\} restored`, 'success'\);/);
});

test('the importer keeps an item whose name is already on the menu, and says so', () => {
  // The importer itself is proved in menuImportPlan.test.js (products before options, both orders).
  const src = read('../backoffice/components/MenuImportModal.jsx');
  assert.match(src, /const plan = planImportItems\(rows, useStore\.getState\(\)\.menuItems\);/);
  assert.match(src, /Imported \$\{draft\.categories\.length\} categories and \$\{made\} items\./, 'the count is what was made');
  const words = importKeptWords;
  assert.equal(words([]), '');
  assert.equal(words(['Hot Chick Miso Mayo']), '1 item was already on the menu, so the one already there was kept and not added again: Hot Chick Miso Mayo.');
  assert.equal(words(['Fries', 'Cola']), '2 items were already on the menu, so the ones already there were kept and not added again: Fries, Cola.');
  assert.match(words(['a', 'b', 'c', 'd', 'e', 'f', 'g']), /^7 items were already on the menu, so the ones already there were kept and not added again: a, b, c, d, e and 2 more\.$/);
});

test('the AI assistant says a refused add in plain words', () => {
  const ai = read('aiTools.js');
  assert.match(ai, /const clash = findNameClash\(list, payload\.name\);\s+if \(clash\) return \{ ok: false, error: nameTakenWords\(payload\.name, clash\) \};/, 'the same words as Back Office Menu');
  assert.match(ai, /if \(!created\) return \{ ok: false, error: `"\$\{payload\.name\}" is already the name of an item at this site\. Two items cannot share a name, so choose a different one\.` \};/);
});

test('the menu visualiser picks a free name too', () => {
  const mv = read('../backoffice/sections/MenuVisualizer.jsx');
  assert.match(mv, /while \(findNameClash\(list, fresh\)\) fresh = `New item \$\{n\+\+\}`;/);
});
