// supabase/functions/_shared/aiImpact.js
//
// 5.12.228: THE AI IMPACT PAGE (Peter's AI plan, "proof for investors"). What the AI did, per venue
// and across every venue the caller reaches: actions suggested, said Yes, said No, done by the AI
// itself, the approval rate week by week, hours saved, tickets saved, orders raised and what the AI
// cost. Every number is counted from real rows (ai_actions, ai_briefs, ai_usage, print_jobs). The
// two estimates (hours saved; nothing else is estimated) use the fixed minutes in IMPACT_MINUTES,
// shown on the page under "How we count". No money is invented: AI cost is the spend meter's own
// figure (US dollars) and an order's value is the value written on the suggestion when it was made.
//
// PURE (no Deno, no network): node --test drives it. The edge function (ai-actions, action
// 'impact') reads the rows and hands them in.

import { addDays, businessDayOf, venueZone } from './businessDay.js';
import { resolvePeriod, weekdayIndex, clockOf } from './aiAssistantCore.js';
import { DOCTOR_AGENT, NEVER_REPRINT_TYPES } from './deviceDoctor.js';
import { featureLabel } from './aiSpend.js';

// ── what we count ────────────────────────────────────────────────────────────────────────────

/**
 * ESTIMATE: the minutes a person would have spent doing each thing by hand. One table, shown on the
 * page as it is. A note (information only) saves no time. Change a figure here and the page and the
 * "How we count" note change with it.
 */
export const IMPACT_MINUTES = Object.freeze({
  'timesheet.approve': 2,
  'timeoff.decide': 3,
  'po.raise': 10,
  'printer.update_ip': 20,
  'print.retry': 5,
  'unifi.fixed_ip': 10,
  'timesheet.clock_out': 3,
  'swap.decide': 5,
  brief: 10,
});

/** The words for each line of the minutes table and for each kind on the page. */
export const KIND_LABELS = Object.freeze({
  'timesheet.approve': 'Timesheet approved',
  'timeoff.decide': 'Time off answered',
  'po.raise': 'Supplier order raised',
  'printer.update_ip': 'Printer address fixed',
  'print.retry': 'Stuck tickets reprinted',
  'unifi.fixed_ip': 'Printer address locked in UniFi',
  'timesheet.clock_out': 'Forgotten clock out closed',
  'swap.decide': 'Shift swap approved',
  note: 'Note',
  brief: 'Morning brief written (instead of pulling the reports)',
});

export const AGENT_LABELS = Object.freeze({ morning_brief: 'Morning brief', [DOCTOR_AGENT]: 'Device doctor', shift_manager: 'Shift manager', stock_watch: 'Stock', customer_care: 'Customers', cards_cash: 'Cards and cash' });
export const agentLabel = (a) => AGENT_LABELS[a] || String(a || 'Other');

