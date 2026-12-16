// src/lib/stock/wasteByBatchReview.test.js
//
// Waste by batch, review fixes (14 Dec 2026). One test per confirmed review finding, so each would be
// caught again:
//   A. End of day: the Unit starts on Batch or the pack, so a figure typed the way it always was
//      (in the base unit) must never book hundreds of times too much without a second press; the
//      figures beside the box are said in the box's Unit. The same hold on Wastage, the POS Stock item
//      path and the phone waste sheet.
//   B. End of day: a line's Unit never changes under a typed figure when Wastage reads its items late;
//      End of day stays shut until Wastage has read them, and is told when the batch sizes did not load.
//   C. The Unit list keeps every unit of the same kind that converts (as Wastage offered before), and a
//      unit bridge brings every unit of the bridged kind.
//   D. A bridge to a smaller unit reads the way people say it ('g (250 g each)', never 'g (0.004 each)'),
//      and a count word is plural when the number is not 1 ('Batch (20 portions)').
//   E. The phone End of day line: every figure has its unit, no raw float sum.
//   F. The phone waste list works when only the batch sizes (or the unit bridges) did not load.
//   G. The Wastage log never says the same amount twice ('2 kg', not '2 kg, 2 kg off stock'; round 4:
//      '1 Batch (384 fl oz)', not '1 Batch (384 fl oz), 384 fl oz off stock').
//   H. With no count pack set, every screen picks the same first pack, whatever order it read them in.
// Round 3 (wasteByBatchReview3.test.js) changed three things these tests pin: End of day lines start on
// the base unit (lineToken), so the A tests pick Batch or the pack by hand; with none on hand only a
// figure that reads like a base unit one is held; and the held button uses holdStep.
// Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"): an item made
// in house opens on Batch again (lineToken with nothing fixed is startToken), and every main button says
// what comes off stock (wasteButtonWords, closeDownButtonWords); these tests pin that too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BATCH_TOKEN, wasteUnitChoices, bestWasteToken, lineToken, wasteQtyBase, closeDownWasteLines, closeDownHold, closeDownOverWords,
  wasteOverWords, amountInUnit, amountWords, wasteQtyWords, unitWord, unitItemFromStock, unitItemFromPhone, packsInOrder,
} from './wasteUnits.js';
import { closeDownLines } from '../manager/kitchen.js';
import { toBase } from './uom.js';
import { unitPickList } from './stockRegion.js';
import { ALL_UNITS } from './units.js';
import { items as phoneItems, unitsFor } from '../../../supabase/functions/_shared/stockPhone.js';
import { unmarkWords } from '../unmarkWords.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const between = (src, from, to) => { const a = src.indexOf(from); const b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} ... ${to}`); return src.slice(a, b); };

const SAUCE = { baseUnit: 'floz_us', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 384, yieldUnit: 'floz_us' } };
const MOZZ = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }], itemConversions: [], batch: null };
const labels = (item, currency) => wasteUnitChoices(item, { currency }).map((c) => c.label);
// a close down row as stock_fresh_closedown_list sends it (unit is the base unit)
const ROWS = [
  { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: 900, made_today: 768, delivered_today: 0 },
  { inventory_item_id: 'mozz', name: 'Mozzarella', unit: 'lb', on_hand: 12, made_today: 0, delivered_today: 10 },
];
const ITEMS = { sauce: SAUCE, mozz: MOZZ };
// the screen's line Unit: the one picked or fixed, else the base unit (round 3: End of day asks in the base unit)
const defaultUnitFor = (fixed = {}) => (id) => {
  const item = ITEMS[id];
  return { item, token: lineToken(wasteUnitChoices(item, { currency: 'USD' }), fixed[id], item.baseUnit) };
};
const boLineOf = (lines) => (id) => { const l = lines.find((x) => x.inventoryItemId === id); return l ? { token: l.unitToken, qtyBase: l.qtyBase } : null; };

