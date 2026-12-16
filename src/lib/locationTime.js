/**
 * Location-aware time utilities
 * 
 * "Today" for a restaurant is NOT midnight UTC or midnight device-local.
 * It's midnight in the location's timezone, shifted by the business_day_start.
 * 
 * businessDayStart: "06:00" means the new reporting day starts at 6am.
 * Checks closed between midnight and 6am belong to the PREVIOUS business day.
 */

import { platformSupabase, getLocationId, getActiveLocationSync } from './supabase';
import { setActiveCurrency } from './currency';
import { setActiveTimezone } from './venueDates';
import { resolveLocalDateTime } from './openingHours';

// v5.5.11: per-location cache. The previous module-level cache returned the
// SAME config for every caller regardless of which location they were at.
// In a multi-location setup that's wrong — each location has its own
// timezone, business_day_start, and shifts schedule. We now key the cache
// by location id so each location gets its own config.
const _locationConfigCache = new Map();

// 5.12.58: the Back Office money, phone format and payroll fields (the region pack) follow the
// active currency, and only the venue being worked on may set it. It used to be set by EVERY read
// (another venue's config for a report, a supplier, a site list) and only on a cache miss, so a US
// site switched to after a UK one kept the pound sign, the +44 phone format and the National
// Insurance box, and staff texts were read as UK numbers. Now: set on every read of the ACTIVE
// venue, cache hit or miss, never by another venue's read, and again on every location switch.
function isActiveVenue(locationId, explicitLocationId) {
  if (!explicitLocationId) return true;
  let active = null;
  try { active = getActiveLocationSync(); } catch { /* no location yet */ }
  // No venue saved on this device (a kiosk or customer page opened by link): the venue asked for is
  // the only one in play, as before. Only a read of a DIFFERENT venue than the active one is skipped.
  if (!active || typeof active === 'object') return true;
  return String(active) === String(locationId);
}
function adoptCurrency(cfg, locationId, explicitLocationId) {
  if (cfg && cfg.currency && isActiveVenue(locationId, explicitLocationId)) {
    setActiveCurrency(cfg.currency);
    // 5.12.57 (batch 8): the venue's clock rides with its currency, so times read on its own zone
    if (cfg.timezone) setActiveTimezone(cfg.timezone);
  }
  return cfg;
}

export async function getLocationConfig(explicitLocationId = null) {
  // Resolve location id. The previous version did .from('locations').limit(1)
  // with no filter — it just pulled whichever location the DB happened to
  // return first. In multi-location, that's an unpredictable bug source for
  // shift boundaries (causes shifts to open/close at the wrong location's
  // business_day_start time).
  let locationId = explicitLocationId;
  if (!locationId) {
    try { locationId = await getLocationId(); } catch (e) { void e; }
  }
  if (!locationId || locationId === 'loc-demo') {
    // No real location — return fallback defaults so callers don't crash.
    return { timezone: 'Europe/London', businessDayStart: '06:00', shifts: [], collectionLeadMinutes: 30 };
  }

  if (_locationConfigCache.has(locationId)) {
    return adoptCurrency(_locationConfigCache.get(locationId), locationId, explicitLocationId);
  }

  // Cross-DB join — platform.locations.id ≠ ops.locations.id in general.
  // We must resolve via platform.locations.ops_location_id, NOT id, and we
  // must NOT fall back to .limit(1) which would return another tenant's
  // row when no match exists (active wrong-row-targeting bug).
  // Also include opening_hours in the select so kiosk + online surfaces
  // and any future hour-aware report can read the location's schedule
  // through the same cached config.
  if (platformSupabase) {
    try {
      const select = 'id, timezone, business_day_start, shifts, collection_lead_minutes, opening_hours, currency';
      // First try the right join key.
      const r1 = await platformSupabase.from('locations').select(select).eq('ops_location_id', locationId).maybeSingle();
      let row = r1.data;
      // Legacy rows may have id == ops_location_id (created before the join
      // column existed). Try matching on id ONLY when ops_location_id missed,
      // and ALWAYS scoped to one specific value (never .limit(1)).
      if (!row) {
        const r2 = await platformSupabase.from('locations').select(select).eq('id', locationId).maybeSingle();
        row = r2.data;
      }
      if (row) {
        // v5.5.326: the location's currency for money() everywhere, persisted to localStorage so it
        // resolves from the first render. 5.12.58: set by adoptCurrency below, for the active venue only.
        const cfg = {
          timezone: row.timezone || 'Europe/London',
          businessDayStart: row.business_day_start || '06:00',
          shifts: row.shifts || [],
          opening_hours: row.opening_hours || null,
          // KITCHEN START: how far ahead of a promised collection the kitchen
          // begins. Set in Location Settings. Drives sent_at on a pre-order.
          collectionLeadMinutes: typeof row.collection_lead_minutes === 'number' ? row.collection_lead_minutes : 30,
          // COLLECTION WAIT: what a customer is told. Filled by the defensive
          // read below, because these columns are newer than this select and
          // joining them here would empty the whole row on an unmigrated venue
          // — which would take the timezone and currency down with them.
          quoteLeadMinutes: null,
          busyRule: {},
          currency: row.currency || 'GBP',
        };
        try {
          const { data: q } = await platformSupabase.from('locations')
            .select('online_collection_lead_min, online_busy_step_orders, online_busy_step_minutes, online_busy_max_minutes')
            .eq('id', row.id ?? locationId).maybeSingle();
          if (q) {
            if (typeof q.online_collection_lead_min === 'number') cfg.quoteLeadMinutes = q.online_collection_lead_min;
            cfg.busyRule = {
              stepOrders: q.online_busy_step_orders,
              stepMinutes: q.online_busy_step_minutes,
              maxMinutes: q.online_busy_max_minutes,
            };
          }
        } catch { /* not migrated — staff fall back to the kitchen-start lead */ }
        _locationConfigCache.set(locationId, cfg);
        return adoptCurrency(cfg, locationId, explicitLocationId);
      }
    } catch (e) { console.warn('[locationTime] platform DB read failed:', e?.message); }
  }

  // Fallback defaults
  const fallback = { timezone: 'Europe/London', businessDayStart: '06:00', shifts: [], collectionLeadMinutes: 30 };
  _locationConfigCache.set(locationId, fallback);
  return fallback;
}

