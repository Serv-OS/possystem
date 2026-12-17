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
  for (const w of ['>Copy<', '>Download CSV<', 'downloadCsv(notesFileName(fileName), toCsv(notesCsvRows(notes, { siteName }), sc.multi ? NOTE_HEADERS : NOTE_HEADERS.filter((h) => h.key !== \'site\')))',
    'navigator.clipboard.writeText(notesText(notes, fileName, { siteName }))', 'noteRows(notes, { siteName })', 'const siteName = sc.siteName;', 'notesCountWords(notes)',
    'const { reading, cut, canRetry } = notesReadState(notes);', 'disabled={reading}', '{canRetry && <Btn small onClick={notes.retry}>Try again</Btn>}',
    "{cut ? ' Could not read the full list, so these are the first ones only.' : ''}"]) assert.ok(panel.includes(w), w);
  const hook = src('useImportNotes.js');
  // a failed full read can be read again: the attempt is part of the read's key, so Try again reads once more
  assert.match(hook, /const key = kept && jobId && \(!kept\.rowsExact \|\| needCounts\) \? `\$\{jobId\}\|\$\{job\.status\}\|\$\{needCounts \? 1 : 0\}\|\$\{attempt\}` : null;/);
  assert.match(hook, /const retry = useCallback\(\(\) => setAttempt\(\(a\) => a \+ 1\), \[\]\);/);
  assert.match(hook, /return read\.key === key && read\.state \? \{ \.\.\.read\.state, retry \} : \{ \.\.\.kept, loading: true \};/);
  assert.match(hook, /readEveryNote\(stockApi, jobId, job, \{ needCounts \}\)/);
  assert.match(hook, /\(!kept\.rowsExact \|\| needCounts\)/, 'read at 50 notes, or for the counts of a file with agreed terms');
  assert.match(hook, /job\.status === 'done' \|\| job\.status === 'failed'/, 'a stopped import shows its notes too');
  const strip = src('ImportRunningStrip.jsx');
  for (const w of ["'See all notes'", "'Hide the notes'", 'has && open', 'useImportNotes(job, jobId, { needCounts: agreedRows > 0 })']) assert.ok(strip.includes(w), w);
  for (const [f, s] of [['panel', panel], ['hook', hook], ['strip', strip], ['modal', src('ImportModal.jsx')], ['rules', fs.readFileSync(new URL('./importNotes.js', import.meta.url), 'utf8')]]) {
    assert.doesNotMatch(s, /[–—]/, `${f}: no long dash`);
    assert.doesNotMatch(s, /\btill\b/i, `${f}: POS, never till`);
  }
});

test('notesReadState: Try again only when the full read failed and only the first notes are in hand', async () => {
  const retry = () => {};
  const kept = job(Array.from({ length: 50 }, (_, i) => ({ row_no: i + 2, error: 'Bad unit.' })));
  const failed = await N.readEveryNote(api([{ row_no: 2, kind: 'item', action: 'change', problem: 'Bad unit.' }], { failOn: 1 }), 'job-1', kept);
  assert.equal(failed.rowsExact, false);
  assert.ok(failed.error);
  assert.deepEqual(N.notesReadState({ ...failed, retry }), { reading: false, cut: true, canRetry: true }, 'the pop up and the strip offer Try again');
  assert.deepEqual(N.notesReadState(failed), { reading: false, cut: true, canRetry: false }, 'no retry handed in: no button');
  assert.deepEqual(N.notesReadState({ ...N.keptNotes(kept), loading: true }), { reading: true, cut: false, canRetry: false }, 'while reading: Copy and Download wait');
  // under 50 notes every one is in hand: a failed counts read (agreed terms) is never "the first ones only"
  const small = { notes: [{ row_no: 3, error: 'Bad unit.' }], rowsExact: true, error: new Error('fetch failed'), retry };
  assert.deepEqual(N.notesReadState(small), { reading: false, cut: false, canRetry: false });
  assert.deepEqual(N.notesReadState({ notes: [], rowsExact: true, loading: true }), { reading: false, cut: false, canRetry: false });
  assert.deepEqual(N.notesReadState(null), { reading: false, cut: false, canRetry: false });
  // the read that follows Try again: the whole list, nothing cut
  const again = await N.readEveryNote(api([{ row_no: 2, kind: 'item', action: 'change', problem: 'Bad unit.' }]), 'job-1', kept);
  assert.deepEqual(N.notesReadState({ ...again, retry }), { reading: false, cut: false, canRetry: false });
});

// ── 20270128a: the job's own count of every note ──────────────────────────────────────────────────
// a stand in for stockApi.importCheck that also hands back the job's counts, as stock_import_check does
function apiWithJob(rows, counts, opts = {}) {
  const inner = api(rows, opts);
  return {
    calls: inner.calls,
    importCheck: async (jobId, after = null) => {
      const r = await inner.importCheck(jobId, after);
      if (r.error) return r;
      return { ...r, data: { ...r.data, job: { id: jobId, counts } } };
    },
  };
}
const fiftyKept = (n = 50, siteNotes = 0) => [
  ...Array.from({ length: n - siteNotes }, (_, i) => ({ row_no: 1000002 + i, error: `Row problem ${i}.` })),
  ...Array.from({ length: siteNotes }, (_, i) => ({ row_no: 5000002 + i, location_id: 'site-p', error: 'Tick the recipe on at this site first.' })),
];

