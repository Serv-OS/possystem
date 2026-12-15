/**
 * The notes of a finished import, for the strip and the import pop up (lib/stock/importNotes.js).
 * Under 50 notes the queue row has them all: nothing more is read. At 50 the job's own rows are read
 * once (readEveryNote), so every refused row is listed with an exact count, and the job's own total
 * of every note comes with them (20270128a: "Showing the first 50 of 73 notes"). Returns null until
 * the job has finished or stopped; { ...state, loading: true } while that one read is on its way.
 * needCounts (the file carried agreed price terms, 20270128b): the job's counts are read even under
 * 50 notes, one page, so the screen can say whether the terms were read (state.counts).
 * retry: when that read failed (state.error), retry() reads it again (the panel's Try again). The
 * job's rows are kept 14 days, so the list can be read again whenever the strip is shown.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { keptNotes, readEveryNote } from '../../../../lib/stock/importNotes';

export function useImportNotes(job, jobId = null, { needCounts = false } = {}) {
  const finished = !!job && (job.status === 'done' || job.status === 'failed');
  const kept = useMemo(() => (finished ? keptNotes(job) : null), [finished, job]);
  const [attempt, setAttempt] = useState(0);
  const key = kept && jobId && (!kept.rowsExact || needCounts) ? `${jobId}|${job.status}|${needCounts ? 1 : 0}|${attempt}` : null;
  const [read, setRead] = useState({ key: null, state: null });
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    readEveryNote(stockApi, jobId, job, { needCounts }).then((s) => { if (live) setRead({ key, state: s }); });
    return () => { live = false; };
    // one read per finished job and attempt: key holds the job, its status and the attempt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!kept) return null;
  if (!key) return kept;
  return read.key === key && read.state ? { ...read.state, retry } : { ...kept, loading: true };
}