// ── A. End of day: a figure typed in the base unit never books a batch per figure without a second press ──
test('A. End of day: 200 typed against 768 fl oz made, with Batch picked, is held; it can never book 76,800 fl oz unasked', () => {
  const unitFor = defaultUnitFor({ sauce: BATCH_TOKEN, mozz: '@bag' });
  assert.equal(unitFor('sauce').token, BATCH_TOKEN, 'Batch picked from the list (Peter: waste 1 x whatever the batch is)');
  assert.equal(unitFor('mozz').token, '@bag', 'the pack picked from the list');
  assert.equal(wasteUnitChoices(SAUCE, { currency: 'USD' })[0].token, BATCH_TOKEN, 'Batch is still at the top of the list');
  const lines = closeDownWasteLines(ROWS, { sauce: '200', mozz: '3' }, unitFor);
  assert.deepEqual(lines.map((l) => [l.inventoryItemId, l.qtyBase]), [['sauce', 76800], ['mozz', 15]]);
  const hold = closeDownHold(ROWS, boLineOf(lines));
  assert.deepEqual(hold.over.map((o) => o.id), ['sauce', 'mozz'], 'both lines are held for a second press');
  assert.equal(hold.over[0].words, '76,800 fl oz off stock is more than the 900 fl oz on hand. Check the Unit.');
  assert.equal(hold.over[1].words, '15 lb off stock is more than the 12 lb on hand. Check the Unit.');
  assert.ok(hold.key.length > 0);
  for (const o of hold.over) assert.doesNotMatch(o.words, /[–—]|\btill\b/i);
  // the phone sends the same and holds the same
  const phone = closeDownLines(ROWS, { sauce: '200', mozz: '3' }, unitFor);
  assert.deepEqual(phone, [{ inventory_item_id: 'sauce', qty_base: 76800 }, { inventory_item_id: 'mozz', qty_base: 15 }]);
  const phoneHold = closeDownHold(ROWS, (id) => {
    const l = closeDownLines(ROWS.filter((r) => r.inventory_item_id === id), { sauce: '200', mozz: '3' }, unitFor)[0];
    return l ? { token: unitFor(id).token, qtyBase: l.qty_base } : null;
  });
  assert.equal(phoneHold.key, hold.key, 'Back Office and the phone hold the same lines');
});

test('A. End of day: what is really left books at once; a line in the base unit books exactly as before, never held', () => {
  const unitFor = defaultUnitFor({ sauce: BATCH_TOKEN, mozz: '@bag' });
  // half a tub and one bag left: well within what is there
  const ok = closeDownWasteLines(ROWS, { sauce: '0.5', mozz: '1' }, unitFor);
  assert.deepEqual(ok.map((l) => l.qtyBase), [192, 5]);
  assert.deepEqual(closeDownHold(ROWS, boLineOf(ok)), { over: [], key: '' });
  // 2 batches made today, 2.34 on hand: 2 batches left is fine (it is not more than is there)
  assert.equal(closeDownOverWords(ROWS[0], BATCH_TOKEN, 768), null);
  // a line in the base unit: the figure as typed, never held, even over on hand (today's behaviour)
  const base = closeDownWasteLines(ROWS, { sauce: '2000' }, defaultUnitFor({ sauce: 'floz_us' }));
  assert.deepEqual(base.map((l) => [l.unitToken, l.qtyBase]), [['floz_us', 2000]]);
  assert.deepEqual(closeDownHold(ROWS, boLineOf(base)).over, []);
  assert.deepEqual(closeDownLines(ROWS, { sauce: '200' }), [{ inventory_item_id: 'sauce', qty_base: 200 }], 'no Unit list (an older server): as before');
  // what came in today counts when on hand is behind (production not booked yet)
  const behind = { ...ROWS[0], on_hand: 0 };
  assert.equal(closeDownOverWords(behind, BATCH_TOKEN, 384), null, '1 batch of the 2 made today');
  assert.equal(closeDownOverWords(behind, BATCH_TOKEN, 1152), '1,152 fl oz off stock is more than the 768 fl oz made or delivered today. Check the Unit.');
  // round 3: with none there, 1 batch books at once; only a figure that reads like a base unit one is held
  assert.equal(closeDownOverWords({ ...behind, made_today: 0 }, BATCH_TOKEN, 384, 1), null);
  assert.equal(closeDownOverWords({ ...behind, made_today: 0 }, BATCH_TOKEN, 1152, 3), '1,152 fl oz off stock. None is on hand or came in today, so check the figure.');
  // a held key changes with the figures, so pressing once never confirms another figure
  const k1 = closeDownHold(ROWS, boLineOf(closeDownWasteLines(ROWS, { sauce: '200' }, unitFor))).key;
  const k2 = closeDownHold(ROWS, boLineOf(closeDownWasteLines(ROWS, { sauce: '300' }, unitFor))).key;
  assert.notEqual(k1, k2);
});

