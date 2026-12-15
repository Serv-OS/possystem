// src/lib/stock/wasteByBatchFirst.test.js
//
// Waste by batch, Peter's decision of 15 Dec 2026: "A is better they might not know what the batch size
// is". On every waste screen (Back Office Wastage, End of day in Back Office and the Manager app, the POS
// waste pop up Stock item path, the Manager app waste sheet):
//   1. an item made in house (it has a batch or prep recipe with a size) opens with the Unit on
//      'Batch (384 fl oz)', so 1 typed wastes one whole tub (wasteUnits.startToken, through lineToken);
//   2. a bought item opens on its usual Unit, as before: the base unit, and on the phone waste sheet its
//      count pack;
//   3. the main button always says what comes off stock, in that screen's own verb: 'Log 1 Batch, 384 fl
//      oz', 'Record 2 x Bag, 10 lb', 'Book 1 Batch, 384 fl oz of Tomato sauce' (wasteButtonWords,
//      closeDownButtonWords); a held waste says it too ('Log anyway: 200 Batches, 76,800 fl oz');
//   4. a figure that takes more than is on hand still needs a second press, with the double tap guard;
//   5. a figure typed in the base unit, with the base unit picked, books exactly as today;
//   6. every earlier review fix stays: the Unit fixed once a figure is typed, a Unit leaving the list falls
//      back to the base unit, the figure cleared on item change, End of day shut while loading.
// The rules are pure and take the site's currency, so they are the same at a one site company and a many
// site one; the five screens are the same code for both (End of day opens for every company). Each case
// runs for a UK site (GBP) and a US one (USD), with the items read the Back Office way (unitItemFromStock)
// and the phone way (unitItemFromPhone).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BATCH_TOKEN, wasteUnitChoices, startToken, lineToken, phoneCountToken, wasteQtyBase, wasteAmountWords, wasteButtonWords,
  closeDownButtonWords, closeDownWasteLines, closeDownHold, wasteOverWords, holdStep, armedFor, holdWaitWords, unitItemFromStock,
  unitItemFromPhone, CONFIRM_GAP_MS,
} from './wasteUnits.js';
import { closeDownLines, typedBase } from '../manager/kitchen.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const noDash = (w) => assert.doesNotMatch(w, /[–—]|\btill\b/i, w);

// Back Office items (lib/stock/data.js shape) and their batch sizes (fetchBatchYields)
const BO_ITEMS = [
  { id: 'sauce', name: 'Tomato sauce', baseUnit: 'floz_us', kind: 'MADE', packaging: [{ id: 'tub', name: 'Tub', qtyInBase: 64, isCountDefault: true }] },
  { id: 'dough', name: 'Pizza dough ball', baseUnit: 'each', kind: 'PREP', packaging: [] },
  { id: 'slaw', name: 'Coleslaw', baseUnit: 'g', kind: 'MADE', packaging: [] },
  { id: 'mozz', name: 'Mozzarella', baseUnit: 'lb', kind: 'PURCHASED', packaging: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }] },
  { id: 'flour', name: 'Flour', baseUnit: 'kg', kind: 'PURCHASED', packaging: [{ id: 'sack', name: 'Sack', qtyInBase: 16, isCountDefault: true }] },
];
const YIELDS = { sauce: { yieldQty: 384, yieldUnit: 'floz_us' }, dough: { yieldQty: 24, yieldUnit: 'each' }, slaw: { yieldQty: 5, yieldUnit: 'kg' } };
// the same items as the Manager app reads them (stock.items)
const PHONE_ROWS = [
  { id: 'sauce', name: 'Tomato sauce', base_unit: 'floz_us', kind: 'MADE', on_hand: 900, count_pack: { name: 'Tub', qty: 64 }, packs: [{ id: 'tub', name: 'Tub', qty: 64, is_count_default: true }], bridges: [], batch: { yield_qty: 384, yield_unit: 'floz_us' } },
  { id: 'dough', name: 'Pizza dough ball', base_unit: 'each', kind: 'PREP', on_hand: 150, count_pack: null, packs: [], bridges: [], batch: { yield_qty: 24, yield_unit: 'each' } },
  { id: 'mozz', name: 'Mozzarella', base_unit: 'lb', kind: 'PURCHASED', on_hand: 50, count_pack: { name: 'Bag', qty: 5 }, packs: [{ id: 'bag', name: 'Bag', qty: 5, is_count_default: true }], bridges: [], batch: null },
  { id: 'flour', name: 'Flour', base_unit: 'kg', kind: 'PURCHASED', on_hand: 80, count_pack: null, packs: [], bridges: [], batch: null },
];

