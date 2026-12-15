// src/lib/stock/wasteUnits.test.js
//
// Waste by batch (14 Dec 2026): the Unit choice every waste screen shows (lib/stock/wasteUnits.js).
// Peter: "you should be asking for the quantity like a drop down and then waste 1 x whatever the batch
// is". The worked example: Tomato sauce is made here, its prep recipe makes 384 fl oz (one tub).
// 1 Batch takes 384 fl oz off, 0.5 Batch 192 fl oz. Mozzarella bought in 5 lb bags offers Bag (5 lb),
// lb and oz, and 2 Bags take 10 lb off. A quantity typed in the base unit is stored exactly as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_TOKEN, wasteUnitChoices, bestWasteToken, wasteChoiceOf, wasteQtyBase, wasteUnitLabel, batchBase,
  amountWords, spokenUnit, numWords, unitItemFromStock, unitItemFromPhone, batchYieldByItem, closeDownWasteLines, wasteRegion,
} from './wasteUnits.js';
import { toBase } from './uom.js';
import { unitPickList } from './stockRegion.js';
import { ALL_UNITS, UNITS, US_UNITS } from './units.js';
import { toBaseQty } from '../manager/stockPhone.js';
import { closeDownLines } from '../manager/kitchen.js';

const SAUCE = { baseUnit: 'floz_us', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 384, yieldUnit: 'floz_us' } };
const MOZZ = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 5, isCountDefault: true }], itemConversions: [], batch: null };
const labels = (item, currency) => wasteUnitChoices(item, { currency }).map((c) => c.label);

test('the worked example: Tomato sauce made here, its prep recipe makes 384 fl oz', () => {
  const choices = wasteUnitChoices(SAUCE, { currency: 'USD' });
  assert.equal(choices[0].label, 'Batch (384 fl oz)', 'the Unit already says Batch (384 fl oz)');
  assert.equal(bestWasteToken(choices), BATCH_TOKEN);
  assert.equal(wasteQtyBase(1, BATCH_TOKEN, SAUCE), 384, '1 Batch takes one whole batch off');
  assert.equal(wasteQtyBase(0.5, BATCH_TOKEN, SAUCE), 192, 'half a tub is 192 fl oz');
  assert.equal(wasteQtyBase(0.1, BATCH_TOKEN, SAUCE), 38.4, 'no float noise reaches the database');
  assert.equal(wasteUnitLabel(BATCH_TOKEN, SAUCE), 'Batch (384 fl oz)', 'the waste row says 1 Batch (384 fl oz)');
  assert.equal(amountWords(wasteQtyBase(1, BATCH_TOKEN, SAUCE), SAUCE.baseUnit), '384 fl oz');
  assert.deepEqual(choices.slice(0, 6).map((c) => c.label), ['Batch (384 fl oz)', 'fl oz', 'cup', 'pt', 'qt', 'gal'], 'Batch, then the units said at a US site');
  assert.deepEqual(choices.map((c) => c.kind), ['batch', 'base', ...Array(choices.length - 2).fill('unit')], 'then every other volume unit the site lists, as Wastage offered before');
});

test('the worked example: Mozzarella in 5 lb bags offers Bag (5 lb), lb, oz; 2 Bags take 10 lb off', () => {
  assert.deepEqual(labels(MOZZ, 'USD').slice(0, 3), ['Bag (5 lb)', 'lb', 'oz'], 'the pack, then the units said at a US site');
  assert.deepEqual(labels(MOZZ, 'USD').slice(3), ['mg', 'g', 'kg'], 'then the other weights the site lists (Wastage offered them before)');
  assert.equal(bestWasteToken(wasteUnitChoices(MOZZ, { currency: 'USD' })), '@bag', 'the pack people count in comes first');
  assert.equal(wasteQtyBase(2, '@bag', MOZZ), 10);
  assert.equal(wasteUnitLabel('@bag', MOZZ), 'Bag (5 lb)');
  // the same cheese kept in ounces reads the same to a person
  const inOz = { ...MOZZ, baseUnit: 'oz', formats: [{ id: 'bag', name: 'Bag', qtyInBase: 80, isCountDefault: true }] };
  assert.deepEqual(labels(inOz, 'USD'), ['Bag (5 lb)', 'oz', 'lb', 'mg', 'g', 'kg']);
  assert.equal(wasteQtyBase(2, '@bag', inOz), 160);
  assert.equal(wasteQtyBase(1, 'lb', inOz), 16);
});

