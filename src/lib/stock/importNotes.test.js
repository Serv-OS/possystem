import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as N from './importNotes.js';
import { IMPORT_KINDS } from './itemListRules.js';
import { KIND_BLOCK } from './importMappers.js';

const job = (refused, extra = {}) => ({ status: 'done', progress: { done: 20, total: 20, refused, ...extra } });
const names = { 'site-p': 'Provo', 'site-s': 'Sandy' };
const siteName = (id) => names[id] || '';

test('the part of the file is said in the import screen\'s own words, from one list', () => {
  for (const k of IMPORT_KINDS) assert.equal(N.PART_WORDS[KIND_BLOCK[k.kind] / 1000000], k.label, k.kind);
  assert.equal(N.PART_WORDS[6], 'Unit bridges', 'never "Unit links"');
  assert.equal(N.PART_WORDS[3], 'Supplier items and prices');
  assert.equal(N.PART_WORDS[1], 'Stock items');
});

test('noteRows: the line in the file, the part of the file, and the site of a note about one site', () => {
  const rows = N.noteRows(job([
    { row_no: 12, error: 'No item called Test Milk.' },
    { row_no: 1000007, error: 'The unit is not one ServOS knows.' },
    { row_no: 5000003, location_id: 'site-p', error: 'No POS product called Side Honey at this site.' },
    { row_no: 5000003, location_id: 'site-x', error: 'No POS product called Side Honey at this site.' },
    { error: 'Something with no row.' },
  ]), { siteName });
  assert.deepEqual(rows[0], { row: 12, part: '', site: '', words: 'No item called Test Milk.' });
  assert.deepEqual(rows[1], { row: 7, part: 'Stock items', site: '', words: 'The unit is not one ServOS knows.' });
  assert.deepEqual(rows[2], { row: 3, part: 'Recipes', site: 'Provo', words: 'No POS product called Side Honey at this site.' });
  assert.deepEqual(rows[3], { row: 3, part: 'Recipes', site: 'another site', words: 'No POS product called Side Honey at this site.' }, 'a site this login cannot see is still a site');
  assert.deepEqual(rows[4], { row: null, part: '', site: '', words: 'Something with no row.' });
  assert.deepEqual(N.noteRows(null), []);
  assert.deepEqual(N.noteRows({ progress: { refused: 'x' } }), []);
  assert.equal(N.noteRows([{ row_no: 2, location_id: 'site-s', error: 'x' }])[0].site, 'another site', 'no names handed in: still says it is about one site');
});

test('noteLine: plain words, the site named, one full stop', () => {
  assert.equal(N.noteLine({ row: 12, part: 'Stock items', site: '', words: 'No item called Test Milk.' }), 'Row 12 (Stock items): No item called Test Milk.');
  assert.equal(N.noteLine({ row: 2, part: 'Recipes', site: 'Provo', words: 'Tick the recipe on at this site first.' }), 'Row 2 (Recipes) at Provo: Tick the recipe on at this site first.');
  assert.equal(N.noteLine({ row: 4, part: '', site: '', words: 'Bad unit' }), 'Row 4: Bad unit.');
  assert.equal(N.noteLine({ row: null, part: '', site: '', words: 'Odd.' }), 'Note: Odd.');
});

test('notesCountWords: an honest count; never a firm 50 when the database kept only 50', () => {
  const fifty = Array.from({ length: 50 }, (_, i) => ({ row_no: i + 1, error: 'x' }));
  assert.equal(N.notesCountWords(job([{ row_no: 1, error: 'a' }])), '1 note.');
  assert.equal(N.notesCountWords(job([{ row_no: 1, error: 'a' }, { row_no: 2, error: 'b' }])), '2 notes.');
  assert.equal(N.notesCountWords(job(fifty)), 'Showing the first 50 notes. There may be more.');
  assert.equal(N.notesCountWords({ notes: Array.from({ length: 300 }, () => ({})), rowsExact: true, sitesExact: false }), '300 notes. Every row that did not go in is here. There may be more notes about single sites.');
  assert.equal(N.notesCountWords(job([])), '');
  assert.deepEqual(N.keptNotes(job(fifty)).rowsExact, false);
  assert.deepEqual(N.keptNotes(job(fifty.slice(1))).rowsExact, true);
});

// a stand in for stockApi.importCheck: the job's staged rows, 200 a page, as stock_import_check pages them
function api(rows, { failOn = null } = {}) {
  const calls = [];
  return {
    calls,
    importCheck: async (jobId, after = null) => {
      calls.push({ jobId, after });
      if (failOn === calls.length) return { data: null, error: new Error('fetch failed') };
      const from = after ? rows.findIndex((r) => r.row_no > after.row_no) : 0;
      const page = from < 0 ? [] : rows.slice(from, from + 200);
      const next = from >= 0 && from + 200 < rows.length ? { row_no: page[page.length - 1].row_no } : null;
      return { data: { job: { id: jobId }, rows: page, next }, error: null };
    },
  };
}

