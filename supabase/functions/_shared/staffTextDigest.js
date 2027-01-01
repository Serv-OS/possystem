// supabase/functions/_shared/staffTextDigest.js
//
// 5.12.357 STAFF SHIFT TEXTS, ONE A DAY (1 Jan 2027, from the Twilio bill). Pure: no Deno, no network, so
// node:test drives every rule (src/lib/staffTextDigest.test.js) and staffNotify.ts, manager-approve and
// staff-texts-digest share one copy.
//
// The rule for a text about a shift (an open shift, a swap, a request, a published schedule):
//   1. Staff with the staff app get an app alert and NO text (the alert reached a phone of theirs).
//   2. Everyone else: a shift that starts within 24 hours is texted straight away.
//   3. Anything later waits, and at 6pm (the site's own clock) each person gets ONE text with all of it.
//      Something asked after 6pm waits for 6pm the next day (or goes at once when its shift comes within
//      24 hours). Only the newest line about the same thing is sent (two versions of a week's schedule,
//      a request asked and then decided), and an open shift someone has taken since is left out.
// Texts that are not about a shift (the exit survey) are sent as before.

/** The hour of the day's one text, on the site's clock. */
export const STAFF_TEXT_HOUR = 18;
/** A shift starting within this long is texted at once. */
export const SOON_MS = 24 * 60 * 60 * 1000;
/** The longest day's text, in characters, before "and N more" (about 4 text parts at most). */
export const DIGEST_MAX_CHARS = 600;

const pad = (n) => String(n).padStart(2, '0');

/** How far the zone's clock is ahead of UTC at this moment, in ms. */
function zoneOffsetMs(ms, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The moment a wall clock time at a site happens: '2027-01-04', '09:30', 'Europe/London' -> ms since 1970.
 * null when the date or time cannot be read. A bad or missing zone reads as Europe/London.
 */
export function zonedToUtcMs(dateIso, hhmm, tz) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso || ''));
  const t = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '00:00'));
  if (!d || !t) return null;
  let zone = String(tz || '') || 'Europe/London';
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); } catch { zone = 'Europe/London'; }
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  // Twice, so a time near a clock change lands on the right side of it.
  let guess = wall - zoneOffsetMs(wall, zone);
  guess = wall - zoneOffsetMs(guess, zone);
  return guess;
}

/** The start of a shift ({ date, start }) at a site, in ms; null when it has no date. */
export function shiftStartMs(shift, tz) {
  if (!shift || !shift.date) return null;
  return zonedToUtcMs(shift.date, shift.start || '00:00', tz);
}

/** Text now rather than at 6pm? Yes when there is no shift to go by, or it starts within 24 hours (or has started). */
export function textNow(startMs, nowMs = Date.now()) {
  if (startMs == null || !Number.isFinite(startMs)) return true;
  return startMs - nowMs <= SOON_MS;
}

/**
 * The 6pm that a line asked at `createdMs` goes out at: today's 6pm on the site's clock when it was asked
 * before 6pm, else tomorrow's. ms since 1970.
 */
export function digestAtMs(createdMs, tz) {
  let zone = String(tz || '') || 'Europe/London';
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); } catch { zone = 'Europe/London'; }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(createdMs)).map((x) => [x.type, x.value]));
  let day = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) >= STAFF_TEXT_HOUR) {
    const n = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
    day = `${n.getUTCFullYear()}-${pad(n.getUTCMonth() + 1)}-${pad(n.getUTCDate())}`;
  }
  return zonedToUtcMs(day, `${pad(STAFF_TEXT_HOUR)}:00`, zone);
}

/** The line without "<venue>: " in front, for a list under one heading. */
export function lineOf(message, venueName) {
  const m = String(message || '').trim();
  const v = String(venueName || '').trim();
  const cut = v && m.startsWith(`${v}: `) ? m.slice(v.length + 2) : m;
  return cut ? cut.charAt(0).toUpperCase() + cut.slice(1) : cut;
}

/**
 * Only the newest line about each thing (rows: { topic, created_at, id }, any order). A row with no topic
 * is its own thing. Oldest first in the answer, the order they happened.
 */
export function newestPerTopic(rows) {
  const keyOf = (r) => (r.topic ? `t:${r.topic}` : `id:${r.id}`);
  const when = (r) => Date.parse(r.created_at || '') || 0;
  const by = new Map();
  for (const r of rows || []) {
    const k = keyOf(r);
    const had = by.get(k);
    if (!had || when(r) > when(had) || (when(r) === when(had) && Number(r.id) > Number(had.id))) by.set(k, r);
  }
  return [...by.values()].sort((a, b) => when(a) - when(b) || Number(a.id) - Number(b.id));
}

/**
 * The one text for a person. One line: that line's own words, as it would have been sent. More: a heading
 * and each line under it. Past DIGEST_MAX_CHARS the rest is "and N more" (the staff app has them all).
 * rows: what newestPerTopic kept, each { message }.
 */
export function digestText(venueName, rows, { maxChars = DIGEST_MAX_CHARS } = {}) {
  const list = (rows || []).filter((r) => String(r?.message || '').trim());
  if (!list.length) return '';
  if (list.length === 1) return String(list[0].message).trim();
  const venue = String(venueName || '').trim() || 'Your venue';
  const head = `${venue}: ${list.length} updates about your shifts:`;
  const lines = list.map((r) => `- ${lineOf(r.message, venueName)}`);
  let out = head;
  let used = 0;
  for (const l of lines) {
    const left = lines.length - used - 1;
    const tail = left > 0 ? `\nAnd ${left} more. Open the staff app to see them.` : '';
    if (used > 0 && (out + '\n' + l + tail).length > maxChars) break;
    out += '\n' + l;
    used++;
  }
  const rest = lines.length - used;
  if (rest > 0) out += `\nAnd ${rest} more. Open the staff app to see them.`;
  return out;
}

/**
 * Is a waiting line still worth sending? An open shift someone has taken, or one taken off the rota, is not;
 * nor anything about a shift that has started. facts: { now, shift: { staff_id, status } | null | undefined,
 * request: { status } | null | undefined, asked: true when they have asked for the shift since } (undefined: not read, so kept).
 */
export function stillWorthSending(row, facts = {}) {
  const now = facts.now ?? Date.now();
  const start = row?.shift_start_at ? Date.parse(row.shift_start_at) : null;
  if (start != null && Number.isFinite(start) && start <= now) return false;
  if (row?.kind !== 'open') return true;
  // They have asked for this shift since (their own request is in the text, or already told).
  if (facts.asked === true) return false;
  if (row.request_id) {
    if (facts.request === null) return false;
    if (facts.request && facts.request.status !== 'open') return false;
    return true;
  }
  if (row.shift_id) {
    if (facts.shift === null) return false;
    if (facts.shift && (facts.shift.staff_id || (facts.shift.status && facts.shift.status !== 'published'))) return false;
  }
  return true;
}

/**
 * Is it time to text this person? rows: their waiting lines at one site ({ created_at, shift_start_at }).
 * Yes when any line's 6pm has come, or any line's shift is now within 24 hours. Then every waiting line
 * of theirs goes in the one text.
 */
export function personDue(rows, tz, nowMs = Date.now()) {
  return (rows || []).some((r) => {
    const created = Date.parse(r.created_at || '');
    if (Number.isFinite(created) && nowMs >= digestAtMs(created, tz)) return true;
    const start = r.shift_start_at ? Date.parse(r.shift_start_at) : null;
    return start != null && Number.isFinite(start) && start - nowMs <= SOON_MS;
  });
}
