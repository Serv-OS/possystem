// 5.12.308: the Prep page (Produce > Prep). Peter, 16 Dec 2026: the forecast always wins over the prep
// par; top ups are in whole batches; Record made goes through the batch paths that already move stock.
// The done batches are the only record of what was made. The plan and the one batch function are SQL
// (20270130a, proved on a scratch PostgreSQL: node supabase/tests/prep_page/run.mjs); here the shaping,
// the words, the Record made choice and that no screen keeps a record of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTabCurrency } from '../currency.js';
import { planFromServer, fromParts, fromWords, factWords, weekdayRuns, dishWords, forDays, pastFromServer, keepChecks, checkedQty, dayHead, pastSummary, plannedWords, addDays, dayRows, addableItems, parBoxes, parToSave, madeToday, wholeDay, unreadableWords } from './prepPlan.js';
import { recordChoice, recordPrepLine } from './prepRecord.js';
import { unitToBase, batchMoves, alreadyMadeWords, ALREADY_MADE } from './productionRules.js';

const days = Array.from({ length: 7 }, (_, k) => ({ k, day: `2026-12-${String(16 + k).padStart(2, '0')}`, dow: (3 + k) % 7 }));
// The worked example: Bolognese, batch 10 l, 1 batch scheduled on Fri (k 2), forecast Fri 10 l, par Fri 15 l, on hand 3 l
const bolo = (over = {}) => ({
  recipe_id: 'r1', site_recipe_id: 's1', output_item_id: 'i1', name: 'Bolognese', unit: 'l', on_hand: 3, batch: 10,
  lead_days: 0, keeps_days: 3, prep_days: [1, 2, 3, 4, 5, 6],
  need: [0, 0, 10, 0, 0, 0, 0], make: [0, 0, 10, 0, 0, 0, 0], suggested: [0, 0, 10, 0, 0, 0, 0], short: [0, 0, 0, 0, 0, 0, 0],
  use_forecast: true, par: [0, 0, 0, 0, 0, 15, 0], forecast: [0, 0, 10, 0, 0, 0, 0],
  need_from: [null, null, 'forecast', null, null, null, null], scheduled: [0, 0, 10, 0, 0, 0, 0], planned: [0, 0, 0, 0, 0, 0, 0],
  changed: {}, made: { qty: 0, batches: [] }, unreadable: [], done_qty: 0, ...over,
});
const plan = (rows, items) => planFromServer({ business_day: days[0].day, days, rows, ...(items ? { items } : {}) });
const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const PAGE = rd('../../backoffice/sections/produce/PrepPage.jsx');
const PHONE = rd('../../surfaces/manager/ManagerKitchen.jsx');
const UP = rd('../../../supabase/migrations/20270130a_OPS_stock_prep_page.sql');
const DOWN = rd('../../../supabase/migrations/20270130a_OPS_stock_prep_page_ROLLBACK.sql');

test('the worked example: the forecast wins, the schedule covers it, no top up', () => {
  const p = plan([bolo()], []);
  assert.equal(p.rows[0].needFrom[2], 'forecast');
  assert.equal(fromWords(p.rows[0], 2), '1 batch fixed schedule');
  assert.equal(p.pageReady, true);
});

test('From: the parts that make the amount', () => {
  const w = (o) => fromWords(plan([bolo(o)]).rows[0], 2);
  assert.equal(w({ make: [0, 0, 30, 0, 0, 0, 0] }), '1 batch fixed schedule, 2 batches top up (Forecast)');
  assert.equal(w({ use_forecast: false, need_from: [null, null, 'par', null, null, null, null], make: [0, 0, 20, 0, 0, 0, 0] }), '1 batch fixed schedule, 1 batch top up (Prep par)');
  assert.equal(w({ changed: { 2: { qty: 40, by_name: 'Sam Tester' } }, make: [0, 0, 40, 0, 0, 0, 0] }), 'Set by Sam Tester');
  assert.equal(w({ scheduled: [0, 0, 0, 0, 0, 0, 0], planned: [0, 0, 20, 0, 0, 0, 0], make: [0, 0, 20, 0, 0, 0, 0] }), '2 batches planned by hand');
});

