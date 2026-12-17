// Multi site menu, 5.12.145: THE CATEGORIES TAB, AND CATEGORIES AT A SITE.
//
// Peter, 28 Nov 2026:
//   1. "lets you create a duplicate named category, shouldnt, and then if you sync two menus from
//      two locations with the same name needs to combine them"
//   2. "when you click the cross from the menu builder it removes it but doesnt delete it from drop
//      downs"
//   3. "its almost like we need a way to remove and manage categories better"
// His answers: removing one that still has products says "You still have products in this
// category. Move them before deleting."; the same name combines without asking; a site's own Back
// Office cannot delete a category the Multi site menu manages ("lock it").
//
// The database half is 20261219a (rehearsed in supabase/tests/multi_site_menu/menus.mjs).
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proposeImport, buildCentral, touchEverything } from '../../../supabase/functions/_shared/msmImport.js';
import { planSite, touchedFromChanges } from '../../../supabase/functions/_shared/msmPlan.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import {
  newCategoryChange, categoryTwin, categoryRows, categoryRemoveChange, categoryBringBackChange, categoryMergeChanges, productsInCategory, categoryRenameChange,
} from './msmEdit.js';
import { siteCategoryAddWords, siteCategoryDeleteWords, siteCategoryProducts } from '../categoryDelete.js';
import { setMsmManaged, msmCategoryDeleteWords, resetMsmManagedForTest, loadMsmManaged } from './msmManaged.js';
import { bringInChanges } from './msmBringIn.js';
import { A, B, ORG, idGen } from './msmFixture.js';
import { groupVenues, groupSites } from './msmGroupFixture.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

function setup() {
  const v = groupVenues();
  const sites = groupSites(v);
  const { central } = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false, refreshed_at: '2026-10-17', extra_menus: [] };
  const ctx = (changes = []) => { const eff = applyChanges(central, changes).central; return { live: central, eff }; };
  const top = central.categories.filter((c) => !c.archived && !c.parent_id);
  return { v, central, ctx, top };
}

test('no twin: a new category, a rename and a bring back never make two of one name in one place', () => {
  const { central, ctx, top } = setup();
  const a = top[0];
  assert.equal(categoryTwin(central, `  ${a.label.toUpperCase()} `, null).id, a.id, 'spaces and capitals do not make it new');
  const r = newCategoryChange(ctx(), { id: 'c0000000-0000-4000-8000-000000000001', label: a.label.toLowerCase(), route_like_id: a.id });
  assert.match(r.words, new RegExp(`There is already a category called ${a.label}\\. Use that one, or pick another name\\.`));
  assert.ok(newCategoryChange(ctx(), { id: 'c0000000-0000-4000-8000-000000000001', label: 'Brand new', route_like_id: a.id }).change);
  // A removed one of that name: it says to bring it back.
  const gone = categoryRemoveChange(ctx(), top.find((c) => !productsInCategory(central, c.id).length && !central.categories.some((k) => k.parent_id === c.id))?.id || 'x');
  if (gone.change) {
    const label = central.categories.find((c) => c.id === gone.change.entity_id).label;
    assert.match(newCategoryChange(ctx([gone.change]), { id: 'c0000000-0000-4000-8000-000000000002', label, route_like_id: a.id }).words, /removed: bring it back on the Categories tab/);
  }
  // A rename to a name in use is refused (5.12.110, kept).
  assert.match(categoryRenameChange(ctx(), top[1].id, a.label).words, /already a category called/);
});

