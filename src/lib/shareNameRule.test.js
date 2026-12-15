// One name, one item at a site (lib/menuRules.js rule 12) on the OLD sharing engine: Local,
// Shared and Global (15 Dec 2026 review). The share, the re-send, Pull (and the pull when a new
// site is added), a rename that follows to every copy, a Global unarchive, and the sub items a
// shared product's modifier groups carry all wrote rows straight to another site's menu with no
// look at the names there. Sharing Latte to York, which had its own Latte, made a second Latte at
// York; a rename at the owning site put a taken name on York's copy.
//
// Driven end to end through the REAL db.js, with lib/supabase.js replaced by a stub (as
// msm/msmShareGate.test.js does); the database is msm/fakeClient.js, which keeps the 1,000 row cap
// and here also refuses a menu_items row with no name (NOT NULL, no default), as live does: an
// upsert that leaves the name out fails even for a row that is already there.
// A company with one site never reaches these paths (no other site); a company with three is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fakeClient } from './msm/fakeClient.js';
import { shareCopyNameCheck, shareNameWords, shareNameTakenSummary, duplicateNameGroups } from './menuRules.js';
import { bulkScopeWords, heldByNameWords } from './bulkScope.js';

globalThis.window = globalThis.window || new EventTarget();
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const LEEDS = '11111111-0000-4000-8000-0000000a0001';   // the owning site
const YORK = '22222222-0000-4000-8000-0000000b0002';    // has its own items of some of the same names
const HULL = '33333333-0000-4000-8000-0000000c0003';    // has none of them
const ORG = '00000000-0000-4000-8000-0000000000a1';
const sfx = (l) => l.slice(-8);

const item = (id, location_id, name, over = {}) => ({
  id, location_id, name, menu_name: name, receipt_name: name, kitchen_name: name, description: '', type: 'simple',
  cat: null, cats: [], parent_id: null, pricing: { base: 3 }, allergens: [], tags: [], assigned_modifier_groups: [],
  visibility: { pos: true, kiosk: true, online: true }, sold_alone: true, archived: false, scope: 'local', org_id: null, master_id: null,
  updated_at: '2026-12-15T09:00:00Z', ...over,
});

function world(menuItems, modifierGroups = []) {
  return fakeClient({
    locations: [{ id: LEEDS, org_id: ORG, name: 'Leeds' }, { id: YORK, org_id: ORG, name: 'York' }, { id: HULL, org_id: ORG, name: 'Hull' }],
    menu_items: menuItems, modifier_groups: modifierGroups,
    menu_categories: [], menus: [], tax_rates: [], tax_profiles: [], print_centres: [], print_routing: [],
  }, {
    notNull: { menu_items: ['name'] },
    // No Multi site menu here (before 20261017c, or a company not switched on): the engine as before.
    rpcs: { msm_managed_at: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }) },
  });
}

