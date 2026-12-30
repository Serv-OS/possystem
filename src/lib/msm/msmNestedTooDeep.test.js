// Multi site menu: a nested group inside a nested group ("Then ask" two levels deep) is never
// built (30 Dec 2026). No ordering screen shows the second level. Uses the round 2 fixture: at
// Site A, Milk's "Syrup" option asks "Which syrup" next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeImport, buildCentral } from '../../../supabase/functions/_shared/msmImport.js';
import { planSite, touchedFromChanges } from '../../../supabase/functions/_shared/msmPlan.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import { checkSite } from '../../../supabase/functions/_shared/msmHealth.js';
import { centralGroups, deepChains, nestedChoices } from '../../../supabase/functions/_shared/nestedGroups.js';
import { A, ORG, idGen } from './msmFixture.js';
import { groupVenues, groupSites } from './msmGroupFixture.js';

function setup(change) {
  const v = groupVenues();
  if (change) change(v);
  const sites = groupSites(v);
  const built = buildCentral(proposeImport(sites, { idGen: idGen() }), sites, {}, { idGen: idGen('g') });
  const central = built.central;
  central.menu = { id: '99999999-0000-4000-8000-000000000001', name: 'Multi site menu', description: '', use_name_everywhere: false, refreshed_at: '2026-10-17' };
  const G = (name) => central.groups.find((g) => g.name === name);
  const O = (name, group) => central.options.find((o) => o.name === name && o.group_id === G(group).id);
  return { v, built, central, G, O };
}
const plan = (central, changes, loc, venue) => planSite({ central: applyChanges(central, changes).central, touched: touchedFromChanges(changes), locationId: loc, orgId: ORG, venue });

test('the fixture imports cleanly: one level is fine', () => {
  const { built } = setup();
  assert.equal(built.check.ok, true, JSON.stringify(built.check.problems));
});

test('publish: a second level is blocked at the site, in words', () => {
  const { v, central, G, O } = setup();
  const ch = [{ target: 'modifier_option', entity_id: O('Vanilla', 'Which syrup').id, op: 'update', after: { sub_group_id: G('Tea choice').id } }];
  const h = checkSite(plan(central, ch, A, v[A]));
  const b = h.blocking.find((x) => x.code === 'nested_too_deep');
  assert.ok(b, JSON.stringify(h.blocking));
  assert.match(b.words, /"Tea choice" opens inside "Which syrup", which already opens inside "Milk"/);
  assert.match(b.words, /on "Milk" or on "Which syrup" to nothing/, 'names both links, so the right one can be cut');
  assert.equal(h.ok, false);
});

test('publish: an ordinary change never trips the rule', () => {
  const { v, central, O } = setup();
  const ch = [{ target: 'modifier_option', entity_id: O('Vanilla', 'Which syrup').id, op: 'update', after: { price: 0.35 } }];
  const h = checkSite(plan(central, ch, A, v[A]));
  assert.ok(!h.blocking.some((x) => x.code === 'nested_too_deep'), JSON.stringify(h.blocking));
});

test('publish: a site already two levels deep is not blocked by an unrelated change', () => {
  const { v, central, O } = setup();
  // The site set this up itself, before the rule (not managed by head office).
  v[A].groups.find((g) => g.id === 'mgd-syrup').options[1].subGroupId = 'mgd-tea';
  const ch = [{ target: 'modifier_option', entity_id: O('Vanilla', 'Which syrup').id, op: 'update', after: { price: 0.35 } }];
  const h = checkSite(plan(central, ch, A, v[A]));
  assert.ok(!h.blocking.some((x) => x.code === 'nested_too_deep'), JSON.stringify(h.blocking));
});

test('import: a site two levels deep is refused, naming that site', () => {
  const { built } = setup((v) => { v[A].groups.find((g) => g.id === 'mgd-syrup').options[0].subGroupId = 'mgd-tea'; });
  assert.equal(built.check.ok, false);
  const p = built.check.problems.find((x) => /opens inside/.test(x.words));
  assert.ok(p, JSON.stringify(built.check.problems));
  assert.equal(p.location_id, A);
  assert.match(p.words, /Set the nested group on "Which syrup" to None at this site/);
});

test('a removed option or group never counts (no false blocks)', () => {
  const { central, G, O } = setup();
  const vanilla = O('Vanilla', 'Which syrup');
  const ch = [{ target: 'modifier_option', entity_id: vanilla.id, op: 'update', after: { sub_group_id: G('Tea choice').id, archived: true } }];
  const after = applyChanges(central, ch).central;
  assert.equal(deepChains(centralGroups(after)).length, 0, 'the removed option asks nothing');
  assert.equal(nestedChoices(centralGroups(after), G('Which syrup').id).blocked, true, 'Which syrup is still asked by Milk');
  const archivedGroup = { ...after, groups: after.groups.map((g) => (g.id === G('Milk').id ? { ...g, archived: true } : g)) };
  assert.equal(nestedChoices(centralGroups(archivedGroup), G('Which syrup').id).blocked, false, 'a removed group asks nothing next');
});

test('import: a site\'s own chain that only ends on a group that comes in is left alone', () => {
  const { built } = setup((v) => {
    v[A].groups.push(
      { id: 'own-p', location_id: A, name: 'Own P', min: 0, max: 1, selection_type: 'single', sort_order: 9, options: [{ id: 'op1', name: 'Go', price: 0, subGroupId: 'own-c' }] },
      { id: 'own-c', location_id: A, name: 'Own C', min: 0, max: 1, selection_type: 'single', sort_order: 10, options: [{ id: 'oc1', name: 'Then', price: 0, subGroupId: 'mgd-tea' }] },
    );
  });
  assert.equal(built.check.ok, true, JSON.stringify(built.check.problems));
});
