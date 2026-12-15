// One name, one item at a site, in the Multi site menu (15 Dec 2026; src/lib/menuRules.js rule 12).
//
// Many sites: the product sheet, the grid and restore refuse a name another product has at one of
// the same sites (msmEdit centralNameClash), and publish refuses to MAKE two items of one name at a
// site (msmPlan step 9), whether the other one is a Multi site menu product or the site's own.
// Two items that already shared a name are left as they are. The rule reads names only, so a UK
// site and a US site behave the same (both are run below).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSite, touchedFromChanges, itemNameKey, inItemNameRule } from '../../../supabase/functions/_shared/msmPlan.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import { proposeImport, buildCentral } from '../../../supabase/functions/_shared/msmImport.js';
import { siteActiveChange, productUpdate, newProductChanges, restoreProductChange, activeMany, centralNameClash } from './msmEdit.js';
import { groupForm, newOptionForm, groupSaveChanges, newSubItemNameWords } from './msmGroupView.js';
import * as groupEdit from './msmGroupEdit.js';
import { inNameRule, itemDisplayName } from '../menuRules.js';
import { A, B, C, ORG, importSites, idGen, venues } from './msmFixture.js';

function setup({ us = false } = {}) {
  const v = venues();
  if (us) for (const loc of [A, B, C]) { v[loc].location.timezone = 'America/Denver'; v[loc].taxRates = v[loc].taxRates.map((r) => ({ ...r, name: 'VAT' })); }
  const sites = importSites(v);
  const { central } = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false };
  const P = (name) => central.products.find((p) => p.name === name);
  return { v, central, P, ctx: { live: central, eff: central } };
}
const plan = (central, changes, loc, venue) => {
  const after = applyChanges(central, changes).central;
  return planSite({ central: after, touched: touchedFromChanges(changes), locationId: loc, orgId: ORG, venue });
};
const taken = (p) => p.problems.filter((x) => x.code === 'name_taken');