globalThis.__share = { client: null };
const REAL = readFileSync(new URL('./supabase.js', import.meta.url), 'utf8');
const OURS = new Set(['supabase', 'staffSupabase', 'isMock', 'getLocationId', 'getActiveLocationSync', 'getResolvedLocationIdSync', 'isBackOfficeMode', 'getDeviceMode', 'readLocalDevice', 'isHostStandMode', 'getLastDeviceLinkOutcome', 'sendDeviceHeartbeat', 'linkDevice']);
const OTHERS = [...new Set([...REAL.matchAll(/export\s+(?:async\s+)?(?:const|let|function)\s+(\w+)/g)].map((m) => m[1]))].filter((n) => !OURS.has(n));
const SUPABASE_STUB = OTHERS.map((n) => `export const ${n} = null;`).join('\n') + `
export const supabase = new Proxy({}, { get: (_t, k) => { const c = globalThis.__share.client; const v = c[k]; return typeof v === 'function' ? v.bind(c) : v; } });
export const staffSupabase = null;
export const isMock = false;
export async function getLocationId() { return '${LEEDS}'; }
export function getActiveLocationSync() { return '${LEEDS}'; }
export function getResolvedLocationIdSync() { return '${LEEDS}'; }
export function isBackOfficeMode() { return true; }
export function getDeviceMode() { return 'backoffice'; }
export function readLocalDevice() { return null; }
export function isHostStandMode() { return false; }
export function getLastDeviceLinkOutcome() { return null; }
export async function sendDeviceHeartbeat() { return null; }
export async function linkDevice() { return { outcome: 'none' }; }
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+(\?.*)?$/i.test(specifier)) {
      try { return nextResolve(`${specifier}.js`, context); } catch { return nextResolve(`${specifier}/index.js`, context); }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('/src/lib/supabase.js')) return { format: 'module', source: SUPABASE_STUB, shortCircuit: true };
    return nextLoad(url, context);
  },
});

const db = await import('./db.js');
const { resetMsmManagedForTest } = await import('./msm/msmManaged.js');
const at = (c, loc) => c.db.menu_items.filter((r) => r.location_id === loc && r.archived !== true);
const pairsAt = (c, loc) => duplicateNameGroups(at(c, loc)).map((g) => g.name);
const fresh = (c) => { resetMsmManagedForTest(); db.clearShareMemos(); globalThis.__share.client = c; };

test('share: no copy is made where the site already has its own item of that name; the other sites get one', async () => {
  const c = world([item('m-latte', LEEDS, 'Latte'), item('york-latte', YORK, 'latte ')]);
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-latte'), 'shared');
  assert.equal(r.ok, true);
  assert.equal(r.createdCount, 1, 'Hull only');
  assert.equal(r.skippedPeers, 0, 'not a "try again": the words say what to do');
  assert.ok(c.db.menu_items.some((x) => x.id === `m-latte_${sfx(HULL)}`), 'Hull gets its copy');
  assert.equal(c.db.menu_items.some((x) => x.id === `m-latte_${sfx(YORK)}`), false, 'York gets none');
  assert.deepEqual(pairsAt(c, YORK), [], 'no two items of one name at York');
  assert.deepEqual(r.nameTaken, ['"Latte" was not copied to York: York already has its own product called "latte". Two items at one site cannot share a name. Rename one of them, then share again.']);
});

test('pull (and the pull when a site is added): a product held back by a name is not offered, and the banner clears', async () => {
  // York keeps its own Latte. Leeds shares Latte and Cola. Before: Latte was "not here yet" for good,
  // every Pull was refused again, and the toast said "rescoped everywhere" and "was not copied" at once.
  const c = world([
    item('m-latte', LEEDS, 'Latte', { scope: 'shared', org_id: ORG, master_id: 'm-latte' }),
    item('m-cola', LEEDS, 'Cola', { scope: 'shared', org_id: ORG, master_id: 'm-cola' }),
    item('york-latte', YORK, 'Latte'),
  ]);
  fresh(c);
  const before = await db.readSharedMastersMissingAt(YORK);
  assert.deepEqual(before.missing.map((m) => m.id), ['m-cola'], 'only Cola is offered for Pull');
  assert.deepEqual(before.held.map((h) => [h.master.id, h.clash.id]), [['m-latte', 'york-latte']]);
  assert.equal(heldByNameWords(before.held), '"Latte" is shared from another venue, but this venue already has its own item called "Latte", so it was not copied here. Two items at one site cannot share a name. Rename one of them to get both.');
  assert.deepEqual((await db.listSharedMastersMissingAt(YORK)).map((m) => m.id), ['m-cola']);
  const r = await db.pullSharedProductsTo(YORK);
  assert.equal(r.total, 1, 'Cola only');
  assert.ok(c.db.menu_items.some((x) => x.id === `m-cola_${sfx(YORK)}`), 'Cola arrives');
  assert.equal(c.db.menu_items.some((x) => x.id === `m-latte_${sfx(YORK)}`), false, 'no second Latte at York');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.doesNotMatch(bulkScopeWords(r, 'shared'), /not copied/, 'no refusal in the toast');
  const after = await db.readSharedMastersMissingAt(YORK);
  assert.deepEqual(after.missing, [], 'the "not here yet" banner does not come back');
  assert.equal(after.held.length, 1, 'the plain line stays until one of them is renamed');
  // York renames its own: Latte is offered again, and a Pull brings it in.
  const york = c.db.menu_items.find((x) => x.id === 'york-latte');
  york.name = 'York Latte'; york.menu_name = 'York Latte';
  const renamed = await db.readSharedMastersMissingAt(YORK);
  assert.deepEqual(renamed.missing.map((m) => m.id), ['m-latte']);
  assert.deepEqual(renamed.held, []);
  const many = heldByNameWords([{ master: { name: 'Latte' }, clash: { name: 'Latte' } }, { master: { name: 'Tea' }, clash: { name: 'tea' } }]);
  assert.equal(many, '2 shared products from your other venues were not copied here, because this venue already has its own item of the same name: Latte, Tea. Two items at one site cannot share a name. Rename one of each pair to get both.');
  assert.doesNotMatch(many + heldByNameWords(before.held), /[\u2013\u2014]|\btill\b/i);
});

test('a rename at the owning site never puts a taken name on a copy; the copy keeps its name, the others follow', async () => {
  const c = world([
    item('m-mocha', LEEDS, 'Flat white', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item(`m-mocha_${sfx(YORK)}`, YORK, 'Mocha', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item(`m-mocha_${sfx(HULL)}`, HULL, 'Mocha', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item('york-fw', YORK, 'Flat white'),
  ]);
  fresh(c);
  const r = await db.propagateScopedEdit(c.db.menu_items.find((x) => x.id === 'm-mocha'), ['menuName', 'name']);
  assert.equal(r.ok, true);
  const york = c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`);
  assert.equal(york.menu_name, 'Mocha', 'York\'s copy keeps its name');
  assert.equal(york.name, 'Mocha');
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(HULL)}`).menu_name, 'Flat white', 'Hull follows');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(r.nameTaken, ['The copy at York kept its name "Mocha": York already has its own product called "Flat white". Two items at one site cannot share a name. Rename one of them, then save again.']);
  // A change that is not a rename still follows to York.
  c.db.menu_items.find((x) => x.id === 'm-mocha').description = 'Now with cocoa';
  const r2 = await db.propagateScopedEdit(c.db.menu_items.find((x) => x.id === 'm-mocha'), ['description']);
  assert.equal(r2.ok, true);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`).description, 'Now with cocoa');
});

