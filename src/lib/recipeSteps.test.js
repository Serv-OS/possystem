// node --test: step by step recipes (5.12.317, 20270202a): the rules, the function that hands out photo
// links, the copy made by Clone, and that every screen with a recipe shows its steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import {
  addAfter, amountWords, amountsFor, changeAt, cleanSteps, copyAt, followPages, isHevc, mediaCheck, mediaPaths, moveTo, newStep, pasteAt, removeAt,
  sameSteps, splitAt, stepRows, stepsOf, stepsProblem, stepsSummary, videoProblem, asItIsProblem, saysAmount, timesFor,
} from './recipeSteps.js';
import { copySteps, PICTURES_NOT_COPIED, STEPS_NOT_COPIED } from './stock/copySteps.js';
import { needsShrink, recordType, shrinkSize } from './shrinkVideo.js';
import { dropStepsDraft, keepStepsDraft, readStepsDraft } from './stepsDraft.js';
import { buildRows, cardPortionWords } from './recipeCard.js';
import { planFromServer, followingOf } from './stock/prepPlan.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ORG = 'a59a6d97-ffaa-470e-8bb7-04cba789f335';
const PIC = `${ORG}/11111111-1111-4111-8111-111111111111.jpg`;
const VID = `${ORG}/22222222-2222-4222-8222-222222222222.mp4`;
const S = [
  { id: 'h1', kind: 'heading', text: 'Prep' },
  { id: 's1', kind: 'step', text: 'Dice the onions', media: { path: PIC, type: 'image' } },
  { id: 'h2', kind: 'heading', text: 'Cook' },
  { id: 's2', kind: 'step', text: 'Brown the mince' },
  { id: 's3', kind: 'step', text: 'Simmer 40 minutes' },
];

test('the steps of a recipe, however old the database', () => {
  assert.deepEqual(stepsOf({ steps: S }), S);
  assert.deepEqual(stepsOf({ method: '1. Dice\n2. Brown' }).map((s) => [s.kind, s.text]), [['step', 'Dice'], ['step', 'Brown']]);
  assert.deepEqual(stepsOf({ method: ['Dice', 'Brown'] }).map((s) => s.text), ['Dice', 'Brown'], 'a card before 20270202a sends a list');
  assert.deepEqual(stepsOf(null), []);
  assert.equal(stepsOf({ steps: [{ kind: 'heading', text: 'A', media: { path: PIC } }] })[0].media, undefined, 'a heading has no photo');
});

test('a step is added, copied, moved, taken away', () => {
  assert.deepEqual(addAfter(S, 0, { id: 'x' }).map((s) => s.id), ['h1', 'x', 's1', 'h2', 's2', 's3']);
  const c = copyAt(S, 's1');
  assert.equal(c.length, 6); assert.equal(c[2].media.path, PIC); assert.notEqual(c[2].id, 's1');
  assert.deepEqual(removeAt(S, 'h2').map((s) => s.id), ['h1', 's1', 's2', 's3']);
  assert.deepEqual(moveTo(S, 's3', 0).map((s) => s.id), ['s3', 'h1', 's1', 'h2', 's2']);
  assert.deepEqual(moveTo(S, 'h1', 99).map((s) => s.id), ['s1', 'h2', 's2', 's3', 'h1']);
  assert.equal(moveTo(S, 's1', 1), S, 'nothing moved is the same list');
  assert.equal(changeAt(S, 's2', { text: 'Fry' })[3].text, 'Fry');
  assert.equal(new Set(Array.from({ length: 50 }, () => newStep().id)).size, 50);
});

test('Enter makes two steps, and the photo stays with the first', () => {
  const r = splitAt(S, 's1', 8);
  assert.deepEqual(r.list.slice(1, 3).map((s) => [s.text, !!s.media]), [['Dice the', true], ['onions', false]]);
  assert.equal(r.focus, r.list[2].id);
  assert.equal(splitAt(S, 's3').list.at(-1).text, '', 'at the end: a new empty step');
});

