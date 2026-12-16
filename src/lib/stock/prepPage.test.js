// 5.12.308: the Prep page (Produce > Prep). Peter, 16 Dec 2026: the forecast always wins over the prep
// par; top ups are in whole batches; Record made goes through the batch paths that already move stock.
// The plan itself is SQL (20270130a, tested on a scratch PostgreSQL: supabase/tests/prep_page); here the
// shaping, the words and the Record made choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planFromServer, fromWords, dayRows, addableItems, parBoxes, parToSave, parWords, madeToday, schedShown, schedToSave } from './prepPlan.js';
import { recordChoice, recordPrepLine, leftToday } from './prepRecord.js';

const days = Array.from({ length: 7 }, (_, k) => ({ k, day: `2026-12-${String(16 + k).padStart(2, '0')}`, dow: (3 + k) % 7 }));
// The worked example: Bolognese, batch 10 l, 1 batch scheduled on Fri (k 2), forecast Fri 10 l, par Fri 15 l, on hand 3 l
const bolo = (over = {}) => ({
  recipe_id: 'r1', site_recipe_id: 's1', output_item_id: 'i1', name: 'Bolognese', unit: 'l', on_hand: 3, batch: 10,
  lead_days: 0, keeps_days: 3, prep_days: [1, 2, 3, 4, 5, 6],
  need: [0, 0, 10, 0, 0, 0, 0], make: [0, 0, 10, 0, 0, 0, 0], suggested: [0, 0, 10, 0, 0, 0, 0], short: [0, 0, 0, 0, 0, 0, 0],
  use_forecast: true, par: [0, 0, 0, 0, 0, 15, 0], forecast: [0, 0, 10, 0, 0, 0, 0],
  need_from: [null, null, 'forecast', null, null, null, null], scheduled: [0, 0, 10, 0, 0, 0, 0], planned: [0, 0, 0, 0, 0, 0, 0],
  changed: {}, done_qty: 0, ...over,
});
const plan = (rows, items) => planFromServer({ business_day: days[0].day, days, rows, ...(items ? { items } : {}) });

test('the worked example: the forecast wins, the schedule covers it, no top up', () => {
  const p = plan([bolo()], []);
  const r = p.rows[0];
  assert.equal(r.useForecast, true);
  assert.deepEqual(r.par, [0, 0, 0, 0, 0, 15, 0]);
  assert.equal(r.needFrom[2], 'forecast');
  assert.equal(fromWords(r, 2), '1 batch scheduled');
  assert.equal(p.pageReady, true);
});

test('a top up in whole batches says where the need came from', () => {
  const fc = plan([bolo({ make: [0, 0, 30, 0, 0, 0, 0] })]).rows[0];
  assert.equal(fromWords(fc, 2), '1 batch scheduled, 2 batches top up (forecast)');
  const par = plan([bolo({ use_forecast: false, need_from: [null, null, 'par', null, null, null, null], make: [0, 0, 20, 0, 0, 0, 0] })]).rows[0];
  assert.equal(fromWords(par, 2), '1 batch scheduled, 1 batch top up (prep par)');
  const set = plan([bolo({ changed: { 2: { qty: 40, by_name: 'Sam Tester' } }, make: [0, 0, 40, 0, 0, 0, 0] })]).rows[0];
  assert.equal(fromWords(set, 2), 'Set by Sam Tester');
  const hand = plan([bolo({ scheduled: [0, 0, 0, 0, 0, 0, 0], planned: [0, 0, 20, 0, 0, 0, 0], make: [0, 0, 20, 0, 0, 0, 0] })]).rows[0];
  assert.equal(fromWords(hand, 2), '2 batches planned by hand');
});

test('a database before 20270130a: no par, no forecast switch, From says the plan in plain words', () => {
  const old = bolo(); for (const f of ['use_forecast', 'par', 'forecast', 'need_from', 'scheduled', 'planned']) delete old[f];
  const p = plan([old]);
  assert.equal(p.pageReady, false);
  assert.equal(p.rows[0].useForecast, null);
  assert.equal(p.rows[0].par, null);
  assert.equal(fromWords(p.rows[0], 2), 'Fixed schedule and the forecast');
  assert.equal(fromWords(p.rows[0], 0), '');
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
  assert.equal(parWords({ par: [0, 0, 0, 0, 0, 15, 0], unit: 'l' }), 'Prep par Fri 15 l.');
  assert.equal(parWords({ par: null }), '');
});

