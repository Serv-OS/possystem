// src/lib/aiImpact.js
//
// 5.12.228: the AI impact page for the screens (Back Office, AI Assistant, AI impact; the Owner app
// home card). It only talks to the ai-actions edge function (action 'impact') and turns its numbers
// into words. No supabase import: the caller hands in `invoke`, so node --test can drive it.
// The numbers themselves are counted on the server (supabase/functions/_shared/aiImpact.js).

import { withTimeout, TimeoutError } from './withTimeout.js';

export const AI_IMPACT_TIMEOUT_MS = 25000;
export const AI_IMPACT_UNREACHABLE = 'Could not reach ServOS. Try again.';

/** The periods the page offers, in the order the picker shows them. */
export const IMPACT_PERIOD_CHOICES = Object.freeze([
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'last_30_days', label: 'Last 30 days' },
  { key: 'last_90_days', label: 'Last 90 days' },
  { key: 'this_year', label: 'This year' },
]);

async function errorWords(error, data, fallback) {
  if (data?.error) return String(data.error);
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return String(typeof body.error === 'string' ? body.error : body.error?.message || '');
  } catch { /* not JSON */ }
  return error?.message || fallback;
}

/**
 * The impact numbers for a period, for every venue the login reaches or one of them.
 * @returns {Promise<{ ok: true, data: object } | { ok: false, error: string }>}
 */
export async function loadAiImpact(invoke, { period = 'this_month', opsLocationId = null } = {}, ms = AI_IMPACT_TIMEOUT_MS) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_IMPACT_UNREACHABLE };
  const body = { action: 'impact', period: IMPACT_PERIOD_CHOICES.some((p) => p.key === period) ? period : 'this_month' };
  if (opsLocationId && opsLocationId !== 'all') body.ops_location_id = opsLocationId;
  try {
    const { data, error } = await withTimeout(invoke('ai-actions', { body }), ms, 'AI impact');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'AI impact could not be loaded.') };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? AI_IMPACT_UNREACHABLE : (e?.message || AI_IMPACT_UNREACHABLE) };
  }
}

/** "72%" or a dash word when nothing was answered yet. */
export const rateText = (rate) => (rate == null ? 'None yet' : `${rate}%`);

/** "1.5 h", "40 min", "0 h". */
export function hoursText(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m === 0) return '0 h';
  if (m < 60) return `${m} min`;
  return `${Math.round((m / 60) * 10) / 10} h`;
}

/** AI cost in US dollars, as the spend meter shows it: "$0.42". Under a cent shows "under $0.01". */
export function usdText(n) {
  if (n == null) return '';
  const v = Number(n) || 0;
  if (v > 0 && v < 0.01) return 'under $0.01';
  return `$${v.toFixed(2)}`;
}

/** "£312.40, $85.00" (each currency on its own, never added together). */
export function moneyListText(list) {
  const sym = { GBP: '£', USD: '$', EUR: '€' };
  return (Array.isArray(list) ? list : [])
    .map((x) => `${sym[x.currency] || `${x.currency} `}${(Number(x.value) || 0).toFixed(2)}`)
    .join(', ');
}

/**
 * The weekly approval rate as points for a small line: weeks with nothing answered are gaps (null),
 * never zero. x 0..1, y 0..1 (1 = 100%).
 */
export function sparkPoints(weeks) {
  const list = Array.isArray(weeks) ? weeks : [];
  const n = list.length;
  return list.map((w, i) => ({
    x: n <= 1 ? 0.5 : i / (n - 1),
    y: w?.rate == null ? null : Math.max(0, Math.min(100, Number(w.rate))) / 100,
    week: w?.week || '', rate: w?.rate ?? null, answered: (Number(w?.yes) || 0) + (Number(w?.no) || 0),
  }));
}

/** SVG path segments for the points (a gap breaks the line). */
export function sparkPath(points, width = 200, height = 40, pad = 3) {
  let d = '';
  let pen = false;
  for (const p of points) {
    if (p.y == null) { pen = false; continue; }
    const x = Math.round((pad + p.x * (width - 2 * pad)) * 10) / 10;
    const y = Math.round((pad + (1 - p.y) * (height - 2 * pad)) * 10) / 10;
    d += `${pen ? 'L' : 'M'}${x} ${y} `;
    pen = true;
  }
  return d.trim();
}

/** Is there enough to show? Less than this, the page shows what will appear instead. */
export const isQuiet = (data) => !data || data.empty === true || !data.totals || (data.totals.suggested === 0 && data.totals.briefs === 0);

/** The note under the tiles when a read stopped early (never a silent short count). */
export function cappedWords(capped) {
  if (!capped) return '';
  const parts = [];
  if (capped.actions) parts.push('action items');
  if (capped.usage) parts.push('AI use');
  if (capped.briefs) parts.push('briefs');
  if (capped.fixes) parts.push('tickets after printer fixes');
  return parts.length ? `Not the whole count: there were too many rows to read for ${parts.join(', ')}. Choose a shorter period or one venue.` : '';
}
