// Multi site menu, 5.12.130: A SITE'S MAIN MENU IS SET ON PURPOSE AND CANNOT BE DELETED AT THE SITE.
//
// Peter, 28 Nov 2026: "we need a way to set this Multi site menu to avoid things like what happened
// yesterday when I deleted the main menu". On 27 Nov the menu the Multi site menu writes into at
// Mozz Sandy was deleted in Sandy's own Back Office. Nothing stopped it. Its replacement was then
// listed under "Found at your sites", added as an "other" menu, and a second "POS" menu was made at
// four more sites.
//
// The database half is 20261218a (rehearsed in supabase/tests/multi_site_menu/menus.mjs).
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proposeImport, buildCentral, touchEverything } from '../../../supabase/functions/_shared/msmImport.js';
import { planSite, touchedFromChanges, lineWords } from '../../../supabase/functions/_shared/msmPlan.js';
import { siteMainMenu, foundSiteMenus, defaultPriceChange } from './msmEdit.js';
import { setMsmManaged, msmManagedMenuRole, msmMenuDeleteWords, loadMsmManaged, resetMsmManagedForTest } from './msmManaged.js';
import { A, B, ORG, idGen } from './msmFixture.js';
import { groupVenues, groupSites } from './msmGroupFixture.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const CATER = 'ca7e0000-0000-4000-8000-000000000001';

function setup() {
  const v = groupVenues();
  const sites = groupSites(v);
  const { central } = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false, refreshed_at: '2026-10-17', extra_menus: [] };
  const mainOf = (loc) => central.sites.find((s) => s.location_id === loc).venue_menu_id;
  const all = () => [...v[A].menus, ...v[B].menus];
  const planAll = (loc) => planSite({ central, touched: touchedFromChanges(touchEverything(central)), locationId: loc, orgId: ORG, venue: v[loc] });
  return { v, central, mainOf, all, planAll };
}

test('the main menu is known, and the picker offers the site\'s own menus (never one of the other menus, never one switched off)', () => {
  const { v, central, mainOf, all } = setup();
  v[A].menus.push(
    { id: 'menu-a-cater', location_id: A, name: 'Catering', is_active: true, sort_order: 3 },
    { id: 'menu-a-late', location_id: A, name: 'Late', is_active: true, sort_order: 2 },
    { id: 'menu-a-off', location_id: A, name: 'Old', is_active: false, sort_order: 4 },
  );
  central.menu.extra_menus = [{ id: CATER, name: 'Catering', sites: { [A]: 'menu-a-cater' } }];
  const m = siteMainMenu(central, A, new Map(all().map((x) => [x.id, x])));
  assert.equal(m.id, mainOf(A));
  assert.equal(m.menu.id, mainOf(A));
  assert.deepEqual([m.missing, m.notMadeYet], [false, false]);
  assert.deepEqual(m.choices.map((x) => x.id), [mainOf(A), 'menu-a-late'], 'its main one and its own Late menu; not Catering (an other menu), not the one switched off');
  assert.deepEqual(siteMainMenu(central, B, all()).choices.map((x) => x.id), [mainOf(B)], 'a list reads the same as a Map, and only that site\'s menus');
  // The same menu doing both jobs (Sandy, 28 Nov 2026) still shows as the one in use.
  central.menu.extra_menus = [{ id: CATER, name: 'POS', sites: { [A]: mainOf(A) } }];
  assert.ok(siteMainMenu(central, A, all()).choices.some((x) => x.id === mainOf(A)));
  // A site added whose first publish has not run.
  assert.deepEqual([siteMainMenu({ ...central, sites: [{ location_id: A, venue_menu_id: null }] }, A, all()).notMadeYet, siteMainMenu(central, 'nowhere', all()).notMadeYet], [true, true]);
});

test('THE SANDY CASE: the main menu deleted at the site is "missing", publish waits, and its replacement is never offered as an extra menu', () => {
  const { v, central, mainOf, all } = setup();
  const old = mainOf(A);
  v[A].menus = v[A].menus.filter((m) => m.id !== old);
  v[A].links = v[A].links.filter((l) => l.menu_id !== old);
  v[A].menus.push({ id: 'menu-a-new', location_id: A, name: 'POS', description: '', is_default: true, is_active: true, sort_order: 0 });
  v[B].menus.push({ id: 'menu-b-brunch', location_id: B, name: 'Brunch', is_active: true, sort_order: 5 });
  const m = siteMainMenu(central, A, all());
  assert.deepEqual([m.missing, m.menu, m.choices.map((x) => x.id)], [true, null, ['menu-a-new']]);
  // "Found at your sites" offered that new POS menu on 27 Nov. A site with no main menu offers nothing.
  assert.deepEqual(foundSiteMenus({ live: central, eff: central }, all()).map((f) => [f.name, f.sites]), [['Brunch', [B]]]);
  // Publish says what to do, in the place it can now be done.
  const price = defaultPriceChange({ live: central, eff: central }, central.products.find((p) => !p.archived && p.type !== 'subitem' && !p.parent_product_id).id, 9.99).change;
  const plan = planSite({ central, touched: touchedFromChanges([price]), locationId: A, orgId: ORG, venue: v[A] });
  assert.equal(plan.lines.length, 0, 'nothing is written at that site');
  assert.match(plan.problems.find((x) => x.code === 'no_venue_menu').words, /Pick its main menu in Menu details, Sites, then publish again\. The other sites still publish\./);
});

