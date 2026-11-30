// comboIncluded.test.js: the "Included items" step of a Combo (5.12.176).
// Peter, 30 Nov 2026: "Build a stage that just says included items. They cannot be removed, but then
// you can choose if they can be added to from their modifiers ... customers can't add or remove, it
// just is the package, and the items go to the KDS, printer etc."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normaliseStep, comboStepsOf, comboColumnValue, stepIncluded, fixedAnswer, startingPicks, comboIsFixed,
  tapEntry, untapEntry, canPick, comboMissing, comboUnsellable, comboWarnings, comboTotal, entryAsIs,
  stepPickNeeds, stepOpensOptions, stepWithForm, stepForm, stepSentence, stepNeedWords, mapStepProducts,
  unmetSteps, stepNeeds, selfPickAllergens, INCLUDED_MAX,
} from './combo.js';
import { comboOrderLines, comboPosContext } from './comboLines.js';
import { readFileSync } from 'node:fs';

const row = (id, name, price, cat, extra = {}) => ({ id, name, menuName: name, kitchenName: name, receiptName: name, type: 'simple', pricing: { base: price }, price, cat, archived: false, allergens: [], ...extra });
const CATS = [{ id: 'c-food', label: 'Food', defaultCourse: 1 }, { id: 'c-pk', label: 'Packages', defaultCourse: 1 }];
const MENU = [
  row('p-marg', 'Margherita', 16, 'c-food', { kitchenName: 'MARG' }),
  row('b-garlic', 'Garlic Bread', 8, 'c-food'),
  row('s-caesar', 'Caesar Salad', 45, 'c-food', { type: 'modifiable', assignedModifierGroups: [{ groupId: 'g-protein' }], allergens: ['egg'] }),
  row('w', 'Wings', 0, 'c-food', { type: 'variants' }),
  row('w-s', 'Small', 9, 'c-food', { parentId: 'w' }),
];
const GROUPS = [{ id: 'g-protein', name: 'Add Protein?', min: 0, max: 1, selectionType: 'single', options: [{ id: 'o-ch', name: 'Chicken', price: 8 }] }];
const INCL = { id: 'inc', name: 'Included items', included: true, products: [{ itemId: 'p-marg', qty: 2 }, { itemId: 'b-garlic' }, { itemId: 's-caesar', addOns: true }] };
const PICK = { id: 'pick', name: 'Pick a drink', selectionType: 'single', min: 1, max: 1, pricing: 'set', products: [{ itemId: 'b-garlic' }] };
const PKG = row('c-pkg', 'Party Package', 99, 'c-pk', { type: 'combo', combo: { v: 1, steps: [INCL] } });
const ALL = [...MENU, PKG];
const ctxOf = (extra = {}) => comboPosContext({ item: PKG, menuItems: ALL, modifierGroupDefs: GROUPS, ...extra });
let n = 0;
const newPick = (stepId, entryId) => ({ key: `k${++n}`, stepId, entryId, itemId: entryId, mods: [], notes: '', answers: null, configured: false });

test('an included step: fixed products with quantities, part of the set price, stored as an exact quantity step', () => {
  const s = normaliseStep(INCL);
  assert.equal(stepIncluded(s), true);
  assert.equal(s.selectionType, 'quantity');
  assert.equal(s.pricing, 'set');
  assert.equal(s.min, 4);
  assert.equal(s.max, 4);
  assert.deepEqual(s.products, [{ itemId: 'p-marg', bump: 0, qty: 2 }, { itemId: 'b-garlic', bump: 0, qty: 1 }, { itemId: 's-caesar', bump: 0, qty: 1, addOns: true }]);
  // Saved and read back the same; bumps and own prices can never sneak in.
  const back = comboStepsOf(comboColumnValue([{ ...INCL, pricing: 'own', products: [{ itemId: 'p-marg', qty: 2, bump: 5 }] }]));
  assert.deepEqual(back[0].products, [{ itemId: 'p-marg', bump: 0, qty: 2 }]);
  assert.equal(back[0].pricing, 'set');
  // The same product twice adds up; quantities are capped so a step never holds more than 98.
  assert.equal(normaliseStep({ included: true, products: [{ itemId: 'a', qty: 3 }, { itemId: 'a', qty: 2 }] }).products[0].qty, 5);
  assert.equal(normaliseStep({ included: true, products: [{ itemId: 'a', qty: 500 }, { itemId: 'b', qty: 5 }] }).max, INCLUDED_MAX);
  assert.equal(stepSentence(s), 'Always in the package. Nobody chooses, adds or removes them.');
  assert.equal(stepNeedWords(s, []), 'Included');
});