/** 5.12.311: a site's own currency, from its config if this tab has read it, else null. No side effects. */
export function siteCurrency(locationId) {
  return (locationId && _locationConfigCache.get(locationId)?.currency) || null;
}

export function clearLocationConfigCache() {
  _locationConfigCache.clear();
}

// 5.12.58: a screen that belongs to one site (Workforce) sets that site's region before it draws, so
// its money, phone format and payroll fields are the site's own whatever was open before. Resolves
// with the config; a failed read leaves the currency as it was.
export async function adoptVenueRegion(locationId) {
  const cfg = await getLocationConfig(locationId);
  if (cfg && cfg.currency) {
    setActiveCurrency(cfg.currency);
    if (cfg.timezone) setActiveTimezone(cfg.timezone);   // 5.12.57: and the site's clock
  }
  return cfg;
}

// 5.12.58: a Back Office location switch (setLocationId) reads the new venue's config, which sets
// its currency, then tells the screens (rpos-region-changed) so they draw with its region pack.
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('rpos-location-changed', (e) => {
    const id = e?.detail?.locationId;
    if (!id) return;
    getLocationConfig(id).then(() => {
      try { window.dispatchEvent(new CustomEvent('rpos-region-changed', { detail: { locationId: id } })); } catch { /* old browser */ }
    }).catch(() => {});
  });
}

// v5.10.3: ANOTHER venue's report clock, { timezone, businessDayStart }, read the way
// getLocationConfig reads it (platform locations by ops_location_id, then id; no row =
// London, 06:00) but with no side effects. getLocationConfig sets the Back Office currency
// from the row it reads and caches it, so calling it for every venue in Location compare
// would switch £ to $ whenever a US venue came last. A failed read throws.
export async function getVenueClock(locationId) {
  const fallback = { timezone: 'Europe/London', businessDayStart: '06:00' };
  if (!locationId || locationId === 'loc-demo') return fallback;
  const cached = _locationConfigCache.get(locationId);
  if (cached) return { timezone: cached.timezone, businessDayStart: cached.businessDayStart };
  if (!platformSupabase) return fallback;
  const select = 'timezone, business_day_start';
  const r1 = await platformSupabase.from('locations').select(select).eq('ops_location_id', locationId).maybeSingle();
  if (r1.error) throw r1.error;
  let row = r1.data;
  if (!row) {
    // Legacy rows where id == ops_location_id. Like getLocationConfig, a miss here
    // (including an id that is not a uuid) is "no row", not a failure.
    const r2 = await platformSupabase.from('locations').select(select).eq('id', locationId).maybeSingle();
    row = r2.data;
  }
  if (!row) return fallback;
  return { timezone: row.timezone || 'Europe/London', businessDayStart: row.business_day_start || '06:00' };
}

/**
 * Get the start of the current business day in the location's timezone.
 * 
 * Example: timezone = 'Europe/London', businessDayStart = '06:00'
 * If it's currently 04:00 London time, today's business day HASN'T started yet,
 * so we return yesterday's 06:00 as the start.
 */
export function getBusinessDayStart(config) {
  const { timezone = 'Europe/London', businessDayStart = '06:00' } = config || {};
  const [startHour, startMin] = businessDayStart.split(':').map(Number);

  // Get current time in location timezone
  const now = new Date();
  const localeStr = now.toLocaleString('en-CA', { timeZone: timezone }); // en-CA gives YYYY-MM-DD format
  const [datePart, timePart] = localeStr.split(', ');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute] = timePart.split(':').map(Number);

  // Build today's business day start in that timezone
  const todayStart = new Date(`${datePart}T${businessDayStart}:00`);

  // If we haven't reached today's business day start yet, use yesterday's
  const currentMinutes = hour * 60 + minute;
  const startMinutes   = startHour * 60 + startMin;

  if (currentMinutes < startMinutes) {
    todayStart.setDate(todayStart.getDate() - 1);
  }

  // Convert back to UTC for Supabase queries
  // We need to express "6am London time on 2026-04-16" as UTC
  const tzOffset = getTimezoneOffset(timezone, todayStart);
  const utcStart = new Date(todayStart.getTime() - tzOffset);
  return utcStart;
}

