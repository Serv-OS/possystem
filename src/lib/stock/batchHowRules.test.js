import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as H from './batchHowRules.js';

const rec = (outputItemId) => ({ id: 'r1', name: 'Pizza sauce', outputItemId });
const modes = { i1: 'to_order', i2: 'bought', i3: 'batches' };

test('howOf and blockedByHow: only Made to order blocks', () => {
  assert.equal(H.howOf(rec('i1'), modes), 'to_order');
  assert.equal(H.blockedByHow(rec('i1'), modes), true);
  assert.equal(H.blockedByHow(rec('i2'), modes), false, 'Bought in is allowed');
  assert.equal(H.blockedByHow(rec('i3'), modes), false);
  assert.equal(H.blockedByHow(rec('unknown'), modes), false, 'not known: never blocked');
  assert.equal(H.blockedByHow(rec('i1'), {}), false);
  assert.equal(H.blockedByHow(null, modes), false);
  assert.equal(H.blockedByHow(rec('i1'), null), false);
  assert.equal(H.blockedByHow(rec('i1'), { i1: 'something new' }), false, 'a value ServOS does not know never blocks');
});

test('howNote: one plain line each, none for Made here; whoever may change it presses Set to Made here, everyone else is told who to ask', () => {
  const t = H.howNote(rec('i1'), modes, 'Pizza sauce', { canChange: true, editors: 'Test Owner' });
  assert.equal(t.tone, 'warn');
  assert.equal(t.words, 'Pizza sauce is made to order at this site, so a sale takes the ingredients and no stock of it is kept. To log batches here, press Set to Made here.');
  assert.doesNotMatch(t.words, /All sites|Sites tab/, 'a one site company has neither: the button is on this screen');
  const site = H.howNote(rec('i1'), modes, 'Pizza sauce', { canChange: false, editors: 'Test Owner or Test Head' });
  assert.equal(site.words, 'Pizza sauce is made to order at this site, so a sale takes the ingredients and no stock of it is kept. To log batches here, ask Test Owner or Test Head to set it to Made here.');
  assert.match(H.howNote(rec('i1'), modes, 'Pizza sauce').words, /ask head office to set it to Made here\.$/, 'not known who: head office');
  for (const n of [t, site]) assert.doesNotMatch(n.words, /on Batch and prep/, 'never sends a manager to the page they are on');
  assert.deepEqual(H.howNote(rec('i2'), modes, 'Pizza sauce'), { tone: 'info', words: 'Pizza sauce is bought in at this site. You can still log a batch.' });
  assert.equal(H.howNote(rec('i3'), modes, 'Pizza sauce'), null);
  assert.equal(H.howNote(rec('nope'), modes, 'x'), null);
  for (const n of [t, site, H.howNote(rec('i2'), modes, 'x')]) { assert.doesNotMatch(n.words, /[\u2013\u2014]/); assert.doesNotMatch(n.words, /\btill\b/i); }
});

test('howNote and the batch words never start with a long dash: a missing item name falls back to the recipe', () => {
  assert.match(H.howNote(rec('i1'), modes, '\u2014').words, /^Pizza sauce is made to order/);
  assert.match(H.howNote({ outputItemId: 'i1' }, modes, '\u2014').words, /^This item is made to order/);
  assert.match(H.howNote(rec('i2'), modes, ' - ').words, /^Pizza sauce is bought in/);
  assert.equal(H.madeToOrderWords('\u2014'), 'This item is made to order at this site, so a sale takes its ingredients. No batch is logged, so stock is not taken off twice.');
  const e = H.madeToOrderError('Dough ball');
  assert.equal(e.code, H.MADE_TO_ORDER);
  assert.equal(e.message, 'Dough ball is made to order at this site, so a sale takes its ingredients. No batch is logged, so stock is not taken off twice.');
});

