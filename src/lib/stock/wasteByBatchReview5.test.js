// src/lib/stock/wasteByBatchReview5.test.js
//
// Waste by batch, review round 5 (15 Dec 2026). One test per confirmed finding, so each would be
// caught again:
//   1. The POS Stock item path: a failed batch size or unit bridge read never stops the list (the
//      phone's rule). Bought items still waste; a made item says Batch is not in its Unit list. Only the
//      items or packs read failing fails the list.
//   2. The phone End of day: the words above Book anyway point at the red lines (the Back Office words,
//      one shared rule), never 'Check the Unit' under a line that says 'check the figure'.
//   3. The POS logged message says what logWaste booked (its qtyBase and unit words), never the list's
//      copy, which a batch size or pack changed in Back Office while the pop up was open makes wrong.
//   4. A pack in the Wastage log, the POS message and the phone message is said with ' x ' ('1 x 5 lb
//      Bag', never '1 5 lb Bag' read as 15 lb), and one waste never shows two weights ('2 x Case (6 x 5
//      LB), 60 lb off stock', never '..., 30 lb, 60 lb off stock').
//   5. The phone End of day: a tap inside the 1.5 second gap says why nothing was booked just above the
//      button the thumb is on, never at the top of a long sheet. (Findings 5 and 6 share this.)
//   6. Both phone sheets: typing a figure or picking a Unit clears the words at the top, so they never
//      tell staff to press a Log anyway or Book anyway button that has gone.
// Every case is the same at a one site company and a many site one, UK and US: the rules are pure and
// take the site's own figures, and the screens are the same for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  BATCH_TOKEN, wasteUnitChoices, lineToken, wasteQtyBase, wasteUnitLabel, wasteQtyWords, wasteLoggedWords, amountInUnit,
  closeDownHold, closeDownHeldWords, holdStep, holdWaitWords, armedFor, unitItemFromPhone,
} from './wasteUnits.js';
import { closeDownLines, typedBase } from '../manager/kitchen.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const between = (src, from, to) => { const a = src.indexOf(from); const b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} ... ${to}`); return src.slice(a, b); };
const noDash = (w) => assert.doesNotMatch(w, /[–—]|\btill\b/i, w);
const code = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');   // the code, not the notes

// ── a stand in for src/lib/supabase.js (the same as wasteByBatch.test.js) ────────────────────────────
const STUB = 'data:text/javascript,' + encodeURIComponent(`
  export const isMock = false;
  export const supabase = { from: (t) => globalThis.__wasteDb.from(t), rpc: (n, a) => globalThis.__wasteDb.rpc(n, a) };
  export const getActiveLocationSync = () => 'loc-1';
  export const getLocationId = async () => 'loc-1';
`);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '../supabase' && String(ctx.parentURL || '').includes('/src/lib/stock/')) return { url: STUB, shortCircuit: true };
    if (spec.startsWith('.') && !/\.(m?js|jsx|json)$/.test(spec) && String(ctx.parentURL || '').startsWith('file:')) {
      const url = new URL(`${spec}.js`, ctx.parentURL);
      if (fs.existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});
const { logWaste, fetchWasteStockItems } = await import('./waste.js');

// A small PostgREST: eq / is / in filters, ranges, maybeSingle, the exact count. A table in `fail`
// answers with an error ('error') or a read that throws ('throw'), as a timed out read does.
function makeDb(tables, fail = {}) {
  const from = (table) => {
    const st = { filters: [], lo: null, hi: null, single: false, count: false };
    const rows = () => (tables[table] || []).filter((r) => st.filters.every(([k, op, v]) => (
      op === 'eq' ? r[k] === v : op === 'in' ? v.includes(r[k]) : op === 'is' ? (r[k] ?? null) === v : true)));
    const q = {
      select: (_c, o) => { if (o && o.count) st.count = true; return q; },
      eq: (k, v) => { st.filters.push([k, 'eq', v]); return q; },
      is: (k, v) => { st.filters.push([k, 'is', v]); return q; },
      in: (k, v) => { st.filters.push([k, 'in', [...v]]); return q; },
      order: () => q,
      range: (a, b) => { st.lo = a; st.hi = b; return q; },
      maybeSingle: () => { st.single = true; return q; },
      then: (res, rej) => {
        if (fail[table] === 'throw') return Promise.reject(new Error('network down')).then(res, rej);
        if (fail[table]) return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }).then(res, rej);
        let rs = rows();
        const total = rs.length;
        if (st.hi != null) rs = rs.slice(st.lo, st.hi + 1);
        const out = st.single ? { data: rs[0] || null, error: null } : { data: rs, error: null, ...(st.count ? { count: total } : {}) };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return q;
  };
  const rpcs = [];
  return { rpcs, from, rpc: async (name, args) => { rpcs.push({ name, args }); return { data: { ok: true, id: 'w1' }, error: null }; } };
}