test('A. End of day: the figures beside the box are said in the box\'s Unit, with the unit beside every number', () => {
  assert.equal(amountInUnit(768, BATCH_TOKEN, SAUCE), '2 batches, 768 fl oz');
  assert.equal(amountInUnit(384, BATCH_TOKEN, SAUCE), '1 batch, 384 fl oz');
  assert.equal(amountInUnit(900, BATCH_TOKEN, SAUCE), '2.34 batches, 900 fl oz');
  assert.equal(amountInUnit(10, '@bag', MOZZ), '2 x Bag, 10 lb');
  assert.equal(amountInUnit(768, 'floz_us', SAUCE), '768 fl oz', 'the base unit: as before');
  assert.equal(amountInUnit(2000, 'kg', { baseUnit: 'g' }), '2 kg', 'never the same amount twice');
  assert.equal(amountInUnit(768, 'kg', { baseUnit: 'g' }), '0.768 kg, 768 g');
  const bo = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  assert.match(bo, /<Td right num grey=\{!came\}>\{came \? amountInUnit\(came, token, item\) : 'none'\}<\/Td>/);
  assert.match(bo, /<Th right>On hand<\/Th>/);
  assert.match(bo, /<Td right num>\{amountInUnit\(r3\(r\.on_hand\), token, item\)\}<\/Td>/);
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /Made or delivered today \{amountInUnit\(came, u\?\.token, item\)\} · \{amountInUnit\(Number\(r\.on_hand\) \|\| 0, u\?\.token, item\)\} on hand/);
});

test('A. End of day screens: Book as waste books held lines only on a second press', () => {
  const bo = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  const boBook = between(bo, 'const book = async', 'const dirty =');
  const holdAt = boBook.indexOf('const step = holdStep(armed, hold.over.length ? hold.key : null);');
  assert.ok(holdAt > 0, 'the hold is checked in book');
  assert.ok(holdAt < boBook.indexOf('await logCloseDownWaste('), 'before anything is booked');
  assert.match(boBook, /setArmed\(\{ key: hold\.key, at: Date\.now\(\) \}\);[\s\S]*return;/);
  assert.match(bo, /const hold = useMemo\(\(\) => closeDownHold\(rows, /);
  // 15 Dec 2026: the button says what comes off stock, held or not ('Book anyway: ...')
  assert.match(bo, /const buttonWords = closeDownButtonWords\(lines\.map\(\(l\) => \(\{ qty: l\.qty, token: l\.unitToken, item: choicesBy\[l\.inventoryItemId\]\?\.item, choices: choicesBy\[l\.inventoryItemId\]\?\.choices, name: l\.name \}\)\), confirming\);/);
  assert.match(bo, /\{busy \? 'Booking\.\.\.' : buttonWords\}<\/Btn>/);
  assert.match(bo, /\{over && <div role="alert"[^\n]*\{over\.words\}<\/div>\}/, 'a held line says why, in red, on the line');
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  const phoneBook = between(phone, 'const book = async', "if (!pin) return");
  const pHold = phoneBook.indexOf("if (step === 'arm') { setArmed({ key: hold.key, at: Date.now() });");
  assert.ok(pHold > 0 && pHold < phoneBook.indexOf("await managerApprove(loc, pin, 'waste.closedown'"));
  assert.match(phone, /const buttonWords = closeDownButtonWords\(booking\.map\(/);
  assert.match(phone, /\}\), confirming\);/);
  assert.match(phone, /\{busy \? 'Booking…' : buttonWords\}<\/button>/);
  assert.match(phone, /\{over && <div role="alert"[^\n]*\{over\.words\}<\/div>\}/);
});

test('A. Wastage, the POS Stock item path and the phone waste sheet hold a waste over on hand in another unit', () => {
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qtyBase: 76800, onHand: 900, token: BATCH_TOKEN, baseUnit: 'floz_us' }),
    'That is 76,800 fl oz of Tomato sauce, more than the 900 fl oz on hand. Check the Unit.');
  // round 3: with none on hand, 1 Batch logs at once; 3 or more batches is held, and the words do not blame the Unit
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qty: 1, qtyBase: 384, onHand: 0, token: BATCH_TOKEN, baseUnit: 'floz_us' }), null);
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qty: 200, qtyBase: 76800, onHand: 0, token: BATCH_TOKEN, baseUnit: 'floz_us' }),
    'That is 76,800 fl oz of Tomato sauce. On hand shows none, so check the figure.');
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qtyBase: 384, onHand: 900, token: BATCH_TOKEN, baseUnit: 'floz_us' }), null, '1 tub of 2.34: logged at once');
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qtyBase: 5000, onHand: 900, token: 'floz_us', baseUnit: 'floz_us' }), null, 'the base unit: exactly as today');
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qtyBase: 76800, onHand: null, token: BATCH_TOKEN, baseUnit: 'floz_us' }), null, 'on hand not known (an older server): as today');
  assert.equal(wasteOverWords({ name: 'Mozzarella', qtyBase: 15, onHand: 12, token: '@bag', baseUnit: 'lb' }), 'That is 15 lb of Mozzarella, more than the 12 lb on hand. Check the Unit.');

  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /over: wasteOverWords\(\{ name: row\.item\.name, qty: Number\(row\.qty\), qtyBase: base, onHand: row\.item\.onHand, token: unitNow, baseUnit: row\.item\.baseUnit \}\)/);
  const boSubmit = between(bo, 'const submit = async', 'return (');
  assert.ok(boSubmit.indexOf("if (step === 'arm') { setArmed({ key: armKey, at: Date.now() });") > 0);
  assert.ok(boSubmit.indexOf('const step = holdStep(armed, armKey);') < boSubmit.indexOf('await logWaste('));
  assert.match(bo, /const buttonWords = row\.item \? wasteButtonWords\(\{ verb: 'log', qty: row\.qty, token: unitNow, item: unitItemFromStock\(row\.item, batchYields\), confirming, choices: choicesOf\(row\.item\) \}\)/);
  assert.match(bo, /opacity: busy \? 0\.6 : 1 \}\}>\{buttonWords\}<\/button>/);

  const pos = read('src/components/PosWasteModal.jsx');
  assert.match(pos, /over: wasteOverWords\(\{ name: stockItem\.name, qty: Number\(stockQty\), qtyBase: base, onHand: stockItem\.onHand, token: stockToken, baseUnit: stockItem\.baseUnit \}\)/);
  const posSubmit = between(pos, 'const submitStock = async', 'const submit = async');
  assert.ok(posSubmit.indexOf('const step = holdStep(stockArmed, stockArmKey);') > 0);
  assert.ok(posSubmit.indexOf('const step = holdStep(stockArmed, stockArmKey);') < posSubmit.indexOf('await logWaste('));
  assert.match(pos, /wasteButtonWords\(\{ verb: 'record', qty: stockQty, token: stockToken, item: stockItem\.unitItem, confirming: stockConfirming, choices: stockChoices \}\)/);
  assert.match(read('src/lib/stock/waste.js'), /select\('id, name, kind, base_unit, current_cost, on_hand'/, 'the POS list reads on hand');

  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(phone, /wasteOverWords\(\{ name: wasteItem\.name, qty: Number\(waste\.qty\), qtyBase: wasteBase, onHand: wasteItem\.on_hand, token: wasteToken, baseUnit: wasteItem\.base_unit \}\)/);
  const phoneLog = between(phone, 'const logWaste = async', "if (!pin) {");
  const phoneStep = phoneLog.indexOf('const step = holdStep(wasteArmed, wasteArmKey);');
  assert.ok(phoneStep > 0 && phoneStep < phoneLog.indexOf("await call('stock.waste'"));
  assert.match(phone, /wasteButtonWords\(\{ verb: 'log', qty: waste\.qty, token: wasteToken, item: wasteUnit, confirming: wasteConfirming, choices: wasteChoices \}\)/);
});

