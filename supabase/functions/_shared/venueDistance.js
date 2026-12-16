// supabase/functions/_shared/venueDistance.js
//
// 5.12.311: the clock in distance is SHOWN and TYPED in feet at a US venue. It is stored in metres
// everywhere (wf_venue_settings.clock_geofence.radius_m) and the check that allows or refuses a clock
// in (staff-portal judgeFence) works in metres, as before. Only the box and the words convert, here.
//
// A whole number of feet is rarely a whole number of metres (300 feet is 91.44), so a distance typed in
// feet is kept to the centimetre. Rounded to whole metres, 300 would come back as 299.
//
// PURE: imports only venueWords.js; node --test, the browser and the edge functions load it.

import { usWords } from './venueWords.js';

const FOOT = 0.3048;    // exact, by definition
const MILE = 1609.344;

/** The limits the setting has always had, in metres: under 50 m honest staff are refused on GPS drift. */
export const FENCE_MIN_M = 50;
export const FENCE_MAX_M = 2000;

/** Metres as whole feet. */
export const feetOf = (metres) => Math.round(Number(metres) / FOOT);

/** Feet as metres, to the centimetre: feetOf() gives the same whole number back. */
export const metresOf = (feet) => Math.round(Number(feet) * FOOT * 100) / 100;

/** The limits as a US venue reads them: 164 and 6562 feet. */
export const FENCE_MIN_FT = feetOf(FENCE_MIN_M);
export const FENCE_MAX_FT = feetOf(FENCE_MAX_M);

const inLimits = (metres) => Math.min(FENCE_MAX_M, Math.max(FENCE_MIN_M, metres));

/**
 * The metres to keep for a distance typed in feet. `saved` is the setting as it is stored now: when the
 * number typed is the one that setting already shows, the stored metres stay exactly as they are.
 */
export function fenceMetres(feet, saved = null) {
  const ft = Math.round(Number(feet));
  if (!Number.isFinite(ft) || ft <= 0) return saved ?? 150;
  if (saved != null && feetOf(saved) === ft) return saved;
  return inLimits(metresOf(ft));
}

/** What a save writes. A US venue keeps the centimetres; everywhere else whole metres, as always. */
export function fenceToSave(metres, venue) {
  if (!usWords(venue)) return inLimits(parseInt(metres, 10) || 150);
  return inLimits(Math.round(Number(metres) * 100) / 100 || 150);
}

/** A distance in words on the settings page: '150m', or '492 feet' at a US venue. */
export function distanceWords(metres, venue) {
  if (!usWords(venue)) return `${metres}m`;
  const ft = feetOf(metres);
  if (ft >= 1000) return `${(Number(metres) / MILE).toFixed(1)} miles`;
  return ft === 1 ? '1 foot' : `${ft} feet`;
}

/**
 * What a refused clock in says. The decision and every other reason are judgeFence's own; only the
 * "You are about 180m from the venue" line is said in feet or miles at a US venue.
 */
export function fenceReason(judged, venue) {
  if (!usWords(venue) || judged?.verdict !== 'outside' || judged.distance_m == null) return judged?.reason;
  return `You are about ${distanceWords(judged.distance_m, venue)} from the venue. You can clock in once you arrive.`;
}
