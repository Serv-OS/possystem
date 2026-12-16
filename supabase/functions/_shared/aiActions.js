// supabase/functions/_shared/aiActions.js
//
// 5.12.225: AI ACTION ITEMS and the MORNING BRIEF (Peter, 7 Dec 2026: "action items somewhere
// logical where these are things you can say yes or no to and the ai does or does not do it").
//
// THE RULE: every AI agent starts at "Suggests only". The AI never writes anything by itself. It
// writes an action item (public.ai_actions); a person taps Yes or No; only on Yes does the server
// carry it out, through the same fenced path a person uses by hand (manager-approve), as that person.
// The ai_actions table is the audit log: a row is never deleted.
//
// PURE (no Deno, no network): node --test drives every rule here with a fixed clock
// (src/lib/aiActions.test.js). The edge functions ai-actions and ai-morning-brief import it.
//   - the kinds the server can carry out (a fixed whitelist) and who may say Yes to each;
//   - the decide rules: still pending, not expired, a Yes or a No, the body manager-approve gets;
//   - when a venue's brief is due on its own clock (06:00 venue time, after its business day began);
//   - the candidates the model may choose from (built from manager-snapshot, never from the model),
//     the prompt, the reply reader and the check of every proposal against those candidates.

import { addDays, businessDayOf, businessDayStartMs, wallClock } from './businessDay.js';
import { hhmmText } from './venueDates.js';
import { packsForBase } from './purchasingRules.js';
import { aiEnglish, moneyText, pctChange, weekdayName } from './aiAssistantCore.js';
import { DOCTOR_KINDS, DOCTOR_AGENT, doctorDoneWords } from './deviceDoctor.js';

// ── kinds ────────────────────────────────────────────────────────────────────────────────────

/** Kinds that WRITE through manager-approve when a person says Yes (the morning brief's). */
export const MANAGER_APPROVE_KINDS = Object.freeze(['timesheet.approve', 'timeoff.decide', 'po.raise', 'timesheet.clock_out', 'swap.decide']);   // 5.12.235: clock out; 5.12.255: swap.decide (Shift manager)
/**
 * Kinds that WRITE when a person says Yes. 5.12.226: the Device doctor's three (printer.update_ip,
 * print.retry, unifi.fixed_ip) run in _shared/deviceDoctorExec.ts, behind the same fence.
 */
export const WRITE_KINDS = Object.freeze([...MANAGER_APPROVE_KINDS, ...DOCTOR_KINDS]);
/** Info only: Yes means "seen", nothing runs. */
export const INFO_KINDS = Object.freeze(['note']);
export const ACTION_KINDS = Object.freeze([...WRITE_KINDS, ...INFO_KINDS]);
export const AGENTS = Object.freeze(['morning_brief', DOCTOR_AGENT, 'shift_manager', 'stock_watch', 'customer_care', 'cards_cash']);   // 5.12.236: release 4
export const isManagerApproveKind = (kind) => MANAGER_APPROVE_KINDS.includes(String(kind || ''));
export const STATUSES = Object.freeze(['pending', 'approved', 'declined', 'done', 'failed', 'expired']);
/** How far each agent may go: 'off' stops it, 'suggest' (the morning brief's only level). 5.12.227: the
 * Device doctor has its own levels, with 'heal' its default (deviceDoctor.js doctorAutonomyOf). */
export const AUTONOMY = Object.freeze(['off', 'suggest']);
export const DEFAULT_AUTONOMY = 'suggest';

export const isWriteKind = (kind) => WRITE_KINDS.includes(String(kind || ''));
export const isActionKind = (kind) => ACTION_KINDS.includes(String(kind || ''));

/** The autonomy an agent runs at. Anything unknown is 'suggest': never more than suggesting. */
export function autonomyOf(value) {
  return value === 'off' ? 'off' : 'suggest';
}

export const MANAGER_DECIDES_WORDS = 'A manager decides this one. Ask a manager to sign in with their PIN.';
export const NOT_YOURS_WORDS = 'That action item is not at one of your venues.';
export const ALREADY_DECIDED_WORDS = 'Someone has already answered this one.';
export const EXPIRED_WORDS = 'This one has expired. Nothing was done.';