test('a quantity typed in the base unit is stored exactly as before: the figure, and the unit code', () => {
  for (const code of Object.keys(ALL_UNITS)) {
    const item = { baseUnit: code, formats: [{ id: 'p', name: 'Case', qtyInBase: 6 }], itemConversions: [], batch: null };
    for (const q of [1, 3, 0.5, 12.3456, 250]) {
      assert.equal(wasteQtyBase(q, code, item), q, `${code} x ${q}`);
      assert.equal(wasteQtyBase(q, code, item), toBase(q, code, item), 'the same answer uom.toBase gave before');
      assert.equal(wasteQtyBase(q, '', item), q, 'no unit sent is the base unit, as before');
    }
    assert.equal(wasteUnitLabel(code, item), code, 'the row keeps the unit code');
    assert.ok(wasteUnitChoices(item, { currency: 'GBP' }).some((c) => c.token === code && c.kind === 'base'), `${code} is always offered`);
  }
});

test('never a unit that cannot convert: every choice converts, and no site unit that fails is offered', () => {
  const items = [
    SAUCE, MOZZ,
    { baseUnit: 'g', kind: 'PURCHASED', formats: [{ id: 's', name: 'Sack', qtyInBase: 16000 }], itemConversions: [], batch: null },
    { baseUnit: 'ml', kind: 'MADE', formats: [{ id: 't', name: 'Tub', qtyInBase: 4000 }], itemConversions: [], batch: { yieldQty: 10, yieldUnit: 'l' } },
    { baseUnit: 'each', kind: 'PURCHASED', formats: [{ id: 'tray', name: 'Egg tray', qtyInBase: 30, isCountDefault: true }], itemConversions: [], batch: null },
    { baseUnit: 'g', kind: 'PURCHASED', formats: [], itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 110, toUnit: 'g' }], batch: null },
    { baseUnit: 'kg', kind: 'MADE', formats: [], itemConversions: [], batch: { yieldQty: 4000, yieldUnit: 'g' } },
  ];
  for (const currency of ['GBP', 'USD', 'EUR']) {
    const siteUnits = unitPickList(currency, new Set([...Object.keys(UNITS), ...Object.keys(US_UNITS)])).list.map((u) => u.code);
    for (const item of items) {
      const choices = wasteUnitChoices(item, { currency });
      assert.ok(choices.length > 0);
      for (const c of choices) {
        const one = wasteQtyBase(1, c.token, item);
        assert.ok(Number.isFinite(one) && one > 0, `${item.baseUnit} ${currency}: ${c.label} converts`);
        assert.equal(one, c.oneBase);
      }
      const offered = new Set(choices.map((c) => c.token));
      for (const code of siteUnits) {
        let ok = true;
        try { toBase(1, code, item); } catch { ok = false; }
        if (!ok) assert.ok(!offered.has(code), `${item.baseUnit} ${currency}: ${code} cannot convert and must not be offered`);
      }
    }
  }
  // the Back Office list used to offer each and l for an item kept in grams: now only the weights
  const flour = { baseUnit: 'g', formats: [], itemConversions: [], batch: null };
  assert.deepEqual(wasteUnitChoices(flour, { currency: 'GBP' }).map((c) => c.token), ['g', 'kg', 'mg', 'oz', 'lb']);
  assert.throws(() => wasteQtyBase(1, 'l', flour), 'a unit that cannot convert is refused, never guessed');
  assert.throws(() => wasteQtyBase(1, BATCH_TOKEN, flour), 'no batch recipe, no batch');
});

