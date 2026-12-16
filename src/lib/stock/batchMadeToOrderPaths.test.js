// src/lib/stock/batchMadeToOrderPaths.test.js
//
// Gap C, every path: a made to order item is never logged as a batch at a site. The real
// lib/stock/production.js and lib/prep.js run here against an in memory database; only the
// database client, the venue clock, the costing context, the item cost and the stock ledger
// writer are stand ins (the ledger writer records each movement it is handed).
//
//   New batch                       produceBatch
//   Complete... on a planned batch  completePlannedBatch
//   the daily plan                  ensureTodaysPlannedBatches
//   the Manager app prep tick       recordPrep (planned batch, and no planned batch), and on a paired
//                                   device, which cannot read the site row, through the snapshot's mark
//
// and the other side: Made here, Bought in, no site row at all (a company with one site) and a
// failed read all still log the batch as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const SRC = new URL('../../', import.meta.url);
const STUBS = {
  'lib/supabase': `export const isMock = false;
export const supabase = { from: (t) => globalThis.__gapc.from(t), rpc: (f, a) => globalThis.__gapc.rpc(f, a) };
export const getLocationId = async () => globalThis.__gapc.loc;
export const getActiveLocationSync = () => globalThis.__gapc.loc;`,
  'lib/locationTime': `export const getLocationConfig = async () => ({ timezone: 'Europe/London' });
export const buildScheduleCtx = () => ({ isoDay: 3, ymd: '2026-12-16' });`,
  'lib/stock/costing.js': 'export const componentUnitCost = () => 0.002;',
  'lib/stock/recipes.js': 'export const buildCostingCtx = async () => globalThis.__gapc.ctx;',
  'lib/stock/data.js': `export const postStockMovement = async (m, loc) => { globalThis.__gapc.moves.push({ ...m, loc }); return { error: null }; };`,
  'lib/trainingMode': 'export const isTrainingMode = () => false;',
};
const stubKey = (href) => {
  const rel = href.slice(SRC.href.length);
  for (const k of Object.keys(STUBS)) if (rel === k || rel === `${k}.js` || rel === k.replace(/\.js$/, '')) return k;
  return null;
};
const isFile = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL || '';
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && parent.startsWith(SRC.href)) {
      const base = new URL(specifier, parent);
      const k = stubKey(base.href);
      if (k) return { url: `gapc-stub:${k}`, shortCircuit: true };
      for (const ext of ['', '.js']) {
        const u = new URL(base.href + ext);
        if (isFile(u)) return { url: u.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('gapc-stub:')) return { format: 'module', source: STUBS[url.slice('gapc-stub:'.length)], shortCircuit: true };
    return next(url, context);
  },
});

