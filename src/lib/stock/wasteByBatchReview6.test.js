// src/lib/stock/wasteByBatchReview6.test.js
//
// Waste by batch, review round 6 (15 Dec 2026). A test for every confirmed finding:
//   1. A unit is said by the name the Unit list shows it by, on every button and in the logged words: a UK
//      pint picked at a US site says 'Log 2 pints (UK), 38.43 fl oz', never 'Log 2 pt, 38.43 fl oz' (2 pt
//      reads as 32 fl oz there). The same the other way round: a US fl oz reached through a unit bridge at a
//      UK site says 'fl oz (US)'. (wasteUnits.wasteAmountWords, wasteButtonWords, unitNameAt, wasteQtyParts)
//   2. The logged words say Batches for more than one, as the button does: '2 Batches (384 fl oz) of
//      Tomato sauce, 768 fl oz off stock', never '2 Batch (384 fl oz)'. (wasteUnits.wasteQtyParts)
//   3. End of day with two or more lines: Book names every line not in its base unit, so a line that made
//      today covers (never held) is still on the button the cook presses: 'Book 3 lines: 3 Batches, 360
//      each of Dough ball; ...; and 1 more line'. (wasteUnits.closeDownButtonWords)
// Each runs for a UK site (GBP) and a US one (USD). The rules are pure and take the site's currency, so they
// are the same at a one site company and a many site one; the screens are the same code for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BATCH_TOKEN, wasteUnitChoices, wasteAmountWords, wasteButtonWords, wasteLoggedWords, wasteQtyWords, unitNameAt,
  closeDownButtonWords, closeDownWasteLines, closeDownHold, lineToken, unitItemFromStock, unitItemFromPhone,
} from './wasteUnits.js';
import { closeDownLines, typedBase } from '../manager/kitchen.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const noDash = (w) => assert.doesNotMatch(w, /[–—]|\btill\b/i, w);

// ---------------------------------------------------------------------------------------------------------
// 1. the unit's name on the button is the name the Unit list shows
// ---------------------------------------------------------------------------------------------------------

const US_SAUCE = unitItemFromStock({ id: 'sauce', baseUnit: 'floz_us', kind: 'MADE', packaging: [] }, { sauce: { yieldQty: 384, yieldUnit: 'floz_us' } });

test('1. US site: a UK unit picked from the list says (UK) on the button, the US one keeps its short name', () => {
  const choices = wasteUnitChoices(US_SAUCE, { currency: 'USD' });
  const name = (t) => choices.find((c) => c.token === t)?.name;
  assert.equal(name('floz'), 'fl oz (UK)');
  assert.equal(name('pt'), 'pint (UK)');
  assert.equal(name('gal'), 'gallon (UK)');
  const log2 = (token) => wasteButtonWords({ verb: 'log', qty: 2, token, item: US_SAUCE, choices });
  assert.equal(log2('floz'), 'Log 2 fl oz (UK), 1.92 fl oz', 'never "Log 2 fl oz, 1.92 fl oz"');
  assert.equal(log2('pt'), 'Log 2 pints (UK), 38.43 fl oz', 'never "Log 2 pt, 38.43 fl oz"');
  assert.equal(log2('gal'), 'Log 2 gallons (UK), 307.44 fl oz');
  // the site's own units read as they always did
  assert.equal(log2('pt_us'), 'Log 2 pt, 32 fl oz');
  assert.equal(log2('gal_us'), 'Log 2 gal, 256 fl oz');
  assert.equal(log2('floz_us'), 'Log 2 fl oz', 'the base unit: as before');
  assert.equal(log2(BATCH_TOKEN), 'Log 2 Batches, 768 fl oz');
  // two choices never give the same words for different amounts
  const words = choices.map((c) => wasteAmountWords(2, c.token, US_SAUCE, { choices }).split(',')[0]);
  assert.equal(new Set(words).size, words.length, words.join(' | '));
  // a screen that passes only the currency gets the same words (worked out from the same list)
  for (const c of choices) assert.equal(wasteButtonWords({ verb: 'record', qty: 2, token: c.token, item: US_SAUCE, currency: 'USD' }), wasteButtonWords({ verb: 'record', qty: 2, token: c.token, item: US_SAUCE, choices }));
  assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: 'pt', item: US_SAUCE, currency: 'USD' }), 'Log 1 pint (UK), 19.22 fl oz');
});

test('1. US site, an item kept in UK fl oz: the base unit and the amount off stock say (UK) too, as the list does', () => {
  const item = { baseUnit: 'floz', formats: [], itemConversions: [], batch: null };
  const choices = wasteUnitChoices(item, { currency: 'USD' });
  assert.equal(choices[0].label, 'fl oz (UK)');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: 'floz', item, choices }), 'Log 2 fl oz (UK)', 'never "Log 2 fl oz"');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: 'floz_us', item, choices }), 'Log 2 fl oz, 2.08 fl oz (UK)', 'never "Log 2 fl oz, 2.08 fl oz"');
});