test('the best choice: Batch for made in house, the count pack for bought, else the first pack, else the base unit', () => {
  const made = { baseUnit: 'ml', kind: 'MADE', formats: [{ id: 't', name: 'Tub', qtyInBase: 4000, isCountDefault: true }], itemConversions: [], batch: { yieldQty: 10, yieldUnit: 'l' } };
  assert.deepEqual(labels(made, 'GBP'), ['Batch (10 l)', 'Tub (4 l)', 'ml', 'l', 'pt', 'cl', 'fl oz', 'gal']);
  const bought = { baseUnit: 'ml', kind: 'PURCHASED', formats: [{ id: 'k', name: 'Keg', qtyInBase: 50000 }, { id: 'b', name: 'Bottle', qtyInBase: 700, isCountDefault: true }], itemConversions: [], batch: null };
  assert.equal(bestWasteToken(wasteUnitChoices(bought, { currency: 'GBP' })), '@b', 'the count default pack, not the biggest');
  const noDefault = { ...bought, formats: bought.formats.map((f) => ({ ...f, isCountDefault: false })) };
  assert.equal(bestWasteToken(wasteUnitChoices(noDefault, { currency: 'GBP' })), '@b', 'no count default: the smallest pack, whatever order the packs were read in');
  const buyDefault = { ...noDefault, formats: noDefault.formats.map((f) => ({ ...f, isPurchaseDefault: f.id === 'k' })) };
  assert.equal(bestWasteToken(wasteUnitChoices(buyDefault, { currency: 'GBP' })), '@k', 'no count default: the purchase default before the smallest');
  assert.equal(bestWasteToken(wasteUnitChoices({ baseUnit: 'kg', formats: [], itemConversions: [] }, { currency: 'GBP' })), 'kg');
  // a bought item never offers a batch, even with an old prep recipe; a made item without a recipe has none
  assert.equal(batchBase({ ...made, kind: 'PURCHASED' }), null);
  assert.equal(batchBase({ ...made, batch: null }), null);
  assert.equal(batchBase({ ...made, kind: null }), 10000, 'kind not known: the recipe says it is made');
  // a yield that cannot convert (kg for an item in ml, no bridge) is no batch, never a guess
  assert.equal(batchBase({ ...made, batch: { yieldQty: 2, yieldUnit: 'kg' } }), null);
  assert.ok(!wasteUnitChoices({ ...made, batch: { yieldQty: 2, yieldUnit: 'kg' } }, { currency: 'GBP' }).some((c) => c.token === BATCH_TOKEN));
  // a yield in one of the item's packs ('@t', as the recipe editor saves it) is that pack's size
  assert.equal(batchBase({ ...made, batch: { yieldQty: 3, yieldUnit: '@t' } }), 12000);
  // a 0 or missing yield is no batch
  assert.equal(batchBase({ ...made, batch: { yieldQty: 0, yieldUnit: 'l' } }), null);
});

test('every choice says what 1 of it is, in spoken units with the unit beside the number, and no dash', () => {
  const item = { baseUnit: 'g', kind: 'MADE', formats: [{ id: 'c', name: 'Case (6 x 2 kg)', qtyInBase: 12000, isCountDefault: true }, { id: 's', name: 'Sack', qtyInBase: 2268 }],
    itemConversions: [{ fromQty: 1, fromUnit: 'each', toQty: 110, toUnit: 'g' }], batch: { yieldQty: 4, yieldUnit: 'kg' } };
  assert.deepEqual(labels(item, 'GBP'), ['Batch (4 kg)', 'Case (6 x 2 kg), 12 kg', 'Sack (2.27 kg)', 'g', 'kg', 'mg', 'oz', 'lb', 'each (110 g)', 'dozen (1.32 kg)']);
  for (const c of wasteUnitChoices(item, { currency: 'GBP' })) {
    assert.doesNotMatch(c.label, /[–—]/);
    if (c.kind !== 'base' && c.kind !== 'unit') assert.match(c.label, /\d/, `${c.label} says its size`);
  }
  assert.equal(labels({ baseUnit: 'each', formats: [{ id: 'x', name: 'Box of 12', qtyInBase: 12 }] }, 'GBP')[0], 'Box of 12 (12 each)');
  assert.equal(labels({ baseUnit: 'lb', formats: [{ id: 'x', name: 'Bag (5 lb)', qtyInBase: 5 }] }, 'USD')[0], 'Bag (5 lb)', 'a name that says its size is not said twice');
  // a UK and a US pint in one list say which is which: the site's own keeps its short name
  assert.deepEqual(labels({ baseUnit: 'pt', formats: [] }, 'USD'), ['pint (UK)', 'fl oz', 'cup', 'pt', 'qt', 'gal', 'ml', 'cl', 'l', 'fl oz (UK)', 'gallon (UK)']);
  assert.deepEqual(labels({ baseUnit: 'floz_us', formats: [] }, 'GBP'), ['fl oz (US)', 'ml', 'l', 'pt', 'cl', 'fl oz', 'gal']);
  assert.equal(spokenUnit('floz_us'), 'fl oz');
  assert.equal(spokenUnit('gal_us'), 'gal');
  assert.equal(spokenUnit('kg'), 'kg');
  assert.equal(spokenUnit('Batch (384 fl oz)'), 'Batch (384 fl oz)');
  assert.equal(amountWords(2268, 'g'), '2.27 kg');
  assert.equal(amountWords(1500, 'ml'), '1.5 l');
  assert.equal(amountWords(80, 'oz'), '5 lb');
  assert.equal(amountWords(10, 'oz'), '10 oz');
  assert.equal(amountWords(384, 'floz_us'), '384 fl oz');
  assert.equal(amountWords(24, 'each'), '24 each');
  assert.equal(numWords(1000), '1,000');
  assert.equal(numWords(0.0625), '0.063');
});

