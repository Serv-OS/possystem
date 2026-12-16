// src/lib/stock/wasteByBatchReview4.test.js
//
// Waste by batch, review round 4 (14 Dec 2026). One test per confirmed finding, so each would be
// caught again:
//   1. Back Office Wastage, the POS Stock item path and the phone waste sheet started the Unit where
//      people have always typed waste (the base unit; the phone: its count pack). Peter's decision of
//      15 Dec 2026 changed it for items made in house only: they open on Batch, and every main button
//      says what comes off stock. These tests now pin that; a bought item still opens as it always did.
//   2. The logged message and the Wastage log say the amount once for 1 Batch or 1 pack.
//   3. End of day says the figures beside a box on the base unit in the base unit itself ('2,500 g'
//      beside a g box, never '2.5 kg'), on Back Office and the phone.
//   4. A press inside the 1.5 second gap after a hold says why nothing was booked, on all five screens.
//   5. End of day tells 'the stock items did not load' (no Batch, no packs) apart from 'the batch sizes
//      did not load' (no Batch).
// Every case is the same at a one site company and a many site one, UK and US: the rules are pure and
// take the site's currency, and the screens are the same for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BATCH_TOKEN, CONFIRM_GAP_MS, wasteUnitChoices, lineToken, startToken, wasteButtonWords, phoneCountToken, wasteQtyBase, wasteUnitLabel, amountInUnit,
  spokenUnit, wasteLoggedWords, wasteQtyWords, closeDownWasteLines, holdStep, holdWaitWords, unitItemFromPhone, unitItemFromStock,
} from './wasteUnits.js';
import { closeDownLines } from '../manager/kitchen.js';
import { toBaseQty } from '../manager/stockPhone.js';
import { unmarkWords } from '../unmarkWords.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const between = (src, from, to) => { const a = src.indexOf(from); const b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} ... ${to}`); return src.slice(a, b); };
const noDash = (w) => assert.doesNotMatch(w, /[–—]|\btill\b/i, w);

// the items of the finding (one site or many, UK or US: the same rules)
const DOUGH = { baseUnit: 'each', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 24, yieldUnit: 'each' } };
const MOZZ = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }], itemConversions: [], batch: null };
const FLOUR = { baseUnit: 'kg', kind: 'PURCHASED', formats: [{ id: 'sack', name: 'Sack', qtyInBase: 16, isCountDefault: true }], itemConversions: [], batch: null };
const SAUCE = { baseUnit: 'floz_us', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 384, yieldUnit: 'floz_us' } };
const COKE = { baseUnit: 'each', kind: 'PURCHASED', formats: [{ id: 'case', name: 'Case', qtyInBase: 24, isPurchaseDefault: true }], itemConversions: [], batch: null };
const CHEESE = { baseUnit: 'g', kind: 'PURCHASED', formats: [{ id: 'block', name: 'Block', qtyInBase: 2500 }], itemConversions: [], batch: null };