test('after a deleted main menu is replaced and set, the next publish puts the categories back on a menu; a healthy site is never touched', () => {
  const { v, central, mainOf, planAll } = setup();
  for (const loc of [A, B]) assert.equal(planAll(loc).lines.length, 0, 'as imported: a publish of everything writes nothing');
  // What the database does when a site deletes a menu: every category's home is emptied and its
  // links go (menu_categories.menu_id ON DELETE SET NULL, menu_category_links ON DELETE CASCADE).
  const old = mainOf(A);
  const tops = v[A].categories.filter((c) => !c.parent_id && central.catSites.some((cs) => cs.location_id === A && cs.venue_category_id === c.id));
  assert.ok(tops.length > 0);
  v[A].menus = v[A].menus.filter((m) => m.id !== old);
  v[A].links = v[A].links.filter((l) => l.menu_id !== old);
  for (const c of v[A].categories) if (c.menu_id === old) c.menu_id = null;
  v[A].menus.push({ id: 'menu-a-new', location_id: A, name: 'POS', description: '', is_default: true, is_active: true, sort_order: 0 });
  central.sites.find((s) => s.location_id === A).venue_menu_id = 'menu-a-new';           // Menu details, Sites: msm_set_site_menu
  let plan = planAll(A);
  assert.equal(plan.problems.filter((x) => x.level === 'block').length, 0);
  assert.deepEqual(plan.lines.map((l) => [l.table, l.column, l.after]), tops.map(() => ['categories', 'menu_id', 'menu-a-new']));
  assert.match(lineWords(plan.lines[0], {}), /now on the POS menu/);
  // A small change alone does it too: it is the first publish that reaches the site.
  const price = defaultPriceChange({ live: central, eff: central }, central.products.find((p) => !p.archived && p.type !== 'subitem' && !p.parent_product_id && central.productSites.some((s) => s.product_id === p.id && s.location_id === A)).id, 9.99).change;
  plan = planSite({ central, touched: touchedFromChanges([price]), locationId: A, orgId: ORG, venue: v[A] });
  assert.equal(plan.lines.filter((l) => l.table === 'categories' && l.column === 'menu_id').length, tops.length);
  // A category the site still has on another of its menus is not moved (the site arranged that).
  const { v: v2, central: c2 } = setup();
  v2[B].menus.push({ id: 'menu-b-own', location_id: B, name: 'Own', is_default: false, is_active: true, sort_order: 6 });
  const one = v2[B].categories.find((c) => !c.parent_id && c2.catSites.some((cs) => cs.location_id === B && cs.venue_category_id === c.id));
  v2[B].links = v2[B].links.filter((l) => l.category_id !== one.id);
  one.menu_id = 'menu-b-own';
  const left = planSite({ central: c2, touched: touchedFromChanges(touchEverything(c2)), locationId: B, orgId: ORG, venue: v2[B] });
  assert.ok(!left.lines.some((l) => l.table === 'categories' || l.table === 'links'), JSON.stringify(left.lines));
});

