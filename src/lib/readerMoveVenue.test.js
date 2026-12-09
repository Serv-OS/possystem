// 5.12.256: adding a reader that ServOS still holds at another site moves it, when Adyen says so.
// Peter, 9 Dec 2026: he moved a reader from the UK account to the US one and Add failed with
// 'duplicate key value violates unique constraint "idx_td_serial"'. "It should move it when requested."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fn = readFileSync(new URL('../../supabase/functions/adyen-terminal-admin/index.ts', import.meta.url), 'utf8');
const assign = fn.slice(fn.indexOf("if (action === 'assign')"), fn.indexOf("if (action === 'sync_gratuities')"));

test('a paired row with the same serial is looked for before the new row is written', () => {
  const held = assign.indexOf(".eq('serial_number', serial).eq('status', 'paired').limit(10)");
  const insert = assign.indexOf('device_uid: crypto.randomUUID()');
  assert.ok(held > 0 && insert > held, 'the look up comes before the insert');
});

test('Adyen decides: the old row is retired only when Adyen shows the reader on this venue\'s store', () => {
  const block = assign.slice(assign.indexOf('A READER MOVED FROM ANOTHER SITE'), assign.indexOf('device_uid: crypto.randomUUID()'));
  assert.match(block, /\/terminals\?searchQuery=\$\{encodeURIComponent\(serial\)\}/);
  assert.match(block, /String\(t\.id \|\| ''\) === terminalId/);
  assert.match(block, /storeId \|\| ''\) === String\(maa\.store_id \|\| ''\) && !!maa\.store_id/);
  const refuse = block.indexOf('if (!here)');
  const retire = block.indexOf(".update({ status: 'retired', active: false })");
  assert.ok(refuse > 0 && retire > refuse, 'the refusal comes before any write');
  assert.match(block.slice(refuse, retire), /return json\(\{ ok: false, error: 'This reader is still set up at another site/);
});

test('the old row is retired, never deleted, and only the rows that were found', () => {
  const block = assign.slice(assign.indexOf('A READER MOVED FROM ANOTHER SITE'), assign.indexOf('device_uid: crypto.randomUUID()'));
  assert.doesNotMatch(block, /\.delete\(/);
  assert.match(block, /\.in\('id', \(held \|\| \[\]\)\.map\(\(h\) => h\.id\)\)\.eq\('serial_number', serial\)\.eq\('status', 'paired'\)/);
});

test('the words a person reads: plain, no dashes, POS never till', () => {
  const words = [...assign.matchAll(/error: '([^']+)'/g)].map((m) => m[1]).filter((w) => /another site|old site/.test(w));
  assert.ok(words.length >= 1);
  for (const w of words) { assert.doesNotMatch(w, /[–—]/); assert.doesNotMatch(w, /\btill\b/i); }
});