test('schedulesToPlan: the ids the caller knows are made to order (the snapshot marks) are left out whatever the read says', () => {
  const scheds = [{ id: 's1', output_item_id: 'i1', recipe_id: 'r1' }, { id: 's2', output_item_id: 'i3', recipe_id: 'r3' }];
  assert.deepEqual(H.schedulesToPlan(scheds, {}, {}, ['s1']).map((s) => s.id), ['s2'], 'a paired device reads nothing: the mark alone leaves it out');
  assert.deepEqual(H.schedulesToPlan(scheds, {}, {}, []).map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(H.schedulesToPlan(scheds, {}, {}, null).map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(H.schedulesToPlan(scheds, modes, {}, ['s2']).map((s) => s.id), [], 'both: the read and the mark');
});

test('the Batches queue: To make counts only plans that can be completed here; Needed today leaves made to order items out', () => {
  const recipes = [{ id: 'r1', outputItemId: 'i1' }, { id: 'r3', outputItemId: 'i3' }];
  const plan = (o) => ({ status: 'PLANNED', plannedFor: '2026-12-16', ...o });
  assert.equal(H.queueItemOf({ outputItemId: 'i3', recipeId: 'r1' }, recipes), 'i3', 'its own item first');
  assert.equal(H.queueItemOf({ outputItemId: null, recipeId: 'r1' }, recipes), 'i1', 'else its recipe\'s');
  assert.equal(H.queueItemOf({ outputItemId: null, recipeId: 'gone' }, recipes), null);
  assert.equal(H.queueBlocked(plan({ outputItemId: null, recipeId: 'r1' }), modes, recipes), true, 'a plan with no item of its own is still seen');
  const today = '2026-12-16';
  assert.equal(H.isToMake(plan({ outputItemId: 'i3' }), today, modes, recipes), true, 'Made here: to make');
  assert.equal(H.isToMake(plan({ outputItemId: 'i2' }), today, modes, recipes), true, 'Bought in: still allowed');
  assert.equal(H.isToMake(plan({ outputItemId: 'i1' }), today, modes, recipes), false, 'made to order: never counted');
  assert.equal(H.isToMake(plan({ outputItemId: null, recipeId: 'r1' }), today, modes, recipes), false);
  assert.equal(H.isToMake(plan({ outputItemId: 'i3', plannedFor: '2026-12-15' }), today, modes, recipes), false, 'a past day stays under All');
  assert.equal(H.isToMake(plan({ outputItemId: 'i3', plannedFor: '2026-12-17' }), today, modes, recipes), true, 'a day ahead');
  assert.equal(H.isToMake(plan({ outputItemId: 'i3', plannedFor: null }), today, modes, recipes), true);
  assert.equal(H.isToMake({ status: 'COMPLETED', outputItemId: 'i3' }, today, modes, recipes), false);
  assert.equal(H.isToMake(plan({ outputItemId: 'i1' }), today, {}, recipes), true, 'How not read (a failed read): counted as before');
  const rows = [{ item: { id: 'i1' }, topUp: 40 }, { item: { id: 'i3' }, topUp: 2 }, { item: { id: 'x' }, topUp: 1 }];
  assert.deepEqual(H.neededHere(rows, modes).map((n) => n.item.id), ['i3', 'x'], 'no "make 40" for an item New batch refuses');
  assert.deepEqual(H.neededHere(rows, {}).map((n) => n.item.id), ['i1', 'i3', 'x']);
  assert.deepEqual(H.neededHere(null, modes), []);
});

test('the Manager app after Record: a made to order cook is said in amber with what to do; only a real failure is red', () => {
  const amber = H.prepTickNote({ ok: true, produced: null, produceError: null, madeToOrder: true }, 'Dough ball');
  assert.deepEqual(amber, { tone: 'warn', words: 'Logged. Dough ball is made to order here, so no batch is needed: a sale takes its ingredients. Not cooked ahead any more? Take it off the Prep schedule in Back Office.' });
  assert.doesNotMatch(amber.words, /NOT updated/);
  assert.deepEqual(H.prepTickNote({ ok: true, produceError: 'Recipe has no output stock item', madeToOrder: false }, 'Soup'),
    { tone: 'bad', words: 'Logged, but stock was NOT updated: Recipe has no output stock item' });
  assert.equal(H.prepTickNote({ ok: true, produced: { id: 'b' }, produceError: null, madeToOrder: false }, 'Soup'), null, 'a batch logged: nothing to say');
  assert.equal(H.prepTickNote({ ok: false, error: 'offline' }, 'Soup'), null, 'not recorded: the error line says it');
  assert.equal(H.prepTickNote(null), null);
  assert.match(H.madeToOrderLoggedWords('\u2014'), /^Logged\. This item is made to order here/);
  for (const w of [amber.words, H.madeToOrderLoggedWords('')]) { assert.doesNotMatch(w, /[\u2013\u2014]/); assert.doesNotMatch(w, /\btill\b/i); }
});

test('schedulesToPlan: every cook but a made to order one; an item not known is planned', () => {
  const scheds = [
    { id: 's1', output_item_id: 'i1', recipe_id: 'r1' },
    { id: 's2', output_item_id: 'i3', recipe_id: 'r3' },
    { id: 's3', output_item_id: null, recipe_id: 'r9' },
    { id: 's4', output_item_id: null, recipe_id: 'r8' },
  ];
  assert.deepEqual(H.scheduleItems(scheds, { r9: 'i1' }), ['i1', 'i3', 'i1', null]);
  assert.deepEqual(H.schedulesToPlan(scheds, modes, { r9: 'i1' }).map((s) => s.id), ['s2', 's4']);
  assert.deepEqual(H.schedulesToPlan(scheds, {}, {}).map((s) => s.id), ['s1', 's2', 's3', 's4'], 'nothing read: everything is planned as before');
  assert.deepEqual(H.schedulesToPlan(null, modes), []);
});

test('readSupplyModes: reads the site rows of the made items, in chunks; any trouble gives what it has', async () => {
  const calls = [];
  const client = { from: (t) => ({ select: () => ({ eq: (c, v) => ({ in: async (col, ids) => { calls.push({ t, c, v, col, n: ids.length }); return { data: ids.map((id) => ({ site_item_id: id, supply_mode: id === 'a1' ? 'to_order' : 'batches' })), error: null }; } }) }) }) };
  const ids = Array.from({ length: 230 }, (_, i) => `a${i}`);
  const out = await H.readSupplyModes(client, 'site1', ids);
  assert.equal(out.a1, 'to_order');
  assert.equal(out.a2, 'batches');
  assert.deepEqual(calls.map((c) => c.n), [100, 100, 30]);
  assert.equal(calls[0].t, 'stock_co_item_sites');
  assert.equal(calls[0].c, 'location_id');
  assert.deepEqual(await H.readSupplyModes(null, 'site1', ['a']), {});
  assert.deepEqual(await H.readSupplyModes(client, null, ['a']), {});
  assert.deepEqual(await H.readSupplyModes(client, 'site1', []), {});
  const bad = { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: null, error: new Error('no') }) }) }) }) };
  assert.deepEqual(await H.readSupplyModes(bad, 'site1', ['a']), {});
  const boom = { from: () => { throw new Error('x'); } };
  assert.deepEqual(await H.readSupplyModes(boom, 'site1', ['a']), {});
});

