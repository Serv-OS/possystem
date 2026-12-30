// One level of nested option groups, never two (30 Dec 2026). Every ordering screen shows one
// level only, so the Back Office and the Multi site menu must not let a second level be built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  groupsThatOpen, groupsOpened, nestedChoices, deepChains, nestingOk, wouldNestTooDeep,
  centralGroups, chainWords, NESTED_WORDS, opensGroupId,
} from '../../supabase/functions/_shared/nestedGroups.js';

// The meal case from the support ticket: Meal opens Drink, each drink opens Dessert.
const meal = { id: 'meal', name: 'Make it a meal', options: [{ id: 'm1', name: 'Make it a meal!', subGroupId: 'drink' }] };
const drink = { id: 'drink', name: 'Included Drink', options: [{ id: 'd1', name: 'Cola' }, { id: 'd2', name: 'Water' }] };
const dessert = { id: 'dessert', name: 'Cheeky Dessert?', options: [{ id: 'x1', name: 'Brownie' }] };
const sauce = { id: 'sauce', name: 'Sauce', options: [{ id: 's1', name: 'Mayo' }] };
const base = [meal, drink, dessert, sauce];

test('an option link reads from the Back Office and the Multi site menu shapes', () => {
  assert.equal(opensGroupId({ subGroupId: 'a' }), 'a');
  assert.equal(opensGroupId({ sub_group_id: 'b' }), 'b');
  assert.equal(opensGroupId({}), null);
  assert.equal(opensGroupId(null), null);
});

test('who opens and who is opened', () => {
  assert.deepEqual([...groupsThatOpen(base)], ['meal']);
  assert.deepEqual([...groupsOpened(base)], ['drink']);
});

test('rule 2: a group opened by another group may open nothing', () => {
  const r = nestedChoices(base, 'drink');
  assert.equal(r.blocked, true);
  assert.deepEqual(r.choices, []);
});

test('rule 1: a group that opens a group is never offered as a nested group', () => {
  const r = nestedChoices(base, 'sauce');
  assert.equal(r.blocked, false);
  const ids = r.choices.map((g) => g.id);
  assert.ok(!ids.includes('meal'), 'meal opens drink, so it cannot be nested');
  assert.ok(!ids.includes('sauce'), 'never itself');
  assert.deepEqual(ids.sort(), ['dessert', 'drink']);
});

test('the top group can still open more groups that open nothing', () => {
  const r = nestedChoices(base, 'meal');
  assert.equal(r.blocked, false);
  assert.deepEqual(r.choices.map((g) => g.id).sort(), ['dessert', 'drink', 'sauce']);
});

test('setting a drink to open the dessert is refused (two deep)', () => {
  assert.equal(wouldNestTooDeep(base, 'drink', 'd1', 'dessert'), true);
});

test('pointing a group at one that already opens a group is refused', () => {
  assert.equal(wouldNestTooDeep(base, 'sauce', 's1', 'meal'), true);
});

test('one level is fine, and clearing a link is always fine', () => {
  assert.equal(wouldNestTooDeep(base, 'meal', 'm1', 'dessert'), false);
  assert.equal(wouldNestTooDeep(base, 'sauce', 's1', 'dessert'), false);
  assert.equal(wouldNestTooDeep(base, 'drink', 'd1', null), false);
});

test('an old chain two deep is listed, and never blocks an unrelated edit', () => {
  const old = [meal, { ...drink, options: drink.options.map((o) => ({ ...o, subGroupId: 'dessert' })) }, dessert, sauce];
  const chains = deepChains(old);
  assert.equal(chains.length, 1, 'one chain, not one per drink');
  assert.deepEqual([chains[0].parentId, chains[0].childId, chains[0].grandId], ['meal', 'drink', 'dessert']);
  assert.equal(nestingOk(old), false);
  assert.equal(chainWords(chains[0]), '"Cheeky Dessert?" opens inside "Included Drink", which already opens inside "Make it a meal".');
  assert.equal(wouldNestTooDeep(old, 'sauce', 's1', 'dessert'), false, 'a new one level link elsewhere is fine');
});

test('two groups that open each other are a chain two deep, and cannot be built', () => {
  const a = { id: 'a', name: 'Test 1', options: [{ id: 'a1', subGroupId: 'b' }] };
  const b = { id: 'b', name: 'Test 2', options: [{ id: 'b1' }] };
  assert.equal(wouldNestTooDeep([a, b], 'b', 'b1', 'a'), true);
  assert.equal(nestedChoices([a, b], 'b').blocked, true);
});

test('a link to a group that does not exist, or to itself, never counts', () => {
  const g = [{ id: 'a', name: 'A', options: [{ id: 'a1', subGroupId: 'gone' }, { id: 'a2', subGroupId: 'a' }] }];
  assert.equal(groupsThatOpen(g).size, 0);
  assert.equal(deepChains(g).length, 0);
});

test('Multi site menu rows are put back together by group', () => {
  const central = {
    groups: [{ id: 'g1', name: 'Meal' }, { id: 'g2', name: 'Drink' }, { id: 'g3', name: 'Dessert' }],
    options: [{ id: 'o1', group_id: 'g1', sub_group_id: 'g2' }, { id: 'o2', group_id: 'g2', sub_group_id: 'g3' }],
  };
  const gs = centralGroups(central);
  assert.equal(gs.length, 3);
  assert.equal(deepChains(gs).length, 1);
  assert.equal(nestedChoices(gs, 'g2').blocked, true);
});

test('the words say what to do', () => {
  assert.match(NESTED_WORDS.refused, /variants/);
  assert.match(NESTED_WORDS.hidden, /variants/);
  assert.match(NESTED_WORDS.cantOpen, /opens inside another group/);
});

test('the Back Office menu editor offers only allowed groups and refuses a second level', () => {
  const src = readFileSync(new URL('../backoffice/sections/MenuManager.jsx', import.meta.url), 'utf8');
  assert.match(src, /nest\.choices\.map\(/);
  assert.doesNotMatch(src, /\(groups\|\|\[\]\)\.filter\(g=>g\.id!==sel\.id\)\.map\(g=><option/, 'the old list offered every group');
  assert.match(src, /wouldNestTooDeep\(groups\|\|\[\], selId, oid, patch\.subGroupId\)/);
  assert.match(src, /NESTED_WORDS\.hidden/);
});

test('the Multi site menu sheet offers only allowed groups and refuses a second level', () => {
  const src = readFileSync(new URL('../backoffice/sections/msm/MsmGroupSheet.jsx', import.meta.url), 'utf8');
  assert.match(src, /const otherGroups = nest\.choices\.filter/);
  assert.match(src, /NESTED_WORDS\.refused/);
});

test('the Multi site menu import and bring in refuse a second level', () => {
  const imp = readFileSync(new URL('../../supabase/functions/_shared/msmImport.js', import.meta.url), 'utf8');
  assert.match(imp, /deepChains\(listOf\(s\.raw\?\.groups\)/, 'judged on each site\'s own groups');
  assert.equal((imp.match(/siteDeepProblems\(/g) || []).length, 3, 'defined once, used by import and by the refresh');
  const planner = readFileSync(new URL('../../supabase/functions/_shared/msmPlan.js', import.meta.url), 'utf8');
  assert.match(planner, /problem\('nested_too_deep', 'block'/, 'publish blocks it at the site');
  const bring = readFileSync(new URL('./msm/msmBringIn.js', import.meta.url), 'utf8');
  assert.equal((bring.match(/= tooDeepWords\(central, changes\)/g) || []).length, 2);
});
