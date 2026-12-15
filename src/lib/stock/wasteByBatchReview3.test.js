// src/lib/stock/wasteByBatchReview3.test.js
//
// Waste by batch, review round 3 (14 Dec 2026). One test per confirmed finding, so each would be
// caught again:
//   1. With on hand 0 or below, the hold no longer stops every Batch or pack waste: only a figure that
//      reads like one typed in the base unit is held, and the words do not blame the Unit.
//   2. End of day started every line on the base unit. Since Peter's decision of 15 Dec 2026 a made
//      item's line opens on Batch and a bought item's on its base unit; the base unit picked books
//      exactly as before, and Book says what comes off stock (Back Office and the phone).
//   3. The phone waste list is its own (stock.items), never a paused count's sheet rows.
//   4. The POS and phone logged messages say the amount once when it reads the same.
//   5. A failed POS stock item read never also says 'No stock items found.'.
//   6. The phone End of day says when the packs or units did not load (units_unread).
//   7. A double tap or double click never books a held waste (holdStep, all five screens).
//   8. A figure typed for one item is never carried to the next (Wastage and the phone).
//   9. The phone checks the next waste against the on hand left after the last one.
//  10. On Wastage a Unit the list no longer holds falls back to the base unit, never to a pack.
// Every case is the same at a one site company and a many site one, UK and US: the rules are pure and
// take the site's currency; the screens are the same for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BATCH_TOKEN, CONFIRM_GAP_MS, NONE_THERE_MOST, wasteUnitChoices, bestWasteToken, lineToken, wasteQtyBase, closeDownWasteLines,
  closeDownHold, closeDownOverWords, wasteOverWords, wasteLoggedWords, wasteQtyWords, unitItemFromPhone, holdStep, armedFor,
  closeDownButtonWords,
} from './wasteUnits.js';
import { closeDownLines } from '../manager/kitchen.js';
import { afterWaste } from '../manager/stockPhone.js';
import { unitsFor, closeDownWithUnits, sheet as phoneSheet, items as phoneItems } from '../../../supabase/functions/_shared/stockPhone.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const between = (src, from, to) => { const a = src.indexOf(from); const b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} ... ${to}`); return src.slice(a, b); };

const SAUCE = { baseUnit: 'floz_us', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 384, yieldUnit: 'floz_us' } };
const MOZZ = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }], itemConversions: [], batch: null };
const DOUGH = { baseUnit: 'each', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 24, yieldUnit: 'each' } };
const COLESLAW = { baseUnit: 'g', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 5000, yieldUnit: 'g' } };
const FLOUR = { baseUnit: 'kg', kind: 'PURCHASED', formats: [], itemConversions: [], batch: null };

