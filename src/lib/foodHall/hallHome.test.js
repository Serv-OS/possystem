import test from 'node:test';
import assert from 'node:assert/strict';
import { hallCuisines, hallTiles, hallSearch, kitchenInitials, hallCountWords, inkOn, kitchenMatches } from './hallHome.js';

const shut = { reopenAt: null, canOrderAhead: false };
const V = [
  { opsId: 'a', name: 'Fire Pizza', tagline: 'Wood fired sourdough', cuisine: 'Pizza', closedInfo: null },
  { opsId: 'b', name: 'Bao Bar', tagline: 'Steamed buns', cuisine: 'Asian', closedInfo: shut },
  { opsId: 'c', name: 'Taco Town', tagline: '', cuisine: 'Mexican', closedInfo: null },
  { opsId: 'd', name: 'Noodle Hut', tagline: 'Hand pulled noodles', cuisine: 'asian', closedInfo: null },
];

test('food type chips: hall order, each once, first spelling', () => {
  assert.deepEqual(hallCuisines(V), ['Pizza', 'Asian', 'Mexican']);
  assert.deepEqual(hallCuisines([{ cuisine: '' }, {}]), []);
});

test('tiles: open first, closed after; hidden when the hall hides closed; Open now drops closed', () => {
  assert.deepEqual(hallTiles(V).map((v) => v.opsId), ['a', 'c', 'd', 'b']);
  assert.deepEqual(hallTiles(V, { showClosed: false }).map((v) => v.opsId), ['a', 'c', 'd']);
  assert.deepEqual(hallTiles(V, { chip: 'open' }).map((v) => v.opsId), ['a', 'c', 'd']);
  assert.deepEqual(hallTiles(V, { chip: 'ASIAN' }).map((v) => v.opsId), ['d', 'b']);
  assert.deepEqual(hallTiles(V, { query: 'bun' }).map((v) => v.opsId), ['b']);
  assert.equal(kitchenMatches(V[0], ''), true);
});

test('hall search: kitchens and dishes across kitchens, orderable first, hidden never searched', () => {
  const rows = {
    a: [{ id: '1', name: 'Margherita', description: 'Tomato, basil', price: 10 }],
    b: [{ id: '2', name: 'Pork bao', description: 'Basil mayo', price: 6 }],
    d: [{ id: '3', name: 'Basil noodles', description: '', price: 9, soldOut: true }],
  };
  const r = hallSearch(V, rows, 'basil');
  assert.deepEqual(r.dishes.map((d) => d.row.id), ['1', '2', '3']);   // orderable first, then in hall order
  const hidden = hallSearch(V, rows, 'basil', { showClosed: false });
  assert.deepEqual(hidden.dishes.map((d) => d.row.id).sort(), ['1', '3']);
  assert.deepEqual(hallSearch(V, rows, 'taco').kitchens.map((v) => v.opsId), ['c']);
  assert.deepEqual(hallSearch(V, rows, '  '), { kitchens: [], dishes: [] });
});

test('initials, count words, readable ink', () => {
  assert.equal(kitchenInitials('Fire Pizza'), 'FP');
  assert.equal(kitchenInitials('Bao'), 'BA');
  assert.equal(kitchenInitials(''), '?');
  assert.equal(hallCountWords(V), '4 kitchens, 3 open now');
  assert.equal(hallCountWords(V.filter((v) => !v.closedInfo)), '3 kitchens, all open now');
  assert.equal(hallCountWords([V[1]]), '1 kitchen, none open right now');
  assert.equal(inkOn('#ffffff'), '#15181b');
  assert.equal(inkOn('#1d2125'), '#fff');
  assert.equal(inkOn('red'), '#fff');
});