test('a method pasted from a document becomes steps', () => {
  const one = [{ id: 'a', kind: 'step', text: '' }];
  assert.deepEqual(pasteAt(one, 'a', '1. Chill\n2. Label\n3. Shelf', 0, 0).list.map((s) => s.text), ['Chill', 'Label', 'Shelf']);
  assert.deepEqual(pasteAt(one, 'a', '- Chill\n• Label', 0, 0).list.map((s) => s.text), ['Chill', 'Label']);
  assert.equal(pasteAt(one, 'a', 'one line only', 0, 0), null, 'a single line pastes as it always did');
  assert.deepEqual(pasteAt([{ id: 'a', kind: 'step', text: 'Go now' }], 'a', 'x\ny', 3, 3).list.map((s) => s.text), ['Go x', 'y now']);
});

test('what a save sends, and what it will not', () => {
  assert.deepEqual(cleanSteps([{ id: 'a', kind: 'heading', text: ' Cook : ' }, { id: 'b', kind: 'step', text: ' ' }, { id: 'c', kind: 'step', text: 'One\n\n\nTwo ' }, { id: 'd', kind: 'step', text: '', media: { path: PIC, type: 'image', extra: 1 } }]),
    [{ id: 'a', kind: 'heading', text: 'Cook' }, { id: 'c', kind: 'step', text: 'One\nTwo' }, { id: 'd', kind: 'step', text: '', media: { path: PIC, type: 'image' } }]);
  assert.equal(sameSteps(S, [...S, newStep()]), true, 'an empty step is no change');
  assert.equal(sameSteps(S, changeAt(S, 's1', { media: undefined })), false);
  assert.equal(stepsProblem(S), '');
  assert.match(stepsProblem(Array.from({ length: 101 }, (_, i) => newStep(`a${i}`))), /up to 100 steps/);
  assert.match(stepsProblem([newStep('x'), newStep('y'.repeat(2001))]), /^Step 2 is too long/);
  assert.match(stepsProblem([newStep('h'.repeat(81), 'heading')]), /too long/);
});

test('one page a step, under its section', () => {
  assert.deepEqual(stepRows(S).map((s) => s.n), [null, 1, null, 2, 3]);
  assert.deepEqual(followPages(S).map((p) => [p.n, p.of, p.heading, p.text]), [[1, 3, 'Prep', 'Dice the onions'], [2, 3, 'Cook', 'Brown the mince'], [3, 3, 'Cook', 'Simmer 40 minutes']]);
  assert.deepEqual(mediaPaths([...S, S[1]]), [PIC]);
  const two = [{ id: 'a', kind: 'heading', text: 'Sauce' }, { id: 'b', kind: 'heading', text: 'In the bowl' }, { id: 'c', kind: 'step', text: 'Flour' }, { id: 'd', kind: 'heading', text: 'Serve with' }];
  assert.deepEqual(followPages(two).map((p) => [p.heading, p.text]), [['Sauce: In the bowl', 'Flour'], ['', 'Serve with']], 'no word of the recipe is left out');
  assert.equal(stepsSummary(S), '3 steps, 1 with a photo or video');
  assert.equal(stepsSummary([]), 'No steps yet');
});