// ── B. the Unit never changes under a typed figure ──────────────────────────────────────────────────
test('B. End of day: a figure typed before Wastage read its items keeps the Unit it was typed in', () => {
  const row = { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: 900, made_today: 384, delivered_today: 0 };
  // before Wastage has read its items, the sheet knows only the base unit
  const before = { baseUnit: 'floz_us', formats: [], itemConversions: [], batch: null };
  const beforeChoices = wasteUnitChoices(before, { currency: 'USD' });
  const shown = lineToken(beforeChoices, null, 'floz_us');
  assert.equal(shown, 'floz_us');
  // the screens fix the Unit shown when a figure is typed; then the items arrive with the batch
  const afterChoices = wasteUnitChoices(SAUCE, { currency: 'USD' });
  assert.equal(bestWasteToken(afterChoices), BATCH_TOKEN);
  assert.equal(lineToken(afterChoices, shown, 'floz_us'), 'floz_us', 'the fixed Unit stays');
  const lines = closeDownWasteLines([row], { sauce: '100' }, () => ({ item: SAUCE, token: lineToken(afterChoices, shown, 'floz_us') }));
  assert.deepEqual(lines.map((l) => [l.unitToken, l.qtyBase]), [['floz_us', 100]], '100 fl oz, never 38,400');
  // a fixed Unit the list no longer holds falls back to the base unit, never to a bigger one
  assert.equal(lineToken(afterChoices, '@gone', 'floz_us'), 'floz_us');
  // nothing typed or picked yet: where the item opens, Batch for an item made in house (Peter, 15 Dec 2026;
  // round 3 had the base unit). A figure typed then fixes Batch, and the button says '1 Batch, 384 fl oz'
  assert.equal(lineToken(afterChoices, null, 'floz_us'), BATCH_TOKEN);
  assert.equal(lineToken(afterChoices, '', 'floz_us'), BATCH_TOKEN);

  const bo = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  assert.match(bo, /onChange=\{\(e\) => typeLeft\(id, e\.target\.value\)\}/);
  assert.match(bo, /const typeLeft = \(id, text\) => \{\n\s+setLeft\(\(m\) => \(\{ \.\.\.m, \[id\]: text \}\)\);\n\s+const now = tokenOf\(id\);\n\s+if \(now\) setUnitOf\(\(m\) => \(m\[id\] \? m : \{ \.\.\.m, \[id\]: now \}\)\);/);
  assert.match(bo, /const tokenOf = useCallback\(\(id\) => lineToken\(/);
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /onChange=\{\(e\) => typeLeft\(id, e\.target\.value\)\}/);
  assert.match(phone, /token: lineToken\(c\.choices, unitOf\[id\], c\.item\?\.baseUnit\)/);
});

test('B. Wastage keeps End of day shut until it has read the items, and tells the sheet when batch sizes did not load', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /<button onClick=\{\(\) => setCloseDown\(true\)\} disabled=\{loading\}[^\n]*>End of day<\/button>/);
  // review round 4: the two failures are told apart (the items not loading takes the packs out too)
  assert.match(bo, /<FreshCloseDown siteId=\{locId\} unitItemOf=\{unitItemOf\} currency=\{siteCurrency\} batchError=\{batchError\} itemsError=\{itemsError\}/);
  // a read that throws must not leave End of day shut for ever
  assert.match(bo, /\} catch \{\n[^\n]*\n\s+setItemsError\(true\); setBatchError\(true\); setLoading\(false\);/);
  const sheet = unmarkWords(read('src/backoffice/sections/stock/FreshCloseDown.jsx'));
  assert.match(sheet, /export default function FreshCloseDown\(\{[^}]*batchError = false, itemsError = false \}\)/);
  assert.match(sheet, /: batchError && <div[^\n]*>Batch sizes did not load, so Batch is not in the Unit lists\. Close this and open Wastage again to try again\.<\/div>\}/);
});

