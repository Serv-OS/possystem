// src/lib/bookings/optimiser.js
//
// Table Bookings — the table-combination optimiser. Pure functions only: no
// store, no Supabase, no React (mirrors src/lib/waitlist/waitlist.js), so the
// whole module runs under node:test.
//
// Implements OPTIMISER.md from the design handoff exactly, with one deliberate
// divergence: the handoff prototype's suggest() IGNORED the protect-large-tables
// toggle (always applied the +10). The spec's own test table requires the toggle
// to matter ("Protection off → 8-top ranks on waste alone"), so the spec wins.
//
// A combination is only legal within a join group — an ORDERED run of
// physically adjacent tables, authored per venue in FloorPlanBuilder and stored
// on booking_rules.join_groups. Only consecutive members may combine.
//
// 16 Oct 2026 (bookings audit item 7): a table that is in NO join group is still
// a table. It used to be offered nowhere (Provo T3, and every slot greyed on the
// Leeds, Huddersfield and Birmingham widgets, which have no groups at all). Every
// table outside a group is now a single table candidate with the same scoring;
// joins still only form inside a group.

// ── scoring weights — THE tuning surface. An operator complaint of "it keeps
//    suggesting the wrong table" is almost always a conversation about these. ──
export const WEIGHTS = {
  WASTE: 4,        // per wasted seat — an empty seat is lost revenue
  JOIN: 6,         // per table beyond the first — joins cost staff effort + flexibility
  PROTECT: 10,     // burning a 6+ top on a party ≤ 4 (only when protectLargeTables)
  BAR: 6,          // bar seating for a party > 1 — last resort, not a real table
};

export const DEFAULT_TURN_BANDS = { '1-2': 90, '3-4': 105, '5-6': 120, '7+': 150 };
export const DEFAULT_RULES = {
  maxJoin: 3,
  tolerance: 2,            // wasted-seat tolerance
  protectLargeTables: true,
  pacingCap: 12,           // covers per 15-minute window
};

// ── time helpers ──────────────────────────────────────────────────────────────
export const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const toHM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// ── turn bands ────────────────────────────────────────────────────────────────
export const bandLabel = (party) => (party <= 2 ? '1-2' : party <= 4 ? '3-4' : party <= 6 ? '5-6' : '7+');
export function turnFor(party, turnBands = DEFAULT_TURN_BANDS) {
  return Number(turnBands[bandLabel(party)]) || DEFAULT_TURN_BANDS[bandLabel(party)];
}

// ── free check — half-open interval overlap ───────────────────────────────────
// bookings: [{ id, tables: ['t1','t3'], startMin, turnMinutes, status }]
// A booking ending exactly at another's start does NOT conflict — turn times
// include the reset. 'departed' and dead statuses never block. 'expired'
// (v5.7.21) is a pending_payment booking the guest never paid for - its
// tables are FREED (mirrors create_booking's conflict exclusion, 20260824).
const BLOCKING_EXCLUDED = new Set(['departed', 'cancelled', 'no_show', 'expired']);
export function isTableFree(tableId, startMin, endMin, bookings = [], { skipId = null } = {}) {
  return !(bookings || []).some((b) => {
    if (b.id === skipId || BLOCKING_EXCLUDED.has(b.status)) return false;
    if (!Array.isArray(b.tables) || !b.tables.includes(tableId)) return false;
    const s = b.startMin, e = b.startMin + b.turnMinutes;
    return s < endMin && e > startMin;
  });
}

// ── pacing — separate from combination; the kitchen is the constraint ─────────
// Covers arriving within ±7 minutes (inclusive) of t, regardless of tables.
export function paceAt(t, bookings = []) {
  return (bookings || [])
    .filter((b) => !BLOCKING_EXCLUDED.has(b.status))
    .filter((b) => b.startMin >= t - 7 && b.startMin <= t + 7)
    .reduce((s, b) => s + (b.covers || 0), 0);
}

// 16 Oct 2026 (bookings audit item 14): is a slot full for THIS party? The party
// being added counts: cap 12 with 10 booked takes a party of 2, never a party of
// 8. A cap of 0 or less means no cap.
export function paceFull(load, party, cap) {
  const c = Number(cap);
  if (!Number.isFinite(c) || c <= 0) return false;
  return (Number(load) || 0) + Math.max(0, Number(party) || 0) > c;
}