test('a site\'s Back Office knows the menus it may not delete, and says why', async () => {
  resetMsmManagedForTest();
  assert.equal(msmManagedMenuRole('menu-1'), null);
  assert.equal(msmMenuDeleteWords('menu-1'), '');
  setMsmManaged('loc', null, null, true, new Map([['menu-1', { role: 'main', name: 'POS' }], ['menu-2', { role: 'other', name: 'Catering' }]]));
  assert.deepEqual([msmManagedMenuRole('menu-1'), msmManagedMenuRole('menu-2'), msmManagedMenuRole('menu-3')], ['main', 'other', null]);
  assert.match(msmMenuDeleteWords('menu-1'), /writes into at this site, so it cannot be deleted here.*Menu details, Sites/);
  assert.match(msmMenuDeleteWords('menu-2'), /uses this menu at this site.*Menu details, Menus/);
  // The list is loaded with the others; a database without 20261218a leaves it empty (no lock, as before).
  const api = { managedItems: async () => new Map(), managedGroups: async () => new Map(), managedAt: async () => ({ ok: true, on: true }), managedPlaces: async () => new Map([['menu-9', { role: 'main', name: 'Main' }]]) };
  await loadMsmManaged(api, 'loc2');
  assert.equal(msmManagedMenuRole('menu-9'), 'main');
  assert.equal(msmManagedMenuRole('menu-1'), null, 'another venue\'s list is gone');
  await loadMsmManaged({ ...api, managedPlaces: undefined }, 'loc3');
  assert.equal(msmManagedMenuRole('menu-9'), null);
  resetMsmManagedForTest();
  // The store refuses before anything is removed; the screen shows a lock in place of the cross.
  const store = read('../../store/index.js');
  assert.match(store, /removeMenu: id => \{[\s\S]{0,420}const locked = msmMenuDeleteWords\(id\);\n\s+if \(locked\) \{ useStore\.getState\(\)\.showToast\?\.\(locked, 'error'\); return Promise\.resolve\(\{ ok: false, locked: true, words: locked \}\); \}/);
  const mm = read('../../backoffice/sections/MenuManager.jsx');
  assert.match(mm, /data-testid="menu-managed-lock" title=\{msmMenuDeleteWords\(m\.id\)\}/);
  assert.match(mm, /\{!\(m\.isDefault \?\? m\.is_default\) && !msmManagedMenuRole\(m\.id\) && \(\n\s+<button className="mm-del"/);
  // The Multi site menu sets it, on purpose, in Menu details, Sites.
  const details = read('../../backoffice/sections/msm/MsmDetails.jsx');
  assert.match(details, /api\.setSiteMenu\(menu\.id, s\.id, pick\.value\)/);
  assert.match(details, /data-testid="msm-site-main-change"/);
  const data = read('./msmData.js');
  assert.match(data, /rpc\('msm_set_site_menu', \{ p_menu: menuId, p_location: locationId, p_venue_menu: venueMenuId \}/);
  assert.match(data, /rpc\('msm_managed_places', \{ p_location: locationId \}\)/);
  // The database file: one trigger, and a check that can never be the reason a delete fails.
  const sql = read('../../../supabase/migrations/20261218a_OPS_multi_site_menu_main_menu_lock.sql');
  assert.match(sql, /before delete on public\.menus/);
  assert.match(sql, /exception when others then\n\s+return old;/);
  assert.match(sql, /if auth\.uid\(\) is null then return old; end if;/);
});

// Peter, 28 Nov 2026, on the Menus card showing "Main" beside a spare menu called "POS": "no I
// want that POS menu at all sites and main gone so its easier to identify".
test('the main menu goes by the name the sites give it, never "Main"; a spare copy of it is flagged and its copies are deleted', async () => {
  const M = await import('../../../supabase/functions/_shared/msmMenus.js');
  const { applyChanges } = await import('../../../supabase/functions/_shared/msmDiff.js');
  const { removeMenuChange } = await import('./msmEdit.js');
  const { v, central, mainOf } = setup();
  // Every site in the fixture (the Multi site menu may hold more than A and B).
  const all = () => Object.values(v).flatMap((x) => x.menus);
  for (const s of central.sites) v[s.location_id].menus.find((m) => m.id === s.venue_menu_id).name = s.location_id === B ? ' pos ' : 'POS';
  // The name: every site calls its main menu POS.
  assert.equal(M.sitesMainMenuName(central.sites, all()), 'POS');
  const named = M.withMainMenuName(central, new Map(all().map((m) => [m.id, m])));
  assert.equal(M.mainMenuWords(named.menu), 'POS');
  assert.equal(M.withMainMenuName(named, all()), named, 'nothing changed: the same object, so the screen does not redraw');
  assert.equal(central.menu.main_menu_name, undefined, 'what was read is not changed');
  assert.deepEqual(M.groupMenus(named.menu).map((m) => m.name), ['POS']);
  assert.equal(M.menuKeysWords(['main'], named.menu), 'POS');
  assert.equal(M.menuKeyNames(['main', CATER], new Map([['main', 'POS'], [CATER, 'Catering']])), 'POS and Catering');
  assert.equal(M.menuKeyNames(null, {}), 'Main', 'no names given: the old word, as before');
  assert.equal(applyChanges(named, []).central.menu.main_menu_name, 'POS', 'the draft view keeps the name');
  // Sites that call it different things, or a site whose main menu cannot be read: the plain word.
  v[B].menus.find((m) => m.id === mainOf(B)).name = 'Lunch';
  assert.equal(M.sitesMainMenuName(central.sites, all()), '');
  assert.equal(M.mainMenuWords(M.withMainMenuName(central, all()).menu), 'Main');
  assert.equal(M.sitesMainMenuName(central.sites, all().filter((m) => m.id !== mainOf(A))), '');
  v[B].menus.find((m) => m.id === mainOf(B)).name = 'POS';
  // A new other menu cannot take the main menu's name; one that already has it is a spare copy.
  assert.match(M.extraMenuNameProblem(named.menu, 'pos'), /POS is already the main menu here, at every site/);
  assert.match(M.extraMenuNameProblem(named.menu, 'Main'), /already a main menu/);
  assert.equal(M.extraMenuNameProblem(named.menu, 'Catering'), '');
  assert.equal(M.isSpareOfMain(named.menu, { id: CATER, name: 'POS' }), true);
  assert.equal(M.isSpareOfMain(named.menu, { id: CATER, name: 'Catering' }), false);
  assert.equal(M.isSpareOfMain(central.menu, { id: CATER, name: 'Main' }), false, 'only when the real name is known');
  // A stray site menu with the main menu's name is not offered under "Found at your sites".
  v[B].menus.push({ id: 'menu-b-stray', location_id: B, name: 'POS', is_active: true, sort_order: 7 });
  assert.deepEqual(foundSiteMenus({ live: named, eff: named }, all()), []);
  v[B].menus = v[B].menus.filter((m) => m.id !== 'menu-b-stray');

  // THE MOZZ STATE: the other menu "POS" is site A's main menu itself, and publish made a copy at B
  // with every category linked on. Removing it deletes B's copy and never touches A's main menu.
  const made = M.extraVenueMenuId(CATER, B);
  const tops = (loc) => v[loc].categories.filter((c) => !c.parent_id && central.catSites.some((cs) => cs.location_id === loc && cs.venue_category_id === c.id));
  v[B].menus.push({ id: made, location_id: B, name: 'POS', is_default: false, is_active: true, sort_order: 9 });
  for (const c of tops(B)) v[B].links.push({ menu_id: made, category_id: c.id, sort_order: 1 });
  const live = { ...named, menu: { ...named.menu, extra_menus: [{ id: CATER, name: 'POS', sites: { [A]: mainOf(A) } }] }, categories: named.categories.map((c) => (c.parent_id ? c : { ...c, menu_keys: ['main', CATER] })) };
  const rm = removeMenuChange({ live, eff: live }, CATER);
  assert.ok(rm.changes, rm.words);
  const after = applyChanges(live, rm.changes).central;
  const planB = planSite({ central: after, touched: touchedFromChanges(rm.changes), locationId: B, orgId: ORG, venue: v[B] });
  assert.deepEqual(planB.spareMenus, [made], 'the copy publish made is named for deletion, once nothing is left on it');
  assert.equal(planB.writes.links.delete.length, tops(B).length);
  assert.ok(planB.writes.links.delete.every((l) => l.menu_id === made), 'only links to the copy come off; the main menu keeps every category');
  const planA = planSite({ central: after, touched: touchedFromChanges(rm.changes), locationId: A, orgId: ORG, venue: v[A] });
  assert.deepEqual(planA.spareMenus, [], 'a menu the site had itself (here its main menu) is never deleted');
  assert.ok(!planA.lines.some((l) => l.before === mainOf(A) && (l.column === '(off menu)' || l.column === 'menu_id')), JSON.stringify(planA.lines));
  // A copy that still has a category of the site's own on it is left alone.
  v[B].categories.push({ id: 'cat-b-own', location_id: B, menu_id: made, parent_id: null, label: 'Own', sort_order: 99 });
  assert.deepEqual(planSite({ central: after, touched: touchedFromChanges(rm.changes), locationId: B, orgId: ORG, venue: v[B] }).spareMenus, []);
  // A plan with nothing removed names nothing.
  assert.deepEqual(planSite({ central: live, touched: touchedFromChanges(touchEverything(live)), locationId: B, orgId: ORG, venue: v[B] }).spareMenus, []);
  // The publish function deletes only what the plan named, and never a pinned menu.
  const fn = read('../../../supabase/functions/msm-publish/index.ts');
  assert.match(fn, /await removeSpareMenus\(loc, plan\.spareMenus\);/);
  assert.match(fn, /\.filter\(\(id\) => typeof id === 'string' && id\.startsWith\('menu-msm-'\)\)/);
  assert.match(fn, /db\.from\('device_profiles'\)\.select\('menu_id'\)/);
  // The screen: the real name, a Spare copy flag, and what Remove now does.
  const details = read('../../backoffice/sections/msm/MsmDetails.jsx');
  assert.match(details, /data-testid="msm-menu-main-name">\{mainMenuWords\(eff\?\.menu\)\}</);
  assert.match(details, /data-testid="msm-menu-spare"/);
  assert.match(read('../../backoffice/sections/msm/MultiSiteMenu.jsx'), /const live = useMemo\(\(\) => withMainMenuName\(liveRaw, venueMenus\), \[liveRaw, venueMenus\]\);/);
});
