// supabase/functions/_shared/xeroWatch.js
//
// Keeping the Xero link healthy as companies are added (17 Dec 2026). PURE: no Deno, no Supabase.
// Tested by src/lib/accounting/xeroWatch.test.js.
//
// What happened: Xero lets an app connect to a set number of organisations (5 on the free plan). One of
// the 5 was an organisation no site used, left by a sign in that never finished, so a customer who needed
// to sign in again was refused. And the hourly job was stopped by the server's processing limit (2 seconds
// for everything one worker does) for most of 12 Dec: every site ran at the same minute, and each read 14
// days of sales looking for missed days before doing anything else. A worker stopped after Xero hands out
// a new refresh token and before it is saved loses that sign in for good.

/** A number from a text that is the same every time (FNV-1a, 32 bit). */
export function steadyNumber(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/**
 * Does this hourly run look for missed days at this site? Twice a day, 12 hours apart, at hours that
 * differ from site to site, so one worker never does it for every site at once. Twice, so a site whose
 * hour is the busy one just after its day ends still has the other. A notice is only written for a day
 * more than two days old, so nothing is told later than it was.
 */
export function gapScanDue(locationId, nowMs = Date.now()) {
  return new Date(nowMs).getUTCHours() % 12 === steadyNumber(locationId) % 12;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const lower = (v) => String(v || '').toLowerCase();
const createdMs = (c) => {
  const s = String(c?.createdDateUtc || '');
  if (!s) return NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);   // Xero sends UTC with no zone on it
};

/** A connection made longer ago than this was not made by the sign in that has just come back. */
export const SIGN_IN_MINUTES = 30;

/**
 * The connections THIS sign in made that nothing will use, when it ended with nothing stored for the site.
 * Three things must all be true: Xero names this sign in on it, it was first made in the last half hour
 * (one that was already there and was only agreed to again is somebody's), and no site uses the
 * organisation. usedTenantIds null means it could not be read: then nothing is removed.
 */
export function madeByThisSignIn(conns, { authEventId = null, usedTenantIds = null, nowMs = Date.now() } = {}) {
  if (!authEventId || !Array.isArray(usedTenantIds)) return [];
  const used = new Set(usedTenantIds.map(lower));
  return (Array.isArray(conns) ? conns : []).filter((c) => {
    if (!isObj(c) || !c.id || !c.tenantId || used.has(lower(c.tenantId))) return false;
    if (lower(c.authEventId) !== lower(authEventId)) return false;
    const age = nowMs - createdMs(c);
    return Number.isFinite(age) && age > -60000 && age <= SIGN_IN_MINUTES * 60000;
  });
}

/** A connection no site uses is left alone this long: somebody may still be setting the site up. */
export const UNUSED_HOURS = 48;
/** The most one daily tidy removes. More than this is not left overs, it is something wrong: none are. */
export const MOST_REMOVED = 2;

/**
 * The daily tidy: connections to organisations no ServOS site uses. Removes nothing when the sites could
 * not be read, when no site is connected at all, when Xero does not say how old one is, or when there are
 * more than MOST_REMOVED of them, or as many as are in use (tooMany: a person looks).
 */
export function unusedConnections(conns, usedTenantIds, nowMs = Date.now()) {
  if (!Array.isArray(usedTenantIds) || !usedTenantIds.length) return { remove: [], tooMany: 0 };
  const used = new Set(usedTenantIds.map(lower));
  const stray = (Array.isArray(conns) ? conns : []).filter((c) => {
    if (!isObj(c) || !c.id || !c.tenantId || used.has(lower(c.tenantId))) return false;
    const age = nowMs - createdMs(c);
    return Number.isFinite(age) && age >= UNUSED_HOURS * 3600000;
  });
  return stray.length > MOST_REMOVED || stray.length >= used.size ? { remove: [], tooMany: stray.length } : { remove: stray, tooMany: 0 };
}

/** How many organisations are connected. Two people connected to one organisation use one place. */
export function organisationsConnected(tenantIds) {
  return new Set((Array.isArray(tenantIds) ? tenantIds : []).filter(Boolean).map(lower)).size;
}

/** Xero's free plan. The secret XERO_CONNECTION_LIMIT says otherwise once the plan is changed. */
export const FREE_PLAN_LIMIT = 5;
export function connectionLimit(raw) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : FREE_PLAN_LIMIT;
}

/** A line for the watchdog when the places are nearly gone (the last tenth, at least one), else null. */
export function connectionLimitWarning(used, limit) {
  const left = limit - used;
  if (left > Math.max(1, Math.floor(limit / 10))) return null;
  if (left <= 0) return `All ${limit} places are used. The next company cannot connect, and one that has to sign in again may be refused`;
  return `${used} of ${limit} places are used, so ${left === 1 ? 'one more company' : `${left} more companies`} can connect`;
}

/** The daily tidy runs once a day: with nothing from it for this long, nobody is counting. */
export const TIDY_STALE_HOURS = 30;

/**
 * The watchdog's line about places, from what the daily tidy saved ({ used, plan_limit, too_many, checked_at }).
 * null row: the tidy has never run, so our own count is used (it cannot see a connection no site uses).
 */
export function placesLine(row, ownCount, limit, nowMs = Date.now()) {
  if (!row) return connectionLimitWarning(ownCount, limit);
  const hours = (nowMs - Date.parse(row.checked_at || '')) / 3600000;
  if (!(hours <= TIDY_STALE_HOURS)) return `The daily count of companies connected to Xero last worked ${Number.isFinite(hours) ? `${Math.round(hours)} hours ago` : 'at an unknown time'}, so nobody is watching the places`;
  if (Number(row.too_many) > 0) return `${row.too_many} companies are connected to Xero and no site uses them. They were left for a person to look at`;
  return connectionLimitWarning(Number(row.used) || 0, limit);
}

/** Days not sent before anybody is told. One is often a setup question the site is already being asked. */
export const DAYS_BEHIND = 2;
/** A site with no day sent for this long is asked about, even when nothing was written down as failed. */
export const QUIET_DAYS = 3;

/**
 * The sites whose sales are not reaching Xero. sites: [{ locationId, connectedAt, startDate }], the ones that
 * send by themselves and are connected. rows: their daily rows of the last week, any status.
 *   behind  [{ locationId, days }]  DAYS_BEHIND or more days written down as not sent (never one before the
 *           site's first invoice day);
 *   quiet   [locationId]  nothing sent for QUIET_DAYS and nothing written down either (a run stopped before it
 *           could write). Only a fault if the site sold something, so the caller looks before saying so.
 */
export function xeroNotArriving(sites, rows, nowMs = Date.now()) {
  const behind = []; const quiet = [];
  const day = (n) => new Date(nowMs - n * 86400000).toISOString().slice(0, 10);
  for (const s of Array.isArray(sites) ? sites : []) {
    const mine = (Array.isArray(rows) ? rows : []).filter((r) => r?.location_id === s.locationId && r.ref_date && !(s.startDate && String(r.ref_date) < String(s.startDate)));
    const failed = new Set(mine.filter((r) => r.status !== 'ok').map((r) => String(r.ref_date)));
    if (failed.size >= DAYS_BEHIND) { behind.push({ locationId: s.locationId, days: failed.size }); continue; }
    const settled = Date.parse(s.connectedAt || '') < nowMs - (QUIET_DAYS + 1) * 86400000 && !(s.startDate && String(s.startDate) > day(QUIET_DAYS + 1));
    if (settled && !mine.some((r) => r.status === 'ok' && String(r.ref_date) >= day(QUIET_DAYS))) quiet.push(s.locationId);
  }
  return { behind, quiet };
}