test('a copy that kept its name still gets every re-send: a new size, a description, Sharing again', async () => {
  // Leeds renamed Mocha to Flat white; York has its own Flat white, so York's copy kept "Mocha".
  const c = world([
    item('m-mocha', LEEDS, 'Flat white', { scope: 'shared', org_id: ORG, master_id: 'm-mocha', description: 'v2' }),
    item('m-mocha-l', LEEDS, 'Large', { parent_id: 'm-mocha', scope: 'shared', org_id: ORG, master_id: 'm-mocha-l', pricing: { base: 4 } }),
    item(`m-mocha_${sfx(YORK)}`, YORK, 'Mocha', { scope: 'shared', org_id: ORG, master_id: 'm-mocha', receipt_name: 'MOCHA', kitchen_name: 'Moc' }),
    item(`m-mocha_${sfx(HULL)}`, HULL, 'Mocha', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item('york-fw', YORK, 'Flat white'),
  ]);
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-mocha'), 'shared');
  assert.equal(r.ok, true);
  assert.equal(r.skippedPeers, 0, 'York is reached, not "run it again"');
  assert.equal(r.createdCount, 2, 'York and Hull');
  const york = c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`);
  assert.deepEqual([york.name, york.menu_name, york.receipt_name, york.kitchen_name], ['Mocha', 'Mocha', 'MOCHA', 'Moc'], 'every name York\'s copy had, kept');
  assert.equal(york.description, 'v2', 'the rest of the re-send reached York');
  const yorkLarge = c.db.menu_items.find((x) => x.id === `m-mocha-l_${sfx(YORK)}`);
  assert.ok(yorkLarge, 'the new size reached York');
  assert.equal(yorkLarge.parent_id, `m-mocha_${sfx(YORK)}`);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(HULL)}`).name, 'Flat white', 'Hull follows the rename');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(r.nameTaken, ['The copy at York kept its name "Mocha": York already has its own product called "Flat white". Two items at one site cannot share a name. Rename one of them, then save again.']);
  // And again: the same answer every time, never a failure.
  db.clearShareMemos();
  const again = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-mocha'), 'shared');
  assert.equal(again.skippedPeers, 0);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`).name, 'Mocha');
});

test('a group edit that renames a sub item onto a name York has: York\'s option keeps its link to York\'s copy', async () => {
  // Leeds renamed its sauce to "Hot Chick Miso Mayo". York's copy is still "Garlic Mayo" (egg), and
  // York has its own "Hot Chick Miso Mayo" (sesame, its own picture). Found by name, York's option
  // would show the sesame item's picture, allergens and 86: the fault this branch fixes.
  const c = world([
    item('m-burger', LEEDS, 'Burger', { scope: 'shared', org_id: ORG, master_id: 'm-burger', assigned_modifier_groups: [{ groupId: 'g-sauce' }] }),
    item('m-mayo', LEEDS, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, pricing: { base: 0.5 }, scope: 'shared', org_id: ORG, master_id: 'm-mayo' }),
    item(`m-mayo_${sfx(YORK)}`, YORK, 'Garlic Mayo', { type: 'subitem', sold_alone: false, allergens: ['egg'], scope: 'shared', org_id: ORG, master_id: 'm-mayo' }),
    item('york-hcmm', YORK, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, allergens: ['sesame'], image: 'york-hcmm.jpg' }),
  ], [
    { id: 'g-sauce', location_id: LEEDS, name: 'Sauce', min: 0, max: 1, selection_type: 'single', sort_order: 0, options: [{ id: 'o-mayo', name: 'Hot Chick Miso Mayo', price: 0.5, itemId: 'm-mayo' }] },
    { id: `g-sauce_${sfx(YORK)}`, location_id: YORK, name: 'Sauce', min: 0, max: 1, selection_type: 'single', sort_order: 0, options: [{ id: 'o-mayo', name: 'Garlic Mayo', price: 0.5, itemId: `m-mayo_${sfx(YORK)}` }] },
  ]);
  fresh(c);
  const r = await db.propagateModifierGroupEdit(c.db.modifier_groups.find((g) => g.id === 'g-sauce'));
  assert.equal(r.ok, true);
  const yorkCopy = c.db.menu_items.find((x) => x.id === `m-mayo_${sfx(YORK)}`);
  assert.equal(yorkCopy.name, 'Garlic Mayo', 'York\'s copy kept its name');
  assert.deepEqual(yorkCopy.allergens, [], 'and still got the edit');
  const yorkOpt = c.db.modifier_groups.find((g) => g.id === `g-sauce_${sfx(YORK)}`).options[0];
  assert.equal(yorkOpt.itemId, `m-mayo_${sfx(YORK)}`, 'linked to York\'s copy, never left to be found by name');
  const yorkOwn = c.db.menu_items.find((x) => x.id === 'york-hcmm');
  assert.deepEqual([yorkOwn.name, yorkOwn.allergens, yorkOwn.image], ['Hot Chick Miso Mayo', ['sesame'], 'york-hcmm.jpg'], 'York\'s own item untouched');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(r.nameTaken.length, 1);
  assert.match(r.nameTaken[0], /^The copy at York kept its name "Garlic Mayo"/);
});

test('a refusal is never given on old names: York renames its own item in another tab, Share again works', async () => {
  const c = world([item('m-latte', LEEDS, 'Latte'), item('york-latte', YORK, 'Latte')]);
  fresh(c);
  const first = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-latte'), 'shared');
  assert.equal(first.nameTaken.length, 1, 'refused at York');
  // Within the minute the names are kept: someone at York renames its Latte (another tab, or the
  // Multi site menu), which this tab never sees.
  const york = c.db.menu_items.find((x) => x.id === 'york-latte');
  york.name = 'York Latte'; york.menu_name = 'York Latte';
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  try {
    const again = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-latte'), 'shared');
    assert.deepEqual(again.nameTaken, [], 'not refused on the old names');
    assert.ok(c.db.menu_items.some((x) => x.id === `m-latte_${sfx(YORK)}`), 'York gets its copy');
  } finally { Date.now = realNow; }
  assert.deepEqual(pairsAt(c, YORK), []);
});

test('Global: an unarchive never brings a copy back beside a live item of its name', async () => {
  const c = world([
    item('m-tea', LEEDS, 'Tea', { scope: 'global', org_id: ORG, master_id: 'm-tea' }),
    item(`m-tea_${sfx(YORK)}`, YORK, 'Tea', { scope: 'global', org_id: ORG, master_id: 'm-tea', archived: true }),
    item(`m-tea_${sfx(HULL)}`, HULL, 'Tea', { scope: 'global', org_id: ORG, master_id: 'm-tea', archived: true }),
    item('york-tea', YORK, 'Tea'),
  ]);
  fresh(c);
  const r = await db.propagateScopedEdit(c.db.menu_items.find((x) => x.id === 'm-tea'), ['archived']);
  assert.equal(r.ok, true);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-tea_${sfx(YORK)}`).archived, true, 'York\'s copy stays archived');
  assert.equal(c.db.menu_items.find((x) => x.id === `m-tea_${sfx(HULL)}`).archived, false, 'Hull\'s comes back');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.match(r.nameTaken[0], /^The copy of "Tea" at York stays archived: York already has a live product called "Tea"\./);
});

