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

test('howNote: one plain line each, none for Made here', () => {
  const t = H.howNote(rec('i1'), modes, 'Pizza sauce');
  assert.equal(t.tone, 'warn');
  assert.equal(t.words, 'Pizza sauce is made to order at this site, so a sale takes the ingredients and no stock of it is kept. To log batches, change it to Made here on Batch and prep.');
  assert.deepEqual(H.howNote(rec('i2'), modes, 'Pizza sauce'), { tone: 'info', words: 'Pizza sauce is bought in at this site. You can still log a batch.' });
  assert.equal(H.howNote(rec('i3'), modes, 'Pizza sauce'), null);
  assert.equal(H.howNote(rec('nope'), modes, 'x'), null);
  for (const n of [t, H.howNote(rec('i2'), modes, 'x')]) { assert.doesNotMatch(n.words, /[–—]/); assert.doesNotMatch(n.words, /\btill\b/i); }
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
  for (const w of ['loadHow = null', 'blockedByHow(recipe, modes)', 'howNote(recipe, modes,', "if (blocked) { showToast?.(", 'disabled={busy || !recipe || !(actualQty > 0) || blocked}',
    "typeof loadHow === 'function'", 'TO_ORDER_TAG']) assert.ok(site.includes(w), w);
  assert.ok(site.indexOf('if (blocked)') < site.indexOf('await produceBatch('), 'refused before anything is written');
  assert.doesNotMatch(site, /stockApi|supabase\.from\('stock_co/, 'the screen itself reads nothing new');
  const wrap = at('../../backoffice/sections/produce/BatchesSiteHow.jsx');
  assert.match(wrap, /readSupplyModes\(supabase, siteId, itemIds\)/);
  const router = at('../../backoffice/sections/Batches.jsx');
  assert.match(router, /if \(!sc\.multi\) return <BatchSiteTools[^\n]*<BatchesSite siteId=\{siteId\} \/>/, 'a one site company keeps the plain screen');
  assert.match(router, /<BatchesSiteHow key=\{sc\.oneSite\.id\} siteId=\{sc\.oneSite\.id\} \/>/);
  for (const [f, s] of [['wrap', wrap], ['router', router], ['rules', at('./batchHowRules.js')]]) assert.doesNotMatch(s, /[–—]/, f);
});

test('no SQL: a batch has no database function to guard (three client paths write it)', () => {
  const prod = at('./production.js');
  assert.match(prod, /from\('production_batches'\)\.insert\(batchRow\(/);
  assert.doesNotMatch(prod, /supabase\.rpc\('(stock_)?(produce|log)_?batch/);
});
