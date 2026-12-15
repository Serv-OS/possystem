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

test('howNote: one plain line each, none for Made here; a company editor is told where, everyone else who to ask', () => {
  const t = H.howNote(rec('i1'), modes, 'Pizza sauce', { canChange: true, editors: 'Test Owner' });
  assert.equal(t.tone, 'warn');
  assert.equal(t.words, 'Pizza sauce is made to order at this site, so a sale takes the ingredients and no stock of it is kept. To log batches here, set it to Made here: pick All sites at the top of this page, or use the Sites tab of its recipe.');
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
test('New batch: refuses a made to order recipe, says Bought in, and a one site company is not guarded', () => {
  const site = at('../../backoffice/sections/produce/BatchesSite.jsx');
  for (const w of ['loadHow = null', 'howWho = null', 'blockedByHow(recipe, modes)', "howNote(recipe, modes, recipe ? itemName(recipe.outputItemId) : '', howWho || {})", "if (blocked) { showToast?.(", 'disabled={busy || !recipe || !(actualQty > 0) || blocked}',
    "typeof loadHow === 'function'", 'TO_ORDER_TAG', 'TO_ORDER_QUEUE']) assert.ok(site.includes(w), w);
  assert.ok(site.indexOf('if (blocked)') < site.indexOf('await produceBatch('), 'refused before anything is written');
  // the made to order read lands with the recipes, never after them (New batch was live for one read)
  const reload = site.slice(site.indexOf('const reload = useCallback('), site.indexOf('}, [locId, loadHow]);'));
  assert.ok(reload.indexOf('await loadHow(') > 0 && reload.indexOf('await loadHow(') < reload.indexOf('setRecipes(made);'), 'modes are read before the recipes show');
  assert.ok(reload.indexOf('setRecipes(made);') < reload.indexOf('if (m) setModes(m);'));
  assert.doesNotMatch(reload.slice(reload.indexOf('setRecipes(made);')), /await /, 'nothing waits between the recipes and the modes');
  // a planned batch of a made to order item shows the words in place of Complete
  assert.match(site, /b\.status === 'PLANNED' && blockedByHow\(\{ outputItemId: b\.outputItemId \}, modes\)\n\s+\? <span[^\n]*\{TO_ORDER_QUEUE\}<\/span>/);
  assert.doesNotMatch(site, /stockApi|supabase\.from\('stock_co/, 'the screen itself reads nothing new');
  const wrap = at('../../backoffice/sections/produce/BatchesSiteHow.jsx');
  assert.match(wrap, /readSupplyModes\(supabase, siteId, itemIds\)/);
  assert.match(wrap, /sc\.canEditCompany\?\.\('produce'\)/, 'the same right the Batch and prep grid asks for');
  assert.match(wrap, /<BatchesSite siteId=\{siteId\} loadHow=\{loadHow\} howWho=\{howWho\} \/>/);
  const router = at('../../backoffice/sections/Batches.jsx');
  assert.match(router, /if \(!sc\.multi\) return <BatchSiteTools[^\n]*<BatchesSite siteId=\{siteId\} \/>/, 'a one site company keeps the plain screen');
  assert.match(router, /<BatchesSiteHow key=\{sc\.oneSite\.id\} siteId=\{sc\.oneSite\.id\} \/>/);
  for (const [f, s] of [['wrap', wrap], ['router', router], ['rules', at('./batchHowRules.js')]]) assert.doesNotMatch(s, /[\u2013\u2014]/, f);
});

test('no SQL: a batch has no database function to guard (three client paths write it)', () => {
  const prod = at('./production.js');
  assert.match(prod, /from\('production_batches'\)\.insert\(batchRow\(/);
  assert.doesNotMatch(prod, /supabase\.rpc\('(stock_)?(produce|log)_?batch/);
});
