import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as N from './importNotes.js';

const job = (refused, extra = {}) => ({ status: 'done', progress: { done: 20, total: 20, refused, ...extra } });

test('noteRows: the line in the file and the part of the file come from row_no', () => {
  const rows = N.noteRows(job([
    { row_no: 12, error: 'No item called Test Milk.' },
    { row_no: 1000007, error: 'The unit is not one ServOS knows.' },
    { row_no: 5000003, error: 'No POS product called Side Honey at this site.' },
    { error: 'Something with no row.' },
  ]));
  assert.deepEqual(rows[0], { row: 12, part: '', words: 'No item called Test Milk.' });
  assert.deepEqual(rows[1], { row: 7, part: 'Items', words: 'The unit is not one ServOS knows.' });
  assert.deepEqual(rows[2], { row: 3, part: 'Recipes', words: 'No POS product called Side Honey at this site.' });
  assert.deepEqual(rows[3], { row: null, part: '', words: 'Something with no row.' });
  assert.deepEqual(N.noteRows(null), []);
  assert.deepEqual(N.noteRows({ progress: { refused: 'x' } }), []);
});

test('noteLine: plain words, one full stop', () => {
  assert.equal(N.noteLine({ row: 12, part: 'Items', words: 'No item called Test Milk.' }), 'Row 12 (Items): No item called Test Milk.');
  assert.equal(N.noteLine({ row: 4, part: '', words: 'Bad unit' }), 'Row 4: Bad unit.');
  assert.equal(N.noteLine({ row: null, part: '', words: 'Odd.' }), 'Note: Odd.');
});

test('notesCountWords: says so when the database kept fewer than there were', () => {
  const fifty = Array.from({ length: 50 }, (_, i) => ({ row_no: i + 1, error: 'x' }));
  assert.equal(N.notesCountWords(job([{ row_no: 1, error: 'a' }])), '1 note.');
  assert.equal(N.notesCountWords(job([{ row_no: 1, error: 'a' }, { row_no: 2, error: 'b' }])), '2 notes.');
  assert.equal(N.notesCountWords(job(fifty, { refused_total: 73 })), 'Showing the first 50 of 73 notes.');
  assert.equal(N.notesCountWords(job(fifty)), 'Showing the first 50 notes. There may be more.');
  assert.equal(N.notesCountWords(job([])), '');
});

test('notesText and the CSV: every note, with the row', () => {
  const j = job([{ row_no: 12, error: 'No item called Test Milk.' }, { row_no: 3000002, error: 'No price.' }]);
  assert.equal(N.notesText(j, 'items.csv'), 'Notes from the import of items.csv\n2 notes.\nRow 12: No item called Test Milk.\nRow 2 (Price list): No price.');
  assert.deepEqual(N.notesCsvRows(j), [{ row: 12, part: '', words: 'No item called Test Milk.' }, { row: 2, part: 'Price list', words: 'No price.' }]);
  assert.deepEqual(N.NOTE_HEADERS.map((h) => h.label), ['Row in your file', 'Part of the file', 'What to fix']);
  assert.equal(N.notesFileName('My items 2.csv'), 'My-items-2-notes.csv');
  assert.equal(N.notesFileName(''), 'import-notes.csv');
});

const strip = fs.readFileSync(new URL('../../backoffice/sections/stock/items/ImportRunningStrip.jsx', import.meta.url), 'utf8');
test('the strip: notes open on a button, copy, download; small with no notes', () => {
  for (const w of ["'See all notes'", "'Hide the notes'", 'notes.length > 0 && open', '>Copy<', '>Download CSV<', 'downloadCsv(notesFileName(fileName), toCsv(notesCsvRows(job), NOTE_HEADERS))',
    'navigator.clipboard.writeText(notesText(job, fileName))', "job?.status === 'done' ? noteRows(job) : []", '...(notes.length ? [']) assert.ok(strip.includes(w), w);
  assert.doesNotMatch(strip, /[–—]/);
  assert.doesNotMatch(strip, /\btill\b/i);
  const rules = fs.readFileSync(new URL('./importNotes.js', import.meta.url), 'utf8');
  assert.doesNotMatch(rules, /[–—]/);
});