const LOC = 'loc-1';
const SAUCE_ID = 'sauce-1', MOZZ_ID = 'mozz-1';
const world = () => ({
  inventory_items: [
    { id: SAUCE_ID, location_id: LOC, name: 'Tomato sauce', base_unit: 'floz_us', current_cost: 0.05, on_hand: 900, kind: 'MADE', archived_at: null },
    { id: MOZZ_ID, location_id: LOC, name: 'Mozzarella', base_unit: 'lb', current_cost: 4, on_hand: 50, kind: 'PURCHASED', archived_at: null },
  ],
  inventory_item_conversions: [{ id: 'c1', location_id: LOC, inventory_item_id: MOZZ_ID, from_qty: 20, from_unit: 'slice', to_qty: 1, to_unit: 'lb', archived_at: null }],
  item_packaging_formats: [{ id: 'bag', location_id: LOC, inventory_item_id: MOZZ_ID, name: 'Bag', qty_in_base: 5, is_count_default: true, archived_at: null }],
  recipes: [{ id: 'r-sauce', location_id: LOC, output_item_id: SAUCE_ID, yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null }],
});
const sent = (db) => { assert.equal(db.rpcs.length, 1, 'one database call'); return db.rpcs[0].args; };

// ── 1. the POS list never fails because of the batch sizes or unit bridges ────────────────────────────
test('1. POS Stock item list: a failed batch size read keeps every item; a bought item still wastes by its pack', async () => {
  for (const how of ['error', 'throw']) {
    const db = makeDb(world(), { recipes: how }); globalThis.__wasteDb = db;
    const s = await fetchWasteStockItems(LOC);
    assert.equal(s.error, null, `${how}: the list is not failed`);
    assert.equal(s.batchError, true);
    assert.equal(s.bridgesError, false);
    const sauce = s.data.find((i) => i.id === SAUCE_ID);
    const mozz = s.data.find((i) => i.id === MOZZ_ID);
    assert.ok(sauce && mozz, `${how}: both items listed`);
    assert.equal(sauce.batchUnread, true, 'a made item says its batch did not load');
    assert.equal(mozz.batchUnread, undefined, 'a bought item has no batch to miss');
    assert.equal(sauce.unitItem.batch, null, 'never a guessed batch');
    // the made item still wastes in its own units, never by a Batch it could not read
    const sauceChoices = wasteUnitChoices(sauce.unitItem, { currency: 'USD' });
    assert.ok(!sauceChoices.some((c) => c.token === BATCH_TOKEN), 'no Batch in the list');
    assert.equal(lineToken(sauceChoices, null, 'floz_us'), 'floz_us', 'no Batch read: it opens on its base unit, never a guess');
    // the bought item is untouched: Bag (5 lb) first, its slice bridge still there
    const mozzChoices = wasteUnitChoices(mozz.unitItem, { currency: 'USD' });
    assert.equal(mozzChoices[0].label, 'Bag (5 lb)');
    assert.ok(mozzChoices.some((c) => c.token === 'slice'));
  }
  // and the waste itself goes through: logWaste reads the recipe only for a batch
  const db = makeDb(world(), { recipes: 'error' }); globalThis.__wasteDb = db;
  const r = await logWaste({ inventoryItemId: MOZZ_ID, qty: 1, unit: '@bag', reason: 'Damaged', source: 'pos' }, LOC);
  assert.equal(r.error, null);
  assert.equal(sent(db).p_event.qty_base, 5);
});