const P = (id, unit, qty, perUnitBase) => ({ id, output_unit: unit, planned_qty: qty, perUnitBase });

test('review 3: Record made completes the waiting batches in order, in their own units, up to the amount made', () => {
  const row = plan([bolo()]).rows[0];
  // one batch planned in batches: 20 l is 2 batches
  assert.deepEqual(recordChoice(row, 20, [P('b1', 'batch', 1, 10)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 2 }], left: [] });
  // two waiting (1 batch, then 5 l): 12 l fills the first (10 l) and puts 2 l on the second
  assert.deepEqual(recordChoice(row, 12, [P('b1', 'batch', 1, 10), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 1 }, { batchId: 'b2', qty: 2 }], left: [] });
  // only 8 l made: the first batch takes it all, the second stays waiting
  assert.deepEqual(recordChoice(row, 8, [P('b1', 'batch', 1, 10), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 0.8 }], left: ['b2'] });
  // a pack unit (tub of 2 l): 6 l is 3 tubs; more made than planned goes on the last batch
  assert.deepEqual(recordChoice(row, 6, [P('b1', 'tub', 1, 2)]), { kind: 'complete', steps: [{ batchId: 'b1', qty: 3 }], left: [] });
  // a unit that cannot be read is left for To make; with nothing else waiting the words say why
  const c = recordChoice(row, 6, [P('b1', 'kg', 1, null)]);
  assert.equal(c.kind, 'refuse');
  assert.match(c.words, /cannot be read \(kg\)/);
  assert.deepEqual(recordChoice(row, 6, [P('b1', 'kg', 1, null), P('b2', 'l', 5, 1)]), { kind: 'complete', steps: [{ batchId: 'b2', qty: 6 }], left: ['b1'] });
  assert.deepEqual(recordChoice(row, 20, []), { kind: 'new', qty: 20, unit: 'l' });
  assert.equal(recordChoice(row, 0, []).kind, 'refuse');
  assert.equal(recordChoice({ ...row, siteRecipeId: null }, 5, []).kind, 'refuse');
});

test('review 3: the unit factor is read the way completing a batch reads it', async () => {
  const { unitToBase } = await import('./productionRules.js');
  assert.equal(unitToBase('batch', { yield_qty: 10, yield_unit: 'l' }, { baseUnit: 'l' }), 10);
  assert.equal(unitToBase('ml', {}, { baseUnit: 'l' }), 0.001);
  assert.equal(unitToBase('tub', {}, { baseUnit: 'l', formats: [{ name: 'tub', qtyInBase: 2 }] }), 2);
  assert.equal(unitToBase('kg', {}, { baseUnit: 'l' }), null);
});

const fakeDeps = (planned, calls, { day = '2026-12-16', after = null } = {}) => ({
  businessDay: async () => day,
  ensureTodaysPlannedBatches: async (loc, opts) => calls.push(['ensure', loc, opts]),
  plannedForItem: async (loc, item, d) => { calls.push(['planned', loc, item, d]); return { data: planned, error: null }; },
  completePlannedBatch: async (id, qty, loc) => { calls.push(['complete', id, qty, loc]); return { error: null }; },
  produceBatch: async (a, loc) => { calls.push(['produce', a.recipeId, a.actualQty, a.outputUnit, loc]); return { error: null }; },
  afterMade: async (x) => { calls.push(['done', x.siteId, x.row.recipeId, x.qty, x.day, x.plannedFull]); return after; },
});

test('recordPrepLine: on the site picked and the day planned, through the existing recorders, then the done mark', async () => {
  const row = plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0] })]).rows[0];
  const calls = [];
  assert.equal((await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([], calls))).ok, true);
  assert.deepEqual(calls, [['ensure', 'siteB', { skipScheduleIds: [], day: '2026-12-16' }], ['planned', 'siteB', 'i1', '2026-12-16'],
    ['produce', 's1', 10, 'l', 'siteB'], ['done', 'siteB', 'r1', 10, '2026-12-16', 10]]);
  const c2 = [];
  await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([P('b9', 'batch', 1, 10)], c2));
  assert.deepEqual(c2[2], ['complete', 'b9', 1, 'siteB']);
  const c3 = [];
  const tr = await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, { ...fakeDeps([], c3), isTraining: () => true });
  assert.equal(tr.training, true);
  assert.deepEqual(c3, [], 'training mode writes nothing');
});