// 16 Oct 2026: the biggest party the online page may offer. A party bigger than the pacing cap
// can never be booked online (paceFull is true on an empty day), so the picker stops at the cap
// and the slots and book actions clamp to the same ceiling. No cap set: the ceiling (12).
export function maxPartyForCap(cap, ceiling = 12) {
  const c = Number(cap);
  const top = Math.max(1, Math.round(Number(ceiling) || 12));
  return (Number.isFinite(c) && c > 0) ? Math.max(1, Math.min(top, Math.floor(c))) : top;
}

// ── the optimiser ─────────────────────────────────────────────────────────────
// tables:     [{ id, label, covers, section }]
// joinGroups: [{ id, label, tableIds: [...], kind }] — ordered = adjacent;
//             kind 'bar' marks stool runs (no table service penalty).
// Returns the top `limit` candidates, score ascending (lower is better):
//   { set, label, cap, waste, score, n, section, reasons: [...] }
export function suggestTables({
  party,
  time,                      // 'HH:MM' — or pass startMin directly
  startMin = null,
  tables = [],
  bookings = [],
  joinGroups = [],
  turnBands = DEFAULT_TURN_BANDS,
  rules = DEFAULT_RULES,
  turnMinutes = null,        // a package turn overrides the band entirely
  skipBookingId = null,      // ignore this booking's own footprint (editing/moving)
  limit = 3,
}) {
  const n0 = Math.max(1, Math.round(Number(party) || 1));
  const start = Number.isFinite(startMin) ? startMin : toMin(time);
  const turn = Number.isFinite(turnMinutes) && turnMinutes > 0 ? turnMinutes : turnFor(n0, turnBands);
  const end = start + turn;
  const maxJoin = Math.max(1, Number(rules.maxJoin) || DEFAULT_RULES.maxJoin);
  const tol = Math.max(0, Number.isFinite(Number(rules.tolerance)) ? Number(rules.tolerance) : DEFAULT_RULES.tolerance);
  const protect = rules.protectLargeTables !== false;

  const byId = new Map(tables.map((t) => [t.id, t]));
  const free = (id) => isTableFree(id, start, end, bookings, { skipId: skipBookingId });

  const candidates = [];
  const consider = (set, kind = null) => {
    const n = set.length;
    if (!set.every(free)) return;
    const cap = set.reduce((s, id) => s + (byId.get(id).covers || 0), 0);
    if (cap < n0) return;
    const waste = cap - n0;
    if (waste > tol) return;

    let score = waste * WEIGHTS.WASTE + (n - 1) * WEIGHTS.JOIN;
    const reasons = [];
    reasons.push(waste === 0
      ? 'Exact fit — no seat left empty'
      : `${waste} seat${waste > 1 ? 's' : ''} spare, inside the ${tol}-seat tolerance`);
    if (n > 1) {
      reasons.push(`Joins ${set.map((id) => byId.get(id).label || id).join(' + ')} — same run, one server section`);
    }
    if (protect && n === 1 && (byId.get(set[0]).covers || 0) >= 6 && n0 <= 4) {
      score += WEIGHTS.PROTECT;
      reasons.push(`Burns a ${cap}-top on a party of ${n0} — held back unless nothing else fits`);
    }
    if (kind === 'bar' && n0 > 1) {
      score += WEIGHTS.BAR;
      reasons.push('Bar stools — no table service');
    }
    // Downstream cost — what this choice leaves for walk-ins. This is what
    // makes the ranking legible to the operator; never reduce it away.
    const rest = tables.filter((t) => !set.includes(t.id) && free(t.id));
    const twos = rest.filter((t) => (t.covers || 0) <= 2).length;
    reasons.push(`Leaves ${rest.length} table${rest.length === 1 ? '' : 's'} free at ${toHM(start)}, ${twos} of them two-tops for walk-ins`);

    candidates.push({
      id: set.join('+'),
      set,
      label: set.map((id) => byId.get(id).label || id).join(' + '),
      cap,
      waste,
      score,
      n,
      section: byId.get(set[0]).section || null,
      reasons,
    });
  };
  const grouped = new Set();
  for (const group of joinGroups || []) {
    const ids = (group.tableIds || []).filter((id) => byId.has(id));
    for (const id of ids) grouped.add(id);
    for (let i = 0; i < ids.length; i++) {
      for (let n = 1; n <= Math.min(maxJoin, ids.length - i); n++) {
        consider(ids.slice(i, i + n), group.kind || null);
      }
    }
  }
  // 16 Oct 2026: every table outside any join group, on its own, same scoring. A Bar section
  // seat keeps the bar penalty its group would have given it, so a real table wins.
  for (const t of tables) {
    if (!grouped.has(t.id)) consider([t.id], String(t.section || '').toLowerCase() === 'bar' ? 'bar' : null);
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates.slice(0, Math.max(1, limit));
}

// ── booking-row normaliser (store camelCase → optimiser shape) ────────────────
// Store bookings carry startTime 'HH:MM'/'HH:MM:SS' + turnMinutes; the pure
// functions want minutes. Kept here so every consumer normalises identically.
export function toOptimiserBooking(b) {
  if (!b) return null;
  const startMin = Number.isFinite(b.startMin) ? b.startMin : toMin(String(b.startTime || b.start || '00:00').slice(0, 5));
  return {
    id: b.id,
    tables: Array.isArray(b.tables) ? b.tables : (b.primaryTableId ? [b.primaryTableId] : []),
    startMin,
    turnMinutes: Number(b.turnMinutes || b.turn) || 90,
    covers: Number(b.covers) || 1,
    status: b.status || 'confirmed',
  };
}

// A live POS tab blocks its table exactly like a dining booking (Peter,
// 13 Aug: an open table means no one else can be seated on it). A session has
// no end time, so the expected window is seatedAt -> seatedAt + the covers
// turn band, and while the tab stays open it never releases sooner than
// nowMin + 30. Tables whose session came from seating a BOOKING are skipped --
// that booking's own dining footprint already blocks them (no double-count).
// Only meaningful for TODAY -- callers gate on the viewed date.
// v5.7.23 - epochToMin: caller-supplied epoch-ms -> minute-of-day converter on
// the VENUE clock (the module stays pure and environment-free, so the venue
// timezone must come IN from the caller; the fallback is the runtime's local
// clock, which is only right when device and venue agree).
export function sessionsToBlocks(tables, bookings, turnBands = DEFAULT_TURN_BANDS, nowMin = 0, epochToMin = null) {
  const seatedTables = new Set();
  for (const b of bookings || []) {
    if (b && b.status === 'dining') for (const id of b.tables || []) seatedTables.add(id);
  }
  const blocks = [];
  for (const t of tables || []) {
    if (!t || t.parentId || !t.session || seatedTables.has(t.id)) continue;
    let startMin = nowMin;
    const seated = Number(t.session.seatedAt);
    if (Number.isFinite(seated) && seated > 0) {
      if (typeof epochToMin === 'function') {
        startMin = epochToMin(seated);
      } else {
        const d = new Date(seated);
        startMin = d.getHours() * 60 + d.getMinutes();
      }
    }
    if (startMin > nowMin) startMin = 0; // seated before midnight -- open since day start
    const covers = Number(t.session.covers) || 2;
    const turn = Math.max(turnFor(covers, turnBands), nowMin - startMin + 30);
    blocks.push({ id: `sess-${t.id}`, tables: [t.id], startMin, turnMinutes: turn, covers, status: 'dining' });
  }
  return blocks;
}

// ── service periods and booking rules (16 Oct 2026, bookings audit section 3 item 6) ──────────
// Per venue (booking_rules, migration 20261016e):
//   servicePeriods  [{ id, name, days: [1..7], start: 'HH:MM', end: 'HH:MM', lastSeating: 'HH:MM' | null }]
//                   days are ISO weekdays (1 Monday, 7 Sunday). An end at or before the start runs
//                   past midnight (dinner 18:00 to 01:00). lastSeating is the latest start time
//                   offered; without it the last slot is the one before the end.
//   closedWeekdays  [1..7] days with no service at all (closed Mondays)
//   dateBlocks      [{ id, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', label, start?, end?, onlineOnly? }]
//                   with no times the whole service day is closed (holidays); with start and end
//                   only those times are (an evening private hire). onlineOnly blocks the widget only.
//   minNoticeMinutes  online bookings need this much notice (the host stand is never held to it)
//   widgetMaxDaysAhead  online bookings open this many days ahead
// No servicePeriods: the old single window (serviceStart to serviceEnd) every day, as before. An end
// at or before the start (17:00 to 01:00) used to offer nothing; it now seats until midnight on
// the same date and never after (no live venue has one, checked 16 Oct 2026).
// A booking belongs to the calendar date it starts on. A service may END past midnight, but its
// last seating is 23:59 at the latest (every free check reads one date's bookings); closed days
// and whole day blocks follow the day the service STARTS on. Minutes are minutes of the day on the VENUE clock; "now" comes in from the
// caller (buildScheduleCtx with the venue timezone), never from this module.

const HM_RE = /^\d{1,2}:\d{2}$/;
const isHMValue = (s) => HM_RE.test(String(s || '').slice(0, 5)) && toMin(String(s).slice(0, 5)) < 1440;
const isISODay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
export const WEEKDAY_SHORT = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };
export const WEEKDAY_PLURAL = { 1: 'Mondays', 2: 'Tuesdays', 3: 'Wednesdays', 4: 'Thursdays', 5: 'Fridays', 6: 'Saturdays', 7: 'Sundays' };
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ISO weekday of a 'YYYY-MM-DD' (1 Monday to 7 Sunday). Read as a calendar date, no timezone.
export function isoWeekday(dateISO) {
  const [y, m, d] = String(dateISO || '').split('-').map(Number);
  const w = new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1)).getUTCDay();
  return w === 0 ? 7 : w;
}
export function addDaysISO(dateISO, n) {
  const [y, m, d] = String(dateISO || '').split('-').map(Number);
  return new Date(Date.UTC(y || 1970, (m || 1) - 1, (d || 1) + (Number(n) || 0))).toISOString().slice(0, 10);
}
export function daysBetweenISO(fromISO, toISO) {
  const a = Date.parse(`${fromISO}T00:00:00Z`), b = Date.parse(`${toISO}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}
// 'Thu 25 Dec', the way a host says a date.
export function sayDay(dateISO) {
  if (!isISODay(dateISO)) return String(dateISO || '');
  const [, m, d] = dateISO.split('-').map(Number);
  return `${WEEKDAY_SHORT[isoWeekday(dateISO)]} ${d} ${MONTH_SHORT[m - 1]}`;
}

// One period with its minutes worked out. null when it cannot be used.
export function normalisePeriod(p, i = 0) {
  if (!p || !isHMValue(p.start) || !isHMValue(p.end)) return null;
  const days = [...new Set((Array.isArray(p.days) ? p.days : []).map(Number).filter((d) => d >= 1 && d <= 7))].sort((a, b) => a - b);
  if (!days.length) return null;
  const startMin = toMin(String(p.start).slice(0, 5));
  let endAbs = toMin(String(p.end).slice(0, 5));
  if (endAbs <= startMin) endAbs += 1440;
  let lastAbs = endAbs - 1;
  if (isHMValue(p.lastSeating)) {
    let l = toMin(String(p.lastSeating).slice(0, 5));
    if (l < startMin) l += 1440;
    lastAbs = Math.max(startMin, Math.min(l, endAbs - 1));
  }
  // 16 Oct 2026: no new seating after midnight. Every free check (create_booking, edit_booking,
  // move_booking, the stand and the widget) reads one date's bookings, so a 00:30 seat filed
  // under the next date could share a table with a 23:30 one. The end may still run past
  // midnight (for the words and the late tail); the last seat is 23:59 at the latest.
  lastAbs = Math.min(lastAbs, 1439);
  return {
    id: String(p.id || `p${i + 1}`),
    name: String(p.name || '').trim() || 'Service',
    days,
    start: toHM(startMin),
    end: toHM(endAbs % 1440),
    lastSeating: isHMValue(p.lastSeating) ? toHM(lastAbs % 1440) : null,
    startMin, endAbs, lastAbs,
  };
}

// The venue's periods. custom false = the old single window, every day.
export function servicePeriodsOf(rules = {}) {
  const raw = Array.isArray(rules?.servicePeriods) ? rules.servicePeriods : [];
  const list = raw.map(normalisePeriod).filter(Boolean);
  if (list.length) return { custom: true, periods: list };
  const legacy = normalisePeriod({
    id: 'service', name: 'Service', days: ALL_DAYS,
    start: rules?.serviceStart || '17:00', end: rules?.serviceEnd || '23:00',
  });
  return { custom: false, periods: legacy ? [legacy] : [] };
}

// Does the venue have any rule the server enforces (periods, closed days or blocks)?
export function hasServiceRules(rules = {}) {
  return servicePeriodsOf(rules).custom
    || (Array.isArray(rules?.closedWeekdays) && rules.closedWeekdays.length > 0)
    || (Array.isArray(rules?.dateBlocks) && rules.dateBlocks.length > 0);
}

const blocksOf = (rules) => (Array.isArray(rules?.dateBlocks) ? rules.dateBlocks : [])
  .filter((b) => b && isISODay(b.from) && isISODay(b.to || b.from));
const timedBlock = (b) => isHMValue(b.start) && isHMValue(b.end) && toMin(b.end) > toMin(b.start);
// A block's reason, or '' when none was typed. 'Closed' and 'Blocked' were the editor's old
// stand ins and read as no reason, so the words never say "Closed for bookings: Closed".
export function blockReason(label) {
  const s = String(label || '').trim();
  return s === 'Closed' || s === 'Blocked' ? '' : s;
}
const inBrackets = (label) => (blockReason(label) ? ` (${blockReason(label)})` : '');

export function isClosedWeekday(rules, dateISO) {
  const closed = Array.isArray(rules?.closedWeekdays) ? rules.closedWeekdays.map(Number) : [];
  return closed.includes(isoWeekday(dateISO));
}

// The whole day block covering this service day, or null. online also sees the widget only
// blocks and the older single blocked dates (blockedDates, online only).
export function wholeDayBlock(rules, dateISO, { online = false } = {}) {
  for (const b of blocksOf(rules)) {
    if (timedBlock(b) || (b.onlineOnly && !online)) continue;
    if (b.from <= dateISO && dateISO <= (b.to || b.from)) return { ...b, label: blockReason(b.label) };
  }
  if (online && Array.isArray(rules?.blockedDates) && rules.blockedDates.includes(dateISO)) {
    return { id: `blocked-${dateISO}`, from: dateISO, to: dateISO, label: 'Not taking online bookings', onlineOnly: true };
  }
  return null;
}

// Timed blocks on this calendar day: [{ startMin, endMin, label }].
export function timedBlocksOn(rules, dateISO, { online = false } = {}) {
  return blocksOf(rules)
    .filter((b) => timedBlock(b) && (online || !b.onlineOnly) && b.from <= dateISO && dateISO <= (b.to || b.from))
    .map((b) => ({ startMin: toMin(b.start), endMin: toMin(b.end), label: blockReason(b.label) }));
}

// The open windows on a calendar day, in minutes of that day:
//   { closed: null | 'closed_day' | 'blocked', block, windows: [{ id, name, openMin, closeMin,
//     lastMin, gridFrom, spill }] }
// gridFrom is where the period's slot grid starts (before 0 for the part of yesterday's service
// that runs past midnight), so slots stay on the period's own grid. lastMin below openMin = no
// new seating in that window (the late tail of yesterday's dinner).
export function serviceWindows(rules, dateISO, { online = false } = {}) {
  const { periods } = servicePeriodsOf(rules);
  const windows = [];
  const dayBlock = wholeDayBlock(rules, dateISO, { online });
  const closedToday = isClosedWeekday(rules, dateISO);
  if (!dayBlock && !closedToday) {
    const wd = isoWeekday(dateISO);
    for (const p of periods) {
      if (!p.days.includes(wd)) continue;
      windows.push({
        id: p.id, name: p.name, openMin: p.startMin, closeMin: Math.min(p.endAbs, 1440),
        lastMin: Math.min(p.lastAbs, 1439), gridFrom: p.startMin, spill: false, endsAt: p.end,
        lastSeating: p.lastSeating,
      });
    }
  }
  const prev = addDaysISO(dateISO, -1);
  if (!wholeDayBlock(rules, prev, { online }) && !isClosedWeekday(rules, prev)) {
    const wdPrev = isoWeekday(prev);
    for (const p of periods) {
      if (!p.days.includes(wdPrev) || p.endAbs <= 1440) continue;
      windows.push({
        id: `${p.id}-late`, name: p.name, openMin: 0, closeMin: p.endAbs - 1440,
        lastMin: p.lastAbs >= 1440 ? p.lastAbs - 1440 : -1, gridFrom: p.startMin - 1440, spill: true,
        endsAt: p.end, lastSeating: p.lastSeating,
      });
    }
  }
  windows.sort((a, b) => a.openMin - b.openMin);
  const own = windows.filter((w) => !w.spill);
  const closed = own.length ? null : (dayBlock ? 'blocked' : 'closed_day');
  return { closed, block: dayBlock, windows };
}

// The bookable start times on a calendar day, 'HH:MM', in order: every period's grid from its
// start to its last seating, minus timed blocks.
export function serviceSlots(rules, dateISO, { online = false, slotMinutes = null } = {}) {
  const step = Math.max(5, Math.round(Number(slotMinutes || rules?.slotMinutes) || 15));
  const { windows } = serviceWindows(rules, dateISO, { online });
  const blocks = timedBlocksOn(rules, dateISO, { online });
  const out = new Set();
  for (const w of windows) {
    for (let t = w.gridFrom; t <= w.lastMin; t += step) {
      if (t < Math.max(0, w.openMin) || t >= 1440) continue;
      if (blocks.some((b) => t >= b.startMin && t < b.endMin)) continue;
      out.add(t);
    }
  }
  return [...out].sort((a, b) => a - b).map(toHM);
}

// How a time and a day are written in the lines below. The guest functions pass the venue's way (a US
// guest reads '5:00 PM' and 'Thu Feb 4'); left out, the host stand and the POS read as they always did.
const PLAIN_SAY = { time: (hhmm) => hhmm, day: (iso) => sayDay(iso) };

// '12:00 to 15:00 (last seating 13:30) and 17:00 to 22:30'. Windows that seat nobody (the
// late tail of yesterday's dinner past its last seating) are left out; a service that runs
// past midnight reads to its real end ('18:00 to 01:00').
export function describeWindows(windows = [], say = PLAIN_SAY) {
  const parts = (windows || []).filter((w) => w.lastMin >= w.openMin)
    .slice().sort((a, b) => (a.spill === b.spill ? a.openMin - b.openMin : a.spill ? 1 : -1))
    .map((w) => {
      const end = w.endsAt || toHM(w.closeMin % 1440);
      const last = w.lastSeating ? ` (last seating ${say.time(w.lastSeating)})` : '';
      return `${say.time(toHM(w.openMin))} to ${say.time(end)}${last}`;
    });
  if (parts.length <= 1) return parts[0] || '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// Why a booking cannot start at this time, or null when it can.
//   online        a guest booking from the widget: also held to the notice and days ahead,
//                 the widget only blocks and the old blocked dates
//   now           { ymd, nowMinutes } on the VENUE clock (needed for the online checks)
//   legacyWindow  false: with no service periods set, the old single window is not enforced
//                 (what the database does, so no venue changes until it sets periods)
// -> { code, message } with code one of 'too_far_ahead', 'past', 'too_soon', 'blocked',
//    'closed_day', 'outside_service'
export function bookingTimeRefusal(rules = {}, dateISO, hhmm, { online = false, now = null, legacyWindow = true, say = PLAIN_SAY } = {}) {
  const hmv = String(hhmm || '').slice(0, 5);
  if (!isISODay(dateISO) || !isHMValue(hmv)) return { code: 'outside_service', message: 'Pick a date and a time.' };
  const t = toMin(hmv);
  if (online && now && isISODay(now.ymd)) {
    const ahead = daysBetweenISO(now.ymd, dateISO);
    const maxAhead = Number(rules?.widgetMaxDaysAhead ?? rules?.maxDaysAhead);
    if (Number.isFinite(maxAhead) && maxAhead >= 0 && ahead > maxAhead) {
      return { code: 'too_far_ahead', message: `Online bookings open ${maxAhead} days ahead. Pick an earlier date.` };
    }
    const until = ahead * 1440 + t - (Number(now.nowMinutes) || 0);
    if (until <= 0) return { code: 'past', message: 'That time has gone. Pick a later time.' };
    const notice = Math.max(0, Math.round(Number(rules?.minNoticeMinutes) || 0));
    if (until < notice) {
      return { code: 'too_soon', message: `Online bookings need ${noticeWords(notice)} notice. Pick a later time, or call the venue.` };
    }
  }
  const { custom } = servicePeriodsOf(rules);
  const sw = serviceWindows(rules, dateISO, { online });
  const timed = timedBlocksOn(rules, dateISO, { online }).find((b) => t >= b.startMin && t < b.endMin);
  if (timed) {
    return { code: 'blocked', message: `${say.time(toHM(timed.startMin))} to ${say.time(toHM(timed.endMin))} on ${say.day(dateISO)} is blocked${inBrackets(timed.label)}. Pick another time.` };
  }
  const inWindow = sw.windows.some((w) => t >= Math.max(0, w.openMin) && t <= w.lastMin);
  if (inWindow) return null;
  if (sw.closed === 'blocked') {
    return { code: 'blocked', message: `${say.day(dateISO)} is closed for bookings${inBrackets(sw.block?.label)}. Pick another day.` };
  }
  if (sw.closed === 'closed_day') {
    const wd = isoWeekday(dateISO);
    return {
      code: 'closed_day',
      message: isClosedWeekday(rules, dateISO)
        ? `The venue is closed on ${WEEKDAY_PLURAL[wd]}. Pick another day.`
        : `There is no service on ${WEEKDAY_PLURAL[wd]}. Pick another day.`,
    };
  }
  if (!custom && !legacyWindow) return null;
  const hours = describeWindows(sw.windows, say);
  return { code: 'outside_service', message: `${say.time(hmv)} is outside service hours.${hours ? ` Open ${hours}.` : ''} Pick another time.` };
}

// 16 Oct 2026: the words a GUEST sees for a refused time. A block's own reason is for the
// venue (it may say "Private hire" or a name), so the guest gets plain words instead.
export function guestTimeWords(why, dateISO, say = PLAIN_SAY) {
  if (!why) return 'Pick one of the times shown.';
  if (why.code === 'blocked') return `The venue isn't taking online bookings then on ${say.day(dateISO)}. Pick another time or day, or call the venue.`;
  return String(why.message || 'Pick one of the times shown.');
}
// Why a whole day has no online times, in guest words, or null when it has some.
export function guestClosedDayWords(rules, dateISO, say = PLAIN_SAY) {
  const sw = serviceWindows(rules, dateISO, { online: true });
  if (!sw.closed) return null;
  if (sw.closed === 'blocked') return `The venue isn't taking online bookings on ${say.day(dateISO)}. Pick another day, or call the venue.`;
  if (isClosedWeekday(rules, dateISO)) return `The venue is closed on ${WEEKDAY_PLURAL[isoWeekday(dateISO)]}. Pick another day.`;
  return `There are no online times on ${WEEKDAY_PLURAL[isoWeekday(dateISO)]}. Pick another day.`;
}
// How much notice, in words ('2 hours', '90 minutes'), or '' for none.
export function noticeWords(minutes) {
  const n = Math.max(0, Math.round(Number(minutes) || 0));
  if (!n) return '';
  const h = n / 60;
  return n % 60 === 0 ? `${h} hour${h === 1 ? '' : 's'}` : `${n} minutes`;
}

// The minutes the Diary and Timeline draw for a day: from the first window that seats to the
// last close, widened to fit any booking already on the day (so nothing is ever hidden), on
// 15 minute lines. Closed days keep the widest span of the week so the grid still draws.
//   bookings  [{ startTime | startMin, turnMinutes }]
export function diaryRange(rules = {}, dateISO, { bookings = [] } = {}) {
  const { periods } = servicePeriodsOf(rules);
  // Own windows only: the late tail of yesterday's dinner would stretch the grid to midnight;
  // a booking that really starts there widens it below.
  const seating = isISODay(dateISO) ? serviceWindows(rules, dateISO).windows.filter((w) => !w.spill && w.lastMin >= w.openMin) : [];
  let from, to;
  if (seating.length) {
    from = Math.min(...seating.map((w) => w.openMin));
    to = Math.max(...seating.map((w) => w.closeMin));
  } else if (periods.length) {
    from = Math.min(...periods.map((p) => p.startMin));
    to = Math.max(...periods.map((p) => Math.min(p.endAbs, 1440)));
  } else { from = 17 * 60; to = 23 * 60; }
  for (const b of bookings || []) {
    const s = Number.isFinite(b?.startMin) ? b.startMin : toMin(String(b?.startTime || '').slice(0, 5));
    if (!Number.isFinite(s)) continue;
    from = Math.min(from, s);
    to = Math.max(to, Math.min(1440, s + (Number(b.turnMinutes) || 90)));
  }
  from = Math.max(0, Math.floor(from / 15) * 15);
  to = Math.min(1440, Math.ceil(to / 15) * 15);
  if (to <= from) to = Math.min(1440, from + 60);
  return { startMin: from, endMin: to };
}

// The closed stretches inside [fromMin, toMin) on a day, for greying the Diary and Timeline:
// [{ startMin, endMin, label }]. Outside every open window reads 'Closed' (or the block's
// label); timed blocks read their own label.
export function closedRanges(rules = {}, dateISO, fromMin, toMin_) {
  if (!isISODay(dateISO)) return [];
  const lo = Math.max(0, Number(fromMin) || 0), hi = Math.min(1440, Number(toMin_) || 1440);
  const sw = serviceWindows(rules, dateISO);
  const label = sw.closed === 'blocked' ? (blockReason(sw.block?.label) || 'Closed') : 'Closed';
  const open = sw.windows.map((w) => [Math.max(lo, w.openMin), Math.min(hi, w.closeMin)]).filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  let cur = lo;
  for (const [a, b] of open) {
    if (a > cur) out.push({ startMin: cur, endMin: a, label });
    cur = Math.max(cur, b);
  }
  if (cur < hi) out.push({ startMin: cur, endMin: hi, label });
  for (const b of timedBlocksOn(rules, dateISO)) {
    const a = Math.max(lo, b.startMin), e = Math.min(hi, b.endMin);
    if (e > a) out.push({ startMin: a, endMin: e, label: b.label || 'Blocked' });
  }
  return out;
}

// The words for a day at the top of the Diary: null on an ordinary day.
export function dayNotice(rules = {}, dateISO) {
  if (!isISODay(dateISO)) return null;
  const sw = serviceWindows(rules, dateISO);
  if (sw.closed === 'blocked') {
    const why = blockReason(sw.block?.label);
    return `Closed for bookings${why ? `: ${why}` : ''}. The host stand can still seat walk ins.`;
  }
  if (sw.closed === 'closed_day' && hasServiceRules(rules)) {
    return isClosedWeekday(rules, dateISO)
      ? `Closed on ${WEEKDAY_PLURAL[isoWeekday(dateISO)]}. The host stand can still seat walk ins.`
      : `No service on ${WEEKDAY_PLURAL[isoWeekday(dateISO)]}. The host stand can still seat walk ins.`;
  }
  const timed = timedBlocksOn(rules, dateISO);
  if (timed.length) return timed.map((b) => `${toHM(b.startMin)} to ${toHM(b.endMin)} blocked${inBrackets(b.label)}`).join('. ') + '.';
  return null;
}

// A period or block as the editor saves it: trimmed, valid, or null with the reason.
export function checkPeriod(p) {
  if (!p) return 'Missing period.';
  if (!isHMValue(p.start) || !isHMValue(p.end)) return 'Set a start and an end time.';
  if (toMin(p.start) === toMin(p.end)) return 'The start and the end cannot be the same time.';
  if (!Array.isArray(p.days) || !p.days.length) return 'Pick at least one day.';
  if (p.lastSeating && !isHMValue(p.lastSeating)) return 'Last seating must be a time.';
  if (p.lastSeating) {
    const n = normalisePeriod(p);
    let l = toMin(p.lastSeating);
    if (l < n.startMin) l += 1440;
    if (l >= n.endAbs) return 'Last seating must be before the end of the service.';
    if (l >= 1440) return 'Last seating must be before midnight. A booking belongs to the day it starts on.';
  }
  return null;
}
export function checkBlock(b) {
  if (!b) return 'Missing block.';
  if (!isISODay(b.from)) return 'Pick a first day.';
  if (b.to && !isISODay(b.to)) return 'Pick a last day.';
  if (b.to && b.to < b.from) return 'The last day is before the first day.';
  if ((b.start || b.end) && !(isHMValue(b.start) && isHMValue(b.end))) return 'Set both times, or neither for the whole day.';
  if (b.start && b.end && toMin(b.end) <= toMin(b.start)) return 'The end time must be after the start time.';
  return null;
}