for (const currency of ['GBP', 'USD']) {
  test(`1 and 2 (${currency}): Back Office Wastage, End of day and the POS open a made item on Batch, a bought item on its base unit`, () => {
    const want = { sauce: BATCH_TOKEN, dough: BATCH_TOKEN, slaw: BATCH_TOKEN, mozz: 'lb', flour: 'kg' };
    for (const it of BO_ITEMS) {
      const item = unitItemFromStock(it, YIELDS);
      const choices = wasteUnitChoices(item, { currency });
      // Wastage's pick, End of day's line with nothing typed, the POS pick (stockUnit null): the same rule
      assert.equal(startToken(choices, item.baseUnit), want[it.id], `${it.name}: opens on ${want[it.id]}`);
      assert.equal(lineToken(choices, null, item.baseUnit), want[it.id]);
    }
    // 1 typed wastes one whole batch, and the button says so
    const sauce = unitItemFromStock(BO_ITEMS[0], YIELDS);
    assert.equal(wasteQtyBase(1, startToken(wasteUnitChoices(sauce, { currency }), 'floz_us'), sauce), 384);
    assert.equal(wasteChoiceLabel(sauce, currency), 'Batch (384 fl oz)');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: BATCH_TOKEN, item: sauce }), 'Log 1 Batch, 384 fl oz');
    assert.equal(wasteButtonWords({ verb: 'record', qty: 1, token: BATCH_TOKEN, item: sauce }), 'Record 1 Batch, 384 fl oz');
    const slaw = unitItemFromStock(BO_ITEMS[2], YIELDS);
    assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: BATCH_TOKEN, item: slaw }), 'Log 1 Batch, 5 kg');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 0.5, token: BATCH_TOKEN, item: slaw }), 'Log 0.5 Batch, 2.5 kg');
    // a made item whose batch size is not known (not read, or no recipe) opens on its base unit, never a guess
    assert.equal(startToken(wasteUnitChoices(unitItemFromStock(BO_ITEMS[0], {}), { currency }), 'floz_us'), 'floz_us');
    // a bought item's packs are still at the top of the list, one tap away; it opens on the base unit
    const mozz = unitItemFromStock(BO_ITEMS[3], YIELDS);
    assert.equal(wasteUnitChoices(mozz, { currency })[0].token, '@bag');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: 'lb', item: mozz }), 'Log 2 lb');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: '@bag', item: mozz }), 'Log 2 x Bag, 10 lb');
  });

  test(`1 and 2 (${currency}): the Manager app waste sheet opens a made item on Batch, a bought item on its count pack, else the base unit`, () => {
    const want = { sauce: BATCH_TOKEN, dough: BATCH_TOKEN, mozz: '@bag', flour: 'kg' };
    for (const row of PHONE_ROWS) {
      const u = unitItemFromPhone(row);
      const choices = wasteUnitChoices(u, { currency });
      // ManagerStock: lineToken(wasteChoices, waste.unit, base, phoneCountToken(wasteItem)), waste.unit null on a pick
      assert.equal(lineToken(choices, null, u.baseUnit, phoneCountToken(row)), want[row.id], `${row.name}: opens on ${want[row.id]}`);
    }
    const sauce = unitItemFromPhone(PHONE_ROWS[0]);
    assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: BATCH_TOKEN, item: sauce }), 'Log 1 Batch, 384 fl oz');
    // a Unit picked stays: the Tub the person picks, the base unit
    assert.equal(lineToken(wasteUnitChoices(sauce, { currency }), '@tub', 'floz_us', '@tub'), '@tub');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 1, token: '@tub', item: sauce }), 'Log 1 x Tub, 64 fl oz');
  });

  test(`1 and 3 (${currency}): both End of day sheets open made lines on Batch, and Book says what comes off stock`, () => {
    const rows = [
      { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: 900, made_today: 768, delivered_today: 0 },
      { inventory_item_id: 'mozz', name: 'Mozzarella', unit: 'lb', on_hand: 12, made_today: 0, delivered_today: 10 },
    ];
    // Back Office: unitItemOf from Wastage's items and batch sizes
    const boItem = { sauce: unitItemFromStock(BO_ITEMS[0], YIELDS), mozz: unitItemFromStock(BO_ITEMS[3], YIELDS) };
    const boFor = (id) => ({ item: boItem[id], token: lineToken(wasteUnitChoices(boItem[id], { currency }), null, boItem[id].baseUnit) });
    const bo = closeDownWasteLines(rows, { sauce: '1' }, boFor);
    assert.deepEqual(bo.map((l) => [l.unitToken, l.qtyBase]), [[BATCH_TOKEN, 384]]);
    // the screen's words: FreshCloseDown builds them from its lines
    assert.equal(closeDownButtonWords(bo.map((l) => ({ qty: l.qty, token: l.unitToken, item: boItem[l.inventoryItemId], name: l.name }))), 'Book 1 Batch, 384 fl oz of Tomato sauce');
    // the phone: rows carry the units (manager-approve), the same answer
    const phoneRows = rows.map((r) => ({ ...r, ...(PHONE_ROWS.find((p) => p.id === r.inventory_item_id)), unit: r.unit }));
    const phoneFor = (id) => { const u = unitItemFromPhone(phoneRows.find((r) => r.inventory_item_id === id)); return { item: u, token: lineToken(wasteUnitChoices(u, { currency }), null, u.baseUnit) }; };
    const typed = { sauce: '1', mozz: '2' };
    const booking = closeDownLines(phoneRows, typed, phoneFor);
    assert.deepEqual(booking, [{ inventory_item_id: 'sauce', qty_base: 384 }, { inventory_item_id: 'mozz', qty_base: 2 }]);
    // ManagerCloseDown's words, built the way it builds them
    const words = (confirming) => closeDownButtonWords(booking.map((l) => {
      const r = phoneRows.find((x) => x.inventory_item_id === l.inventory_item_id);
      const u = phoneFor(l.inventory_item_id);
      return { qty: typedBase(typed[l.inventory_item_id]), token: u?.token || r?.unit, item: u?.item || { baseUnit: r?.unit }, name: r?.name };
    }), confirming);
    // review fix, round 6: more lines name every line not in its base unit, and count the rest
    assert.equal(words(false), 'Book 2 lines: 1 Batch, 384 fl oz of Tomato sauce; and 1 more line');
    assert.equal(words(true), 'Book anyway, 2 lines: 1 Batch, 384 fl oz of Tomato sauce; and 1 more line');
    assert.equal(closeDownButtonWords([]), 'Book as waste', 'nothing typed: as before');
    assert.equal(closeDownButtonWords([], true), 'Book anyway');
  });

  test(`4 (${currency}): more than is on hand still needs a second press, the double tap guard still works, and the button says what it books`, () => {
    const sauce = unitItemFromStock(BO_ITEMS[0], YIELDS);
    const token = startToken(wasteUnitChoices(sauce, { currency }), 'floz_us');
    // '200' typed the old way (meaning fl oz) on a Batch opening: 76,800 fl oz, held
    const qtyBase = wasteQtyBase(200, token, sauce);
    const over = wasteOverWords({ name: 'Tomato sauce', qty: 200, qtyBase, onHand: 900, token, baseUnit: 'floz_us' });
    assert.equal(over, 'That is 76,800 fl oz of Tomato sauce, more than the 900 fl oz on hand. Check the Unit.');
    const key = `sauce|${token}|${qtyBase}`;
    let armed = null;
    const button = () => wasteButtonWords({ verb: 'log', qty: 200, token, item: sauce, confirming: armedFor(armed, key) });
    assert.equal(button(), 'Log 200 Batches, 76,800 fl oz', 'before the first press it already says what it would book');
    assert.equal(holdStep(armed, key, 1000), 'arm');
    armed = { key, at: 1000 };
    assert.equal(button(), 'Log anyway: 200 Batches, 76,800 fl oz');
    assert.equal(holdStep(armed, key, 1000 + CONFIRM_GAP_MS - 1), 'wait', 'a double tap books nothing');
    assert.ok(holdWaitWords('log').includes('press Log anyway'), 'the words name the button, which starts Log anyway');
    assert.equal(holdStep(armed, key, 1000 + CONFIRM_GAP_MS), 'go');
    // 1 Batch with 900 fl oz on hand: logged at once
    assert.equal(wasteOverWords({ name: 'Tomato sauce', qty: 1, qtyBase: 384, onHand: 900, token, baseUnit: 'floz_us' }), null);
    // End of day: the same hold, the same words on the button
    const row = { inventory_item_id: 'slaw', name: 'Coleslaw', unit: 'g', on_hand: 900, made_today: 10000, delivered_today: 0 };
    const slaw = unitItemFromStock(BO_ITEMS[2], YIELDS);
    const lines = closeDownWasteLines([row], { slaw: '400' }, () => ({ item: slaw, token: lineToken(wasteUnitChoices(slaw, { currency }), null, 'g') }));
    const hold = closeDownHold([row], () => ({ token: lines[0].unitToken, qtyBase: lines[0].qtyBase, qty: lines[0].qty }));
    assert.equal(hold.over.length, 1, '400 Batches of slaw is held');
    assert.equal(closeDownButtonWords([{ qty: 400, token: BATCH_TOKEN, item: slaw, name: 'Coleslaw' }], true), 'Book anyway: 400 Batches, 2,000 kg of Coleslaw');
  });

  test(`5 (${currency}): a figure in the base unit, with the base unit picked, books exactly as today, and the button says it once`, () => {
    for (const it of BO_ITEMS) {
      const item = unitItemFromStock(it, YIELDS);
      const choices = wasteUnitChoices(item, { currency });
      const tok = lineToken(choices, item.baseUnit, item.baseUnit);
      assert.equal(tok, item.baseUnit);
      for (const q of [1, 2.5, 200]) assert.equal(wasteQtyBase(q, tok, item), q, `${it.name}: ${q} ${item.baseUnit}`);
    }
    assert.equal(wasteAmountWords(5, 'each', unitItemFromStock(BO_ITEMS[1], YIELDS)), '5 each');
    assert.equal(wasteButtonWords({ verb: 'log', qty: 2500, token: 'g', item: unitItemFromStock(BO_ITEMS[2], YIELDS) }), 'Log 2,500 g', 'never 2.5 kg beside a g figure');
    assert.equal(wasteButtonWords({ verb: 'record', qty: 2, token: 'kg', item: unitItemFromStock(BO_ITEMS[4], YIELDS) }), 'Record 2 kg');
    // another unit of the kind says both, the figure first
    assert.equal(wasteButtonWords({ verb: 'log', qty: 500, token: 'g', item: unitItemFromStock(BO_ITEMS[4], YIELDS) }), 'Log 500 g, 0.5 kg');
  });
}

