// Multi site menu: THE PLANNER (supabase/functions/_shared/msmPlan.js). What a publish writes at a
// venue, proved on a company shaped like the live estate (msmFixture.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSite, touchedFromChanges, centresFor, mapTaxRate, countsWords, lineWords } from '../../../supabase/functions/_shared/msmPlan.js';
import { checkSite } from '../../../supabase/functions/_shared/msmHealth.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import { proposeImport, buildCentral } from '../../../supabase/functions/_shared/msmImport.js';
import { planAddSite } from '../../../supabase/functions/_shared/msmSites.js';
import { A, B, C, sfx, ORG, importSites, idGen, venues } from './msmFixture.js';

function setup() {
  const v = venues();
  const sites = importSites(v);
  const { central } = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false };
  const P = (name) => central.products.find((p) => p.name === name);
  const K = (label) => central.categories.find((c) => c.label === label);
  return { v, central, P, K };
}
const plan = (central, changes, loc, venue) => {
  const after = applyChanges(central, changes).central;
  return planSite({ central: after, touched: touchedFromChanges(changes), locationId: loc, orgId: ORG, venue });
};

test('only the touched field is written, and only where it differs', () => {
  const { v, central, P } = setup();
  const p = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: 'Rich' } }], A, v[A]);
  assert.deepEqual(p.writes.items.update, [{ id: 'm-mocha', set: { description: 'Rich' } }]);
  assert.equal(p.writes.items.insert.length, 0);
  const again = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: '' } }], A, v[A]);
  assert.equal(again.empty, true, 'the venue already holds it: nothing to write');
});

test('a default price moves every site that follows it, never a site with its own price', () => {
  const { v, central, P } = setup();
  const ch = [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { default_price: 2.3 } }];
  const a = plan(central, ch, A, v[A]);
  const c = plan(central, ch, C, v[C]);
  assert.deepEqual(a.writes.items.update, [{ id: 'm-cola', set: {}, pricing: { base: 2.3 } }]);
  assert.equal(c.empty, true, 'site C has its own 2.40');
});

test('17 Oct recheck: a product with sizes never gets a Standard price written (its sizes carry the price, as in Menu Manager)', () => {
  const { v, central, P } = setup();
  const ch = [{ target: 'product', entity_id: P('Latte').id, op: 'update', after: { default_price: 3.3 } }];
  assert.equal(plan(central, ch, B, v[B]).empty, true);
  const own = [{ target: 'product_site', entity_id: P('Latte').id, location_id: B, op: 'update', after: { price: 3.4 } }];
  assert.equal(plan(central, own, B, v[B]).empty, true);
});

test('pricing is a patch of base and channel keys: the venue\'s menu tier prices are never touched', () => {
  const { v, central, P } = setup();
  v[A].items.find((i) => i.id === 'm-cola').pricing = { base: 2.2, menus: { 'menu-a': { base: 1.9 } } };
  const p = plan(central, [{ target: 'product_site', entity_id: P('Cola').id, location_id: A, op: 'update', after: { price: 3.1 } }], A, v[A]);
  const u = p.writes.items.update[0];
  assert.deepEqual(u.pricing, { base: 3.1 });
  assert.deepEqual(p.applied.items.find((i) => i.id === 'm-cola').pricing.menus, { 'menu-a': { base: 1.9 } });
});

test('ids never change: an update targets the venue\'s own id; venue products not in the group are left alone', () => {
  const { v, central, P } = setup();
  const p = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { name: 'Cola Zero' } }], C, v[C]);
  assert.deepEqual(p.writes.items.update.map((u) => u.id), [`m-cola_${sfx(C)}`]);
  assert.ok(!p.lines.some((l) => l.id === 'l-pie-c' || l.id === 'l-cookie-a'));
});

test('a kept venue value is never written at that site; "Use the group\'s" clears it and writes it', () => {
  const { v, central, P } = setup();
  const mocha = P('Mocha');
  const change = [{ target: 'product', entity_id: mocha.id, op: 'update', after: { name: 'Mocha', category_id: central.categories.find((c) => c.label === 'Cold drinks').id } }];
  const c1 = plan(central, change, C, v[C]);
  assert.ok(!c1.lines.some((l) => l.column === 'cat'), 'site C keeps its own category');
  const a1 = plan(central, change, A, v[A]);
  assert.ok(a1.lines.some((l) => l.column === 'cat' && l.after === 'cat-cold'), 'site A follows the group');
  const clear = [{ target: 'product_site', entity_id: mocha.id, location_id: C, op: 'update', after: { kept: {} }, before: { kept: { cat: 'cat-c-own' } } }];
  const c2 = plan(central, clear, C, v[C]);
  assert.deepEqual(c2.writes.items.update, [{ id: `m-mocha_${sfx(C)}`, set: { cat: `cat-hot_${sfx(C)}` } }]);
});