/** 'yes' | 'no' | null from what the screen sent. */
export function parseDecision(d) {
  const v = String(d ?? '').trim().toLowerCase();
  if (v === 'yes' || v === 'approve' || v === 'approved') return 'yes';
  if (v === 'no' || v === 'decline' || v === 'declined') return 'no';
  return null;
}

/**
 * May this caller answer this item? caller: { allowed: [venue ids], level: 'full'|'view'|'none',
 * mayApprove } (from _shared/aiCaller.ts). A write item, Yes or No, is a manager's decision: a
 * supervisor or member of staff sees it, never answers it. A note anyone who sees it may clear.
 * @returns {{ ok: true } | { ok: false, error: string, status: number }}
 */
export function mayDecide(caller, item) {
  if (!caller || !item) return { ok: false, error: 'Not allowed.', status: 403 };
  if (!Array.isArray(caller.allowed) || !caller.allowed.includes(item.location_id)) return { ok: false, error: NOT_YOURS_WORDS, status: 403 };
  if (!isActionKind(item.kind)) return { ok: false, error: 'ServOS cannot carry this one out.', status: 400 };
  if (isWriteKind(item.kind)) return caller.mayApprove === true ? { ok: true } : { ok: false, error: MANAGER_DECIDES_WORDS, status: 403 };
  return caller.mayApprove === true || caller.level === 'full' || caller.level === 'view' ? { ok: true } : { ok: false, error: MANAGER_DECIDES_WORDS, status: 403 };
}

/**
 * Is the item still open? The database flip (update ... where status = 'pending') is what stops a
 * double tap; this is the same rule read first, so the words are right.
 * @returns {{ ok: true } | { ok: false, error: string, status: number, expire?: boolean }}
 */
export function stillOpen(item, nowMs = Date.now()) {
  if (!item) return { ok: false, error: 'That action item was not found.', status: 404 };
  if (item.status !== 'pending') return { ok: false, error: ALREADY_DECIDED_WORDS, status: 409 };
  const exp = Date.parse(item.expires_at);
  if (Number.isFinite(exp) && exp <= nowMs) return { ok: false, error: EXPIRED_WORDS, status: 409, expire: true };
  return { ok: true };
}