test('review 2: the cooks made to order here are left out when the day is planned', async () => {
  const row = plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0] })]).rows[0];
  const calls = [];
  await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16', skipScheduleIds: ['sched-to-order'] }, fakeDeps([], calls));
  assert.deepEqual(calls[0], ['ensure', 'siteB', { skipScheduleIds: ['sched-to-order'], day: '2026-12-16' }]);
  const phone = fs.readFileSync(new URL('../../surfaces/manager/ManagerKitchen.jsx', import.meta.url), 'utf8');
  assert.match(phone, /skipScheduleIds: toOrderIds/);
});

test('review 4: a new day since the list was loaded records nothing and says so', async () => {
  const pinCalls = [];
  const bad = await recordPrepLine({ siteId: 'siteB', row: plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0] })]).rows[0], qty: 10, today: '2026-12-16' },
    { ...fakeDeps([], pinCalls), businessDay: async () => { throw new Error('PIN not recognised'); } });
  assert.deepEqual([bad.ok, bad.error, pinCalls.length], [false, 'PIN not recognised', 0], 'a wrong PIN records nothing');
  const row = plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0] })]).rows[0];
  const calls = [];
  const r = await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([], calls, { day: '2026-12-17' }));
  assert.equal(r.ok, false);
  assert.equal(r.newDay, '2026-12-17');
  assert.match(r.error, /new day/);
  assert.deepEqual(calls, [], 'nothing planned, read or made');
  const page = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /businessDay: async \(loc\) => \{ const r = await stockApi\.prepPlan\(loc, 1\);/);
  const prod = fs.readFileSync(new URL('./production.js', import.meta.url), 'utf8');
  assert.match(prod, /ensureTodaysPlannedBatches = async \(locationId = null, \{ skipScheduleIds = \[\], day = null \} = \{\}\)/);
  assert.match(prod, /const ymd = asked \|\| ctx\.ymd;/);
});

test('review 1: a line offers only what is left today; fully made shows who and how much, and no Made button', () => {
  const r0 = plan([bolo({ make: [20, 0, 10, 0, 0, 0, 0], changed: { 0: { qty: 20, by_name: 'Sam Tester' } }, done_qty: 10, ticks: [{ qty: 10, by_name: 'Sam Tester' }] })]).rows[0];
  assert.deepEqual(madeToday(r0), { left: 10, made: 10, words: 'Made 10 l by Sam Tester' });
  const r1 = plan([bolo({ make: [20, 0, 10, 0, 0, 0, 0], done_qty: 20, ticks: [{ qty: 20, by_name: 'Sam Tester' }] })]).rows[0];
  assert.equal(madeToday(r1).left, 0);
  // the done mark did not save: the page's own mark stops it being offered again
  const r2 = plan([bolo({ make: [20, 0, 10, 0, 0, 0, 0] })]).rows[0];
  assert.equal(madeToday(r2, 20).left, 0);
  assert.equal(leftToday(r0), 10);
  assert.deepEqual(dayRows(plan([bolo({ make: [0, 0, 10, 0, 0, 0, 0], done_qty: 20 })]).rows, 0).length, 1, 'a made line stays listed today');
  // after the batch: the day's amount is kept as it stood (only when nobody set one) and the tick written
  const page = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /if \(!row\.changed\[0\] && plannedFull > 0\) await stockApi\.prepPlanSet\(loc, row\.recipeId, d, plannedFull\);/);
  assert.match(page, /stockApi\.prepTick\(loc, row\.recipeId, qty\)/);
  assert.match(page, /isToday && allMade && <div/);
  const phone = fs.readFileSync(new URL('../../surfaces/manager/ManagerKitchen.jsx', import.meta.url), 'utf8');
  assert.match(phone, /managerApprove\(loc, prepPin, 'prep\.done', null, extra\)/);
  assert.match(phone, /!allMade && today\.left > 0\.0001 && \(/);
  const fn = fs.readFileSync(new URL('../../../supabase/functions/manager-approve/index.ts', import.meta.url), 'utf8');
  assert.match(fn, /if \(action === 'prep\.done'\) \{/);
  assert.match(fn, /'kitchen\.done', 'prep\.done', 'waste\.closedown'\]/, 'any staff PIN');
  assert.match(fn, /from\('stock_prep_plan_changes'\)\.upsert\([\s\S]*ignoreDuplicates: true \}\)/);
  assert.match(fn, /from\('stock_prep_ticks'\)\.insert\(/);
});