/** The kinds that change something (the approval rate is counted over these only: a note is not approved). */
export const RATE_KINDS = Object.freeze(['timesheet.approve', 'timeoff.decide', 'po.raise', 'timesheet.clock_out', 'swap.decide', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip']);

/** The periods the page offers. this_month is the default. */
export const IMPACT_PERIODS = Object.freeze(['this_month', 'last_month', 'last_30_days', 'last_90_days', 'this_year']);
export const IMPACT_PERIOD_LABELS = Object.freeze({
  this_month: 'This month', last_month: 'Last month', last_30_days: 'Last 30 days', last_90_days: 'Last 90 days', this_year: 'This year',
});

/** After a printer fix, tickets that printed on it count as saved for at most this long. */
export const TICKET_WINDOW_MS = 4 * 60 * 60 * 1000;
/** How many fixes a single page load checks print_jobs for (one small read each). */
export const MAX_FIXES_CHECKED = 100;
/** Rows read per table before the page says it is not the whole count. */
export const MAX_ROWS = 20000;
export const PAGE_ROWS = 1000;

/** A print job that reached paper. */
export const PRINTED_STATUSES = Object.freeze(['done', 'printed']);
const FAILED_STATUSES = ['failed', 'failed_permanent'];

// ── the venues and the clock ─────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The venues the page reads: every venue the caller reaches, or one of them. Never one outside.
 * @returns {{ ok: true, ids: string[] } | { ok: false, error: string }}
 */
export function pickImpactVenues(allowed, requested) {
  const list = Array.isArray(allowed) ? allowed.filter((id) => UUID.test(String(id || ''))) : [];
  const want = typeof requested === 'string' ? requested.trim() : '';
  if (!want || want === 'all') return list.length ? { ok: true, ids: list } : { ok: false, error: 'No venues are linked to your account yet.' };
  if (!list.includes(want)) return { ok: false, error: 'That venue is not one of yours.' };
  return { ok: true, ids: [want] };
}

/**
 * The clock days and weeks are counted on: the venue's own clock for one venue; for several, their
 * shared clock when they all have the same one, otherwise UTC. Weeks start on Monday.
 */
export function impactClock(venues) {
  const list = (Array.isArray(venues) ? venues : []).map((v) => clockOf(v?.clock || {}));
  if (!list.length) return { timeZone: 'UTC', dayStart: '00:00' };
  const first = list[0];
  const same = list.every((c) => c.timeZone === first.timeZone && c.dayStart === first.dayStart);
  return same ? first : { timeZone: 'UTC', dayStart: '00:00' };
}

/** A page period as days and instants on that clock. Unknown periods read as this month. */
export function impactPeriod(period, clock, nowMs = Date.now()) {
  const key = IMPACT_PERIODS.includes(period) ? period : 'this_month';
  let r;
  if (key === 'last_90_days') {
    const today = resolvePeriod({ period: 'today' }, clock, nowMs).today;
    r = resolvePeriod({ from: addDays(today, -89), to: today }, clock, nowMs);
  } else {
    r = resolvePeriod({ period: key }, clock, nowMs);
  }
  return { key, label: IMPACT_PERIOD_LABELS[key], fromDay: r.fromDay, toDay: r.toDay, fromIso: r.fromIso, endIso: r.endIso, days: r.days, timeZone: clockOf(clock).timeZone };
}

/** The Monday (YYYY-MM-DD) of the week an instant falls in, on the clock. */
export function weekOf(iso, clock) {
  const c = clockOf(clock);
  const day = businessDayOf(iso, venueZone(c.timeZone), c.dayStart);
  if (!day) return null;
  return addDays(day, -weekdayIndex(day));
}

/** Every Monday from the period's first week to its last (so a quiet week shows as a gap, not missing). */
export function weeksOf(fromDay, toDay) {
  const out = [];
  let w = addDays(fromDay, -weekdayIndex(fromDay));
  for (let i = 0; w <= toDay && i < 60; i += 1) { out.push(w); w = addDays(w, 7); }
  return out;
}

// ── one item ─────────────────────────────────────────────────────────────────────────────────

/** How an item was answered: 'yes' (a person), 'no', 'auto' (the AI itself), or null (not answered). */
export function answerOf(a) {
  if (!a) return null;
  if (a.status === 'declined') return 'no';
  if (a.decided_by_kind === 'automatic') return 'auto';
  if (a.decided_by_kind === 'staff_pin' || a.decided_by_kind === 'office') return 'yes';
  return null;
}

/** ESTIMATE: minutes saved by one item (only once done). */
export function minutesOf(a) {
  if (!a || a.status !== 'done') return 0;
  return IMPACT_MINUTES[a.kind] || 0;
}

/** Tickets a reprint sent again (the executor's own count on the item). */
export function reprintedOf(a) {
  if (!a || a.status !== 'done' || a.kind !== 'print.retry') return 0;
  return Math.max(0, Math.floor(Number(a.result?.reprinted) || 0));
}

/** The printer fixes whose tickets afterwards count: a printer.update_ip that was done. */
export const isPrinterFix = (a) => !!a && a.kind === 'printer.update_ip' && a.status === 'done' && !!a.payload?.printer_id && !!(a.finished_at || a.decided_at);

/**
 * The window after a fix in which the printer's tickets count as saved: from the fix, for at most
 * TICKET_WINDOW_MS, and never past the next fix of the same printer (that one counts its own).
 * @returns {{ fromIso, toIso }}
 */
export function fixWindow(fix, nextFixIso = null, capMs = TICKET_WINDOW_MS) {
  const from = Date.parse(fix.finished_at || fix.decided_at);
  let to = from + capMs;
  const next = nextFixIso ? Date.parse(nextFixIso) : NaN;
  if (Number.isFinite(next) && next > from && next < to) to = next;
  return { fromIso: new Date(from).toISOString(), toIso: new Date(to).toISOString() };
}

/**
 * Tickets that printed on the printer after a fix, until it failed again or the window closed.
 * Never a cash drawer kick or a test page. Jobs: that printer's print_jobs created in the window.
 */
export function ticketsAfterFix(jobs, { printerId, fromIso, toIso }) {
  const from = Date.parse(fromIso); const to = Date.parse(toIso);
  const rows = (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && String(j.printer_id || '') === String(printerId || ''))
    .filter((j) => { const t = Date.parse(j.created_at); return Number.isFinite(t) && t >= from && t < to; })
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  // It failed again: stop counting there (a printer that moved again is not saved by this fix).
  const fail = rows.find((j) => FAILED_STATUSES.includes(j.status) && !NEVER_REPRINT_TYPES.includes(String(j.job_type || '')));
  const until = fail ? Date.parse(fail.created_at) : to;
  return rows.filter((j) => Date.parse(j.created_at) < until)
    .filter((j) => !NEVER_REPRINT_TYPES.includes(String(j.job_type || '')))
    .filter((j) => PRINTED_STATUSES.includes(j.status) || !!j.printed_at)
    .length;
}

/** For each printer fix, when the same printer was fixed next (or null). */
export function nextFixes(actions) {
  const fixes = (Array.isArray(actions) ? actions : []).filter(isPrinterFix)
    .sort((a, b) => String(a.finished_at || a.decided_at).localeCompare(String(b.finished_at || b.decided_at)));
  const out = {};
  fixes.forEach((f, i) => {
    const next = fixes.slice(i + 1).find((g) => g.location_id === f.location_id && g.payload.printer_id === f.payload.printer_id);
    out[f.id] = next ? (next.finished_at || next.decided_at) : null;
  });
  return out;
}

// ── the sums ─────────────────────────────────────────────────────────────────────────────────

const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const r4 = (n) => Math.round(n * 10000) / 10000;

/** Yes / (Yes + No) as a whole percent; null when nothing was answered by a person. */
export function approvalRate(yes, no) {
  const d = (Number(yes) || 0) + (Number(no) || 0);
  return d > 0 ? Math.round(((Number(yes) || 0) / d) * 100) : null;
}

/** What one ai_usage row counts: its real cost once settled, its worst while pending (the meter's rule). */
export function usageUsd(u) {
  if (!u) return 0;
  return u.status === 'pending' ? Number(u.worst_usd) || 0 : Number(u.cost_usd) || 0;
}

function emptyTotals() {
  return {
    suggested: 0, yes: 0, no: 0, automatic: 0, done: 0, failed: 0, expired: 0, pending: 0,
    rate_yes: 0, rate_no: 0, approval_rate: null,
    minutes_saved: 0, hours_saved: 0, briefs: 0,
    tickets_reprinted: 0, tickets_after_fix: 0, tickets_saved: 0,
    orders_raised: 0, order_value: [], ai_cost_usd: 0,
  };
}

function addAction(t, a, afterFix) {
  t.suggested += 1;
  const ans = answerOf(a);
  if (ans === 'yes') t.yes += 1;
  if (ans === 'no') t.no += 1;
  if (ans === 'auto') t.automatic += 1;
  if (RATE_KINDS.includes(a.kind)) { if (ans === 'yes') t.rate_yes += 1; if (ans === 'no') t.rate_no += 1; }
  if (a.status === 'done') t.done += 1;
  if (a.status === 'failed') t.failed += 1;
  if (a.status === 'expired') t.expired += 1;
  if (a.status === 'pending' || a.status === 'approved') t.pending += 1;
  t.minutes_saved += minutesOf(a);
  t.tickets_reprinted += reprintedOf(a);
  t.tickets_after_fix += Math.max(0, Number(afterFix?.[a.id]) || 0);
  if (a.kind === 'po.raise' && a.status === 'done') {
    t.orders_raised += 1;
    const v = Number(a.payload?.value);
    const cur = String(a.payload?.currency || '').toUpperCase();
    if (Number.isFinite(v) && v > 0 && cur) {
      const row = t.order_value.find((x) => x.currency === cur);
      if (row) row.value += v; else t.order_value.push({ currency: cur, value: v });
    }
  }
}

function finish(t) {
  t.minutes_saved += t.briefs * IMPACT_MINUTES.brief;
  t.hours_saved = r1(t.minutes_saved / 60);
  t.tickets_saved = t.tickets_reprinted + t.tickets_after_fix;
  t.approval_rate = approvalRate(t.rate_yes, t.rate_no);
  t.order_value = t.order_value.map((x) => ({ currency: x.currency, value: r2(x.value) })).sort((a, b) => a.currency.localeCompare(b.currency));
  t.ai_cost_usd = r4(t.ai_cost_usd);
  return t;
}

/** The minutes table as the page shows it under "How we count". */
export function minutesTable() {
  return Object.entries(IMPACT_MINUTES).map(([kind, minutes]) => ({ kind, label: KIND_LABELS[kind] || kind, minutes }));
}

/**
 * Everything the page shows, from the rows.
 * @param a.actions   ai_actions rows created in the period at these venues
 * @param a.briefs    ai_briefs rows (status ok) written in the period at these venues
 * @param a.usage     ai_usage rows in the period: at these venues, and (all venues) the company's own rows with no venue
 * @param a.afterFix  { [action id]: tickets printed after that printer fix }
 * @param a.venues    [{ id, name }]
 * @param a.period    impactPeriod()
 * @param a.clock     impactClock()
 * @param a.level     'full' | 'view' (view: no money figures)
 * @param a.capped    { actions, usage, briefs, fixes } true when a read stopped before the end
 */
export function impactFrom({ actions = [], briefs = [], usage = [], afterFix = {}, venues = [], period, clock, level = 'full', capped = {} } = {}) {
  const ids = venues.map((v) => v.id);
  const inVenues = (id) => ids.includes(id);
  const acts = actions.filter((a) => a && inVenues(a.location_id));
  const total = emptyTotals();
  const perVenue = new Map(venues.map((v) => [v.id, { id: v.id, name: v.name || 'Venue', ...emptyTotals() }]));
  const byKind = new Map();
  const byAgent = new Map();
  const weeks = new Map(weeksOf(period.fromDay, period.toDay).map((w) => [w, { week: w, yes: 0, no: 0 }]));

  for (const a of acts) {
    addAction(total, a, afterFix);
    addAction(perVenue.get(a.location_id), a, afterFix);
    const k = byKind.get(a.kind) || { kind: a.kind, label: KIND_LABELS[a.kind] || a.kind, minutes_each: IMPACT_MINUTES[a.kind] || 0, ...emptyTotals() };
    addAction(k, a, afterFix); byKind.set(a.kind, k);
    const g = byAgent.get(a.agent) || { agent: a.agent, label: agentLabel(a.agent), ...emptyTotals() };
    addAction(g, a, afterFix); byAgent.set(a.agent, g);
    if (RATE_KINDS.includes(a.kind)) {
      const ans = answerOf(a);
      const w = weeks.get(weekOf(a.created_at, clock));
      if (w && ans === 'yes') w.yes += 1;
      if (w && ans === 'no') w.no += 1;
    }
  }
  for (const b of briefs) {
    if (!b || !inVenues(b.location_id)) continue;
    total.briefs += 1;
    perVenue.get(b.location_id).briefs += 1;
    const g = byAgent.get('morning_brief') || { agent: 'morning_brief', label: agentLabel('morning_brief'), ...emptyTotals() };
    g.briefs += 1; byAgent.set('morning_brief', g);
  }
  const byFeature = new Map();
  let unassigned = 0;
  for (const u of usage) {
    if (!u) continue;
    const usd = usageUsd(u);
    if (u.location_id && inVenues(u.location_id)) perVenue.get(u.location_id).ai_cost_usd += usd;
    else if (u.location_id) continue;           // another venue's: never counted here
    else unassigned += usd;
    total.ai_cost_usd += usd;
    const f = byFeature.get(u.feature) || { feature: u.feature, label: featureLabel(u.feature), usd: 0, calls: 0 };
    f.usd += usd; f.calls += 1; byFeature.set(u.feature, f);
  }

  const out = {
    period,
    time_zone: clockOf(clock).timeZone,
    totals: finish(total),
    per_venue: [...perVenue.values()].map(finish),
    by_kind: [...byKind.values()].map(finish).sort((a, b) => b.suggested - a.suggested),
    by_agent: [...byAgent.values()].map(finish).sort((a, b) => a.label.localeCompare(b.label)),
    weeks: [...weeks.values()].map((w) => ({ ...w, rate: approvalRate(w.yes, w.no) })),
    cost_by_feature: [...byFeature.values()].map((f) => ({ ...f, usd: r4(f.usd) })).sort((a, b) => b.usd - a.usd),
    unassigned_cost_usd: r4(unassigned),
    minutes: minutesTable(),
    capped: { actions: !!capped.actions, usage: !!capped.usage, briefs: !!capped.briefs, fixes: !!capped.fixes },
    money_shown: level === 'full',
    empty: acts.length === 0 && total.briefs === 0,
  };
  return impactForLevel(out, level);
}

/** Money taken out for a caller who may not see it (the same people who do not see profit). */
export function impactForLevel(out, level) {
  if (level === 'full') return out;
  const strip = (t) => ({ ...t, ai_cost_usd: null, order_value: [] });
  return {
    ...out,
    money_shown: false,
    totals: strip(out.totals),
    per_venue: out.per_venue.map(strip),
    by_kind: out.by_kind.map(strip),
    by_agent: out.by_agent.map(strip),
    cost_by_feature: [],
    unassigned_cost_usd: null,
  };
}