// ── an in memory PostgREST, just what these paths ask of it ──────────────────────────────────────
class Query {
  constructor(w, table) { this.w = w; this.table = table; this.filters = []; this.op = 'select'; this.single = false; this.ret = false; }
  select() { if (this.op !== 'select') this.ret = true; return this; }
  eq(c, v) { this.filters.push((r) => String(r[c]) === String(v)); return this; }
  neq(c, v) { this.filters.push((r) => String(r[c]) !== String(v)); return this; }
  in(c, vs) { const set = new Set((vs || []).map(String)); this.filters.push((r) => set.has(String(r[c]))); return this; }
  not(c, op, v) { assert.equal(op, 'is'); this.filters.push((r) => (v === null ? r[c] != null : r[c] !== v)); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle() { this.single = true; return this; }
  insert(row) { this.op = 'insert'; this.rows = Array.isArray(row) ? row : [row]; return this; }
  update(patch) { this.op = 'update'; this.patch = patch; return this; }
  upsert(row) { this.op = 'upsert'; this.rows = Array.isArray(row) ? row : [row]; return this; }
  then(ok, bad) { return Promise.resolve().then(() => this.run()).then(ok, bad); }
  run() {
    const w = this.w;
    w.reads.push(this.table);
    if (this.table === 'stock_co_item_sites' && w.failSupplyRead) return { data: null, error: { message: 'fetch failed' } };
    // a paired Manager app device: the read rule of the site rows lets Back Office logins only, so no row, no error
    if (this.table === 'stock_co_item_sites' && w.device && this.op === 'select') return { data: this.single ? null : [], error: null };
    const all = (w.db[this.table] ||= []);
    const match = (r) => this.filters.every((f) => f(r));
    if (this.op === 'insert' || this.op === 'upsert') {
      const made = this.rows.map((r) => ({ id: r.id || `${this.table}-${++w.seq}`, ...r }));
      if (this.table === 'production_batches') {
        for (const r of made) {
          if (r.schedule_id && all.some((x) => x.schedule_id === r.schedule_id && x.planned_for === r.planned_for)) return { data: null, error: { code: '23505', message: 'duplicate' } };
        }
      }
      all.push(...made);
      return { data: this.single ? made[0] : made, error: null };
    }
    if (this.op === 'update') {
      const hit = all.filter(match);
      for (const r of hit) Object.assign(r, this.patch);
      return { data: this.single ? hit[0] || null : hit, error: null };
    }
    const hit = all.filter(match).map((r) => ({ ...r }));
    return { data: this.single ? hit[0] || null : hit, error: null };
  }
}

const SITE = 'site-b';
function world({ how = 'to_order', siteRow = true, failSupplyRead = false, device = false } = {}) {
  const w = {
    loc: SITE, seq: 0, calls: [], moves: [], reads: [], failSupplyRead, device,
    ctx: { itemsById: { dough: { id: 'dough', name: 'Dough ball', baseUnit: 'each', itemConversions: [] }, flour: { id: 'flour', name: 'Flour', baseUnit: 'g', itemConversions: [] } } },
    db: {
      recipes: [{ id: 'r-dough', location_id: SITE, name: 'Dough recipe', output_item_id: 'dough', yield_qty: 10, yield_unit: 'each', wastage_pct: 0 }],
      recipe_lines: [{ id: 'l1', location_id: SITE, recipe_id: 'r-dough', component_item_id: 'flour', qty: 1000, unit: 'g', usable_pct: null, sort_order: 1 }],
      stock_co_item_sites: siteRow ? [{ location_id: SITE, site_item_id: 'dough', supply_mode: how }] : [],
      prep_schedule: [{ id: 'ps1', location_id: SITE, name: 'Dough ball', qty: 20, unit: 'each', due_time: '10:00', days_of_week: null, active: true, recipe_id: 'r-dough', output_item_id: 'dough' }],
      production_batches: [],
      prep_log: [],
    },
  };
  w.from = (t) => new Query(w, t);
  // 5.12.308: a database before 20270130a has no stock_batch_make; a test that has it sets w.server
  w.rpc = async (fn, args) => { w.calls.push([fn, args]); return w.server ? w.server(fn, args) : { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } }; };
  globalThis.__gapc = w;
  return w;
}

const P = await import(new URL('lib/stock/production.js', SRC).href);
const Prep = await import(new URL('lib/prep.js', SRC).href);
const H = await import(new URL('lib/stock/batchHowRules.js', SRC).href);
const WORDS = 'Dough ball is made to order at this site, so a sale takes its ingredients. No batch is logged, so stock is not taken off twice.';
const plannedRow = (w) => { w.db.production_batches.push({ id: 'b1', location_id: SITE, schedule_id: 'ps1', planned_for: '2026-12-16', recipe_id: 'r-dough', output_item_id: 'dough', output_name: 'Dough ball', planned_qty: 20, output_unit: 'each', status: 'PLANNED' }); };

test('New batch (produceBatch): a made to order item is refused in words, nothing is written', async () => {
  const w = world();
  const r = await P.produceBatch({ recipeId: 'r-dough', actualQty: 10, outputUnit: 'each' }, SITE);
  assert.equal(r.data, null);
  assert.equal(r.error?.code, H.MADE_TO_ORDER);
  assert.equal(r.error?.message, WORDS);
  assert.deepEqual(w.moves, [], 'no stock movement');
  assert.deepEqual(w.db.production_batches, [], 'no batch row');
});

