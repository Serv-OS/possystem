// src/lib/billingNotice.js: the "your ServOS invoice is overdue" warning, pure rules.
//
// Billing lock, part 1: WARNING ONLY (Peter, 4 Dec 2026). Billing is per site. A site is paused
// 14 days after an invoice goes overdue; part 1 only warns, nothing is locked or blocked.
// The CRM sends what each site owes to ServOS (payments-admin, crm_plan_sync), and the database
// function location_billing_notice (20270104a_OPS_billing_warning.sql) answers for one site with
// { overdue_since, days_overdue, pause_in_days, amount, currency } or null.
//
// Shown on staff screens only (POS shell, KDS, Back Office, manager app), NEVER on a customer
// screen (online ordering, kiosk, QR, customer display, menu boards).
// FAIL OPEN: anything missing, odd or failed = no warning. A billing bug must never get in the
// way of service.
//
// Parts 2 and 3 (v5.12.218): PAUSE and UNLOCK. The database also answers paused (true only when
// the owner's master switch billing_lock_settings.pause_enabled is on and the invoice is 14 or
// more days overdue) and pay_url (the CRM's public pay page). The screens then:
//   * never pause in the middle of service: a screen that has been running and then hears
//     "paused" waits for the site's next trading day start (or the next time the app is opened);
//     a screen opened while paused pauses from the trading day start of the pause day;
//   * while paused, ask again every 60 seconds and whenever the app comes to the front, and let
//     go as soon as the answer is no longer paused ("Thanks, ServOS is running again").
// Which screens pause and what stays open: components/BillingPause.jsx.
import { resolveLocalDateTime } from './openingHours.js';
import { payLink } from '../../supabase/functions/_shared/crmPlanSyncRules.js';

export const PAUSE_AFTER_DAYS = 14;
export const PAUSED_POLL_MS = 60 * 1000;      // while paused (or about to be): every minute
export const PAUSED_FOCUS_MIN_MS = 10 * 1000; // and on coming to the front, at most every 10 seconds

export const CACHE_MS = 30 * 60 * 1000;      // one read per site every 30 minutes
export const FOCUS_MIN_MS = 5 * 60 * 1000;   // coming back to the app reads again, at most every 5 minutes
export const FETCH_TIMEOUT_MS = 15000;

/** The database answer, checked. Anything not quite right is null (no warning). */
export function cleanNotice(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const days = Number(raw.days_overdue);
  const pause = Number(raw.pause_in_days);
  if (typeof raw.days_overdue !== 'number' || typeof raw.pause_in_days !== 'number') return null;
  if (!Number.isInteger(days) || days < 1 || days > 3650) return null;
  if (!Number.isInteger(pause) || pause < 0 || pause > 14) return null;
  const amount = Number(raw.amount);
  const cur = String(raw.currency ?? '').trim().toUpperCase();
  return {
    overdue_since: typeof raw.overdue_since === 'string' ? raw.overdue_since.slice(0, 10) : null,
    days_overdue: days,
    pause_in_days: pause,
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    currency: /^[A-Z]{3}$/.test(cur) ? cur : null,
    // Paused only when the database says exactly true AND the days agree (fail open).
    paused: raw.paused === true && days >= PAUSE_AFTER_DAYS && pause === 0,
    pay_url: payLink(raw.pay_url),
  };
}

const dayWord = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * The words, plain and calm. `where` is how to reach Billing; the Back Office turns "Billing"
 * into a link. Returns { lead, pause, where } so a screen can link the last word.
 *   view.paused   this site is paused now (view.kitchen: a kitchen screen, which never stops)
 *   view.waiting  the database says paused but this screen waits for the next trading day start
 */