// ── 1. where every waste screen opens an item ───────────────────────────────────────────────────────
// Round 4 opened every item where people always typed (the base unit; the phone: its count pack).
// Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"): an item made
// in house opens on Batch on all five screens; a bought item opens where it always did. What makes Batch
// first safe: the main button says what comes off stock (wasteButtonWords), and the over on hand hold.
for (const currency of ['GBP', 'USD']) {
  test(`1. (${currency}) Wastage, End of day and the POS open a made item on Batch, a bought item on its base unit`, () => {
    // [item, what 1 typed books, the button words for 1]
    const cases = [
      ['Dough ball', DOUGH, BATCH_TOKEN, 24, 'Log 1 Batch, 24 each'],
      ['Tomato sauce', SAUCE, BATCH_TOKEN, 384, 'Log 1 Batch, 384 fl oz'],
      ['Mozzarella', MOZZ, 'lb', 1, 'Log 1 lb'],
      ['Flour', FLOUR, 'kg', 1, 'Log 1 kg'],
      ['Coke', COKE, 'each', 1, 'Log 1 each'],          // the POS prefills 1: one tap is 1 each, never a whole case
      ['Cheese', CHEESE, 'g', 1, 'Log 1 g'],
    ];
    for (const [name, item, opens, books, words] of cases) {
      const choices = wasteUnitChoices(item, { currency });
      // the screens' rule: nothing picked yet is where the item opens
      const start = lineToken(choices, null, item.baseUnit);
      assert.equal(start, opens, `${name}: opens on ${opens}`);
      assert.equal(startToken(choices, item.baseUnit), opens, `${name}: startToken says the same`);
      assert.equal(wasteQtyBase(1, start, item), books, `${name}: '1' books ${books} ${item.baseUnit}`);
      assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: start, item }), words, `${name}: the button says what comes off stock`);
      // the base unit picked from the list books exactly what it always did
      assert.equal(wasteQtyBase(5, lineToken(choices, item.baseUnit, item.baseUnit), item), 5, `${name}: 5 in the base unit is 5`);
    }
    // the worked example: Batch (384 fl oz) is first and opens; 1 takes 384 fl oz, 0.5 takes 192
    const sauce = wasteUnitChoices(SAUCE, { currency });
    assert.equal(sauce[0].label, 'Batch (384 fl oz)');
    assert.equal(wasteQtyBase(1, lineToken(sauce, null, 'floz_us'), SAUCE), 384);
    assert.equal(wasteQtyBase(0.5, lineToken(sauce, BATCH_TOKEN, 'floz_us'), SAUCE), 192);
    assert.equal(wasteUnitChoices(MOZZ, { currency })[0].label, 'Bag (5 lb)', 'a bought item\'s pack is still first in the list, one tap away');
  });
}

test('1. the phone waste sheet opens a made item on Batch, a bought item on its count pack (else the base unit)', () => {
  const rows = [
    // a made item with a count pack: Batch (round 4 opened it on Tub)
    { base_unit: 'floz_us', kind: 'MADE', on_hand: 900, count_pack: { name: 'Tub', qty: 64 }, packs: [{ id: 'tub', name: 'Tub', qty: 64, is_count_default: true }], batch: { yield_qty: 384, yield_unit: 'floz_us' } },
    // a made item with no pack: Batch (round 4 opened it on the base unit)
    { base_unit: 'floz_us', kind: 'MADE', on_hand: 900, count_pack: null, packs: [], batch: { yield_qty: 384, yield_unit: 'floz_us' } },
    // a bought item: the count pack, as before
    { base_unit: 'lb', kind: 'PURCHASED', on_hand: 50, count_pack: { name: 'Bag', qty: 5 }, packs: [{ id: 'case', name: 'Case', qty: 30, is_purchase_default: true }, { id: 'bag', name: 'Bag', qty: 5, is_count_default: true }], batch: null },
    // no count default: live counted in the first pack read, and so does the start
    { base_unit: 'ml', kind: 'PURCHASED', on_hand: 9000, count_pack: { name: 'Bottle', qty: 2000 }, packs: [{ id: 'b1', name: 'Bottle', qty: 2000 }, { id: 'c1', name: 'Case (6 x 2 l)', qty: 12000, is_purchase_default: true }], batch: null },
    // a server before waste by batch: count_pack only
    { base_unit: 'ml', count_pack: { name: 'Case', qty: 6000 } },
  ];
  const starts = [];
  for (const currency of ['GBP', 'USD']) {
    for (const row of rows) {
      const u = unitItemFromPhone(row);
      const token = lineToken(wasteUnitChoices(u, { currency }), null, u.baseUnit, phoneCountToken(row));
      if (currency === 'USD') starts.push(token);
      for (const typed of ['1', '2', '0.5', '3.25']) {
        const booked = Math.round(wasteQtyBase(typed, token, u) * 10000) / 10000;
        // a bought item books exactly what the phone booked before waste by batch (inPacks: true)
        if (token !== BATCH_TOKEN) assert.equal(booked, toBaseQty(typed, row, true), `${currency} ${row.base_unit} '${typed}'`);
        else assert.equal(booked, Math.round(Number(typed) * 384 * 10000) / 10000, `${currency}: '${typed}' Batch`);
      }
    }
  }
  assert.deepEqual(starts, [BATCH_TOKEN, BATCH_TOKEN, '@bag', '@b1', '@count']);
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: '@bag', item: unitItemFromPhone(rows[2]) }), 'Log 2 x Bag, 10 lb');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: BATCH_TOKEN, item: unitItemFromPhone(rows[0]) }), 'Log 1 Batch, 384 fl oz');
  // a count pack the list does not hold (renamed since): Batch for a made item, the base unit for a bought one
  const odd = { base_unit: 'floz_us', kind: 'MADE', count_pack: { name: 'Pail', qty: 99 }, packs: [{ id: 'tub', name: 'Tub', qty: 64 }], batch: { yield_qty: 384, yield_unit: 'floz_us' } };
  assert.equal(phoneCountToken(odd), null);
  assert.equal(lineToken(wasteUnitChoices(unitItemFromPhone(odd), { currency: 'USD' }), null, 'floz_us', phoneCountToken(odd)), BATCH_TOKEN);
  const oddBought = { base_unit: 'lb', kind: 'PURCHASED', count_pack: { name: 'Sack', qty: 50 }, packs: [{ id: 'bag', name: 'Bag', qty: 5 }], batch: null };
  assert.equal(lineToken(wasteUnitChoices(unitItemFromPhone(oddBought), { currency: 'USD' }), null, 'lb', phoneCountToken(oddBought)), 'lb');
  assert.equal(phoneCountToken(null), null);
  assert.equal(phoneCountToken({ count_pack: { name: 'Bag', qty: 0 } }), null);
  // a Unit the person picked wins over the start: the Tub, the base unit
  const made = unitItemFromPhone(rows[0]);
  assert.equal(lineToken(wasteUnitChoices(made, { currency: 'USD' }), '@tub', 'floz_us', phoneCountToken(rows[0])), '@tub');
  assert.equal(lineToken(wasteUnitChoices(made, { currency: 'USD' }), 'floz_us', 'floz_us', phoneCountToken(rows[0])), 'floz_us');
});