test('turning a product off is never a delete: archived = true', () => {
  const { v, central, P } = setup();
  const p = plan(central, [{ target: 'product_site', entity_id: P('Cola').id, location_id: B, op: 'update', after: { active: false } }], B, v[B]);
  assert.deepEqual(p.writes.items.update, [{ id: `m-cola_${sfx(B)}`, set: { archived: true } }]);
  const r = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'remove', after: {} }], A, v[A]);
  assert.deepEqual(r.writes.items.update, [{ id: 'm-cola', set: { archived: true } }]);
});

test('a new product in a new category: ids in the suffix scheme, parents first, menu link, routing by "Send like"', () => {
  const { v, central, K } = setup();
  const catId = 'e0000000-0000-4000-8000-0000000000c1';
  const pid = 'e0000000-0000-4000-8000-0000000000p1'.replace('p', '0');
  const ch = [
    { target: 'category', entity_id: catId, op: 'create', after: { label: 'Christmas', sort_order: 5, route_like_id: K('Hot drinks').id } },
    { target: 'product', entity_id: pid, op: 'create', after: { name: 'Gingerbread latte', category_id: catId, default_price: 3.95, tax_rate_name: 'VAT', tax_rate_percent: 20, type: 'simple', sold_alone: true } },
    { target: 'product_site', entity_id: pid, location_id: A, op: 'create', after: { venue_item_id: `msm-e00000000000_${sfx(A)}`, active: true } },
    { target: 'product_site', entity_id: pid, location_id: B, op: 'create', after: { venue_item_id: `msm-e00000000000_${sfx(B)}`, active: true } },
  ];
  const a = plan(central, ch, A, v[A]);
  const newCat = `msmc-${catId.replace(/-/g, '').slice(0, 12)}_${sfx(A)}`;
  assert.deepEqual(a.writes.categories.insert.map((c) => c.id), [newCat]);
  assert.equal(a.writes.categories.insert[0].menu_id, 'menu-a');
  assert.deepEqual(a.writes.links.insert, [{ menu_id: 'menu-a', category_id: newCat, sort_order: 5 }]);
  const ins = a.writes.items.insert[0];
  assert.equal(ins.id, `msm-e00000000000_${sfx(A)}`);
  assert.equal(ins.cat, newCat);
  assert.equal(ins.tax_rate_id, 'tr-a');
  assert.equal(ins.scope, 'local');
  assert.equal(ins.org_id, ORG);
  assert.deepEqual(a.writes.routing, [{ centre_id: 'pc-k', category_id: newCat }], 'goes wherever Hot drinks goes');
  assert.deepEqual(a.writes.maps.categories, [{ category_id: catId, venue_category_id: newCat }]);
  assert.ok(checkSite(a).ok);
  const b = plan(central, ch, B, v[B]);
  assert.equal(b.writes.items.insert[0].tax_rate_id, 'tr-b', 'site B: mapped by percent (Standard Rate 20%)');
});

test('REVIEW BLOCKER 1: a new top level category nobody prints is blocking', () => {
  const { v, central } = setup();
  const catId = 'e0000000-0000-4000-8000-0000000000c2';
  const pid = 'e0000000-0000-4000-8000-0000000000a2';
  const ch = [
    { target: 'category', entity_id: catId, op: 'create', after: { label: 'Brunch' } },
    { target: 'product', entity_id: pid, op: 'create', after: { name: 'Eggs', category_id: catId, default_price: 6, tax_rate_name: 'VAT', tax_rate_percent: 20 } },
    { target: 'product_site', entity_id: pid, location_id: A, op: 'create', after: { venue_item_id: `msm-e00000000000_${sfx(A)}`, active: true } },
  ];
  const a = plan(central, ch, A, v[A]);
  const h = checkSite(a);
  assert.equal(h.ok, false);
  assert.match(h.blocking[0].words, /would print nowhere\. In Review and publish, pick which category it prints like/, "the words say the fix, offered on the same line in Review and publish");
  assert.equal(a.writes.routing.length, 0);
});

test('a new sub category inherits its parent\'s printer (the chain routes)', () => {
  const { v, central, K } = setup();
  const catId = 'e0000000-0000-4000-8000-0000000000c3';
  const pid = 'e0000000-0000-4000-8000-0000000000a3';
  const ch = [
    { target: 'category', entity_id: catId, op: 'create', after: { label: 'Seasonal', parent_id: K('Hot drinks').id } },
    { target: 'product', entity_id: pid, op: 'create', after: { name: 'Pumpkin latte', category_id: catId, default_price: 4, tax_rate_name: 'VAT', tax_rate_percent: 20 } },
    { target: 'product_site', entity_id: pid, location_id: A, op: 'create', after: { venue_item_id: `msm-e00000000000_${sfx(A)}`, active: true } },
  ];
  const a = plan(central, ch, A, v[A]);
  assert.equal(a.writes.categories.insert[0].parent_id, 'cat-hot');
  assert.ok(checkSite(a).ok);
  assert.equal(a.writes.routing.length, 0, 'no routing written: it inherits');
});