test('today: what is left and who made what, straight from the done batches', () => {
  const made = { qty: 10, batches: [{ id: 'b1', qty: 10, by_name: 'Sam Tester', at: '2026-12-16T15:02:00Z' }] };
  // typed 3 batches, 1 made: the database answers 20 l left; the box still opens on the whole day
  const r = plan([bolo({ make: [20, 0, 10, 0, 0, 0, 0], changed: { 0: { qty: 30, by_name: 'Jo Office' } }, made })]).rows[0];
  assert.deepEqual(madeToday(r), { left: 20, made: 10, words: 'Made 10 l by Sam Tester' });
  assert.equal(wholeDay(r, 0), 30);
  // nobody set an amount: the whole day is what is left and what is made
  const s = plan([bolo({ make: [5, 0, 10, 0, 0, 0, 0], made })]).rows[0];
  assert.equal(wholeDay(s, 0), 15);
  assert.equal(wholeDay(s, 2), 10);
  assert.equal(fromWords(s, 0).includes('Set by'), false);
  // two makers; a batch with no name (made by an older app) says the amount alone
  const two = plan([bolo({ made: { qty: 12, batches: [{ qty: 10, by_name: 'Sam Tester' }, { qty: 2, by_name: 'Alex Tester' }] } })]).rows[0];
  assert.equal(madeToday(two).words, 'Made 12 l by Sam Tester, Alex Tester');
  assert.equal(madeToday(plan([bolo({ made: { qty: 2, batches: [{ qty: 2, by_name: null }] } })]).rows[0]).words, 'Made 2 l');
  // a made line keeps its place
  const aioli = bolo({ recipe_id: 'r2', name: 'Aioli', make: [20, 0, 0, 0, 0, 0, 0] });
  assert.deepEqual(dayRows(plan([aioli, bolo({ make: [0, 0, 0, 0, 0, 0, 0], made: { qty: 30, batches: [] } })]).rows, 0).map((r) => r.name), ['Bolognese', 'Aioli']);
  // a line with nothing left stays listed today, so the kitchen sees it is done
  assert.equal(dayRows(plan([bolo({ make: [0, 0, 0, 0, 0, 0, 0], made })]).rows, 0).length, 1);
});

test('the day list and + Add a line', () => {
  const items = [{ recipe_id: 'r1', site_recipe_id: 's1', output_item_id: 'i1', name: 'Bolognese', unit: 'l', batch: 10 },
    { recipe_id: 'r2', site_recipe_id: 's2', output_item_id: 'i2', name: 'Aioli', unit: 'l', batch: 2 }];
  const p = plan([bolo()], items);
  assert.deepEqual(dayRows(p.rows, 2).map((r) => r.name), ['Bolognese']);
  assert.deepEqual(dayRows(p.rows, 0), []);
  assert.deepEqual(addableItems(p, 2).map((x) => x.name), ['Aioli']);
  assert.deepEqual(addableItems(p, 0).map((x) => x.name), ['Aioli', 'Bolognese']);
});

test('prep par boxes: Monday first on screen, Sunday first saved', () => {
  assert.deepEqual(parBoxes([0, 0, 0, 0, 0, 15, 0]), ['', '', '', '', '15', '', '']);
  assert.deepEqual(parToSave(['', '', '', '', '15', '2.5', '']), [0, 0, 0, 0, 0, 15, 2.5]);
  assert.equal(parToSave(['', 'x', '', '', '', '', '']), null);
  assert.equal(parToSave(['-1', '', '', '', '', '', '']), null);
});

const P = (id, unit, qty, perUnitBase) => ({ id, output_unit: unit, planned_qty: qty, perUnitBase });