test('a sub item in a shared product\'s group: no second one at York; the option there uses York\'s own', async () => {
  const c = world([
    item('m-burger', LEEDS, 'Burger', { assigned_modifier_groups: [{ groupId: 'g-sauce' }] }),
    item('m-mayo', LEEDS, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, pricing: { base: 0.5 } }),
    item('york-mayo', YORK, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, pricing: { base: 0.6 } }),
  ], [
    { id: 'g-sauce', location_id: LEEDS, name: 'Sauce', min: 0, max: 1, selection_type: 'single', sort_order: 0, options: [{ id: 'o-mayo', name: 'Hot Chick Miso Mayo', price: 0.5, itemId: 'm-mayo' }] },
  ]);
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-burger'), 'shared');
  assert.equal(r.ok, true);
  assert.equal(c.db.menu_items.some((x) => x.id === `m-mayo_${sfx(YORK)}`), false, 'no second Hot Chick Miso Mayo at York');
  assert.ok(c.db.menu_items.some((x) => x.id === `m-mayo_${sfx(HULL)}`), 'Hull gets the sub item');
  const yorkGroup = c.db.modifier_groups.find((g) => g.id === `g-sauce_${sfx(YORK)}`);
  assert.equal(yorkGroup.options[0].itemId, 'york-mayo', 'linked to York\'s own item, never left without a link');
  assert.equal(c.db.modifier_groups.find((g) => g.id === `g-sauce_${sfx(HULL)}`).options[0].itemId, `m-mayo_${sfx(HULL)}`);
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(r.nameTaken, ['"Hot Chick Miso Mayo" was not copied to York as a new sub item: York already has its own sub item called "Hot Chick Miso Mayo", so the option there uses that one. Two items at one site cannot share a name. To keep them apart, rename one of them, then share again.']);
  assert.ok(!r.unmapped.some((u) => /sub-item/.test(u)), 'not reported as missing as well');
});