test('Complete... (completePlannedBatch): a planned batch of a made to order item is refused, it stays planned', async () => {
  const w = world();
  plannedRow(w);
  const r = await P.completePlannedBatch('b1', 20, SITE);
  assert.equal(r.error?.code, H.MADE_TO_ORDER);
  assert.equal(r.error?.message, WORDS);
  assert.deepEqual(w.moves, []);
  assert.equal(w.db.production_batches[0].status, 'PLANNED');
  assert.deepEqual(w.db.prep_log, [], 'no cook is logged from Back Office either');
});

test('the daily plan (ensureTodaysPlannedBatches): no batch is planned for a made to order item', async () => {
  const w = world();
  w.db.prep_schedule.push({ id: 'ps2', location_id: SITE, name: 'Pizza sauce', qty: 5, unit: 'l', due_time: null, days_of_week: [3], active: true, recipe_id: 'r-sauce', output_item_id: 'sauce' });
  w.db.stock_co_item_sites.push({ location_id: SITE, site_item_id: 'sauce', supply_mode: 'batches' });
  const r = await P.ensureTodaysPlannedBatches(SITE);
  assert.equal(r.data, 1);
  assert.deepEqual(w.db.production_batches.map((b) => b.schedule_id), ['ps2'], 'the Made here item is planned, the made to order one is not');
});

test('the daily plan: a schedule row with no made item of its own is read through its recipe', async () => {
  const w = world();
  w.db.prep_schedule[0].output_item_id = null;
  const r = await P.ensureTodaysPlannedBatches(SITE);
  assert.equal(r.data, 0);
  assert.deepEqual(w.db.production_batches, []);
});

test('the Manager app prep tick (recordPrep): the cook is logged, no batch, and it is the expected outcome, never a failure', async () => {
  const w = world();
  const r = await Prep.recordPrep({ scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 20, unit: 'each', operator: { id: 'u1', name: 'Sam' } }, SITE);
  assert.equal(r.ok, true);
  assert.equal(r.produced, null);
  assert.equal(r.madeToOrder, true, 'the batch path refused it with MADE_TO_ORDER: said as made to order');
  assert.equal(r.produceError, null, 'never the red "stock was NOT updated" line');
  assert.equal(w.db.prep_log.length, 1, 'staff did the cook: the log stays');
  assert.deepEqual(w.moves, []);
  assert.deepEqual(w.db.production_batches, [], 'no plan was made and no batch was written');
});

test('the Manager app prep tick of a batch planned before the switch: refused too, the plan stays', async () => {
  const w = world();
  plannedRow(w);
  const r = await Prep.recordPrep({ scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 20, unit: 'each' }, SITE);
  assert.equal(r.ok, true);
  assert.equal(r.madeToOrder, true);
  assert.equal(r.produceError, null);
  assert.deepEqual(w.moves, []);
  assert.equal(w.db.production_batches[0].status, 'PLANNED');
});

test('a batch that really fails is still a failure (red), never said as made to order', async () => {
  const w = world({ how: 'batches' });
  w.db.recipes[0].output_item_id = null;   // the recipe lost its made item: produceBatch refuses in its own words
  w.db.prep_schedule[0].output_item_id = null;
  const r = await Prep.recordPrep({ scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 20, unit: 'each' }, SITE);
  assert.equal(r.ok, true);
  assert.equal(r.madeToOrder, false);
  assert.equal(r.produceError, 'Recipe has no output stock item');
  assert.deepEqual(H.prepTickNote(r, 'Dough ball'), { tone: 'bad', words: 'Logged, but stock was NOT updated: Recipe has no output stock item' });
});

for (const [label, opts] of [
  ['Made here', { how: 'batches' }],
  ['Bought in', { how: 'bought' }],
  ['no site row (a company with one site)', { siteRow: false }],
  ['the read of the site row failed', { failSupplyRead: true }],
]) {
  test(`${label}: every path logs the batch as before`, async () => {
    let w = world(opts);
    const a = await P.produceBatch({ recipeId: 'r-dough', actualQty: 10, outputUnit: 'each' }, SITE);
    assert.equal(a.error, null);
    assert.deepEqual(w.moves.map((m) => [m.movementType, m.inventoryItemId, Math.round(m.qtyBase)]), [['PRODUCTION_CONSUME', 'flour', -1000], ['PRODUCTION_OUTPUT', 'dough', 10]]);

    w = world(opts);
    assert.equal((await P.ensureTodaysPlannedBatches(SITE)).data, 1, 'planned');
    const b = await P.completePlannedBatch(w.db.production_batches[0].id, 20, SITE);
    assert.equal(b.error, null);
    assert.equal(w.db.production_batches[0].status, 'COMPLETED');
    assert.deepEqual(w.moves.map((m) => m.movementType), ['PRODUCTION_CONSUME', 'PRODUCTION_OUTPUT']);

    w = world(opts);
    const c = await Prep.recordPrep({ scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 20, unit: 'each' }, SITE);
    assert.equal(c.produceError, null);
    assert.equal(c.produced?.status, 'COMPLETED');
  });
}