test('Record made: the waiting batches in order, in their own units, up to the amount made', () => {
  const row = plan([bolo()]).rows[0];
  assert.deepEqual(recordChoice(row, 20, [P('b1', 'batch', 1, 10)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 2 }] });
  assert.deepEqual(recordChoice(row, 12, [P('b1', 'batch', 1, 10), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 1 }, { batchId: 'b2', qty: 2 }] });
  assert.deepEqual(recordChoice(row, 8, [P('b1', 'batch', 1, 10), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 0.8 }] });
  assert.deepEqual(recordChoice(row, 6, [P('b1', 'tub', 1, 2)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 3 }] });
  // a batch whose unit cannot be read is never touched: the plan names it and leaves it out of the amount
  assert.deepEqual(recordChoice(row, 6, [P('b1', 'kg', 1, null), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b2', qty: 6 }] });
  assert.deepEqual(recordChoice(row, 6, [P('b1', 'kg', 1, null)]), { kind: 'new', qty: 6, unit: 'l' });
  assert.deepEqual(recordChoice(row, 20, []), { kind: 'new', qty: 20, unit: 'l' });
  assert.equal(recordChoice(row, 0, []).kind, 'refuse');
  assert.equal(recordChoice({ ...row, siteRecipeId: null }, 5, []).kind, 'refuse');
  assert.equal(unitToBase('batch', { yield_qty: 10, yield_unit: 'l' }, { baseUnit: 'l' }), 10);
  assert.equal(unitToBase('tub', {}, { baseUnit: 'l', formats: [{ name: 'tub', qtyInBase: 2 }] }), 2);
  assert.equal(unitToBase('kg', {}, { baseUnit: 'l' }), null);
});

const fakeDeps = (planned, calls, { day = '2026-12-16', fail = null } = {}) => ({
  stockDayNow: async () => (day instanceof Error ? { data: null, error: day } : { data: day, error: null }),
  ensureTodaysPlannedBatches: async (loc, opts) => calls.push(['ensure', loc, opts]),
  plannedForItem: async (loc, item, d) => { calls.push(['planned', loc, item, d]); return { data: planned, error: null }; },
  completePlannedBatch: async (id, qty, loc, opts) => { calls.push(['complete', id, qty, loc, opts]); return { error: fail }; },
  produceBatch: async (a, loc) => { calls.push(['produce', a.recipeId, a.actualQty, a.outputUnit, a.staffId, a.madeSeen, loc]); return { error: fail }; },
});
const rec = (o, deps) => recordPrepLine({ siteId: 'siteB', row: plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0], made: { qty: 4, batches: [] } })]).rows[0], qty: 10, today: '2026-12-16', ...o }, deps);

test('recordPrepLine: one batch on the site and day of the list, and nothing written after it', async () => {
  const calls = [];
  assert.equal((await rec({ staffId: 'sam', skipScheduleIds: ['to-order'] }, fakeDeps([], calls))).ok, true);
  // the batch carries who, and what this list said was made (4 l): the database refuses it if that moved on
  assert.deepEqual(calls, [['ensure', 'siteB', { skipScheduleIds: ['to-order'], day: '2026-12-16' }], ['planned', 'siteB', 'i1', '2026-12-16'], ['produce', 's1', 10, 'l', 'sam', 4, 'siteB']]);
  const two = [];
  await rec({ qty: 15 }, fakeDeps([P('b1', 'batch', 1, 10), P('b2', 'l', 5, 1)], two));
  assert.deepEqual(two.slice(2), [['complete', 'b1', 1, 'siteB', { staffId: null, madeSeen: 4 }], ['complete', 'b2', 5, 'siteB', { staffId: null, madeSeen: null }]]);
  const none = [];
  assert.equal((await rec({}, { ...fakeDeps([], none), isTraining: () => true })).training, true);
  assert.deepEqual(none, [], 'training mode writes nothing');
});

