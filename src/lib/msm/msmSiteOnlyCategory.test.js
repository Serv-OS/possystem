// 5.12.166: a site's own category (not run by the Multi site menu) is marked "This site only".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setMsmManaged, msmSiteOnlyCategory, resetMsmManagedForTest } from './msmManaged.js';

test('only a site in a Multi site menu marks its own categories', () => {
  resetMsmManagedForTest();
  assert.equal(msmSiteOnlyCategory('cat-own'), false, 'a site in no Multi site menu marks nothing');
  setMsmManaged('loc', new Map(), null, true, new Map([['menu-pos', { role: 'main', name: 'POS' }]]), new Set(['cat-group']));
  assert.equal(msmSiteOnlyCategory('cat-own'), true);
  assert.equal(msmSiteOnlyCategory('cat-group'), false);
  resetMsmManagedForTest();
});

test('the category list shows the mark on top and sub categories', () => {
  const mm = readFileSync(new URL('../../backoffice/sections/MenuManager.jsx', import.meta.url), 'utf8');
  assert.equal((mm.match(/data-testid="category-site-only"/g) || []).length, 2);
});