for (const us of [false, true]) {
  const where = us ? 'a US site' : 'a UK site';

  test(`publish: a sub item an option needs is not added beside the site's own one of that name (${where})`, () => {
    const { v, central, P, ctx } = setup({ us });
    P('Cookie').modifier_groups = P('Latte').modifier_groups;   // Cookie asks Milk (its option: Oat milk)
    const r = siteActiveChange(ctx, P('Cookie').id, C, true);
    const ch = [r.change, ...(r.extra || [])];
    const clean = plan(central, ch, C, v[C]);
    assert.deepEqual(taken(clean), [], 'no own Oat milk at C: the sub item is added');
    assert.ok(clean.writes.items.insert.some((x) => x.name === 'Oat milk' && x.type === 'subitem'));
    // The Hot Chick case: the site already has its own sub item of that name.
    v[C].items.push({ ...v[C].items[0], id: 'l-oat-own-c', name: 'Oat milk', menu_name: 'oat milk ', type: 'subitem', sold_alone: false, master_id: null, scope: 'local', cat: null });
    const p = plan(central, ch, C, v[C]);
    assert.equal(taken(p).length, 1);
    assert.equal(taken(p)[0].level, 'block');
    assert.equal(taken(p)[0].words, 'This site already has its own "oat milk" (not in the Multi site menu), and this publish would add "Oat milk" with the same name. Two items at one site cannot share a name. Bring the site\'s own one in from the Sites tab and link it, or rename one of them, then publish again. Nothing was changed.');
    assert.equal(taken(p)[0].otherVenueItemId, 'l-oat-own-c');
  });

  test(`publish: a new product is not added beside the site's own product of that name (${where})`, () => {
    const { v, central } = setup({ us });
    const pid = 'f0000000-0000-4000-8000-0000000000ee';
    const ch = [
      { target: 'product', entity_id: pid, op: 'create', after: { name: 'Pie', category_id: central.products[0].category_id, default_price: 4, tax_rate_name: 'VAT', tax_rate_percent: 20, type: 'simple', sold_alone: true } },
      { target: 'product_site', entity_id: pid, location_id: A, op: 'create', after: { venue_item_id: 'msm-pie-new_a', active: true } },
    ];
    assert.deepEqual(taken(plan(central, ch, A, v[A])), [], 'A has no Pie');
    v[A].items.push({ ...v[A].items[0], id: 'l-pie-own-a', name: 'Pie', menu_name: 'Pie', master_id: null, scope: 'local', parent_id: null, assigned_modifier_groups: [] });
    const p = plan(central, ch, A, v[A]);
    assert.equal(taken(p).length, 1);
    assert.match(taken(p)[0].words, /^This site already has its own "Pie"/);
  });

  test(`publish: a rename onto another Multi site menu product's name is refused; a new case only is not (${where})`, () => {
    const { v, central, P } = setup({ us });
    const p = plan(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { name: 'Cola', menu_name: 'Cola' } }], A, v[A]);
    assert.equal(taken(p).length, 1);
    assert.equal(taken(p)[0].words, 'Two products in the Multi site menu would both be called "Cola" at this site. Two items at one site cannot share a name. Rename one of them in the Multi site menu, then publish again. Nothing was changed.');
    const caseOnly = plan(central, [{ target: 'product', entity_id: P('Cola').id, op: 'update', after: { menu_name: 'COLA' } }], A, v[A]);
    assert.deepEqual(taken(caseOnly), []);
  });

  test(`publish: two items that already shared a name are left as they are (${where})`, () => {
    const { v, central, P } = setup({ us });
    v[A].items.push({ ...v[A].items.find((i) => i.id === 'm-cola'), id: 'l-cola-own', master_id: null, scope: 'local' });
    const p = plan(central, [{ target: 'product_site', entity_id: P('Cola').id, location_id: A, op: 'update', after: { price: 2.5 } }], A, v[A]);
    assert.deepEqual(taken(p), [], 'a price change on a product that already shares its name publishes');
    assert.equal(p.writes.items.update.length, 1);
  });

  test(`publish: an item brought back onto a name now taken is refused (${where})`, () => {
    const { v, central, P } = setup({ us });
    // Tea is off at C (archived row there). C gets its own Tea meanwhile; turning the group's back on is refused.
    v[C].items.push({ ...v[C].items[0], id: 'l-tea-own-c', name: 'Tea', menu_name: 'Tea', master_id: null, scope: 'local' });
    const p = plan(central, [{ target: 'product_site', entity_id: P('Tea').id, location_id: C, op: 'update', after: { active: true } }], C, v[C]);
    assert.equal(taken(p).length, 1);
  });

  test(`Multi site menu edits: a name is refused at a site where another product has it, never across sites (${where})`, () => {
    const { ctx, P, central } = setup({ us });
    assert.equal(productUpdate(ctx, P('Mocha').id, { name: 'Cola', menu_name: 'Cola' }).words, '"Cola" is already the name of a product at a site this one is sold at. Two items at one site cannot share a name, so choose a different one.');
    // Pie is only at C, Cookie only at A and B: the same name is allowed (kept apart by site, as the first import's "Keep separate").
    assert.ok(productUpdate(ctx, P('Pie').id, { name: 'Cookie', menu_name: 'Cookie' }).change, 'different sites: allowed');
    assert.ok(productUpdate(ctx, P('Cola').id, { menu_name: 'COLA' }).change, 'a new case only');
    assert.ok(productUpdate(ctx, P('Cola').id, { description: 'Cold' }).change, 'any other edit');
    // ... but turning the renamed Pie on at A then is refused, in the grid and the sheet alike.
    const eff = applyChanges(central, [productUpdate(ctx, P('Pie').id, { name: 'Cookie', menu_name: 'Cookie' }).change]).central;
    const ctx2 = { live: central, eff };
    assert.match(siteActiveChange(ctx2, P('Pie').id, A, true).words || '', /^"Cookie" is already the name of a product at a site this one is sold at\./);
    assert.match(activeMany(ctx2, [P('Pie').id], [A], true).words[0], /Two items at one site cannot share a name/);
    assert.equal(siteActiveChange(ctx2, P('Pie').id, C, false).words, undefined, 'turning off is never refused');
  });

  test(`Multi site menu edits: a new product, a new option only sub item and a restore are checked (${where})`, () => {
    const { ctx, P, central } = setup({ us });
    const cat = P('Latte').category_id;
    const base = { category_id: cat, default_price: 3, tax_rate_name: 'VAT', tax_rate_percent: 20 };
    assert.match(newProductChanges(ctx, { id: 'n1', fields: { ...base, name: 'latte ' }, sites: [{ location_id: A }] }).words, /^"Latte" is already the name of a product/);
    assert.ok(newProductChanges(ctx, { id: 'n2', fields: { ...base, name: 'Pie' }, sites: [{ location_id: A }] }).changes, 'Pie is only at C');
    const sub = newProductChanges(ctx, { id: 'n3', fields: { ...base, name: 'Oat milk', type: 'subitem', sold_alone: false }, sites: [] });
    assert.match(sub.words, /^"Oat milk" is already the name of a sub item in the Multi site menu\..*use the sub item that is already there\.$/);
    // Restore: Mocha taken off, a new Mocha made at A meanwhile, the old one may not come back there.
    const off = applyChanges(central, [{ target: 'product', entity_id: P('Mocha').id, op: 'update', after: { archived: true } }]).central;
    const made = newProductChanges({ live: central, eff: off }, { id: 'n4', fields: { ...base, name: 'Mocha' }, sites: [{ location_id: A }] });
    assert.ok(made.changes, 'the name is free while the old one is off');
    const eff = applyChanges(off, made.changes).central;
    assert.match(restoreProductChange({ live: central, eff }, P('Mocha').id).words, /^"Mocha" is already the name of a product/);
  });
}