const at = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
test('New batch: refuses a made to order recipe, says Bought in, for a company with one site and with many', () => {
  const site = at('../../backoffice/sections/produce/BatchesSite.jsx');
  for (const w of ['loadHow = null', 'howWho = null', 'blockedByHow(recipe, modes)', "howNote(recipe, modes, recipe ? itemName(recipe.outputItemId) : '', howWho || {})", "if (blocked) { showToast?.(", 'disabled={busy || !recipe || !(actualQty > 0) || blocked}',
    "typeof loadHow === 'function'", 'TO_ORDER_TAG', 'TO_ORDER_QUEUE']) assert.ok(site.includes(w), w);
  assert.ok(site.indexOf('if (blocked)') < site.indexOf('await produceBatch('), 'refused before anything is written');
  // the made to order read lands with the recipes, never after them (New batch was live for one read)
  const reload = site.slice(site.indexOf('const reload = useCallback('), site.indexOf('}, [locId, loadHow]);'));
  assert.ok(reload.indexOf('await loadHow(') > 0 && reload.indexOf('await loadHow(') < reload.indexOf('setRecipes(made);'), 'modes are read before the recipes show');
  assert.ok(reload.indexOf('setRecipes(made);') < reload.indexOf('if (m) setModes(m);'));
  assert.doesNotMatch(reload.slice(reload.indexOf('setRecipes(made);')), /await /, 'nothing waits between the recipes and the modes');
  // a planned batch of a made to order item shows the words in place of Complete (its item read through
  // the recipe when the plan has none), is never counted in To make, and Needed today leaves it out
  assert.match(site, /b\.status === 'PLANNED' && queueBlocked\(b, modes, recipes\)\n\s+\? <span[^\n]*\{TO_ORDER_QUEUE\}<\/span>/);
  assert.match(site, /const isToMake = \(b\) => toMakeHere\(b, todayYmd, modes, recipes\);\n\s+const toMakeCount = queue\.filter\(isToMake\)\.length;/);
  assert.ok(site.indexOf('const isToMake = (b) =>') > site.indexOf('const [modes, setModes] = useState(') && site.indexOf('const isToMake = (b) =>') > site.indexOf('const [recipes, setRecipes] = useState('),
    'To make sits below the state it reads (no use before define)');
  assert.match(site, /const neededShown = useMemo\(\(\) => neededHere\(needed, modes\), \[needed, modes\]\);/);
  assert.match(site, /\{neededShown\.length > 0 && \(/);
  assert.match(site, /\{neededShown\.map\(n => \(/);
  assert.doesNotMatch(site, /\{needed\.map\(/, 'Needed today is never drawn from the unfiltered list');
  assert.doesNotMatch(site, /stockApi|supabase\.from\('stock_co/, 'the screen itself reads nothing new');
  const wrap = at('../../backoffice/sections/produce/BatchesSiteHow.jsx');
  assert.match(wrap, /readSupplyModes\(supabase, siteId, itemIds\)/);
  assert.match(wrap, /sc\.canEditCompany\?\.\('produce'\)/, 'the same right the Batch and prep grid asks for (a one site company: its Produce section)');
  assert.match(wrap, /setMadeHere\(stockApi, \{ siteId, recipe \}\)/);
  assert.match(wrap, /<BatchesSite siteId=\{siteId\} loadHow=\{loadHow\} howWho=\{howWho\} onSetMadeHere=\{onSetMadeHere\} \/>/);
  const router = at('../../backoffice/sections/Batches.jsx');
  // 5.12.318: one line for one site and for a picked site of many, so the two can never differ
  assert.match(router, /return <BatchSiteTools siteId=\{id\} orgCtx=\{orgCtx\}><BatchesSiteHow key=\{id\} siteId=\{id\} \/><\/BatchSiteTools>;/, 'every one site view reads How: never stuck on a made to order item');
  assert.doesNotMatch(router, /<BatchesSite /, 'no Batches screen without the How line');
  // Set to Made here: only beside a made to order item, only for whoever may change it, then read again
  for (const w of ["const canSetHere = blocked && !!howWho?.canChange && typeof onSetMadeHere === 'function';", '{canSetHere && (', '{settingHere ? \'Saving…\' : SET_HERE_LABEL}',
    'const r = await onSetMadeHere(loc, recipe);', 'reload(); loadQueue();', "showToast?.(madeHereWords(", 'minHeight: 48']) assert.ok(site.includes(w), w);
  for (const [f, s] of [['wrap', wrap], ['router', router], ['rules', at('./batchHowRules.js')]]) assert.doesNotMatch(s, /[\u2013\u2014]/, f);
});

test('no SQL: a batch has no database function to guard (three client paths write it)', () => {
  const prod = at('./production.js');
  assert.match(prod, /from\('production_batches'\)\.insert\(batchRow\(/);
  assert.doesNotMatch(prod, /supabase\.rpc\('(stock_)?(produce|log)_?batch/);
});

// a stand in for stockApi: recipeDetail takes the site recipe id and answers the company recipe and its version
function fakeApi({ detail = null, detailError = null, setError = null } = {}) {
  const calls = [];
  return {
    calls,
    recipeDetail: async (id) => { calls.push(['recipeDetail', id]); return detailError ? { data: null, error: detailError } : { data: detail || { recipe: { id: 'co-r1', row_version: 7 }, row_version: 7 }, error: null }; },
    batchSetHow: async (...args) => { calls.push(['batchSetHow', ...args]); return setError ? { data: null, error: setError } : { data: { ok: true, how: 'batches' }, error: null }; },
  };
}

test('setMadeHere: the company recipe and its version, then Made here at this site (the call the grid makes)', async () => {
  const a = fakeApi();
  const r = await H.setMadeHere(a, { siteId: 'site-1', recipe: { id: 'site-r1', name: 'Dough' } });
  assert.deepEqual(r, { ok: true, error: null });
  assert.deepEqual(a.calls, [['recipeDetail', 'site-r1'], ['batchSetHow', 'co-r1', 'site-1', 'batches', 7]]);
  // refused (another login changed the recipe, or no right): the database's words come back, nothing else is tried
  const refused = fakeApi({ setError: new Error('This screen is out of date. Reload it, then save again.') });
  const x = await H.setMadeHere(refused, { siteId: 'site-1', recipe: { id: 'site-r1' } });
  assert.equal(x.ok, false);
  assert.equal(x.error.message, 'This screen is out of date. Reload it, then save again.');
  const unread = fakeApi({ detailError: new Error('That record was not found, or this login cannot change it.') });
  const y = await H.setMadeHere(unread, { siteId: 'site-1', recipe: { id: 'site-r1' } });
  assert.equal(y.ok, false);
  assert.deepEqual(unread.calls.map((c) => c[0]), ['recipeDetail'], 'never sets How without the version');
  for (const bad of [[null, { siteId: 's', recipe: { id: 'r' } }], [fakeApi(), { siteId: null, recipe: { id: 'r' } }], [fakeApi(), { siteId: 's', recipe: null }]]) {
    const z = await H.setMadeHere(...bad);
    assert.equal(z.ok, false);
    assert.equal(z.error.message, 'Could not set it to Made here. Reload the page and try again.');
  }
  assert.equal(H.madeHereWords('Dough ball'), 'Dough ball is made here now. You can log a batch.');
  assert.equal(H.madeHereWords('\u2014'), 'This item is made here now. You can log a batch.');
  assert.equal(H.SET_HERE_LABEL, 'Set to Made here');
});

test('the paths that are not batches: central kitchen Done ticks write no batch and move no stock; the Prep page records through the batch paths', () => {
  // 5.12.308 (Peter, 16 Dec 2026): Record made on the Prep page makes each line's batch through the
  // paths that already move stock (prepRecord.js: completePlannedBatch or produceBatch), never its own.
  const page = at('../../backoffice/sections/produce/PrepPage.jsx');
  const rec = at('./prepRecord.js');
  assert.match(page, /recordPrepLine\(/);
  assert.match(page, /stockDayNow, ensureTodaysPlannedBatches, plannedForItem, completePlannedBatch, produceBatch/);
  assert.match(rec, /deps\.completePlannedBatch\(/);
  assert.match(rec, /deps\.produceBatch\(/);
  assert.doesNotMatch(rec, /\.(insert|update|upsert|delete)\(|postStockMovement/, 'prepRecord writes nothing itself');
  assert.doesNotMatch(rec, /prepTick|afterMade/, 'the done batch is the only record');
  const kitchen = at('../../backoffice/sections/produce/KitchenPlan.jsx');
  const central = at('../../surfaces/manager/ManagerKitchenCentral.jsx');
  for (const [f, src] of [['KitchenPlan', kitchen], ['ManagerKitchenCentral', central]]) {
    assert.doesNotMatch(src, /produceBatch|completePlannedBatch|ensureTodaysPlannedBatches|production_batches|postStockMovement|PRODUCTION_OUTPUT/, `${f}: a tick is a record, never a batch`);
  }
  assert.match(kitchen, /stockApi\.kitchenTick\(/);
  // every writer of a batch or a production output in the app is lib/stock/production.js
  const writers = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/\.(js|jsx|ts)$/.test(e.name) || /\.test\.js$/.test(e.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      if (/from\('production_batches'\)\.(insert|update|upsert)|movementType: 'PRODUCTION_OUTPUT'/.test(src)) writers.push(p.pathname.split('/src/')[1]);
    }
  };
  walk(new URL('../../', import.meta.url));
  assert.deepEqual(writers, ['lib/stock/production.js']);
});