test('remove: refused while it has products (Peter\'s words), or sub categories; an empty one comes off and can come back', () => {
  const { central, ctx, top } = setup();
  const full = top.find((c) => productsInCategory(central, c.id).length);
  const n = productsInCategory(central, full.id).length;
  assert.equal(categoryRemoveChange(ctx(), full.id).words, `You still have products in this category. Move them before deleting. (${full.label} has ${n} product${n === 1 ? '' : 's'}.)`);
  // Empty it by merging into another, then it is removed in the same set.
  const into = top.find((c) => c.id !== full.id);
  const m = categoryMergeChanges(ctx(), full.id, into.id);
  assert.equal(m.words, '');
  assert.equal(m.moved, n);
  const eff = applyChanges(central, m.changes).central;
  assert.equal(productsInCategory(eff, full.id).length, 0, 'every product moved');
  assert.equal(productsInCategory(eff, into.id).length, productsInCategory(central, into.id).length + n);
  assert.equal(eff.categories.find((c) => c.id === full.id).archived, true, 'and the emptied one is removed');
  assert.ok(m.changes.filter((c) => c.target === 'product').every((c) => c.after.category_id === into.id || Array.isArray(c.after.extra_category_ids)));
  // Its row shows under Removed; Bring back is refused while a live one has its name.
  const rows = categoryRows(eff);
  assert.equal(rows.find((r) => r.category.id === full.id).archived, true);
  assert.equal(rows.find((r) => r.category.id === into.id).products, productsInCategory(eff, into.id).length);
  const back = categoryBringBackChange({ live: central, eff }, full.id);
  assert.ok(back.change && back.change.after.archived === false);
  assert.equal(categoryMergeChanges(ctx(), full.id, full.id).words, 'Pick a different category to merge into.');
  // A category with a sub category under it: refused, both ways.
  const parent = central.categories.find((c) => !c.archived && central.categories.some((k) => k.parent_id === c.id && !k.archived));
  if (parent) {
    assert.match(categoryMergeChanges(ctx(), parent.id, top.find((c) => c.id !== parent.id).id).words, /has sub categories/);
    if (!productsInCategory(central, parent.id).length) assert.match(categoryRemoveChange(ctx(), parent.id).words, /still has sub categories/);
  }
});

test('"Also in" follows a merge: it points at the other category, never twice, never the product\'s own', () => {
  const { central, ctx, top } = setup();
  const [x, y, z] = top;
  const p = central.products.find((q) => !q.archived && !q.parent_product_id && q.category_id === z.id);
  p.extra_category_ids = [x.id, y.id];
  const m = categoryMergeChanges(ctx(), x.id, y.id);
  const ch = m.changes.find((c) => c.target === 'product' && c.entity_id === p.id);
  assert.deepEqual(ch.after.extra_category_ids, [y.id], 'x becomes y, and y is not listed twice');
  const own = central.products.find((q) => !q.archived && !q.parent_product_id && q.category_id === x.id);
  if (own) {
    own.extra_category_ids = [y.id];
    const m2 = categoryMergeChanges(ctx(), x.id, y.id);
    const c2 = m2.changes.filter((c) => c.entity_id === own.id);
    const eff = applyChanges(central, c2).central.products.find((q) => q.id === own.id);
    assert.equal(eff.category_id, y.id);
    assert.ok(!(eff.extra_category_ids || []).includes(y.id), 'never Also in its own category');
  }
});