test('tax: by name and rate, then the only rate at that percent, else blocking and never a foreign id', () => {
  assert.equal(mapTaxRate({ tax_rate_name: 'VAT', tax_rate_percent: 20 }, [{ id: 'x', name: 'VAT', rate: 20 }, { id: 'y', name: 'Zero', rate: 0 }]).id, 'x');
  assert.equal(mapTaxRate({ tax_rate_name: 'VAT', tax_rate_percent: 20 }, [{ id: 'z', name: 'Standard', rate: 20 }]).id, 'z');
  assert.equal(mapTaxRate({ tax_rate_name: 'VAT', tax_rate_percent: 20 }, [{ id: 'p', name: 'A', rate: 20 }, { id: 'q', name: 'B', rate: 20 }]).ok, false);
  const { v, central, P } = setup();
  v[C].taxRates = [];
  const p = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: 'VAT', tax_rate_percent: 20 } }], C, v[C]);
  assert.ok(!p.lines.some((l) => l.column === 'tax_rate_id'));
  assert.match(checkSite(p).blocking[0].words, /no 20% VAT rate/);
});

test('removing a category takes it off the venue menu, never deletes it; blocked while it holds products', () => {
  const { v, central, K, P } = setup();
  const cold = K('Cold drinks');
  const p = plan(central, [{ target: 'category', entity_id: cold.id, op: 'remove', after: {} }], A, v[A]);
  assert.deepEqual(p.writes.categories.update, [{ id: 'cat-cold', set: { menu_id: null } }]);
  assert.deepEqual(p.writes.links.delete, [{ menu_id: 'menu-a', category_id: 'cat-cold' }]);
  assert.equal(p.applied.categories.some((c) => c.id === 'cat-cold'), true, 'the row is still there');
  assert.equal(checkSite(p).blocking[0].code, 'category_removed_with_products');
  const moved = [
    { target: 'product', entity_id: P('Cola').id, op: 'update', after: { category_id: K('Hot drinks').id } },
    { target: 'product', entity_id: P('Cookie').id, op: 'update', after: { category_id: K('Hot drinks').id } },
    { target: 'category', entity_id: cold.id, op: 'remove', after: {} },
  ];
  assert.ok(checkSite(plan(central, moved, A, v[A])).ok);
});

test('bringing a removed category back (or undoing its removal) puts it back on the venue menu with its link', () => {
  const { v, central, K } = setup();
  const cold = K('Cold drinks');
  const removed = [{ target: 'category', entity_id: cold.id, op: 'remove', after: {} }];
  const off = plan(central, removed, A, v[A]);
  const venueOff = { ...v[A], categories: off.applied.categories, links: off.applied.links };
  const centralOff = applyChanges(central, removed).central;
  assert.equal(centralOff.categories.find((c) => c.id === cold.id).archived, true);
  const back = plan(centralOff, [{ target: 'category', entity_id: cold.id, op: 'update', after: { archived: false } }], A, venueOff);
  assert.deepEqual(back.writes.categories.update, [{ id: 'cat-cold', set: { menu_id: 'menu-a' } }]);
  assert.equal(back.writes.links.insert.length, 1);
  assert.equal(back.writes.links.insert[0].menu_id, 'menu-a');
  assert.equal(back.writes.links.insert[0].category_id, 'cat-cold');
  assert.ok(back.applied.links.some((l) => l.menu_id === 'menu-a' && l.category_id === 'cat-cold'));
  // Already on the menu: nothing to write.
  const still = plan(central, [{ target: 'category', entity_id: cold.id, op: 'update', after: { archived: false } }], A, v[A]);
  assert.equal(still.empty, true);
});

test('a category a venue emptied by hand is never refilled: a change elsewhere writes nothing there', () => {
  const { v, central, P } = setup();
  const p = plan(central, [{ target: 'product', entity_id: P('Tea').id, op: 'update', after: { default_price: 2.1 } }], B, v[B]);
  assert.ok(!p.lines.some((l) => l.column === 'cat'), 'site B kept "no category" for Tea');
  assert.deepEqual(p.writes.items.update, [{ id: `m-tea_${sfx(B)}`, set: {}, pricing: { base: 2.1 } }]);
});

test('ROUND 2: a sub item\'s price or name change NEVER changes an option (the round 1 follow rule is gone)', () => {
  const { v, central, P } = setup();
  const p = plan(central, [{ target: 'product', entity_id: P('Oat milk').id, op: 'update', after: { default_price: 0.5, name: 'Oat', menu_name: 'Oat' } }], A, v[A]);
  assert.equal(p.writes.options, undefined, 'there is no follow list any more');
  assert.equal(p.writes.groups.update.length, 0);
  const g = p.applied.groups.find((x) => x.id === 'mgd-milk');
  assert.deepEqual(g.options[0], { id: 'opt-oat', name: 'Oat milk', price: 0.4, itemId: 'm-oat' }, 'the option keeps its own price and name');
  assert.deepEqual(p.writes.items.update, [{ id: 'm-oat', set: { name: 'Oat', menu_name: 'Oat' }, pricing: { base: 0.5 } }]);
});

