// src/lib/foodHall/officeRent.js: the browser's read of a food hall office site's takings (31 Dec 2026).
//
// The rent of every kitchen is the office site's takings (supabase/functions/_shared/hallRentTakings.js,
// the database's food_hall_office_rent). This file is the one door the Back Office uses, with a
// session cache so a company without a food hall pays for ONE quick look per site, then nothing:
//   - a site the database says is not a hall office is remembered as such for 30 minutes;
//   - before the SQL runs (the function is missing) nothing is asked again for 10 minutes;
//   - a failed read is never remembered and never shown as rent of 0 (the caller gets `error`).

import { fetchOfficeRent, rentPenceBetween, rentOnDay, labourPct, HALL_RENT_UNREAD } from '../../../supabase/functions/_shared/hallRentTakings.js';

export { rentPenceBetween, rentOnDay, labourPct, HALL_RENT_UNREAD };

const NOT_OFFICE_MS = 30 * 60 * 1000;
const MISSING_MS = 10 * 60 * 1000;
const notOffice = new Map();   // site id -> remembered until (ms)
let missingUntil = 0;

/**
 * The office sites among `ids` and their rent per business day.
 * @returns {Promise<{ offices: Record<string, { currency: string|null, rentPence: number, days: Record<string, { rentPence: number, netPence: number, kitchens: number }> }>, missing: boolean, error: string|null }>}
 */
export async function officeRentFor(client, ids, fromDay, toDay, { nowMs = Date.now() } = {}) {
  if (missingUntil > nowMs) return { offices: {}, missing: true, error: null };
  const ask = [...new Set((ids || []).map((x) => String(x || '')).filter(Boolean))].filter((id) => !((notOffice.get(id) || 0) > nowMs));
  if (!ask.length) return { offices: {}, missing: false, error: null };
  const res = await fetchOfficeRent(client, ask, fromDay, toDay);
  if (res.missing) { missingUntil = nowMs + MISSING_MS; return res; }
  // Second review: the database answers EVERY site that is or was an office site (whatever the
  // dates), so a site missing from a good answer is definitely not one. Never remembered from a
  // failed or uncertain read.
  if (!res.error && !res.unsure) for (const id of ask) if (!res.offices[id]) notOffice.set(id, nowMs + NOT_OFFICE_MS);
  return res;
}

/** Forget everything (tests, and a sign out). */
export function forgetOfficeRent() { notOffice.clear(); missingUntil = 0; }