// A sub item world: Leeds Burger with a Sauce group whose option links to Leeds' Hot Chick Miso
// Mayo. York has its own sub item of that name. over: extra rows at York.
const sauceWorld = (yorkRows = []) => world([
  item('m-burger', LEEDS, 'Burger', { assigned_modifier_groups: [{ groupId: 'g-sauce' }] }),
  item('m-mayo', LEEDS, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, pricing: { base: 0.5 } }),
  item('york-mayo', YORK, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, pricing: { base: 0.6 } }),
  ...yorkRows,
], [
  { id: 'g-sauce', location_id: LEEDS, name: 'Sauce', min: 0, max: 1, selection_type: 'single', sort_order: 0, options: [{ id: 'o-mayo', name: 'Hot Chick Miso Mayo', price: 0.5, itemId: 'm-mayo' }] },
]);
const yorkOption = (c) => c.db.modifier_groups.find((g) => g.id === `g-sauce_${sfx(YORK)}`).options[0];

test('a sub item copy kept archived at York: the option there uses York\'s own live item, never the archived copy', async () => {
  // Before: the option kept the archived copy's id. Screens found no row for it and took York's
  // picture by name, but the 86 check and the stock line used the archived copy, so York's own
  // Mayo could be 86'd and the option still sold.
  const c = sauceWorld([
    item(`m-mayo_${sfx(YORK)}`, YORK, 'Hot Chick Miso Mayo', { type: 'subitem', sold_alone: false, archived: true, scope: 'shared', org_id: ORG, master_id: 'm-mayo' }),
  ]);
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-burger'), 'shared');
  assert.equal(r.ok, true);
  assert.equal(yorkOption(c).itemId, 'york-mayo', 'linked to York\'s own live item');
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mayo_${sfx(YORK)}`).archived, true, 'the copy stays archived');
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(r.nameTaken, ['The copy of "Hot Chick Miso Mayo" at York stays archived: York already has a live sub item called "Hot Chick Miso Mayo", so the option there uses that one. Two items at one site cannot share a name. Rename one of them, then share again.']);
});

test('a group save after a name held a sub item back: no warning again, the change still reaches York', async () => {
  const c = sauceWorld();
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-burger'), 'shared');
  assert.equal(r.nameTaken.length, 1, 'said once, on the share');
  for (const price of [0.6, 0.7, 0.8]) {
    const g = c.db.modifier_groups.find((x) => x.id === 'g-sauce');
    g.options = [{ ...g.options[0], price }];
    const e = await db.propagateModifierGroupEdit(g);
    assert.equal(e.ok, true);
    assert.deepEqual(e.nameTaken, [], 'nothing new happened, so nothing is said');
    assert.equal(yorkOption(c).price, price, 'the price reached York');
    assert.equal(yorkOption(c).itemId, 'york-mayo', 'still linked to York\'s own');
  }
});

test('a kept name is said once: a description edit and a re-send do not say it again', async () => {
  const c = world([
    item('m-mocha', LEEDS, 'Flat white', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item(`m-mocha_${sfx(YORK)}`, YORK, 'Mocha', { scope: 'shared', org_id: ORG, master_id: 'm-mocha' }),
    item('york-fw', YORK, 'Flat white'),
  ]);
  fresh(c);
  const first = await db.propagateScopedEdit(c.db.menu_items.find((x) => x.id === 'm-mocha'), ['menuName', 'name']);
  assert.equal(first.nameTaken.length, 1);
  c.db.menu_items.find((x) => x.id === 'm-mocha').description = 'Now with cocoa';
  const edit = await db.propagateScopedEdit(c.db.menu_items.find((x) => x.id === 'm-mocha'), ['description']);
  assert.deepEqual(edit.nameTaken, []);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`).description, 'Now with cocoa', 'the edit still reached York');
  const resend = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-mocha'), 'shared');
  assert.deepEqual(resend.nameTaken, []);
  assert.equal(c.db.menu_items.find((x) => x.id === `m-mocha_${sfx(YORK)}`).name, 'Mocha', 'still kept');
  // A new rename onto another taken name is new, and is said.
  c.db.menu_items.push(item('york-cort', YORK, 'Cortado'));
  db.clearShareMemos();
  const m = c.db.menu_items.find((x) => x.id === 'm-mocha'); m.name = 'Cortado'; m.menu_name = 'Cortado';
  const again = await db.propagateScopedEdit(m, ['menuName', 'name']);
  assert.equal(again.nameTaken.length, 1);
  assert.match(again.nameTaken[0], /"Cortado"/);
});