// ── 1. none on hand ──────────────────────────────────────────────────────────────────────────────────
test('1. on hand 0 or below: 1 Batch or 1 pack logs at once; only a figure that reads like a base unit one is held', () => {
  const sauce = (qty, onHand) => wasteOverWords({ name: 'Tomato sauce', qty, qtyBase: wasteQtyBase(qty, BATCH_TOKEN, SAUCE), onHand, token: BATCH_TOKEN, baseUnit: 'floz_us' });
  for (const onHand of [0, -120, '0']) {
    assert.equal(sauce(1, onHand), null, `1 Batch at on hand ${onHand}: logged at once`);
    assert.equal(sauce(0.5, onHand), null);
    assert.equal(sauce(NONE_THERE_MOST, onHand), null, '2 batches still reads like batches');
  }
  // a figure that reads like fl oz typed against Batch is still held, and the words do not blame the Unit
  const held = sauce(200, -120);
  assert.equal(held, 'That is 76,800 fl oz of Tomato sauce. On hand shows none, so check the figure.');
  assert.doesNotMatch(held, /Check the Unit/);
  assert.equal(sauce(3, 0), 'That is 1,152 fl oz of Tomato sauce. On hand shows none, so check the figure.');
  // a pack of a bought item: the same
  assert.equal(wasteOverWords({ name: 'Mozzarella', qty: 1, qtyBase: 5, onHand: 0, token: '@bag', baseUnit: 'lb' }), null);
  assert.ok(wasteOverWords({ name: 'Mozzarella', qty: 12, qtyBase: 60, onHand: -3, token: '@bag', baseUnit: 'lb' }));
  // a smaller unit than the base unit can never book many times too much: never held with none on hand
  assert.equal(wasteOverWords({ name: 'Flour', qty: 500, qtyBase: 0.5, onHand: 0, token: 'g', baseUnit: 'kg' }), null, '500 g of a kg item logs at once, as before');
  assert.equal(wasteOverWords({ name: 'Flour', qty: 500, qtyBase: 0.5, onHand: -2, token: 'g', baseUnit: 'kg' }), null);
  // the base unit is never held; on hand above 0 works as before; a figure not known keeps the old hold
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qty: 5000, qtyBase: 5000, onHand: -120, token: 'floz_us', baseUnit: 'floz_us' }), null);
  assert.equal(wasteOverWords({ name: 'Tomato sauce', qty: 3, qtyBase: 1152, onHand: 900, token: BATCH_TOKEN, baseUnit: 'floz_us' }),
    'That is 1,152 fl oz of Tomato sauce, more than the 900 fl oz on hand. Check the Unit.');
  assert.ok(wasteOverWords({ name: 'Tomato sauce', qtyBase: 384, onHand: 0, token: BATCH_TOKEN, baseUnit: 'floz_us' }), 'no figure given: held, as before');
  // End of day: the same rule when nothing is on hand and nothing came in today
  const none = { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: -50, made_today: 0, delivered_today: 0 };
  assert.equal(closeDownOverWords(none, BATCH_TOKEN, 384, 1), null);
  assert.equal(closeDownOverWords(none, BATCH_TOKEN, 76800, 200), '76,800 fl oz off stock. None is on hand or came in today, so check the figure.');
  // the hold of a held line reads the figure typed
  assert.deepEqual(closeDownHold([none], () => ({ token: BATCH_TOKEN, qtyBase: 384, qty: 1 })).over, []);
  assert.equal(closeDownHold([none], () => ({ token: BATCH_TOKEN, qtyBase: 76800, qty: 200 })).over.length, 1);
  // every screen sends the figure typed to the hold
  assert.match(read('src/backoffice/sections/Wastage.jsx'), /wasteOverWords\(\{ name: row\.item\.name, qty: Number\(row\.qty\),/);
  assert.match(read('src/components/PosWasteModal.jsx'), /wasteOverWords\(\{ name: stockItem\.name, qty: Number\(stockQty\),/);
  assert.match(read('src/surfaces/manager/ManagerStock.jsx'), /wasteOverWords\(\{ name: wasteItem\.name, qty: Number\(waste\.qty\),/);
  assert.match(read('src/backoffice/sections/stock/FreshCloseDown.jsx'), /return l \? \{ token: l\.unitToken, qtyBase: l\.qtyBase, qty: l\.qty \} : null;/);
  assert.match(read('src/surfaces/manager/ManagerCloseDown.jsx'), /qtyBase: l\.qty_base, qty: typedBase\(typed\[id\]\) \}/);
});

// ── 2. End of day: where a line opens ───────────────────────────────────────────────────────────────
// Round 3 started every line on the base unit. Peter's decision (15 Dec 2026, "A is better they might
// not know what the batch size is"): a line of an item made in house opens on Batch, a bought item's on
// its base unit as before. Batch first is made safe by Book saying what comes off stock and by the hold.
const ROWS = [
  { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: 100, made_today: 768, delivered_today: 0 },
  { inventory_item_id: 'mozz', name: 'Fresh mozzarella', unit: 'lb', on_hand: 12, made_today: 0, delivered_today: 50 },
  { inventory_item_id: 'dough', name: 'Pizza dough ball', unit: 'each', on_hand: 5, made_today: 192, delivered_today: 0 },
  { inventory_item_id: 'slaw', name: 'Coleslaw', unit: 'g', on_hand: 900, made_today: 10000, delivered_today: 0 },
];
const ITEMS = { sauce: SAUCE, mozz: MOZZ, dough: DOUGH, slaw: COLESLAW };

for (const currency of ['USD', 'GBP']) {
  test(`2. End of day (${currency}): a made item's line opens on Batch, a bought item's on its base unit; the base unit picked books exactly as before`, () => {
    // the screens' rule: the Unit picked or fixed, else lineToken with nothing fixed (startToken)
    const unitFor = (picked = {}) => (id) => {
      const item = ITEMS[id];
      return { item, token: lineToken(wasteUnitChoices(item, { currency }), picked[id], item.baseUnit) };
    };
    const start = unitFor();
    assert.deepEqual(ROWS.map((r) => start(r.inventory_item_id).token), [BATCH_TOKEN, 'lb', BATCH_TOKEN, BATCH_TOKEN], 'made in house: Batch; bought: the base unit, as before');
    const typed = { sauce: '1', mozz: '2', dough: '0.5', slaw: '400' };
    // Back Office: 1 tub of sauce, 2 lb, half a batch of dough; '400' on a Batch of slaw is 2,000,000 g
    const bo = closeDownWasteLines(ROWS, typed, start);
    assert.deepEqual(bo.map((l) => [l.inventoryItemId, l.unitToken, l.qtyBase]), [['sauce', BATCH_TOKEN, 384], ['mozz', 'lb', 2], ['dough', BATCH_TOKEN, 12], ['slaw', BATCH_TOKEN, 2000000]]);
    // ... which is held for a second press, with words that say what it is; the rest book at once
    const hold = closeDownHold(ROWS, (id) => { const l = bo.find((x) => x.inventoryItemId === id); return l && { token: l.unitToken, qtyBase: l.qtyBase, qty: l.qty }; });
    assert.deepEqual(hold.over.map((o) => [o.id, o.words]), [['slaw', '2,000 kg off stock is more than the 10 kg made or delivered today. Check the Unit.']]);
    // the phone sends the same
    assert.deepEqual(closeDownLines(ROWS, typed, start).map((l) => [l.inventory_item_id, l.qty_base]), [['sauce', 384], ['mozz', 2], ['dough', 12], ['slaw', 2000000]]);
    // Book says what comes off stock: one line by name, more by how many (each line says its own)
    const one = closeDownWasteLines(ROWS, { sauce: '1' }, start);
    assert.equal(closeDownButtonWords(one.map((l) => ({ qty: l.qty, token: l.unitToken, item: ITEMS[l.inventoryItemId], name: l.name }))), 'Book 1 Batch, 384 fl oz of Tomato sauce');
    // review fix, round 6: more lines name every line not in its base unit, and count the rest
    assert.equal(closeDownButtonWords(bo.map((l) => ({ qty: l.qty, token: l.unitToken, item: ITEMS[l.inventoryItemId], name: l.name })), true), 'Book anyway, 4 lines: 1 Batch, 384 fl oz of Tomato sauce; 0.5 Batch, 12 each of Pizza dough ball; 400 Batches, 2,000 kg of Coleslaw; and 1 more line');
    // the base unit picked from the list books exactly what the sheet booked before waste by batch
    const base = unitFor({ sauce: 'floz_us', dough: 'each', slaw: 'g' });
    const old = { sauce: '2', mozz: '2', dough: '5', slaw: '400' };
    assert.deepEqual(closeDownWasteLines(ROWS, old, base).map((l) => [l.unitToken, l.qtyBase]), [['floz_us', 2], ['lb', 2], ['each', 5], ['g', 400]]);
    assert.deepEqual(closeDownLines(ROWS, old, base), [
      { inventory_item_id: 'sauce', qty_base: 2 }, { inventory_item_id: 'mozz', qty_base: 2 },
      { inventory_item_id: 'dough', qty_base: 5 }, { inventory_item_id: 'slaw', qty_base: 400 },
    ]);
    assert.equal(closeDownButtonWords(closeDownWasteLines(ROWS, { dough: '5' }, base).map((l) => ({ qty: l.qty, token: l.unitToken, item: ITEMS[l.inventoryItemId], name: l.name }))), 'Book 5 each of Pizza dough ball');
  });
}

test('2. End of day screens take the line Unit from lineToken, never the best choice', () => {
  const bo = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  assert.match(bo, /const tokenOf = useCallback\(\(id\) => lineToken\(choicesBy\[id\]\?\.choices \|\| \[\], unitOf\[id\], choicesBy\[id\]\?\.item\?\.baseUnit\)/);
  assert.doesNotMatch(bo, /bestWasteToken/, 'Back Office End of day never starts a bought item on a pack');
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /token: lineToken\(c\.choices, unitOf\[id\], c\.item\?\.baseUnit\)/);
  assert.doesNotMatch(phone, /bestWasteToken/, 'the phone End of day never starts a bought item on a pack');
  // lineToken: nothing fixed is where the item opens (Batch for made in house); a fixed Unit in the list
  // stays; one that left falls back to the base unit, never to Batch
  const choices = wasteUnitChoices(SAUCE, { currency: 'USD' });
  assert.equal(lineToken(choices, null, 'floz_us'), BATCH_TOKEN);
  assert.equal(lineToken(choices, '', 'floz_us'), BATCH_TOKEN);
  assert.equal(lineToken(choices, 'floz_us', 'floz_us'), 'floz_us', 'the base unit picked stays');
  assert.equal(lineToken(choices, BATCH_TOKEN, 'floz_us'), BATCH_TOKEN);
  assert.equal(lineToken(choices, '@gone', 'floz_us'), 'floz_us');
  assert.equal(lineToken([], null, 'floz_us'), null, 'no list: nothing (the line then books in the base unit)');
  // a bought item with a pack opens on its base unit, never the pack
  assert.equal(lineToken(wasteUnitChoices(MOZZ, { currency: 'USD' }), null, 'lb'), 'lb');
});

// ── 3. the phone waste list is its own ──────────────────────────────────────────────────────────────
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function phoneSb(db, fail = new Set()) {
  const from = (table) => {
    const st = { filters: [], lo: 0, hi: null, single: false };
    const q = {
      select: () => q, order: () => q,
      eq: (k, v) => { st.filters.push([k, 'eq', v]); return q; },
      is: (k, v) => { st.filters.push([k, 'is', v]); return q; },
      in: (k, v) => { st.filters.push([k, 'in', v]); return q; },
      range: (a, b) => { st.lo = a; st.hi = b; return q; },
      maybeSingle: () => { st.single = true; return q; },
      then: (res, rej) => {
        if (fail.has(table)) return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }).then(res, rej);
        let rs = (db[table] || []).filter((r) => st.filters.every(([k, op, v]) => (op === 'eq' ? r[k] === v : op === 'in' ? v.includes(r[k]) : (r[k] ?? null) === v)));
        if (st.hi != null) rs = rs.slice(st.lo, st.hi + 1);
        return Promise.resolve({ data: st.single ? rs[0] || null : rs, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from };
}
const L = U(1), SAUCE_ID = U(2), MOZZ_ID = U(3), COUNT_ID = U(40);
const phoneDb = () => ({
  inventory_items: [
    { id: SAUCE_ID, location_id: L, name: 'Tomato sauce', base_unit: 'floz_us', kind: 'MADE', on_hand: 900, is_tracked: true, archived_at: null },
    { id: MOZZ_ID, location_id: L, name: 'Mozzarella', base_unit: 'lb', kind: 'PURCHASED', on_hand: 12, is_tracked: true, archived_at: null },
  ],
  item_packaging_formats: [
    { id: U(10), location_id: L, inventory_item_id: MOZZ_ID, name: 'Bag', qty_in_base: 5, is_count_default: true, is_purchase_default: false, archived_at: null },
    { id: U(11), location_id: L, inventory_item_id: MOZZ_ID, name: 'Case', qty_in_base: 30, is_count_default: false, is_purchase_default: true, archived_at: null },
  ],
  inventory_item_conversions: [],
  recipes: [{ id: U(30), location_id: L, output_item_id: SAUCE_ID, yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null }],
  stock_counts: [{ id: COUNT_ID, location_id: L, status: 'open', storage_area: 'all', started_at: '2026-12-14T08:00:00Z', name: 'Morning' }],
  stock_count_lines: [],
});

test('3. the phone waste list is stock.items, never a paused count\'s sheet rows (which have no Batch, packs or on hand)', async () => {
  // why: a count's sheet rows cannot stand in for the waste list
  const sheetRows = (await phoneSheet(phoneSb(phoneDb()), L, COUNT_ID, 0)).items;
  const sauceRow = sheetRows.find((r) => r.name === 'Tomato sauce');
  assert.equal(sauceRow.on_hand, undefined, 'a sheet row has no on hand');
  assert.ok(!wasteUnitChoices(unitItemFromPhone(sauceRow), { currency: 'USD' }).some((c) => c.token === BATCH_TOKEN), 'and no Batch');
  const wasteRows = (await phoneItems(phoneSb(phoneDb()), L, 0)).items;
  const sauce = wasteRows.find((r) => r.name === 'Tomato sauce');
  assert.equal(sauce.on_hand, 900);
  assert.equal(bestWasteToken(wasteUnitChoices(unitItemFromPhone(sauce), { currency: 'USD' })), BATCH_TOKEN);
  assert.deepEqual(wasteUnitChoices(unitItemFromPhone(wasteRows.find((r) => r.name === 'Mozzarella')), { currency: 'USD' }).slice(0, 2).map((c) => c.label), ['Bag (5 lb)', 'Case (30 lb)']);
  // the screen: Log waste reads its own list, whatever a count left in the sheet's
  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  const load = between(phone, 'const loadWasteItems = async', 'const list =');
  assert.match(load, /if \(wasteItems\.length\) return;/);
  assert.match(load, /call\('stock\.items', 'items', \{ offset \}\)/);
  assert.match(load, /setWasteItems\(all\)/);
  assert.doesNotMatch(load, /items\.length\)|setItems\(/, 'never the count sheet rows');
  assert.match(phone, /const list = mode === 'waste' \? wasteItems : items;/);
  assert.match(phone, /const hit = findByCode\(list, search\);/);
  assert.match(phone, /return q \? list\.filter\(/);
  assert.match(phone, /<button onClick=\{\(\) => \{ setMode\('waste'\); loadWasteItems\(\); \}\}/);
  assert.doesNotMatch(phone, /loadItems\(/);
});

// ── 4. the logged messages ──────────────────────────────────────────────────────────────────────────
test('4. the POS and phone logged messages say the amount once when it reads the same', () => {
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'kg', qtyBase: 2 }, 'kg', 'Flour'), '2 kg of Flour');
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'kg', qtyBase: 2000 }, 'g', 'Flour'), '2 kg of Flour');
  assert.equal(wasteLoggedWords({ qty: 500, unit: 'g', qtyBase: 500 }, 'g', 'Flour'), '500 g of Flour');
  assert.equal(wasteLoggedWords({ qty: 200, unit: 'floz_us', qtyBase: 200 }, 'floz_us', 'Tomato sauce'), '200 fl oz of Tomato sauce');
  assert.equal(wasteLoggedWords({ qty: 3, unit: 'each', qtyBase: 3 }, 'each', 'Lemons'), '3 each of Lemons');
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'lb', qtyBase: 32 }, 'oz', 'Mozzarella'), '2 lb of Mozzarella');
  // when the amount off stock reads differently it is said once, after the name
  // round 4: 1 Batch already says its size, so the size is not said again
  assert.equal(wasteLoggedWords({ qty: 1, unit: 'Batch (384 fl oz)', qtyBase: 384 }, 'floz_us', 'Tomato sauce'), '1 Batch (384 fl oz) of Tomato sauce');
  assert.equal(wasteLoggedWords({ qty: 2, unit: 'Batch (384 fl oz)', qtyBase: 768 }, 'floz_us', 'Tomato sauce'), '2 Batches (384 fl oz) of Tomato sauce, 768 fl oz off stock');
  assert.equal(wasteLoggedWords({ qty: 0.5, unit: 'kg', qtyBase: 500 }, 'g', 'Flour'), '0.5 kg of Flour, 500 g off stock');
  // the log keeps its own words
  assert.equal(wasteQtyWords({ qty: 2, unit: 'kg', qtyBase: 2000 }, 'g'), '2 kg');
  for (const [f, start, end] of [['src/components/PosWasteModal.jsx', 'const submitStock = async', 'const submit = async'], ['src/surfaces/manager/ManagerStock.jsx', 'const logWaste = async', 'if (!pin) {']]) {
    const part = between(read(f), start, end);
    assert.match(part, /wasteLoggedWords\(\{ qty: /, `${f}: the message uses the one rule`);
    assert.doesNotMatch(part, /came off stock/, `${f}: never the amount twice`);
  }
});