test('1. UK site, a US unit reached through a unit bridge says (US): the same problem the other way round', () => {
  const syrup = { baseUnit: 'g', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'floz_us', toQty: 30, toUnit: 'g' }], batch: null };
  const choices = wasteUnitChoices(syrup, { currency: 'GBP' });
  assert.equal(choices.find((c) => c.token === 'floz_us')?.label, 'fl oz (US), 30 g');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: 'floz_us', item: syrup, choices }), 'Log 2 fl oz (US), 60 g');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: 'floz', item: syrup, choices }), 'Log 2 fl oz, 57.65 g', 'the site\'s own fl oz keeps its short name');
});

test('1. every plain unit, base unit and bridge on every list: 1 of it says the name the list shows', () => {
  const items = [
    US_SAUCE,
    { baseUnit: 'ml', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'pt', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'floz_us', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'g', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 110, toUnit: 'g' }, { fromQty: 1, fromUnit: 'floz_us', toQty: 30, toUnit: 'g' }], batch: null },
    { baseUnit: 'each', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 100, toUnit: 'g' }], batch: null },
  ];
  for (const currency of ['GBP', 'USD']) {
    for (const item of items) {
      const choices = wasteUnitChoices(item, { currency });
      for (const c of choices.filter((x) => x.kind === 'base' || x.kind === 'unit' || x.kind === 'bridge')) {
        const w = wasteButtonWords({ verb: 'log', qty: 1, token: c.token, item, choices });
        assert.ok(w === `Log 1 ${c.name}` || w.startsWith(`Log 1 ${c.name}, `), `${currency} ${item.baseUnit} ${c.token}: "${w}" says "${c.name}"`);
        noDash(w);
      }
    }
  }
  // the name at a site, for the logged words
  assert.equal(unitNameAt('pt', 'US'), 'pint (UK)');
  assert.equal(unitNameAt('pt_us', 'US'), 'pt');
  assert.equal(unitNameAt('pt', 'UK'), 'pt');
  assert.equal(unitNameAt('pt_us', 'UK'), 'pint (US)');
  assert.equal(unitNameAt('cup_us', 'UK'), 'cup', 'no UK cup: the short name is clear');
  assert.equal(unitNameAt('g', 'US'), 'g');
  assert.equal(unitNameAt('Bag', 'US'), 'Bag', 'not a unit code: as it is');
});

test('1. the logged words and the Wastage log say the unit the same way as the button', () => {
  // the row stores the unit code exactly as before ('pt'); only the words change
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'pt', qtyBase: 38.4304 }, 'floz_us', 'Tomato sauce', { currency: 'USD' }), '2 pints (UK) of Tomato sauce, 38.43 fl oz off stock');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'pt', qtyBase: 38.4304 }, 'floz_us', { currency: 'USD' }), '2 pints (UK), 38.43 fl oz off stock');
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'pt_us', qtyBase: 32 }, 'floz_us', 'Tomato sauce', { currency: 'USD' }), '2 pt of Tomato sauce, 32 fl oz off stock');
  // a UK site: its own pint reads as it always did
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'pt', qtyBase: 1136.5225 }, 'ml', 'Milk', { currency: 'GBP' }), '2 pt of Milk, 1.14 l off stock');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'kg', qtyBase: 2000 }, 'g', { currency: 'GBP' }), '2 kg');
  // the screens pass the site's currency
  assert.match(read('src/backoffice/sections/Wastage.jsx'), /const qtyCell = \(w\) => wasteQtyWords\(w, [^\n]*, \{ currency: siteCurrency \}\);/);
  assert.match(read('src/components/PosWasteModal.jsx'), /stockItem\.baseUnit, stockItem\.name, \{ currency: getActiveCurrencyCode\(\) \}\)/);
  assert.match(read('src/surfaces/manager/ManagerStock.jsx'), /wasteItem\.base_unit, wasteItem\.name, \{ currency \}\)/);
  // and their buttons the list they show
  assert.match(read('src/backoffice/sections/Wastage.jsx'), /wasteButtonWords\(\{ [^\n]*choices: choicesOf\(row\.item\) \}\)/);
  assert.match(read('src/components/PosWasteModal.jsx'), /wasteButtonWords\(\{ [^\n]*choices: stockChoices \}\)/);
  assert.match(read('src/surfaces/manager/ManagerStock.jsx'), /wasteButtonWords\(\{ [^\n]*choices: wasteChoices \}\)/);
});

