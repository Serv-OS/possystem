// supabase/functions/_shared/shiftManager.js (5.12.235, AI Manager release 3: the Shift manager)
//
// The Shift manager watches the rota and the clock ins all day and asks a manager when something
// needs them. Peter, 8 Dec 2026: "build the full AI Manager from the votes" (shift manager: no show
// cover, forgot clock out, breaks). Like every agent it SUGGESTS: nothing changes without a Yes.
//
// WHAT IT SPOTS (pure, tested from node: src/lib/shiftManager.test.js)
//   1  NO SHOW     a published shift started 15 minutes ago or more (and up to 3 hours ago) and the
//                  person has not clocked in. URGENT (an alert any time). Names up to 3 people who are
//                  free today (not on the rota, not on approved time off). An info item: the manager
//                  sorts the cover; nothing is sent to staff.
//   2  CLOCK OUT   someone is still clocked in 30 minutes after their shift ended (or 14 hours after
//                  clocking in with no shift). Yes = clock them out NOW through manager-approve
//                  (timesheet.clock_out, as the manager, the same as doing it by hand). The words say
//                  when the shift ended so the manager can fix the time in Timesheets.
//   3  BREAK DUE   UK venues only (the Working Time rule: a 20 minute break when a shift is over 6
//                  hours). Clocked in 5 h 30 min or more with no break taken. An info item.
// One item per thing (target_key), never asked twice in a day (ai-shift-manager checks the last
// 24 hours of items). No pay, rate or labour figure is ever in the words (shared venue devices).

import { zonedToEpoch, venueClockParts, addDaysISO } from './bookingGuest.js';
import { venueText } from './venueWords.js';
import { clockShort, dayShort } from './venueDates.js';

export const SHIFT_AGENT = 'shift_manager';
export const SHIFT_LEVELS = Object.freeze(['suggest', 'off']);
export const shiftLevelOf = (v) => (v === 'off' ? 'off' : 'suggest');

export const NO_SHOW_AFTER_MS = 15 * 60 * 1000;
export const NO_SHOW_WINDOW_MS = 3 * 60 * 60 * 1000;
export const CLOCK_OUT_AFTER_MS = 30 * 60 * 1000;
export const OPEN_NO_SHIFT_MS = 14 * 60 * 60 * 1000;
export const BREAK_DUE_MS = (5 * 60 + 30) * 60 * 1000;
export const CLOCK_EARLY_MS = 2 * 60 * 60 * 1000;   // a clock in up to 2 hours before the shift counts

const ms = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const first = (name) => String(name || 'Someone').trim().split(/\s+/)[0] || 'Someone';

/** 'HH:MM' (UK) or 'h:MM AM' (US) on the venue clock. */
export function timeWords(t, timeZone = 'Europe/London', us = false) {
  try {
    return clockShort(new Date(t), timeZone, us ? 'USD' : 'GBP');
  } catch {
    return new Date(t).toISOString().slice(11, 16);
  }
}

