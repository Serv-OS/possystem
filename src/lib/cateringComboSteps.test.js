// 5.12.171 (Peter, 30 Nov 2026: "why are the beverages not showing up on the favorites package"):
// the 4 catering drinks are off Online and on Catering (5.12.169), but a package's step on the
// catering page asked Online, so the step said "Nothing here can be picked right now".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { optionHiddenOn } from './soldAs.js';

const drink = { id: 'm-punch', name: "64 Oz Tractor Beverage Farmer's Punch", type: 'simple', sold_alone: true,
  visibility: { pos: true, kiosk: true, online: false, onlineDelivery: true, notShownOn: ['online'] } };

test('a drink off Online but on Catering can be picked in a package step on the catering page', () => {
  assert.equal(optionHiddenOn(drink, 'online'), true);
  assert.equal(optionHiddenOn(drink, 'catering'), false);
});

test('the catering page tells the package sheet it is the catering page', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../surfaces/catering/CateringSurface.jsx'), /<OnlineComboSheet key=\{comboEdit \|\| openItem\.id\} item=\{openItem\} theme=\{theme\} rows=\{items\} priceFor=\{priceFor\} screen="catering"/);
  assert.match(read('../surfaces/online/OnlineComboSheet.jsx'), /groupsShownOn\(data, rows, screen, fulfilment\)/);
});