test('old steps read exactly as before (no included key, no qty)', () => {
  const s = normaliseStep(PICK);
  assert.deepEqual(s, { id: 'pick', name: 'Pick a drink', selectionType: 'single', min: 1, max: 1, pricing: 'set', products: [{ itemId: 'b-garlic', bump: 0 }] });
  assert.equal(entryAsIs(s, 'b-garlic'), false);
  assert.equal(entryAsIs({ ...s, asIs: true }, 'b-garlic'), true);
});

test('the package fills itself; nothing can be added or taken off', () => {
  const ctx = ctxOf();
  const s = normaliseStep(INCL);
  assert.deepEqual(fixedAnswer(s, ctx), ['p-marg', 'p-marg', 'b-garlic', 's-caesar']);
  const picks = startingPicks([s], ctx, newPick);
  assert.equal(picks.length, 4);
  assert.equal(canPick(s, picks, 'p-marg'), false);
  assert.equal(tapEntry(s, picks, 'p-marg', newPick), picks);
  assert.equal(untapEntry(s, picks, 'p-marg'), picks);
  assert.equal(comboMissing([s], picks, ctx), null);
  // Taking one off by hand (a tampered list) is refused.
  assert.match(comboMissing([s], picks.slice(1), ctx), /Included items/);
  // The allergen warning covers included products before anybody taps anything.
  assert.deepEqual(selfPickAllergens(PKG, { ...ctx }), ['egg']);
});

test('add ons: only the products ticked open their own options; required options never block one that is not', () => {
  const s = normaliseStep(INCL);
  const ctx = ctxOf();
  assert.equal(entryAsIs(s, 'p-marg'), true);
  assert.equal(entryAsIs(s, 's-caesar'), false);
  assert.equal(stepOpensOptions(s, ctx.rowsById.get('s-caesar'), ctx), true);
  assert.equal(stepOpensOptions(s, ctx.rowsById.get('p-marg'), { ...ctx, hasOptions: () => true }), false);
  const must = { ...ctx, requiresAnswers: () => true };
  assert.equal(stepPickNeeds(s, newPick('inc', 'p-marg'), must), null);
  assert.equal(stepPickNeeds(s, newPick('inc', 's-caesar'), must), 'options');
  // A package with an add on item opens on the POS so staff can add them; without, it is one tap.
  assert.equal(comboIsFixed([s], ctx), false);
  assert.equal(comboIsFixed([{ ...INCL, products: [{ itemId: 'p-marg', qty: 2 }] }], ctx), true);
});

test('real lines: each included unit is its own kitchen line at 0.00, an add on charges on top', () => {
  const ctx = ctxOf();
  const steps = comboStepsOf(PKG.combo);
  const picks = startingPicks(steps, ctx, newPick).map((p) => (p.entryId === 's-caesar' ? { ...p, mods: [{ id: 'o-ch', name: 'Chicken', label: 'Chicken', price: 8 }], configured: true } : p));
  let u = 0;
  const { lines } = comboOrderLines({ item: PKG, comboId: 'cb1', picks, setPrice: 99, priceOf: (r) => r.pricing.base, uid: () => `u${++u}`, menuItems: ALL, menuCategories: CATS, taxRates: [] });
  assert.equal(lines.length, 5);
  const [parent, ...kids] = lines;
  assert.equal(parent.noKitchen, true);
  assert.equal(parent.price, 99);
  assert.deepEqual(kids.map((l) => l.name), ['Margherita', 'Margherita', 'Garlic Bread', 'Caesar Salad']);
  assert.ok(kids.every((l) => !l.noKitchen && l.comboRole === 'pick' && l.comboId === 'cb1'));
  assert.equal(kids[0].kitchenName, 'MARG');
  assert.deepEqual(kids.map((l) => l.price), [0, 0, 0, 8]);
  assert.equal(kids[3].mods[0].label, 'Chicken');
  assert.deepEqual(comboTotal({ setPrice: 99, steps, picks, rowsById: ctx.rowsById, priceOf: (r) => r.pricing.base }), { setPrice: 99, extras: 8, total: 107 });
});