/**
 * Get timezone offset in ms for a given timezone at a specific date
 */
function getTimezoneOffset(timezone, date) {
  const utcStr = date.toLocaleString('en-US', { timeZone: 'UTC' });
  const tzStr  = date.toLocaleString('en-US', { timeZone: timezone });
  return new Date(utcStr) - new Date(tzStr);
}

/**
 * Get the currently active shift name based on location time
 */
export function getCurrentShift(config) {
  const { timezone = 'Europe/London', shifts = [] } = config || {};
  if (!shifts.length) return null;

  const now = new Date();
  const timeStr = now.toLocaleString('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const [h, m] = timeStr.split(':').map(Number);
  const currentMinutes = h * 60 + m;

  return shifts.find(s => {
    const [sh, sm] = s.start.split(':').map(Number);
    const [eh, em] = s.end.split(':').map(Number);
    const start = sh * 60 + sm;
    const end   = eh * 60 + em;
    return currentMinutes >= start && currentMinutes < end;
  }) || null;
}

// v5.7.31: buildScheduleCtx moved VERBATIM to scheduleCtx.js (pure, no
// supabase import) so checkTotals.js can load under Node's test runner.
// Re-exported here so all 25+ existing `from './locationTime'` imports are
// untouched. Behaviour identical.
export { buildScheduleCtx } from './scheduleCtx.js';

// ── venue-local bucketing of historical timestamps (v5.7.24) ─────────────────
// Formatters are cached per timezone — constructing Intl.DateTimeFormat inside
// a readings loop is expensive (same pattern as rankQuickPicks in quickRank.js).

const _minuteFmtCache = new Map();
/**
 * Minutes since midnight of a timestamp on the VENUE's wall clock. For comparing
 * historical readings against schedule windows (due/missed) — device-local
 * getHours() puts a reading in the wrong window on a wrong-tz machine.
 * Unknown tz id falls back to device-local minutes.
 */
export function minutesInTz(ts, timezone) {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (isNaN(d.getTime())) return null;
  const tz = timezone || 'Europe/London';
  try {
    let fmt = _minuteFmtCache.get(tz);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
      _minuteFmtCache.set(tz, fmt);
    }
    const [h, m] = fmt.format(d).split(':').map(Number);
    return ((h === 24 ? 0 : h) * 60) + m; // some runtimes emit "24" at midnight
  } catch {
    return d.getHours() * 60 + d.getMinutes();
  }
}

const _ymdFmtCache = new Map();
/**
 * The VENUE-local calendar day (YYYY-MM-DD) a timestamp falls on — which
 * business day a reading belongs to, never the device's date.
 */
export function ymdInTz(ts, timezone) {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (isNaN(d.getTime())) return null;
  const tz = timezone || 'Europe/London';
  try {
    let fmt = _ymdFmtCache.get(tz);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
      _ymdFmtCache.set(tz, fmt);
    }
    return fmt.format(d);
  } catch {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
}

/**
 * The venue calendar day `ymd` as real instants: [fromIso, toIso) = venue
 * midnight to next venue midnight, DST-correct via resolveLocalDateTime.
 * Replaces the device-midnight todayBounds() in the ops due/missed views.
 */
export function venueDayBoundsIso(ymd, timezone) {
  const tz = timezone || 'Europe/London';
  const [y, m, d] = ymd.split('-').map(Number);
  const nextYmd = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return {
    fromIso: resolveLocalDateTime(ymd, 0, tz).toISOString(),
    toIso: resolveLocalDateTime(nextYmd, 0, tz).toISOString(),
  };
}

/**
 * Format a date/timestamp in the location's timezone
 */
export function formatInLocationTz(date, timezone, opts = {}) {
  return new Date(date).toLocaleString('en-GB', {
    timeZone: timezone || 'Europe/London',
    ...opts,
  });
}

/**
 * Get "today" start as a plain Date object for Supabase .gte() queries
 * Falls back to midnight UTC if config not loaded yet
 */
export function getTodayStartFallback() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// ── Show item images setting ──────────────────────────────────────────────────
let _showItemImages = null;

export async function getShowItemImages(supabase, locationId) {
  if (_showItemImages !== null) return _showItemImages;
  try {
    const { data } = await supabase.from('locations').select('show_item_images').eq('id', locationId).single();
    _showItemImages = data?.show_item_images ?? false;
  } catch {
    _showItemImages = false;
  }
  return _showItemImages;
}

export function clearShowItemImagesCache() {
  _showItemImages = null;
}
