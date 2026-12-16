import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databaseWords, saidError, saidProblems } from './databaseWords.js';
import { callSave } from './companyData.js';

// Every line the live database can say with tick in it (read from the live functions, 16 Dec 2026).
const LIVE = [
  ['Tick sites on the Sites tab.', 'Check the boxes for the sites on the Sites tab.'],
  ['Tick at least one site.', 'Check at least one site.'],
  ['Tick at least one item.', 'Check at least one item.'],
  ['Flour is not on at Sandy. Tick it there first.', 'Flour is not on at Sandy. Check its box there first.'],
  ['That tick is from an earlier day.', 'That was checked off on an earlier day.'],
  ['A site cannot be ticked and unticked at once.', 'A site cannot be checked and unchecked at once.'],
  ["US Foods cannot deliver to Sandy yet. Tick Sandy on the supplier's Sites tab first.", "US Foods cannot deliver to Sandy yet. Switch Sandy on in the supplier's Sites tab first."],
  ['Tick today or yesterday only.', 'Check off today or yesterday only.'],
  ['Tick the recipe on at this site first.', 'Switch the recipe on at this site first.'],
  ['US Foods accepts price changes, so it has no agreed prices. Untick Accept price changes on the supplier first, or leave Agreed until and Allowed difference empty.', 'US Foods accepts price changes, so it has no agreed prices. Uncheck Accept price changes on the supplier first, or leave Agreed until and Allowed difference empty.'],
  ['US Foods is new in this file, so it has no agreed prices yet. Import the file with Agreed until and Allowed difference empty first. Then untick Accept price changes on the supplier and import the terms.', 'US Foods is new in this file, so it has no agreed prices yet. Import the file with Agreed until and Allowed difference empty first. Then uncheck Accept price changes on the supplier and import the terms.'],
];

test('every line the database says with tick in it reads check, and a name is never changed', () => {
  for (const [said, shown] of LIVE) assert.equal(databaseWords(said), shown);
  for (const same of ['Tick Tock Tea is not here.', 'Give the recipe a name.', '', null, undefined]) assert.equal(databaseWords(same), same);
  assert.equal(databaseWords('Tick Tock Tea is not on at Sandy. Tick it there first.'), 'Tick Tock Tea is not on at Sandy. Check its box there first.');
});

test('a refused save shows the new words and keeps its code', async () => {
  const client = { rpc: async () => ({ data: null, error: { message: 'Tick at least one site.', code: '22023' } }) };
  const r = await callSave(client, 'stock_save_item', {});
  assert.deepEqual([r.error.message, r.error.code], ['Check at least one site.', '22023']);
  assert.deepEqual(saidProblems({ rows: [{ row_no: 1, problem: LIVE[3][0] }, { row_no: 2 }], next: 5 }), { rows: [{ row_no: 1, problem: LIVE[3][1] }, { row_no: 2 }], next: 5 });
  assert.equal(saidError(null), null);
  assert.equal(saidProblems(null), null);
});