test('the guard is read before anything is written, in both writing paths', () => {
  const src = fs.readFileSync(new URL('lib/stock/production.js', SRC), 'utf8');
  const produce = src.slice(src.indexOf('export const produceBatch'));
  assert.ok(produce.indexOf('madeToOrderHere(') > 0 && produce.indexOf('madeToOrderHere(') < produce.indexOf(".from('production_batches').insert("), 'produceBatch: before the batch row');
  const complete = src.slice(src.indexOf('export const completePlannedBatch'), src.indexOf('export const produceBatch'));
  assert.ok(complete.indexOf('madeToOrderHere(') > 0 && complete.indexOf('madeToOrderHere(') < complete.indexOf('postStockMovement('), 'completePlannedBatch: before the ledger');
  const plan = src.slice(src.indexOf('export const ensureTodaysPlannedBatches'), src.indexOf('export const completePlannedBatch'));
  assert.match(plan, /for \(const sc of schedulesToPlan\(today, modes, byRecipe, skipScheduleIds\)\)/);
  assert.doesNotMatch(src.slice(src.search(/^import /m)), /[–—]\s*$/m);
});

// ── the Manager app on a paired device ───────────────────────────────────────────────────────────
const TICK = { scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 20, unit: 'each', operator: { id: 'u1', name: 'Sam' } };

test('a paired device cannot read how the site gets the item, so the batch paths alone cannot stop it', async () => {
  const w = world({ device: true });
  const r = await Prep.recordPrep(TICK, SITE);
  assert.equal(r.produceError, null, 'the gap the snapshot mark closes: the device read comes back empty');
  assert.deepEqual(w.moves.map((m) => m.movementType), ['PRODUCTION_CONSUME', 'PRODUCTION_OUTPUT']);
});

test('the Manager app prep tick with the snapshot\'s mark: the cook is logged, nothing is planned or written, said as made to order', async () => {
  for (const planned of [false, true]) {
    const w = world({ device: true });
    if (planned) plannedRow(w);
    const r = await Prep.recordPrep({ ...TICK, madeToOrder: true }, SITE);
    assert.equal(r.ok, true);
    assert.equal(r.produced, null);
    assert.equal(r.madeToOrder, true);
    assert.equal(r.produceError, null, 'the expected outcome: no red failure line');
    assert.deepEqual(H.prepTickNote(r, 'Dough ball'), { tone: 'warn', words: H.madeToOrderLoggedWords('Dough ball') });
    assert.equal(w.db.prep_log.length, 1, 'staff did the cook: the log stays');
    assert.deepEqual(w.moves, [], 'no stock movement');
    assert.equal(w.db.production_batches.length, planned ? 1 : 0, 'no plan made, no batch written');
    if (planned) assert.equal(w.db.production_batches[0].status, 'PLANNED', 'a plan from before stays as it was');
    assert.ok(!w.reads.includes('stock_co_item_sites'), 'no batch path ran at all: the mark decided');
  }
  // a cook with no amount, or no recipe, records exactly as before (no batch was ever tried)
  const w = world({ device: true });
  const r = await Prep.recordPrep({ ...TICK, actualQty: '', madeToOrder: true }, SITE);
  assert.equal(r.produceError, null);
  assert.equal(r.madeToOrder, false, 'no batch was ever tried');
  assert.equal(H.prepTickNote(r, 'Dough ball'), null);
  assert.equal(w.db.prep_log.length, 1);
});