const hoursWords = (msLong) => {
  const mins = Math.max(0, Math.round(msLong / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
};

/** When a rota shift starts and ends (epoch ms). A finish at or before the start is the next day. */
export function shiftTimes(shift, timeZone) {
  const start = zonedToEpoch(shift.shift_date, String(shift.start_time || '').slice(0, 5), timeZone);
  const finishDay = String(shift.finish_time || '') <= String(shift.start_time || '') ? addDaysISO(shift.shift_date, 1) : shift.shift_date;
  const end = zonedToEpoch(finishDay, String(shift.finish_time || '').slice(0, 5), timeZone);
  return { start, end };
}

const breakTaken = (ts) => Number(ts?.break_taken) > 0 || (Array.isArray(ts?.breaks) && ts.breaks.length > 0) || !!ts?.break_open_at;

/**
 * Everything the Shift manager would ask about at one venue now.
 * @returns {Array<{ kind, target_key, title, why, payload, expires_at }>}
 */
export function shiftFindings({ shifts = [], timesheets = [], staff = [], timeOff = [], nowMs, timeZone = 'Europe/London', uk = true, us = false }) {
  const out = [];
  const nameOf = Object.fromEntries(staff.map((s) => [s.id, s.name]));
  const active = staff.filter((s) => (s.status || 'active') === 'active');
  const today = venueClockParts(timeZone, nowMs).ymd;
  const t = (x) => timeWords(x, timeZone, us);
  const published = shifts.filter((s) => s.status === 'published');

  // 1. No shows.
  const onRotaToday = new Set(published.filter((s) => s.shift_date === today).map((s) => s.staff_id));
  const offToday = new Set(timeOff.filter((o) => o.status === 'approved' && o.start_date <= today && o.end_date >= today).map((o) => o.staff_id));
  const free = active.filter((s) => !onRotaToday.has(s.id) && !offToday.has(s.id)).map((s) => first(s.name)).slice(0, 3);
  for (const sh of published) {
    const { start, end } = shiftTimes(sh, timeZone);
    if (!Number.isFinite(start) || nowMs - start < NO_SHOW_AFTER_MS || nowMs - start > NO_SHOW_WINDOW_MS || nowMs >= end) continue;
    if (offToday.has(sh.staff_id) || !nameOf[sh.staff_id]) continue;
    const came = timesheets.some((ts) => ts.staff_id === sh.staff_id && (ts.shift_id === sh.id || ((ms(ts.clock_in) ?? 0) >= start - CLOCK_EARLY_MS && (ms(ts.clock_in) ?? Infinity) <= nowMs)));
    if (came) continue;
    const who = first(nameOf[sh.staff_id]);
    const late = hoursWords(nowMs - start);
    out.push({
      kind: 'note', target_key: `noshow:${sh.id}`,
      title: `${who} has not clocked in for the ${t(start)} shift`,
      why: free.length
        ? `${late} late. Free today: ${free.join(', ')}. Call ${who} first, then ask one of them to cover.`
        : say(`${late} late. Everyone else is on the [[rota]] or off today. Call ${who} to check they are on their way.`, us),
      payload: { urgent: true, shift_id: sh.id, staff_id: sh.staff_id, free, display: [`Shift ${t(start)} to ${t(end)}`] },
      expires_at: new Date(end).toISOString(),
    });
  }

  // 2. Still clocked in after the shift ended. 3. Break due (UK).
  for (const ts of timesheets) {
    if (ts.clock_out || !ts.clock_in || !nameOf[ts.staff_id]) continue;
    const inAt = ms(ts.clock_in);
    if (inAt == null) continue;
    const who = first(nameOf[ts.staff_id]);
    const sh = published.find((s) => s.id === ts.shift_id)
      || published.find((s) => s.staff_id === ts.staff_id && Math.abs(shiftTimes(s, timeZone).start - inAt) <= CLOCK_EARLY_MS + 4 * 3600000);
    const end = sh ? shiftTimes(sh, timeZone).end : null;
    const overShift = end != null && nowMs - end >= CLOCK_OUT_AFTER_MS;
    const overLong = end == null && nowMs - inAt >= OPEN_NO_SHIFT_MS;
    if (overShift || overLong) {
      out.push({
        kind: 'timesheet.clock_out', target_key: `clockout:${ts.id}`,
        title: `Clock ${who} out? Still clocked in since ${t(inAt)}`,
        why: overShift
          ? `Their shift ended at ${t(end)}, ${hoursWords(nowMs - end)} ago. Yes clocks them out now; fix the time in Timesheets if they left earlier.`
          : say(`Clocked in for ${hoursWords(nowMs - inAt)} with no shift on the [[rota]]. Yes clocks them out now; fix the time in Timesheets.`, us),
        payload: { target_id: ts.id, staff_id: ts.staff_id, shift_end: end ? new Date(end).toISOString() : null },
        expires_at: new Date(nowMs + 6 * 3600000).toISOString(),
      });
      continue;
    }
    if (uk && !breakTaken(ts) && nowMs - inAt >= BREAK_DUE_MS) {
      const dueAt = inAt + 6 * 3600000;
      out.push({
        kind: 'note', target_key: `break:${ts.id}`,
        title: `${who} is due a break`,
        why: `On since ${t(inAt)}, ${hoursWords(nowMs - inAt)} with no break. A 20 minute break is needed by ${t(dueAt)} (shifts over 6 hours).`,
        payload: { staff_id: ts.staff_id, timesheet_id: ts.id },
        expires_at: new Date(Math.max(dueAt + 3600000, nowMs + 3600000)).toISOString(),
      });
    }
  }
  return out;
}

// ── Coming later, built 9 Dec 2026 (5.12.255): send home early, rota gaps, shift swaps ───────────
//
//   4  SEND HOME   open now, sales in the last 2 hours are half or less of the same 2 hours on the
//                  last 4 same weekdays (at least 2 of them traded), and 3 or more people are clocked
//                  in. Names the person on the latest shift with 2 hours or more still to go. An info
//                  item, once a day. Percent only: never a money, pay or labour figure.
//   5  ROTA GAPS   the next 7 days: a day with no published shift where the same weekday usually has
//                  2 or more, a day well under its usual (at least 2 fewer and 60% or less), and open
//                  shifts nobody has picked up. One item per day.
//   6  SWAPS       a shift swap or claim waiting for a manager for 1 hour or more, before the shift
//                  starts. Yes approves it through manager-approve (swap.decide, the database judge
//                  checks every rule again). No leaves it for the manager to decide in Rota.

export const SEND_HOME_WINDOW_MS = 2 * 60 * 60 * 1000;
export const SEND_HOME_RATIO = 0.5;
export const SEND_HOME_MIN_ON = 3;
export const SEND_HOME_MIN_LEFT_MS = 2 * 60 * 60 * 1000;
export const ROTA_DAYS_AHEAD = 7;
export const ROTA_GAP_SHARE = 0.6;
export const SWAP_WAIT_MS = 60 * 60 * 1000;

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (ymd) => WEEKDAY[new Date(`${ymd}T12:00:00Z`).getUTCDay()];
const dayWords = (ymd, us = false) => {
  try { return dayShort(`${ymd}T12:00:00Z`, us ? 'USD' : 'GBP'); } catch { return ymd; }
};
// 5.12.311: a US venue's manager reads schedule, and Schedule is the name of the page.
const say = (line, us) => venueText(line, us ? 'USD' : 'GBP');

/**
 * Quiet now with a lot of people on: suggest sending one home.
 * @param salesNow   net sales in the last 2 hours (number)
 * @param salesUsual net sales in the same 2 hours on each of the last 4 same weekdays (numbers; 0 = shut)
 */
export function sendHomeFinding({ shifts = [], timesheets = [], staff = [], salesNow = 0, salesUsual = [], nowMs, timeZone = 'Europe/London', us = false }) {
  const traded = salesUsual.filter((x) => Number(x) > 0);
  if (traded.length < 2) return null;
  const usual = traded.reduce((s, x) => s + Number(x), 0) / traded.length;
  if (!(usual > 0) || Number(salesNow) > usual * SEND_HOME_RATIO) return null;
  const nameOf = Object.fromEntries(staff.map((s) => [s.id, s.name]));
  const on = timesheets.filter((ts) => !ts.clock_out && ts.clock_in && nameOf[ts.staff_id]);
  if (on.length < SEND_HOME_MIN_ON) return null;
  const published = shifts.filter((s) => s.status === 'published');
  let pick = null;
  for (const ts of on) {
    const sh = published.find((s) => s.id === ts.shift_id) || published.find((s) => s.staff_id === ts.staff_id && shiftTimes(s, timeZone).start <= nowMs + CLOCK_EARLY_MS && shiftTimes(s, timeZone).end > nowMs);
    if (!sh) continue;
    const { end } = shiftTimes(sh, timeZone);
    if (!(end - nowMs >= SEND_HOME_MIN_LEFT_MS)) continue;
    if (!pick || end > pick.end) pick = { ts, end };
  }
  if (!pick) return null;
  const today = venueClockParts(timeZone, nowMs).ymd;
  const who = first(nameOf[pick.ts.staff_id]);
  const share = Math.round((Number(salesNow) / usual) * 100);
  return {
    kind: 'note', target_key: `sendhome:${today}`,
    title: `Quiet now: send ${who} home early?`,
    why: `The last 2 hours took ${share}% of a usual ${dayName(today)}, with ${on.length} people clocked in. ${who} is on until ${timeWords(pick.end, timeZone, us)}. If it stays quiet, let them go early.`,
    payload: { staff_id: pick.ts.staff_id, timesheet_id: pick.ts.id, share: share / 100, on: on.length },
    expires_at: new Date(Math.min(pick.end, nowMs + 3 * 3600000)).toISOString(),
  };
}

/**
 * Gaps in the rota over the next 7 days.
 * @param upcoming   published shifts from tomorrow for 7 days (staff_id may be empty: an open shift)
 * @param history    published shifts of the last 28 days before today (for the usual count per weekday)
 * @param openDays   optional Set of weekdays (0-6) the venue opens; empty = every day
 */
export function rotaGapFindings({ upcoming = [], history = [], nowMs, timeZone = 'Europe/London', us = false, openDays = null }) {
  const out = [];
  const today = venueClockParts(timeZone, nowMs).ymd;
  const usualBy = {};
  const histDays = {};
  for (const s of history) {
    if (s.status !== 'published' || !s.staff_id || s.shift_date >= today || s.shift_date < addDaysISO(today, -28)) continue;
    const dow = new Date(`${s.shift_date}T12:00:00Z`).getUTCDay();
    (histDays[dow] ||= new Set()).add(s.shift_date);
    usualBy[dow] = (usualBy[dow] || 0) + 1;
  }
  for (let i = 1; i <= ROTA_DAYS_AHEAD; i += 1) {
    const d = addDaysISO(today, i);
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (openDays && openDays.size && !openDays.has(dow)) continue;
    const weeks = histDays[dow]?.size || 0;
    const usual = weeks ? (usualBy[dow] || 0) / weeks : 0;
    const dayShifts = upcoming.filter((s) => s.status === 'published' && s.shift_date === d);
    const filled = dayShifts.filter((s) => s.staff_id).length;
    const open = dayShifts.filter((s) => !s.staff_id);
    const when = `${dayWords(d, us)}`;
    if (weeks >= 2 && usual >= 2 && (filled === 0 || (usual - filled >= 2 && filled / usual <= ROTA_GAP_SHARE))) {
      const u = Math.round(usual);
      out.push({
        kind: 'note', target_key: `rotagap:${d}`,
        title: say(filled === 0 ? `Nobody is on the [[rota]] for ${when}` : `${when} is short: ${filled} on the [[rota]], usually ${u}`, us),
        why: say(`${dayName(d)}s usually have ${u} shifts.${open.length ? ` ${open.length} open shift${open.length === 1 ? ' is' : 's are'} waiting for someone.` : ''} Add shifts in [[Rota]] and publish them, or post open shifts for staff to pick up.`, us),
        payload: { open: 'rota', day: d, filled, usual: u, open_shifts: open.length },
        expires_at: new Date(zonedToEpoch(d, '00:00', timeZone)).toISOString(),
      });
      continue;
    }
    if (open.length) {
      const times = open.slice(0, 3).map((s) => `${timeWords(shiftTimes(s, timeZone).start, timeZone, us)}`).join(', ');
      out.push({
        kind: 'note', target_key: `openshift:${d}`,
        title: `${open.length} open shift${open.length === 1 ? '' : 's'} on ${when} with nobody yet`,
        why: say(`Starting ${times}${open.length > 3 ? ' and more' : ''}. Nudge the team in [[Rota]] or put someone on.`, us),
        payload: { open: 'rota', day: d, open_shifts: open.length },
        expires_at: new Date(zonedToEpoch(d, '00:00', timeZone)).toISOString(),
      });
    }
  }
  return out;
}

/**
 * Swaps and claims waiting for a manager.
 * @param requests wf_swap_requests: { id, kind, status, shift_id, from_staff_id, to_staff_id, created_at, claimed_at, shift_snapshot }
 */
export function swapFindings({ requests = [], shifts = [], staff = [], nowMs, timeZone = 'Europe/London', us = false }) {
  const out = [];
  const nameOf = Object.fromEntries(staff.map((s) => [s.id, s.name]));
  for (const r of requests) {
    if (r.status !== 'pending' || !r.to_staff_id || !nameOf[r.to_staff_id]) continue;
    const since = ms(r.claimed_at) ?? ms(r.created_at);
    if (since == null || nowMs - since < SWAP_WAIT_MS) continue;
    const sh = shifts.find((s) => s.id === r.shift_id) || r.shift_snapshot || null;
    if (!sh?.shift_date) continue;
    const { start } = shiftTimes(sh, timeZone);
    if (!Number.isFinite(start) || start <= nowMs) continue;
    const to = first(nameOf[r.to_staff_id]);
    const from = r.from_staff_id && nameOf[r.from_staff_id] ? first(nameOf[r.from_staff_id]) : null;
    const when = `${dayWords(sh.shift_date, us)} ${timeWords(start, timeZone, us)}`;
    out.push({
      kind: 'swap.decide', target_key: `swap:${r.id}`,
      title: from ? `Let ${to} take ${from}'s ${when} shift?` : `Give ${to} the open ${when} shift?`,
      why: say(`Waiting for a manager since ${timeWords(since, timeZone, us)}. Yes approves it; every [[rota]] rule is checked again first. No leaves it for you in [[Rota]].`, us),
      payload: { target_id: r.id, shift_id: r.shift_id, to_staff_id: r.to_staff_id, from_staff_id: r.from_staff_id || null },
      expires_at: new Date(start).toISOString(),
    });
  }
  return out;
}