test('cannot be made: an included product 86d, short on its daily count, or with a variant to ask', () => {
  assert.match(comboUnsellable(PKG, ctxOf({ eightySixIds: ['b-garlic'] })), /Garlic Bread/);
  assert.match(comboUnsellable(PKG, ctxOf({ dailyCounts: { 'p-marg': { remaining: 1 } } })), /not enough Margherita/);
  assert.equal(comboUnsellable(PKG, ctxOf({ dailyCounts: { 'p-marg': { remaining: 2 } } })), null);
  const sized = { ...PKG, combo: { v: 1, steps: [{ ...INCL, products: [{ itemId: 'w' }] }] } };
  assert.match(comboUnsellable(sized, comboPosContext({ item: sized, menuItems: [...MENU, sized] })), /variants/);
  const rowsById = new Map([...MENU, sized].map((r) => [r.id, r]));
  const w = comboWarnings(sized, { rowsById, sizesOf: (id) => MENU.filter((r) => r.parentId === id) });
  assert.ok(w.some((x) => x.level === 'stop' && /variants/.test(x.words)));
  // An archived included product stops the Combo (in a choice step it is only a note).
  const gone = new Map([...MENU.map((r) => [r.id, r.id === 'b-garlic' ? { ...r, archived: true } : r])]);
  assert.ok(comboWarnings(PKG, { rowsById: gone }).some((x) => x.level === 'stop' && /archived/.test(x.words)));
});

test('the editor form: switching to Included and back', () => {
  const inc = stepWithForm(PICK, { choice: 'included' });
  assert.equal(stepIncluded(inc), true);
  assert.equal(stepForm(inc).choice, 'included');
  assert.deepEqual(inc.products, [{ itemId: 'b-garlic', bump: 0, qty: 1 }]);
  const back = stepWithForm({ ...INCL }, { choice: 'multiple', max: 3 });
  assert.equal(stepIncluded(back), false);
  assert.equal(back.selectionType, 'multiple');
  assert.ok(back.products.every((p) => p.qty === undefined && p.addOns === undefined));
});

test('Multi site menu: quantities and add ons ride along; every included product must be at the site', () => {
  const { steps } = mapStepProducts([INCL], (id) => `site-${id}`);
  assert.deepEqual(steps[0].products, [{ itemId: 'site-p-marg', bump: 0, qty: 2 }, { itemId: 'site-b-garlic', bump: 0, qty: 1 }, { itemId: 'site-s-caesar', bump: 0, qty: 1, addOns: true }]);
  assert.equal(steps[0].included, true);
  assert.equal(stepNeeds(INCL), 3);
  assert.equal(unmetSteps([INCL], (id) => id !== 'b-garlic').length, 1);
});

test('the server copy is the same file, and the public order SQL reads an included step as an exact quantity step', () => {
  const a = readFileSync(new URL('./combo.js', import.meta.url), 'utf8').split('\n').slice(1).join('\n');
  const b = readFileSync(new URL('../../supabase/functions/_shared/combo.js', import.meta.url), 'utf8').split('\n').slice(1).join('\n');
  assert.equal(a, b);
  // What the database stores: selectionType quantity, min = max = the units, pricing set, bump 0.
  const saved = comboColumnValue([INCL]).steps[0];
  assert.equal(saved.selectionType, 'quantity');
  assert.equal(saved.max, 4);
  assert.ok(saved.products.every((p) => p.bump === 0));
});