test('1. POS Stock item list: a failed unit bridge read keeps every item, says so, and keeps Batch', async () => {
  for (const how of ['error', 'throw']) {
    const db = makeDb(world(), { inventory_item_conversions: how }); globalThis.__wasteDb = db;
    const s = await fetchWasteStockItems(LOC);
    assert.equal(s.error, null);
    assert.equal(s.bridgesError, true);
    assert.equal(s.batchError, false);
    assert.ok(s.data.every((i) => i.bridgesUnread === true), 'every item says some units did not load');
    const sauce = s.data.find((i) => i.id === SAUCE_ID);
    const mozz = s.data.find((i) => i.id === MOZZ_ID);
    assert.equal(wasteUnitChoices(sauce.unitItem, { currency: 'USD' })[0].label, 'Batch (384 fl oz)', 'Batch is still there');
    assert.ok(!wasteUnitChoices(mozz.unitItem, { currency: 'USD' }).some((c) => c.token === 'slice'), 'never a guessed bridge');
    assert.equal(wasteUnitChoices(mozz.unitItem, { currency: 'USD' })[0].label, 'Bag (5 lb)');
  }
});

test('1. POS Stock item list: only a failed items or packs read fails the list; all reads fine says nothing', async () => {
  for (const table of ['inventory_items', 'item_packaging_formats']) {
    const db = makeDb(world(), { [table]: 'error' }); globalThis.__wasteDb = db;
    const s = await fetchWasteStockItems(LOC);
    assert.ok(s.error, `${table}: a failed read is an error`);
    assert.deepEqual(s.data, [], 'never a short list read as the whole one');
  }
  const db = makeDb(world()); globalThis.__wasteDb = db;
  const s = await fetchWasteStockItems(LOC);
  assert.equal(s.error, null);
  assert.equal(s.batchError, false);
  assert.equal(s.bridgesError, false);
  assert.ok(s.data.every((i) => i.batchUnread === undefined && i.bridgesUnread === undefined));
});

test('1. the POS pop up says the short Unit list under the Unit, and dead ends only when the items did not load', () => {
  const pos = read('src/components/PosWasteModal.jsx');
  // a failed list is still 'did not load', for an items or packs read only (fetchWasteStockItems' error)
  assert.match(pos, /if \(r\?\.error\) \{ setStockList\(\[\]\); setStockFailed\(true\); return; \}/);
  // the words for a made item whose batch did not load, or an item whose bridges did not load
  const words = between(pos, '{(stockItem.batchUnread || stockItem.bridgesUnread) && (', ')}');
  assert.ok(words.includes("stockItem.batchUnread ? 'Batch sizes did not load, so Batch is not in the Unit list.' : 'Some units did not load, so the Unit list is short.'"));
  assert.ok(words.includes(' Close this and open it again to try again.'));
  noDash(words);
  // under the Unit, before Record
  const unitAt = pos.indexOf('<label style={lbl}>Unit</label>');
  const at = pos.indexOf('{(stockItem.batchUnread || stockItem.bridgesUnread) && (');
  assert.ok(unitAt > 0 && at > unitAt && at < pos.indexOf("wasteButtonWords({ verb: 'record'"));
  // the same words as the phone waste sheet
  assert.match(read('src/surfaces/manager/ManagerStock.jsx'), /'Batch sizes did not load, so Batch is not in the Unit list\.' : 'Some units did not load, so the Unit list is short\.'/);
});