export function noticeWords(notice, view = null) {
  const n = cleanNotice(notice);
  if (!n) return null;
  const where = { where: 'An owner can pay in Back Office, Settings, ', link: 'Billing', end: '.' };
  if (view?.paused) {
    return { lead: 'ServOS is paused on this site.', pause: `Your ServOS invoice is ${dayWord(n.days_overdue)} overdue.${view.kitchen ? ' Kitchen screens keep working.' : ''}`, ...where };
  }
  const lead = `Your ServOS invoice is ${dayWord(n.days_overdue)} overdue.`;
  const pause = view?.waiting ? 'ServOS pauses at the start of the next trading day.'
    : n.pause_in_days > 1 ? `ServOS pauses on this site in ${dayWord(n.pause_in_days)}.`
    : n.pause_in_days === 1 ? 'ServOS pauses at the start of trading tomorrow.'
    : 'ServOS is due to pause on this site today.';
  return { lead, pause, ...where };
}

/** The whole sentence, for screens that show it as plain text. */
export function noticeText(notice, view = null) {
  const w = noticeWords(notice, view);
  return w ? `${w.lead} ${w.pause} ${w.where}${w.link}${w.end}` : '';
}

/** The amount owed in the site's money ("£149.00"), or '' when unknown. */
export function moneyText(amount, currency) {
  if (!(Number(amount) > 0) || !/^[A-Z]{3}$/.test(String(currency || ''))) return '';
  try {
    return new Intl.NumberFormat(currency === 'USD' ? 'en-US' : 'en-GB', { style: 'currency', currency }).format(Number(amount));
  } catch { return ''; }
}

/** The pause screen's words. */
export function pauseWords(notice) {
  const n = cleanNotice(notice);
  if (!n) return null;
  return {
    title: 'ServOS is paused on this site',
    lead: `Your ServOS invoice is ${dayWord(n.days_overdue)} overdue.`,
    amount: moneyText(n.amount, n.currency),
    payUrl: n.pay_url,
    scan: 'Or scan to pay on your phone.',
    after: 'ServOS starts again by itself within a minute of the payment.',
    noLink: 'An owner can pay in Back Office, Settings, Billing.',
  };
}

// ── When a screen pauses: the trading day start, never in the middle of service ───────────────
// clock = { timezone, businessDayStart: 'HH:MM' } (lib/locationTime.js getVenueClock), or null.

