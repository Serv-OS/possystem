/**
 * The notes of a finished import, in plain words (Stock items, the strip after an import).
 *
 * The database keeps up to 50 notes on the job row (progress.refused: { row_no, error, location_id? }).
 * A file of more than one kind numbers its rows in blocks (importMappers.KIND_BLOCK), so the line in
 * the file is row_no modulo 1,000,000 and the block says which part of the file it came from.
 * Pure: the strip (ImportRunningStrip.jsx) only shows what this returns.
 */

/** How many notes the database keeps on one job. */
export const NOTES_KEPT = 50;

const KIND_WORDS = Object.freeze({ 1: 'Items', 2: 'Suppliers', 3: 'Price list', 4: 'Pars', 5: 'Recipes', 6: 'Unit links' });

const isNum = (v) => v !== null && v !== '' && Number.isFinite(Number(v));

/** The notes as rows: { row, part, words }. row is the line in the file (null when the note has none). */
export function noteRows(job) {
  const list = Array.isArray(job?.progress?.refused) ? job.progress.refused : [];
  return list.map((n) => {
    const no = n && isNum(n.row_no) ? Math.trunc(Number(n.row_no)) : null;
    const block = no !== null ? Math.floor(no / 1000000) : 0;
    const row = no !== null ? (no % 1000000) || null : null;
    const words = String((n && (n.error || n.words)) || 'This row was not imported.').replace(/\s+/g, ' ').trim();
    return { row, part: KIND_WORDS[block] || '', words };
  });
}

/** One line over the list: how many are shown, and when the database kept fewer than there were. */
export function notesCountWords(job) {
  const shown = noteRows(job).length;
  if (!shown) return '';
  const total = isNum(job?.progress?.refused_total) ? Math.trunc(Number(job.progress.refused_total)) : null;
  if (total !== null && total > shown) return `Showing the first ${shown} of ${total} notes.`;
  if (total === null && shown >= NOTES_KEPT) return `Showing the first ${shown} notes. There may be more.`;
  return shown === 1 ? '1 note.' : `${shown} notes.`;
}

/** What one note says, for the list and for the copy: "Row 12 (Recipes): the words." */
export function noteLine(n) {
  const where = n.row !== null ? `Row ${n.row}${n.part ? ` (${n.part})` : ''}` : (n.part || 'Note');
  return `${where}: ${n.words.replace(/\.\s*$/, '')}.`;
}

/** The whole list as text to paste. */
export function notesText(job, fileName = '') {
  const rows = noteRows(job);
  const head = `Notes from the import${String(fileName || '').trim() ? ` of ${String(fileName).trim()}` : ''}`;
  const count = notesCountWords(job);
  return [head, count, ...rows.map(noteLine)].filter(Boolean).join('\n');
}

/** The CSV headers and rows for the download. */
export const NOTE_HEADERS = Object.freeze([
  { label: 'Row in your file', key: 'row' },
  { label: 'Part of the file', key: 'part' },
  { label: 'What to fix', key: 'words' },
]);

export function notesCsvRows(job) {
  return noteRows(job).map((n) => ({ row: n.row === null ? '' : n.row, part: n.part, words: n.words }));
}

/** The file name for the download. */
export function notesFileName(fileName = '') {
  const base = String(fileName || '').trim().replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-');
  return `${base || 'import'}-notes.csv`;
}