// ── 5. a failed POS stock item read ─────────────────────────────────────────────────────────────────
test('5. a failed POS stock item read says only that it did not load, never "No stock items found."', () => {
  const pos = read('src/components/PosWasteModal.jsx');
  const stockPart = between(pos, "{mode === 'stock' && (", "{mode === 'menu' && (<>");
  const gate = stockPart.indexOf('{stockFailed && !stockItem ? null : !stockItem ? (');
  assert.ok(gate > 0, 'a failed read hides the search box and its list');
  assert.ok(stockPart.indexOf('Stock items did not load, close and try again') < gate, 'the red line is said above it');
  assert.ok(stockPart.indexOf("'No stock items found.'") > gate, '"No stock items found." only after a read that worked');
  assert.ok(stockPart.indexOf("'Search the stock items…'") > gate);
});

// ── 6. the phone End of day when the units did not load ─────────────────────────────────────────────
test('6. the phone End of day says when the packs or units did not load, never a short Unit list with no words', async () => {
  const rows = [
    { inventory_item_id: SAUCE_ID, name: 'Tomato sauce', unit: 'floz_us', made_today: 768, delivered_today: 0, on_hand: 900 },
    { inventory_item_id: MOZZ_ID, name: 'Mozzarella', unit: 'lb', made_today: 0, delivered_today: 10, on_hand: 12 },
  ];
  for (const table of ['item_packaging_formats', 'inventory_items']) {
    const units = await unitsFor(phoneSb(phoneDb(), new Set([table])), L, rows.map((r) => r.inventory_item_id));
    assert.ok(units.error, `${table} failed: an error, never "no packs"`);
    const out = closeDownWithUnits(rows, units);
    assert.ok(out.every((r) => r.units_unread === true), 'every row says its units did not load');
    assert.deepEqual(out.map((r) => r.made_today), [768, 0], 'the rows still list');
    // the lines still book in the base unit (no batch size read, so no Batch to open on)
    const item = unitItemFromPhone(out[0]);
    assert.equal(lineToken(wasteUnitChoices(item, { currency: 'USD' }), null, item.baseUnit), 'floz_us');
  }
  const ok = closeDownWithUnits(rows, await unitsFor(phoneSb(phoneDb()), L, rows.map((r) => r.inventory_item_id)));
  assert.ok(ok.every((r) => !r.units_unread));
  assert.deepEqual(ok[0].batch, { yield_qty: 384, yield_unit: 'floz_us' });
  assert.deepEqual(ok[1].packs.map((p) => p.name), ['Bag', 'Case']);
  // manager-approve uses it, and the phone says it
  const fn = read('supabase/functions/manager-approve/index.ts');
  assert.match(fn, /res = \{ data: \{ day, rows: stockPhone\.closeDownWithUnits\(res\.data\.rows, units\) \} \};/);
  assert.doesNotMatch(fn, /if \(!units\.error\) res = /, 'a failed read is never dropped without a word');
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /\(rows \|\| \[\]\)\.some\(\(r\) => r\.units_unread \|\| r\.bridges_unread\)/);
  assert.match(phone, /'The packs and batch sizes did not load, so Batch and the packs are not in the Unit lists\.'/);
});