test('5.12.30: option groups put on a simple product make its venue row modifiable in the same write (the till skips options on simple)', () => {
  const { v, central, P } = setup();
  const mocha = P('Mocha');
  assert.equal(mocha.type || 'simple', 'simple', 'the fixture Mocha starts as a plain product');
  const milk = central.groups.find((g) => g.name === 'Milk') || central.groups[0];
  const p = plan(central, [{ target: 'product', entity_id: mocha.id, op: 'update', after: { modifier_groups: [{ groupId: milk.id }] } }], A, v[A]);
  const up = p.writes.items.update.find((u) => u.id === 'm-mocha');
  assert.ok(up, 'Mocha is written at site A');
  assert.equal(up.set.type, 'modifiable', 'never left simple with groups on it');
  assert.equal(up.set.assigned_modifier_groups.length, 1);
  // Every group taken off again: the row goes back to the kind head office holds (an options screen
  // with nothing on it is worse than none).
  const after = applyChanges(central, [{ target: 'product', entity_id: mocha.id, op: 'update', after: { modifier_groups: [{ groupId: milk.id }] } }]).central;
  const venueAfter = { ...v[A], items: v[A].items.map((i) => (i.id === 'm-mocha' ? { ...i, type: 'modifiable', assigned_modifier_groups: [{ groupId: 'mgd-milk' }] } : i)) };
  const off = planSite({ central: applyChanges(after, [{ target: 'product', entity_id: mocha.id, op: 'update', after: { modifier_groups: [] } }]).central,
    touched: touchedFromChanges([{ target: 'product', entity_id: mocha.id, op: 'update', after: { modifier_groups: [] } }]), locationId: A, orgId: ORG, venue: venueAfter });
  const down = off.writes.items.update.find((u) => u.id === 'm-mocha');
  assert.ok(down, 'Mocha is written at site A');
  assert.equal(down.set.type, 'simple', 'back to what head office holds once no group is on it');
});

test('a size whose parent is not at the site is blocking', () => {
  const { v, central, P } = setup();
  const lg = P('Large latte');
  const latte = P('Latte');
  central.productSites = central.productSites.filter((s) => !(s.product_id === latte.id && s.location_id === C));
  const ch = [{ target: 'product_site', entity_id: lg.id, location_id: C, op: 'create', after: { venue_item_id: `m-latte-l_${sfx(C)}`, active: true } }];
  const p = plan(central, ch, C, v[C]);
  assert.equal(checkSite(p).blocking.some((b) => b.code === 'size_parent_missing'), true);
});

test('ADD A SITE: venue menu, categories parents first, modifier groups remapped to the new sub items, products, links', () => {
  const { central } = setup();
  const D = 'dddddddd-0000-4000-8000-0000000d0004';
  const blank = { locationId: D, menus: [], categories: [], items: [], links: [], groups: [], taxRates: [{ id: 'tr-d', name: 'VAT', rate: 20, active: true }], printRouting: { centres: [{ id: 'pc-d' }], routing: {} } };
  const add = planAddSite(central, { locationId: D, prices: 'copy', copyFrom: B });
  assert.match(add.words, /will go on sale at the new site/);
  // the grid's "Send like" for the new site's top categories
  const ch = [...add.changes];
  for (const c of central.categories) ch.push({ target: 'category', entity_id: c.id, op: 'update', after: { route_like_id: c.id } });
  const after = applyChanges(central, ch).central;
  const p = planSite({ central: after, touched: touchedFromChanges(ch), locationId: D, orgId: ORG, venue: blank });
  assert.equal(p.writes.menus.insert.length, 1);
  assert.equal(p.writes.maps.menu_site.venue_menu_id, p.writes.menus.insert[0].id);
  assert.ok(p.writes.items.insert.length >= 5);
  const g = p.writes.groups.insert[0];
  const oat = p.writes.items.insert.find((i) => i.name === 'Oat milk');
  assert.equal(g.options[0].itemId, oat.id, 'the option points at the NEW site\'s sub item');
  const latte = p.writes.items.insert.find((i) => i.name === 'Latte');
  assert.deepEqual(latte.assigned_modifier_groups, [{ groupId: g.id }]);
  assert.equal(latte.pricing.base, 3.2, 'copied from site B (its price follows the default there)');
  const large = p.writes.items.insert.find((i) => i.name === 'Large latte');
  assert.equal(large.parent_id, latte.id);
  assert.equal(large.pricing.base, 3.7, 'site B\'s own price copied as an override');
  assert.ok(p.writes.links.insert.length >= 2);
  // A brand new site (this publish makes its menu) sells nothing yet, so a category no printer
  // takes there is a warning: its printers are set up at the site before it opens. (Blocking here
  // made Add a site impossible: "Send like" points at the new site's own new categories, which no
  // printer takes either.) At a trading site it still blocks (the next test file pins that).
  const h = checkSite(p);
  assert.equal(h.ok, true, h.blocking.map((b) => b.words).join(' | '));
  assert.ok(h.warnings.some((w) => w.code === 'new_category_unrouted_new_site'));
});

