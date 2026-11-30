// 5.12.162 (Peter, 30 Nov 2026: "I have created a new category called desserts catering I add a
// product it says its added but then its not there"). At a site, a product the Multi site menu runs
// has its categories set by head office (msmLock drops cat and cats), so "+ Add items" must never
// say it was added: the row says "Set by head office" and a press says where to do it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lockedItemPatch } from './msmLock.js';

const mm = readFileSync(new URL('../../backoffice/sections/MenuManager.jsx', import.meta.url), 'utf8');

test('a site cannot put a head office product into a category: the lock drops it', () => {
  const r = lockedItemPatch({ cats: ['cat-site-desserts-catering'] }, { id: 'm-1', cat: 'cat-a', cats: [] }, []);
  assert.ok(!('cats' in r.patch));
});

test('+ Add items: a head office product is shown as such and never "added"', () => {
  assert.match(mm, /const headOffice = \(item\) => \{\s*if \(!isMsmManaged\(item\.id\)\) return false;/);
  assert.match(mm, /const addToCat = \(item\) => \{\s*if \(headOffice\(item\)\) return;/);
  assert.match(mm, /const removeFromCat = \(item\) => \{\s*if \(headOffice\(item\)\) return;/);
  assert.match(mm, /isMsmManaged\(item\.id\)\s*\?\s*<span title="Run by the Multi site menu: its categories are set there"/);
});