test('review 1: the done mark that did not save is said in words, and the batch is not made again', async () => {
  const row = plan([bolo({ make: [10, 0, 10, 0, 0, 0, 0] })]).rows[0];
  const r = await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([], [], { after: { error: 'offline' } }));
  assert.equal(r.ok, true);
  assert.match(r.doneWarning, /Do not record it again/);
});

test('review 3: a cook this list cannot record goes back on the phone\'s Batch cooks', () => {
  const phone = fs.readFileSync(new URL('../../surfaces/manager/ManagerKitchen.jsx', import.meta.url), 'utf8');
  assert.match(phone, /if \(r\.cannot && row\.outputItemId\) setUnhide/);
  assert.match(phone, /filter\(\(id\) => id && !unhide\[id\]\)/);
});

test('review 6: schedule lines are saved in the item\'s base unit, so the plan before 20270130a counts them right', () => {
  const row = plan([bolo()]).rows[0];
  const inBatch = schedShown({ qty: 1, unit: 'batch' }, row);
  assert.deepEqual(inBatch, { typed: '1', unit: 'batches', convert: true });
  assert.deepEqual(schedToSave('1', inBatch, row), { qty: 10, unit: 'l' }, '1 batch of 10 l saves as 10 l');
  assert.deepEqual(schedToSave('1.5', inBatch, row), { qty: 15, unit: 'l' });
  // a line already in litres shows in batches and saves back the same
  const inL = schedShown({ qty: 20, unit: 'l' }, row);
  assert.deepEqual(inL, { typed: '2', unit: 'batches', convert: true });
  assert.deepEqual(schedToSave(inL.typed, inL, row), { qty: 20, unit: 'l' });
  // another unit is kept as it is; nonsense is refused
  const tub = schedShown({ qty: 3, unit: 'tub' }, row);
  assert.deepEqual(schedToSave('3', tub, row), { qty: 3, unit: 'tub' });
  assert.equal(schedToSave('x', inBatch, row), null);
  assert.equal(schedToSave('0', inBatch, row), null);
  const page = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /\.\.\.schedToSave\(s\.typed, s\.shown, row\)/);
});