// ── C. every unit that converts, as Wastage offered before ─────────────────────────────────────────
test('C. the Unit list keeps every unit the old Wastage list offered that converts for the item', () => {
  const items = [
    { baseUnit: 'g', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'ml', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'floz_us', formats: [], itemConversions: [], batch: null },
    { baseUnit: 'each', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 100, toUnit: 'g' }], batch: null },
    { baseUnit: 'g', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 110, toUnit: 'g' }], batch: null },
    { baseUnit: 'ml', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'l', toQty: 920, toUnit: 'g' }], batch: null },
    SAUCE, MOZZ,
  ];
  for (const currency of ['GBP', 'USD', 'EUR']) {
    // what <UnitOptions> listed on Back Office Wastage before (a US site with the US units in its database)
    const before = unitPickList(currency, new Set(Object.keys(ALL_UNITS))).list.map((u) => u.code);
    for (const item of items) {
      const offered = new Set(wasteUnitChoices(item, { currency }).map((c) => c.token));
      for (const code of before) {
        let ok = true;
        try { toBase(1, code, item); } catch { ok = false; }
        if (ok) assert.ok(offered.has(code), `${currency} ${item.baseUnit}: ${code} converts and Wastage offered it, so it is still offered`);
        else assert.ok(!offered.has(code), `${currency} ${item.baseUnit}: ${code} does not convert`);
      }
    }
  }
  // the lemon of the finding: kept in each, 1 each = 100 g; kg and lb are back, said plainly
  const lemon = items[3];
  assert.deepEqual(labels(lemon, 'GBP'), ['each', 'dozen', 'g (100 g each)', 'kg (10 each)', 'mg (100,000 mg each)', 'oz (3.53 oz each)', 'lb (4.54 each)']);
  assert.deepEqual(labels(lemon, 'USD').slice(0, 5), ['each', 'dozen', 'g (100 g each)', 'oz (3.53 oz each)', 'lb (4.54 each)'], 'the units said at a US site first');
  assert.equal(wasteQtyBase(1, 'kg', lemon), 10);
  // the site's own units still come first
  assert.deepEqual(labels({ baseUnit: 'g' }, 'GBP').slice(0, 2), ['g', 'kg']);
  assert.deepEqual(labels({ baseUnit: 'oz' }, 'USD').slice(0, 2), ['oz', 'lb']);
});