test('1. the screens: Wastage, the POS and the phone open where startToken says, never on the best choice', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /const pick = \(it\) => \{ setRow\(r => \(\{ \.\.\.r, item: it, qty: '', unit: startToken\(choicesOf\(it\), it\.baseUnit\) \|\| it\.baseUnit \}\)\);/);
  assert.match(bo, /const unitNow = row\.item \? lineToken\(choices, row\.unit, row\.item\.baseUnit\) : row\.unit;/);
  const pos = read('src/components/PosWasteModal.jsx');
  assert.match(pos, /const stockToken = lineToken\(stockChoices, stockUnit, stockItem\?\.unitItem\?\.baseUnit\);/);
  assert.match(pos, /const pickStock = \(i\) => \{ setStockItem\(i\); setStockQ\(''\); setStockQty\('1'\); setStockUnit\(null\);/, 'a new pick opens where startToken says again');
  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(phone, /const wasteToken = lineToken\(wasteChoices, waste\.unit, wasteUnit\?\.baseUnit, phoneCountToken\(wasteItem\)\);/);
  for (const f of ['src/backoffice/sections/Wastage.jsx', 'src/components/PosWasteModal.jsx', 'src/surfaces/manager/ManagerStock.jsx', 'src/backoffice/sections/stock/FreshCloseDown.jsx', 'src/surfaces/manager/ManagerCloseDown.jsx']) {
    assert.doesNotMatch(read(f), /bestWasteToken/, `${f}: never opens a bought item on a pack`);
  }
  // Back Office reads the same items the same way (data.js shape): a bought item opens on its base unit
  const bought = unitItemFromStock({ id: 'm', baseUnit: 'lb', kind: 'PURCHASED', packaging: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }] });
  assert.equal(lineToken(wasteUnitChoices(bought, { currency: 'USD' }), null, bought.baseUnit), 'lb');
  // a made item opens on Batch once its batch size is read; with it not read, on the base unit
  const madeIt = { id: 'p', baseUnit: 'floz_us', kind: 'MADE', packaging: [] };
  assert.equal(lineToken(wasteUnitChoices(unitItemFromStock(madeIt, { p: { yieldQty: 384, yieldUnit: 'floz_us' } }), { currency: 'USD' }), null, 'floz_us'), BATCH_TOKEN);
  assert.equal(lineToken(wasteUnitChoices(unitItemFromStock(madeIt, {}), { currency: 'USD' }), null, 'floz_us'), 'floz_us');
});