// ── the To make count and the device's daily plan ────────────────────────────────────────────────
// the second cook of the day: Pizza sauce, Made here, scheduled beside the made to order Dough ball
const withSauce = (w) => {
  w.db.recipes.push({ id: 'r-sauce', location_id: SITE, name: 'Sauce recipe', output_item_id: 'sauce', yield_qty: 5, yield_unit: 'l', wastage_pct: 0 });
  w.db.recipe_lines.push({ id: 'l2', location_id: SITE, recipe_id: 'r-sauce', component_item_id: 'flour', qty: 100, unit: 'g', usable_pct: null, sort_order: 1 });
  w.db.prep_schedule.push({ id: 'ps2', location_id: SITE, name: 'Pizza sauce', qty: 5, unit: 'l', due_time: '11:00', days_of_week: null, active: true, recipe_id: 'r-sauce', output_item_id: 'sauce' });
  w.db.stock_co_item_sites.push({ location_id: SITE, site_item_id: 'sauce', supply_mode: 'batches' });
  w.ctx.itemsById.sauce = { id: 'sauce', name: 'Pizza sauce', baseUnit: 'l', itemConversions: [] };
  return w;
};
const SAUCE = { scheduleId: 'ps2', name: 'Pizza sauce', prepDate: '2026-12-16', actualQty: 5, unit: 'l', operator: { id: 'u1', name: 'Sam' } };
// the Back Office queue as BatchesSite reads it (fetchBatches), and its recipes (fetchRecipes: id, outputItemId)
const queueOf = (w) => w.db.production_batches.map((b) => ({ id: b.id, status: b.status, plannedFor: b.planned_for, outputItemId: b.output_item_id || null, recipeId: b.recipe_id, outputName: b.output_name }));
const recipesOf = (w) => w.db.recipes.map((r) => ({ id: r.id, outputItemId: r.output_item_id }));
const BO_MODES = { dough: 'to_order', sauce: 'batches' };

test('the Manager app ticks another cook on a paired device: the made to order cook is never planned (skipScheduleIds)', async () => {
  const w = withSauce(world({ device: true }));
  const r = await Prep.recordPrep({ ...SAUCE, skipScheduleIds: ['ps1'] }, SITE);
  assert.equal(r.produceError, null);
  assert.equal(r.produced?.status, 'COMPLETED', 'the sauce cook is batched as before');
  assert.deepEqual(w.db.production_batches.map((b) => `${b.schedule_id}:${b.status}`), ['ps2:COMPLETED'], 'no Dough ball plan on the device');
  const queue = queueOf(w);
  assert.equal(queue.filter((b) => H.isToMake(b, '2026-12-16', BO_MODES, recipesOf(w))).length, 0, 'Back Office: To make is 0, nothing is left to make');
});

test('To make never counts a plan that can never be completed here (a device plan from before, or one with no item of its own)', async () => {
  for (const ownItem of [true, false]) {
    const w = withSauce(world({ device: true }));
    if (!ownItem) w.db.prep_schedule[0].output_item_id = null;
    // an app that does not send the skip list (or a plan made before the item was switched): the device plans every cook
    await Prep.recordPrep(SAUCE, SITE);
    const dough = w.db.production_batches.find((b) => b.schedule_id === 'ps1');
    assert.equal(dough?.status, 'PLANNED', 'the device planned the made to order cook');
    assert.equal(dough.output_item_id || null, ownItem ? 'dough' : null);
    const queue = queueOf(w);
    const recipes = recipesOf(w);
    const row = queue.find((b) => b.id === dough.id);
    assert.equal(H.queueItemOf(row, recipes), 'dough', 'read through the recipe when the plan has no item of its own');
    assert.equal(H.queueBlocked(row, BO_MODES, recipes), true, 'the queue shows the words in place of Complete');
    assert.equal(queue.filter((b) => H.isToMake(b, '2026-12-16', BO_MODES, recipes)).length, 0, 'To make (0): the plan stays under All only');
    // and Back Office's own Complete... (a login that reads the site row) would be refused, so it is never offered
    w.device = false;
    const done = await P.completePlannedBatch(dough.id, 20, SITE);
    assert.equal(done.error?.code, H.MADE_TO_ORDER);
    assert.equal(w.db.production_batches.find((b) => b.id === dough.id).status, 'PLANNED');
    assert.equal(done.data, null);
  }
});

