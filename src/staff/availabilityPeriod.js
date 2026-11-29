// src/staff/availabilityPeriod.js
//
// 5.12.146 (customer feedback, 29 Nov 2026): "pick a week or a month and see availability for all
// team members in it, on one screen". Workforce › Time off & availability › Availability has a
// period picker: Now (the weekly pattern editor, as before), Week or Month. A week or month shows
// every team member against each date of it:
//   * the pattern in effect ON THAT DATE (availabilityInEffect), so a pattern a person filed for a
//     later week shows from that week on, with no list of future weeks under their name;
//   * leave on that date: approved leave says "On leave", a request still pending says "Asked off".
// Pure: no React, no clock. Dates are plain 'YYYY-MM-DD' days.

import { availabilityInEffect } from '../../supabase/functions/_shared/availabilityWhen.js';
import { weekStartYmd } from '../../supabase/functions/_shared/venueDates.js';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const parts = (ymd) => ymd.split('-').map(Number);
const utc = (ymd) => { const [y, m, d] = parts(ymd); return new Date(Date.UTC(y, m - 1, d)); };
const ymdOf = (t) => t.toISOString().slice(0, 10);

export const PERIOD_MODES = Object.freeze([
  { key: 'now', lbl: 'Now' },
  { key: 'week', lbl: 'Week' },
  { key: 'month', lbl: 'Month' },
]);

/** A day plus n days. */
export function addDays(ymd, n) {
  if (!YMD.test(String(ymd || ''))) return '';
  const t = utc(ymd); t.setUTCDate(t.getUTCDate() + Number(n || 0));
  return ymdOf(t);
}

/** The first day of the period that holds anchor: the week start (startDow, Monday 1) or the 1st of the month. */
export function periodStart(mode, anchor, startDow = 1) {
  if (!YMD.test(String(anchor || ''))) return '';
  if (mode === 'month') return `${anchor.slice(0, 7)}-01`;
  return weekStartYmd(anchor, startDow);
}

/** Every day of the period that holds anchor, in order (7 for a week, 28 to 31 for a month). */
export function periodDays(mode, anchor, startDow = 1) {
  const first = periodStart(mode, anchor, startDow);
  if (!first) return [];
  if (mode !== 'month') return Array.from({ length: 7 }, (_, i) => addDays(first, i));
  const [y, m] = parts(first);
  const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: len }, (_, i) => addDays(first, i));
}

/** The period before (dir -1) or after (dir 1): its first day. */
export function shiftPeriod(mode, anchor, dir, startDow = 1) {
  const first = periodStart(mode, anchor, startDow);
  if (!first) return '';
  if (mode !== 'month') return addDays(first, 7 * (dir < 0 ? -1 : 1));
  const [y, m] = parts(first);
  return ymdOf(new Date(Date.UTC(y, m - 1 + (dir < 0 ? -1 : 1), 1)));
}

/** perDay index of a date: 0 Monday to 6 Sunday (the editor's Mon..Sun columns). */
export const dayIndexOf = (ymd) => (utc(ymd).getUTCDay() + 6) % 7;

/**
 * One person on one date: { state, note, leave } where state is available | unavailable | preferred
 * | partial (available when they have no pattern), note the part of the day, leave null | 'approved'
 * | 'pending'. A denied request is ignored.
 */
export function availabilityOn({ avail = [], leave = [], staffId, ymd }) {
  const mine = (avail || []).filter((a) => String(a?.staffId ?? a?.staff_id) === String(staffId));
  const row = availabilityInEffect(mine, ymd);
  const entry = (row?.perDay || []).find((p) => Number(p?.day) === dayIndexOf(ymd));
  let on = null;
  for (const l of leave || []) {
    if (String(l?.staffId) !== String(staffId) || !l?.startDate) continue;
    const to = l.endDate || l.startDate;
    if (ymd < l.startDate || ymd > to) continue;
    if (l.status === 'approved') { on = 'approved'; break; }
    if (l.status === 'pending') on = 'pending';
  }
  return { state: entry?.state || 'available', note: entry?.state === 'partial' ? (entry.note || '') : '', leave: on };
}

/** How many people can work on a date (not off and not on approved leave), for the column foot. */
export function availableCount({ avail, leave, staff = [], ymd }) {
  return (staff || []).filter((s) => {
    const a = availabilityOn({ avail, leave, staffId: s.id, ymd });
    return a.state !== 'unavailable' && a.leave !== 'approved';
  }).length;
}