// ── 2. the phone End of day footer points at the red lines ─────────────────────────────────────────
test('2. End of day: the words above Book anyway point at the red lines, never at the Unit, on both sheets', () => {
  assert.equal(closeDownHeldWords(1), '1 line takes off more than is there. Check the red lines, then press Book anyway.');
  assert.equal(closeDownHeldWords(2), '2 lines take off more than is there. Check the red lines, then press Book anyway.');
  for (const n of [1, 2, 12]) { assert.doesNotMatch(closeDownHeldWords(n), /Unit/); noDash(closeDownHeldWords(n)); }

  // the worked case: a site that does not book its sauce batches has -40 fl oz on hand and 0 made today;
  // 3 batches are really left. The line says check the figure; nothing on the sheet blames the Unit.
  const row = { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', kind: 'MADE', on_hand: -40, made_today: 0, delivered_today: 0, packs: [], bridges: [], batch: { yield_qty: 384, yield_unit: 'floz_us' } };
  const item = unitItemFromPhone(row);
  const unitFor = () => ({ item, token: BATCH_TOKEN });
  const typed = { sauce: '3' };
  const hold = closeDownHold([row], () => ({ token: BATCH_TOKEN, qtyBase: closeDownLines([row], typed, unitFor)[0].qty_base, qty: typedBase(typed.sauce) }));
  assert.equal(hold.over.length, 1);
  assert.equal(hold.over[0].words, '1,152 fl oz off stock. None is on hand or came in today, so check the figure.');
  assert.doesNotMatch(closeDownHeldWords(hold.over.length), /Check the Unit/);

  // the phone says the shared words; 'Check the Unit' is nowhere on the phone sheet
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phone, /\{waitKey === hold\.key \? holdWaitWords\('book'\) : closeDownHeldWords\(hold\.over\.length\)\}/);
  assert.doesNotMatch(code(phone), /Check the Unit/);
  // Back Office says the same words in its toast (one rule, so they never drift apart again)
  const bo = between(read('src/backoffice/sections/stock/FreshCloseDown.jsx'), 'const book = async', 'const dirty =');
  assert.match(bo, /showToast\?\.\(closeDownHeldWords\(hold\.over\.length\), 'error'\);/);
  assert.doesNotMatch(bo, /Check the Unit/);
});