const hmMinutes = (v) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? ''));
  if (!m) return null;
  const h = Number(m[1]), mm = Number(m[2]);
  return h < 24 && mm < 60 ? h * 60 + mm : null;
};
const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const ymdIn = (ms, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

/** The site's trading day start on venue day `ymd`, as ms, or null when the clock is unknown. */
export function tradingStartOn(ymd, clock) {
  const mins = hmMinutes(clock?.businessDayStart);
  if (!clock?.timezone || mins == null || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return null;
  try {
    const t = resolveLocalDateTime(ymd, mins, clock.timezone).getTime();
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
}

/** The first trading day start after `nowMs`, or null. */
export function nextTradingStart(nowMs, clock) {
  if (!clock?.timezone) return null;
  let today;
  try { today = ymdIn(nowMs, clock.timezone); } catch { return null; }
  for (const k of [-1, 0, 1, 2]) {
    const t = tradingStartOn(addDays(today, k), clock);
    if (t != null && t > nowMs) return t;
  }
  return null;
}

/** When the pause day's trading starts: overdue_since + 14 days, at the trading day start. */
export function pauseStartsAt(notice, clock) {
  const since = cleanNotice(notice)?.overdue_since;
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return null;
  return tradingStartOn(addDays(since, PAUSE_AFTER_DAYS), clock);
}

/**
 * This app's pause memory for one site, after a good answer from the database.
 *   prev  { sawRunning, pauseFrom } or null (nothing heard yet since the app was opened)
 * Not paused: the screen is running, and nothing is waiting.
 * Paused, first answer since the app opened: pause from the pause day's trading start (now if
 *   the clock is unknown).
 * Paused, after the screen has been running: wait for the next trading day start (never, until
 *   the app is opened again, when the clock is unknown).
 */
export function stepSession(prev, notice, nowMs, clock) {
  const n = cleanNotice(notice);
  if (!n?.paused) return { sawRunning: true, pauseFrom: null };
  if (prev && prev.pauseFrom != null) return prev;
  const start = pauseStartsAt(n, clock);
  if (!prev?.sawRunning) return { sawRunning: false, pauseFrom: start ?? nowMs };
  const next = nextTradingStart(nowMs, clock);
  return { sawRunning: true, pauseFrom: next == null ? Infinity : Math.max(next, start ?? 0) };
}

/** { paused, waiting } for a screen right now. */
export function pauseView(notice, session, nowMs) {
  const n = cleanNotice(notice);
  if (!n?.paused || !session || session.pauseFrom == null) return { paused: false, waiting: !!n?.paused };
  const paused = nowMs >= session.pauseFrom;
  return { paused, waiting: !paused };
}

// ── What stays open while a site is paused ──────────────────────────────────────────────────

/** Back Office sections that still open: pay, see the numbers, end the day, sign in safety. */
export const BO_OPEN_WHILE_PAUSED = Object.freeze(['billing', 'reports', 'eod', 'security', 'servos-messages']);
/** Manager app tabs that still open. */
export const MANAGER_OPEN_WHILE_PAUSED = Object.freeze(['reports', 'team']);

/** The open checks staff may still close: tables with items on them and open bar tabs. */
export function openChecks({ tables, tabs } = {}) {
  const out = [];
  for (const t of Array.isArray(tables) ? tables : []) {
    const items = t?.session?.items;
    if (t?.id && Array.isArray(items) && items.length) out.push({ kind: 'table', id: t.id, label: String(t.label || t.id), count: items.length });
  }
  for (const b of Array.isArray(tabs) ? tabs : []) {
    if (b?.id && b.status === 'open') out.push({ kind: 'tab', id: b.id, label: String(b.name || b.ref || 'Tab'), total: Number(b.total) || 0 });
  }
  return out;
}

/**
 * May the POS show this surface while paused? Only to find and close what is already open:
 *   Orders (find, pay, collect, refund), a table check that already has items, a counter order
 *   already in progress, an open bar tab. Never a fresh POS, the Floor plan, a new tab or Gift.
 */
export function tillOpenWhilePaused({ surface, activeTableId, tables, activeTabId, tabs, walkInOrder } = {}) {
  if (surface === 'orders') return true;
  if (surface === 'pos') {
    if (Array.isArray(walkInOrder?.items) && walkInOrder.items.length) return true;
    const t = activeTableId ? (tables || []).find((x) => x?.id === activeTableId) : null;
    return !!(Array.isArray(t?.session?.items) && t.session.items.length);
  }
  if (surface === 'bar') {
    const b = activeTabId ? (tabs || []).find((x) => x?.id === activeTabId) : null;
    return !!b && b.status === 'open';
  }
  return false;
}

/** Is the cached answer for a site still good? */
export function cacheFresh(entry, now, maxAge = CACHE_MS) {
  return !!entry && Number.isFinite(entry.at) && now - entry.at < maxAge;
}


// ── The phone POS (MPOS), same rules as the POS (5.12.218) ─────────────────────────────────────
// Flow screens that are already taking or finishing a payment are never cut off; screens that
// start something new are. The Orders tab (find, pay, refund) and the Me tab (sign out, clock out)
// stay open; Home and Tables show the pause screen with the open tables to close.
const MPOS_ALWAYS = ['tender', 'card', 'receipt', 'done', 'sentConfirm', 'history', 'queueDetail', 'orderDetail'];
const MPOS_ON_A_CHECK = ['tableView', 'menu', 'item', 'combo', 'variantPicker', 'cart'];

export function mposOpenWhilePaused({ screen = null, tab = null, tableId = null, activeTableId = null, tables, walkInOrder } = {}) {
  if (screen) {
    if (MPOS_ALWAYS.includes(screen)) return true;
    if (!MPOS_ON_A_CHECK.includes(screen)) return false;
    const id = tableId || activeTableId;
    const t = id ? (tables || []).find((x) => x?.id === id) : null;
    if (Array.isArray(t?.session?.items) && t.session.items.length) return true;
    // a counter order already started (never on the table view of an empty table)
    return screen !== 'tableView' && !id && Array.isArray(walkInOrder?.items) && walkInOrder.items.length > 0;
  }
  return tab === 'orders' || tab === 'me';
}
