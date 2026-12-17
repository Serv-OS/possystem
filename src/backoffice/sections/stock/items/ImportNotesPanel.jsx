/**
 * Every note of a finished import, to read, copy or download and fix the file (lib/stock/importNotes.js).
 * One panel for the strip on Stock items, the strip on a supplier's Items tab and the import pop up,
 * so every import says the same. A note about one site names the site. When the full list could not
 * be read, Try again reads it again (notes.retry, useImportNotes); the first notes stay meanwhile.
 */
import { useStockScope } from '../../../StockScope';
import { useStore } from '../../../../store';
import { noteRows, notesCountWords, noteLine, notesText, notesCsvRows, notesFileName, notesReadState, NOTE_HEADERS } from '../../../../lib/stock/importNotes';
import { toCsv, downloadCsv } from '../../reports/_csv';
import { Btn, uiSv as ui } from '../stockUi';

export default function ImportNotesPanel({ notes: given, fileName = '' }) {
  const sc = useStockScope();
  // 5.12.318: with one site no note says which site it is about
  const notes = given && !sc.multi && given.notes?.length ? { ...given, notes: given.notes.map((n) => (n?.location_id ? { ...n, location_id: null } : n)) } : given;
  const showToast = useStore((st) => st.showToast);
  const siteName = sc.siteName;
  if (!notes || !notes.notes?.length) return null;
  const rows = noteRows(notes, { siteName });
  // the full list is on its way (50 kept), or it could not be read (the first notes stay, Try again reads it again)
  const { reading, cut, canRetry } = notesReadState(notes);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const copy = async () => {
    try { await navigator.clipboard.writeText(notesText(notes, fileName, { siteName })); say('Notes copied.'); } catch { say('Could not copy. Use Download instead.', 'error'); }
  };
  const download = () => { downloadCsv(notesFileName(fileName), toCsv(notesCsvRows(notes, { siteName }), sc.multi ? NOTE_HEADERS : NOTE_HEADERS.filter((h) => h.key !== 'site'))); };
  return (
    <div style={{ ...ui.card, marginTop: 8 }}>
      <div style={{ ...ui.row, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={ui.sub}>
          {reading ? 'Reading every row that did not go in…' : notesCountWords(notes)} Fix these rows in your file, then import it again.
          {cut ? ' Could not read the full list, so these are the first ones only.' : ''}
        </span>
        <span style={{ flex: 1 }} />
        {canRetry && <Btn small onClick={notes.retry}>Try again</Btn>}
        <Btn small onClick={copy} disabled={reading}>Copy</Btn>
        <Btn small onClick={download} disabled={reading}>Download CSV</Btn>
      </div>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none', fontSize: 16, color: 'var(--t2)', maxHeight: 320, overflowY: 'auto' }}>
        {rows.map((r, i) => <li key={i} style={{ marginBottom: 4 }}>{noteLine(r)}</li>)}
      </ul>
    </div>
  );
}