test('recordPrepLine: a new day, a day that cannot be read, or somebody else first records nothing more and says so', async () => {
  const calls = [];
  const next = await rec({}, fakeDeps([], calls, { day: '2026-12-17' }));
  assert.deepEqual([next.ok, next.reload], [false, true]);
  assert.match(next.error, /new day/);
  const missing = await rec({}, fakeDeps([], calls, { day: new Error('This needs a database update. Ask ServOS to run it.') }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /database update.*Nothing was recorded/);
  assert.deepEqual(calls, [], 'without the database update nothing is planned or made');
  const first = Object.assign(new Error('Bolognese is already recorded: 1 batch by Sam Tester at 15:02. Nothing was recorded again.'), { code: ALREADY_MADE });
  const lost = await rec({}, fakeDeps([P('b1', 'batch', 1, 10)], [], { fail: first }));
  assert.deepEqual([lost.ok, lost.reload], [false, true], 'the list is read again');
  assert.match(lost.error, /by Sam Tester at 15:02/);
});

test('the words for the second person, and the stock lines of a batch', () => {
  assert.equal(alreadyMadeWords('Soup', { already: true, by: 'Sam Tester', qty: 1, unit: 'batch' }, '15:02'), 'Soup is already recorded: 1 batch by Sam Tester at 15:02. Nothing was recorded again.');
  assert.equal(alreadyMadeWords('Soup', { already: true, by: null, qty: 10, unit: 'l' }), 'Soup is already recorded: 10 l. Nothing was recorded again.');
  assert.match(alreadyMadeWords('Soup', { changed: true, by: 'Sam Tester', at: 'x', qty: 10, unit: 'l' }, '15:02'), /10 l by Sam Tester at 15:02 was recorded\. Nothing was recorded\. Check what is left/);
  // an ingredient on two lines of the recipe is one stock line, taken in full
  assert.deepEqual(batchMoves({ consume: [{ itemId: 'a', qtyBase: 2, unitCost: 5 }, { itemId: 'a', qtyBase: 1, unitCost: 5 }, { itemId: 'b', qtyBase: 0 }], outputBase: 10, outputUnitCost: 1.5 }, 'out'),
    [{ item: 'a', qty: -3, cost: 5 }, { item: 'out', qty: 10, cost: 1.5 }]);
});

test('a cook whose unit cannot be read is named and stays on Batch cooks', () => {
  const r = plan([bolo({ unreadable: [{ schedule_id: 'sc1', name: 'Tub cook', qty: 3, unit: 'tub' }] })]).rows[0];
  assert.equal(unreadableWords(r), 'Tub cook (3 tub) is not counted here: tub is not a unit Bolognese is measured in. Fix the unit on the prep schedule in Back Office for the next cook.');
  assert.equal(unreadableWords(plan([bolo()]).rows[0]), '');
  assert.equal(dayRows(plan([bolo({ make: [0, 0, 0, 0, 0, 0, 0], unreadable: [{ name: 'x', qty: 1, unit: 'tub' }] })]).rows, 0).length, 1, 'its line shows today');
  assert.match(PHONE, /&& !unreadCooks\.has\(b\.scheduleId\)\)\)/);
  assert.match(PHONE, /unreadableWords\(row\)/);
  assert.match(PAGE, /unreadableWords\(row\)/);
});