// ── D. bridges read the way people say them; plurals ────────────────────────────────────────────────
test('D. a bridge to a smaller unit reads the way people say it, never a tiny fraction', () => {
  const dough = { baseUnit: 'each', kind: 'MADE', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 250, toUnit: 'g' }], batch: { yieldQty: 40, yieldUnit: 'each' } };
  assert.ok(labels(dough, 'GBP').includes('g (250 g each)'));
  const eggs = { baseUnit: 'each', formats: [{ id: 't', name: 'Tray', qtyInBase: 30 }], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 55, toUnit: 'g' }] };
  assert.deepEqual(labels(eggs, 'USD').slice(0, 5), ['Tray (30 each)', 'each', 'dozen', 'g (55 g each)', 'oz (1.94 oz each)']);
  const usLemon = { baseUnit: 'each', itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 4, toUnit: 'oz' }] };
  assert.ok(labels(usLemon, 'USD').includes('oz (4 oz each)'));
  const oil = { baseUnit: 'ml', itemConversions: [{ fromQty: 1, fromUnit: 'l', toQty: 920, toUnit: 'g' }] };
  assert.ok(labels(oil, 'GBP').includes('g (1.09 ml)'), '1 g is more than 1 ml: said as it is');
  assert.ok(labels(oil, 'GBP').includes('mg (920 mg per ml)'));
  const sauceG = { ...SAUCE, itemConversions: [{ fromQty: 1, fromUnit: 'floz_us', toQty: 30, toUnit: 'g' }] };
  assert.ok(labels(sauceG, 'USD').includes('g (30 g per fl oz)'));
  assert.ok(labels({ baseUnit: 'g', itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 110, toUnit: 'g' }] }, 'GBP').includes('each (110 g)'), 'the other way round reads as before');
  // the rule over every bridge choice of a weight or volume: the size never starts below 1
  for (const item of [dough, eggs, usLemon, oil, sauceG]) {
    for (const currency of ['GBP', 'USD']) {
      for (const c of wasteUnitChoices(item, { currency }).filter((x) => x.kind === 'bridge')) {
        const n = Number(String(c.label.match(/[(,]\s*([\d,.]+)/)?.[1] || '').replace(/,/g, ''));
        assert.ok(n >= 1, `${c.label}: a person says this number`);
        assert.equal(wasteQtyBase(1, c.token, item), c.oneBase, 'and it still books exactly');
      }
    }
  }
});

test('D. a count word is plural when the number is not 1; unit codes and pack names stay as they are', () => {
  assert.deepEqual(labels({ baseUnit: 'portion', kind: 'MADE', batch: { yieldQty: 20, yieldUnit: 'portion' } }, 'GBP')[0], 'Batch (20 portions)');
  assert.equal(amountWords(1, 'portion'), '1 portion');
  assert.equal(amountWords(2, 'cup_us'), '2 cups');
  assert.equal(amountWords(1, 'cup_us'), '1 cup');
  assert.equal(amountWords(24, 'each'), '24 each');
  assert.equal(amountWords(3, 'floz_us'), '3 fl oz');
  assert.equal(amountWords(2, 'dozen'), '2 dozen');
  assert.equal(unitWord('box', 2), 'boxes');
  assert.equal(unitWord('Batch', 2), 'Batches');
  assert.equal(unitWord('loaf', 3), 'loaves');
  assert.equal(unitWord('kg', 2), 'kg');
  assert.equal(unitWord('pcs', 2), 'pcs');
  assert.equal(unitWord('Bag (5 lb)', 2), 'Bag (5 lb)');
  assert.equal(unitWord('cup', 1), 'cup');
});