// a choice's label, by token
function wasteChoiceLabel(item, currency, token = BATCH_TOKEN) {
  return wasteUnitChoices(item, { currency }).find((c) => c.token === token)?.label;
}

test('3. with no figure, or a Unit that does not work, the buttons say what they always said', () => {
  const sauce = unitItemFromStock(BO_ITEMS[0], YIELDS);
  assert.equal(wasteButtonWords({ verb: 'log', qty: '', token: BATCH_TOKEN, item: sauce }), 'Log waste');
  assert.equal(wasteButtonWords({ verb: 'record', qty: 0, token: BATCH_TOKEN, item: sauce }), 'Record waste');
  assert.equal(wasteButtonWords({ verb: 'book', qty: null, token: BATCH_TOKEN, item: sauce }), 'Book as waste');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: '@gone', item: sauce }), 'Log waste', 'a Unit that does not convert: never a guess');
  assert.equal(wasteButtonWords({ verb: 'log', qty: 2, token: BATCH_TOKEN, item: unitItemFromStock(BO_ITEMS[0], {}) }), 'Log waste', 'no batch size: never a guess');
  assert.equal(wasteButtonWords({ verb: 'log', qty: '', token: BATCH_TOKEN, item: sauce, confirming: true }), 'Log anyway');
  // a pack whose name says its size, wasted once, says it once; more says the total
  const bag = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'b', name: '5 lb Bag', qtyInBase: 5 }], itemConversions: [], batch: null };
  assert.equal(wasteAmountWords(1, '@b', bag), '1 x 5 lb Bag');
  assert.equal(wasteAmountWords(3, '@b', bag), '3 x 5 lb Bag, 15 lb');
  // every word a person reads: no dash, no till
  for (const w of [
    wasteButtonWords({ verb: 'log', qty: 1, token: BATCH_TOKEN, item: sauce }), wasteButtonWords({ verb: 'record', qty: 200, token: BATCH_TOKEN, item: sauce, confirming: true }),
    closeDownButtonWords([{ qty: 1, token: BATCH_TOKEN, item: sauce, name: 'Tomato sauce' }]), closeDownButtonWords([{}, {}], true), wasteAmountWords(3, '@b', bag),
  ]) noDash(w);
});

