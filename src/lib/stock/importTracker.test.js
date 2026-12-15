import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as T from './importTracker.js';

beforeEach(() => T.resetImports());

const START = { queueId: 41, jobId: 'job-41', fileName: 'brakes.csv', agreedRows: 3 };

test('the import outlives the screen: kept by login, company and place until OK', () => {
  const items = T.importPlace('u1', 'org-a', 'items');
  assert.equal(items, 'u1|org-a|items');
  T.keepImport(items, START);
  // the list is closed (an item opened, another section) and shown again: the same import, every field
  assert.deepEqual(T.readImport(items), { queueId: 41, jobId: 'job-41', fileName: 'brakes.csv', agreedRows: 3 });
  assert.equal(T.readImport(items), T.readImport(items), 'the same object until it changes (a store snapshot)');
  // never shown to another login, another company, or another place
  assert.equal(T.readImport(T.importPlace('u2', 'org-a', 'items')), null);
  assert.equal(T.readImport(T.importPlace('u1', 'org-b', 'items')), null);
  assert.equal(T.readImport(T.importPlace('u1', 'org-a', 'supplier:s1')), null);
  // OK on the strip forgets it
  T.dropImport(items);
  assert.equal(T.readImport(items), null);
});

test('each supplier\'s Items tab follows its own import; a new import replaces the one before', () => {
  const s1 = T.importPlace('u1', 'org-a', 'supplier:s1');
  const s2 = T.importPlace('u1', 'org-a', 'supplier:s2');
  T.keepImport(s1, START);
  T.keepImport(s2, { queueId: 42, jobId: null, fileName: 'sysco.csv' });
  assert.equal(T.readImport(s1).queueId, 41);
  assert.deepEqual(T.readImport(s2), { queueId: 42, jobId: null, fileName: 'sysco.csv', agreedRows: 0 });
  T.keepImport(s1, { queueId: 43, fileName: 'brakes2.csv' });
  assert.equal(T.readImport(s1).queueId, 43);
  // an OK meant for the old import never drops the new one
  T.dropImport(s1, 41);
  assert.equal(T.readImport(s1).queueId, 43);
  T.dropImport(s1, 43);
  assert.equal(T.readImport(s1), null);
  assert.equal(T.readImport(s2).queueId, 42);
});

test('nothing is kept with no place or no queue id; an empty value drops', () => {
  assert.equal(T.importPlace('u1', 'org-a', ''), '');
  assert.equal(T.importPlace('u1', 'org-a', null), '');
  T.keepImport('', START);
  assert.equal(T.readImport(''), null);
  const p = T.importPlace('u1', 'org-a', 'items');
  T.keepImport(p, { fileName: 'x.csv' });
  assert.equal(T.readImport(p), null);
  T.keepImport(p, START);
  T.keepImport(p, null);
  assert.equal(T.readImport(p), null);
  assert.equal(T.importOf({ queueId: 0 })?.queueId, 0, 'queue id 0 is still an id');
});

test('the finished toast is said once, however often the strip is shown again', () => {
  const p = T.importPlace('u1', 'org-a', 'items');
  assert.equal(T.firstFinish(p, 41), true);
  assert.equal(T.firstFinish(p, 41), false, 'the list shown again: no second toast');
  assert.equal(T.firstFinish(p, 42), true, 'the next import is said');
  assert.equal(T.firstFinish(T.importPlace('u1', 'org-a', 'supplier:s1'), 41), true, 'per place');
  assert.equal(T.firstFinish('', 41), false);
  assert.equal(T.firstFinish(p, null), false);
});

test('screens listening are told of every change, and stop when they go', () => {
  const p = T.importPlace('u1', 'org-a', 'items');
  let n = 0;
  const stop = T.subscribeImports(() => { n += 1; });
  T.keepImport(p, START);
  T.dropImport(p, 99);
  assert.equal(n, 1, 'an OK for another import changes nothing');
  T.dropImport(p);
  assert.equal(n, 2);
  stop();
  T.keepImport(p, START);
  assert.equal(n, 2);
  assert.equal(typeof T.subscribeImports(null), 'function');
});

test('memory only: no browser storage, and both list screens use it', () => {
  const src = fs.readFileSync(new URL('./importTracker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/);
  const hook = fs.readFileSync(new URL('../../backoffice/sections/stock/items/useKeptImport.js', import.meta.url), 'utf8');
  assert.match(hook, /const key = importPlace\(sc\.userId, sc\.orgId, place\);/);
  assert.match(hook, /useSyncExternalStore\(subscribeImports, read, read\)/);
  for (const [f, s] of [['tracker', src], ['hook', hook]]) {
    assert.doesNotMatch(s, /[–—]/, `${f}: no long dash`);
    assert.doesNotMatch(s, /\btill\b/i, `${f}: POS, never till`);
  }
});