// ── 2. the amount once ──────────────────────────────────────────────────────────────────────────────
test('2. the logged message and the Wastage log say the amount once for 1 Batch or 1 pack', () => {
  // the unit words as logWaste stores them (wasteUnitLabel)
  const sauce = { ...SAUCE, formats: [{ id: 'tub', name: 'Tub', qtyInBase: 64 }] };
  const batchWords = wasteUnitLabel(BATCH_TOKEN, sauce);
  const tubWords = wasteUnitLabel('@tub', sauce);
  assert.equal(batchWords, 'Batch (384 fl oz)');
  assert.equal(tubWords, 'Tub (64 fl oz)');
  const mozzOz = { baseUnit: 'oz', kind: 'PURCHASED', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 80 }] };
  const bagWords = wasteUnitLabel('@bag', mozzOz);
  const doughUk = { baseUnit: 'g', kind: 'MADE', formats: [], batch: { yieldQty: 5000, yieldUnit: 'g' } };
  const doughWords = wasteUnitLabel(BATCH_TOKEN, doughUk);
  const caseWords = wasteUnitLabel('@c', { baseUnit: 'ml', formats: [{ id: 'c', name: 'Case (6 x 2 l)', qtyInBase: 12000 }] });
  assert.equal(caseWords, 'Case (6 x 2 l), 12 l');

  // the POS toast and the phone message
  assert.equal(wasteLoggedWords({ qty: 1, unit: batchWords, qtyBase: 384 }, 'floz_us', 'Tomato sauce'), '1 Batch (384 fl oz) of Tomato sauce');
  assert.equal(wasteLoggedWords({ qty: 1, unit: tubWords, qtyBase: 64 }, 'floz_us', 'Tomato sauce'), '1 x Tub (64 fl oz) of Tomato sauce', 'a pack is said with x (round 5)');
  assert.equal(wasteLoggedWords({ qty: 1, unit: bagWords, qtyBase: 80 }, 'oz', 'Mozzarella'), '1 x Bag (5 lb) of Mozzarella');
  assert.equal(wasteLoggedWords({ qty: 1, unit: doughWords, qtyBase: 5000 }, 'g', 'Dough'), '1 Batch (5 kg) of Dough', 'a UK site the same');
  assert.equal(wasteLoggedWords({ qty: 1, unit: caseWords, qtyBase: 12000 }, 'ml', 'Cola'), '1 x Case (6 x 2 l), 12 l of Cola');
  // the Wastage log
  assert.equal(wasteQtyWords({ qty: 1, unit: batchWords, qtyBase: 384 }, 'floz_us'), '1 Batch (384 fl oz)');
  assert.equal(wasteQtyWords({ qty: '1', unit: tubWords, qtyBase: '64' }, 'floz_us'), '1 x Tub (64 fl oz)', 'figures read back from the database as text');
  // the amount off stock is still said when it adds something
  assert.equal(wasteLoggedWords({ qty: 0.5, unit: batchWords, qtyBase: 192 }, 'floz_us', 'Tomato sauce'), '0.5 Batch (384 fl oz) of Tomato sauce, 192 fl oz off stock');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'Bag (5 lb)', qtyBase: 10 }, 'lb'), '2 x Bag (5 lb), 10 lb off stock');
  assert.equal(wasteQtyWords({ qty: 1, unit: 'dozen', qtyBase: 12 }, 'each'), '1 dozen, 12 each off stock');
  // a size that only looks alike is never taken for it ('11 kg' does not say '1 kg'); a batch that changed size says the real amount
  assert.equal(wasteQtyWords({ qty: 1, unit: 'Box (11 kg)', qtyBase: 1 }, 'kg'), '1 x Box (11 kg), 1 kg off stock');
  assert.equal(wasteQtyWords({ qty: 1, unit: 'Batch (384 fl oz)', qtyBase: 400 }, 'floz_us'), '1 Batch (384 fl oz), 400 fl oz off stock');
  // never the same amount twice
  for (const [row, base] of [[{ qty: 1, unit: batchWords, qtyBase: 384 }, 'floz_us'], [{ qty: 1, unit: tubWords, qtyBase: 64 }, 'floz_us'], [{ qty: 1, unit: bagWords, qtyBase: 80 }, 'oz'], [{ qty: 1, unit: doughWords, qtyBase: 5000 }, 'g']]) {
    const w = wasteLoggedWords(row, base, 'X');
    const size = row.unit.match(/\(([^)]+)\)/)[1];
    assert.equal(w.split(size).length - 1, 1, `${w}: '${size}' once`);
    noDash(w);
  }
  // the screens use the one rule
  // round 5: the POS says what logWaste booked, the list's copy only when it did not say
  assert.match(read('src/components/PosWasteModal.jsx'), /wasteLoggedWords\(\{ qty: n, unit: bookedUnit \|\| unitWords, qtyBase: booked \?\? stockOff\.base \}/);
  assert.match(read('src/surfaces/manager/ManagerStock.jsx'), /wasteLoggedWords\(\{ qty: Number\(waste\.qty\), unit: unitWords, qtyBase: base \}/);
  assert.match(read('src/backoffice/sections/Wastage.jsx'), /const qtyCell = \(w\) => wasteQtyWords\(w, /);
});

// ── 3. End of day figures on the base unit ──────────────────────────────────────────────────────────
test('3. End of day: on the base unit the figures beside the box are in the base unit, never scaled to kg, l or lb', () => {
  const cheese = { baseUnit: 'g', formats: [], itemConversions: [], batch: null };
  const mozzOz = unitItemFromPhone({ base_unit: 'oz', kind: 'PURCHASED', packs: [{ id: 'bag', name: 'Bag', qty: 80, is_count_default: true }] });
  const sauceMl = { baseUnit: 'ml', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 4000, yieldUnit: 'ml' } };
  assert.equal(amountInUnit(2500, 'g', cheese), '2,500 g', 'never 2.5 kg beside a g box');
  assert.equal(amountInUnit(160, 'oz', mozzOz), '160 oz', 'never 10 lb beside an oz box');
  assert.equal(amountInUnit(4000, 'ml', sauceMl), '4,000 ml', 'never 4 l beside an ml box');
  assert.equal(amountInUnit(2500, null, cheese), '2,500 g', 'no Unit known: the base unit');
  assert.equal(amountInUnit(800, 'g', cheese), '800 g');
  assert.equal(amountInUnit(0, 'g', cheese), '0 g');
  assert.equal(amountInUnit(1.1 + 2.2, 'kg', { baseUnit: 'kg' }), '3.3 kg');
  // a Unit picked from the list says both, the box's Unit first
  assert.equal(amountInUnit(8000, BATCH_TOKEN, sauceMl), '2 batches, 8 l');
  assert.equal(amountInUnit(160, '@bag', mozzOz), '2 x Bag, 10 lb');

  // both sheets: a line on its base unit (a bought item opens there; a made item's base unit picked from
  // the list) says the figure beside it in that unit, and '1' books 1 of it
  const rows = [
    { inventory_item_id: 'cheese', name: 'Cheese', unit: 'g', on_hand: 2500, made_today: 0, delivered_today: 5000 },
    { inventory_item_id: 'mozz', name: 'Mozzarella', unit: 'oz', on_hand: 160, made_today: 0, delivered_today: 80 },
    { inventory_item_id: 'sauce', name: 'Sauce', unit: 'ml', on_hand: 4000, made_today: 8000, delivered_today: 0 },
  ];
  const items = { cheese, mozz: mozzOz, sauce: sauceMl };
  for (const currency of ['GBP', 'USD']) {
    const picked = { sauce: 'ml' };   // the made item opens on Batch (Peter, 15 Dec 2026): the base unit picked by hand
    const unitFor = (id) => ({ item: items[id], token: lineToken(wasteUnitChoices(items[id], { currency }), picked[id], items[id].baseUnit) });
    assert.equal(lineToken(wasteUnitChoices(sauceMl, { currency }), null, 'ml'), BATCH_TOKEN, `${currency}: the made item opens on Batch`);
    assert.equal(amountInUnit(8000, lineToken(wasteUnitChoices(sauceMl, { currency }), null, 'ml'), sauceMl), '2 batches, 8 l', 'the figures beside a Batch box say both');
    for (const r of rows) {
      const { item, token } = unitFor(r.inventory_item_id);
      assert.equal(token, r.unit, `${currency} ${r.name}: the box is on ${r.unit}`);
      const came = r.made_today + r.delivered_today;
      for (const shown of [amountInUnit(r.on_hand, token, item), amountInUnit(came, token, item)]) {
        assert.ok(shown.endsWith(` ${spokenUnit(token)}`), `${currency} ${r.name}: '${shown}' is in the box's unit`);
        assert.equal(Number(shown.split(' ')[0].replace(/,/g, '')) > 0, true);
      }
    }
    // a cook types 1 beside '2,500 g': 1 g, said as 1 g everywhere, so nothing reads it as 1 kg
    const typed = { cheese: '1', mozz: '1', sauce: '1' };
    assert.deepEqual(closeDownWasteLines(rows, typed, unitFor).map((l) => [l.unitToken, l.qtyBase]), [['g', 1], ['oz', 1], ['ml', 1]]);
    assert.deepEqual(closeDownLines(rows, typed, unitFor).map((l) => l.qty_base), [1, 1, 1]);
  }
  // the phone row as manager-approve sends it (the base unit in base_unit or unit)
  const phoneItem = unitItemFromPhone({ unit: 'g', packs: [], bridges: [], batch: null });
  assert.equal(amountInUnit(2500, lineToken(wasteUnitChoices(phoneItem, { currency: 'GBP' }), null, phoneItem.baseUnit), phoneItem), '2,500 g');
  // the sheets say the figures through amountInUnit with the line's Unit
  assert.match(read('src/backoffice/sections/stock/FreshCloseDown.jsx'), /<Td right num>\{amountInUnit\(r3\(r\.on_hand\), token, item\)\}<\/Td>/);
  assert.match(read('src/surfaces/manager/ManagerCloseDown.jsx'), /\{amountInUnit\(Number\(r\.on_hand\) \|\| 0, u\?\.token, item\)\} on hand/);
});

