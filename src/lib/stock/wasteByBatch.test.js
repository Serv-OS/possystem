// src/lib/stock/wasteByBatch.test.js
//
// Waste by batch (14 Dec 2026), end to end without a database:
//   1. logWaste (lib/stock/waste.js, the Back Office and POS writer) is run for real with a stand in
//      for supabase-js: 1 Batch of Tomato sauce sends qty_base 384 and 'Batch (384 fl oz)', 0.5 sends
//      192, 2 Bags of Mozzarella send 10 lb, a quantity in the base unit sends exactly what it sent
//      before (and makes no recipe read), a unit that cannot convert writes nothing and says so in
//      plain words with no dash, and Training Mode writes nothing.
//   2. The Manager app's item read (supabase/functions/_shared/stockPhone.js items and unitsFor) sends
//      every pack, the unit bridges and the batch, so the phone offers the same list.
//   3. Every waste screen is wired to the one list (source pins), and the End of day close down is
//      open to one site companies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { wasteUnitChoices, unitItemFromPhone, bestWasteToken, wasteQtyBase, BATCH_TOKEN } from './wasteUnits.js';
import { items as phoneItems, unitsFor } from '../../../supabase/functions/_shared/stockPhone.js';
import { setTrainingMode } from '../trainingMode.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');

// ── a stand in for src/lib/supabase.js (waste.js imports it without an extension, as Vite allows) ──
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
const { logWaste, fetchBatchYields, fetchWasteStockItems, wasteUnitRefusal } = await import('./waste.js');