/** The status the atomic flip writes: Yes on a write = approved (then done or failed); Yes on a note = done; No = declined. */
export function flipTo(kind, decision) {
  if (decision === 'no') return 'declined';
  return isWriteKind(kind) ? 'approved' : 'done';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The manager-approve body for a write item, built from the stored payload only (never from the
 * screen). null when the payload is not right: the item then fails, nothing runs.
 */
export function approveBody(item) {
  const p = item?.payload || {};
  const loc = item?.location_id;
  if (!UUID.test(String(loc || ''))) return null;
  switch (item?.kind) {
    case 'timesheet.approve':
      return UUID.test(String(p.target_id || '')) ? { action: 'timesheet.approve', ops_location_id: loc, target_id: p.target_id } : null;
    case 'timesheet.clock_out':
      return UUID.test(String(p.target_id || '')) ? { action: 'timesheet.clock_out', ops_location_id: loc, target_id: p.target_id } : null;
    case 'swap.decide':   // 5.12.255: Yes only ever approves; No leaves the request for the manager in Rota
      return UUID.test(String(p.target_id || '')) ? { action: 'swap.decide', ops_location_id: loc, target_id: p.target_id, decision: 'approved' } : null;
    case 'timeoff.decide':
      if (!UUID.test(String(p.target_id || ''))) return null;
      if (p.decision !== 'approved' && p.decision !== 'denied') return null;
      return { action: 'timeoff.decide', ops_location_id: loc, target_id: p.target_id, decision: p.decision };
    case 'po.raise': {
      if (!UUID.test(String(p.supplier_id || ''))) return null;
      const lines = (Array.isArray(p.lines) ? p.lines : [])
        .filter((l) => l && UUID.test(String(l.inventory_item_id || '')) && Number(l.qty_packs) > 0)
        .slice(0, 200)
        .map((l) => ({ inventory_item_id: l.inventory_item_id, description: String(l.description || '').slice(0, 120), qty_packs: Math.ceil(Number(l.qty_packs)) }));
      if (!lines.length) return null;
      return { action: 'po.raise', ops_location_id: loc, supplier_id: p.supplier_id, supplier_name: p.supplier_name || null, lines };
    }
    default:
      return null;
  }
}

/**
 * What manager-approve answered, as the item's end state. httpOk: the response status was 2xx.
 * A 2xx with ok: true is done. Anything else failed, in its own words.
 */
export function outcomeOf(httpOk, data) {
  if (httpOk && data && data.ok === true && !data.error) {
    const keep = {};
    for (const k of ['po_id', 'reference', 'needs_approval', 'emailed', 'email_error', 'internal', 'expected_date']) if (data[k] !== undefined) keep[k] = data[k];
    return { status: 'done', result: { ok: true, ...keep } };
  }
  const words = cleanWords(data?.error || 'ServOS could not carry this out.', 300);
  return { status: 'failed', result: { ok: false, error: words, ...(data?.done ? { partly_done: true } : {}) } };
}

/** The words a person reads after Yes or No. */
export function resultWords(item) {
  if (!item) return '';
  if (item.status === 'declined') return 'No: nothing was done.';
  if (item.status === 'expired') return item.result?.error || 'Expired: nothing was done.';
  if (item.status === 'failed') return `Not done: ${item.result?.error || 'it could not be carried out.'}`;
  if (item.status === 'done') {
    if (item.kind === 'note') return 'Noted.';
    if (item.kind === 'po.raise') {
      const r = item.result || {};
      if (r.needs_approval) return `Order ${r.reference || ''} raised. It waits for approval before it is sent.`.replace('  ', ' ');
      if (r.internal) return `Order ${r.reference || ''} sent to the central kitchen.`.replace('  ', ' ');
      if (r.emailed === false) return `Order ${r.reference || ''} raised, but the email did not send: ${r.email_error || 'check Purchasing'}.`.replace('  ', ' ');
      return `Order ${r.reference || ''} raised and sent to the supplier.`.replace('  ', ' ');
    }
    if (item.kind === 'timesheet.approve') return 'Done: timesheet approved.';
    if (item.kind === 'timesheet.clock_out') return 'Done: clocked out. Fix the time in Timesheets if they left earlier.';
    if (item.kind === 'swap.decide') return 'Done: shift swap approved. Both people are told.';
    if (item.kind === 'timeoff.decide') return item.payload?.decision === 'denied' ? 'Done: time off declined.' : 'Done: time off approved.';
    if (DOCTOR_KINDS.includes(item.kind)) return doctorDoneWords(item);
    return 'Done.';
  }
  return '';
}

// ── words ────────────────────────────────────────────────────────────────────────────────────

/** Plain words for the screen: no em or en dashes, no markdown, one line, at most `max` characters. */
export function cleanWords(s, max = 240) {
  let t = String(s ?? '')
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*[-*#]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) t = `${t.slice(0, max - 3).trimEnd()}...`;
  return t;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 'Mon 7 Dec' for a YYYY-MM-DD. */
export function dayWords(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  return `${weekdayName(ymd).slice(0, 3)} ${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
}

/** An instant on the venue clock: { ymd, hhmm }. */
function venueWall(ms, tz) {
  const w = wallClock(ms, tz);
  const hh = String(Math.floor(w.minutes / 60)).padStart(2, '0');
  const mm = String(w.minutes % 60).padStart(2, '0');
  return { ymd: w.ymd, hhmm: `${hh}:${mm}` };
}

// ── when the brief is due ────────────────────────────────────────────────────────────────────

/** The brief is written from 06:00 venue time and not after 11:00 (the cron runs every 15 minutes). */
export const BRIEF_FROM_MIN = 6 * 60;
export const BRIEF_UNTIL_MIN = 11 * 60;
/** A brief that failed is tried again this many times in all, at least this far apart. */
export const BRIEF_MAX_ATTEMPTS = 3;
export const BRIEF_RETRY_MS = 10 * 60 * 1000;
/** A brief stuck in 'writing' this long (the function died) counts as failed. */
export const BRIEF_STUCK_MS = 30 * 60 * 1000;

/**
 * Is this venue's morning brief due now?
 * @param a.nowMs     now
 * @param a.clock     { timeZone, dayStart } (aiAssistantCore clockOf)
 * @param a.existing  the ai_briefs row for that brief day, or null
 * @param a.force     a manager asked for it now (manual run): the time window does not apply
 * @returns {{ due: boolean, briefDay: string, reportDay: string, reason: string }}
 *   briefDay: the venue's calendar date this morning; reportDay: the business day before it.
 */
export function briefDue({ nowMs = Date.now(), clock = {}, existing = null, force = false } = {}) {
  const tz = clock.timeZone || 'Europe/London';
  const dayStart = clock.dayStart || '00:00';
  const wall = wallClock(nowMs, tz);
  const briefDay = wall.ymd;
  const reportDay = addDays(briefDay, -1);
  const out = (due, reason) => ({ due, briefDay, reportDay, reason });
  if (!force) {
    if (wall.minutes < BRIEF_FROM_MIN) return out(false, 'too_early');
    if (wall.minutes >= BRIEF_UNTIL_MIN) return out(false, 'too_late');
    // Yesterday's business day must be over: a venue whose day starts after 06:00 waits for it.
    if (businessDayOf(nowMs, tz, dayStart) !== briefDay) return out(false, 'day_not_started');
  }
  if (!existing) return out(true, 'new');
  const st = String(existing.status || '');
  const updated = Date.parse(existing.updated_at || existing.created_at || '');
  const age = Number.isFinite(updated) ? nowMs - updated : Infinity;
  const attempts = Number(existing.attempts) || 0;
  if (st === 'writing' && age >= BRIEF_STUCK_MS && attempts < BRIEF_MAX_ATTEMPTS) return out(true, 'retry_stuck');
  if (st === 'failed' && attempts < BRIEF_MAX_ATTEMPTS && age >= BRIEF_RETRY_MS) return out(true, 'retry_failed');
  if (force && st === 'ok' && age >= BRIEF_STUCK_MS) return out(true, 'rewrite');
  return out(false, st === 'ok' ? 'written' : st === 'writing' ? 'writing' : 'gave_up');
}

/** Items from the brief for `briefDay` expire at the end of the business day after it. */
export function briefExpiry(briefDay, clock = {}) {
  return new Date(businessDayStartMs(addDays(briefDay, 2), clock.timeZone || 'Europe/London', clock.dayStart || '00:00')).toISOString();
}

// ── the figures ──────────────────────────────────────────────────────────────────────────────

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The figures the brief is written from: yesterday (business day) and the same day last week.
 * now / before: sumTrading answers; checks: countedChecks answer for yesterday; voids: voided checks.
 */
export function briefFigures({ now = {}, before = {}, checks = [], voids = 0, currency = 'GBP', reportDay, compareDay } = {}) {
  const covers = checks.reduce((s, c) => s + (Number(c.covers) || 0), 0);
  const items = new Map();
  for (const c of checks) for (const i of c.items || []) {
    const name = i?.name || 'Item';
    items.set(name, (items.get(name) || 0) + (Number(i.qty) || 1));
  }
  const top = [...items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, qty]) => ({ name, qty }));
  return {
    report_day: reportDay, compare_day: compareDay, currency,
    net_sales: r2(now.net_sales), net_sales_last_week: r2(before.net_sales),
    net_sales_change_pct: pctChange(now.net_sales, before.net_sales),
    labour_cost: r2(now.labour), labour_pct: now.labour_pct ?? null, labour_pct_last_week: before.labour_pct ?? null,
    covers, checks: checks.length, average_check: checks.length ? r2(checks.reduce((s, c) => s + (Number(c.total) || 0), 0) / checks.length) : 0,
    refunds: r2(now.refunds), refund_count: Number(now.refund_count) || 0, voids: Number(voids) || 0,
    top_items: top,
  };
}

/** Labour and profit words: a bullet that names them is hidden from someone who may not see them. */
// "pay" on its own is also what a guest does at a table, so it counts only as somebody's pay.
const LABOUR_WORDS = /\b(labou?r|wages?|salar(y|ies)|payroll|pay bills?|staff(ing)? costs?|cost of (the )?(staff|staffing|team)|profits?|profitab\w+|margins?|gp|overtime|pay (was|is|ran|runs|fell|rose|went|came|rates?|rises?|raises?|per hour)|(hourly|staff|team|total|base|holiday|sick) pay)\b/i;
/** The model's own mark on a pay bullet. It is asked for "labour", but writes "labor" when it writes US English. */
const markedPay = (b) => [b?.labour, b?.labor].some((v) => v === true || String(v).toLowerCase() === 'true');
const FIGURE_LABOUR_KEYS = ['labour_cost', 'labour_pct', 'labour_pct_last_week'];

/** A brief as a person of this level may read it. */
export function briefForLevel(body, level) {
  if (!body || level === 'full') return body;
  const bullets = (body.bullets || []).filter((b) => !b.labour && !markedPay(b) && !LABOUR_WORDS.test(String(b.text || '')));
  const figures = body.figures ? Object.fromEntries(Object.entries(body.figures).filter(([k]) => !FIGURE_LABOUR_KEYS.includes(k))) : body.figures;
  return { ...body, bullets, figures };
}

/**
 * An action item as a person of this level may read it (5.12.311), by the brief's own pay words and level
 * rule. For anyone who may not see pay (every level but 'full'): a note about pay is left out (null); any
 * other item keeps its title and its buttons, and loses a why that names pay. Never changes the stored row.
 */
export function itemForLevel(item, level) {
  if (!item || level === 'full') return item || null;
  const pay = (t) => LABOUR_WORDS.test(String(t || ''));
  if (item.kind === 'note') {
    if (item.payload?.pay === true) return null;   // the model marked it as about pay
    const lines = Array.isArray(item.payload?.display) ? item.payload.display : [];
    return [item.title, item.why, ...lines].some(pay) ? null : item;
  }
  return pay(item.why) ? { ...item, why: '' } : item;
}

/** A list of items for this level: what is left out is not counted either. */
export const itemsForLevel = (items, level) => (items || []).map((i) => itemForLevel(i, level)).filter(Boolean);

/** The brief with no model: a venue with no sales and nothing waiting (it costs nothing). */
export function plainBrief(f, venueName) {
  const bullets = [{ text: `No sales were recorded at ${venueName} on ${dayWords(f.report_day)}.`, labour: false }];
  return { bullets, figures: f, by: 'plain' };
}

// ── the candidates (what the model may propose, built from real data) ────────────────────────

export const MAX_TIMESHEETS = 20;
export const MAX_TIMEOFF = 10;
export const MAX_SUPPLIERS = 6;
export const MAX_NOTES = 3;
export const MAX_ACTIONS = 15;

/**
 * Every action the server could carry out today, each with a short ref the model uses. Built from
 * the manager-snapshot answer (the Manager app's own reads), never from the model.
 * @returns {{ list: object[], byRef: Record<string, object> }}
 *   each: { ref, kind, target_key, title, payload, facts }
 */
export function candidatesFrom(snap, { timeZone = 'Europe/London', currency = 'GBP' } = {}) {
  const list = [];
  const m = (n) => moneyText(n, currency);
  const team = snap?.team || {};

  const sheets = (Array.isArray(team.pendingTimesheets) ? team.pendingTimesheets : [])
    .filter((t) => t && UUID.test(String(t.id || '')) && Number.isFinite(Number(t.inMs)) && Number.isFinite(Number(t.outMs)))
    .sort((a, b) => Number(a.inMs) - Number(b.inMs))
    .slice(0, MAX_TIMESHEETS);
  sheets.forEach((t, i) => {
    const a = venueWall(Number(t.inMs), timeZone); const b = venueWall(Number(t.outMs), timeZone);
    const hours = Math.round(Math.max(0, (Number(t.outMs) - Number(t.inMs)) / 3600000 - (Number(t.breakMins) || 0) / 60) * 10) / 10;
    const name = cleanWords(t.name || 'Staff', 60);
    list.push({
      ref: `T${i + 1}`, kind: 'timesheet.approve', target_key: t.id,
      title: `Approve ${name}'s timesheet: ${dayWords(a.ymd)}, ${hhmmText(a.hhmm, currency)} to ${hhmmText(b.hhmm, currency)} (${hours} h)`,
      payload: { target_id: t.id, staff_name: name, day: a.ymd, hours },
      facts: { name, day: a.ymd, from: a.hhmm, to: b.hhmm, break_mins: Number(t.breakMins) || 0, hours, long_shift: hours > 12, short_shift: hours < 0.5 },
    });
  });

  const leave = (Array.isArray(team.pendingTimeOff) ? team.pendingTimeOff : [])
    .filter((l) => l && UUID.test(String(l.id || '')))
    .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')))
    .slice(0, MAX_TIMEOFF);
  leave.forEach((l, i) => {
    const name = cleanWords(l.name || 'Staff', 60);
    const span = l.endDate && l.endDate !== l.startDate ? `${dayWords(l.startDate)} to ${dayWords(l.endDate)}` : dayWords(l.startDate);
    list.push({
      ref: `L${i + 1}`, kind: 'timeoff.decide', target_key: l.id,
      title: `${name}: ${cleanWords(l.type || 'time off', 30)}, ${span}`,
      payload: { target_id: l.id, staff_name: name, start: l.startDate || null, end: l.endDate || null, days: Number(l.days) || 0, type: l.type || null },
      facts: { name, type: l.type || null, start: l.startDate || null, end: l.endDate || null, days: Number(l.days) || 0, note: l.note ? cleanWords(l.note, 120) : null },
    });
  });

  // Below par, one order per supplier, in the supplier's packs (the Kitchen tab's Raise order rule:
  // shortfall in base units over the pack content, never fewer than one pack). Items with no pack or
  // no supplier cannot be ordered from the phone, and a supplier already on its way is left alone.
  const onOrder = new Set((snap?.kitchen?.deliveries || []).map((d) => String(d?.supplierId || '')).filter(Boolean));
  const bySup = new Map();
  for (const it of Array.isArray(snap?.kitchen?.items) ? snap.kitchen.items : []) {
    if (!it || it.par == null || !(Number(it.onHand) < Number(it.par))) continue;
    if (!UUID.test(String(it.itemId || '')) || !UUID.test(String(it.supplierId || '')) || !it.pack) continue;
    if (onOrder.has(String(it.supplierId))) continue;
    const shortfall = Math.max(0, Number(it.par) - Number(it.onHand || 0));
    const per = Number(it.pack.perPackBase) > 0 ? Number(it.pack.perPackBase) : null;
    const packs = per ? Math.max(1, Math.ceil(shortfall / per - 1e-9)) : packsForBase(shortfall, it.pack);
    if (!(packs > 0)) continue;
    const g = bySup.get(it.supplierId) || { supplierId: it.supplierId, supplier: it.supplier || 'Supplier', lines: [], value: 0 };
    g.lines.push({ inventory_item_id: it.itemId, description: cleanWords(it.name || 'Item', 80), qty_packs: packs, pack: it.pack.description || null });
    g.value += packs * (Number(it.pack.packPrice) || 0);
    bySup.set(it.supplierId, g);
  }
  [...bySup.values()].sort((a, b) => b.value - a.value).slice(0, MAX_SUPPLIERS).forEach((g, i) => {
    const supplier = cleanWords(g.supplier, 60);
    const n = g.lines.length;
    list.push({
      ref: `S${i + 1}`, kind: 'po.raise', target_key: g.supplierId,
      title: `Order from ${supplier}: ${n} item${n === 1 ? '' : 's'} below par, about ${m(g.value)} before tax`,
      payload: {
        supplier_id: g.supplierId, supplier_name: supplier, value: r2(g.value), currency,
        lines: g.lines.map(({ inventory_item_id, description, qty_packs }) => ({ inventory_item_id, description, qty_packs })),
        display: g.lines.map((l) => `${l.qty_packs} x ${l.description}${l.pack ? ` (${cleanWords(l.pack, 40)})` : ''}`),
      },
      facts: { supplier, items: g.lines.map((l) => ({ name: l.description, packs: l.qty_packs })), value: m(g.value) },
    });
  });

  const byRef = {};
  for (const c of list) byRef[c.ref] = c;
  return { list, byRef };
}