test('the units of the same kind said at the site come first: lb and oz in the US, g and kg in the UK', () => {
  assert.equal(wasteRegion('USD', 'g'), 'US');
  assert.equal(wasteRegion('GBP', 'floz_us'), 'UK', 'the site decides, not the item');
  assert.equal(wasteRegion(null, 'floz_us'), 'US', 'no currency known: a US unit says US');
  assert.equal(wasteRegion(null, 'ml'), 'UK');
  assert.deepEqual(labels({ baseUnit: 'g', formats: [] }, 'USD'), ['g', 'oz', 'lb', 'mg', 'kg']);
  assert.deepEqual(labels({ baseUnit: 'g', formats: [] }, 'GBP'), ['g', 'kg', 'mg', 'oz', 'lb']);
  assert.deepEqual(labels({ baseUnit: 'ml', formats: [] }, 'USD'), ['ml', 'fl oz', 'cup', 'pt', 'qt', 'gal', 'cl', 'l', 'fl oz (UK)', 'pint (UK)', 'gallon (UK)']);
  assert.equal(wasteQtyBase(1, 'gal_us', { baseUnit: 'floz_us' }), 128);
});

test('batchYieldByItem: the item\'s live batch or prep recipe, newest first; a menu recipe never counts', () => {
  const rows = [
    { id: 'r1', output_item_id: 'sauce', yield_qty: 2, yield_unit: 'l', recipe_type: 'PREP', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'r2', output_item_id: 'sauce', yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'BATCH', updated_at: '2026-12-01T00:00:00Z' },
    { id: 'r3', output_item_id: 'sauce', yield_qty: 9, yield_unit: 'each', recipe_type: 'MENU', updated_at: '2027-01-01T00:00:00Z' },
    { id: 'r4', output_item_id: 'sauce', yield_qty: 1, yield_unit: 'l', recipe_type: 'PREP', updated_at: '2027-02-01T00:00:00Z', archived_at: '2027-02-02T00:00:00Z' },
    { id: 'r5', output_item_id: 'dough', yield_qty: 0, yield_unit: 'g', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z' },
    { id: 'r6', output_item_id: 'dough', yield_qty: 5, yield_unit: 'kg', recipe_type: 'PREP', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'r7', output_item_id: null, yield_qty: 5, recipe_type: 'MENU' },
  ];
  assert.deepEqual(batchYieldByItem(rows), { sauce: { yieldQty: 384, yieldUnit: 'floz_us', recipeId: 'r2' } },
    'the newest live batch or prep recipe; a newest recipe with no yield means no batch, never an older one');
  assert.deepEqual(batchYieldByItem(null), {});
});

test('Back Office and phone items become the same unit item', () => {
  const bo = { id: 'i1', baseUnit: 'floz_us', kind: 'MADE', packaging: [{ id: 'p', name: 'Tub', qtyInBase: 384, isCountDefault: true }, { id: 'old', name: 'Old', qtyInBase: 9, archivedAt: '2026-01-01' }],
    conversions: [{ fromQty: 1, fromUnit: 'floz_us', toQty: 30, toUnit: 'g' }] };
  const u = unitItemFromStock(bo, { i1: { yieldQty: 384, yieldUnit: 'floz_us' } });
  assert.deepEqual(u.formats.map((f) => f.id), ['p'], 'an archived pack is never offered');
  assert.equal(batchBase(u), 384);
  const phone = unitItemFromPhone({ base_unit: 'floz_us', kind: 'MADE', count_pack: { name: 'Tub', qty: 384 },
    packs: [{ id: 'p', name: 'Tub', qty: 384, is_count_default: true }], bridges: [{ from_qty: 1, from_unit: 'floz_us', to_qty: 30, to_unit: 'g' }], batch: { yield_qty: 384, yield_unit: 'floz_us' } });
  assert.deepEqual(wasteUnitChoices(phone, { currency: 'USD' }).map((c) => c.label), wasteUnitChoices(u, { currency: 'USD' }).map((c) => c.label), 'one list on every screen');
});

test('the phone before the server update: the count pack and the base unit work exactly as before', () => {
  const row = { base_unit: 'ml', count_pack: { name: 'Case', qty: 6000 } };
  const u = unitItemFromPhone(row);
  const choices = wasteUnitChoices(u, { currency: 'GBP' });
  assert.equal(bestWasteToken(choices), '@count', 'the count pack first, as the phone did');
  for (const typed of ['1', '2', '0.5', '3.25']) {
    assert.equal(Math.round(wasteQtyBase(typed, '@count', u) * 10000) / 10000, toBaseQty(typed, row, true), `${typed} cases`);
    assert.equal(Math.round(wasteQtyBase(typed, 'ml', u) * 10000) / 10000, toBaseQty(typed, row, false), `${typed} ml`);
  }
  assert.equal(wasteChoiceOf(choices, 'ml').kind, 'base');
  assert.equal(unitItemFromPhone({ base_unit: 'g' }).formats.length, 0);
});

test('the End of day close down: base unit figures as before, 0.5 Batch is half a batch', () => {
  const rows = [{ inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us' }, { inventory_item_id: 'milk', name: 'Milk', unit: 'ml' }, { inventory_item_id: 'none', name: 'None', unit: 'g' }];
  const typed = { sauce: '0.5', milk: '750', none: '' };
  // no Unit picked anywhere: exactly what the sheet booked before (the figure in the base unit)
  assert.deepEqual(closeDownWasteLines(rows, typed).map((l) => [l.inventoryItemId, l.qtyBase]), [['sauce', 0.5], ['milk', 750]]);
  const unitFor = (id) => (id === 'sauce' ? { item: SAUCE, token: BATCH_TOKEN } : null);
  assert.deepEqual(closeDownWasteLines(rows, typed, unitFor).map((l) => [l.inventoryItemId, l.qtyBase, l.unitToken]), [['sauce', 192, BATCH_TOKEN], ['milk', 750, 'ml']]);
  // a unit that does not convert books nothing for that line
  assert.deepEqual(closeDownWasteLines(rows, typed, (id) => (id === 'milk' ? { item: { baseUnit: 'ml' }, token: 'kg' } : null)).map((l) => l.inventoryItemId), ['sauce']);
  // the phone's close down: the same rule, the same base unit figures as before
  const phoneRows = [{ inventory_item_id: 'i1' }, { inventory_item_id: 'i2' }];
  assert.deepEqual(closeDownLines(phoneRows, { i1: '0.5', i2: '0' }), [{ inventory_item_id: 'i1', qty_base: 0.5 }]);
  assert.deepEqual(closeDownLines(phoneRows, { i1: '0.5' }, () => ({ item: SAUCE, token: 'floz_us' })), [{ inventory_item_id: 'i1', qty_base: 0.5 }]);
  assert.deepEqual(closeDownLines(phoneRows, { i1: '0.5' }, () => ({ item: SAUCE, token: BATCH_TOKEN })), [{ inventory_item_id: 'i1', qty_base: 192 }]);
  assert.deepEqual(closeDownLines(phoneRows, { i1: '1' }, () => ({ item: SAUCE, token: 'kg' })), [], 'a unit that does not convert sends nothing');
});