// ── 3. the POS message says what was booked ─────────────────────────────────────────────────────────
test('3. logWaste answers what it booked; the POS message says that, even when the batch or pack changed after the list was read', async () => {
  const w = world();
  const db = makeDb(w); globalThis.__wasteDb = db;
  const s = await fetchWasteStockItems(LOC);
  const sauce = s.data.find((i) => i.id === SAUCE_ID);
  const mozz = s.data.find((i) => i.id === MOZZ_ID);
  const listSauce = { base: wasteQtyBase(0.5, BATCH_TOKEN, sauce.unitItem), words: wasteUnitLabel(BATCH_TOKEN, sauce.unitItem) };
  assert.deepEqual(listSauce, { base: 192, words: 'Batch (384 fl oz)' });
  // Back Office changes the recipe to make 400 fl oz, and the bag to 6 lb, while the pop up is open
  w.recipes[0].yield_qty = 400;
  w.item_packaging_formats[0].qty_in_base = 6;

  let r = await logWaste({ inventoryItemId: SAUCE_ID, qty: 0.5, unit: BATCH_TOKEN, reason: 'Out of date', source: 'pos' }, LOC);
  assert.equal(r.error, null);
  assert.equal(r.qtyBase, 200, 'what was booked');
  assert.equal(r.unit, 'Batch (400 fl oz)');
  const a = db.rpcs.at(-1).args;
  assert.equal(a.p_event.qty_base, r.qtyBase, 'the answer is the booked figure');
  assert.equal(a.p_event.unit, r.unit, 'and the stored words');
  // the pop up's message: what was booked, never the list's 192 fl oz of a 384 fl oz batch
  const said = wasteLoggedWords({ qty: 0.5, unit: r.unit || listSauce.words, qtyBase: r.qtyBase ?? listSauce.base }, sauce.baseUnit, sauce.name);
  assert.equal(said, '0.5 Batch (400 fl oz) of Tomato sauce, 200 fl oz off stock');
  assert.doesNotMatch(said, /384|192/);

  r = await logWaste({ inventoryItemId: MOZZ_ID, qty: 2, unit: '@bag', reason: 'Damaged', source: 'pos' }, LOC);
  assert.equal(r.qtyBase, 12);
  assert.equal(r.unit, 'Bag (6 lb)');
  assert.equal(wasteLoggedWords({ qty: 2, unit: r.unit, qtyBase: r.qtyBase }, mozz.baseUnit, mozz.name), '2 x Bag (6 lb) of Mozzarella, 12 lb off stock');

  // a quantity in the base unit answers exactly what it booked, as before
  r = await logWaste({ inventoryItemId: MOZZ_ID, qty: 2.5, unit: 'lb', reason: 'Other' }, LOC);
  assert.equal(r.qtyBase, 2.5);
  assert.equal(r.unit, 'lb');

  // the pop up reads the answer, and falls back to its own figures only when there is none
  const pos = between(read('src/components/PosWasteModal.jsx'), 'const submitStock = async', 'const submit = async');
  assert.match(pos, /const \{ error, training, pin: pinState, qtyBase: booked, unit: bookedUnit \} = await logWaste\(\{/);
  assert.match(pos, /wasteLoggedWords\(\{ qty: n, unit: bookedUnit \|\| unitWords, qtyBase: booked \?\? stockOff\.base \}, stockItem\.baseUnit, stockItem\.name, \{ currency: getActiveCurrencyCode\(\) \}\)/);
  assert.match(read('src/lib/stock/waste.js'), /error: null, qtyBase, unit: unitWords \};/);
});

// ── 4. a pack is said with x, and one waste shows one weight ────────────────────────────────────────
test('4. a pack whose name starts with its size, or ends in a bracket, reads right in the log and the messages', () => {
  // the stored words, as logWaste and the phone store them (wasteUnitLabel)
  const bagUs = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'b', name: '5 lb Bag', qtyInBase: 5 }] };
  const caseUs = { baseUnit: 'lb', kind: 'PURCHASED', formats: [{ id: 'c', name: 'Case (6 x 5 LB)', qtyInBase: 30 }] };
  const bibUs = { baseUnit: 'floz_us', kind: 'PURCHASED', formats: [{ id: 'bib', name: 'BIB (2.5 Gallon)', qtyInBase: 320 }] };
  const caseUk = { baseUnit: 'ml', kind: 'PURCHASED', formats: [{ id: 'c', name: 'Case (6 x 2 l)', qtyInBase: 12000 }] };
  const bag = wasteUnitLabel('@b', bagUs);
  const kase = wasteUnitLabel('@c', caseUs);
  const bib = wasteUnitLabel('@bib', bibUs);
  const ukCase = wasteUnitLabel('@c', caseUk);
  assert.deepEqual([bag, kase, bib, ukCase], ['5 lb Bag', 'Case (6 x 5 LB), 30 lb', 'BIB (2.5 Gallon), 320 fl oz', 'Case (6 x 2 l), 12 l']);

  const log = (qty, unit, item) => wasteQtyWords({ qty, unit, qtyBase: wasteQtyBase(qty, `@${item.formats[0].id}`, item) }, item.baseUnit);
  // a name that starts with its size: never '1 5 lb Bag' (15 lb)
  assert.equal(log(1, bag, bagUs), '1 x 5 lb Bag');
  assert.equal(log(2, bag, bagUs), '2 x 5 lb Bag, 10 lb off stock');
  assert.equal(log(0.5, bag, bagUs), '0.5 x 5 lb Bag, 2.5 lb off stock');
  assert.equal(wasteLoggedWords({ qty: 2, unit: bag, qtyBase: 10 }, 'lb', 'Mozzarella'), '2 x 5 lb Bag of Mozzarella, 10 lb off stock');
  // a name that ends in a bracket: the size of one goes once the amount off stock is said
  assert.equal(log(1, kase, caseUs), '1 x Case (6 x 5 LB), 30 lb', 'one case: its size, once');
  assert.equal(log(2, kase, caseUs), '2 x Case (6 x 5 LB), 60 lb off stock');
  assert.equal(log(0.5, kase, caseUs), '0.5 x Case (6 x 5 LB), 15 lb off stock');
  assert.equal(log(2, bib, bibUs), '2 x BIB (2.5 Gallon), 640 fl oz off stock');
  assert.equal(log(2, ukCase, caseUk), '2 x Case (6 x 2 l), 24 l off stock', 'a UK site the same');
  assert.equal(wasteLoggedWords({ qty: 2, unit: kase, qtyBase: 60 }, 'lb', 'Mozzarella'), '2 x Case (6 x 5 LB) of Mozzarella, 60 lb off stock');
  assert.equal(wasteLoggedWords({ qty: 1, unit: ukCase, qtyBase: 12000 }, 'ml', 'Cola'), '1 x Case (6 x 2 l), 12 l of Cola');
  // a case that changed size since: the real amount, and still one weight
  assert.equal(wasteQtyWords({ qty: 1, unit: kase, qtyBase: 32 }, 'lb'), '1 x Case (6 x 5 LB), 32 lb off stock');
  // a pack name the phone stored before waste by batch (no size added), and figures read back as text
  assert.equal(wasteQtyWords({ qty: '2', unit: 'Case - 4/Pack (5 LB)', qtyBase: '40' }, 'lb'), '2 x Case - 4/Pack (5 LB), 40 lb off stock');
  for (const [qty, unit, item] of [[1, bag, bagUs], [2, bag, bagUs], [2, kase, caseUs], [0.5, kase, caseUs], [2, bib, bibUs], [3, ukCase, caseUk]]) {
    const w = log(qty, unit, item);
    assert.match(w, /^[\d.,]+ x /, `${w}: the figure never runs into the pack name`);
    noDash(w);
  }
  // one waste, one weight: the size of one never sits beside the total
  assert.doesNotMatch(log(2, kase, caseUs), /30 lb/);
  assert.doesNotMatch(log(2, bib, bibUs), /320 fl oz/);
  // End of day says the same 'x' way beside its box
  assert.equal(amountInUnit(10, '@b', bagUs), '2 x 5 lb Bag, 10 lb');
  assert.equal(amountInUnit(60, '@c', caseUs), '2 x Case (6 x 5 LB), 60 lb');
});