// ── 7. a double tap never books a held waste ────────────────────────────────────────────────────────
test('7. holdStep: two presses in a row without a pause never book a held waste; a later press does', () => {
  // the screens' press handler, with the clock passed in
  const screen = () => {
    let armed = null;
    const booked = [];
    const press = (key, now) => {
      const step = holdStep(armed, key, now);
      if (step === 'arm') { armed = { key, at: now }; return 'held'; }
      if (step === 'wait') return 'ignored';
      booked.push(key);
      return 'booked';
    };
    return { press, booked, armed: () => armed };
  };
  const s = screen();
  assert.equal(s.press('sauce|#batch|76800', 1000), 'held');
  assert.equal(s.press('sauce|#batch|76800', 1060), 'ignored', 'a double tap 60 ms later');
  assert.equal(s.press('sauce|#batch|76800', 1120 + 0), 'ignored', 'and a third');
  assert.equal(s.press('sauce|#batch|76800', 1000 + CONFIRM_GAP_MS - 1), 'ignored');
  assert.deepEqual(s.booked, [], 'nothing booked by a double tap');
  assert.equal(armedFor(s.armed(), 'sauce|#batch|76800'), true, 'the button now says Log anyway');
  assert.equal(s.press('sauce|#batch|76800', 1000 + CONFIRM_GAP_MS), 'booked', 'a press the person meant books it');
  // a changed figure holds again; nothing held books at once
  const t = screen();
  assert.equal(t.press('k1', 0), 'held');
  assert.equal(t.press('k2', 5000), 'held', 'another figure is held again');
  assert.equal(t.press(null, 5010), 'booked', 'nothing held: books at once, as before');
  assert.equal(armedFor(null, 'k'), false);
  assert.equal(armedFor({ key: 'k', at: 0 }, null), false);
  assert.ok(CONFIRM_GAP_MS >= 1000 && CONFIRM_GAP_MS <= 2000);

  // all five screens: the step is taken before anything is written, 'wait' returns, the arm saves the time
  const screens = [
    ['src/backoffice/sections/Wastage.jsx', 'const submit = async', 'return (', 'const step = holdStep(armed, armKey);', 'await logWaste('],
    ['src/components/PosWasteModal.jsx', 'const submitStock = async', 'const submit = async', 'const step = holdStep(stockArmed, stockArmKey);', 'await logWaste('],
    ['src/surfaces/manager/ManagerStock.jsx', 'const logWaste = async', 'if (!pin) {', 'const step = holdStep(wasteArmed, wasteArmKey);', "await call('stock.waste'"],
    ['src/backoffice/sections/stock/FreshCloseDown.jsx', 'const book = async', 'const dirty =', 'const step = holdStep(armed, hold.over.length ? hold.key : null);', 'await logCloseDownWaste('],
    ['src/surfaces/manager/ManagerCloseDown.jsx', 'const book = async', 'if (!pin) return', 'const step = holdStep(armed, hold.over.length ? hold.key : null);', "await managerApprove(loc, pin, 'waste.closedown'"],
  ];
  for (const [f, from, to, step, write] of screens) {
    const src = read(f);
    const part = between(src, from, to);
    const at = part.indexOf(step);
    assert.ok(at >= 0, `${f}: the hold uses holdStep`);
    assert.ok(at < part.indexOf(write), `${f}: before anything is written`);
    assert.match(part, /if \(step === 'arm'\) \{ ?\n?\s*set\w*Armed\(\{ key: [\w.]+, at: Date\.now\(\) \}\);/, `${f}: arming saves when`);
    // round 4: a double tap books nothing, and says why (never a dead button)
    // round 5: the phone End of day keeps which held lines it was, and says the words by its button
    assert.match(part, /if \(step === 'wait'\) \{ ((showToast\?\.|setErr)\(holdWaitWords\('(log|record|book)'\)(, 'info')?\)|setWaitKey\(hold\.key\)); return; \}/, `${f}: a double tap does nothing but say why`);
    assert.match(src, /armedFor\(/, `${f}: the button says 'anyway' only for the waste held`);
  }
});

// ── 8. a figure is never carried to the next item ───────────────────────────────────────────────────
test('8. picking or clearing an item clears the figure, on Wastage and the phone (the POS sets 1, as before)', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /const pick = \(it\) => \{ setRow\(r => \(\{ \.\.\.r, item: it, qty: '', unit: /);
  assert.match(bo, /<button onClick=\{\(\) => \{ setRow\(r => \(\{ \.\.\.r, item: null, qty: '' \}\)\); setArmed\(null\); \}\}/);
  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  // round 4: and clear any words left from the last waste ('Not logged yet. ...')
  assert.match(phone, /onClick=\{\(\) => \{ setWasteItem\(i\); setWaste\(\(w\) => \(\{ \.\.\.w, qty: '', unit: null \}\)\); setWasteArmed\(null\); setErr\(''\); \}\}/);
  assert.match(phone, /onClick=\{\(\) => \{ setWasteItem\(null\); setWastePin\(null\); setWaste\(\(w\) => \(\{ \.\.\.w, qty: '', unit: null \}\)\); setWasteArmed\(null\); setErr\(''\); \}\}[^\n]*>Cancel<\/button>/);
  assert.match(read('src/components/PosWasteModal.jsx'), /const pickStock = \(i\) => \{ setStockItem\(i\); setStockQ\(''\); setStockQty\('1'\);/);
  // why it matters: '5' carried from Mozzarella (lb) to Tomato sauce would read as 5 batches
  assert.equal(wasteQtyBase(5, bestWasteToken(wasteUnitChoices(SAUCE, { currency: 'USD' })), SAUCE), 1920);
});

// ── 9. the phone checks against what is left ─────────────────────────────────────────────────────────
test('9. after a waste the phone checks the next one against the on hand left', () => {
  let list = [
    { id: 'sauce', name: 'Tomato sauce', base_unit: 'floz_us', on_hand: 900 },
    { id: 'mozz', name: 'Mozzarella', base_unit: 'lb', on_hand: null },
  ];
  const over = (it, qty) => wasteOverWords({ name: it.name, qty, qtyBase: wasteQtyBase(qty, BATCH_TOKEN, SAUCE), onHand: it.on_hand, token: BATCH_TOKEN, baseUnit: it.base_unit });
  for (let n = 1; n <= 2; n += 1) {
    const it = list.find((i) => i.id === 'sauce');
    assert.equal(over(it, 1), null, `batch ${n} of 2.34: logged at once`);
    list = afterWaste(list, 'sauce', 384);
  }
  assert.equal(list.find((i) => i.id === 'sauce').on_hand, 132);
  assert.equal(over(list.find((i) => i.id === 'sauce'), 1), 'That is 384 fl oz of Tomato sauce, more than the 132 fl oz on hand. Check the Unit.', 'the third batch is held');
  assert.equal(list.find((i) => i.id === 'mozz').on_hand, null, 'another item, and an on hand not known, are untouched');
  assert.deepEqual(afterWaste(list, 'mozz', 5).find((i) => i.id === 'mozz').on_hand, null);
  assert.deepEqual(afterWaste(null, 'x', 1), []);
  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  const log = between(phone, 'const logWaste = async', 'if (!pin) {');
  const done = log.indexOf('setWasteItems((all) => afterWaste(all, wastedId, base));');
  assert.ok(done > log.indexOf('if (!r?.ok)'), 'only once the waste is logged');
});

// ── 10. a Unit that leaves the Wastage list ─────────────────────────────────────────────────────────
test('10. Wastage: a Unit the list no longer holds falls back to the base unit, never to a pack', () => {
  const tub = { ...SAUCE, formats: [{ id: 'tub', name: 'Tub', qtyInBase: 500 }] };
  const noBatch = { ...tub, batch: null };   // a reload whose batch read failed
  const before = wasteUnitChoices(tub, { currency: 'USD' });
  assert.equal(bestWasteToken(before), BATCH_TOKEN);
  const after = wasteUnitChoices(noBatch, { currency: 'USD' });
  assert.equal(bestWasteToken(after), '@tub', 'the first choice is now a pack');
  assert.equal(lineToken(after, BATCH_TOKEN, 'floz_us'), 'floz_us', 'the fixed Batch falls back to the base unit');
  assert.equal(lineToken(after, '@tub', 'floz_us'), '@tub', 'a Unit still in the list stays');
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.match(bo, /const unitNow = row\.item \? lineToken\(choices, row\.unit, row\.item\.baseUnit\) : row\.unit;/);
  assert.doesNotMatch(bo, /bestWasteToken\(choices\) \|\| row\.unit/);
  // the bought item at a UK and a US site: the base unit is always in the list to fall back to
  for (const currency of ['GBP', 'USD']) assert.ok(wasteUnitChoices(FLOUR, { currency }).some((c) => c.token === 'kg'));
});

// ── the new words: plain, no dash, no till ──────────────────────────────────────────────────────────
test('the new words: no dash, no till', () => {
  const words = [
    wasteOverWords({ name: 'X', qty: 200, qtyBase: 76800, onHand: 0, token: BATCH_TOKEN, baseUnit: 'floz_us' }),
    closeDownOverWords({ unit: 'floz_us', on_hand: 0 }, BATCH_TOKEN, 76800, 200),
    wasteLoggedWords({ qty: 1, unit: 'Batch (384 fl oz)', qtyBase: 384 }, 'floz_us', 'X'),
  ];
  for (const w of words) assert.doesNotMatch(w, /[–—]|\btill\b/i, w);
  for (const f of ['src/surfaces/manager/ManagerCloseDown.jsx', 'src/surfaces/manager/ManagerStock.jsx', 'src/backoffice/sections/stock/FreshCloseDown.jsx', 'src/lib/manager/stockPhone.js', 'supabase/functions/_shared/stockPhone.js']) {
    for (const m of read(f).matchAll(/'([^'\n]*)'|`([^`\n]*)`/g)) assert.doesNotMatch(m[1] ?? m[2], /[–—]|\btill\b/i, `${f}: ${m[0]}`);
  }
});