test('readEveryNote: under 50 notes nothing more is read; at 50 every refused row comes from the job, with the site notes kept', async () => {
  const small = job([{ row_no: 3, error: 'Bad unit.' }]);
  const a = api([]);
  const s = await N.readEveryNote(a, 'job-1', small);
  assert.equal(a.calls.length, 0, 'the queue row has them all');
  assert.deepEqual(s.notes, small.progress.refused);
  assert.equal(s.rowsExact, true);

  // 300 refused par rows (block 4) of 1,000, and the first 50 notes kept on the queue row (49 rows and one site note)
  const staged = Array.from({ length: 1000 }, (_, i) => {
    const row_no = 4000002 + i;
    return { row_no, kind: 'par', action: 'change', problem: i % 1000 < 300 ? `Item ${i} is not on at Provo. Tick it there first.` : null };
  });
  staged.push({ row_no: 4001500, kind: 'par', action: 'skip', problem: 'skipped by hand' });
  const kept = [...staged.slice(0, 49).map((r) => ({ row_no: r.row_no, error: r.problem })), { row_no: 5000009, location_id: 'site-p', error: 'Tick the recipe on at this site first.' }];
  const big = job(kept, { done: 1000 });
  const b = api(staged);
  const all = await N.readEveryNote(b, 'job-2', big);
  assert.equal(b.calls.length, 6, 'paged 200 at a time, to the end');
  assert.ok(b.calls.every((c) => c.jobId === 'job-2'));
  assert.equal(all.notes.length, 301, 'every refused row, plus the note about one site, no row twice');
  assert.equal(all.notes.filter((x) => !x.location_id).length, 300);
  assert.equal(all.rowsExact, true);
  assert.equal(all.sitesExact, false);
  assert.equal(all.notes[all.notes.length - 1].location_id, 'site-p', 'in file order');
  assert.ok(!all.notes.some((x) => x.error === 'skipped by hand'), 'a skipped row is not a note');
  assert.equal(N.notesCountWords(all), '301 notes. Every row that did not go in is here. There may be more notes about single sites.');
  assert.deepEqual(N.fullCounts(all), { refusedRows: 300, siteNotes: 1, rowsExact: true });
  assert.equal(N.notesCsvRows(all, { siteName }).length, 301);

  // a failed read keeps the 50 and says so
  const c = await N.readEveryNote(api(staged, { failOn: 2 }), 'job-2', big);
  assert.equal(c.notes.length, 50);
  assert.equal(c.rowsExact, false);
  assert.ok(c.error);
  assert.equal(N.notesCountWords(c), 'Showing the first 50 notes. There may be more.');
  // too many pages: what was read stands, and it says there may be more
  const d = await N.readEveryNote(api(staged), 'job-2', big, { maxPages: 2 });
  assert.equal(d.rowsExact, false);
  // no job id (an old strip): the kept notes
  assert.equal((await N.readEveryNote(api(staged), null, big)).notes.length, 50);
});

test('notesText and the CSV: every note, with the row, the part and the site', () => {
  const j = job([{ row_no: 12, error: 'No item called Test Milk.' }, { row_no: 3000002, error: 'No price.' }, { row_no: 5000004, location_id: 'site-s', error: 'Tick the recipe on at this site first.' }]);
  assert.equal(N.notesText(j, 'items.csv', { siteName }), 'Notes from the import of items.csv\n3 notes.\nRow 12: No item called Test Milk.\nRow 2 (Supplier items and prices): No price.\nRow 4 (Recipes) at Sandy: Tick the recipe on at this site first.');
  assert.deepEqual(N.notesCsvRows(j, { siteName }), [
    { row: 12, part: '', site: '', words: 'No item called Test Milk.' },
    { row: 2, part: 'Supplier items and prices', site: '', words: 'No price.' },
    { row: 4, part: 'Recipes', site: 'Sandy', words: 'Tick the recipe on at this site first.' },
  ]);
  assert.deepEqual(N.NOTE_HEADERS.map((h) => h.label), ['Row in your file', 'Part of the file', 'Site', 'What to fix']);
  assert.equal(N.notesFileName('My items 2.csv'), 'My-items-2-notes.csv');
  assert.equal(N.notesFileName(''), 'import-notes.csv');
});

const ITEMS = new URL('../../backoffice/sections/stock/items/', import.meta.url);
const src = (f) => fs.readFileSync(new URL(f, ITEMS), 'utf8');
test('the panel, the strip and the pop up: one list of notes, to read, copy and download', () => {
  const panel = src('ImportNotesPanel.jsx');
  for (const w of ['>Copy<', '>Download CSV<', 'downloadCsv(notesFileName(fileName), toCsv(notesCsvRows(notes, { siteName }), NOTE_HEADERS))',
    'navigator.clipboard.writeText(notesText(notes, fileName, { siteName }))', 'noteRows(notes, { siteName })', 'const siteName = sc.siteName;', 'notesCountWords(notes)']) assert.ok(panel.includes(w), w);
  const hook = src('useImportNotes.js');
  assert.match(hook, /readEveryNote\(stockApi, jobId, job\)/);
  assert.match(hook, /job\.status === 'done' \|\| job\.status === 'failed'/, 'a stopped import shows its notes too');
  const strip = src('ImportRunningStrip.jsx');
  for (const w of ["'See all notes'", "'Hide the notes'", 'has && open', 'useImportNotes(job, jobId)']) assert.ok(strip.includes(w), w);
  for (const [f, s] of [['panel', panel], ['hook', hook], ['strip', strip], ['modal', src('ImportModal.jsx')], ['rules', fs.readFileSync(new URL('./importNotes.js', import.meta.url), 'utf8')]]) {
    assert.doesNotMatch(s, /[–—]/, `${f}: no long dash`);
    assert.doesNotMatch(s, /\btill\b/i, `${f}: POS, never till`);
  }
});
