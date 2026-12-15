// The picture an option shows on the kiosk and in online ordering (14 Dec 2026, menuRules optionPicture).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { optionPicture, optionLinkedItem, resolveOptionItem, isOptionOnlyItem } from './menuRules.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// H Mall: "Teriyaki" is an option only item (not sold alone) with a picture, linked by id.
const teriyaki = { id: 'm-1795527158444', name: 'Teriyaki', sold_alone: false, image: 'https://img/teriyaki.png' };
const option = { id: 'opt-1', name: 'Teriyaki', price: 0, itemId: 'm-1795527158444' };

test('an option shows the picture of the item it is linked to, sold alone or not', () => {
  assert.equal(optionPicture(option, { linked: teriyaki }), 'https://img/teriyaki.png');
});
test('a picture set on the option itself wins', () => {
  assert.equal(optionPicture({ ...option, image: 'https://img/own.png' }, { linked: teriyaki }), 'https://img/own.png');
});
test('with no link, a sub item of the same name lends its picture, sold alone first', () => {
  const sold = { name: 'Teriyaki', sold_alone: true, image: 'https://img/sold.png' };
  assert.equal(optionPicture({ name: 'Teriyaki' }, { soldAloneMatch: sold, anyMatch: teriyaki }), 'https://img/sold.png');
  assert.equal(optionPicture({ name: 'Teriyaki' }, { anyMatch: teriyaki }), 'https://img/teriyaki.png');
});
test('a linked item with no picture falls through to a same name item that has one', () => {
  assert.equal(optionPicture(option, { linked: { ...teriyaki, image: null }, anyMatch: teriyaki }), 'https://img/teriyaki.png');
});
test('nothing anywhere gives null, never an empty string', () => {
  assert.equal(optionPicture(option, { linked: { id: 'x', image: '  ' } }), null);
  assert.equal(optionPicture(null), null);
  assert.equal(optionPicture({}, {}), null);
});
test('wiring: the kiosk and online ordering both use the one rule', () => {
  // 15 Dec 2026: both hand optionPicture what menuRules resolveOptionItem found (the link first).
  const kiosk = read('src/surfaces/KioskProductModal.jsx');
  assert.match(kiosk, /const r = resolveOptionItem\(opt, optionLookup\);/);
  assert.match(kiosk, /image: optionPicture\(opt, r\),/);
  assert.equal(kiosk.includes('image: opt?.image || match?.image || null'), false, 'the sold alone only picture rule is gone');
  assert.match(kiosk, /description: optionDescription\(opt, r\),/, 'descriptions keep the sold alone rule (optionDescription)');
  const online = read('src/surfaces/online/OnlineItemSheet.jsx');
  assert.match(online, /image: optionPicture\(opt, r\), allergens: optionAllergenList\(opt, r\.item\)/);
  assert.equal(online.includes('image: opt?.image || match?.image || null'), false);
  for (const src of [kiosk, online]) assert.match(src, /import \{[^}]*\boptionPicture\b[^}]*\} from '[./]+lib\/menuRules(\.js)?';/);
});

// 15 Dec 2026, Hot Chick & Twisted Burger: two sub items both called "Hot Chick Miso Mayo", each
// with its own picture. The option is linked to the SECOND one. The Back Office option list and the
// POS option step found the picture by name, so they showed the first one's picture.
const mayoA = { id: 'm-a', type: 'subitem', name: 'Hot Chick Miso Mayo', image: 'https://img/a.png' };
const mayoB = { id: 'm-b', type: 'subitem', name: 'Hot Chick Miso Mayo', image: 'https://img/b.png' };
const mayoOption = { id: 'opt-m', name: 'Hot Chick Miso Mayo', price: 0, itemId: 'm-b' };

test('optionLinkedItem finds the item by its link, never by name', () => {
  assert.equal(optionLinkedItem(mayoOption, [mayoA, mayoB]), mayoB);
  assert.equal(optionLinkedItem({ ...mayoOption, itemId: undefined, item_id: 'm-a' }, [mayoA, mayoB]), mayoA);
  assert.equal(optionLinkedItem({ name: 'Hot Chick Miso Mayo' }, [mayoA, mayoB]), null, 'no link: no linked item');
  assert.equal(optionLinkedItem(mayoOption, null), null);
  assert.equal(optionLinkedItem(null, [mayoA]), null);
});
test('two items with the same name: the option shows the picture of the one it is linked to', () => {
  const byName = [mayoA, mayoB].find((i) => i.name === mayoOption.name);
  assert.equal(byName, mayoA, 'the name finds the first one');
  assert.equal(optionPicture(mayoOption, { linked: optionLinkedItem(mayoOption, [mayoA, mayoB]), anyMatch: byName }), 'https://img/b.png');
});
test('wiring: the Back Office option list and the POS option step use the link first', () => {
  // 15 Dec 2026: both now hand optionPicture what menuRules resolveOptionItem found.
  const bo = read('src/backoffice/sections/MenuManager.jsx');
  assert.match(bo, /const img = optionPicture\(opt, resolveOptionItem\(opt, menuItems \|\| \[\]\)\);/);
  assert.equal(bo.includes('const img = opt.image || itemMatch?.image;'), false, 'the name only picture is gone');
  const pos = read('src/components/InlineItemFlow.jsx');
  // The POS option step reads the store's every row (optionRows), never the POS product list.
  assert.match(pos, /return optionPicture\(opt, resolveOptionItem\(opt, optionRows\)\);/);
  const step = pos.slice(pos.indexOf('const resolveOptImage = (opt) => {'), pos.indexOf('const hasContent ='));
  assert.equal(/resolveOptionItem\(opt, menuItems\)/.test(step), false, 'never the POS product list');
  assert.equal(pos.includes('return match?.image || null;'), false, 'the name only picture is gone');
  for (const src of [bo, pos]) assert.match(src, /import \{[^}]*\bresolveOptionItem\b[^}]*\} from '[./]+lib\/menuRules(\.js)?';/);
});

// 15 Dec 2026 review: the POS hands its option step MENU_ITEMS, the product list, which leaves out
// every sub item that is only an option (POSSurface: .filter(i => !isOptionOnlyItem(i))). The
// picture was looked up there, so the link found nothing and the name found the sold alone one.
test('POS: an option linked to an option only sub item shows THAT item\'s picture, not a sold alone twin', () => {
  const soldA = { ...mayoA, soldAlone: true };
  const onlyB = { ...mayoB, soldAlone: false };
  const teri = { id: 'm-teri', type: 'subitem', name: 'Teriyaki', soldAlone: false, image: 'https://img/teri.png' };
  const storeRows = [soldA, onlyB, teri];
  const posProducts = storeRows.filter((i) => !isOptionOnlyItem(i)); // what POSSurface passes as menuItems
  assert.equal(optionPicture(mayoOption, resolveOptionItem(mayoOption, posProducts)), 'https://img/a.png', 'the product list finds the wrong one');
  assert.equal(optionPicture(mayoOption, resolveOptionItem(mayoOption, storeRows)), 'https://img/b.png', 'the store rows find the linked one');
  const teriOpt = { name: 'Teriyaki', itemId: 'm-teri' };
  assert.equal(optionPicture(teriOpt, resolveOptionItem(teriOpt, posProducts)), null, 'the product list finds nothing');
  assert.equal(optionPicture(teriOpt, resolveOptionItem(teriOpt, storeRows)), 'https://img/teri.png');
});
