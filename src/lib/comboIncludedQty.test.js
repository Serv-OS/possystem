// 5.12.178: an included step says how many of each ("2 x Leek"), on the POS and the online sheet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { includedRows } from './combo.js';

test('plain units of one product are one row with their count; a unit with add ons is its own 1 x', () => {
  const picks = [
    { key: 'a', entryId: 'leek' }, { key: 'b', entryId: 'leek' }, { key: 'c', entryId: 'marg' },
    { key: 'd', entryId: 'leek', mods: [{ label: 'Extra cheese' }] }, { key: 'e', entryId: 'marg', notes: 'well done' },
  ];
  assert.deepEqual(includedRows(picks).map((r) => [r.pick.key, r.qty]), [['a', 2], ['c', 1], ['d', 1], ['e', 1]]);
  assert.deepEqual(includedRows(null), []);
});

test('both screens show the count', () => {
  const pos = readFileSync(new URL('../components/ComboFlow.jsx', import.meta.url), 'utf8');
  assert.ok(pos.includes('includedRows(mine).map((r) => pickRow(r.pick, { fixed: true, qty: r.qty }))'));
  assert.ok(pos.includes('{qty} x</span>'));
  const web = readFileSync(new URL('../surfaces/online/OnlineComboSheet.jsx', import.meta.url), 'utf8');
  assert.ok(web.includes('includedRows(mine).map(({ pick: p, qty }) =>'));
  assert.ok(web.includes('{qty} x</span>'));
});