test('the worked example: 2 batches of Bolognese, weighed out before trim', () => {
  const build = [{ qty: '4', unit: 'kg', name: 'Beef mince', usable_pct: 100 }, { qty: '5', unit: 'kg', name: 'Chopped tomatoes' }, { qty: '2', unit: 'kg', name: 'Onions', usable_pct: 90 }];
  assert.deepEqual(amountsFor(build, 2), [
    { name: 'Beef mince', words: '8 kg', after: '' }, { name: 'Chopped tomatoes', words: '10 kg', after: '' }, { name: 'Onions', words: '4.44 kg', after: '4 kg' }]);
  assert.deepEqual(amountsFor(build)[0].words, '4 kg');
  assert.equal(amountWords(600, 'g'), '600 g'); assert.equal(amountWords(1250, 'g'), '1.25 kg'); assert.equal(amountWords(1500, 'ml'), '1.5 l');
  assert.equal(amountWords(0.125, 'kg'), '0.125 kg'); assert.equal(amountWords(40, 'oz'), '40 oz'); assert.equal(amountWords(null, ''), '');
  const plan = planFromServer({ business_day: '2026-12-16', from: '2026-12-16', days: Array.from({ length: 7 }, (_, k) => ({ k, day: `2026-12-${16 + k}`, dow: (3 + k) % 7 })), items: [], rows: [{ recipe_id: 'r', name: 'Test Bolognese', unit: 'l', batch: 10, on_hand: 0, make: [20, 10, 0, 0, 0, 0, 0], made: { qty: 0, batches: [] } }] });
  const row = plan.rows[0];
  assert.deepEqual(followingOf(row, 0), { recipeId: 'r', title: 'Test Bolognese', making: '2 batches, 20 l', times: 2 });
  assert.equal(followingOf(row, 1).times, 1, 'another day: that day');
  assert.equal(followingOf(row, 0, { on: true, typed: '3' }).times, 3, 'the amount typed beside Made');
  assert.equal(followingOf(row, 2).times, 1, 'nothing left to make: one batch');
});

test('the amounts follow what is being made, whatever the recipe makes', () => {
  const row = (batch, make) => planFromServer({ business_day: '2026-12-16', from: '2026-12-16', days: Array.from({ length: 7 }, (_, k) => ({ k, day: `2026-12-${16 + k}`, dow: k })), rows: [{ recipe_id: 'r', name: 'Pesto', unit: 'kg', batch, make: [make, 0, 0, 0, 0, 0, 0], made: { qty: 0 } }] }).rows[0];
  assert.equal(followingOf(row(1, 6), 0).times, 6, 'a recipe that makes 1 kg, 6 kg to make');
  assert.equal(followingOf(row(0.5, 6), 0).times, 12); assert.equal(followingOf(row(null, 6), 0).times, null, 'it does not say what it makes');
  const card = { yield_qty: 10, yield_unit: 'l' };
  assert.equal(timesFor({ qty: 2, unit: 'batch' }, card), 2); assert.equal(timesFor({ qty: 20, unit: 'l' }, card), 2); assert.equal(timesFor({ qty: 500, unit: 'ml' }, card), 0.05);
  assert.equal(timesFor({ qty: 4, unit: 'tub' }, card), null); assert.equal(timesFor({ qty: 4, unit: 'tub' }, { yield_qty: 2, yield_unit: 'Tub' }), 2); assert.equal(timesFor({ qty: 4, unit: 'l' }, {}), null); assert.equal(timesFor({ qty: '', unit: 'l' }, card), 1);
  for (const w of ['Brown the 4 kg mince', 'Add 2 cups of milk', '250g dough', '3 x lids']) assert.equal(saysAmount(w), true, w);
  for (const w of ['Simmer 40 minutes', 'Oven at 180', 'Stir in']) assert.equal(saysAmount(w), false, w);
});

test('US units are said, never shown as codes', () => {
  assert.equal(amountWords(4, 'cup_us'), '4 cup'); assert.equal(amountWords(2, 'floz_us'), '2 fl oz');
  assert.equal(buildRows({ build: [{ qty: '4', unit: 'cup_us', name: 'Flour' }] })[0].words, '4 cup');
  assert.equal(cardPortionWords({ kind: 'batch', portion_words: '2 gal_us' }), '2 gal');
});

test('an ingredient made here opens its own steps, at the amount this takes', () => {
  assert.deepEqual(amountsFor([{ qty: '2', unit: 'l', name: 'Bolognese', recipe_id: 'b', recipe_times: 0.2 }], 3), [{ name: 'Bolognese', words: '6 l', after: '', made: { recipeId: 'b', times: 0.6000000000000001 } }]);
  assert.equal(amountsFor([{ qty: '2', unit: 'l', name: 'Bolognese', recipe_id: 'b', recipe_times: null }], 3)[0].made.times, null);
});