test('the mark is only ever true: false, missing or junk records the batch as before', async () => {
  for (const mark of [false, undefined, 'yes', 1]) {
    const w = world({ how: 'batches' });
    const r = await Prep.recordPrep({ ...TICK, madeToOrder: mark }, SITE);
    assert.equal(r.produceError, null, String(mark));
    assert.equal(r.produced?.status, 'COMPLETED');
    assert.deepEqual(w.moves.map((m) => m.movementType), ['PRODUCTION_CONSUME', 'PRODUCTION_OUTPUT']);
  }
});

test('the snapshot marks each cook from the site row, and the Manager app hands the mark on and shows it', () => {
  const snap = fs.readFileSync(new URL('../supabase/functions/manager-snapshot/index.ts', SRC), 'utf8');
  const block = snap.slice(snap.indexOf('let kitchenBatches: any[] = [];'), snap.indexOf('} catch { kitchenBatches = []; }'));
  assert.ok(block.length > 500, 'the kitchen batches block');
  assert.match(block, /\.select\('id, name, qty, unit, due_time, days_of_week, active, sort_order, recipe_id, output_item_id'\)/, 'the cook\'s made item and recipe');
  assert.match(block, /sb\.from\('recipes'\)\.select\('id, output_item_id'\)\.eq\('location_id', loc\)/, 'a cook with no made item is read through its recipe, at this site');
  assert.match(block, /sb\.from\('stock_co_item_sites'\)\.select\('site_item_id, supply_mode'\)\.eq\('location_id', loc\)\.in\('site_item_id', /, 'how THIS site gets it');
  assert.match(block, /=== 'to_order'\) toOrder\.add\(/);
  assert.match(block, /madeToOrder: toOrder\.has\(String\(s\.id\)\),/);
  assert.match(block, /\} catch \{ \/\* a failed read: every cook is recorded as before \*\/ \}/, 'a failed read never stops a cook');
  const app = fs.readFileSync(new URL('surfaces/manager/ManagerKitchen.jsx', SRC), 'utf8');
  assert.match(app, /recordPrep\(\{ scheduleId: b\.scheduleId, name: b\.name, prepDate: b\.dueDate, actualQty: n, unit: b\.unit, operator, madeToOrder: b\.madeToOrder === true, skipScheduleIds: toOrderIds \}, loc\)/);
  assert.match(app, /const toOrderIds = allCooks\.filter\(\(x\) => x\.madeToOrder === true && x\.scheduleId\)\.map\(\(x\) => x\.scheduleId\);/, 'every marked cook is left out of the device\'s daily plan');
  assert.match(app, /b\.madeToOrder === true && state !== 'done' && <div[^\n]*\{TO_ORDER_QUEUE\}<\/div>/, 'the cook sees it before recording');
  // after Record: amber for a made to order cook, red only for a batch that failed
  assert.match(app, /const note = prepTickNote\(r, b\.name\);/);
  assert.match(app, /color: note\.tone === 'warn' \? 'var\(--amb,#e8a020\)' : 'var\(--red\)'/);
  assert.doesNotMatch(app, /`Logged, but stock was NOT updated: \$\{r\.produceError\}`/, 'the red words come from prepTickNote, which never gives them for a made to order cook');
  // made to order cooks are listed on their own, never due or overdue
  assert.match(app, /\{grp\.toOrder\.map\(\(b\) => batchRow\(b, b\.status\)\)\}/);
  // 15 Dec 2026 (review): its row has no time line (batchSubWords gives '' for toOrder): never "due 10:00"
  assert.match(app, /const sub = batchSubWords\(b, state, state === 'done' \? timeOf\(b\.completedAtMs, snap\) : ''\);/);
  assert.match(app, /\{sub \? <div style=\{\{ fontSize: 11, color: tone, \.\.\.mono \}\}>\{sub\}<\/div> : null\}/);
  assert.doesNotMatch(app, /: \(b\.dueTime \? `due \$\{b\.dueTime\}` : 'today'\)/, 'the old fall through that said due on a made to order cook');
  assert.match(app, /const batchTotal = grp\.counts\.done \+ grp\.counts\.overdue \+ grp\.counts\.due;/);
  assert.doesNotMatch(block, /\btill\b/i, 'POS, never till');
});