test('publish: a removed category comes off the menu and an empty site copy is deleted, so it is gone from every list', () => {
  const { v, central, ctx, top } = setup();
  const full = top.find((c) => productsInCategory(central, c.id).length);
  const into = top.find((c) => c.id !== full.id);
  const m = categoryMergeChanges(ctx(), full.id, into.id);
  const after = applyChanges(central, m.changes).central;
  for (const loc of [A, B]) {
    const vid = central.catSites.find((cs) => cs.category_id === full.id && cs.location_id === loc)?.venue_category_id;
    if (!vid) continue;
    const plan = planSite({ central: after, touched: touchedFromChanges(m.changes), locationId: loc, orgId: ORG, venue: v[loc] });
    assert.equal(plan.problems.filter((x) => x.level === 'block').length, 0, JSON.stringify(plan.problems));
    const managed = new Set(central.productSites.filter((ps) => ps.location_id === loc).map((ps) => ps.venue_item_id));
    assert.ok(plan.applied.items.filter((i) => managed.has(i.id)).every((i) => i.cat !== vid), 'every product of the Multi site menu moved out');
    const siteOwn = plan.applied.items.filter((i) => !managed.has(i.id) && (i.cat === vid || (i.cats || []).includes(vid)));
    // Site A: empty, so its copy is deleted. Site B: it still holds "Old special", a removed product
    // of its own, so its copy stays (it only comes off the menu).
    assert.deepEqual(plan.spareCategories, siteOwn.length ? [] : [vid], JSON.stringify(siteOwn.map((i) => i.name)));
  }
  // A site copy that still has something of the site's own in it is left alone.
  const vidA = central.catSites.find((cs) => cs.category_id === full.id && cs.location_id === A).venue_category_id;
  v[A].items.push({ id: 'own-a', location_id: A, name: 'Own', type: 'simple', cat: vidA, pricing: { base: 1 }, archived: true });
  assert.deepEqual(planSite({ central: after, touched: touchedFromChanges(m.changes), locationId: A, orgId: ORG, venue: v[A] }).spareCategories, [], 'even a removed product of its own keeps it');
  // A publish with nothing removed names nothing.
  assert.deepEqual(planSite({ central, touched: touchedFromChanges(touchEverything(central)), locationId: B, orgId: ORG, venue: v[B] }).spareCategories, []);
  const fn = read('../../../supabase/functions/msm-publish/index.ts');
  assert.match(fn, /await removeSpareCategories\(loc, plan\.spareCategories\);/);
  assert.match(fn, /db\.from\('menu_items'\)\.select\('cat'\)\.eq\('location_id', loc\)\.in\('cat', list\)/, 'checked again against the database before it deletes');
});

test('sync: a second site category of the same name is combined into the one the Multi site menu has, never a twin', () => {
  const { v, central, top } = setup();
  const known = top.find((c) => central.catSites.some((cs) => cs.category_id === c.id && cs.location_id === A));
  const twinId = 'cat-a-twin';
  v[A].categories.push({ id: twinId, location_id: A, menu_id: v[A].menus[0].id, parent_id: null, label: ` ${known.label} `, sort_order: 90 });
  v[A].items.push({ id: 'own-twin-item', location_id: A, name: 'Garlic knots', menu_name: 'Garlic knots', type: 'simple', cat: twinId, pricing: { base: 4 }, archived: false });
  const raw = { ...v[A], locationId: A };
  const r = bringInChanges(central, A, raw, 'own-twin-item', { idGen: idGen('b'), siteName: 'Site A' });
  assert.ok(r.ok, JSON.stringify(r.problems));
  assert.ok(!r.changes.some((c) => c.target === 'category' && c.op === 'create'), 'no second category is made');
  assert.equal(r.changes.find((c) => c.target === 'product' && c.op === 'create').after.category_id, known.id);
  assert.ok(r.words.some((w) => /two categories called/.test(w) && /combined/.test(w)), JSON.stringify(r.words));
});