test('steps typed and not saved are kept in the tab', () => {
  const m = new Map(); globalThis.sessionStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  try {
    keepStepsDraft('r1', S, 4); assert.deepEqual(readStepsDraft('r1'), { steps: S, version: 4 }); assert.equal(readStepsDraft('r2'), null);
    dropStepsDraft('r1'); assert.equal(readStepsDraft('r1'), null); m.set('servos-steps-draft:r1', '{oops'); assert.equal(readStepsDraft('r1'), null);
  } finally { delete globalThis.sessionStorage; }
  keepStepsDraft('r1', S, 4); assert.equal(readStepsDraft('r1'), null, 'a browser without it: as before');
});

test('photos and videos: what can go on, in words', () => {
  const mb = 1024 * 1024;
  assert.deepEqual(mediaCheck({ type: 'image/heic', size: 1 }), { type: 'image', ext: 'jpg', mime: 'image/heic' });
  assert.deepEqual(mediaCheck({ type: '', name: 'IMG_1.MOV', size: 1 }), { type: 'video', ext: 'mov', mime: 'video/quicktime' });
  assert.equal(mediaCheck({ type: 'video/mp4', size: 130 * mb }).type, 'video', 'a long iPhone video is taken: it is made smaller first');
  assert.equal(needsShrink({ size: 130 * mb, seconds: 60 }), true); assert.equal(needsShrink({ size: 9 * mb, seconds: 60 }), false); assert.equal(needsShrink({ size: 1 * mb, seconds: 5, hevc: true }), true, 'a format some tablets cannot play');
  assert.deepEqual(shrinkSize(3840, 2160), { w: 1280, h: 720 }); assert.deepEqual(shrinkSize(1080, 1921), { w: 720, h: 1280 }); assert.deepEqual(shrinkSize(641, 361), { w: 642, h: 362 });
  assert.equal(recordType(undefined), ''); assert.match(recordType({ isTypeSupported: (t) => t.includes('avc1') }), /^video\/mp4/); assert.equal(recordType({ isTypeSupported: (t) => t.includes('webm') }), '');
  assert.match(asItIsProblem({ size: 82 * mb }), /82 MB/); assert.match(asItIsProblem({ hevc: true, size: 1 }), /Most Compatible/); assert.equal(asItIsProblem({ size: 49 * mb }), '');
  assert.match(mediaCheck({ type: 'application/pdf', name: 'a.pdf' }).error, /^Use a photo/);
  assert.match(videoProblem({ seconds: 95 }), /95 seconds/); assert.equal(videoProblem({ seconds: 60.4, hasPicture: true }), '');
  assert.match(videoProblem({ hasPicture: false }), /does not open/);
  const b = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
  assert.equal(isHevc(b('xxhvc1xx')), true); assert.equal(isHevc(b('hev1')), true); assert.equal(isHevc(b('avc1 hvc')), false); assert.equal(isHevc(b('hvv1 hec1')), false);
});

test('Clone puts the photos on the copy, and says so when it could not', async () => {
  const calls = [];
  const api = (over = {}) => ({ recipeDetail: async () => ({ data: { steps_version: 1, recipe: {} } }), saveRecipeSteps: async (...a) => { calls.push(a); return { error: null }; }, ...over });
  const detail = { steps_version: 4, recipe: { steps: S } };
  assert.equal(await copySteps(api(), detail, 'new'), '');
  assert.deepEqual(calls, [['new', S, 1]]);
  const plain = [S[0], S[3]];
  assert.equal(await copySteps(api({ recipeDetail: async () => ({ data: { steps_version: 1, recipe: { steps: plain.map((s) => ({ ...s, id: `${s.id}x` })) } } }) }), { steps_version: 4, recipe: { steps: plain } }, 'new'), '', 'the copy says the same already');
  assert.equal(calls.length, 1);
  assert.equal(await copySteps(api({ recipeDetail: async () => ({ error: new Error('x') }) }), { steps_version: 4, recipe: { steps: plain } }, 'new'), STEPS_NOT_COPIED);
  assert.equal(await copySteps(api(), { recipe: { steps: S } }, 'new'), '', 'a database before 20270202a');
  assert.equal(calls.length, 1);
  assert.equal(await copySteps(api({ saveRecipeSteps: async () => ({ error: new Error('x') }) }), detail, 'new'), PICTURES_NOT_COPIED);
});

