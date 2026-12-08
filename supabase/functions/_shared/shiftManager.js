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

/** 'HH:MM' (UK) or 'h:MM am' (US) on the venue clock. */
export function timeWords(t, timeZone = 'Europe/London', us = false) {
  try {
    return new Intl.DateTimeFormat(us ? 'en-US' : 'en-GB', { timeZone, hour: us ? 'numeric' : '2-digit', minute: '2-digit', hour12: us }).format(new Date(t)).toLowerCase();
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
        : `${late} late. Everyone else is on the rota or off today. Call ${who} to check they are on their way.`,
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
          : `Clocked in for ${hoursWords(nowMs - inAt)} with no shift on the rota. Yes clocks them out now; fix the time in Timesheets.`,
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
