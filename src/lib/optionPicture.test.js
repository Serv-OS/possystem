// The picture an option shows on the kiosk and in online ordering (14 Dec 2026, menuRules optionPicture).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { optionPicture } from './menuRules.js';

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
  const kiosk = read('src/surfaces/KioskProductModal.jsx');
  assert.match(kiosk, /image: optionPicture\(opt, \{ linked, soldAloneMatch: match, anyMatch \}\),/);
  assert.equal(kiosk.includes('image: opt?.image || match?.image || null'), false, 'the sold alone only picture rule is gone');
  assert.match(kiosk, /description: opt\?\.description \|\| match\?\.description \|\| null,/, 'descriptions keep the sold alone rule');
  const online = read('src/surfaces/online/OnlineItemSheet.jsx');
  assert.match(online, /image: optionPicture\(opt, \{ linked, soldAloneMatch: match \}\)/);
  assert.equal(online.includes('image: opt?.image || match?.image || null'), false);
  for (const src of [kiosk, online]) assert.match(src, /import \{[^}]*\boptionPicture\b[^}]*\} from '[./]+lib\/menuRules(\.js)?';/);
});