// ── 4. a press inside the gap says why ──────────────────────────────────────────────────────────────
test('4. a press inside the 1.5 second gap books nothing and says why, on all five screens', () => {
  assert.equal(holdWaitWords('log'), 'Not logged yet. Check the figure, then press Log anyway to log it.');
  assert.equal(holdWaitWords('record'), 'Not recorded yet. Check the figure, then press Record anyway to record it.');
  assert.equal(holdWaitWords('book'), 'Not booked yet. Check the red lines, then press Book anyway to book them.');
  assert.equal(holdWaitWords(), holdWaitWords('log'));
  for (const v of ['log', 'record', 'book']) noDash(holdWaitWords(v));
  // the screens' press handler: arm, a press too soon says the words, a later press books
  let armed = null;
  const said = [];
  const booked = [];
  const press = (key, now) => {
    const step = holdStep(armed, key, now);
    if (step === 'arm') { armed = { key, at: now }; return; }
    if (step === 'wait') { said.push(holdWaitWords('log')); return; }
    booked.push(key);
  };
  press('k', 0);
  press('k', 1000);
  assert.deepEqual(booked, [], 'nothing booked inside the gap');
  assert.deepEqual(said, [holdWaitWords('log')], 'and it says why');
  press('k', CONFIRM_GAP_MS);
  assert.deepEqual(booked, ['k']);
  // every screen: the 'wait' step says the words, with its own button's verb, and returns before anything is written
  const screens = [
    ['src/backoffice/sections/Wastage.jsx', 'const submit = async', 'return (', "if (step === 'wait') { showToast?.(holdWaitWords('log'), 'info'); return; }", 'await logWaste('],
    ['src/components/PosWasteModal.jsx', 'const submitStock = async', 'const submit = async', "if (step === 'wait') { showToast?.(holdWaitWords('record'), 'info'); return; }", 'await logWaste('],
    ['src/surfaces/manager/ManagerStock.jsx', 'const logWaste = async', 'if (!pin) {', "if (step === 'wait') { setErr(holdWaitWords('log')); return; }", "await call('stock.waste'"],
    ['src/backoffice/sections/stock/FreshCloseDown.jsx', 'const book = async', 'const dirty =', "if (step === 'wait') { showToast?.(holdWaitWords('book'), 'info'); return; }", 'await logCloseDownWaste('],
    // round 5: the phone End of day says it by the button (wasteByBatchReview5.test.js pins where)
    ['src/surfaces/manager/ManagerCloseDown.jsx', 'const book = async', 'if (!pin) return', "if (step === 'wait') { setWaitKey(hold.key); return; }", "await managerApprove(loc, pin, 'waste.closedown'"],
  ];
  for (const [f, from, to, wait, write] of screens) {
    const part = between(read(f), from, to);
    const at = part.indexOf(wait);
    assert.ok(at > 0, `${f}: the 'wait' press says why`);
    assert.ok(at < part.indexOf(write), `${f}: before anything is written`);
  }
  // the phone: the words never stay on screen after the waste is logged, or for the next item
  const phone = between(read('src/surfaces/manager/ManagerStock.jsx'), 'const logWaste = async', 'if (!pin) {');
  assert.ok(phone.indexOf("setErr('');\n    setBusy(true);") > phone.indexOf("if (step === 'wait')"), 'cleared when it books');
  assert.match(phone, /if \(step === 'arm'\) \{ setWasteArmed\(\{ key: wasteArmKey, at: Date\.now\(\) \}\); setErr\(''\); return; \}/);
});