test('routing rule: nearest ticked category wins, Not here below it is respected', () => {
  const row = { centres: [{ id: 'k' }, { id: 'b' }], routing: { k: { assignedCategories: ['top'] }, b: { assignedCategories: ['top'], excludedCategories: ['mid'] } } };
  const parentOf = new Map([['leaf', 'mid'], ['mid', 'top'], ['top', null]]);
  assert.deepEqual(centresFor('leaf', row, parentOf), ['k']);
  assert.deepEqual(centresFor('nowhere', row, parentOf), []);
});

test('the words: counts and one line', () => {
  assert.equal(countsWords({ prices: 12, newProducts: 3 }), '12 prices, 3 new products');
  assert.equal(lineWords({ table: 'items', id: 'x', column: 'pricing.base', before: 2.8, after: 2.95, productId: 'p' }, { p: 'Latte' }), 'Latte: 2.80 to 2.95');
});

test('two central ids sharing their first 12 characters never collide at a venue: the long id is used', () => {
  const { v, central, K } = setup();
  const c1 = 'e0000000-0000-4000-8000-0000000000c1', c2 = 'e0000000-0000-4000-8000-0000000000c2';
  const p1 = 'e0000000-0000-4000-8000-0000000000a1', p2 = 'e0000000-0000-4000-8000-0000000000a2';
  const ch = [
    { target: 'category', entity_id: c1, op: 'create', after: { label: 'One', route_like_id: K('Hot drinks').id } },
    { target: 'category', entity_id: c2, op: 'create', after: { label: 'Two', route_like_id: K('Hot drinks').id } },
    { target: 'product', entity_id: p1, op: 'create', after: { name: 'P1', category_id: c1, default_price: 1, tax_rate_name: 'VAT', tax_rate_percent: 20 } },
    { target: 'product', entity_id: p2, op: 'create', after: { name: 'P2', category_id: c2, default_price: 1, tax_rate_name: 'VAT', tax_rate_percent: 20 } },
    { target: 'product_site', entity_id: p1, location_id: A, op: 'create', after: { venue_item_id: 'new-p1_x', active: true } },
    { target: 'product_site', entity_id: p2, location_id: A, op: 'create', after: { venue_item_id: 'new-p2_x', active: true } },
  ];
  const a = plan(central, ch, A, v[A]);
  const ids = a.writes.categories.insert.map((c) => c.id);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.includes(`msmc-e00000000000_${sfx(A)}`));
  assert.ok(ids.includes(`msmc-${c2.replace(/-/g, '')}_${sfx(A)}`));
  assert.ok(checkSite(a).ok);
});