// ── 5.12.308: the database makes the batch, once (stock_batch_make, 20270130a) ────────────────────
const serverOnce = (w) => (fn, a) => {
  assert.equal(fn, 'stock_batch_make');
  const b = w.db.production_batches.find((x) => x.id === a.p_batch) || (a.p_new ? (w.db.production_batches.push({ id: a.p_batch, location_id: a.p_loc, ...a.p_new, status: 'PLANNED' }), w.db.production_batches.at(-1)) : null);
  if (b.status === 'COMPLETED') return { data: { ok: false, already: true, by: b.produced_by_name, at: b.produced_at, qty: b.actual_qty, unit: b.output_unit }, error: null };
  Object.assign(b, { status: 'COMPLETED', actual_qty: a.p_made.qty, output_unit: a.p_made.unit, produced_at: '2026-12-16T15:02:00Z', produced_by_name: a.p_staff });
  return { data: { ok: true, batch: { ...b } }, error: null };
};

test('Complete... and New batch go through the one database function, with every stock line and who', async () => {
  const w = world({ how: 'batches' }); w.server = serverOnce(w); plannedRow(w);
  const r = await P.completePlannedBatch('b1', 20, SITE, { staffId: 'Sam Tester', madeSeen: 0 });
  assert.equal(r.error, null);
  assert.equal(r.data.madeBy, 'Sam Tester');
  assert.deepEqual(w.moves, [], 'this screen moves no stock itself');
  const [, a] = w.calls[0];
  assert.deepEqual([a.p_loc, a.p_batch, a.p_new, a.p_staff, a.p_seen], [SITE, 'b1', null, 'Sam Tester', 0]);
  assert.deepEqual(a.p_moves.map((m) => [m.item, m.qty]), [['flour', -2000], ['dough', 20]]);
  const n = await P.produceBatch({ recipeId: 'r-dough', actualQty: 10, outputUnit: 'each' }, SITE);
  assert.equal(n.error, null);
  assert.match(w.calls[1][1].p_batch, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(w.calls[1][1].p_new.output_name, 'Dough ball');
});

test('the second person is told who recorded it, on Batches and in the Manager app, and the log keeps the first', async () => {
  const w = world({ how: 'batches' }); w.server = serverOnce(w); plannedRow(w);
  await P.completePlannedBatch('b1', 20, SITE, { staffId: 'Sam Tester' });
  const second = await P.completePlannedBatch('b1', 18, SITE, { staffId: 'Alex Tester' });
  assert.equal(second.error.code, 'ALREADY_MADE');
  assert.match(second.error.message, /^Dough ball is already recorded: 20 each by Sam Tester.* Nothing was recorded again\.$/);
  assert.equal(w.db.production_batches.length, 1);
  const phone = await Prep.recordPrep({ scheduleId: 'ps1', name: 'Dough ball', prepDate: '2026-12-16', actualQty: 18, unit: 'each', operator: { id: 'op2', name: 'Alex Tester' } }, SITE);
  assert.equal(phone.produceError, null);
  assert.match(phone.already, /by Sam Tester/);
  assert.equal(H.prepTickNote(phone, 'Dough ball').tone, 'warn');
  const log = w.db.prep_log.at(-1);
  assert.deepEqual([log.actual_qty, log.recorded_by_name], [20, 'Sam Tester']);
});

test('a database without the function: Batches works as before, the Prep page records nothing', async () => {
  const w = world({ how: 'batches' }); plannedRow(w);
  const prep = await P.completePlannedBatch('b1', 20, SITE, { madeSeen: 0 });
  assert.equal(prep.error.needsUpdate, true);
  assert.equal(w.db.production_batches[0].status, 'PLANNED');
  assert.deepEqual(w.moves, []);
  const r = await P.completePlannedBatch('b1', 20, SITE);
  assert.equal(r.error, null);
  assert.equal(w.db.production_batches[0].status, 'COMPLETED');
  assert.equal(w.moves.length, 2);
});