// ---------------------------------------------------------------------------------------------------------
// 2. Batches for more than one, in the logged words as on the button
// ---------------------------------------------------------------------------------------------------------

for (const [currency, base, batch, label, name] of [['USD', 'floz_us', 384, 'Batch (384 fl oz)', 'Tomato sauce'], ['GBP', 'g', 5000, 'Batch (5 kg)', 'Dough']]) {
  test(`2 (${currency}): the logged words say Batches for more than one, the way the button does`, () => {
    const item = { baseUnit: base, kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: batch, yieldUnit: base } };
    for (const qty of [2, 3, 0.5, 1]) {
      const row = { qty, unit: label, qtyBase: qty * batch };
      const logged = wasteLoggedWords(row, base, name, { currency });
      const button = wasteButtonWords({ verb: 'log', qty, token: BATCH_TOKEN, item, currency });
      const head = button.replace(/^Log /, '').split(',')[0];   // '2 Batches', '0.5 Batch'
      assert.ok(logged.startsWith(`${head} (`), `${currency} ${qty}: logged "${logged}" starts as the button "${button}"`);
      assert.ok(wasteQtyWords(row, base, { currency }).startsWith(`${head} (`), 'the Wastage log too');
      noDash(logged);
    }
    assert.equal(wasteLoggedWords({ qty: 2, unit: label, qtyBase: 2 * batch }, base, name, { currency }), currency === 'USD'
      ? '2 Batches (384 fl oz) of Tomato sauce, 768 fl oz off stock'
      : '2 Batches (5 kg) of Dough, 10 kg off stock');
    assert.equal(wasteLoggedWords({ qty: 1, unit: label, qtyBase: batch }, base, name, { currency }), `1 ${label} of ${name}`, 'one batch: as before');
  });
}

// ---------------------------------------------------------------------------------------------------------
// 3. End of day, two or more lines: Book names every line not in its base unit
// ---------------------------------------------------------------------------------------------------------

const SITES = {
  // sauce in the site's own volume unit; mozzarella bought by the pound or the kilo
  USD: { sauceUnit: 'floz_us', sauceBatch: 384, sauceOnHand: 100, sauce30: '30 Batches, 11,520 fl oz', mozzUnit: 'lb', bag: '2 x Bag, 10 lb' },
  GBP: { sauceUnit: 'ml', sauceBatch: 10000, sauceOnHand: 3000, sauce30: '30 Batches, 300 l', mozzUnit: 'kg', bag: '2 x Bag, 10 kg' },
};