// 5.12.31: an option's sub item brought in with its group (lib/msm/msmBringIn.js) is a managed product
// with the site's EXISTING venue item id. The planner, given everything about the group and the sub
// item, writes nothing at that site and never says the sub item is missing; at a site where the
// option is on without the sub item, it inserts the sub item hidden from the menus (as it always
// has for a managed sub item).
test('a sub item brought in with its group: the planner writes nothing at the site, and makes it where the option is on without it', async () => {
  const { groupVenues, groupSites } = await import('./msmGroupFixture.js');
  const { bringInGroupChanges, repairSubItemsChanges, unmanagedSubItems } = await import('./msmBringIn.js');
  const { touchEverything } = await import('../../../supabase/functions/_shared/msmImport.js');
  const v = groupVenues();
  const sites = groupSites(v);
  const { central } = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false, refreshed_at: '2026-10-17' };
  const raw = v[B];
  raw.items.push({ ...raw.items.find((i) => i.id === `m-oat_${sfx(B)}`), id: 'own-haz-sub', name: 'Hazelnut shot', menu_name: 'Hazelnut shot', master_id: null, pricing: { base: 0.3 } });
  raw.groups.push({ id: 'mgd-syrup-b', location_id: B, name: 'Which syrup', min: 1, max: 1, selection_type: 'single', sort_order: 3, options: [{ id: 'opt-b-haz', name: 'Hazelnut', price: 0.3, itemId: 'own-haz-sub' }] });
  const syrup = central.groups.find((g) => g.name === 'Which syrup');
  const r = bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { linkTo: syrup.id, idGen: idGen('h'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  const after = applyChanges(central, r.changes).central;
  const sub = after.products.find((p) => p.name === 'Hazelnut shot');
  assert.ok(sub && sub.type === 'subitem');
  // Everything about the group, its options and the sub item touched: nothing to write at B.
  const all = touchEverything({ products: [sub], productSites: after.productSites.filter((ps) => ps.product_id === sub.id), groups: [syrup], options: after.options.filter((o) => o.group_id === syrup.id), optionSites: after.optionSites.filter((os) => after.options.some((o) => o.id === os.option_id && o.group_id === syrup.id)) });
  const atB = planSite({ central: after, touched: touchedFromChanges(all), locationId: B, orgId: ORG, venue: raw });
  assert.deepEqual(atB.lines, []);
  assert.deepEqual(atB.problems.filter((p) => p.code === 'sub_item_missing'), []);
  assert.deepEqual(unmanagedSubItems(after, B, raw), []);
  // Turn Hazelnut on at A, where the sub item is not: the planner makes the sub item there, hidden,
  // then adds the option pointing at it. Nothing else.
  const haz = after.options.find((o) => o.group_id === syrup.id && o.name === 'Hazelnut');
  const on = [{ target: 'modifier_option_site', entity_id: haz.id, location_id: A, op: 'update', after: { active: true }, before: { active: false } }];
  const atA = planSite({ central: applyChanges(after, on).central, touched: touchedFromChanges(on), locationId: A, orgId: ORG, venue: v[A] });
  assert.deepEqual(atA.writes.items.insert.map((i) => [i.name, i.type, i.visibility.pos]), [['Hazelnut shot', 'subitem', false]]);
  assert.deepEqual(atA.lines.map((l) => l.column), ['(new)', '(option added)']);
  assert.deepEqual(atA.problems.filter((p) => p.level === 'block'), []);
  // The repair finds nothing to do once the sub item is managed.
  assert.match(repairSubItemsChanges(after, B, raw, { siteName: 'Site B' }).problems[0], /Every sub item Site B's options use is in the Multi site menu/);
});

// ── 5.12.102: a group category takes the site's own category of the same name ──
// Peter, Mozz, 25 Nov 2026 ("I just brought in some items from sandy that have categories but it
// hasnt pulled the category in"). A site that already has "Salads" never gets a second one.
function withOwnCategory(v, loc, extra = {}) {
  const raw = v[loc];
  const menuId = raw.menus[0].id;
  const row = { id: 'cat-own-salads', location_id: loc, menu_id: menuId, parent_id: null, label: 'Salads', icon: '🥗', color: '#22c55e', accounting_group: 'Food', sort_order: 7, default_course: 1, image: null, ...extra };
  raw.categories.push(row);
  raw.links.push({ menu_id: menuId, category_id: row.id, sort_order: 7 });
  return row;
}
const saladChanges = (label = 'Salads', sites = [A]) => {
  const catId = 'e1000000-0000-4000-8000-0000000000c1';
  const pid = 'e1000000-0000-4000-8000-000000000001';
  return { catId, pid, ch: [
    { target: 'category', entity_id: catId, op: 'create', after: { label, sort_order: 7, route_like_id: null } },
    { target: 'product', entity_id: pid, op: 'create', after: { name: 'Greek salad', category_id: catId, default_price: 8, tax_rate_name: 'VAT', tax_rate_percent: 20, type: 'simple', sold_alone: true } },
    ...sites.map((loc) => ({ target: 'product_site', entity_id: pid, location_id: loc, op: 'create', after: { venue_item_id: `msm-e10000000000_${sfx(loc)}`, active: true } })),
  ] };
};

test('a group category with none at the site takes the site\'s own of the same name: no second category, only the map', () => {
  const { v, central } = setup();
  withOwnCategory(v, A);
  const { catId, ch } = saladChanges('  salads ');
  const a = plan(central, ch, A, v[A]);
  assert.deepEqual(a.writes.categories.insert, [], 'no second Salads');
  assert.deepEqual(a.writes.links.insert, []);
  assert.deepEqual(a.writes.routing, [], 'its printers are the site\'s own, untouched');
  assert.deepEqual(a.writes.maps.categories, [{ category_id: catId, venue_category_id: 'cat-own-salads' }]);
  assert.equal(a.writes.items.insert[0].cat, 'cat-own-salads', 'the new product goes into the site\'s own category');
  assert.deepEqual(a.adoptedCategories, [{ categoryId: catId, venueCategoryId: 'cat-own-salads', label: 'Salads' }]);
  assert.deepEqual(a.newCategories, []);
  assert.deepEqual(a.problems.filter((p) => p.code === 'new_category_unrouted'), [], 'not new here, so no "prints nowhere" block');
  assert.ok(!a.lines.some((l) => l.table === 'categories'));
});

test('it is NOT taken when the name differs, the parent differs, it is on another menu, or another group category has it', () => {
  const routed = (p) => p.writes.categories.insert.length;
  {
    const { v, central } = setup();
    withOwnCategory(v, A, { label: 'Side salads' });
    assert.equal(routed(plan(central, saladChanges().ch, A, v[A])), 1, 'a different name: a new category, as before');
  }
  {
    const { v, central } = setup();
    withOwnCategory(v, A, { parent_id: 'cat-hot' });
    assert.equal(routed(plan(central, saladChanges().ch, A, v[A])), 1, 'a Salads under Hot drinks is not the top level Salads');
  }
  {
    const { v, central } = setup();
    const row = withOwnCategory(v, A, { menu_id: 'menu-other' });
    v[A].links = v[A].links.filter((l) => l.category_id !== row.id);
    assert.equal(routed(plan(central, saladChanges().ch, A, v[A])), 1, 'on another menu at the site');
  }
  {
    const { v, central } = setup();
    withOwnCategory(v, A);
    central.categories.push({ id: 'e2000000-0000-4000-8000-0000000000c2', label: 'Salads (old)', parent_id: null, sort_order: 9, archived: false });
    central.catSites.push({ category_id: 'e2000000-0000-4000-8000-0000000000c2', location_id: A, venue_category_id: 'cat-own-salads' });
    const p = plan(central, saladChanges().ch, A, v[A]);
    assert.equal(routed(p), 1, 'already another group category\'s: never mapped twice');
    assert.ok(!p.writes.maps.categories.some((m) => m.venue_category_id === 'cat-own-salads'));
  }
});

test('a site with no category of that name still gets a new one, exactly as before', () => {
  const { v, central } = setup();
  withOwnCategory(v, A);
  const { catId, ch } = saladChanges('Salads', [A, B]);
  const b = plan(central, ch, B, v[B]);
  assert.equal(b.writes.categories.insert.length, 1);
  assert.equal(b.writes.categories.insert[0].label, 'Salads');
  assert.deepEqual(b.adoptedCategories, []);
  assert.deepEqual(b.writes.maps.categories.map((m) => m.category_id), [catId]);
  assert.ok(b.problems.some((p) => p.code === 'new_category_unrouted' && p.level === 'block'), 'new at a trading site with no "prints like": still blocked, in words');
});

test('a category already mapped at the site is never looked for again', () => {
  const { v, central, K, P } = setup();
  // A second "Hot drinks" appears at A by hand. The mapped one stays the group's.
  withOwnCategory(v, A, { id: 'cat-hot-two', label: 'Hot drinks' });
  const p = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: 'Rich' } }], A, v[A]);
  assert.deepEqual(p.writes.maps.categories, []);
  assert.deepEqual(p.adoptedCategories, []);
  assert.ok(K('Hot drinks'));
});

