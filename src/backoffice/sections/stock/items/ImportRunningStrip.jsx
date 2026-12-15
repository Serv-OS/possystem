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
 *
 * Used on Stock items and on a supplier's Items tab (Import price list). A finished import with notes
 * offers See all notes: every refused row with its row number and part of the file, every note about
 * one site with the site's name, to copy or download (ImportNotesPanel). A refused row is never
 * counted as imported. 20270128a: with the job's own total of every note the count is exact.
 * 20270128b: agreedRows (the file's price rows with Agreed until or Allowed difference %, from the pop
 * up's onStarted): once finished the strip says they were read, or that the database needs its update.
 */
import { useEffect, useRef, useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { pollJobs } from '../../../../lib/stock/companyData';
import { importStripWords } from '../../../../lib/stock/itemListRules';
import { fullCounts } from '../../../../lib/stock/importNotes';
import { agreedImportWords } from '../../../../lib/stock/agreedPriceRules';
import { useImportNotes } from './useImportNotes';
import ImportNotesPanel from './ImportNotesPanel';
import { Notice } from '../stockUi';

// jobId (the import job, from ImportModal's onStarted): at 50 notes the panel reads the job's own rows,
// so every refused row is listed and counted. The notes show for a finished or a stopped import.
export default function ImportRunningStrip({ queueId, jobId = null, fileName = '', agreedRows = 0, onFinished = null, onDismiss = null }) {
  const [job, setJob] = useState(null);
  const [open, setOpen] = useState(false);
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

  const notes = useImportNotes(job, jobId, { needCounts: agreedRows > 0 });
  if (queueId == null) return null;
  const w = importStripWords(job, fileName, notes && !notes.loading ? fullCounts(notes) : null);
  const agreed = w.finished && job?.status === 'done' && notes && !notes.loading ? agreedImportWords(agreedRows, notes.counts) : null;
  const has = !!notes?.notes?.length;
  const actions = !w.finished ? null : [
    ...(has ? [{ label: open ? 'Hide the notes' : 'See all notes', onClick: () => setOpen((v) => !v) }] : []),
    { label: 'OK', onClick: () => onDismiss?.() },
  ];
  return (
    <div style={{ marginBottom: 12 }} aria-live="polite">
      <Notice tone={w.tone} actions={actions}>
        <b>{w.head}</b> {w.words}
      </Notice>
      {agreed && <div style={{ marginTop: 8 }}><Notice tone={agreed.tone}>{agreed.words}</Notice></div>}
      {has && open && <ImportNotesPanel notes={notes} fileName={fileName} />}
    </div>
  );
}
