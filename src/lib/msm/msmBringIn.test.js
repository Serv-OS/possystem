// Multi site menu round 2, design 3.1: bring a site's own products into the Multi site menu
// (src/lib/msm/msmBringIn.js). The rule: bringing in writes NOTHING at the site, proved with the
// real planner with everything brought in touched, and with the draft's own changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeImport, buildCentral, touchEverything } from '../../../supabase/functions/_shared/msmImport.js';
import { planSite, touchedFromChanges } from '../../../supabase/functions/_shared/msmPlan.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import { checkChange } from '../../../supabase/functions/_shared/msmModel.js';
import { A, B, ORG, idGen } from './msmFixture.js';
import { groupVenues, groupSites, S, VAT } from './msmGroupFixture.js';
import { ownProducts, bringInChanges, ownCountWords, ownGroups, bringInGroupChanges, ownGroupCountWords, unmanagedSubItems, repairSubItemsChanges, subItemCountWords, bringInAllChanges, ownCategories, bringInCategoriesChanges } from './msmBringIn.js';

function setup() {
  const v = groupVenues();
  const sites = groupSites(v);
  const built = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  const central = built.central;
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false, refreshed_at: '2026-10-17' };
  return { v, central, P: (n) => central.products.find((p) => p.name === n), G: (n) => central.groups.find((g) => g.name === n) };
}
const writesAt = (central, changes, loc, venue, everything = true) => {
  const after = applyChanges(central, changes).central;
  const touched = touchedFromChanges(everything ? touchEverything(after) : changes);
  return planSite({ central: after, touched, locationId: loc, orgId: ORG, venue }).lines;
};

test('the site\'s own products are listed with what they look like; managed ones, sizes and option only sub items are not', () => {
  const { v, central } = setup();
  const own = ownProducts(central, B, v[B]);
  const ids = own.map((o) => o.id);
  assert.ok(!ids.includes(S('m-latte', B)), 'managed');
  assert.ok(!ids.includes(S('m-latte-l', B)), 'a size comes with its product');
  assert.ok(!ids.includes(S('m-oat', B)), 'an option only sub item is never listed alone');
  assert.match(ownCountWords(2, 'Leeds'), /^Leeds has 2 products of its own, not in the Multi site menu\.$/);
});

test('bring in as a new product: a product on at that site only, and publishing writes NOTHING there', () => {
  const { v, central, G } = setup();
  const raw = v[B];
  raw.groups.push({ id: 'mgd-syrup-b', location_id: B, name: 'Which syrup', min: 1, max: 1, selection_type: 'single', sort_order: 3, options: [
    { id: 'opt-b-van', name: 'Vanilla', price: 0.35 }, { id: 'opt-b-haz', name: 'Hazelnut', price: 0.3 },
  ] });
  raw.items.push({ ...raw.items.find((i) => i.id === S('m-mocha', B)), id: 'own-special', name: 'Spiced latte', menu_name: 'Spiced latte', receipt_name: 'Spiced latte', kitchen_name: 'SPICED', pricing: { base: 3.65, takeaway: 3.5 }, master_id: null, assigned_modifier_groups: [{ groupId: S('mgd-milk', B) }, { groupId: 'mgd-syrup-b' }], allergens: ['milk'] });
  const own = ownProducts(central, B, raw).find((o) => o.id === 'own-special');
  assert.ok(own, 'listed');
  assert.equal(own.match, null, 'nothing like it in the Multi site menu');
  assert.deepEqual(own.groups.sort(), ['Milk', 'Which syrup']);

  const r = bringInChanges(central, B, raw, 'own-special', { idGen: idGen('b'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const prod = r.changes.find((c) => c.target === 'product' && c.op === 'create');
  assert.equal(prod.after.name, 'Spiced latte');
  assert.equal(prod.after.default_price, 3.65);
  assert.equal(prod.after.default_channels.takeaway, 3.5);
  assert.equal(prod.after.modifier_groups.length, 2);
  const ps = r.changes.filter((c) => c.target === 'product_site');
  assert.deepEqual(ps.map((c) => c.location_id), [B], 'on at site B only: no rows elsewhere, nothing written elsewhere');
  assert.equal(ps[0].after.venue_item_id, 'own-special', 'the EXISTING venue item id');
  // Milk is managed at B already: used as it is. Which syrup is linked to the Multi site menu's.
  assert.ok(prod.after.modifier_groups.some((g) => g.groupId === G('Milk').id));
  assert.ok(prod.after.modifier_groups.some((g) => g.groupId === G('Which syrup').id));
  const gs = r.changes.find((c) => c.target === 'modifier_group_site');
  assert.deepEqual([gs.entity_id, gs.after.venue_group_id], [G('Which syrup').id, 'mgd-syrup-b']);
  // Vanilla matched by name (B's own price), Hazelnut new (on at B, off at A), Caramel off at B.
  const os = r.changes.filter((c) => c.target === 'modifier_option_site' && c.location_id === B);
  const van = central.options.find((o) => o.name === 'Vanilla');
  const vanB = os.find((c) => c.entity_id === van.id);
  assert.equal(vanB.after.venue_option_id, 'opt-b-van');
  assert.equal(vanB.after.price, 0.35);
  assert.equal(vanB.after.kept.item_link, false, 'B\'s option has no sub item: kept, never added there');
  const car = central.options.find((o) => o.name === 'Caramel');
  assert.equal(os.find((c) => c.entity_id === car.id).after.active, false);
  const haz = r.changes.find((c) => c.target === 'modifier_option' && c.after.name === 'Hazelnut');
  assert.ok(haz);
  assert.equal(r.changes.find((c) => c.target === 'modifier_option_site' && c.entity_id === haz.entity_id && c.location_id === A).after.active, false);
  // The proof, both ways: everything touched, and the draft's own changes.
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => l.productId === prod.entity_id || l.groupId === G('Which syrup').id), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), [], 'nothing is written at site A either');
  assert.match(r.words.join(' '), /Nothing changes at Site B/);
});