// ── 5.12.104: a product's tax by NAME is each site's own tax profile ──────────
// Peter, Mozz, 25 Nov 2026: the Multi site menu knew only old style rates, while every site charged
// through its "Prepared food" profile (8.45% at three sites, 9.45% at two).
function withProfiles(v, loc, names = ['Prepared food', 'Retail', 'Tax exempt']) {
  const raw = v[loc];
  raw.taxProfiles = names.map((name, i) => ({ id: `tp-${sfx(loc)}-${i}`, location_id: loc, name, active: true, generated_from_rate_id: null }));
  raw.taxProfileLines = raw.taxProfiles.map((p, i) => ({ id: `tl-${sfx(loc)}-${i}`, profile_id: p.id, name: p.name, rate: [0.0845, 0.0745, 0][i] ?? 0, mode: 'exclusive', active: true }));
  return raw;
}
const profileId = (v, loc, name) => v[loc].taxProfiles.find((p) => p.name === name).id;

test('a tax name with no percent puts each site\'s OWN profile of that name on the item', () => {
  const { v, central, P } = setup();
  withProfiles(v, A); withProfiles(v, B);
  const ch = [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: 'retail', tax_rate_percent: null } }];
  const a = plan(central, ch, A, v[A]);
  assert.deepEqual(a.writes.items.update, [{ id: 'm-cola', set: { tax_profile_id: profileId(v, A, 'Retail') } }], 'only the profile: the rate under it is left');
  assert.deepEqual(a.problems.filter((p) => p.level === 'block'), []);
  assert.match(lineWords(a.lines[0], { 'm-cola': 'Cola' }), /tax becomes this site's "Retail" profile/);
  const b = plan(central, ch, B, v[B]);
  assert.equal(b.writes.items.update[0].set.tax_profile_id, profileId(v, B, 'Retail'), "site B: its own Retail, never site A's id");
  assert.notEqual(profileId(v, A, 'Retail'), profileId(v, B, 'Retail'));
  // Published once, a second plan of the same change writes nothing.
  v[A].items.find((i) => i.id === 'm-cola').tax_profile_id = profileId(v, A, 'Retail');
  assert.deepEqual(plan(central, ch, A, v[A]).writes.items.update, []);
});

test('a new product at a site is born with the profile; a site with no profile of that name is blocked, in words', () => {
  const { v, central, K } = setup();
  withProfiles(v, A);
  const pid = 'e3000000-0000-4000-8000-000000000001';
  const ch = [
    { target: 'product', entity_id: pid, op: 'create', after: { name: 'T shirt', category_id: K('Hot drinks').id, default_price: 20, tax_rate_name: 'Retail', tax_rate_percent: null, type: 'simple', sold_alone: true } },
    { target: 'product_site', entity_id: pid, location_id: A, op: 'create', after: { venue_item_id: `msm-e30000000000_${sfx(A)}`, active: true } },
    { target: 'product_site', entity_id: pid, location_id: B, op: 'create', after: { venue_item_id: `msm-e30000000000_${sfx(B)}`, active: true } },
  ];
  const a = plan(central, ch, A, v[A]);
  const ins = a.writes.items.insert[0];
  assert.equal(ins.tax_profile_id, profileId(v, A, 'Retail'));
  assert.equal(ins.tax_rate_id, null);
  assert.deepEqual(a.problems.filter((p) => p.level === 'block'), []);
  // Site B has no profiles at all: nothing is guessed.
  const b = plan(central, ch, B, v[B]);
  const block = b.problems.find((p) => p.code === 'no_tax_rate');
  assert.match(block.words, /This site has no tax profile or rate called "Retail" for "T shirt"/);
  assert.equal(block.level, 'block');
});