// 15 Dec 2026 review: "Add option > New sub item" in a group made a product with no name check, so
// the clash was only caught at Review and publish, where every site with the group was blocked.
test('Option groups: a new sub item with a taken name is refused in words, before anything is staged', () => {
  const { ctx, central, P } = setup();
  const milk = central.groups.find((g) => g.name === 'Milk');
  const saveWith = (name, soldAlone) => {
    const draft = groupForm(central, milk.id);
    const cat = P('Latte').category_id;
    draft.options = [...draft.options, newOptionForm(central, { id: 'o-new', name, price: '0.50', newSub: { productId: 'p-new', soldAlone, productPrice: 0.5, categoryId: soldAlone ? cat : null, tax: null } })];
    return groupSaveChanges(ctx, draft, groupEdit);
  };
  // Option only, the name of a sub item already there: use that one.
  const r1 = saveWith('oat milk', false);
  assert.deepEqual(r1.changes, []);
  assert.match(r1.words, /^"Oat milk" is already the name of a sub item in the Multi site menu\..*use the sub item that is already there\.$/);
  // Sold on its own too, the name of a product on at a site.
  const r2 = saveWith('Cola', true);
  assert.deepEqual(r2.changes, []);
  assert.match(r2.words, /^"Cola" is already the name of a product at a site this one is sold at\./);
  // A free name is staged, and publish has nothing to refuse.
  const ok = saveWith('Hazelnut syrup', false);
  assert.equal(ok.words, '');
  assert.ok(ok.changes.some((c) => c.target === 'product' && c.op === 'create' && c.after.name === 'Hazelnut syrup'));
  for (const loc of [A, B, C]) assert.deepEqual(taken(plan(central, ok.changes, loc, venues()[loc])), [], `no name block at ${loc}`);
  // Two new sub items of one name in the same save.
  const draft = groupForm(central, milk.id);
  draft.options = [...draft.options,
    newOptionForm(central, { id: 'o1', name: 'Soya', price: '0', newSub: { productId: 'n1', soldAlone: false } }),
    newOptionForm(central, { id: 'o2', name: 'soya ', price: '0', newSub: { productId: 'n2', soldAlone: false } })];
  assert.match(groupSaveChanges(ctx, draft, groupEdit).words, /^Two new sub items are both called "soya"\./);
  // The modal's own line says the same, so Add is greyed before the draft.
  assert.match(newSubItemNameWords(central, { name: 'Oat milk', soldAlone: false }), /^"Oat milk" is already the name/);
  assert.equal(newSubItemNameWords(central, { name: 'Hazelnut syrup' }), '');
  assert.equal(newSubItemNameWords(central, { name: '  ' }), '');
});