// ── E. the phone End of day line ────────────────────────────────────────────────────────────────────
test('E. the phone End of day line: every figure has its unit, and no raw float sum', () => {
  assert.equal(amountInUnit(1.1 + 2.2, 'kg', { baseUnit: 'kg' }), '3.3 kg', 'never 3.3000000000000003');
  assert.equal(amountInUnit(383.3333333333, 'floz_us', SAUCE), '383.33 fl oz');
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.doesNotMatch(phone, /\{\(Number\(r\.made_today\) \|\| 0\) \+ \(Number\(r\.delivered_today\) \|\| 0\)\} \{/, 'the raw sum is gone');
  assert.doesNotMatch(phone, /on hand \{Number\(r\.on_hand\) \|\| 0\}/, 'on hand always has its unit');
});

// ── F. the phone waste list when only the batch sizes or bridges did not load ───────────────────────
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function phoneSb(db, fail = new Set()) {
  const from = (table) => {
    const st = { filters: [], lo: 0, hi: null };
    const q = {
      select: () => q, order: () => q,
      eq: (k, v) => { st.filters.push([k, 'eq', v]); return q; },
      is: (k, v) => { st.filters.push([k, 'is', v]); return q; },
      in: (k, v) => { st.filters.push([k, 'in', v]); return q; },
      range: (a, b) => { st.lo = a; st.hi = b; return q; },
      then: (res, rej) => {
        if (fail.has(table)) return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }).then(res, rej);
        let rs = (db[table] || []).filter((r) => st.filters.every(([k, op, v]) => (op === 'eq' ? r[k] === v : op === 'in' ? v.includes(r[k]) : (r[k] ?? null) === v)));
        if (st.hi != null) rs = rs.slice(st.lo, st.hi + 1);
        return Promise.resolve({ data: rs, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from };
}
const L = U(1), SAUCE_ID = U(2), MOZZ_ID = U(3);
const phoneDb = () => ({
  inventory_items: [
    { id: SAUCE_ID, location_id: L, name: 'Tomato sauce', base_unit: 'floz_us', kind: 'MADE', on_hand: 900, is_tracked: true, archived_at: null },
    { id: MOZZ_ID, location_id: L, name: 'Mozzarella', base_unit: 'lb', kind: 'PURCHASED', on_hand: 12, is_tracked: true, archived_at: null },
  ],
  item_packaging_formats: [{ id: U(10), location_id: L, inventory_item_id: MOZZ_ID, name: 'Bag', qty_in_base: 5, is_count_default: true, is_purchase_default: false, archived_at: null }],
  inventory_item_conversions: [{ id: U(20), location_id: L, inventory_item_id: MOZZ_ID, from_qty: 1, from_unit: 'each', to_qty: 0.5, to_unit: 'lb', archived_at: null }],
  recipes: [{ id: U(30), location_id: L, output_item_id: SAUCE_ID, yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null }],
});

test('F. the phone waste list still lists every item when the batch sizes did not load, and says so', async () => {
  const r = await phoneItems(phoneSb(phoneDb(), new Set(['recipes'])), L, 0);
  assert.equal(r.error, undefined, 'the list never fails because of the batch sizes');
  const by = Object.fromEntries(r.items.map((i) => [i.name, i]));
  assert.equal(by['Tomato sauce'].batch, null);
  assert.equal(by['Tomato sauce'].batch_unread, true, 'a made item says its batch did not load');
  assert.equal(by.Mozzarella.batch_unread, undefined, 'a bought item has no batch to miss');
  assert.deepEqual(wasteUnitChoices(unitItemFromPhone(by.Mozzarella), { currency: 'USD' }).map((c) => c.label).slice(0, 3), ['Bag (5 lb)', 'lb', 'oz'], 'bought items waste as normal');
  assert.equal(bestWasteToken(wasteUnitChoices(unitItemFromPhone(by['Tomato sauce']), { currency: 'USD' })), 'floz_us', 'with no batch, the base unit: never a guess');
  assert.equal(by['Tomato sauce'].on_hand, 900, 'on hand rides along for the hold');
  // the unit bridges
  const b = await phoneItems(phoneSb(phoneDb(), new Set(['inventory_item_conversions'])), L, 0);
  const mozz = b.items.find((i) => i.name === 'Mozzarella');
  assert.equal(mozz.bridges_unread, true);
  assert.deepEqual(mozz.bridges, []);
  assert.deepEqual(b.items.find((i) => i.name === 'Tomato sauce').batch, { yield_qty: 384, yield_unit: 'floz_us' });
  // the close down list (manager-approve) gets the same flags
  const u = await unitsFor(phoneSb(phoneDb(), new Set(['recipes'])), L, [SAUCE_ID, MOZZ_ID]);
  assert.equal(u.error, undefined);
  assert.equal(u.byItem[SAUCE_ID].batch_unread, true);
  // a failed pack read is still an error, never "no packs"
  assert.ok((await phoneItems(phoneSb(phoneDb(), new Set(['item_packaging_formats'])), L, 0)).error);
  // the phone says it
  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(phone, /wasteItem\.batch_unread \? 'Batch sizes did not load, so Batch is not in the Unit list\.'/);
  assert.match(read('src/surfaces/manager/ManagerCloseDown.jsx'), /\(rows \|\| \[\]\)\.some\(\(r\) => r\.batch_unread\)/);
});

// ── G. the Wastage log ──────────────────────────────────────────────────────────────────────────────
test('G. the Wastage log never says the same amount twice', () => {
  assert.equal(wasteQtyWords({ qty: 2, unit: 'kg', qtyBase: 2000 }, 'g'), '2 kg');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'lb', qtyBase: 32 }, 'oz'), '2 lb');
  assert.equal(wasteQtyWords({ qty: 3, unit: 'l', qtyBase: 3000 }, 'ml'), '3 l');
  // when the amount off stock reads differently it is still said
  assert.equal(wasteQtyWords({ qty: 0.5, unit: 'kg', qtyBase: 500 }, 'g'), '0.5 kg, 500 g off stock');
  assert.equal(wasteQtyWords({ qty: 1, unit: 'qt_us', qtyBase: 32 }, 'floz_us'), '1 qt, 32 fl oz off stock');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'dozen', qtyBase: 24 }, 'each'), '2 dozen, 24 each off stock');
  // review round 4: 1 Batch already says its size, so it is not said again
  assert.equal(wasteQtyWords({ qty: 1, unit: 'Batch (384 fl oz)', qtyBase: 384 }, 'floz_us'), '1 Batch (384 fl oz)');
  assert.equal(wasteQtyWords({ qty: 0.5, unit: 'Batch (384 fl oz)', qtyBase: 192 }, 'floz_us'), '0.5 Batch (384 fl oz), 192 fl oz off stock');
  assert.equal(wasteQtyWords({ qty: 500, unit: 'g', qtyBase: 500 }, 'g'), '500 g', 'the base unit: as typed');
  assert.equal(wasteQtyWords({ qty: 4, unit: 'g', qtyBase: null }, null), '4 g', 'no item known: as typed');
  assert.match(read('src/backoffice/sections/Wastage.jsx'), /const qtyCell = \(w\) => wasteQtyWords\(w, /);
});