// ── the model ────────────────────────────────────────────────────────────────────────────────

export const BRIEF_MAX_TOKENS = 1500;

/** The system prompt and the one user message for one venue's brief. */
export function briefPrompt({ venueName = 'the venue', figures = {}, candidates = [], other = {}, currency = null } = {}) {
  const english = aiEnglish([currency]);
  const system = [
    'You write the morning brief for a hospitality venue manager, read on a phone first thing.',
    `Write in ${english.name}, plain words, short sentences. Never use em dashes or en dashes. Never use the word "till": say "POS". No markdown, no emoji.`,
    ...english.extra,
    'Use only the figures you are given. Never invent a number, a name or an item.',
    'You may only SUGGEST actions. You never carry anything out: a person says Yes or No to each one.',
    'Answer with JSON only, in exactly this shape:',
    '{"bullets":[{"text":"...","labour":false}],"actions":[{"ref":"T1","why":"..."},{"ref":"L1","decision":"approved","why":"..."},{"ref":"S1","why":"..."},{"kind":"note","title":"...","why":"...","labour":false}]}',
    ...(english.extra.length ? ['The JSON names stay exactly as shown above, "labour" included, whatever spelling the sentences use.'] : []),
    'bullets: 3 to 6 short bullets on how yesterday went against the same day last week (net sales, covers, average check, labour %, refunds and voids, best sellers) and what needs doing today. Set "labour": true on any bullet about labour, wages or profit.',
    'actions: choose ONLY from the candidates by their ref. A candidate you do not list is simply not suggested. For a T ref (timesheet), suggest approval only when it looks normal; a very long or very short shift should be a note to check instead. For an L ref (time off), give "decision": "approved" or "denied" and say why. For an S ref (supplier order), suggest it when the items are needed. "why" is one short plain sentence.',
    `You may add up to ${MAX_NOTES} notes (kind "note") for something worth a look that is not an action: a big drop in sales, many refunds or voids, a long shift. A note has a short title and a why. Set "labour": true on any note about labour, wages, pay or profit.`,
  ].join('\n');
  const user = JSON.stringify({ venue: venueName, yesterday: figures, other, candidates: candidates.map((c) => ({ ref: c.ref, kind: c.kind, ...c.facts })) });
  return { system, user };
}