test('no tax on the product means each site\'s own: nothing is written, and a profile the group put on comes off when the name is taken away', () => {
  const { v, central, P } = setup();
  withProfiles(v, A);
  // A product with no tax, something else touched: tax is not written at all.
  const mocha = central.products.find((p) => p.name === 'Mocha');
  mocha.tax_rate_name = null; mocha.tax_rate_percent = null;
  const quiet = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: 'Rich' } }], A, v[A]);
  assert.ok(!quiet.lines.some((l) => l.column === 'tax_profile_id' || l.column === 'tax_rate_id'));
  // Cola was on Retail at the site; head office sets it back to each site's own.
  v[A].items.find((i) => i.id === 'm-cola').tax_profile_id = profileId(v, A, 'Retail');
  const off = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: null, tax_rate_percent: null } }], A, v[A]);
  const line = off.lines.find((l) => l.column === 'tax_profile_id');
  assert.equal(line.after, null);
  assert.match(lineWords(line, { 'm-cola': 'Cola' }), /follows this site's own tax again/);
});

test('UK groups are untouched: a name WITH a percent is a rate, and a generated copy of a rate is never picked as a profile', () => {
  const { v, central, P } = setup();
  // A profile at A that is the generated copy of its VAT rate, with the same name as the rate.
  v[A].taxProfiles = [{ id: 'tp-mirror', location_id: A, name: 'VAT', active: true, generated_from_rate_id: 'tr-a' }];
  v[A].taxProfileLines = [];
  const withPct = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: 'VAT', tax_rate_percent: 20 } }], A, v[A]);
  assert.ok(!withPct.lines.some((l) => l.column === 'tax_profile_id'));
  const nameOnly = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: 'VAT', tax_rate_percent: null } }], A, v[A]);
  assert.ok(!nameOnly.lines.some((l) => l.column === 'tax_profile_id'), 'the copy is not a profile anybody chose');
});

test('two profiles of one name at a site, or a site that keeps its own tax: nothing is guessed, nothing is written', () => {
  const { v, central, P } = setup();
  withProfiles(v, A, ['Retail', 'retail ']);
  const ch = [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { tax_rate_name: 'Retail', tax_rate_percent: null } }];
  const two = plan(central, ch, A, v[A]);
  assert.ok(two.problems.some((p) => p.code === 'no_tax_rate' && p.level === 'block'));
  assert.ok(!two.lines.some((l) => l.column === 'tax_profile_id'));
  // A site that keeps its own tax for the product is never written.
  const { v: v2, central: c2, P: P2 } = setup();
  withProfiles(v2, A);
  const ps = c2.productSites.find((x) => x.product_id === P2('Cola').id && x.location_id === A);
  ps.kept = { ...(ps.kept || {}), tax_rate_id: 'tr-a' };
  const kept = plan(c2, [{ target: 'product', entity_id: P2('Cola').id, op: 'update', after: { tax_rate_name: 'Retail', tax_rate_percent: null } }], A, v2[A]);
  assert.ok(!kept.lines.some((l) => l.column === 'tax_profile_id'));
});

// 5.12.122 (Peter, 27 Nov 2026, Mozz: "cause I deleted a menu getting an error in the multi site
// menu", App Error "Cannot access 'Me' before initialization"). A site's own menu that the group
// menu writes into was deleted at the site. planSite stops early there, and its finish() reached
// for the other menus helper, which is only set up further down: the whole screen went down.
test('a site whose linked menu was deleted at the site: one blocking line in words, never a throw', () => {
  const { v, central, P } = setup();
  const gone = central.sites.find((s) => s.location_id === A).venue_menu_id;
  assert.ok(gone, 'the fixture links site A to a menu');
  const venue = { ...v[A], menus: [{ id: 'menu-pos-new', name: 'POS', is_active: true, is_default: true, location_id: A }] };
  let p;
  assert.doesNotThrow(() => { p = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: 'Rich' } }], A, venue); });
  assert.deepEqual(p.problems.map((x) => [x.code, x.level]), [['no_venue_menu', 'block']]);
  assert.match(p.problems[0].words, /was deleted at the site/);
  assert.deepEqual(p.menuIds, [], 'no menu of this site is managed while its link is broken');
  assert.equal(p.empty, true, 'nothing is written at that site');
  assert.equal(checkSite(p).ok, false, 'the site is held back, in words, and the other sites still publish');
  // The same early stop with other menus in the Multi site menu (5.12.116), the case that threw.
  const withExtras = { ...central, menu: { ...central.menu, extra_menus: [{ id: 'x-cat', name: 'Catering', sites: {} }] } };
  assert.doesNotThrow(() => plan(withExtras, [], A, venue));
  // A site that still has its menu is untouched by any of this.
  const fine = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { description: 'Rich' } }], B, v[B]);
  assert.ok(fine.menuIds.includes(central.sites.find((s) => s.location_id === B).venue_menu_id));
});
