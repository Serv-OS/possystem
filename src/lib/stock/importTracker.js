/**
 * The import a page is following, kept for as long as Back Office is open in this tab.
 *
 * WHY: the pop up says "You can close this: the import keeps going, and the page says when it has
 * finished", and the strip says "You can carry on working". The strip used to live only in the page's
 * own state, so opening an item, changing tab on a supplier, or going to another section threw it
 * away, with the job id: the refused rows (kept on the job for 14 days) could no longer be reached
 * from any screen, and nobody was told which items or prices were missing.
 *
 * So the page keeps the import here (keepImport), by place: the Stock items list ('items') and each
 * supplier's Items tab ('supplier:<id>'), under the login and the company (importPlace), so another
 * login or another company in the same tab never sees it. The strip reads it back when the page is
 * shown again and stays until the manager presses OK (dropImport). The notes panel reads the notes
 * again from the job (stockApi.importCheck) whenever it is shown.
 *
 * Memory only, no browser storage (these screens keep none): a reload forgets the strip, as before;
 * the import itself still finishes. Pure: no React here (useKeptImport is the hook over it).
 */

const kept = new Map();      // place -> { queueId, jobId, fileName, agreedRows }
const told = new Set();      // `${place}|${queueId}`: the finished toast was shown once already
const listeners = new Set();
const emit = () => { for (const fn of [...listeners]) { try { fn(); } catch { /* one screen's problem */ } } };

/** The key of one place's import: the login, the company and the place ('items', 'supplier:<id>'). */
export function importPlace(userId, orgId, place) {
  const p = String(place || '').trim();
  if (!p) return '';
  return `${String(userId || '')}|${String(orgId || '')}|${p}`;
}

/** What onStarted hands the page, as kept: { queueId, jobId, fileName, agreedRows }, or null. */
export function importOf(v) {
  if (!v || v.queueId == null || v.queueId === '') return null;
  return { queueId: v.queueId, jobId: v.jobId || null, fileName: v.fileName || '', agreedRows: Number(v.agreedRows) || 0 };
}

/** Keep (or replace) the import a place follows. A value with no queue id keeps nothing. */
export function keepImport(place, v) {
  if (!place) return;
  const next = importOf(v);
  if (!next) { dropImport(place); return; }
  kept.set(place, next);
  emit();
}

/** The import a place follows, or null. The same object until it changes (safe as a store snapshot). */
export function readImport(place) {
  return (place && kept.get(place)) || null;
}

/** Forget a place's import (OK on the strip). queueId: only when it is still that import. */
export function dropImport(place, queueId = undefined) {
  const cur = place ? kept.get(place) : null;
  if (!cur) return;
  if (queueId !== undefined && String(cur.queueId) !== String(queueId)) return;
  kept.delete(place);
  emit();
}

/**
 * True the first time a place's import is said to have finished, false after: the strip tells the page
 * each time it is shown again, and the page reads its list again then, but the toast is said once.
 */
export function firstFinish(place, queueId) {
  if (!place || queueId == null) return false;
  const k = `${place}|${queueId}`;
  if (told.has(k)) return false;
  told.add(k);
  return true;
}

/** Listen for any change (useSyncExternalStore). Answers the function that stops listening. */
export function subscribeImports(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Tests only: start empty. */
export function resetImports() {
  kept.clear();
  told.clear();
  emit();
}
