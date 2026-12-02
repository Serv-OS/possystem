import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge86, stockRowNeeds86Refresh } from './eightySixSync.js';

test('5.12.196: a new count on an item greyed out here reads the 86 list again', () => {
  assert.equal(stockRowNeeds86Refresh(['a'], { item_id: 'a', remaining: 5 }), true);
  assert.equal(stockRowNeeds86Refresh(['a'], { item_id: 'a', remaining: 0 }), false);
  assert.equal(stockRowNeeds86Refresh([], { item_id: 'a', remaining: 5 }), false);
  assert.equal(stockRowNeeds86Refresh(['a'], null), false);
});

test('5.12.196: the 86 list read again: a removed 86 goes, a sold out count stays, a new 86 comes', () => {
  // b was taken off on another POS and now has a count of 4; c is sold out by its count; d was 86'd elsewhere.
  const out = merge86(['a', 'b', 'c'], { b: { par: 4, remaining: 4 }, c: { par: 2, remaining: 0 } }, ['a', 'd']);
  assert.deepEqual(out.sort(), ['a', 'c', 'd']);
  assert.deepEqual(merge86([], {}, []), []);
});