test('no second record: no tick, no frozen amount, nothing kept on a screen, and manager-approve is untouched', () => {
  for (const [f, src] of [['page', PAGE], ['phone', PHONE], ['record', rd('./prepRecord.js')]]) {
    assert.doesNotMatch(src, /prepTick\(|stock_prep_tick|prep\.done|localMade|prepLocal|prepPin|plannedFull/, f);
  }
  // the page saves an amount only when a person typed one
  assert.equal((PAGE.match(/prepPlanSet\(/g) || []).length, 1);
  assert.match(PAGE, /const saveDay = async \(row, qty\) => \{\n\s+const r = await stockApi\.prepPlanSet\(/);
  assert.doesNotMatch(rd('../../../supabase/functions/manager-approve/index.ts'), /prep\.done|stock_prep_ticks|stock_prep_plan_changes/);
  // one tap records once, and the list is read again after it
  assert.match(PAGE, /if \(!ticked\.length \|\| lock\.current\) return;\n\s+lock\.current = true;/);
  assert.match(PHONE, /if \(prepLock\.current\) return;/);
  assert.match(PHONE, /staffId: operator\?\.id \|\| null/);
});

test('a database before 20270130a: the page is a list to read and says so; the phone shows Batch cooks as before', () => {
  const old = bolo(); for (const f of ['use_forecast', 'par', 'forecast', 'need_from', 'scheduled', 'planned', 'made', 'unreadable']) delete old[f];
  const p = plan([old]);
  assert.equal(p.pageReady, false);
  assert.deepEqual(p.rows[0].made, { qty: 0, batches: [] });
  assert.equal(fromWords(p.rows[0], 2), 'Fixed schedule and the forecast');
  assert.match(PAGE, /const live = !!plan\?\.pageReady;/);
  assert.match(PAGE, /This page needs a database update before it can record or change anything/);
  for (const gate of [/const ticked = live && isToday \? /, /\{view === 'list' && live && !past && <Btn/, /\{live && canEdit && <button/, /disabled=\{!live \|\| !canChange\(day\)\}/, /\{isToday && live && !allMade/, /\{isToday && live && ticked\.length > 0/]) assert.match(PAGE, gate);
  assert.match(rd('../../../supabase/functions/manager-snapshot/index.ts'), /Array\.isArray\(pp\.rows\) && Array\.isArray\(pp\.items\)/);
});

test('the screens: Prep on the site picked; the old schedule asks for a site and never falls back', async () => {
  const app = rd('../../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section === 'prep' {7}&& <InventoryLook where="Produce"><StockSiteGate oneSiteId=\{stockSiteId\}>\{\(id\) => <PrepPage siteId=\{id\} \/>\}<\/StockSiteGate><\/InventoryLook>/);
  assert.match(app, /section === 'ops-prep' {8}&& <InventoryLook where="Operations"><StockSiteGate oneSiteId=\{stockSiteId\}>\{\(id\) => <OpsPrepSchedule siteId=\{id\} \/>\}<\/StockSiteGate><\/InventoryLook>/);
  assert.match(app, /\|\| section === 'ops-prep'\);/, 'the site picker shows there too');
  assert.doesNotMatch(app, /stockSiteId \|\| orgCtx\?\.locationId/);
  const ops = rd('../../backoffice/sections/operations/OpsPrepSchedule.jsx');
  assert.doesNotMatch(ops, /getActiveLocationSync|getLocationId/);
  assert.match(ops, /if \(!canEdit\) return;/);
  const { canOpenRoute, newRouteOf } = await import('../boSections.js');
  const opsOnly = { role: 'staff', sections: ['operations'] }, both = { role: 'staff', sections: ['operations', 'produce'] };
  assert.deepEqual([newRouteOf('ops-prep', opsOnly), canOpenRoute('ops-prep', opsOnly)], ['ops-prep', true]);
  assert.deepEqual([newRouteOf('ops-prep', both), canOpenRoute('ops-prep', both)], ['prep', false]);
  assert.doesNotMatch(PAGE, /[–—]/, 'no long dashes');
});

test('the SQL files: guarded, the claim before any stock moves, today is what is left', () => {
  for (const f of [UP, DOWN]) { assert.doesNotMatch(f, /[^\n -~]/, 'ASCII only'); assert.match(f, /must be run against the OPS DB/); }
  assert.match(UP, /11336784bedb6d8771786be86b4e7d45/);
  const make = UP.slice(UP.indexOf('create or replace function public.stock_batch_make('), UP.indexOf('create or replace function public.stock_prep_settings_save('));
  const at = (w) => { const i = make.indexOf(w); assert.ok(i > 0, w); return i; };
  assert.ok(at('stock_caller_reaches(p_loc)') < at('for update'), 'who may, first');
  assert.ok(at('for update') < at("if b.status = 'COMPLETED' then") && at("if b.status = 'COMPLETED' then") < at('post_stock_movement('), 'the claim before the stock');
  assert.ok(at('post_stock_movement(') < at("set status = 'COMPLETED'"), 'all in the one transaction');
  assert.match(make, /order by \(x ->> 'item'\)::uuid/, 'in the order the sales path locks items');
  const core = UP.slice(UP.indexOf('create or replace function public.stock_prep_plan_core('), UP.indexOf('create or replace function public.stock_prep_today('));
  assert.match(core, /case when k = 0 then v_made else 0 end/);
  assert.ok(core.indexOf('if m.use_fc and v_fc[k + 1] > 0 then') < core.indexOf('v_need[1] := round(v_need[1] * v_share, 4);'), 'picked on the whole day, then cut');
  assert.match(DOWN, /back_to_before/);
  assert.doesNotMatch(DOWN, /drop column if exists produced_by_name/, 'who made each batch is kept');
});

// ── 5.12.316: why each top up is there, and the days already passed (20270201a, node supabase/tests/prep_finish/run.mjs) ──
const why = (o) => ({ fc_from: 2, fc_to: 2, par_from: null, par_to: null, par: null, forecast: 10, more: 0, dishes: [{ name: 'Lasagne', n: 20 }], ...o });
const topUp = (w, o = {}) => fromParts(plan([bolo({ scheduled: [0, 0, 0, 0, 0, 0, 0], why: { 2: why(w) }, ...o })]).rows[0], 2, plan([]).days);

test('the reason says what the top up is for, the way the spec wrote it', () => {
  assert.deepEqual(topUp(), [{ amount: '1 batch', what: 'Top up', why: 'Forecast: 20 Lasagne' }]);
  assert.equal(topUp({ fc_to: 4, dishes: [{ name: 'Lasagne', n: 55.4 }, { name: 'Pizza', n: 12 }], more: 2 })[0].why, 'Forecast Fri to Sun: 55 Lasagne, 12 Pizza and 2 more');
  assert.equal(topUp({ fc_from: 3, fc_to: 3 })[0].why, 'Forecast Sat: 20 Lasagne', 'made the day before');
  assert.equal(topUp({ par: 15, par_from: 2, par_to: 2, forecast: null, dishes: [] })[0].why, 'Prep par 15 l');
  assert.equal(topUp({ dishes: [] })[0].why, 'Forecast: 10 l');
  assert.equal(topUp({ fc_from: 3, fc_to: 3, par_from: 4, par_to: 4, par: 15 })[0].why, 'Forecast Sat: 20 Lasagne. Prep par Sun: 15 l', 'a forecast day, then a par day, each with its own');
  assert.equal(dishWords({ dishes: [{ name: 'Toast', n: 0.2 }], more: 0 }), '1 Toast', 'never 0 of a dish');
  assert.equal(forDays(0, 1, 5, plan([]).days), 'today to Thu');
  // both parts: the spec's own line
  const both = fromParts(plan([bolo({ make: [0, 0, 20, 0, 0, 0, 0], why: { 2: why({ par: 15, par_from: 2, par_to: 2, forecast: null, dishes: [] }) } })]).rows[0], 2, plan([]).days);
  assert.deepEqual(both, [{ amount: '1 batch', what: 'Fixed schedule', why: '' }, { amount: '1 batch', what: 'Top up', why: 'Prep par 15 l' }]);
});

test('a line nobody planned says who added it; a changed one says who set it', () => {
  const by = (o) => fromWords(plan([bolo({ changed: { 2: { qty: 40, by_name: 'Sam Tester' } }, make: [0, 0, 40, 0, 0, 0, 0], ...o })]).rows[0], 2);
  assert.equal(by({}), 'Set by Sam Tester');
  assert.equal(by({ suggested: [0, 0, 0, 0, 0, 0, 0] }), 'Added by Sam Tester');
  // today, once some is made, the suggested amount is only what is left: never 'Added by' for a line that was planned
  const t = plan([bolo({ changed: { 0: { qty: 20, by_name: 'Sam Tester' } }, make: [10, 0, 0, 0, 0, 0, 0], suggested: [0, 0, 0, 0, 0, 0, 0], made: { qty: 10, batches: [] } })]).rows[0];
  assert.equal(fromWords(t, 0), 'Set by Sam Tester');
});

test('the quiet line under an item says only what is special about it', () => {
  assert.equal(factWords(plan([bolo({ lead_days: 1 })]).rows[0]), 'Made 1 day ahead \u00b7 Keeps 3 days \u00b7 Prepped Mon to Sat');
  assert.equal(factWords(plan([bolo({ prep_days: null, keeps_days: null })]).rows[0]), '');
  assert.equal(weekdayRuns([1, 4]), 'Mon, Thu');
  assert.equal(weekdayRuns([1, 2, 3, 6, 0]), 'Mon to Wed, Sat, Sun');
});

test('a day already passed, to read', () => {
  const p = pastFromServer({ business_day: '2026-12-16', day: '2026-12-15', tz: 'America/Denver', rows: [
    { output_item_id: 'i1', name: 'Bolognese', unit: 'l', batch: 10, made: { qty: 20, batches: [{ id: 'b', qty: 20, by_name: 'Sam Tester', at: '2026-12-15T16:42:00Z' }] }, not_made: [], changed: { qty: 30, by_name: 'Jo Office' } },
    { output_item_id: 'i2', name: 'Ragu Tray', unit: 'each', batch: null, made: { qty: 0, batches: [] }, not_made: [{ name: 'Ragu Tray', qty: 1, unit: 'batch' }], changed: null }] });
  assert.equal(pastSummary(p), '1 item made. 1 item planned and not recorded.');
  assert.equal(plannedWords(p.rows[1].notMade[0]), '1 batch');
  assert.equal(plannedWords({ qty: 6, unit: 'each' }), '6 each');
  assert.equal(pastSummary(pastFromServer({ rows: [] })), '');
  assert.deepEqual([addDays('2026-12-16', -1), addDays('2027-01-01', -1), addDays('2026-02-28', 1)], ['2026-12-15', '2026-12-31', '2026-03-01']);
  const past = rd('../../backoffice/sections/produce/PrepPast.jsx');
  assert.doesNotMatch(past, /prepPlanSet|recordPrepLine|completePlannedBatch|produceBatch/, 'nothing on a past day can be changed here');
});

test('the page: Record made stays in reach, the Made check is a big target, and a narrow screen keeps both', () => {
  assert.match(PAGE, /position: 'sticky', bottom: 16/);
  assert.match(PAGE, /role="checkbox" aria-checked=\{on\}/);
  assert.match(PAGE, /@container \(max-width:860px\)/);
  assert.match(PHONE, /fromParts\(row, 0, prepPlan\.days\)/, 'the phone says the same reasons');
});

test('a checked line somebody else has recorded since is never recorded again (the review of 16 Dec 2026)', () => {
  const at = (made, left) => plan([bolo({ make: [left, 0, 0, 0, 0, 0, 0], made: { qty: made, batches: [] } })]).rows;
  const check = { r1: { on: true, seen: 0 } };
  assert.deepEqual(keepChecks(check, at(0, 10)), { keep: check, dropped: [] }, 'nobody touched it: the check stays');
  assert.deepEqual(keepChecks(check, at(10, 0)), { keep: {}, dropped: ['Bolognese'] }, 'all made by a colleague: gone, and said');
  assert.deepEqual(keepChecks(check, at(10, 20)), { keep: {}, dropped: ['Bolognese'] }, 'part made: gone too, look again');
  assert.deepEqual(keepChecks({ r9: { on: true, seen: 0 }, r1: { on: false, seen: 0 } }, at(0, 10)), { keep: {}, dropped: [] });
  // the amount follows a changed Make unless the person typed one
  assert.equal(checkedQty({ on: true, seen: 0 }, at(0, 40)[0]), 40);
  assert.equal(checkedQty({ on: true, seen: 0, typed: '1.5' }, at(0, 40)[0]), 15);
  assert.match(PAGE, /const \{ keep, dropped \} = keepChecks\(made, next\.plan\.rows\);/);
  assert.match(PAGE, /const ticked = live && isToday \? rows\.filter\(\(r\) => made\[r\.recipeId\]\?\.on && madeToday\(r\)\.left > 0\.0001\)/);
});

test('a day in a US venue reads month first, and an old day has its year', () => {
  assert.equal(dayHead({ day: '2026-12-18' }), 'Fri 18 Dec');
  assert.equal(dayHead({ day: '2025-12-18' }, { year: true }), 'Thu 18 Dec 2025');
  setTabCurrency('USD');
  try { assert.deepEqual([dayHead({ day: '2026-12-18' }), dayHead({ day: '2025-12-18' }, { year: true })], ['Fri Dec 18', 'Thu Dec 18, 2025']); } finally { setTabCurrency(null); }
});
