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
