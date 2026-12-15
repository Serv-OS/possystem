/**
 * The notes of a finished import, in plain words (the strip on Stock items and on a supplier's Items
 * tab, and the import pop up). Pure, apart from readEveryNote, which is handed the stock api.
 *
 * WHERE THE NOTES ARE
 *   the queue row   progress.refused: { row_no, error, location_id? }, the FIRST 50 notes only
 *                   (stock_co__d1_step). A note with no site is a row that did not go in at all; a
 *                   note with location_id is about one site (the row went in, that site's part did
 *                   not: a recipe not ticked on there, its How, its POS product).
 *   the job's rows  every row that did not go in also keeps its reason on its own staged row
 *                   (stock_co__import_apply writes problem on it), with no cap. stock_import_check
 *                   (stockApi.importCheck) pages them, 200 at a time, for 14 days.
 * So when the queue row holds 50 notes, readEveryNote reads the job's rows: every refused row is
 * listed with an exact count, and the notes about one site are the ones kept ("there may be more").
 * Under 50 the queue row has them all and nothing more is read.
 *   the job's total  20270128a: stock_co__import_apply also counts EVERY note, past the 50 kept, on
 *                   the import job (counts.refused_total), which stock_import_check hands back with the
 *                   rows. With it the words are exact: "Showing the first 50 of 73 notes", or, when
 *                   every refused row was read, "Showing 65 of 73 notes ... The 8 not shown are about
 *                   single sites". Before that file runs (or for a job that began before it) there is
 *                   no total and the words say "there may be more", as they always did.
 *
 * A file of more than one kind numbers its rows in blocks (importMappers.KIND_BLOCK), so the line in
 * the file is row_no modulo 1,000,000 and the block says which part of the file it came from, in the
 * words the import screen uses (itemListRules.IMPORT_KINDS: one list, so they never drift).
 */

import { IMPORT_KINDS, IMPORT_NOTES_KEPT } from './itemListRules.js';
import { KIND_BLOCK } from './importMappers.js';

/** How many notes the database keeps on one job's queue row. */
export const NOTES_KEPT = IMPORT_NOTES_KEPT;
const BLOCK = 1000000;

/** The part of the file of each row block, in the import screen's own words: { 1: 'Stock items', ... }. */
export const PART_WORDS = Object.freeze(Object.fromEntries(
  IMPORT_KINDS.filter((k) => KIND_BLOCK[k.kind]).map((k) => [KIND_BLOCK[k.kind] / BLOCK, k.label]),
));

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const keptOf = (job) => (Array.isArray(job?.progress?.refused) ? job.progress.refused : []);
const many = (k) => (k === 1 ? '1 note' : `${Number(k).toLocaleString('en-GB')} notes`);
const num = (k) => Number(k).toLocaleString('en-GB');

/**
 * The job's own count of every note (counts.refused_total, 20270128a), from stock_import_check's job:
 * a whole number, or null when the database does not keep one for this job.
 */
export function totalOf(jobRow) {
  const v = jobRow?.counts?.refused_total;
  return isNum(v) && Number(v) >= 0 ? Math.trunc(Number(v)) : null;
}
// A total that cannot be right (fewer than the notes in hand) is no total.
const fair = (total, shown) => (total !== null && total !== undefined && Number(total) >= shown ? Number(total) : null);

/**
 * The notes of a job from its queue row alone: { notes, rowsExact, sitesExact }. Under 50 they are
 * every note there is; at 50 the database may have cut some (both false).
 */
export function keptNotes(job) {
  const notes = keptOf(job);
  const exact = notes.length < NOTES_KEPT;
  return { notes, rowsExact: exact, sitesExact: exact };
}

/**
 * Every note of a finished (or stopped) import: { notes, rowsExact, sitesExact, total, counts, error }.
 * api is stockApi (importCheck). Only when the queue row holds 50 notes are the job's rows read: a
 * row with a problem that was not skipped is a row the import refused (the Import button stays off
 * while the check finds a problem, so no other row carries one after Import). maxPages of 200 rows;
 * past it, or on a failed read, the kept notes stand and the words say there may be more.
 * total: the job's count of every note (totalOf), null when it keeps none. counts: the job's counts
 * as the database holds them (null when not read). needCounts (the file carried agreed price terms):
 * under 50 notes one page is still read, for the counts only.
 */
export async function readEveryNote(api, jobId, job, { maxPages = 300, needCounts = false } = {}) {
  const kept = keptNotes(job);
  const can = !!jobId && typeof api?.importCheck === 'function';
  if (!can || (kept.rowsExact && !needCounts)) return { ...kept, total: null, counts: null, error: null };
  if (kept.rowsExact) {
    let r;
    try { r = await api.importCheck(jobId, null); } catch (e) { r = { error: e }; }
    if (r?.error) return { ...kept, total: null, counts: null, error: r.error };
    const jobRow = r?.data?.job || null;
    return { ...kept, total: fair(totalOf(jobRow), kept.notes.length), counts: jobRow?.counts || null, error: null };
  }
  const rows = [];
  let after = null;
  let jobRow = null;
  for (let page = 0; page < maxPages; page++) {
    let r;
    try { r = await api.importCheck(jobId, after); } catch (e) { r = { error: e }; }
    if (r?.error) {
      return { ...kept, total: jobRow ? fair(totalOf(jobRow), kept.notes.length) : null, counts: jobRow?.counts || null, error: r.error };
    }
    if (!jobRow && r?.data?.job) jobRow = r.data.job;
    for (const x of r?.data?.rows || []) {
      if (x && x.problem && x.action !== 'skip' && x.action !== 'problem') rows.push({ row_no: x.row_no, error: x.problem });
    }
    after = r?.data?.next || null;
    if (!after) break;
  }
  const sites = kept.notes.filter((x) => x && x.location_id);
  const notes = [...rows, ...sites].sort((a, b) => (Number(a.row_no) || 0) - (Number(b.row_no) || 0));
  return { notes, rowsExact: !after, sitesExact: false, total: fair(totalOf(jobRow), notes.length), counts: jobRow?.counts || null, error: null };
}