test('at a site: no twin on add; delete is refused with products, sub categories, or when the Multi site menu manages it', async () => {
  const cats = [
    { id: 'c1', label: 'Pizza', parentId: null }, { id: 'c2', label: 'Sides', parentId: null }, { id: 'c3', label: 'Dips', parentId: 'c2' }, { id: 'c4', label: 'Empty', parentId: null },
    { id: 'c5', label: 'Old', parentId: null, archived: true },
  ];
  const items = [
    { id: 'i1', name: 'Cheese', cat: 'c1' }, { id: 'i2', name: 'Gone', cat: 'c4', archived: true }, { id: 'i3', name: 'Ranch', type: 'subitem', soldAlone: false, cat: 'c4' },
    { id: 'i4', name: 'Knots', cat: 'c2', cats: ['c4'] },
  ];
  assert.match(siteCategoryAddWords(cats, ' pizza ', null), /There is already a category called Pizza/);
  assert.equal(siteCategoryAddWords(cats, 'Pizza', 'c2'), '', 'another place is fine');
  assert.equal(siteCategoryAddWords(cats, 'old', null), '', 'a removed one does not count');
  resetMsmManagedForTest();
  assert.equal(siteCategoryDeleteWords('c1', cats, items), 'You still have products in this category. Move them before deleting. (1 product.)');
  assert.match(siteCategoryDeleteWords('c2', cats, items), /You still have products/);
  assert.equal(siteCategoryProducts(items, 'c4').map((i) => i.id).join(), 'i4', 'an Also in product counts; a removed one and an option only sub item do not');
  items.find((i) => i.id === 'i4').cats = [];
  items.find((i) => i.id === 'i4').cat = 'c1';
  assert.match(siteCategoryDeleteWords('c2', cats, items), /has sub categories \(Dips\)/, 'deleting it would take its sub categories with it');
  assert.equal(siteCategoryDeleteWords('c4', cats, items), '', 'empty: it can go');
  setMsmManaged('loc', null, null, true, new Map(), new Set(['c4']));
  assert.match(siteCategoryDeleteWords('c4', cats, items), /The Multi site menu manages this category, so it cannot be deleted here\. Remove it in the Multi site menu \(Categories tab\)\./);
  assert.equal(msmCategoryDeleteWords('c1'), '');
  // The list arrives with the menus (one read); a database without 20261219a sends none.
  const places = new Map([['m1', { role: 'main', name: 'POS' }]]);
  places.categories = new Set(['c9']);
  await loadMsmManaged({ managedItems: async () => new Map(), managedGroups: async () => new Map(), managedAt: async () => ({ ok: true, on: true }), managedPlaces: async () => places }, 'loc2');
  assert.match(msmCategoryDeleteWords('c9'), /manages this category/);
  assert.equal(msmCategoryDeleteWords('c4'), '');
  resetMsmManagedForTest();
  // Every button goes through the one rule, and the store refuses too.
  assert.match(read('../../store/index.js'), /removeCategory: id => \{[\s\S]{0,400}const why = siteCategoryDeleteWords\(id, useStore\.getState\(\)\.menuCategories, useStore\.getState\(\)\.menuItems\);/);
  const mm = read('../../backoffice/sections/MenuManager.jsx');
  assert.equal((mm.match(/data-testid="category-managed-lock"/g) || []).length, 2);
  assert.equal((mm.match(/siteCategoryDeleteWords\(/g) || []).length, 3);
  assert.match(mm, /const _twin = siteCategoryAddWords\(menuCategories, catForm\.label, catForm\.parentId \|\| null\);/);
  const mv = read('../../backoffice/sections/MenuVisualizer.jsx');
  assert.match(mv, /siteCategoryAddWords\(useStore\.getState\(\)\.menuCategories, addingCatName, null\)/);
  assert.match(mv, /siteCategoryDeleteWords\(cat\.id,s\.menuCategories,s\.menuItems\)/);
  assert.match(read('../../backoffice/components/MenuImportModal.jsx'), /if \(sameName\) \{ catIdMap\[c\.id\] = sameName\.id; continue; \}/);
  // The tab.
  assert.match(read('../../backoffice/sections/msm/msmTabs.js'), /\{ id: 'categories', label: 'Categories', render: \(s\) => h\(MsmCategories, s\) \}/);
  const tab = read('../../backoffice/sections/msm/MsmCategories.jsx');
  for (const id of ['msm-category-tab-rename', 'msm-category-tab-merge', 'msm-category-tab-remove', 'msm-category-bring-back', 'msm-category-twins']) assert.ok(tab.includes(`data-testid="${id}"`), id);
});

test('5.12.320: the product sheet says why beside the button, and offers the category that is already there', () => {
  const sheet = readFileSync(new URL('../../backoffice/sections/msm/MsmProductSheet.jsx', import.meta.url), 'utf8');
  const footer = sheet.slice(sheet.indexOf('footer={editable ?'), sheet.indexOf('You can look but not change the Multi site menu.'));
  assert.match(footer, /\{whyHere && <div[^>]*><Notice tone="bad">\{plan\.words\}<\/Notice><\/div>\}/);
  assert.match(footer, /whyHere \? 'Cannot be added yet' : 'No changes yet'/);
  assert.match(sheet, /categoryTwin\(eff, newCat\.label, newCat\.parent_id \|\| null\)/);
  assert.match(sheet, /set\('category_id', catTwin\.id\); setNewCat\(null\);/);
});