test('link to an existing product: it becomes that site\'s copy, its own values kept, nothing written', () => {
  const { v, central, P } = setup();
  // The Donut was left out at site B: B's row is its own now.
  central.productSites = central.productSites.filter((ps) => !(ps.product_id === P('Donut').id && ps.location_id === B));
  const raw = v[B];
  raw.items.find((i) => i.id === S('m-donut', B)).pricing = { base: 2.25 };
  const own = ownProducts(central, B, raw).find((o) => o.id === S('m-donut', B));
  assert.deepEqual(own.match, { productId: P('Donut').id, name: 'Donut', how: 'family' });
  const r = bringInChanges(central, B, raw, S('m-donut', B), { linkTo: P('Donut').id, idGen: idGen('l'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  assert.equal(r.changes.filter((c) => c.target === 'product').length, 0, 'no new product');
  const ps = r.changes.find((c) => c.target === 'product_site');
  assert.equal(ps.after.price, 2.25, 'B charges its own price');
  // B has no takeaway key (the group gives Zero Rate) and its own counter and drive thru keys.
  assert.equal(ps.after.kept.tax_overrides.takeaway, false);
  assert.equal(ps.after.kept.tax_overrides.counter, VAT.B);
  assert.equal(ps.after.kept.tax_overrides['drive-thru'], null);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => l.productId === P('Donut').id), []);
  assert.match(r.words.join(' '), /Site B keeps its own VAT by order type and its own price, so nothing changes there/);
});

test('refused in words: a product already managed, a product to link that is already at the site, a missing row', () => {
  const { v, central, P } = setup();
  assert.match(bringInChanges(central, B, v[B], S('m-latte', B)).problems[0], /already in the Multi site menu/);
  assert.match(bringInChanges(central, B, v[B], 'l-old-b', { linkTo: P('Latte').id }).problems[0], /already at Site B|already at this site/);
  assert.match(bringInChanges(central, B, v[B], 'nope').problems[0], /no longer at the site/);
});

// ── Bring in this group (2 Nov 2026): one of a site's own option groups, by the same rules ──────

// Site B builds a "Which syrup" group of its own (the Multi site menu has one at A only), asked by a
// product of its own, with its own "up to" and its own prices; Hazelnut is a sub item of B's own.
function ownSyrupAtB(v, central) {
  const raw = v[B];
  raw.items.push({ ...raw.items.find((i) => i.id === S('m-oat', B)), id: 'own-haz-sub', name: 'Hazelnut shot', menu_name: 'Hazelnut shot', master_id: null, pricing: { base: 0.3 } });
  raw.groups.push({ id: 'mgd-syrup-b', location_id: B, name: 'Which syrup', min: 1, max: 2, selection_type: 'single', sort_order: 3, options: [
    { id: 'opt-b-van', name: 'Vanilla', price: 0.35 }, { id: 'opt-b-haz', name: 'Hazelnut', price: 0.3, itemId: 'own-haz-sub' },
  ] });
  raw.items.push({ ...raw.items.find((i) => i.id === S('m-mocha', B)), id: 'own-special', name: 'Spiced latte', menu_name: 'Spiced latte', master_id: null, assigned_modifier_groups: [{ groupId: 'mgd-syrup-b' }] });
  return { raw, syrup: central.groups.find((g) => g.name === 'Which syrup') };
}

test('a site\'s own option groups are listed with what they look like; managed groups are not', () => {
  const { v, central } = setup();
  const { raw, syrup } = ownSyrupAtB(v, central);
  const own = ownGroups(central, B, raw);
  assert.deepEqual(own.map((o) => o.id), ['mgd-syrup-b'], 'Milk and Tea choice at B are managed: never listed');
  assert.equal(own[0].options, 2);
  assert.deepEqual(own[0].usedBy, ['Spiced latte']);
  assert.deepEqual(own[0].thenAskOf, []);
  assert.deepEqual(own[0].match, { groupId: syrup.id, name: 'Which syrup', how: 'name' });
  assert.equal(ownGroupCountWords(1, 'Leeds'), 'Leeds has 1 option group of its own, not in the Multi site menu.');
  assert.equal(ownGroupCountWords(0, 'Leeds'), 'Every option group Leeds asks is in the Multi site menu.');
});

test('link a site\'s own group to the Multi site menu\'s: options matched by name, its own prices, rule and sub item kept, NOTHING written at the site', () => {
  const { v, central } = setup();
  const { raw, syrup } = ownSyrupAtB(v, central);
  const r = bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { linkTo: syrup.id, idGen: idGen('g'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  assert.equal(r.groupId, syrup.id);
  assert.equal(r.changes.filter((c) => c.target === 'modifier_group').length, 0, 'no new group');
  const gs = r.changes.find((c) => c.target === 'modifier_group_site');
  assert.deepEqual([gs.entity_id, gs.location_id, gs.after.venue_group_id], [syrup.id, B, 'mgd-syrup-b'], 'the EXISTING venue group id');
  assert.equal(gs.after.kept.max, 2, 'B chooses up to 2: its own rule, kept');
  const os = r.changes.filter((c) => c.target === 'modifier_option_site' && c.location_id === B);
  const van = central.options.find((o) => o.name === 'Vanilla');
  const vanB = os.find((c) => c.entity_id === van.id);
  assert.equal(vanB.after.venue_option_id, 'opt-b-van');
  assert.equal(vanB.after.price, 0.35, 'B\'s own price');
  assert.equal(vanB.after.kept.item_link, false, 'B\'s Vanilla has no sub item: kept, never added there');
  const car = central.options.find((o) => o.name === 'Caramel');
  assert.equal(os.find((c) => c.entity_id === car.id).after.active, false, 'Caramel is not offered at B: off there');
  const haz = r.changes.find((c) => c.target === 'modifier_option' && c.after.name === 'Hazelnut');
  assert.ok(haz, 'Hazelnut is new in the Multi site menu');
  // 5.12.31: its sub item comes in too, as a managed product with B's EXISTING venue item id.
  const hazSub = r.changes.find((c) => c.target === 'product' && c.after.name === 'Hazelnut shot');
  assert.ok(hazSub, 'the sub item is a Multi site menu product now');
  assert.deepEqual([hazSub.after.type, hazSub.after.sold_alone, hazSub.after.default_price, hazSub.after.parent_product_id], ['subitem', false, 0.3, null]);
  const hazPs = r.changes.find((c) => c.target === 'product_site' && c.entity_id === hazSub.entity_id);
  assert.deepEqual([hazPs.location_id, hazPs.after.venue_item_id, hazPs.after.active], [B, 'own-haz-sub', true]);
  assert.equal(haz.after.product_id, hazSub.entity_id, 'the option points at it');
  assert.equal(os.find((c) => c.entity_id === haz.entity_id).after.kept.item_link, undefined, 'no own link kept: the Multi site menu manages the sub item');
  assert.ok(r.changes.indexOf(hazSub) < r.changes.indexOf(haz), 'the product before the option that offers it');
  assert.equal(r.changes.find((c) => c.target === 'modifier_option_site' && c.entity_id === haz.entity_id && c.location_id === A).after.active, false, 'off at A');
  // The proof, both ways, and nothing at A either.
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => l.groupId === syrup.id), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), []);
  assert.equal(r.words[0], 'Which syrup at Site B becomes Site B\'s copy of the Multi site menu\'s Which syrup.');
  assert.match(r.words.join(' '), /Site B keeps its own rule \(how many to choose\) and its own price on 1 option/);
  assert.match(r.words.join(' '), /Hazelnut is new in the Multi site menu: on at Site B, off at the other sites/);
  assert.match(r.words.join(' '), /Sub item Hazelnut shot comes into the Multi site menu too, on at Site B only/);
  assert.deepEqual(ownProducts(applyChanges(central, r.changes).central, B, raw).map((o) => o.id).sort(), ['l-old-b', 'own-special'], 'the sub item is managed now; the products of B\'s own stay its own');
  assert.match(r.words.join(' '), /1 of Which syrup's options is not offered at Site B and stays off there/);
  assert.match(r.words.join(' '), /Nothing changes at Site B/);
  // Once in the draft it is managed here: it drops out of the list.
  assert.deepEqual(ownGroups(applyChanges(central, r.changes).central, B, raw), []);
});

test('bring in as a new group: a group on at that site only with every option, NOTHING written there; the group order the guard checks', () => {
  const { v, central } = setup();
  const { raw } = ownSyrupAtB(v, central);
  const r = bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { idGen: idGen('n'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const g = r.changes.find((c) => c.target === 'modifier_group');
  assert.deepEqual([g.after.name, g.after.min, g.after.max, g.after.selection_type], ['Which syrup', 1, 2, 'single']);
  assert.equal(r.groupId, g.entity_id);
  assert.equal(r.changes[0], g, 'the group first');
  const gs = r.changes.find((c) => c.target === 'modifier_group_site');
  assert.deepEqual([gs.entity_id, gs.location_id, gs.after.venue_group_id, gs.after.kept], [g.entity_id, B, 'mgd-syrup-b', {}]);
  const opts = r.changes.filter((c) => c.target === 'modifier_option');
  assert.deepEqual(opts.map((c) => [c.after.name, c.after.price, c.after.sort_order]), [['Vanilla', 0.35, 0], ['Hazelnut', 0.3, 1]]);
  const os = r.changes.filter((c) => c.target === 'modifier_option_site');
  assert.deepEqual([...new Set(os.map((c) => c.location_id))], [B], 'on at B only: no rows elsewhere');
  assert.deepEqual(os.map((c) => c.after.venue_option_id), ['opt-b-van', 'opt-b-haz'], 'the EXISTING venue option ids');
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => l.groupId === g.entity_id), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), []);
  assert.equal(r.words[0], 'Option group Which syrup comes into the Multi site menu, on at Site B only, with its 2 options.');
  assert.match(r.words.join(' '), /Nothing changes at Site B.*Add to products/);
  assert.deepEqual(ownGroups(applyChanges(central, r.changes).central, B, raw), []);
});

