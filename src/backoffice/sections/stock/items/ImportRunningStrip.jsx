/**
 * The import that is running in the background, said on the Stock items page (5.12.203).
 *
 * WHY (Peter, 2 Dec 2026, loading Mozz's stock: "I did step 1 said it was done but there not
 * there" and "just need an indicator if its doing it in the background"). Import hands the rows to
 * the save queue, which starts within a minute. Until then the pop up read "0 rows done" (read as
 * done), and once it was closed nothing on the page said an import was still on its way.
 *
 * This strip stays on Stock items from the moment Import is pressed: waiting to start, how many
 * rows so far, then finished (the list is read again by the page) or what went wrong. It follows
 * the same queue row the pop up follows (pollJobs). The page holds the job while it is open (no
 * browser storage on these screens). The words are importStripWords (itemListRules.js, tested).
 */
import { useEffect, useRef, useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { pollJobs } from '../../../../lib/stock/companyData';
import { importStripWords } from '../../../../lib/stock/itemListRules';
import { noteRows, notesCountWords, noteLine, notesText, notesCsvRows, notesFileName, NOTE_HEADERS } from '../../../../lib/stock/importNotes';
import { toCsv, downloadCsv } from '../../reports/_csv';
import { useStore } from '../../../../store';
import { Notice, Btn, uiSv as ui } from '../stockUi';

export default function ImportRunningStrip({ queueId, fileName = '', onFinished = null, onDismiss = null }) {
  const [job, setJob] = useState(null);
  const [open, setOpen] = useState(false);
  const showToast = useStore((st) => st.showToast);
  const told = useRef(null);

  useEffect(() => {
    if (queueId == null) return undefined;
    const stop = pollJobs(stockApi, [queueId], (rows) => setJob((rows || [])[0] || null));
    return () => { if (typeof stop === 'function') stop(); };
  }, [queueId]);

  // tell the page once, the moment the job finishes, so it reads its list again
  useEffect(() => {
    if (!job || told.current === queueId) return;
    if (job.status === 'done' || job.status === 'failed') { told.current = queueId; onFinished?.(job); }
  }, [job, queueId, onFinished]);

  if (queueId == null) return null;
  const w = importStripWords(job, fileName);
  // a finished import with notes: the whole list, to read, copy or download and fix the file
  const notes = job?.status === 'done' ? noteRows(job) : [];
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const copy = async () => {
    try { await navigator.clipboard.writeText(notesText(job, fileName)); say('Notes copied.'); } catch { say('Could not copy. Use Download instead.', 'error'); }
  };
  const download = () => { downloadCsv(notesFileName(fileName), toCsv(notesCsvRows(job), NOTE_HEADERS)); };
  const actions = !w.finished ? null : [
    ...(notes.length ? [{ label: open ? 'Hide the notes' : 'See all notes', onClick: () => setOpen((v) => !v) }] : []),
    { label: 'OK', onClick: () => onDismiss?.() },
  ];
  return (
    <div style={{ marginBottom: 12 }} aria-live="polite">
      <Notice tone={w.tone} actions={actions}>
        <b>{w.head}</b> {w.words}
      </Notice>
      {notes.length > 0 && open && (
        <div style={{ ...ui.card, marginTop: 8 }}>
          <div style={{ ...ui.row, flexWrap: 'wrap', marginBottom: 8 }}>
            <span style={ui.sub}>{notesCountWords(job)} Fix these rows in your file, then import it again.</span>
            <span style={{ flex: 1 }} />
            <Btn small onClick={copy}>Copy</Btn>
            <Btn small onClick={download}>Download CSV</Btn>
          </div>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', fontSize: 16, color: 'var(--t2)', maxHeight: 320, overflowY: 'auto' }}>
            {notes.map((n, i) => <li key={i} style={{ marginBottom: 4 }}>{noteLine(n)}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
