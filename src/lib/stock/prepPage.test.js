// 5.12.308: the Prep page (Produce > Prep). Peter, 16 Dec 2026: the forecast always wins over the prep
// par; top ups are in whole batches; Record made goes through the batch paths that already move stock.
// The plan itself is SQL (20270130a, tested on a scratch PostgreSQL: supabase/tests/prep_page); here the
// shaping, the words and the Record made choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planFromServer, fromWords, dayRows, addableItems, parBoxes, parToSave, parWords } from './prepPlan.js';
import { recordChoice, recordPrepLine } from './prepRecord.js';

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

test('Record made: complete the one waiting batch, else make a new one, never both', () => {
  const row = plan([bolo()]).rows[0];
  assert.deepEqual(recordChoice(row, 20, [{ id: 'b1', output_unit: 'batch' }]), { kind: 'complete', batchId: 'b1', qty: 2 });
  assert.deepEqual(recordChoice(row, 20, [{ id: 'b1', output_unit: 'l' }]), { kind: 'complete', batchId: 'b1', qty: 20 });
  assert.equal(recordChoice(row, 20, [{ id: 'b1', output_unit: 'tub' }]).kind, 'refuse');
  assert.equal(recordChoice(row, 20, [{ id: 'b1' }, { id: 'b2' }]).kind, 'refuse');
  assert.deepEqual(recordChoice(row, 20, []), { kind: 'new', qty: 20, unit: 'l' });
  assert.equal(recordChoice(row, 0, []).kind, 'refuse');
  assert.equal(recordChoice({ ...row, siteRecipeId: null }, 5, []).kind, 'refuse');
});

const fakeDeps = (planned, calls) => ({
  supabase: { from: (t) => { calls.push(['read', t]); const q = { select: () => q, eq: () => q, limit: async () => ({ data: planned, error: null }) }; return q; } },
  ensureTodaysPlannedBatches: async (loc) => calls.push(['ensure', loc]),
  completePlannedBatch: async (id, qty, loc) => { calls.push(['complete', id, qty, loc]); return { error: null }; },
  produceBatch: async (a, loc) => { calls.push(['produce', a.recipeId, a.actualQty, a.outputUnit, loc]); return { error: null }; },
  prepTick: async (loc, recipeId, q) => calls.push(['tick', loc, recipeId, q]),
});

test('recordPrepLine: on the site picked, through the existing recorders, then the tick', async () => {
  const row = plan([bolo()]).rows[0];
  const calls = [];
  assert.deepEqual((await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([], calls))).ok, true);
  assert.deepEqual(calls, [['ensure', 'siteB'], ['read', 'production_batches'], ['produce', 's1', 10, 'l', 'siteB'], ['tick', 'siteB', 'r1', 10]]);
  const c2 = [];
  await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, fakeDeps([{ id: 'b9', output_unit: 'batch' }], c2));
  assert.deepEqual(c2[2], ['complete', 'b9', 1, 'siteB']);
  const c3 = [];
  const tr = await recordPrepLine({ siteId: 'siteB', row, qty: 10, today: '2026-12-16' }, { ...fakeDeps([], c3), isTraining: () => true });
  assert.equal(tr.training, true);
  assert.deepEqual(c3, [], 'training mode writes nothing');
});

test('the screens: Produce > Prep on the site picked, the old route opens it, the phone lists Prep today', () => {
  const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const app = rd('../../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section === 'prep' {7}&& <InventoryLook where="Produce"><StockSiteGate oneSiteId=\{stockSiteId\}>\{\(id\) => <PrepPage siteId=\{id\} \/>\}<\/StockSiteGate><\/InventoryLook>/);
  assert.match(app, /guardRoute\(newRouteOf\(askedSection\), access\)/);
  assert.doesNotMatch(app, /OpsPrepSchedule/);
  const ops = rd('../../backoffice/sections/operations/OpsPrepSchedule.jsx');
  assert.doesNotMatch(ops, /getActiveLocationSync|getLocationId/, 'the schedule list works on the site picked');
  const page = rd('../../backoffice/sections/produce/PrepPage.jsx');
  assert.match(page, /<OpsPrepSchedule key=\{siteId\} siteId=\{siteId\} embedded \/>/);
  assert.doesNotMatch(page, /getActiveLocationSync/);
  const phone = rd('../../surfaces/manager/ManagerKitchen.jsx');
  assert.match(phone, /snap\?\.kitchen\?\.prepPlan/);
  assert.match(phone, /isTraining: isTrainingMode/);
  assert.doesNotMatch(phone, /Operations → Prep schedule/);
  const fn = rd('../../../supabase/functions/manager-snapshot/index.ts');
  assert.match(fn, /sb\.rpc\('stock_prep_plan_core', \{ p_loc: loc, p_days: 7, p_from: null \}\)/);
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