test('a sub item refused at York, York renames its own, Share again within the minute: the copy is made and linked', async () => {
  const c = sauceWorld();
  fresh(c);
  const first = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-burger'), 'shared');
  assert.equal(first.nameTaken.length, 1, 'refused at York');
  assert.equal(yorkOption(c).itemId, 'york-mayo');
  const own = c.db.menu_items.find((x) => x.id === 'york-mayo');
  own.name = 'BYO Mayo'; own.menu_name = 'BYO Mayo';
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  try {
    const again = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-burger'), 'shared');
    assert.deepEqual(again.nameTaken, [], 'not refused on the old names');
    assert.ok(c.db.menu_items.some((x) => x.id === `m-mayo_${sfx(YORK)}`), 'York gets the sub item');
    assert.equal(yorkOption(c).itemId, `m-mayo_${sfx(YORK)}`, 'and its option links to it, not to BYO Mayo');
  } finally { Date.now = realNow; }
  assert.deepEqual(pairsAt(c, YORK), []);
});

test('no clash: the share is exactly as before (every site gets its copy, no words)', async () => {
  const c = world([item('m-cola', LEEDS, 'Cola'), item('york-tea', YORK, 'Tea')]);
  fresh(c);
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-cola'), 'global');
  assert.equal(r.ok, true);
  assert.equal(r.createdCount, 2);
  assert.deepEqual(r.nameTaken, []);
  // Re-sent: the copies are this product's own, never a clash with themselves.
  db.clearShareMemos();
  const again = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-cola'), 'global');
  assert.equal(again.createdCount, 2);
  assert.deepEqual(again.nameTaken, []);
});