test('review 7: one tap records once; the old route stays for Operations only logins; edits need rights', async () => {
  const page = fs.readFileSync(new URL('../../backoffice/sections/produce/PrepPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /if \(!ticked\.length \|\| lock\.current\) return;\n    lock\.current = true;/);
  assert.match(page, /<OpsPrepSchedule key=\{siteId\} siteId=\{siteId\} embedded canEdit=\{canEdit\} \/>/);
  const phone = fs.readFileSync(new URL('../../surfaces/manager/ManagerKitchen.jsx', import.meta.url), 'utf8');
  assert.match(phone, /prepLock\.current = true;/);
  const ops = fs.readFileSync(new URL('../../backoffice/sections/operations/OpsPrepSchedule.jsx', import.meta.url), 'utf8');
  assert.match(ops, /\{canEdit && <button onClick=\{\(\) => setEditing\(blank\(\)\)\}/);
  assert.match(ops, /if \(!canEdit\) return;/);
  const { canOpenRoute, newRouteOf, filterNav, NAV_IA } = await import('../boSections.js');
  const opsOnly = { role: 'staff', sections: ['operations'] };
  const both = { role: 'staff', sections: ['operations', 'produce'] };
  assert.equal(newRouteOf('ops-prep', opsOnly), 'ops-prep');
  assert.equal(canOpenRoute('ops-prep', opsOnly), true);
  assert.equal(newRouteOf('ops-prep', both), 'prep');
  assert.equal(canOpenRoute('ops-prep', both), false);
  const opsRow = (p) => filterNav(NAV_IA, p).find((r) => r.label === 'Operations')?.children.map((c) => c[0]) || [];
  assert.ok(opsRow(opsOnly).includes('ops-prep'));
  assert.ok(!opsRow(both).includes('ops-prep'));
  const rb = fs.readFileSync(new URL('../../../supabase/migrations/20270130a_OPS_stock_prep_page_ROLLBACK.sql', import.meta.url), 'utf8');
  assert.match(rb, /This rollback must be run against the OPS DB/);
  assert.ok(rb.indexOf('do $guard$') < rb.indexOf('create or replace function'), 'the guard runs first');
  const snap = fs.readFileSync(new URL('../../../supabase/functions/manager-snapshot/index.ts', import.meta.url), 'utf8');
  assert.match(snap, /sb\.rpc\('stock_prep_plan_core', \{ p_loc: loc, p_days: 1, p_from: null \}\)/);
});

test('review 5: today\'s forecast or par is picked on the whole day, then cut to the part still to come', () => {
  const up = fs.readFileSync(new URL('../../../supabase/migrations/20270130a_OPS_stock_prep_page.sql', import.meta.url), 'utf8');
  const pick = up.indexOf('if m.use_fc and v_fc[k + 1] > 0 then');
  const cut = up.indexOf('v_need[1] := round(v_need[1] * v_share, 4);');
  assert.ok(pick > 0 && cut > pick, 'picked first, cut after');
  assert.doesNotMatch(up, /v_fc\[1\] := round\(v_fc\[1\] \* v_share, 4\);/);
  // the cases run on a scratch PostgreSQL (supabase/tests/prep_page/cases.sql I1 to I3)
  const cases = fs.readFileSync(new URL('../../../supabase/tests/prep_page/cases.sql', import.meta.url), 'utf8');
  assert.match(cases, /I1 half the day sold/);
  assert.match(cases, /I3 forecast off/);
});

test('the screens: Produce > Prep on the site picked, the old route opens it, the phone lists Prep today', () => {
  const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const app = rd('../../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section === 'prep' {7}&& <InventoryLook where="Produce"><StockSiteGate oneSiteId=\{stockSiteId\}>\{\(id\) => <PrepPage siteId=\{id\} \/>\}<\/StockSiteGate><\/InventoryLook>/);
  assert.match(app, /guardRoute\(newRouteOf\(askedSection, access\), access\)/);
  const ops = rd('../../backoffice/sections/operations/OpsPrepSchedule.jsx');
  assert.doesNotMatch(ops, /getActiveLocationSync|getLocationId/, 'the schedule list works on the site picked');
  const page = rd('../../backoffice/sections/produce/PrepPage.jsx');
  assert.doesNotMatch(page, /getActiveLocationSync/);
  const phone = rd('../../surfaces/manager/ManagerKitchen.jsx');
  assert.match(phone, /snap\?\.kitchen\?\.prepPlan/);
  assert.match(phone, /isTraining: isTrainingMode/);
  assert.doesNotMatch(phone, /Operations → Prep schedule/);
  const fn = rd('../../../supabase/functions/manager-snapshot/index.ts');
  assert.match(fn, /sb\.rpc\('stock_prep_plan_core', \{ p_loc: loc, p_days: 1, p_from: null \}\)/);
  assert.doesNotMatch(page, /[\u2013\u2014]/, 'no long dashes');
});

test('the SQL file: guarded, safe to run twice, the rule and its rollback', () => {
  const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const up = rd('../../../supabase/migrations/20270130a_OPS_stock_prep_page.sql');
  const down = rd('../../../supabase/migrations/20270130a_OPS_stock_prep_page_ROLLBACK.sql');
  assert.match(up, /11336784bedb6d8771786be86b4e7d45/);
  assert.match(up, /add column if not exists use_forecast boolean not null default true/);
  assert.match(up, /add column if not exists par_by_day numeric\[\]/);
  assert.match(up, /if m\.use_fc and/);
  assert.match(up, /create or replace function public\.stock_prep_settings_save\(/);
  assert.match(up, /revoke all on function public\.stock_prep_plan_core\(uuid, integer, date\) from public, anon, authenticated/);
  assert.match(down, /drop function if exists public\.stock_prep_settings_save\(/);
  assert.match(down, /back_to_before/);
  for (const f of [up, down]) assert.doesNotMatch(f, /[^\x00-\x7f]/, 'ASCII only');
});
