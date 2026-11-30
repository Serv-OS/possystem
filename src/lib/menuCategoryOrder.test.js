// 5.12.167: each menu keeps its own order of its top categories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sortCategoriesForMenu, menuCategoryOrderOf, menuById } from './menuCategoryOrder.js';
import { normaliseMenuRow } from './rowMapping.js';
import { menuRow, columnsForMenuPatch } from './menuItemWrite.js';

const cats = [
  { id: 'pizza', label: 'Sourdough Pizza', sortOrder: 3 },
  { id: 'pkg', label: 'Catering Packages', sort_order: 18 },
  { id: 'salads', label: 'Salads - Catering', sortOrder: 13 },
];

test('a menu with no order of its own orders exactly as before', () => {
  assert.deepEqual(sortCategoriesForMenu(cats, { id: 'm' }).map((c) => c.id), ['pizza', 'salads', 'pkg']);
  assert.deepEqual(sortCategoriesForMenu(cats, null).map((c) => c.id), ['pizza', 'salads', 'pkg']);
  assert.equal(menuCategoryOrderOf({ category_order: [] }), null);
});

test('Catering has its own order; the POS menu keeps the old one', () => {
  const catering = normaliseMenuRow({ id: 'cater', category_order: ['pkg', 'pizza', 'salads'] });
  const pos = normaliseMenuRow({ id: 'pos', category_order: null });
  assert.deepEqual(sortCategoriesForMenu(cats, catering).map((c) => c.id), ['pkg', 'pizza', 'salads']);
  assert.deepEqual(sortCategoriesForMenu(cats, pos).map((c) => c.id), ['pizza', 'salads', 'pkg']);
  assert.equal(menuById([pos, catering], 'cater'), catering);
});

test('a category new since the menu was ordered comes after the listed ones', () => {
  const m = { categoryOrder: ['pkg', 'pizza'] };
  assert.deepEqual(sortCategoriesForMenu(cats, m).map((c) => c.id), ['pkg', 'pizza', 'salads']);
});

test('the order is saved only on the menu changed, and never sent when the menu has none', () => {
  assert.ok(!('category_order' in menuRow({ id: 'm', name: 'POS' })), 'a database without the column still saves other menu changes');
  assert.deepEqual(columnsForMenuPatch({ categoryOrder: ['a', 'b'] }, { id: 'm', name: 'Catering', categoryOrder: ['a', 'b'] }), { category_order: ['a', 'b'] });
});

test('every screen that lists a menu\'s top categories uses the menu\'s own order', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  for (const f of ['../surfaces/POSSurface.jsx', '../surfaces/BarSurface.jsx', '../surfaces/KioskApp.jsx', '../surfaces/online/OnlineSurface.jsx', '../surfaces/catering/CateringSurface.jsx', '../surfaces/website/data/loadMenu.js', '../backoffice/sections/MenuManager.jsx']) {
    assert.match(read(f), /sortCategoriesForMenu\(/, f);
  }
  const mm = read('../backoffice/sections/MenuManager.jsx');
  assert.match(mm, /updateMenu\(selMenuId, \{ categoryOrder: ids \}\)/, 'Back Office saves the order on the menu picked');
});
