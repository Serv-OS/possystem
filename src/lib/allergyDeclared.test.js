// src/lib/allergyDeclared.test.js (5.12.282): the allergies selected on the POS reach the kitchen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanAllergy, allergyWords, joinAllergy, allergyLine, allergyLines } from './allergyDeclared.js';
import { buildTicketMeta, ticketMeta, ticketView } from './kds/kdsTicket.js';
import { buildKitchenTicketDoc, buildItemStickerDoc } from './printDoc.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const DEFS = [{ id: 'gluten', label: 'Gluten' }, { id: 'milk', label: 'Milk' }, { id: 'nuts', label: 'Tree nuts' }];
const text = (doc) => JSON.stringify(doc);

test('the words: labels in upper case, once each, in order', () => {
  assert.deepEqual(allergyWords(['milk', 'gluten', 'milk'], DEFS), ['MILK', 'GLUTEN']);
  assert.deepEqual(allergyWords(['sesame'], DEFS), ['SESAME'], 'an id with no label is shown as it is');
  assert.deepEqual(allergyWords(null, DEFS), []);
  assert.deepEqual(cleanAllergy(['  tree   nuts ', '', null, 'TREE NUTS']), ['TREE NUTS']);
  assert.equal(allergyLine(['Gluten', 'Milk']), 'ALLERGY: GLUTEN, MILK');
  assert.equal(allergyLine([]), '');
});

test('a table keeps what it was sent with: a later round still warns when the POS selection was cleared', () => {
  assert.deepEqual(joinAllergy(['GLUTEN'], []), ['GLUTEN']);
  assert.deepEqual(joinAllergy(['GLUTEN'], ['MILK', 'GLUTEN']), ['GLUTEN', 'MILK']);
  assert.deepEqual(joinAllergy(undefined, undefined), []);
});

test('long lists are cut to the paper width, never losing a word', () => {
  const lines = allergyLines(['Gluten', 'Milk', 'Tree nuts', 'Sesame', 'Shellfish'], 21);
  assert.ok(lines.length >= 2);
  assert.ok(lines.every((l) => l.length <= 21));
  assert.equal(lines.join(' '), 'ALLERGY: GLUTEN, MILK, TREE NUTS, SESAME, SHELLFISH');
  assert.deepEqual(allergyLines([], 21), []);
});

test('the ticket: no allergy means no key at all (every existing ticket is unchanged); with one it survives the round trip', () => {
  const plain = buildTicketMeta({ channel: 'till', orderType: 'takeaway' });
  assert.equal('allergy' in plain, false);
  const meta = buildTicketMeta({ channel: 'table', isTable: true, allergy: ['Gluten', 'Milk'] });
  assert.deepEqual(meta.allergy, ['GLUTEN', 'MILK']);
  // Written to the database and read back on another screen.
  assert.deepEqual(ticketMeta({ meta: JSON.parse(JSON.stringify(meta)) }).allergy, ['GLUTEN', 'MILK']);
  assert.deepEqual(ticketView({ id: 't1', meta, items: [] }).allergy, ['GLUTEN', 'MILK']);
  assert.deepEqual(ticketView({ id: 't2', meta: plain, items: [] }).allergy, []);
});

test('the paper: the kitchen ticket and the label say ALLERGY; without one they are byte for byte as before', () => {
  const base = { table: '4', server: 'Sam', covers: 2, centreName: 'Kitchen', items: [{ name: 'Margherita', qty: 1, mods: [] }], sentAt: 1796940000000 };
  const without = buildKitchenTicketDoc(base);
  assert.deepEqual(buildKitchenTicketDoc({ ...base, allergy: [] }), without);
  assert.deepEqual(buildKitchenTicketDoc({ ...base, allergy: null }), without);
  const withIt = text(buildKitchenTicketDoc({ ...base, allergy: ['GLUTEN', 'MILK'] }));
  assert.match(withIt, /ALLERGY: GLUTEN,/);
  assert.match(withIt, /MILK/);
  const item = withIt.toLowerCase().indexOf('margherita');
  assert.ok(item > 0, 'the item is on the ticket');
  assert.ok(withIt.indexOf('ALLERGY') < item, 'before any item');
  const label = { meta: buildTicketMeta({ channel: 'till', orderType: 'takeaway', allergy: ['NUTS'] }), table: 'takeaway', centreName: 'Labels', item: { name: 'Latte', qty: 1 }, index: 1, total: 1, sentAt: 1796940000000 };
  assert.match(text(buildItemStickerDoc(label)), /ALLERGY: NUTS/, 'read from the ticket meta when not passed');
  assert.doesNotMatch(text(buildItemStickerDoc({ ...label, meta: buildTicketMeta({ channel: 'till' }) })), /ALLERGY/);
});

test('the wiring: POS sends only (table, walk in, bar round), the table remembers, both printers and the KDS show it', () => {
  const store = read('src/store/index.js');
  assert.match(store, /const tableAllergy = joinAllergy\(session\?\.allergy, allergyWords\(get\(\)\.allergens, ALLERGEN_DEFS\)\);/);
  assert.match(store, /session:\{\.\.\.t\.session, \.\.\.\(tableAllergy\.length \? \{ allergy: tableAllergy \} : \{\}\), items, firedCourses,/, 'kept on the table for its later rounds');
  assert.equal((store.match(/allergy: allergyWords\(get\(\)\.allergens, ALLERGEN_DEFS\)/g) || []).length, 2, 'walk in and bar round');
  assert.equal((store.match(/allergy: job\.meta\?\.allergy \|\| null,/g) || []).length, 2, 'the label and the kitchen ticket');
  // Online, kiosk and delivery orders never inherit whatever happens to be selected on a POS.
  const routed = store.slice(store.indexOf('const _kdsMeta = buildTicketMeta({'), store.indexOf('const _kdsMeta = buildTicketMeta({') + 700);
  assert.doesNotMatch(routed, /allergens/);
  const card = read('src/surfaces/kds/KdsTicketCard.jsx');
  assert.equal((card.match(/<AllergyBanner view=\{view\}/g) || []).length, 2, 'the tile and the opened ticket');
  assert.match(card, /role="alert"/);
});