test('a Then ask group comes in first with the group that asks it, and the option keeps the link', () => {
  const { v, central } = setup();
  const raw = v[B];
  raw.groups.push(
    { id: 'mgd-which-sauce-b', location_id: B, name: 'Which sauce', min: 1, max: 1, selection_type: 'single', sort_order: 5, options: [{ id: 'opt-b-ket', name: 'Ketchup', price: 0 }, { id: 'opt-b-mayo', name: 'Mayo', price: 0.2 }] },
    { id: 'mgd-sauce-b', location_id: B, name: 'Sauce', min: 0, max: 1, selection_type: 'single', sort_order: 4, options: [{ id: 'opt-b-sauce', name: 'Add a sauce', price: 0, subGroupId: 'mgd-which-sauce-b' }] },
  );
  const own = ownGroups(central, B, raw);
  assert.deepEqual(own.map((o) => [o.name, o.thenAskOf]), [['Sauce', []], ['Which sauce', ['Sauce']]]);
  const r = bringInGroupChanges(central, B, raw, 'mgd-sauce-b', { idGen: idGen('t'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  const groups = r.changes.filter((c) => c.target === 'modifier_group');
  assert.deepEqual(groups.map((c) => c.after.name), ['Which sauce', 'Sauce'], 'the asked group before the one that asks it');
  const sauceOpt = r.changes.find((c) => c.target === 'modifier_option' && c.after.name === 'Add a sauce');
  assert.equal(sauceOpt.after.sub_group_id, groups[0].entity_id);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => groups.some((g) => g.entity_id === l.groupId)), []);
  assert.equal(r.words[0], 'Option group Sauce comes into the Multi site menu, on at Site B only, with its 1 option.');
  assert.match(r.words[1], /Option group Which sauce comes in too/);
  assert.deepEqual(ownGroups(applyChanges(central, r.changes).central, B, raw), [], 'both are in the draft now');
});

test('refused in words: a group already managed, a group to link that is already at the site, a missing group, a site not in the Multi site menu', () => {
  const { v, central, G } = setup();
  const { raw, syrup } = ownSyrupAtB(v, central);
  assert.match(bringInGroupChanges(central, B, raw, S('mgd-milk', B)).problems[0], /Milk is already in the Multi site menu/);
  assert.match(bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { linkTo: G('Milk').id, siteName: 'Site B' }).problems[0], /Milk is already at Site B\. Bring this one in as a new group instead/);
  assert.match(bringInGroupChanges(central, B, raw, 'nope').problems[0], /no longer at the site/);
  assert.match(bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { linkTo: 'gone' }).problems[0], /not in the Multi site menu any more/);
  assert.match(bringInGroupChanges(central, 'loc-elsewhere', { ...raw, groups: raw.groups }, 'mgd-syrup-b').problems[0], /not in the Multi site menu yet/);
  assert.ok(syrup);
});

