// 5.12.156: Next Flavour Kitchens' print menu printed 7 of its products, because the rest sit in
// sub categories. A top category now prints with its sub categories under it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildMenuPdf, expandSubCategories } from './printMenuPdf.js';
import { boardItemsByCategory } from './menuBoardSections.js';

const cats = [
  { id: 'mains', name: 'Hot Chick Mains', sort_order: 1 },
  { id: 'burgers', name: 'Signature Burgers', parent_id: 'mains', sort_order: 2 },
  { id: 'wings', name: 'Wings', parent_id: 'mains', sort_order: 1 },
  { id: 'deep', name: 'Deep', parent_id: 'wings', sort_order: 1 },
  { id: 'sides', name: 'Sides', sort_order: 2 },
  { id: 'dips', name: 'Dips', parent_id: 'sides', sort_order: 1 },
];
const items = [
  { id: 'a', name: 'Burger', cat: 'burgers', type: 'simple', price: 10 },
  { id: 'b', name: 'Wings 6', cat: 'wings', type: 'simple', price: 8 },
  { id: 'c', name: 'Ranch', cat: 'dips', type: 'subitem', sold_alone: false, price: 1 },
  { id: 'd', name: 'Big dip', cat: 'dips', type: 'subitem', sold_alone: true, price: 3 },
  { id: 'e', name: 'Deep one', cat: 'deep', type: 'simple', price: 5 },
];

describe('print menu sub categories', () => {
  it('puts each top category before its sub categories, in tree order', () => {
    const out = expandSubCategories([cats[0], cats[4]], cats);
    assert.deepEqual(out.map(k => [k.id, k._depth]), [['mains', 0], ['wings', 1], ['deep', 2], ['burgers', 1], ['sides', 0], ['dips', 1]]);
  });
  it('never loops on a parent cycle', () => {
    const loop = [{ id: 'x', parent_id: 'y' }, { id: 'y', parent_id: 'x' }];
    assert.deepEqual(expandSubCategories([loop[0]], loop).map(k => k.id), ['x', 'y']);
  });
  it('prints products in sub categories, never an option only item', () => {
    const itemsByCat = boardItemsByCategory(items);
    assert.deepEqual(itemsByCat.dips.map(i => i.id), ['d']);
    const doc = buildMenuPdf({ categoryIds: ['mains', 'sides'] }, { venueName: 'T', categories: cats, itemsByCat, currencySymbol: '$' });
    const text = doc.output();
    for (const w of ['Burger', 'Wings 6', 'Deep one', 'Big dip', 'SIGNATURE BURGERS']) assert.ok(text.includes(w), w);
    assert.ok(!text.includes('Ranch'));
    assert.ok(!text.includes('No categories with items selected'));
  });
  it('an unticked top category leaves its sub categories off too', () => {
    const doc = buildMenuPdf({ categoryIds: ['sides'] }, { venueName: 'T', categories: cats, itemsByCat: boardItemsByCategory(items), currencySymbol: '$' });
    assert.ok(!doc.output().includes('Burger'));
  });
});

describe('a top category with products only in its sub categories', () => {
  it('still prints its heading', () => {
    const doc = buildMenuPdf({ categoryIds: ['mains'] }, { venueName: 'T', categories: cats, itemsByCat: boardItemsByCategory(items), currencySymbol: '$' });
    const text = doc.output();
    assert.ok(text.includes('HOT CHICK MAINS'), 'HOT CHICK MAINS');
    assert.ok(text.includes('WINGS'), 'WINGS');
  });
});

describe('emoji in a name', () => {
  it('is left out of the printed text', async () => {
    const { printable } = await import('./printMenuPdf.js');
    assert.equal(printable('Bombay Bad Boy 🌶️ 🌶️🌶️'), 'Bombay Bad Boy');
    assert.equal(printable('Café crème'), 'Café crème');
  });
});