// A small PostgREST: eq / is / in filters, ranges, maybeSingle, the exact count, and every request kept.
function makeDb(tables) {
  const calls = [];
  const from = (table) => {
    const st = { table, filters: [], lo: null, hi: null, single: false, count: false };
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
        calls.push({ table, filters: st.filters });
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
  return { calls, rpcs, from, rpc: async (name, args) => { rpcs.push({ name, args }); return { data: { ok: true, id: 'w1' }, error: null }; } };
}

const LOC = 'loc-1';
const SAUCE_ID = 'sauce-1', MOZZ_ID = 'mozz-1';
const world = () => ({
  inventory_items: [
    { id: SAUCE_ID, location_id: LOC, name: 'Tomato sauce', base_unit: 'floz_us', current_cost: 0.05, kind: 'MADE', archived_at: null },
    { id: MOZZ_ID, location_id: LOC, name: 'Mozzarella', base_unit: 'lb', current_cost: 4, kind: 'PURCHASED', archived_at: null },
  ],
  inventory_item_conversions: [],
  item_packaging_formats: [{ id: 'bag', location_id: LOC, inventory_item_id: MOZZ_ID, name: 'Bag', qty_in_base: 5, is_count_default: true, archived_at: null }],
  recipes: [
    { id: 'r-sauce', location_id: LOC, output_item_id: SAUCE_ID, yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null },
    { id: 'r-old', location_id: LOC, output_item_id: SAUCE_ID, yield_qty: 128, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-01-01T00:00:00Z', archived_at: null },
  ],
});
const sent = (db) => { assert.equal(db.rpcs.length, 1, 'one database call'); assert.equal(db.rpcs[0].name, 'stock_record_waste'); return db.rpcs[0].args; };

test('logWaste: 1 Batch of Tomato sauce takes 384 fl oz off and says Batch (384 fl oz); 0.5 takes 192', async () => {
  for (const [qty, base] of [[1, 384], [0.5, 192], [2, 768]]) {
    const db = makeDb(world()); globalThis.__wasteDb = db;
    const r = await logWaste({ inventoryItemId: SAUCE_ID, qty, unit: BATCH_TOKEN, reason: 'Out of date' }, LOC);
    assert.equal(r.error, null);
    const a = sent(db);
    assert.equal(a.p_event.kind, 'item');
    assert.equal(a.p_event.qty, qty, 'the number typed');
    assert.equal(a.p_event.unit, 'Batch (384 fl oz)');
    assert.equal(a.p_event.qty_base, base, 'what comes off stock, costed by the database at the item\'s cost');
    assert.deepEqual(a.p_lines, [{ item_id: SAUCE_ID, qty_base: base }]);
    assert.ok(db.calls.some((c) => c.table === 'recipes'), 'the batch size is read fresh from the recipe');
  }
});

test('logWaste: 2 Bags of Mozzarella take 10 lb off', async () => {
  const db = makeDb(world()); globalThis.__wasteDb = db;
  await logWaste({ inventoryItemId: MOZZ_ID, qty: 2, unit: '@bag', reason: 'Damaged' }, LOC);
  const a = sent(db);
  assert.equal(a.p_event.qty_base, 10);
  assert.equal(a.p_event.unit, 'Bag (5 lb)');
});

test('logWaste: a quantity in the base unit is sent exactly as before, and makes no recipe read', async () => {
  for (const [id, unit, qty] of [[SAUCE_ID, 'floz_us', 3], [MOZZ_ID, 'lb', 2.5], [MOZZ_ID, undefined, 7]]) {
    const db = makeDb(world()); globalThis.__wasteDb = db;
    await logWaste({ inventoryItemId: id, qty, unit, reason: 'Other', note: 'n' }, LOC);
    const a = sent(db);
    const base = id === SAUCE_ID ? 'floz_us' : 'lb';
    assert.equal(a.p_event.qty, qty);
    assert.equal(a.p_event.unit, base, 'the unit code, as before');
    assert.equal(a.p_event.qty_base, qty, 'the figure typed, as before');
    assert.deepEqual(a.p_lines, [{ item_id: id, qty_base: qty }]);
    assert.ok(!db.calls.some((c) => c.table === 'recipes'), 'today\'s reads only');
  }
});

test('logWaste: a unit that cannot convert, or a Batch with no recipe, writes nothing and says so with no dash', async () => {
  let db = makeDb(world()); globalThis.__wasteDb = db;
  let r = await logWaste({ inventoryItemId: SAUCE_ID, qty: 1, unit: 'kg' }, LOC);
  assert.equal(db.rpcs.length, 0, 'nothing written');
  assert.equal(r.error.message, 'That unit does not work for Tomato sauce. Pick one of the units in the list.');
  assert.doesNotMatch(r.error.message, /[–—]/);
  db = makeDb(world()); globalThis.__wasteDb = db;
  r = await logWaste({ inventoryItemId: MOZZ_ID, qty: 1, unit: BATCH_TOKEN }, LOC);
  assert.equal(db.rpcs.length, 0);
  assert.equal(r.error.message, 'Mozzarella has no batch recipe with a size. Pick another unit.');
  assert.equal(wasteUnitRefusal('X', true), 'X has no batch recipe with a size. Pick another unit.');
});

test('logWaste: Training Mode writes nothing and reads nothing', async () => {
  const db = makeDb(world()); globalThis.__wasteDb = db;
  setTrainingMode(true);
  try {
    const r = await logWaste({ inventoryItemId: SAUCE_ID, qty: 1, unit: BATCH_TOKEN }, LOC);
    assert.equal(r.training, true);
    assert.equal(db.rpcs.length + db.calls.length, 0);
  } finally { setTrainingMode(false); }
});

test('fetchBatchYields and the POS stock list: the newest live batch or prep recipe, and each item\'s Unit choice', async () => {
  const db = makeDb(world()); globalThis.__wasteDb = db;
  const y = await fetchBatchYields(LOC);
  assert.equal(y.error, null);
  assert.deepEqual(y.data[SAUCE_ID], { yieldQty: 384, yieldUnit: 'floz_us', recipeId: 'r-sauce' });
  const s = await fetchWasteStockItems(LOC);
  assert.equal(s.error, null);
  const sauce = s.data.find((i) => i.id === SAUCE_ID);
  const mozz = s.data.find((i) => i.id === MOZZ_ID);
  assert.equal(wasteUnitChoices(sauce.unitItem, { currency: 'USD' })[0].label, 'Batch (384 fl oz)');
  assert.deepEqual(wasteUnitChoices(mozz.unitItem, { currency: 'USD' }).map((c) => c.label).slice(0, 3), ['Bag (5 lb)', 'lb', 'oz']);
  assert.equal(sauce.currentCost, 0.05);
});

// ── the Manager app's item read ──────────────────────────────────────────────────────────────────
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function phoneSb(db) {
  const calls = [];
  const from = (table) => {
    const st = { filters: [], lo: 0, hi: null };
    const q = {
      select: () => q, order: () => q,
      eq: (k, v) => { st.filters.push([k, 'eq', v]); return q; },
      is: (k, v) => { st.filters.push([k, 'is', v]); return q; },
      in: (k, v) => { st.filters.push([k, 'in', v]); calls.push({ table, in: v.length }); return q; },
      range: (a, b) => { st.lo = a; st.hi = b; return q; },
      then: (res, rej) => {
        let rs = (db[table] || []).filter((r) => st.filters.every(([k, op, v]) => (op === 'eq' ? r[k] === v : op === 'in' ? v.includes(r[k]) : (r[k] ?? null) === v)));
        if (st.hi != null) rs = rs.slice(st.lo, st.hi + 1);
        return Promise.resolve({ data: rs, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, calls };
}

test('Manager app: stock.items sends every pack, the unit bridges and the batch; the phone offers Batch first', async () => {
  const L = U(1), SAUCE = U(2), MOZZ = U(3), OLD = U(4);
  const db = {
    inventory_items: [
      { id: SAUCE, location_id: L, name: 'Tomato sauce', base_unit: 'floz_us', kind: 'MADE', is_tracked: true, archived_at: null },
      { id: MOZZ, location_id: L, name: 'Mozzarella', base_unit: 'lb', kind: 'PURCHASED', is_tracked: true, archived_at: null },
      { id: OLD, location_id: L, name: 'Bought sauce', base_unit: 'floz_us', kind: 'PURCHASED', is_tracked: true, archived_at: null },
    ],
    item_packaging_formats: [
      { id: U(10), location_id: L, inventory_item_id: MOZZ, name: 'Bag', qty_in_base: 5, is_count_default: true, archived_at: null },
      { id: U(11), location_id: L, inventory_item_id: MOZZ, name: 'Case', qty_in_base: 30, is_count_default: false, archived_at: null },
    ],
    inventory_item_conversions: [{ id: U(20), location_id: L, inventory_item_id: MOZZ, from_qty: 1, from_unit: 'each', to_qty: 0.5, to_unit: 'lb', archived_at: null }],
    recipes: [
      { id: U(30), location_id: L, output_item_id: SAUCE, yield_qty: 384, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null },
      { id: U(31), location_id: L, output_item_id: OLD, yield_qty: 99, yield_unit: 'floz_us', recipe_type: 'PREP', updated_at: '2026-12-01T00:00:00Z', archived_at: null },
    ],
  };
  const sb = phoneSb(db);
  const r = await phoneItems(sb, L, 0);
  const by = Object.fromEntries(r.items.map((i) => [i.name, i]));
  assert.deepEqual(by['Tomato sauce'].batch, { yield_qty: 384, yield_unit: 'floz_us' });
  assert.equal(by['Bought sauce'].batch, null, 'a bought item never wastes by the batch');
  assert.deepEqual(by.Mozzarella.packs.map((p) => p.name), ['Bag', 'Case']);
  assert.deepEqual(by.Mozzarella.count_pack, { name: 'Bag', qty: 5 }, 'count_pack as before, for counting');
  assert.equal(by.Mozzarella.bridges.length, 1);
  assert.ok(sb.calls.filter((c) => c.in != null).every((c) => c.in <= 100), 'ids 100 a request');
  // what the phone shows and sends
  const sauce = unitItemFromPhone(by['Tomato sauce']);
  const choices = wasteUnitChoices(sauce, { currency: 'USD' });
  assert.equal(choices[0].label, 'Batch (384 fl oz)');
  assert.equal(wasteQtyBase(1, bestWasteToken(choices), sauce), 384);
  assert.deepEqual(wasteUnitChoices(unitItemFromPhone(by.Mozzarella), { currency: 'USD' }).map((c) => c.label), ['Bag (5 lb)', 'Case (30 lb)', 'lb', 'oz', 'mg', 'g', 'kg', 'each (0.5 lb)', 'dozen (6 lb)']);
  // the close down list gets the same per line (manager-approve waste.closedown list)
  const u = await unitsFor(sb, L, [SAUCE, MOZZ]);
  assert.equal(u.byItem[SAUCE].kind, 'MADE', 'kinds are read when the caller has none');
  assert.deepEqual(u.byItem[SAUCE].batch, { yield_qty: 384, yield_unit: 'floz_us' });
  assert.deepEqual(await unitsFor(sb, L, []), { byItem: {} });
});

// ── the screens: one list, one writer ────────────────────────────────────────────────────────────
test('wiring: every screen that wastes a stock item uses the item\'s own Unit list', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.doesNotMatch(bo, /<UnitOptions/, 'Back Office no longer offers every unit of the site');
  assert.match(bo, /\{choices\.map\(c => <option key=\{c\.token\} value=\{c\.token\}>\{c\.label\}<\/option>\)\}/);
  // Peter, 15 Dec 2026: a picked item opens where startToken says (Batch for made in house, the base unit for bought)
  assert.match(bo, /const pick = \(it\) => \{ setRow\(r => \(\{ \.\.\.r, item: it, qty: '', unit: startToken\(choicesOf\(it\), it\.baseUnit\) \|\| it\.baseUnit \}\)\);/, 'Batch or the base unit is picked first (and the Qty starts empty)');
  assert.match(bo, /await logWaste\(\{ inventoryItemId: row\.item\.id, qty: row\.qty, unit: unitNow,/);
  assert.match(bo, /fetchBatchYields\(loc\)/);
  assert.match(bo, /<td style=\{\{ padding: '6px 8px', borderBottom: '1px solid var\(--bg2\)' \}\}>\{qtyCell\(w\)\}<\/td>/, 'the log says what came off stock');
  assert.match(bo, /<PosWasteModal open=\{showProductWaste\}[^\n]*stockItems=\{false\}/, 'its own form wastes stock items');

  const close = read('src/backoffice/sections/stock/FreshCloseDown.jsx');
  assert.match(close, /closeDownWasteLines\(rows, left, /, 'each line is turned into the base unit before it is booked');
  assert.match(close, /\{choices\.map\(\(c\) => <option key=\{c\.token\} value=\{c\.token\}>\{c\.label\}<\/option>\)\}/);

  const pos = read('src/components/PosWasteModal.jsx');
  assert.match(pos, /await logWaste\(\{\n\s+inventoryItemId: stockItem\.id, qty: n, unit: stockToken, reason: reasonNow, note: note\.trim\(\) \|\| null, source: 'pos', pin: pinNow\.current,/);
  assert.match(pos, /if \(mode === 'stock'\) \{ await submitStock\(\); return; \}/, 'the PIN prompt sends either path again');
  assert.match(pos, /\{stockItems && links && liveStockCount > 0 && \(/, 'the Stock item path only where the venue runs stock');
  assert.match(pos, /wasteUnitChoices\(stockItem\.unitItem, \{ currency: getActiveCurrencyCode\(\) \}\)/);
  assert.match(pos, /fetchWasteStockItems\(loc\)\.then/);

  const phone = read('src/surfaces/manager/ManagerStock.jsx');
  assert.match(phone, /wasteUnitChoices\(wasteUnit, \{ currency \}\)/);
  assert.match(phone, /unit: unitWords, qty_base: base,/);
  assert.doesNotMatch(phone, /inPacks/, 'no more pack or base only switch');
  const phoneClose = read('src/surfaces/manager/ManagerCloseDown.jsx');
  assert.match(phoneClose, /const lines = closeDownLines\(rows, typed, unitFor\);/);
  const fn = read('supabase/functions/manager-approve/index.ts');
  assert.match(fn, /await stockPhone\.unitsFor\(sb, loc, res\.data\.rows\.map\(\(r: any\) => r\.inventory_item_id\)\)/, 'the phone close down list carries the units');

  // Reports > Waste, By item: the quantity off stock in spoken units ('384 fl oz', never 'floz_us')
  assert.match(read('src/backoffice/sections/reports/StockWaste.jsx'), /_qty: r\.unit \? `\$\{r\.qty \?\? ''\} \$\{spokenUnit\(r\.unit\)\}` : r\.qty,/);

  const w = read('src/lib/stock/waste.js');
  assert.doesNotMatch(w, /Can't convert/, 'the old refusal with a dash is gone');
  for (const line of w.split('\n').filter((l) => /new Error\(/.test(l))) assert.doesNotMatch(line, /[–—]/, line.trim());
  assert.match(w, /try \{ qtyBase = wasteQtyBase\(Number\(qty\), token, itemCtx\); \}/);
});

test('End of day fresh close down: every company, one site or many', () => {
  const bo = read('src/backoffice/sections/Wastage.jsx');
  assert.doesNotMatch(bo, /sc\.multi && <button onClick=\{\(\) => setCloseDown\(true\)\}/);
  assert.match(bo, /<button onClick=\{\(\) => setCloseDown\(true\)\}[^\n]*>End of day<\/button>/);
});

test('words a person reads on the new screens: no dash, no till', () => {
  const files = ['src/lib/stock/wasteUnits.js', 'src/backoffice/sections/stock/FreshCloseDown.jsx', 'src/surfaces/manager/ManagerStock.jsx', 'src/surfaces/manager/ManagerCloseDown.jsx'];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/'([^'\n]*)'|`([^`\n]*)`/g)) {
      const t = m[1] ?? m[2];
      assert.doesNotMatch(t, /[–—]/, `${f}: ${t}`);
      assert.doesNotMatch(t, /\btill\b/i, `${f}: ${t}`);
    }
  }
  const pos = read('src/components/PosWasteModal.jsx');
  const stockPart = pos.slice(pos.indexOf("{mode === 'stock' && ("), pos.indexOf("{mode === 'menu' && (<>"));
  assert.ok(stockPart.length > 500);
  assert.doesNotMatch(stockPart, /[–—]|\btill\b/i, 'the Stock item path');
  const submitStock = pos.slice(pos.indexOf('const submitStock'), pos.indexOf('const submit = async'));
  assert.doesNotMatch(submitStock, /[–—]|\btill\b/i);
});