test('bring in for products is unchanged: a product\'s own group still rides in with it, linked by name', () => {
  const { v, central } = setup();
  const { raw, syrup } = ownSyrupAtB(v, central);
  const r = bringInChanges(central, B, raw, 'own-special', { idGen: idGen('p'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  const gs = r.changes.find((c) => c.target === 'modifier_group_site');
  assert.deepEqual([gs.entity_id, gs.after.venue_group_id, gs.after.kept.max], [syrup.id, 'mgd-syrup-b', 2]);
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
});

// ── Sub items (2 Nov 2026, 5.12.31) ─────────────────────────────────────────────────────────────

test('a sub item that looks like a Multi site menu product is linked, never doubled; one sold on its own stays so; a product with sizes stays the site\'s own link', () => {
  const { v, central, P } = setup();
  const raw = v[B];
  const base = raw.items.find((i) => i.id === S('m-oat', B));
  // Caramel: the Multi site menu has a Caramel sub item (from A), not at B. Shot: sold on its own too.
  raw.items.push(
    { ...base, id: 'own-car-b', name: 'Caramel', menu_name: 'Caramel', master_id: null, pricing: { base: 0.4 } },
    { ...base, id: 'own-shot-b', name: 'Espresso shot', menu_name: 'Espresso shot', master_id: null, sold_alone: true, type: 'simple', pricing: { base: 1 } },
    { ...base, id: 'own-cake-b', name: 'Cake slice', menu_name: 'Cake slice', master_id: null, sold_alone: true, type: 'simple', pricing: { base: 3 } },
    { ...base, id: 'own-cake-b-l', name: 'Large', menu_name: 'Large', master_id: null, parent_id: 'own-cake-b', type: 'simple', pricing: { base: 4 } },
  );
  raw.groups.push({ id: 'mgd-extras-b', location_id: B, name: 'Extras', min: 0, max: 3, selection_type: 'multiple', sort_order: 6, options: [
    { id: 'opt-b-car', name: 'Caramel', price: 0.4, itemId: 'own-car-b' },
    { id: 'opt-b-shot', name: 'Extra shot', price: 1, itemId: 'own-shot-b' },
    { id: 'opt-b-cake', name: 'Cake', price: 3, itemId: 'own-cake-b' },
  ] });
  const r = bringInGroupChanges(central, B, raw, 'mgd-extras-b', { idGen: idGen('s'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const products = r.changes.filter((c) => c.target === 'product');
  assert.deepEqual(products.map((c) => c.after.name), ['Espresso shot'], 'Caramel is linked, Cake slice has sizes: neither is a new product');
  assert.equal(products[0].after.sold_alone, true, 'sold on its own stays so');
  assert.equal(products[0].after.type, 'simple');
  const carPs = r.changes.find((c) => c.target === 'product_site' && c.entity_id === P('Caramel').id);
  assert.deepEqual([carPs.location_id, carPs.after.venue_item_id, carPs.after.price], [B, 'own-car-b', 0.4], 'B\'s copy of the Multi site menu\'s Caramel, at B\'s price');
  const opts = r.changes.filter((c) => c.target === 'modifier_option');
  assert.equal(opts.find((c) => c.after.name === 'Caramel').after.product_id, P('Caramel').id);
  assert.equal(opts.find((c) => c.after.name === 'Extra shot').after.product_id, products[0].entity_id);
  const cake = opts.find((c) => c.after.name === 'Cake');
  assert.equal(cake.after.product_id, null);
  assert.equal(r.changes.find((c) => c.target === 'modifier_option_site' && c.entity_id === cake.entity_id).after.kept.item_link, 'own-cake-b', 'a product with sizes stays B\'s own link, as before');
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw).filter((l) => l.groupId === r.groupId || l.productId === P('Caramel').id || l.productId === products[0].entity_id), []);
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), []);
  assert.match(r.words.join(' '), /Sub item Caramel at Site B becomes Site B's copy of the Multi site menu's Caramel/);
});

// The shape 5.12.29 left live: the option has no sub item, the site keeps its own link.
function brokenSyrupAtB(v, central) {
  const { raw, syrup } = ownSyrupAtB(v, central);
  const r = bringInGroupChanges(central, B, raw, 'mgd-syrup-b', { linkTo: syrup.id, idGen: idGen('g'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  const hazSub = r.changes.find((c) => c.target === 'product' && c.after.name === 'Hazelnut shot');
  const haz = r.changes.find((c) => c.target === 'modifier_option' && c.after.name === 'Hazelnut');
  const changes = r.changes.filter((c) => !(c.target === 'product' && c.entity_id === hazSub.entity_id) && !(c.target === 'product_site' && c.entity_id === hazSub.entity_id));
  haz.after.product_id = null;
  r.changes.find((c) => c.target === 'modifier_option_site' && c.entity_id === haz.entity_id && c.location_id === B).after.kept = { item_link: 'own-haz-sub' };
  const live = applyChanges(central, changes).central;
  live.menu = central.menu;
  return { raw, live, syrup, hazId: haz.entity_id };
}

test('options pointing at sub items the Multi site menu does not manage are listed, and Bring the sub items in repairs them writing NOTHING at the site', () => {
  const { v, central } = setup();
  const { raw, live, syrup, hazId } = brokenSyrupAtB(v, central);
  const list = unmanagedSubItems(live, B, raw);
  assert.deepEqual(list, [{ optionId: hazId, optionName: 'Hazelnut', groupId: syrup.id, groupName: 'Which syrup', itemId: 'own-haz-sub', itemName: 'Hazelnut shot' }]);
  assert.equal(subItemCountWords(list, 'Site B'), 'Site B: 1 option in 1 group points at sub items the Multi site menu does not manage.');
  assert.equal(subItemCountWords([], 'Site B'), 'Every sub item Site B\'s options use is in the Multi site menu.');
  assert.deepEqual(unmanagedSubItems(live, A, v[A]), [], 'A\'s options all have their sub items');

  const r = repairSubItemsChanges(live, B, raw, { idGen: idGen('r'), siteName: 'Site B' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  assert.equal(r.count, 1);
  const prod = r.changes.find((c) => c.target === 'product');
  assert.deepEqual([prod.after.name, prod.after.type, prod.after.sold_alone], ['Hazelnot shot'.replace('not', 'nut'), 'subitem', false]);
  const ps = r.changes.find((c) => c.target === 'product_site');
  assert.deepEqual([ps.entity_id, ps.location_id, ps.after.venue_item_id], [prod.entity_id, B, 'own-haz-sub']);
  const upd = r.changes.find((c) => c.target === 'modifier_option');
  assert.deepEqual([upd.op, upd.entity_id, upd.after, upd.before], ['update', hazId, { product_id: prod.entity_id }, { product_id: null }]);
  const osU = r.changes.find((c) => c.target === 'modifier_option_site');
  assert.deepEqual([osU.op, osU.location_id, osU.after.kept, osU.before.kept], ['update', B, {}, { item_link: 'own-haz-sub' }], 'the own link goes: the Multi site menu manages the sub item now');
  assert.ok(r.changes.indexOf(prod) < r.changes.indexOf(upd), 'the product before the option that points at it');
  // The proof: the draft's own changes, and the products with everything touched.
  assert.deepEqual(writesAt(live, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(live, r.changes, B, raw).filter((l) => l.productId === prod.entity_id || l.groupId === syrup.id), []);
  assert.deepEqual(writesAt(live, r.changes, A, v[A], false), [], 'Hazelnut is off at A: nothing there');
  assert.match(r.words[0], /^1 option in 1 group at Site B now points at a sub item the Multi site menu manages\.$/);
  assert.match(r.words.join(' '), /Nothing changes at Site B/);
  assert.doesNotMatch(r.words.join(' '), /other site/, 'off everywhere else: no sub item goes anywhere');
  assert.deepEqual(unmanagedSubItems(applyChanges(live, r.changes).central, B, raw), [], 'repaired');
  assert.match(repairSubItemsChanges(applyChanges(live, r.changes).central, B, raw, { siteName: 'Site B' }).problems[0], /Every sub item Site B's options use is in the Multi site menu/);
});

test('bring in all: own groups, own products and unmanaged sub items in one set, nothing written at the site', () => {
  const { v, central } = setup();
  const { raw, live } = brokenSyrupAtB(v, central);
  // B also has a group of its own (Extras) and a product of its own (Spiced latte, asking Which syrup).
  const base = raw.items.find((i) => i.id === S('m-oat', B));
  raw.items.push({ ...base, id: 'own-mar-b', name: 'Marshmallow', menu_name: 'Marshmallow', master_id: null, pricing: { base: 0.5 } });
  raw.groups.push({ id: 'mgd-extras-b', location_id: B, name: 'Extras', min: 0, max: 3, selection_type: 'multiple', sort_order: 6, options: [{ id: 'opt-b-mar', name: 'Marshmallow', price: 0.5, itemId: 'own-mar-b' }] });
  assert.equal(ownGroups(live, B, raw).length, 1);
  assert.deepEqual(ownProducts(live, B, raw).filter((o) => !o.archived).map((o) => o.id), ['own-special'], 'l-old-b is archived at B: left alone, as the Sites screen leaves it');
  assert.equal(unmanagedSubItems(live, B, raw).length, 1);
  const r = bringInAllChanges(live, B, raw, { idGen: idGen('a'), siteName: 'Site B', orgId: ORG });
  assert.ok(r.ok, r.problems.join(' | '));
  assert.deepEqual(r.counts, { groups: 1, products: 1, subItems: 1, categories: 0 });
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const after = applyChanges(live, r.changes).central;
  assert.deepEqual(ownGroups(after, B, raw), []);
  assert.deepEqual(ownProducts(after, B, raw).filter((o) => !o.archived), []);
  assert.deepEqual(unmanagedSubItems(after, B, raw), []);
  assert.deepEqual(writesAt(live, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(live, r.changes, A, v[A], false), []);
  assert.deepEqual(r.problems, []);
  assert.match(r.words[0], /Option group Extras comes into the Multi site menu, on at Site B only, with its 1 option/);
  assert.ok(r.words.some((w) => /Spiced latte comes into the Multi site menu as a product on at Site B only/.test(w)), r.words.join(' | '));
  assert.ok(r.words.some((w) => /1 option in 1 group at Site B now points at a sub item the Multi site menu manages/.test(w)), r.words.join(' | '));
  assert.match(r.words[r.words.length - 1], /Nothing changes at Site B when you publish/);
  assert.match(bringInAllChanges(after, B, raw, { siteName: 'Site B' }).problems[0], /Everything Site B sells is in the Multi site menu/);
});

// ── 5.12.102: the category comes in with the product ─────────────────────────
// Peter, Mozz, 25 Nov 2026: "I just brought in some items from sandy that have categories but it
// hasnt pulled the category in". Sandy's Multi site menu knew one category (Sourdough Pizza); the salads
// and breads were made at Sandy afterwards, in categories the Multi site menu had never read.
function sandyStyle() {
  const { v, central } = setup();
  const raw = v[B];
  const mB = raw.menus[0].id;
  raw.categories.push(
    { id: 'cat-b-salads', location_id: B, menu_id: mB, parent_id: null, label: 'Salads', icon: '🥗', color: '#22c55e', accounting_group: 'Food', sort_order: 5, default_course: 1, image: null },
    { id: 'cat-b-sides', location_id: B, menu_id: mB, parent_id: null, label: 'Sides', icon: '🍽', color: '#e8a020', accounting_group: 'Food', sort_order: 6, default_course: 1, image: null },
    { id: 'cat-b-breads', location_id: B, menu_id: mB, parent_id: 'cat-b-sides', label: 'Breads', icon: '🥐', color: '#e8a020', accounting_group: 'Food', sort_order: 1, default_course: 1, image: null },
  );
  raw.links.push({ menu_id: mB, category_id: 'cat-b-salads', sort_order: 5 }, { menu_id: mB, category_id: 'cat-b-sides', sort_order: 6 }, { menu_id: mB, category_id: 'cat-b-breads', sort_order: 7 });
  const like = raw.items.find((i) => i.id === S('m-mocha', B));
  const own = (id, name, cat, extra = {}) => ({ ...like, id, name, menu_name: name, receipt_name: name, kitchen_name: name.toUpperCase(), cat, cats: [], master_id: null, parent_id: null, assigned_modifier_groups: [], pricing: { base: 9 }, ...extra });
  raw.items.push(own('own-caesar', 'Caesar Salad', 'cat-b-salads'), own('own-garden', 'Garden Salad', 'cat-b-salads'), own('own-garlic', 'Garlic Bread', 'cat-b-breads'));
  raw.items.push(own('own-caesar-half', 'Half', 'cat-b-salads', { parent_id: 'own-caesar', type: 'variant', pricing: { base: 6 } }));
  return { v, central, raw };
}

test('bring in: a product in a category the Multi site menu never read brings the category in with it', () => {
  const { v, central, raw } = sandyStyle();
  assert.ok(!central.categories.some((c) => c.label === 'Salads'), 'the Multi site menu has no Salads');
  const r = bringInChanges(central, B, raw, 'own-caesar', { idGen: idGen('s'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const cat = r.changes.filter((c) => c.target === 'category');
  assert.equal(cat.length, 1, 'one category, shared by the product and its size');
  assert.deepEqual([cat[0].op, cat[0].after.label, cat[0].after.parent_id, cat[0].after.color, cat[0].after.sort_order, cat[0].after.archived], ['create', 'Salads', null, '#22c55e', 5, false]);
  assert.equal(r.changes[0].target, 'category', 'the category comes first, before the product that points at it');
  const prods = r.changes.filter((c) => c.target === 'product' && c.op === 'create');
  assert.deepEqual(prods.map((c) => c.after.name).sort(), ['Caesar Salad', 'Half']);
  for (const p of prods) assert.equal(p.after.category_id, cat[0].entity_id, `${p.after.name} is IN the category, not left blank`);
  assert.match(r.words.join(' '), /The category "Salads" comes into the Multi site menu with it\. Sandy keeps its own "Salads": nothing changes there\./);
  // Nothing is written at the site, and it keeps no category "of its own": publish maps the
  // group category to the site's own one.
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
  assert.deepEqual(writesAt(central, r.changes, B, raw), [].concat(writesAt(central, [], B, raw)), 'no more lines than before the bring in');
  const ps = r.changes.filter((c) => c.target === 'product_site');
  for (const c of ps) assert.ok(!('cat' in (c.after.kept || {})), 'the site does not keep a category of its own');
  const after = applyChanges(central, r.changes).central;
  const plan = planSite({ central: after, touched: touchedFromChanges(r.changes), locationId: B, orgId: ORG, venue: raw });
  assert.deepEqual(plan.writes.categories.insert, [], 'no second Salads at the site');
  assert.deepEqual(plan.writes.maps.categories, [{ category_id: cat[0].entity_id, venue_category_id: 'cat-b-salads' }]);
  assert.deepEqual(plan.adoptedCategories.map((a) => a.label), ['Salads']);
  assert.deepEqual(plan.problems.filter((p) => p.level === 'block'), []);
  // The other site is not touched at all.
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), []);
});

test('bring in: a second product from the same category uses the category already in the draft', () => {
  const { central, raw } = sandyStyle();
  const first = bringInChanges(central, B, raw, 'own-caesar', { idGen: idGen('s'), siteName: 'Sandy' });
  const eff = applyChanges(central, first.changes).central;
  const second = bringInChanges(eff, B, raw, 'own-garden', { idGen: idGen('t'), siteName: 'Sandy' });
  assert.ok(second.ok, second.problems.join(' | '));
  assert.equal(second.changes.filter((c) => c.target === 'category').length, 0, 'no second Salads in the Multi site menu');
  const catId = first.changes.find((c) => c.target === 'category').entity_id;
  assert.equal(second.changes.find((c) => c.target === 'product').after.category_id, catId);
  const both = [...first.changes, ...second.changes];
  assert.deepEqual(writesAt(central, both, B, raw, false), []);
});

test('bring in: a category under another brings its parent first, and both map to the site\'s own', () => {
  const { central, raw } = sandyStyle();
  const r = bringInChanges(central, B, raw, 'own-garlic', { idGen: idGen('s'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  const cats = r.changes.filter((c) => c.target === 'category');
  assert.deepEqual(cats.map((c) => c.after.label), ['Sides', 'Breads'], 'the parent first');
  assert.equal(cats[1].after.parent_id, cats[0].entity_id);
  assert.equal(r.changes.find((c) => c.target === 'product').after.category_id, cats[1].entity_id);
  const after = applyChanges(central, r.changes).central;
  const plan = planSite({ central: after, touched: touchedFromChanges(r.changes), locationId: B, orgId: ORG, venue: raw });
  assert.deepEqual(plan.lines, []);
  assert.deepEqual(plan.writes.maps.categories.map((m) => m.venue_category_id).sort(), ['cat-b-breads', 'cat-b-sides']);
});

test('bring in: a group category of the same name with no category at the site is used, not doubled', () => {
  const { central, raw } = sandyStyle();
  central.categories.push({ id: 'aaaaaaaa-0000-4000-8000-00000000000a', label: ' salads ', parent_id: null, sort_order: 9, archived: false, route_like_id: null });
  const r = bringInChanges(central, B, raw, 'own-caesar', { idGen: idGen('s'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  assert.equal(r.changes.filter((c) => c.target === 'category').length, 0);
  assert.equal(r.changes.find((c) => c.target === 'product').after.category_id, 'aaaaaaaa-0000-4000-8000-00000000000a');
  assert.deepEqual(writesAt(central, r.changes, B, raw, false), []);
});

test('bring in: a product in a category the Multi site menu already has is unchanged (no category staged)', () => {
  const { central, raw } = sandyStyle();
  const like = raw.items.find((i) => i.id === S('m-mocha', B));
  raw.items.push({ ...like, id: 'own-hot', name: 'Chai', menu_name: 'Chai', receipt_name: 'Chai', kitchen_name: 'CHAI', master_id: null, assigned_modifier_groups: [] });
  const r = bringInChanges(central, B, raw, 'own-hot', { idGen: idGen('s'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  assert.equal(r.changes.filter((c) => c.target === 'category').length, 0);
  assert.ok(r.changes.find((c) => c.target === 'product').after.category_id, 'in the group category it was always given');
});

// ── 5.12.103: a draft made before 5.12.102 is repaired, not thrown away ───────
// Peter, 25 Nov 2026: "What about the catagories that still is not fixed". His draft held 8 products
// brought in with no category, and 4 of them named a tax rate the site no longer has.
import { productsWithNoCategory, repairNoCategoryChanges } from './msmBringIn.js';

function oldDraft() {
  const { v, central, raw } = sandyStyle();
  // What 5.12.101 staged: the products and their site rows, no category change, category blank.
  let eff = central; const draft = [];
  for (const id of ['own-caesar', 'own-garden', 'own-garlic']) {
    const r = bringInChanges(eff, B, raw, id, { idGen: idGen(`o${id}`), siteName: 'Sandy' });
    assert.ok(r.ok, r.problems.join(' | '));
    draft.push(...r.changes);
    eff = applyChanges(eff, r.changes).central;
  }
  const old = draft.filter((c) => c.target !== 'category').map((c) => (c.target === 'product' ? { ...c, after: { ...c.after, category_id: null } } : c));
  // The size was born on the site's old default rate, which has since been removed there.
  const half = old.find((c) => c.target === 'product' && c.after.name === 'Half');
  half.after = { ...half.after, tax_rate_name: 'Sales tax', tax_rate_percent: 0.0745 };
  raw.items.find((i) => i.id === 'own-caesar-half').tax_rate_id = null;      // the data fix cleared it at the site
  return { v, central, raw, old };
}

test('products with no category are found; an option only sub item is not one of them', () => {
  const { central, old } = oldDraft();
  const eff = applyChanges(central, old).central;
  assert.deepEqual(productsWithNoCategory(eff).map((p) => p.name).sort(), ['Caesar Salad', 'Garden Salad', 'Garlic Bread', 'Half']);
  assert.deepEqual(productsWithNoCategory(central), [], 'the live Multi site menu has none');
  assert.deepEqual(productsWithNoCategory({ products: [{ id: 'x', name: 'Oat', type: 'subitem', sold_alone: false, category_id: null }] }), []);
});

test('the old draft is repaired: each product goes into its site\'s category, and a publish writes nothing there', () => {
  const { v, central, raw, old } = oldDraft();
  const eff = applyChanges(central, old).central;
  const r = repairNoCategoryChanges(eff, { [B]: raw }, { idGen: idGen('r'), siteNames: { [B]: 'Sandy' } });
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  const cats = r.changes.filter((c) => c.target === 'category');
  assert.deepEqual(cats.map((c) => c.after.label), ['Salads', 'Sides', 'Breads'], 'each category once, a parent before its child');
  assert.deepEqual(r.fixed.sort(), ['Caesar Salad', 'Garden Salad', 'Garlic Bread', 'Half']);
  assert.deepEqual(r.left, []);
  const upd = r.changes.filter((c) => c.target === 'product');
  assert.ok(upd.every((c) => c.op === 'update' && c.after.category_id), 'updates that merge into the draft\'s creates');
  const byLabel = new Map(cats.map((c) => [c.entity_id, c.after.label]));
  const fixedEff = applyChanges(central, [...old, ...r.changes]).central;
  const where = (name) => byLabel.get(fixedEff.products.find((p) => p.name === name).category_id);
  assert.deepEqual([where('Caesar Salad'), where('Half'), where('Garden Salad'), where('Garlic Bread')], ['Salads', 'Salads', 'Salads', 'Breads']);
  assert.deepEqual(productsWithNoCategory(fixedEff), []);
  // The rate nobody holds any more is cleared, so the size follows its site's tax profile.
  const half = fixedEff.products.find((p) => p.name === 'Half');
  assert.deepEqual([half.tax_rate_name, half.tax_rate_percent], [null, null]);
  // Publishing the repaired draft writes nothing at the site: only the category maps.
  const all = [...old, ...r.changes];
  const plan = planSite({ central: fixedEff, touched: touchedFromChanges(all), locationId: B, orgId: ORG, venue: raw });
  assert.deepEqual(plan.lines, []);
  assert.deepEqual(plan.writes.categories.insert, []);
  assert.deepEqual(plan.writes.maps.categories.map((m) => m.venue_category_id).sort(), ['cat-b-breads', 'cat-b-salads', 'cat-b-sides']);
  assert.deepEqual(writesAt(central, all, A, v[A], false), []);
  // A second press finds nothing left to do.
  assert.deepEqual(repairNoCategoryChanges(fixedEff, { [B]: raw }, { idGen: idGen('z') }).changes, []);
});

test('a tax rate a site still has is kept; a product whose site cannot be read is left and named', () => {
  const { central, raw, old } = oldDraft();
  raw.taxRates.push({ id: 'tr-b-sales', location_id: B, name: 'Sales tax', rate: 0.0745, active: true });
  const eff = applyChanges(central, old).central;
  const r = repairNoCategoryChanges(eff, { [B]: raw }, { idGen: idGen('r') });
  assert.ok(!('tax_rate_name' in r.changes.find((c) => c.target === 'product' && eff.products.find((p) => p.id === c.entity_id).name === 'Half').after));
  const none = repairNoCategoryChanges(eff, {}, { idGen: idGen('r') });
  assert.deepEqual(none.changes, []);
  assert.deepEqual(none.left.sort(), ['Caesar Salad', 'Garden Salad', 'Garlic Bread', 'Half']);
});

// 5.12.159 (Peter, 30 Nov 2026: "catagories with nothing in them dont come in and they need to").
test('a site category with nothing in it is listed, comes in writing nothing at its site, and reaches the other site on publish', () => {
  const { v, central, raw } = sandyStyle();
  const mB = raw.menus[0].id;
  raw.categories.push({ id: 'cat-b-desserts', location_id: B, menu_id: mB, parent_id: null, label: 'Desserts', icon: '🍰', color: '#a855f7', accounting_group: 'Food', sort_order: 9, default_course: 1, image: null });
  assert.ok(ownCategories(central, B, raw).some((c) => c.id === 'cat-b-desserts' && c.name === 'Desserts'), 'listed as the site\'s own');
  const r = bringInCategoriesChanges(central, B, raw, { venueCatIds: ['cat-b-desserts'], idGen: idGen('d'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  for (const c of r.changes) assert.ok(checkChange(c).ok, `${c.target}: ${checkChange(c).words}`);
  assert.deepEqual(r.changes.map((c) => [c.target, c.op, c.after.label]), [['category', 'create', 'Desserts']]);
  const after = applyChanges(central, r.changes).central;
  const touched = touchedFromChanges(r.changes);
  const atB = planSite({ central: after, touched, locationId: B, orgId: ORG, venue: raw });
  assert.deepEqual(atB.lines, [], 'nothing written at Sandy');
  assert.deepEqual(atB.writes.categories.insert, []);
  assert.deepEqual(atB.writes.maps.categories, [{ category_id: r.changes[0].entity_id, venue_category_id: 'cat-b-desserts' }]);
  const atA = planSite({ central: after, touched, locationId: A, orgId: ORG, venue: v[A] });
  assert.deepEqual(atA.writes.categories.insert.map((c) => c.label), ['Desserts'], 'the other site gets it, empty');
  // As for any new category at a site: Review and publish asks which category it prints like.
  assert.deepEqual(atA.problems.filter((p) => p.level === 'block').map((p) => p.code), ['new_category_unrouted']);
  assert.ok(!ownCategories(after, B, raw).some((c) => c.id === 'cat-b-desserts'), 'gone from the list once in the draft');
});

test('publish: a new empty category goes to every site; one holding a product on at one site only does not', () => {
  const { v, central } = setup();
  const empty = { target: 'category', entity_id: 'e0000000-0000-4000-8000-000000000001', location_id: null, op: 'create', before: {},
    after: { label: 'Specials', parent_id: null, route_like_id: null, icon: null, color: null, accounting_group: '', default_course: 1, sort_order: 50, image: null, archived: false } };
  assert.ok(checkChange(empty).ok, checkChange(empty).words);
  const after = applyChanges(central, [empty]).central;
  for (const loc of [A, B]) {
    const plan = planSite({ central: after, touched: touchedFromChanges([empty]), locationId: loc, orgId: ORG, venue: v[loc] });
    assert.deepEqual(plan.writes.categories.insert.map((c) => c.label), ['Specials'], `made at ${loc}`);
  }
  // The same category with a product in it, on at B only: A is left alone (made when a product there needs it).
  const { raw } = sandyStyle();
  const r = bringInChanges(central, B, raw, 'own-caesar', { idGen: idGen('s'), siteName: 'Sandy' });
  assert.ok(r.ok, r.problems.join(' | '));
  assert.deepEqual(writesAt(central, r.changes, A, v[A], false), []);
});

test('5.12.187: a variant follows its parent\'s category, so it is never listed as having none', () => {
  const central = { products: [
    { id: 'tea', name: 'Green Tea', type: 'simple', category_id: 'cat-tea' },
    { id: 'tea-s', name: 'Small Boy', type: 'simple', sold_alone: true, parent_product_id: 'tea', category_id: null },
    { id: 'odd', name: 'Lost', type: 'simple', category_id: null },
    { id: 'odd-s', name: 'Big Boy', type: 'simple', sold_alone: true, parent_product_id: 'odd', category_id: null },
  ] };
  assert.deepEqual(productsWithNoCategory(central).map((p) => p.name), ['Lost', 'Big Boy'], 'only a variant whose parent has no category either');
});

test('5.12.188: a variant of an option only sub item needs no category', () => {
  const central = { products: [
    { id: 'gt', name: 'Green Tea', type: 'subitem', sold_alone: false, category_id: null },
    { id: 'gt-s', name: 'Small Boy', type: 'simple', sold_alone: true, parent_product_id: 'gt', category_id: null },
  ] };
  assert.deepEqual(productsWithNoCategory(central), []);
});

import { fullProductName } from '../../../supabase/functions/_shared/msmModel.js';
import { checkCentral } from '../../../supabase/functions/_shared/msmHealth.js';
test('5.12.189: a variant is named with its product in the checks', () => {
  const products = [{ id: 'l', name: 'Cinnamon Roll Latte', category_id: 'c' }, { id: 'x', name: 'XL Boy', parent_product_id: 'l', category_id: null }];
  const byId = new Map(products.map((p) => [p.id, p]));
  assert.equal(fullProductName(products[1], byId), 'Cinnamon Roll Latte (XL Boy)');
  assert.equal(fullProductName(products[0], byId), 'Cinnamon Roll Latte');
  const r = checkCentral({ products, productSites: [], categories: [] }, { products: new Map([['x', { op: 'create', fields: new Set() }]]) });
  assert.equal(r.warnings[0].words, '"Cinnamon Roll Latte (XL Boy)" is not on sale at any site.');
});

import { riskChecks } from './msmRisk.js';
test('5.12.189: a new product priced by its variants, or a spare variant off everywhere, is not "free"', () => {
  const changes = [
    { target: 'product', op: 'create', entity_id: 'l', location_id: null, after: { name: 'Cinnamon Roll Latte', default_price: 0, type: 'simple' } },
    { target: 'product', op: 'create', entity_id: 'b', location_id: null, after: { name: 'Big Boy', default_price: 4.2, parent_product_id: 'l', type: 'simple', sold_alone: true } },
    { target: 'product', op: 'create', entity_id: 'x', location_id: null, after: { name: 'XL Boy', default_price: 0, parent_product_id: 'l', type: 'simple', sold_alone: true } },
    { target: 'product_site', op: 'create', entity_id: 'l', location_id: 'A', after: { active: true } },
    { target: 'product_site', op: 'create', entity_id: 'b', location_id: 'A', after: { active: true } },
    { target: 'product_site', op: 'create', entity_id: 'x', location_id: 'A', after: { active: false } },
    { target: 'product', op: 'create', entity_id: 'w', location_id: null, after: { name: 'Water', default_price: 0, type: 'simple' } },
    { target: 'product_site', op: 'create', entity_id: 'w', location_id: 'A', after: { active: true } },
  ];
  const r = riskChecks(changes, { products: [], productSites: [] }).filter((x) => x.code === 'zero_price');
  assert.deepEqual(r.map((x) => x.words), ['Water would be free (0.00).']);
});

import { realName } from '../../../supabase/functions/_shared/msmModel.js';
test('5.12.189: a "New item" receipt or kitchen name gives way to the real name', () => {
  assert.equal(realName('New item', { name: 'Vanilla Syrup' }), 'Vanilla Syrup');
  assert.equal(realName('New item 3', { name: 'Vanilla Syrup' }), 'Vanilla Syrup');
  assert.equal(realName('VAN SYR', { name: 'Vanilla Syrup' }), 'VAN SYR');
  assert.equal(realName(null, { name: 'Vanilla Syrup' }), 'Vanilla Syrup');
  assert.equal(realName('New item', { name: 'New item' }), 'New item');
});

import { driftNamesOf, driftWords } from './msmDriftView.js';
test('5.12.190: changed at the site lines name a size with its product, and say what a removed size link means', () => {
  const names = driftNamesOf({ products: [{ id: 'm', name: 'Mont Blanc' }, { id: 'b', name: 'Big Boy', parent_product_id: 'm' }], groups: [] });
  assert.equal(driftWords({ productId: 'b', column: 'parent_id', venue: null, group: 'm-1' }, 'Coffee Boy Leeds', names),
    'Mont Blanc (Big Boy): no longer a size of its product at Coffee Boy Leeds (Multi site menu still has it as one)');
  assert.equal(driftWords({ productId: 'b', column: 'archived', venue: true, group: false }, 'Leeds', names), 'Mont Blanc (Big Boy) is turned off at Leeds (Multi site menu has it on)');
});

import { checkSite } from '../../../supabase/functions/_shared/msmHealth.js';
test('5.12.191: a size at a site needs no category of its own, and is named with its product', () => {
  const plan = {
    locationId: 'K', applied: { items: [
      { id: 'gt', name: 'Green Tea', type: 'subitem', sold_alone: false, archived: false, cat: null, pricing: { base: 0 } },
      { id: 'gt-s', name: 'Small Boy', type: 'simple', sold_alone: true, parent_id: 'gt', archived: false, cat: null, pricing: { base: 2.5 } },
      { id: 'lat', name: 'Latte', type: 'simple', archived: false, cat: null, pricing: { base: 3 } },
    ] },
    insertedItemIds: ['gt', 'gt-s', 'lat'], writtenItemIds: [],
    lines: [{ table: 'items', id: 'gt-s', column: '(new)' }, { table: 'items', id: 'lat', column: '(new)' }, { table: 'items', id: 'gt', column: '(new)' }],
    problems: [],
  };
  const h = checkSite(plan, {});
  const noCat = h.blocking.filter((b) => b.code === 'no_category').map((b) => b.words);
  assert.deepEqual(noCat, ['"Latte" has no category at this site.']);
});
