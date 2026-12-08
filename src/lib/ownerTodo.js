// src/lib/ownerTodo.js
//
// 5.12.232: the Owner app's AI "To do" button. Peter, 8 Dec 2026: the AI cards sat in the middle of
// the Owner app, between the sales and the venues. "this should be things to action so it doesnt
// hinder looking at sales". Now the home screen is sales only, and one button at the bottom of the
// screen says what the AI needs. Tapping it opens a sheet: the items to answer first, then the
// morning brief, then AI impact.
//
// PURE: node tests drive it.

const SEEN_KEY = 'sv.owner.briefsSeen';

/** What the button says, or the small "All done" state. */
export function todoPill({ waiting = [], briefs = [], seen = [] } = {}) {
  const n = waiting.length;
  if (n > 0) {
    const first = waiting[0] || {};
    const venues = new Set(waiting.map((w) => w.venue).filter(Boolean));
    const sub = n === 1
      ? `${first.venue ? `${first.venue}: ` : ''}${first.title || ''}`.trim()
      : venues.size > 1 ? `Across ${venues.size} venues` : `${first.venue ? `${first.venue}: ` : ''}${first.title || ''}`.trim();
    return { kind: 'todo', count: n, title: n === 1 ? '1 thing needs you' : `${n} things need you`, sub };
  }
  const seenSet = new Set(seen);
  const fresh = briefs.filter((b) => b?.id && !seenSet.has(b.id));
  if (fresh.length) {
    return { kind: 'brief', count: 0, title: 'Morning brief is ready', sub: fresh.length > 1 ? `${fresh.length} venues` : (fresh[0].venue || '') };
  }
  return { kind: 'clear', count: 0, title: 'All done', sub: '' };
}

/** The brief ids this phone has opened (kept only for the latest 50). */
export function readSeen(store) {
  try { const v = JSON.parse(store?.getItem(SEEN_KEY) || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

export function markSeen(store, seen, briefs) {
  const next = [...new Set([...(seen || []), ...(briefs || []).map((b) => b?.id).filter(Boolean).map(String)])].slice(-50);
  try { store?.setItem(SEEN_KEY, JSON.stringify(next)); } catch { /* private mode: the pill just shows again */ }
  return next;
}