test('the five screens: open through the shared rule, and the main button says what comes off stock', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /unit: startToken\(choicesOf\(it\), it\.baseUnit\) \|\| it\.baseUnit/, 'Wastage: a pick opens where startToken says');
  assert.match(bo, /const pick = \(it\) => \{ setRow\(r => \(\{ \.\.\.r, item: it, qty: '',/, 'and the figure is cleared on item change');
  assert.match(bo, /const unitNow = row\.item \? lineToken\(choices, row\.unit, row\.item\.baseUnit\) : row\.unit;/, 'a Unit leaving the list falls back to the base unit');
  assert.match(bo, />\{buttonWords\}<\/button>/);
  assert.match(bo, /<button onClick=\{\(\) => setCloseDown\(true\)\} disabled=\{loading\}/, 'End of day stays shut while loading');

  const pos = read('src/components/PosWasteModal.jsx');
  assert.match(pos, /const stockToken = lineToken\(stockChoices, stockUnit, stockItem\?\.unitItem\?\.baseUnit\);/);
  assert.match(pos, /`\$\{wasteButtonWords\(\{ verb: 'record', qty: stockQty, token: stockToken, item: stockItem\.unitItem, confirming: stockConfirming, choices: stockChoices \}\)\}\$\{!stockConfirming && stockOff && stockOff\.cost != null \? ` · \$\{money\(stockOff\.cost\)\}` : ''\}`/);

  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(phone, /const wasteToken = lineToken\(wasteChoices, waste\.unit, wasteUnit\?\.baseUnit, phoneCountToken\(wasteItem\)\);/);
  assert.match(phone, /wasteButtonWords\(\{ verb: 'log', qty: waste\.qty, token: wasteToken, item: wasteUnit, confirming: wasteConfirming, choices: wasteChoices \}\)/);

  for (const f of ['src/backoffice/sections/stock/FreshCloseDown.jsx', 'src/surfaces/manager/ManagerCloseDown.jsx']) {
    const src = read(f);
    assert.match(src, /const buttonWords = closeDownButtonWords\(/, `${f}: Book says what comes off stock`);
    assert.match(src, /setUnitOf\(\(m\) => \(m\[id\] \? m : \{ \.\.\.m, \[id\]: now \}\)\)/, `${f}: the Unit is fixed once a figure is typed`);
  }
  // none of them says the old fixed words on the main button any more
  for (const f of ['src/backoffice/sections/Wastage.jsx', 'src/components/PosWasteModal.jsx', 'src/surfaces/manager/ManagerStock.jsx', 'src/backoffice/sections/stock/FreshCloseDown.jsx', 'src/surfaces/manager/ManagerCloseDown.jsx']) {
    assert.doesNotMatch(read(f), /\? 'Log anyway' : 'Log waste'|\? 'Book anyway' : 'Book as waste'|\? 'Record anyway' :/, f);
  }
});
