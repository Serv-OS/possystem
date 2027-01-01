// supabase/functions/_shared/hallRentCatchUp.js
//
// 5.12.355, second review of the food hall rent (31 Dec 2026). A food hall OFFICE SITE's rent days
// must all reach the books, however they were missed: a run that did not happen, a day that failed,
// rent accounts chosen late, or rent that changed after it was sent (late checks or refunds at a
// kitchen). So the hourly Xero and QuickBooks runs also look back over the office's rent days
// (never before its office history started, at most RENT_CATCHUP_DAYS) and send the oldest few that
// are due. A day is only sent once it is FINAL: closed at every kitchen of the hall (a kitchen whose
// business day ends after the office's is still adding rent). Pure JS: no network.

import { addDays, isYmd } from './businessDay.js';
import { GAP_NOTICE_AFTER_DAYS, gapDayWords } from './xeroGaps.js';
import { stableUuid } from './stableId.js';

export const RENT_CATCHUP_DAYS = 60;
export const RENT_CATCHUP_PER_RUN = 3;
/** A day that failed or waited is looked at again after this long (not every run). */
export const RENT_RETRY_MS = 50 * 60 * 1000;

/**
 * Is the rent of this business day final: closed at every kitchen of the hall? office.kitchensToday
 * is the earliest business day still open at any kitchen (food_hall_office_rent kitchens_today);
 * none known (no kitchens) means final.
 */
export function rentDayFinal(office, date) {
  const k = office?.kitchensToday;
  if (!isYmd(k)) return true;
  return String(date) < k;
}

/** The first day to look at: the office's first day, never more than `days` back from lastDay. */
export function rentCatchUpFrom(office, lastDay, days = RENT_CATCHUP_DAYS) {
  const floor = addDays(lastDay, -(Math.max(1, days) - 1));
  return isYmd(office?.since) && office.since > floor ? office.since : floor;
}

/**
 * The rent days due, oldest first, at most perRun.
 *   office   fetchOfficeRent's answer for the site ({ since, kitchensToday, days })
 *   rows     the books' log rows for the office's rent [{ ref_date, status, updated_at, ... }]
 *   sentOf   (row) => pence already in the books for that day (Xero: the journals; QuickBooks: the entry's rent)
 *   lastDay  the office's last completed business day
 * A day is due when its rent is final and either not in the books (no row, or a row that is not ok,
 * looked at more than RENT_RETRY_MS ago) or in them for a different amount.
 */
export function rentDaysDue({ office, rows = [], sentOf = () => 0, lastDay, nowMs = Date.now(), perRun = RENT_CATCHUP_PER_RUN, days = RENT_CATCHUP_DAYS } = {}) {
  if (!office || !isYmd(lastDay)) return [];
  const byDate = new Map();
  for (const r of Array.isArray(rows) ? rows : []) if (r && isYmd(r.ref_date)) byDate.set(r.ref_date, r);
  const out = [];
  for (let d = rentCatchUpFrom(office, lastDay, days); d <= lastDay && out.length < perRun; d = addDays(d, 1)) {
    if (!rentDayFinal(office, d)) break;   // later days are not final either
    const rent = Math.round(Number(office.days?.[d]?.rentPence) || 0);
    const row = byDate.get(d);
    if (row?.status === 'ok') {
      if (Math.round(Number(sentOf(row)) || 0) !== rent) out.push(d);
      continue;
    }
    if (!rent) continue;
    if (row && nowMs - Date.parse(row.updated_at || 0) < RENT_RETRY_MS) continue;
    out.push(d);
  }
  return out;
}

/** Rent days not in the books (rent > 0, no ok row), with their age, for the gap notice. */
export function rentGaps({ office, rows = [], lastDay, days = RENT_CATCHUP_DAYS } = {}) {
  if (!office || !isYmd(lastDay)) return [];
  const ok = new Set((Array.isArray(rows) ? rows : []).filter((r) => r?.status === 'ok').map((r) => r.ref_date));
  const out = [];
  for (let d = rentCatchUpFrom(office, lastDay, days); d <= lastDay; d = addDays(d, 1)) {
    const rentPence = Math.round(Number(office.days?.[d]?.rentPence) || 0);
    if (!rentPence || ok.has(d) || !rentDayFinal(office, d)) continue;
    const ageDays = Math.round((Date.parse(`${lastDay}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86400000);
    out.push({ date: d, rentPence, ageDays, notice: ageDays >= GAP_NOTICE_AFTER_DAYS });
  }
  return out;
}

/** The venue notice for one rent day not in the books (system 'Xero' | 'QuickBooks'). */
export function rentGapNotice({ siteName, gap, currency = 'GBP', system = 'Xero' }) {
  const site = String(siteName || 'The food hall office site').trim() || 'The food hall office site';
  const sym = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '£';
  return {
    kind: 'info',
    title: `${system}: food hall rent not posted`,
    body: `${site}: the rent from the food hall kitchens for ${gapDayWords(gap.date)}, ${sym}${(gap.rentPence / 100).toFixed(2)}, is not in ${system}. Check Rent income and Rent due from kitchens are chosen in the ${system} setup for this site. ServOS sends it by itself on the next hourly run once they are.`,
  };
}

/** One id per site, system and day, so the notice is written once however many runs see the gap. */
export function rentGapNoticeId(locationId, date, system = 'xero') {
  return stableUuid(`hall-rent-gap|${system}|${locationId}|${date}`);
}

/** Write the notices for the gaps old enough (venue_messages, as the Xero gap notice). Never throws. */
export async function noticeRentGaps(sb, locationId, siteName, gaps, { currency = 'GBP', system = 'Xero' } = {}) {
  const due = (gaps || []).filter((g) => g.notice);
  if (!due.length) return 0;
  const sentAt = new Date().toISOString();
  const rows = due.map((g) => {
    const n = rentGapNotice({ siteName, gap: g, currency, system });
    return { broadcast_id: rentGapNoticeId(locationId, g.date, system.toLowerCase()), location_id: locationId, kind: n.kind, title: n.title, body: n.body, sent_by: null, sent_by_name: `ServOS ${system} check`, sent_at: sentAt };
  });
  try {
    const { data, error } = await sb.from('venue_messages').upsert(rows, { onConflict: 'broadcast_id,location_id', ignoreDuplicates: true }).select('id');
    if (error) { console.warn('[hall rent] gap notice not written:', error.message); return 0; }
    return (data || []).length;
  } catch (e) { console.warn('[hall rent] gap notice not written:', e?.message); return 0; }
}