test('4. unit codes, plain unit words and Batch read exactly as before', () => {
  assert.equal(wasteQtyWords({ qty: 2, unit: 'kg', qtyBase: 2000 }, 'g'), '2 kg');
  assert.equal(wasteQtyWords({ qty: 0.5, unit: 'kg', qtyBase: 500 }, 'g'), '0.5 kg, 500 g off stock');
  assert.equal(wasteQtyWords({ qty: 1, unit: 'qt_us', qtyBase: 32 }, 'floz_us'), '1 qt, 32 fl oz off stock');
  assert.equal(wasteQtyWords({ qty: 3, unit: 'fl oz', qtyBase: 3 }, 'floz_us'), '3 fl oz', 'a unit said as it is');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'dozen', qtyBase: 24 }, 'each'), '2 dozen, 24 each off stock');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'slice', qtyBase: 0.1 }, 'lb'), '2 slices, 0.1 lb off stock', 'a bridge unit word');
  assert.equal(wasteQtyWords({ qty: 2, unit: 'Bag', qtyBase: 10 }, 'lb'), '2 Bags, 10 lb off stock', 'an old phone row with a one word pack name');
  assert.equal(wasteQtyWords({ qty: 3, unit: 'item', qtyBase: null }, null), '3 items', 'an End of day row');
  assert.equal(wasteQtyWords({ qty: 1, unit: 'Batch (384 fl oz)', qtyBase: 384 }, 'floz_us'), '1 Batch (384 fl oz)');
  assert.equal(wasteQtyWords({ qty: 0.5, unit: 'Batch (384 fl oz)', qtyBase: 192 }, 'floz_us'), '0.5 Batch (384 fl oz), 192 fl oz off stock');
  assert.equal(wasteLoggedWords({ qty: 1, unit: 'Batch (5 kg)', qtyBase: 5000 }, 'g', 'Dough'), '1 Batch (5 kg) of Dough');
  assert.equal(wasteQtyWords({ qty: 500, unit: 'g', qtyBase: 500 }, 'g'), '500 g', 'the base unit: as typed');
});