// ── 5. End of day: the items not loading is not the batch sizes not loading ─────────────────────────
test('5. End of day says the stock items did not load (no Batch, no packs), apart from the batch sizes (no Batch)', () => {
  // why: with no items read every line falls back to the base unit alone, so the packs are gone too
  const loaded = unitItemFromStock({ id: 'd', baseUnit: 'lb', kind: 'MADE', packaging: [{ id: 'bag', name: 'Bag', qtyInBase: 5 }] }, { d: { yieldQty: 40, yieldUnit: 'lb' } });
  assert.deepEqual(wasteUnitChoices(loaded, { currency: 'USD' }).slice(0, 2).map((c) => c.label), ['Batch (40 lb)', 'Bag (5 lb)']);
  const notRead = { baseUnit: 'lb', formats: [], itemConversions: [], batch: null };   // FreshCloseDown's fallback
  assert.ok(!wasteUnitChoices(notRead, { currency: 'USD' }).some((c) => c.kind === 'pack' || c.kind === 'batch'), 'no Batch and no packs');
  // Wastage tells the sheet which read failed; a read that threw sets both, and the items words win
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /<FreshCloseDown siteId=\{locId\} unitItemOf=\{unitItemOf\} currency=\{siteCurrency\} batchError=\{batchError\} itemsError=\{itemsError\}/);
  assert.doesNotMatch(bo, /batchError=\{batchError \|\| itemsError\}/);
  const sheet = unmarkWords(read('src/backoffice/sections/stock/FreshCloseDown.jsx'));
  assert.match(sheet, /export default function FreshCloseDown\(\{[^}]*itemsError = false \}\)/);
  const items = sheet.indexOf('{itemsError ? <div');
  const batch = sheet.indexOf(': batchError && <div');
  assert.ok(items > 0 && batch > items, 'the items words first, the batch words only when the items loaded');
  const words = 'The stock items did not load, so Batch and the packs are not in the Unit lists. Close this and open Wastage again to try again.';
  assert.ok(sheet.includes(`>${words}</div>`));
  noDash(words);
  assert.ok(sheet.includes('>Batch sizes did not load, so Batch is not in the Unit lists. Close this and open Wastage again to try again.</div>'));
});