// ── H. the same first pack on every screen ──────────────────────────────────────────────────────────
test('H. with no count pack, every screen picks the same first pack whatever order it read the packs in', () => {
  const bottle = { id: 'f-2', name: 'Bottle', qtyInBase: 2000, createdAt: '2026-11-01' };
  const kase = { id: 'a-1', name: 'Case (6 x 2 l)', qtyInBase: 12000, createdAt: '2026-11-20' };
  const crate = { id: 'c-3', name: 'Crate', qtyInBase: 24000, createdAt: '2026-11-25' };
  const orders = [[bottle, kase, crate], [kase, crate, bottle], [crate, bottle, kase]];   // created_at, id, any
  const firsts = new Set();
  const lists = new Set();
  for (const packs of orders) {
    // Back Office (data.js shape), the POS (waste.js shape) and the phone (stockPhone shape)
    const bo = unitItemFromStock({ id: 'cola', baseUnit: 'ml', kind: 'PURCHASED', packaging: packs.map((p) => ({ ...p, isCountDefault: false, isPurchaseDefault: false })) });
    const phone = unitItemFromPhone({ base_unit: 'ml', kind: 'PURCHASED', packs: packs.map((p) => ({ id: p.id, name: p.name, qty: p.qtyInBase, is_count_default: false, is_purchase_default: false })) });
    for (const item of [bo, phone]) {
      const choices = wasteUnitChoices(item, { currency: 'GBP' });
      firsts.add(bestWasteToken(choices));
      lists.add(choices.map((c) => c.token).join(','));
    }
  }
  assert.deepEqual([...firsts], ['@f-2'], 'the smallest pack, Bottle (2 l), on every screen');
  assert.equal(lists.size, 1, 'the whole list reads the same on every screen');
  // the purchase default comes before the smallest; the count default before both
  const withBuy = { baseUnit: 'ml', formats: [{ ...bottle }, { ...kase, isPurchaseDefault: true }] };
  assert.deepEqual(packsInOrder(withBuy).map((p) => p.id), ['a-1', 'f-2']);
  const withCount = { baseUnit: 'ml', formats: [{ ...bottle }, { ...kase, isPurchaseDefault: true }, { ...crate, isCountDefault: true }] };
  assert.deepEqual(packsInOrder(withCount).map((p) => p.id), ['c-3', 'a-1', 'f-2']);
  // two packs marked as the count pack (old data): still the same pick on every screen
  const two = [{ ...bottle, isCountDefault: true }, { ...kase, isCountDefault: true }];
  assert.equal(packsInOrder({ baseUnit: 'ml', formats: two })[0].id, packsInOrder({ baseUnit: 'ml', formats: [...two].reverse() })[0].id);
  // every reader carries the purchase default
  assert.match(read('src/lib/stock/waste.js'), /'id, inventory_item_id, name, qty_in_base, is_count_default, is_purchase_default'/);
  assert.match(read('supabase/functions/_shared/stockPhone.js'), /\.select\('id, inventory_item_id, name, qty_in_base, is_count_default, is_purchase_default'\)/);
  assert.match(read('supabase/functions/_shared/stockPhone.js'), /is_purchase_default: p\.is_purchase_default === true/);
});