// ── 5 and 6. the phone: the wait words by the button, and never stale ───────────────────────────────
test('5. phone End of day: a tap inside the gap says why just above Book anyway, and only while those lines are held', () => {
  const phone = read('src/surfaces/manager/ManagerCloseDown.jsx');
  const book = between(phone, 'const book = async', 'if (!pin) return');
  assert.ok(book.includes("if (step === 'wait') { setWaitKey(hold.key); return; }"), "the 'wait' tap keeps which held lines it was");
  assert.ok(book.indexOf("if (step === 'wait')") < book.indexOf("await managerApprove(loc, pin, 'waste.closedown'"), 'and books nothing');
  assert.doesNotMatch(phone, /setErr\(holdWaitWords/, 'never in the box at the top of the sheet');
  // where it shows: after every line and just above the button, never at the top
  const errAt = phone.indexOf('{err && <div role="alert"');
  const linesAt = phone.indexOf('{(rows || []).map((r) => {');
  const waitAt = phone.indexOf("{waitKey === hold.key ? holdWaitWords('book') : closeDownHeldWords(hold.over.length)}");
  const buttonAt = phone.indexOf("{busy ? 'Booking…' : buttonWords}");
  assert.ok(errAt > 0 && errAt < linesAt, 'the top box is above the lines');
  assert.ok(waitAt > linesAt && waitAt > phone.indexOf('{ask && (') && waitAt < buttonAt, 'the wait words are by the button');
  assert.match(phone, /\{rows && rows\.length > 0 && confirming && \(\n\s+<div role="alert"[^\n]*\{waitKey === hold\.key \? holdWaitWords\('book'\)/, 'only while the lines are held');
  noDash(holdWaitWords('book'));

  // the sheet's steps, with its own rules: the worked case (3 batches of sauce typed, none on hand)
  const row = { inventory_item_id: 'sauce', name: 'Tomato sauce', unit: 'floz_us', on_hand: -40, made_today: 0, delivered_today: 0, packs: [], bridges: [], batch: { yield_qty: 384, yield_unit: 'floz_us' } };
  const item = unitItemFromPhone(row);
  const unitFor = () => ({ item, token: BATCH_TOKEN });
  const holdOf = (text) => closeDownHold([row], () => {
    const l = closeDownLines([row], { sauce: text }, unitFor)[0];
    return l ? { token: BATCH_TOKEN, qtyBase: l.qty_base, qty: typedBase(text) } : null;
  });
  let armed = null;
  let waitKey = null;
  // what sits just above the button (null: nothing, the button says Book as waste)
  const byButton = (hold) => (hold.over.length && armedFor(armed, hold.key) ? (waitKey === hold.key ? holdWaitWords('book') : closeDownHeldWords(hold.over.length)) : null);
  const tap = (hold, now) => {
    const step = holdStep(armed, hold.over.length ? hold.key : null, now);
    if (step === 'arm') { armed = { key: hold.key, at: now }; waitKey = null; return 'held'; }
    if (step === 'wait') { waitKey = hold.key; return 'wait'; }
    waitKey = null; return 'booked';
  };
  const three = holdOf('3');
  assert.equal(three.over.length, 1);
  assert.equal(tap(three, 0), 'held');
  assert.equal(byButton(three), closeDownHeldWords(1));
  assert.equal(tap(three, 600), 'wait');
  assert.equal(byButton(three), holdWaitWords('book'), 'the words change right by the button');
  // the cook types 1 in place of 3: nothing is held, so nothing by the button says Book anyway
  waitKey = null;   // typeLeft clears it
  assert.equal(byButton(holdOf('1')), null);
  assert.equal(tap(holdOf('1'), 700), 'booked', '1 batch books at once, as before');
  // a press after the gap books a held line
  armed = null;
  assert.equal(tap(three, 1000), 'held');
  assert.equal(tap(three, 1000 + 1500), 'booked');
});

test('6. both phone sheets: a new figure or Unit clears the words at the top, so they never name a button that has gone', () => {
  const close = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(close, /const typeLeft = \(id, text\) => \{\n\s+setErr\(''\); setWaitKey\(null\);/);
  assert.match(close, /const pickUnit = \(id, token\) => \{ setErr\(''\); setWaitKey\(null\); setUnitOf\(\(m\) => \(\{ \.\.\.m, \[id\]: token \}\)\); \};/);
  assert.match(close, /onChange=\{\(e\) => typeLeft\(id, e\.target\.value\)\}/);
  assert.match(close, /onChange=\{\(e\) => pickUnit\(id, e\.target\.value\)\}/);
  assert.doesNotMatch(close, /onChange=\{\(e\) => setUnitOf\(/, 'no Unit pick that leaves the words up');
  const stock = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(stock, /value=\{waste\.qty\} onChange=\{\(e\) => \{ setErr\(''\); setWaste\(\(w\) => \(\{ \.\.\.w, qty: e\.target\.value \}\)\); \}\}/);
  assert.match(stock, /<select aria-label="Unit" value=\{wasteToken \|\| ''\} onChange=\{\(e\) => \{ setErr\(''\); setWaste\(\(w\) => \(\{ \.\.\.w, unit: e\.target\.value \}\)\); \}\}/);
  // the phone waste sheet still says the wait words (its box sits just above a short form)
  assert.match(between(stock, 'const logWaste = async', 'if (!pin) {'), /if \(step === 'wait'\) \{ setErr\(holdWaitWords\('log'\)\); return; \}/);
});