for (const [currency, S] of Object.entries(SITES)) {
  const BO = [
    { id: 'dough', name: 'Dough ball', baseUnit: 'each', kind: 'PREP', packaging: [] },
    { id: 'sauce', name: 'Tomato sauce', baseUnit: S.sauceUnit, kind: 'MADE', packaging: [] },
    { id: 'mozz', name: 'Mozzarella', baseUnit: S.mozzUnit, kind: 'PURCHASED', packaging: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }] },
  ];
  const YIELDS = { dough: { yieldQty: 120, yieldUnit: 'each' }, sauce: { yieldQty: S.sauceBatch, yieldUnit: S.sauceUnit } };
  // the review's case: 6 dough balls on hand, 480 made today; '3' typed meaning 3 dough balls
  const ROWS = [
    { inventory_item_id: 'dough', name: 'Dough ball', unit: 'each', on_hand: 6, made_today: 480, delivered_today: 0 },
    { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: S.sauceUnit, on_hand: S.sauceOnHand, made_today: 0, delivered_today: 0 },
    { inventory_item_id: 'mozz', name: 'Mozzarella', unit: S.mozzUnit, on_hand: 12, made_today: 0, delivered_today: 0 },
  ];
  const ITEMS = Object.fromEntries(BO.map((it) => [it.id, unitItemFromStock(it, YIELDS)]));
  const CHOICES = Object.fromEntries(Object.entries(ITEMS).map(([id, it]) => [id, wasteUnitChoices(it, { currency })]));
  // FreshCloseDown: lines, hold and the button, built the way the sheet builds them
  const sheet = (typed, picked = {}, armed = false) => {
    const unitFor = (id) => ({ item: ITEMS[id], token: lineToken(CHOICES[id], picked[id], ITEMS[id].baseUnit) });
    const lines = closeDownWasteLines(ROWS, typed, unitFor);
    const hold = closeDownHold(ROWS, (id) => { const l = lines.find((x) => x.inventoryItemId === id); return l ? { token: l.unitToken, qtyBase: l.qtyBase, qty: l.qty } : null; });
    const words = closeDownButtonWords(lines.map((l) => ({ qty: l.qty, token: l.unitToken, item: ITEMS[l.inventoryItemId], choices: CHOICES[l.inventoryItemId], name: l.name })), armed);
    return { lines, hold, words };
  };

  test(`3 (${currency}): a Batch line that made today covers is never held, so Book names it`, () => {
    const { lines, hold, words } = sheet({ dough: '3', sauce: '30', mozz: '2' });
    assert.deepEqual(lines.map((l) => [l.inventoryItemId, l.unitToken, l.qtyBase]), [['dough', BATCH_TOKEN, 360], ['sauce', BATCH_TOKEN, 30 * S.sauceBatch], ['mozz', S.mozzUnit, 2]]);
    assert.deepEqual(hold.over.map((o) => o.id), ['sauce'], 'the dough line is not held: 360 is under the 480 made today');
    assert.equal(words, `Book 3 lines: 3 Batches, 360 each of Dough ball; ${S.sauce30} of Tomato sauce; and 1 more line`);
    assert.match(words, /3 Batches, 360 each of Dough ball/, 'the 360 dough balls are on the button the cook presses');
    // once held, the press that books says the same
    const held = sheet({ dough: '3', sauce: '30', mozz: '2' }, {}, true).words;
    assert.equal(held, `Book anyway, 3 lines: 3 Batches, 360 each of Dough ball; ${S.sauce30} of Tomato sauce; and 1 more line`);
    noDash(words); noDash(held);
  });

  test(`3 (${currency}): two lines, one in Batch, one in the base unit; a pack; all in the base unit as before`, () => {
    assert.equal(sheet({ dough: '3', mozz: '2' }).words, 'Book 2 lines: 3 Batches, 360 each of Dough ball; and 1 more line');
    assert.equal(sheet({ dough: '3', mozz: '2' }, { mozz: '@bag' }).words, `Book 2 lines: 3 Batches, 360 each of Dough ball; ${S.bag} of Mozzarella`);
    assert.equal(sheet({ mozz: '2', sauce: '4' }, { sauce: S.sauceUnit }).words, 'Book 2 lines as waste', 'every line in its base unit: counted, as before');
    assert.equal(sheet({ mozz: '2', sauce: '4' }, { sauce: S.sauceUnit }, true).words, 'Book anyway: 2 lines');
    assert.equal(sheet({ dough: '3', mozz: '2', sauce: '4' }, { sauce: S.sauceUnit }).words, 'Book 3 lines: 3 Batches, 360 each of Dough ball; and 2 more lines');
    // one line: as before
    assert.equal(sheet({ dough: '3' }).words, 'Book 3 Batches, 360 each of Dough ball');
  });

  test(`3 (${currency}): the phone sheet gives the same words, built the way ManagerCloseDown builds them`, () => {
    const phoneRows = ROWS.map((r) => {
      const it = BO.find((b) => b.id === r.inventory_item_id);
      const y = YIELDS[r.inventory_item_id];
      return { ...r, base_unit: it.baseUnit, kind: it.kind, packs: it.packaging.map((p) => ({ id: p.id, name: p.name, qty: p.qtyInBase, is_count_default: p.isCountDefault })), bridges: [], batch: y ? { yield_qty: y.yieldQty, yield_unit: y.yieldUnit } : null };
    });
    const choicesBy = Object.fromEntries(phoneRows.map((r) => { const item = unitItemFromPhone(r); return [r.inventory_item_id, { item, choices: wasteUnitChoices(item, { currency }) }]; }));
    const unitFor = (id) => { const c = choicesBy[id]; return c ? { item: c.item, token: lineToken(c.choices, null, c.item?.baseUnit) } : null; };
    const typed = { dough: '3', sauce: '30', mozz: '2' };
    const booking = closeDownLines(phoneRows, typed, unitFor);
    const words = closeDownButtonWords(booking.map((l) => {
      const r = phoneRows.find((x) => x.inventory_item_id === l.inventory_item_id);
      const u = unitFor(l.inventory_item_id);
      return { qty: typedBase(typed[l.inventory_item_id]), token: u?.token || r?.unit, item: u?.item || { baseUnit: r?.unit }, choices: choicesBy[l.inventory_item_id]?.choices, name: r?.name };
    }), false);
    assert.equal(words, sheet(typed).words);
  });
}

test('3. both End of day sheets pass each line\'s list to the button, and Back Office lets a long button wrap', () => {
  const bo = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  assert.match(bo, /closeDownButtonWords\(lines\.map\(\(l\) => \(\{ [^\n]*choices: choicesBy\[l\.inventoryItemId\]\?\.choices, name: l\.name \}\)\), confirming\)/);
  assert.match(bo, /disabled=\{busy \|\| !lines\.length\} style=\{\{ whiteSpace: 'normal'/, 'a long Book button wraps, never runs off the sheet');
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /choices: choicesBy\[l\.inventory_item_id\]\?\.choices, name: r\?\.name \};/);
});