// ── the recipe-media function, as it ships ──
async function loadFn(rpc) {
  const seen = { rpc: [], signed: [], uploads: [] };
  const create = (url, key, opts) => {
    const token = opts?.global?.headers?.Authorization || null;
    return {
      rpc: async (fn, args) => { seen.rpc.push({ fn, args, token, key }); return rpc(fn, args); },
      storage: { from: (b) => ({
        createSignedUrls: async (paths, secs) => { seen.signed.push({ b, paths, secs, key }); return { data: paths.map((p) => ({ path: p, signedUrl: `https://f/${p}` })), error: null }; },
        createSignedUploadUrl: async (p) => { seen.uploads.push({ b, p, key }); return { data: { token: 'up' }, error: null }; },
      }) },
    };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmedia-'));
  const src = stripTypeScriptTypes(read('supabase/functions/recipe-media/index.ts')).replace(/import \{ createClient \} from '[^']+';/, 'const { createClient } = globalThis.__rm;');
  const f = path.join(dir, 'index.mjs'); fs.writeFileSync(f, src);
  let handler = null;
  globalThis.__rm = { createClient: create };
  globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: 'https://ops.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' })[k] }, serve: (h) => { handler = h; } };
  try { await import(pathToFileURL(f).href); } finally { delete globalThis.Deno; fs.rmSync(dir, { recursive: true, force: true }); }
  const post = async (body, token = 'person') => { const r = await handler(new Request('https://x/', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
  return { post, seen };
}
const R = '33333333-3333-4333-8333-333333333333'; const LOC = '44444444-4444-4444-8444-444444444444';

test('recipe-media: links only for the files the database showed this person', async () => {
  const bad = { id: 'z', kind: 'step', text: 'x', media: { path: '../secrets/key.jpg' } };
  const { post, seen } = await loadFn(() => ({ data: { recipe_id: R, steps: [...S, bad, { kind: 'step', media: { path: VID } }] }, error: null }));
  const r = await post({ action: 'links', location_id: LOC, recipe_id: R });
  assert.deepEqual(Object.keys(r.urls), [PIC, VID]);
  assert.equal(seen.rpc[0].fn, 'stock_recipe_card'); assert.equal(seen.rpc[0].token, 'Bearer person'); assert.equal(seen.rpc[0].key, 'anon', 'asked as the person, never as the service role');
  assert.deepEqual(seen.signed[0], { b: 'recipe-media', paths: [PIC, VID], secs: 7200, key: 'service' });
});

test('recipe-media: a refusal from the database is a refusal, and signs nothing', async () => {
  const { post, seen } = await loadFn(() => ({ data: null, error: { code: '42501', message: 'Sign in to see recipe cards.' } }));
  for (const body of [{ action: 'links', location_id: LOC, recipe_id: R }, { action: 'links', recipe_id: R }, { action: 'upload', recipe_id: R, ext: 'jpg' }]) {
    const r = await post(body); assert.equal(r.status, 403); assert.equal(r.ok, false); assert.match(r.error, /Sign in/);
  }
  assert.equal(seen.signed.length + seen.uploads.length, 0);
  for (const t of [null, 'anon', 'service']) assert.equal((await post({ action: 'links', recipe_id: R }, t)).status, 401);
  assert.equal((await post({ action: 'links', location_id: LOC })).status, 400);
  assert.equal((await post({ action: 'delete', recipe_id: R })).status, 400);
});

test('recipe-media: a new file goes where the database says, nowhere else', async () => {
  const good = await loadFn(() => ({ data: PIC, error: null }));
  assert.deepEqual(await good.post({ action: 'upload', recipe_id: R, ext: 'JPG' }), { status: 200, ok: true, path: PIC, token: 'up' });
  assert.deepEqual(good.seen.rpc[0].args, { p_recipe: R, p_ext: 'jpg' });
  const odd = await loadFn(() => ({ data: 'somewhere/else.jpg', error: null }));
  assert.equal((await odd.post({ action: 'upload', recipe_id: R, ext: 'jpg' })).status, 500); assert.equal(odd.seen.uploads.length, 0);
});

// ── every place it touches ──
test('every screen with a recipe shows its steps, one site and many sites', () => {
  for (const f of ['src/backoffice/sections/produce/RecipeCardTab.jsx', 'src/components/ItemInfoModal.jsx', 'src/surfaces/manager/ManagerRecipeCard.jsx', 'src/surfaces/kds/KdsRecipeCard.jsx']) {
    const t = read(f); assert.match(t, /<RecipeStepsList /, f); assert.match(t, /<FollowRecipe /, f); assert.match(t, /stepsOf\(/, f);
  }
  for (const f of ['src/backoffice/sections/produce/PrepPage.jsx', 'src/surfaces/manager/ManagerKitchen.jsx']) assert.match(read(f), /<StepsButton [^>]*\{\.\.\.followingOf\(row/, f);
  for (const f of ['src/backoffice/sections/produce/BatchesSite.jsx', 'src/backoffice/sections/produce/KitchenPlan.jsx', 'src/surfaces/manager/ManagerKitchenCentral.jsx']) assert.match(read(f), /<StepsButton /, f);
  assert.match(read('src/backoffice/sections/produce/RecipeDetailsTab.jsx'), /if \(onSteps && patch\) delete patch\.method;/, 'Details never puts old words over new steps');
  assert.match(read('supabase/functions/manager-snapshot/index.ts'), /madeRecipes: kitchenMade/);
  for (const f of ['src/backoffice/sections/produce/RecipePage.jsx', 'src/backoffice/sections/produce/OneSiteRecipeTools.jsx']) assert.match(read(f), /<RecipeStepsTab key=\{detail\.recipe\.id\}|<RecipeStepsTab key=\{recipe\.id\}/, `${f}: another recipe never takes these steps`);
  for (const f of ['src/backoffice/sections/produce/CloneRecipeModal.jsx', 'src/backoffice/sections/produce/OneSiteCloneModal.jsx']) assert.match(read(f), /copySteps\(stockApi, detail, r\.data\.id\)/, f);
  assert.match(read('supabase/functions/org-admin/index.ts'), /sweepStorage\(\[orgId\]\)/, 'a deleted company takes its photos with it');
  assert.match(read('supabase/functions/_shared/orgWipeRules.js'), /'recipe-media'/);
});

test('the database file: the live bodies checked, the private bucket, nothing open to the public', () => {
  const up = read('supabase/migrations/20270202a_OPS_stock_recipe_steps.sql'); const down = read('supabase/migrations/20270202a_OPS_stock_recipe_steps_ROLLBACK.sql');
  for (const t of [up, down]) { assert.ok([...t].every((c) => c.charCodeAt(0) < 128), 'ASCII'); assert.match(t, /must be run against the OPS DB/); }
  for (const h of ['a5aced21d231ff81261c240c7783a82f', '1d13b5fbe84cb62764e878a65e6ea40b', '845070495162aeafd4cf89e749b3fd0a', 'ea1d555a03b8faac96d503a7738e0fbc', '40dee5ee915af625ceb9e8bb7ac765f5', 'bc393cb8168ebf9a189cd82751f5a29c']) { assert.ok(up.includes(h)); assert.ok(down.includes(h)); }
  assert.match(up, /'recipe-media', 'recipe-media', false, 52428800/);
  assert.doesNotMatch(up, /create policy/i, 'no login reaches the files: only the links the function signs');
  assert.doesNotMatch(up, /grant execute on function public\.stock_(co__steps\w*|save_recipe_steps|recipe_media_path)[^;]* to [^;]*anon/);
});
