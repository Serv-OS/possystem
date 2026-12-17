// src/lib/urbanpiperPos.js
//
// The POS rules for delivery app orders that came through UrbanPiper, kept pure so node tests run
// them. The screens (App.jsx new order popup, OrdersHub cards, the Orders pause control) and the
// push router (lib/deliveryAppRouter.js) ask these, never their own copy.
//
//   needsDeliveryDecision   a delivery app order still waiting for Accept or Reject on the POS.
//                           An order accepted on the platform's own tablet (Deliveroo, Just Eat by
//                           default: customer.platformAccepted, set by the UrbanPiper ingest) never
//                           does: it arrives at 'prep' and goes straight to the kitchen.
//   platformAcceptedText    "Accepted on the Deliveroo tablet", the line its card shows.
//   acceptPrepMinutes       the prep time an Accept sends (the order's own estimate, else the
//                           venue's default, plus the delay pill).
//   blockedSentence         the plain sentence the server answers when a status cannot go to the
//                           platform ("Cancel the order on the Deliveroo tablet."): shown to staff,
//                           never dropped.
//   PAUSE_CHOICES, pausedWords, pauseBody   the pause orders control (POS and Back Office).

import { isDeliveryAppSource } from '../../supabase/functions/_shared/deliveryApp.js';

/** Queue statuses that still mean "new, nobody has decided". */
export const NEW_STATUSES = Object.freeze(['received', 'new', 'placed', '']);

/** True when the platform accepted the order on its own tablet before it reached us. */
export function isPlatformAccepted(order) {
  if (!order || !isDeliveryAppSource(order.source)) return false;
  return order.customer?.platformAccepted === true || order.platformAccepted === true;
}

/**
 * A delivery app order still waiting for Accept or Reject on the POS: a delivery app source, not
 * accepted on the platform's tablet, and its status still new (or not known yet).
 */
export function needsDeliveryDecision(order) {
  if (!order || !isDeliveryAppSource(order.source)) return false;
  if (isPlatformAccepted(order)) return false;
  const s = order.status == null ? '' : String(order.status);
  return NEW_STATUSES.includes(s);
}

/** "Accepted on the Deliveroo tablet" for an order accepted on the platform, else null. */
export function platformAcceptedText(order) {
  if (!isPlatformAccepted(order)) return null;
  const name = String(order.customer?.channel || order.channel || '').trim();
  return name ? `Accepted on the ${name} tablet` : 'Accepted on the delivery app tablet';
}

const posInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The prep minutes an Accept sends to UrbanPiper: the order's own estimate (customer.prepTime
 * .estimated), else the venue's default prep minutes, plus the delay pill. Null when neither is
 * known (the server then uses the venue's saved default plus delay_minutes).
 */
export function acceptPrepMinutes(order, delayMinutes, defaultPrep) {
  const base = posInt(order?.customer?.prepTime?.estimated) ?? posInt(defaultPrep);
  if (base == null) return null;
  return base + (posInt(delayMinutes) || 0);
}

/** The server's plain "cannot send this" sentence, or null. */
export function blockedSentence(result) {
  const s = result && typeof result.blocked === 'string' ? result.blocked.trim() : '';
  return s || null;
}

// ── Pause orders ────────────────────────────────────────────────────────────

/** minutes null = until staff turn it back on. */
export const PAUSE_CHOICES = Object.freeze([
  Object.freeze({ id: '15', label: '15 min', minutes: 15 }),
  Object.freeze({ id: '30', label: '30 min', minutes: 30 }),
  Object.freeze({ id: '60', label: '1 hour', minutes: 60 }),
  Object.freeze({ id: 'off', label: 'Until I turn it back on', minutes: null }),
]);

/** Body for urbanpiper-store-toggle pause. No platforms = every delivery app. */
export function pauseBody(minutes, platforms) {
  const body = { action: 'pause' };
  const m = posInt(minutes);
  if (m) body.minutes = m;
  const list = Array.isArray(platforms) ? platforms.map((p) => String(p || '').toLowerCase()).filter(Boolean) : [];
  if (list.length) body.platforms = list;
  return body;
}

/** Body for urbanpiper-store-toggle resume. */
export function resumeBody(platforms) {
  const list = Array.isArray(platforms) ? platforms.map((p) => String(p || '').toLowerCase()).filter(Boolean) : [];
  return list.length ? { action: 'resume', platforms: list } : { action: 'resume' };
}

/** A pause that has already run out is no pause. paused: { until, platforms } | null. */
export function activePause(paused, nowMs) {
  if (!paused || typeof paused !== 'object') return null;
  if (paused.until) {
    const t = new Date(paused.until).getTime();
    if (Number.isFinite(t) && Number.isFinite(nowMs) && t <= nowMs) return null;
  }
  return paused;
}

const joinNames = (names) => (names.length <= 1 ? (names[0] || '')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * "Orders are paused on Deliveroo and Uber Eats until 14:30." or "... until you turn them back
 * on." nameOf turns a platform code into its name; timeOf formats the until time.
 */
export function pausedWords(paused, { nowMs, nameOf = (c) => c, timeOf = (t) => String(t) } = {}) {
  const p = activePause(paused, nowMs);
  if (!p) return null;
  const names = (Array.isArray(p.platforms) ? p.platforms : []).map((c) => nameOf(c)).filter(Boolean);
  const where = names.length ? `on ${joinNames(names)}` : 'on every delivery app';
  const until = p.until ? `until ${timeOf(p.until)}` : 'until you turn them back on';
  return `Orders are paused ${where} ${until}.`;
}

// ── Round 2 (review fixes, 17 Dec) ──────────────────────────────────────────

import { UP_CANCEL_REASONS } from '../../supabase/functions/_shared/urbanpiper-map.ts';
import { deliveryProvider } from '../../supabase/functions/_shared/deliveryApp.js';

/** An order that came through UrbanPiper (not HubRise: HubRise behaves exactly as before). */
export function isUrbanpiperOrder(order) {
  return !!order && isDeliveryAppSource(order.source) && deliveryProvider(order) === 'urbanpiper';
}

/** The reasons staff pick from on Reject / Cancel: [{ code, label }], the server's own list. */
export function cancelReasons() {
  return UP_CANCEL_REASONS;
}

/** Our own driver takes it (customer.deliveryType 'self'). */
export function isSelfDelivery(order) {
  return isUrbanpiperOrder(order) && String(order.customer?.deliveryType || '').toLowerCase() === 'self';
}

/** The action a "collected" step sends: 'delivered' for our own driver (Dispatched then Completed). */
export function collectedAction(order) {
  return isSelfDelivery(order) ? 'delivered' : 'collected';
}

// UrbanPiper's rider states (docs: Rider Status Update, current_state) in staff words. Matched on
// letters only, so 'At store', 'at-store' and 'AT_STORE' are one.
const RIDER_WORDS = {
  unassigned: 'no rider yet',
  assigned: 'on the way to us',
  reassigned: 'a new rider is on the way to us',
  additionalriderassigned: 'a second rider is on the way to us',
  atstore: 'here',
  arrived: 'here',
  outfordelivery: 'on the way to the customer',
  pickedup: 'on the way to the customer',
  delivered: 'delivered',
  orderreturnstart: 'bringing the order back',
  orderreturnfailed: 'could not bring the order back',
  orderreturncompleted: 'brought the order back',
};
const riderKey = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
const UP_STATE_WORDS = {
  Placed: 'new', Acknowledged: 'accepted', Confirmed: 'accepted', 'Food Ready': 'ready',
  Dispatched: 'out for delivery', Completed: 'done', Cancelled: 'cancelled',
};
const words = (v) => String(v || '').replace(/[_-]+/g, ' ').trim().toLowerCase();

/** "4821" from "UP-123456" style refs or a plain ref (the last 4 or 5 characters staff read). */
const shortNo = (ref) => {
  const s = String(ref || '').trim();
  if (!s) return '';
  const tail = s.replace(/^UP-/i, '');
  return tail.length > 6 ? tail.slice(-6) : tail;
};

/**
 * The extra lines an UrbanPiper order's card shows, in order: [{ key, text, tone }].
 * tone: info | quiet (grey) | warn. timeOf formats an ISO time for the venue.
 * forKitchen leaves out what only the counter needs (the platform state).
 */
export function deliveryInfoLines(order, { timeOf = (t) => String(t), forKitchen = false } = {}) {
  if (!isUrbanpiperOrder(order)) return [];
  const c = order.customer || {};
  const app = String(c.channel || '').trim() || 'The delivery app';
  const out = [];
  if (c.replacedBy) out.push({ key: 'replacedBy', text: `Replaced by order ${shortNo(c.replacedBy)}`, tone: 'quiet' });
  else if (c.modified === true) out.push({ key: 'replacedBy', text: 'This order was changed on the app', tone: 'quiet' });
  const replaces = c.replaces || c.modifiedFrom;   // the server writes both names for the same order
  if (replaces) out.push({ key: 'replaces', text: `Replaces order ${shortNo(replaces)}`, tone: 'warn' });
  if (c.scheduledFor) out.push({ key: 'scheduled', text: `For ${timeOf(c.scheduledFor)}`, tone: 'warn' });
  const dt = String(c.deliveryType || '').toLowerCase();
  if (dt === 'platform' || dt === 'partner') out.push({ key: 'deliveryType', text: `${app} rider picks it up`, tone: 'info' });
  else if (dt === 'self') out.push({ key: 'deliveryType', text: 'Our own driver delivers', tone: 'info' });
  else if (dt === 'pickup') out.push({ key: 'deliveryType', text: 'Customer picks it up', tone: 'info' });
  const r = c.rider && typeof c.rider === 'object' ? c.rider : null;
  if (r && (r.name || r.phone || r.state)) {
    const st = RIDER_WORDS[riderKey(r.state)] || words(r.state);
    out.push({ key: 'rider', text: `Rider: ${[r.name, r.phone, st].filter(Boolean).join(', ')}`, tone: 'info' });
  }
  const code = c.accessCode || c.phoneAccessCode;
  if (code) out.push({ key: 'accessCode', text: `Access code ${code}`, tone: 'info' });
  if (c.cutlery === true) out.push({ key: 'cutlery', text: 'Cutlery wanted', tone: 'info' });
  if (c.cutlery === false) out.push({ key: 'cutlery', text: 'No cutlery', tone: 'info' });
  // "new" on a card that is already accepted here (a tablet order arrives Placed) says nothing useful.
  const staleNew = c.upState === 'Placed' && !NEW_STATUSES.includes(order.status == null ? '' : String(order.status));
  if (!forKitchen && c.upState && !c.replacedBy && c.modified !== true && !staleNew) {
    out.push({ key: 'upState', text: `${app}: ${UP_STATE_WORDS[c.upState] || words(c.upState)}`, tone: 'quiet' });
  }
  return out;
}

/** The same lines for the kitchen ticket and screen, as one note (null when none). */
export function deliveryKitchenNote(order, opts = {}) {
  const lines = deliveryInfoLines(order, { ...opts, forKitchen: true }).filter((l) => l.key !== 'replacedBy');
  return lines.length ? lines.map((l) => l.text).join('\n') : null;
}

/**
 * The accept countdown, a guide only: the server uses a safe default (8 minutes) for platforms whose
 * docs give no limit, so the words never promise a deadline.
 * -> { left (seconds, 0 at most), text, tone } or null with no acceptBy.
 * "Accept within about 5 min"; amber under 2 minutes; then "Accept now: the delivery app may cancel it".
 */
export function acceptCountdown(acceptBy, nowMs) {
  const t = acceptBy ? new Date(acceptBy).getTime() : NaN;
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  const left = Math.floor((t - nowMs) / 1000);
  if (left <= 0) return { left: 0, text: 'Accept now: the delivery app may cancel it', tone: 'bad' };
  return { left, text: `Accept within about ${Math.max(1, Math.ceil(left / 60))} min`, tone: left < 120 ? 'warn' : 'info' };
}

/** A status push UrbanPiper refused for good ({ final: true }): the sentence to show staff, or null. */
export function finalFailureSentence(answer) {
  if (!answer || answer.final !== true) return null;
  const s = String(answer.error || answer.message || '').trim();
  return s || 'The delivery app refused the change. Check the order on its tablet.';
}

/**
 * When a scheduled order goes to the kitchen: scheduledFor minus prep minutes (the order's own
 * estimate, else the venue default, else 15). null for an order that is not scheduled.
 */
/** One default prep time everywhere (15 minutes), until the server's constant name is known. */
export const DEFAULT_PREP_MINUTES = 15;
export const SCHEDULED_PREP_FALLBACK = DEFAULT_PREP_MINUTES;
export function scheduledFireAt(order, defaultPrep) {
  const t = order?.customer?.scheduledFor ? new Date(order.customer.scheduledFor).getTime() : NaN;
  if (!Number.isFinite(t)) return null;
  const prep = posInt(order?.customer?.prepTime?.estimated) ?? posInt(defaultPrep) ?? SCHEDULED_PREP_FALLBACK;
  return t - prep * 60_000;
}

// ── realtime rules (master POS) ──────────────────────────────────────────────

/** A paid UrbanPiper order that arrived already accepted (platform tablet or ServOS auto accept). */
export const BOOKABLE_STATUSES = Object.freeze(['prep', 'ready', 'collected']);
export function bookOnArrival(row) {
  if (!isUrbanpiperOrder(row)) return false;
  if (!BOOKABLE_STATUSES.includes(row.status)) return false;   // never a cancelled (replayed) row
  const c = row.customer || {};
  if (c.paid !== true || c.replacedBy || isEdited(row)) return false;
  return isPlatformAccepted(row) || c.autoAccepted === true;
}

/** The server moved an UrbanPiper row from new to prep (accepted later on the platform) and nobody has routed it. */
export function routeOnServerAccept(payload) {
  if (!payload || payload.eventType !== 'UPDATE') return false;
  const n = payload.new || {}, o = payload.old || {};
  if (!isUrbanpiperOrder(n)) return false;
  return n.status === 'prep' && o.status !== 'prep' && NEW_STATUSES.includes(o.status == null ? '' : String(o.status)) && !n.kitchen_routed_at;
}

/** The server moved a paid UrbanPiper row to collected (platform Completed): book it if not booked (idempotent). */
export function bookOnServerCollected(payload) {
  if (!payload || payload.eventType !== 'UPDATE') return false;
  const n = payload.new || {}, o = payload.old || {};
  return isUrbanpiperOrder(n) && n.status === 'collected' && o.status !== 'collected' && n.customer?.paid === true;
}

/** A cancel that is really an edit (customer.replacedBy): no red alert, no chime. */
export function isReplacedCancel(payload) {
  const n = payload?.new;
  return !!n && n.status === 'cancelled' && isUrbanpiperOrder(n) && isEdited(n);
}

// ── device_status alerts (POS banner) ────────────────────────────────────────

export const ALERT_SNOOZE_MS = 30 * 60_000;
export const alertKey = (a) => `${a?.kind || ''}|${String(a?.message || '').trim()}`;

/** The alerts to show now: every one not dismissed in the last 30 minutes. dismissed: { key: ms }. */
export function alertsToShow(alerts, dismissed, nowMs) {
  const d = dismissed && typeof dismissed === 'object' ? dismissed : {};
  return (Array.isArray(alerts) ? alerts : [])
    .filter((a) => a && String(a.message || '').trim())
    .filter((a) => { const at = Number(d[alertKey(a)]); return !(Number.isFinite(at) && nowMs - at < ALERT_SNOOZE_MS); });
}

// ── Round 3 ──────────────────────────────────────────────────────────────────

/**
 * An order cancelled because it was changed on the app: customer.replacedBy (the new order is
 * known), or customer.modified === true (is_modified with no modified_to: the new order is not
 * known yet). Never a red alert or a chime.
 */
export function isEdited(order) {
  const c = order?.customer || {};
  return !!c.replacedBy || c.modified === true;
}

/** Route a delivery app order on arrival (the INSERT): at prep, or accepted on the tablet while still new. Never one already ready, collected or cancelled. */
export function routeOnArrival(row) {
  if (!row || !isDeliveryAppSource(row.source)) return false;
  if (row.status === 'prep') return true;
  return isPlatformAccepted(row) && NEW_STATUSES.includes(row.status == null ? '' : String(row.status));
}

/**
 * A scheduled UrbanPiper order's dispatch receipt prints when the order goes to the kitchen (the
 * store's route, at its kitchen time, once: the route's claim), never on arrival or on Accept.
 */
export function receiptAtKitchenTime(order) {
  return isUrbanpiperOrder(order) && !!order.customer?.scheduledFor;
}

/** The catch up book: a paid UrbanPiper row at prep, ready or collected, from the last 24 hours. */
export const CATCH_UP_BOOK_HOURS = 24;
export function bookOnCatchUp(row, nowMs) {
  if (!bookableRow(row)) return false;
  const t = row.created_at ? new Date(row.created_at).getTime() : NaN;
  return Number.isFinite(t) && Number.isFinite(nowMs) && nowMs - t <= CATCH_UP_BOOK_HOURS * 3_600_000;
}
function bookableRow(row) {
  if (!isUrbanpiperOrder(row) || !BOOKABLE_STATUSES.includes(row.status)) return false;
  const c = row.customer || {};
  return c.paid === true && !isEdited(row);
}

/** The training POS answer for a delivery app order (reject, void): nothing changes. */
export const TRAINING_DELIVERY_WORDS = 'Training mode: use a live POS for real delivery orders.';

/** The grey line on an edited order's old card when the new order is not known yet. */
export const CHANGED_ON_APP_WORDS = 'This order was changed on the app';

// ── Round 4 ──────────────────────────────────────────────────────────────────

const lineTotal = (it) => (Number(it?.qty) || 1) * ((Number(it?.price) || 0) + (Array.isArray(it?.mods) ? it.mods : []).reduce((t, m) => t + (Number(m?.price) || 0) * (Number(m?.qty) || 1), 0));

/**
 * The order a dispatch receipt prints from. The route order (queueRowToRouteOrder) carries no
 * total, so the queue copy of the same order wins when there is one; else the total is the lines
 * with their paid options (what the delivery app charged for the food).
 */
export function receiptOrder(order, queueOrder) {
  const base = queueOrder && order && queueOrder.ref === order.ref ? { ...order, ...queueOrder } : { ...(order || {}) };
  if (!(Number(base.total) > 0)) base.total = Math.round((base.items || []).reduce((t, it) => t + lineTotal(it), 0) * 100) / 100;
  return base;
}

/** After a cancel answer: void here unless the app refused it. "Already finished" (already) goes on. */
export function voidMayGoOn(answer) {
  return !blockedSentence(answer) || !!answer?.already;
}