// 15 Dec 2026 review: renaming that new option only sub item in the same draft (its product sheet)
// read only its own sites, which are none until publish, so "Cola" was staged with no words and
// publish then blocked every site with the group.
for (const us of [false, true]) {
  test(`Option groups: renaming a new option only sub item to a taken name is refused on the sheet (${us ? 'US' : 'UK'})`, () => {
    const { central, P } = setup({ us });
    const milk = central.groups.find((g) => g.name === 'Milk');
    const draft = groupForm(central, milk.id);
    draft.options = [...draft.options, newOptionForm(central, { id: 'o-new', name: 'Hazelnut', price: '0.50', newSub: { productId: 'p-new', soldAlone: false, productPrice: 0.5, categoryId: null, tax: { name: 'VAT', percent: 20 } } })];
    const saved = groupSaveChanges({ live: central, eff: central }, draft, groupEdit);
    assert.equal(saved.words, '');
    const eff = applyChanges(central, saved.changes).central;
    assert.ok(eff.products.some((p) => p.id === 'p-new'), 'the new sub item is staged');
    const ctx2 = { live: central, eff };
    const cola = productUpdate(ctx2, 'p-new', { name: 'Cola', menu_name: 'Cola' });
    assert.equal(cola.change, undefined, 'not staged');
    assert.match(cola.words, /^"Cola" is already the name of a product in the Multi site menu\./);
    assert.match(productUpdate(ctx2, 'p-new', { name: 'Oat milk', menu_name: 'Oat milk' }).words, /^"Oat milk" is already the name of a sub item/);
    // A free name is still staged, and publish has nothing to refuse.
    const ok = productUpdate(ctx2, 'p-new', { name: 'Hazelnut syrup', menu_name: 'Hazelnut syrup' });
    assert.ok(ok.change, 'a free name is staged');
    for (const loc of [A, B, C]) assert.deepEqual(taken(plan(central, [...saved.changes, ok.change], loc, venues()[loc])), [], `no name block at ${loc}`);
    // A product on at sites is still checked only where it is on (Cola is on at A, B and C).
    assert.equal(productUpdate({ live: central, eff: central }, P('Latte').id, { name: 'Mocha', menu_name: 'Mocha' }).change, undefined);
  });
}

test('sizes are left out in the Multi site menu too', () => {
  const { ctx, P } = setup();
  assert.equal(centralNameClash(ctx.eff, { ...P('Large latte'), parent_product_id: P('Latte').id, name: 'Cola' }), null);
});

test('publish and Back Office read the same rule (msmPlan keeps an inline copy)', () => {
  const rows = [
    { name: 'A', menu_name: 'Hot Chick Miso Mayo ', type: 'subitem', archived: false, parent_id: null },
    { name: 'Small', menu_name: 'Small', type: 'simple', parent_id: 'p1' },
    { name: 'Spacer', menu_name: '', type: 'spacer' },
    { name: 'Gone', type: 'simple', archived: true },
    { name: 'Fries', menu_name: null, type: 'modifiable' },
    { name: '', menu_name: '', type: 'simple' },
  ];
  for (const r of rows) {
    assert.equal(inItemNameRule(r), inNameRule(r), JSON.stringify(r));
    assert.equal(itemNameKey(r), itemDisplayName(r).trim().toLowerCase(), JSON.stringify(r));
  }
});