/**
 * The counts importStripWords and importDoneWords take (itemListRules.importOutcome full). With the
 * job's total and every refused row read, the notes about single sites are the rest of the total, so
 * both are exact; with the total alone, the number of notes is exact and the rows are not.
 */
export function fullCounts(state) {
  if (!state || !Array.isArray(state.notes)) return null;
  const sites = state.notes.filter((x) => x && x.location_id).length;
  const rows = state.notes.length - sites;
  const total = fair(state.total, state.notes.length);
  if (total !== null && state.rowsExact !== false) return { refusedRows: rows, siteNotes: total - rows, rowsExact: true, sitesExact: true, total };
  if (total !== null) return { refusedRows: rows, siteNotes: sites, rowsExact: false, total };
  return { refusedRows: rows, siteNotes: sites, rowsExact: state.rowsExact !== false };
}

/**
 * Where the panel is with the full list: { reading, cut, canRetry }. reading: the full list is on its
 * way (50 kept), so Copy and Download wait for it. cut: it could not be read, so the first notes are
 * shown and the panel says so; canRetry: Try again can read it again (state.retry from useImportNotes).
 * Under 50 notes the list in hand is every note, so it is never cut, whatever else was read.
 */
export function notesReadState(state) {
  const whole = !state || state.rowsExact !== false;
  const reading = !!state?.loading && !whole;
  const cut = !!state?.error && !state?.loading && !whole;
  return { reading, cut, canRetry: cut && typeof state?.retry === 'function' };
}

const listOf = (source) => (Array.isArray(source) ? source : Array.isArray(source?.notes) ? source.notes : keptOf(source));

/**
 * The notes as rows: { row, part, site, words }. source is a notes state, a list, or a job. row is
 * the line in the file (null when the note has none); site is the site's name for a note about one
 * site ('another site' when this login's list does not have it), '' for a whole row.
 */
export function noteRows(source, { siteName = null } = {}) {
  return listOf(source).map((x) => {
    const no = x && isNum(x.row_no) ? Math.trunc(Number(x.row_no)) : null;
    const block = no !== null ? Math.floor(no / BLOCK) : 0;
    const row = no !== null ? (no % BLOCK) || null : null;
    const words = String((x && (x.error || x.words)) || 'This row was not imported.').replace(/\s+/g, ' ').trim();
    const siteId = x && x.location_id ? String(x.location_id) : '';
    const site = siteId ? (String((typeof siteName === 'function' ? siteName(siteId) : '') || '').trim() || 'another site') : '';
    return { row, part: PART_WORDS[block] || '', site, words };
  });
}

/**
 * One line over the list: how many there are, and when there may be more than shown. With the job's
 * total (20270128a) the number is exact: "Showing the first 50 of 73 notes."
 */
export function notesCountWords(source) {
  const s = Array.isArray(source?.notes) ? source : keptNotes(source);
  const k = s.notes.length;
  if (!k) return '';
  const total = fair(s.total, k);
  if (total !== null) {
    if (total === k) return `${many(k)}.`;
    if (s.rowsExact) return `Showing ${num(k)} of ${many(total)}. Every row that did not go in is here. The ${num(total - k)} not shown ${total - k === 1 ? 'is about a single site' : 'are about single sites'}.`;
    return `Showing the first ${num(k)} of ${many(total)}.`;
  }
  if (!s.rowsExact) return `Showing the first ${many(k)}. There may be more.`;
  if (!s.sitesExact) return `${many(k)}. Every row that did not go in is here. There may be more notes about single sites.`;
  return `${many(k)}.`;
}

/** What one note says, for the list and for the copy: "Row 12 (Recipes) at Provo: the words." */
export function noteLine(r) {
  const where = r.row !== null ? `Row ${r.row}${r.part ? ` (${r.part})` : ''}` : (r.part || 'Note');
  return `${where}${r.site ? ` at ${r.site}` : ''}: ${r.words.replace(/\.\s*$/, '')}.`;
}

/** The whole list as text to paste. */
export function notesText(source, fileName = '', { siteName = null } = {}) {
  const rows = noteRows(source, { siteName });
  const head = `Notes from the import${String(fileName || '').trim() ? ` of ${String(fileName).trim()}` : ''}`;
  return [head, notesCountWords(source), ...rows.map(noteLine)].filter(Boolean).join('\n');
}

/** The CSV headers and rows for the download (Site is empty for a row that did not go in). */
export const NOTE_HEADERS = Object.freeze([
  { label: 'Row in your file', key: 'row' },
  { label: 'Part of the file', key: 'part' },
  { label: 'Site', key: 'site' },
  { label: 'What to fix', key: 'words' },
]);

export function notesCsvRows(source, { siteName = null } = {}) {
  return noteRows(source, { siteName }).map((r) => ({ row: r.row === null ? '' : r.row, part: r.part, site: r.site, words: r.words }));
}

/** The file name for the download. */
export function notesFileName(fileName = '') {
  const base = String(fileName || '').trim().replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-');
  return `${base || 'import'}-notes.csv`;
}