test('totalOf: the job\'s count of every note, or null when the database keeps none', () => {
  assert.equal(N.totalOf({ counts: { refused_total: 73 } }), 73);
  assert.equal(N.totalOf({ counts: { refused_total: '73' } }), 73);
  assert.equal(N.totalOf({ counts: { refused_total: 0 } }), 0);
  assert.equal(N.totalOf({ counts: { refused: 50 } }), null, 'before 20270128a: no total');
  assert.equal(N.totalOf({ counts: { refused_total: -1 } }), null);
  assert.equal(N.totalOf(null), null);
});

test('with the job\'s total: "Showing the first 50 of 73 notes" when only the kept 50 are in hand', async () => {
  const big = job(fiftyKept(50, 0), { done: 1200 });
  // the full read fails after its first page: the kept 50 stand, the total came with that page
  const a = apiWithJob(Array.from({ length: 400 }, (_, i) => ({ row_no: 1000002 + i, kind: 'item', action: 'new', problem: i < 73 ? `Row problem ${i}.` : null })), { refused_total: 73 }, { failOn: 2 });
  const s = await N.readEveryNote(a, 'job-9', big);
  assert.equal(s.notes.length, 50);
  assert.equal(s.rowsExact, false);
  assert.equal(s.total, 73);
  assert.equal(N.notesCountWords(s), 'Showing the first 50 of 73 notes.');
  assert.match(N.notesText(s, 'stock.csv'), /^Notes from the import of stock\.csv\nShowing the first 50 of 73 notes\.\n/);
  assert.deepEqual(N.fullCounts(s), { refusedRows: 50, siteNotes: 0, rowsExact: false, total: 73 });
});

test('with the job\'s total and every refused row read: exact, and the notes not shown are about single sites', async () => {
  const staged = Array.from({ length: 1000 }, (_, i) => ({ row_no: 4000002 + i, kind: 'par', action: 'change', problem: i < 300 ? `Item ${i} is not on at Provo. Tick it there first.` : null }));
  const kept = [...staged.slice(0, 49).map((r) => ({ row_no: r.row_no, error: r.problem })), { row_no: 5000009, location_id: 'site-p', error: 'Tick the recipe on at this site first.' }];
  const s = await N.readEveryNote(apiWithJob(staged, { refused_total: 310 }), 'job-3', job(kept, { done: 1000 }));
  assert.equal(s.notes.length, 301);
  assert.equal(s.total, 310);
  assert.equal(N.notesCountWords(s), 'Showing 301 of 310 notes. Every row that did not go in is here. The 9 not shown are about single sites.');
  assert.deepEqual(N.fullCounts(s), { refusedRows: 300, siteNotes: 10, rowsExact: true, sitesExact: true, total: 310 });
  // every note in hand: a plain, exact count
  const all = await N.readEveryNote(apiWithJob(staged, { refused_total: 301 }), 'job-3', job(kept, { done: 1000 }));
  assert.equal(N.notesCountWords(all), '301 notes.');
  const one = await N.readEveryNote(apiWithJob(staged, { refused_total: 302 }), 'job-3', job(kept, { done: 1000 }));
  assert.equal(N.notesCountWords(one), 'Showing 301 of 302 notes. Every row that did not go in is here. The 1 not shown is about a single site.');
});

test('no total, or one that cannot be right: the words are the old honest ones (the screen before the SQL runs)', async () => {
  const staged = Array.from({ length: 60 }, (_, i) => ({ row_no: 1000002 + i, kind: 'item', action: 'new', problem: `Row problem ${i}.` }));
  const kept = fiftyKept(50, 1);
  const before = await N.readEveryNote(apiWithJob(staged, { refused: 50 }), 'job-4', job(kept));
  assert.equal(before.total, null, 'a job counted before 20270128a has no total');
  assert.equal(N.notesCountWords(before), '61 notes. Every row that did not go in is here. There may be more notes about single sites.');
  const short = await N.readEveryNote(apiWithJob(staged, { refused_total: 12 }), 'job-4', job(kept));
  assert.equal(short.total, null, 'a total below the notes in hand is no total');
  const failed = await N.readEveryNote(apiWithJob(staged, { refused_total: 99 }, { failOn: 1 }), 'job-4', job(kept));
  assert.equal(failed.total, null);
  assert.equal(N.notesCountWords(failed), 'Showing the first 50 notes. There may be more.');
});

test('needCounts: under 50 notes one page is read for the job\'s counts only; without it nothing is read', async () => {
  const small = job([{ row_no: 3000002, error: 'No price.' }]);
  const a = apiWithJob([{ row_no: 3000002, kind: 'supplier_item', action: 'new', problem: 'No price.' }], { agreed_terms: 4, refused_total: 1 });
  const s = await N.readEveryNote(a, 'job-5', small, { needCounts: true });
  assert.equal(a.calls.length, 1);
  assert.deepEqual(s.counts, { agreed_terms: 4, refused_total: 1 });
  assert.deepEqual(s.notes, small.progress.refused, 'the notes are the kept ones, every one of them');
  assert.equal(N.notesCountWords(s), '1 note.');
  const b = apiWithJob([], {});
  const t = await N.readEveryNote(b, 'job-5', small);
  assert.equal(b.calls.length, 0);
  assert.equal(t.counts, null);
  const c = await N.readEveryNote(apiWithJob([], {}, { failOn: 1 }), 'job-5', small, { needCounts: true });
  assert.equal(c.counts, null, 'a failed read: no counts, nothing claimed');
  assert.ok(c.error);
});
