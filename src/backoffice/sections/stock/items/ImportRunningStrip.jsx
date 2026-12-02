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
import { Notice } from '../stockUi';

export default function ImportRunningStrip({ queueId, fileName = '', onFinished = null, onDismiss = null }) {
  const [job, setJob] = useState(null);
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
  return (
    <div style={{ marginBottom: 12 }} aria-live="polite">
      <Notice tone={w.tone} actions={w.finished ? [{ label: 'OK', onClick: () => onDismiss?.() }] : null}>
        <b>{w.head}</b> {w.words}
      </Notice>
    </div>
  );
}