/** The model's JSON, or null. Tolerates text around it. */
export function parseBriefReply(text) {
  const s = String(text || '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    if (!j || typeof j !== 'object') return null;
    const bullets = (Array.isArray(j.bullets) ? j.bullets : [])
      .map((x) => (typeof x === 'string' ? { text: x, labour: false } : x))
      .filter((x) => x && typeof x.text === 'string' && x.text.trim())
      .slice(0, 8)
      .map((x) => { const text = cleanWords(x.text, 280); return { text, labour: markedPay(x) || LABOUR_WORDS.test(text) }; });
    return { bullets, actions: Array.isArray(j.actions) ? j.actions : [] };
  } catch {
    return null;
  }
}

/**
 * Every proposal checked against the candidates: a ref that is not one, a second use of a ref, a
 * kind outside the whitelist or a time off decision that is not approved or denied is dropped.
 * Titles and payloads come from the candidate (real data); the model gives only the why.
 * @returns {{ kind, title, why, payload, target_key }[]}
 */
export function validateProposals(actions, byRef = {}) {
  const out = [];
  const used = new Set();
  let notes = 0;
  for (const a of Array.isArray(actions) ? actions : []) {
    if (out.length >= MAX_ACTIONS) break;
    if (!a || typeof a !== 'object') continue;
    if (a.kind === 'note' && !a.ref) {
      const title = cleanWords(a.title, 120);
      if (!title || notes >= MAX_NOTES) continue;
      notes += 1;
      out.push({ kind: 'note', title, why: cleanWords(a.why, 240), payload: markedPay(a) ? { pay: true } : {}, target_key: null });
      continue;
    }
    const ref = String(a.ref || '').trim().toUpperCase();
    const c = Object.prototype.hasOwnProperty.call(byRef, ref) ? byRef[ref] : null;
    if (!c || used.has(ref) || !isWriteKind(c.kind)) continue;
    if (a.kind && a.kind !== c.kind) continue;
    let payload = { ...c.payload };
    let title = c.title;
    if (c.kind === 'timeoff.decide') {
      const d = a.decision === 'approved' || a.decision === 'denied' ? a.decision : null;
      if (!d) continue;
      payload = { ...payload, decision: d };
      title = `${d === 'approved' ? 'Approve' : 'Decline'} time off: ${c.title}`;
    }
    used.add(ref);
    out.push({ kind: c.kind, title: cleanWords(title, 160), why: cleanWords(a.why, 240), payload, target_key: c.target_key });
  }
  return out;
}