test('two products of one name shared in one run: the second is stopped at each site', async () => {
  const c = world([item('m-a', LEEDS, 'Brownie'), item('m-b', LEEDS, 'brownie', { archived: false })]);
  fresh(c);
  await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-a'), 'shared');
  const r = await db.setMenuItemScope(c.db.menu_items.find((x) => x.id === 'm-b'), 'shared');
  assert.equal(r.createdCount, 0, 'the first copy is known without another read');
  assert.equal(r.nameTaken.length, 2);
  assert.deepEqual(pairsAt(c, YORK), []);
  assert.deepEqual(pairsAt(c, HULL), []);
});

test('the rule itself: own copies, sizes, spacers and pairs already there', () => {
  const rows = [
    { id: 'york-latte', name: 'Latte', type: 'simple' },
    { id: 'm1_x', name: 'Mocha', master_id: 'm1', type: 'simple' },
    { id: 'small', name: 'Small', parent_id: 'p', type: 'simple' },
  ];
  assert.equal(shareCopyNameCheck(rows, { name: 'Mocha', ownIds: ['m1_x'], masterId: 'm1' }), null, 'its own copy');
  assert.equal(shareCopyNameCheck(rows, { name: 'Mocha', ownIds: ['other'], masterId: 'm1' }), null, 'any copy of the same master');
  assert.equal(shareCopyNameCheck(rows, { name: 'Small' }), null, 'sizes are left out');
  assert.equal(shareCopyNameCheck(rows, { name: 'Latte', type: 'spacer' }), null, 'spacers are left out');
  assert.equal(shareCopyNameCheck(rows, { name: 'LATTE ' }).action, 'skip');
  assert.equal(shareCopyNameCheck(rows, { name: 'Latte', existing: { name: 'Latte', archived: false } }), null, 'a pair already there is left as it is');
  assert.equal(shareCopyNameCheck(rows, { name: 'Latte', existing: { name: 'Cortado', archived: false } }).action, 'keepName');
  assert.equal(shareCopyNameCheck(rows, { name: 'Latte', existing: { name: 'Latte', archived: true } }), null, 'stays archived anyway');
  assert.equal(shareCopyNameCheck(rows, { name: 'Latte', existing: { name: 'Latte', archived: true }, restoring: true }).action, 'keepArchived');
  const all = [
    shareNameWords({ venue: 'York', name: 'Latte', check: { action: 'skip', clash: rows[0] } }),
    shareNameWords({ venue: 'York', name: 'Latte', check: { action: 'skip', clash: rows[0] }, subItemLinked: true }),
    shareNameWords({ venue: 'York', name: 'Latte', check: { action: 'keepName', clash: rows[0] }, existing: { name: 'Cortado' } }),
    shareNameWords({ venue: 'York', name: 'Latte', check: { action: 'keepArchived', clash: rows[0] } }),
  ].join(' ');
  assert.doesNotMatch(all, /[–—]|\btill\b/i);
  assert.equal(shareNameTakenSummary(['a.', 'b.', 'c.', 'a.']), 'a. b. 1 more copy was held back the same way.');
  assert.equal(shareNameTakenSummary([]), '');
});

test('wiring: the toasts say the words', () => {
  const mm = readFileSync(new URL('../backoffice/sections/MenuManager.jsx', import.meta.url), 'utf8');
  assert.match(mm, /if \(Array\.isArray\(result\.nameTaken\) && result\.nameTaken\.length\) showToast\(shareNameTakenSummary\(result\.nameTaken\), 'warning', 9000\);/);
  assert.equal((mm.match(/result\.nameTaken\?\.length \? 'warning' : 'success'/g) || []).length, 2, 'Pull and the bulk strip');
  const store = readFileSync(new URL('../store/index.js', import.meta.url), 'utf8');
  assert.equal((store.match(/showToast\?\.\(shareNameTakenSummary\(r\.nameTaken\), 'warning', 9000\)/g) || []).length, 3, 'edit, group edit, new size re-send');
});
