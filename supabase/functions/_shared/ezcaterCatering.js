// supabase/functions/_shared/ezcaterCatering.js
//
// AN EZCATER ORDER IS FILED AS A SERVOS CATERING ORDER (Peter, 18 Sep 2026, "the simpler version").
//
// Pure functions only: no I/O, no Deno, no Supabase, no clock reads (the caller passes now).
// Imported by the ezCater webhook, the catering-release cron, order-notify, review-request and the
// courier dispatcher, and by the app through src/lib/ezcaterCatering.js. Tested from
// src/lib/ezcaterCatering.test.js under plain node.
//
// THE RULE. The webhook writes order_queue in EXACTLY the shape CateringCheckout.jsx writes for one
// of our own catering orders: source 'catering', status 'received', event_date and collection_time
// on the VENUE clock, sent_at = the kitchen fire time from cateringRules.js with the venue's own
// catering prep time, kitchen_routed_at null, paid true. So every catering path (the Back Office
// advance list, the till release, the catering-release cron, QueueSync's future catering test, the
// Orders Hub, capacity) handles it with no change of its own.
//
// It is marked as ezCater ONLY in the customer jsonb: customer.channel = 'ezcater', plus the ezCater
// order id and number. The few places that must treat it differently key on isEzcaterOrder:
//   * order-notify sends nothing (ezCater owns that customer)
//   * no ServOS courier is ever booked (the caterer or ezCater delivers)
//   * review-request never texts its customer
//   * money: ezCater collected it, so it never reads as unpaid and is never refunded through us
//   * an order ezCater has not accepted yet is HELD (never released to the kitchen)
//
// Deliberately NOT in v1 (see DECISIONS.md): scheduled re-asks of ezCater, a re-check of the order
// just before it fires, and detection of a "cancelled for replacement" order.

import { cateringFireMs, venueWallClock, wallTimeToInstantMs, DEFAULT_VENUE_TZ } from './cateringRules.js';
import { isDeliveryAppSource, deliveryAppName } from './deliveryApp.js';

export const EZ_CHANNEL = 'ezcater';

/**
 * The prep time an ezCater order is timed by when the venue has NO catering prep time set. A
 * ServOS catering order cannot be taken at such a venue, but an ezCater order arrives anyway, and
 * reading the gap as 0 would start the kitchen at the moment the food must be handed over.
 * Flagged on the order (customer.prep_fallback) so staff can see it.
 */
export const EZ_PREP_FALLBACK_MINUTES = 60;

/** Lifecycle values that mean the caterer is committed to cooking it. */
export const EZ_COMMITTED = new Set([
  'accepted', 'relish_finalized', 'ready', 'ready_for_pickup', 'completed', 'fulfilled', 'delivered',
]);

/**
 * The ONLY lifecycle values that end an order. 'rejected' is NOT one: ezCater's documented flows
 * send a cancelled after a rejected NEW order, and a rejected MODIFICATION of an accepted order
 * sends no cancelled at all ("ezCater is working behind the scenes to save the order").
 */
export const EZ_DEAD = new Set(['cancelled', 'canceled', 'cancelled_for_replacement']);

export const FLAG_CHANGED_AFTER_FIRE = 'Changed on ezCater after it went to the kitchen: see ezCater';
export const FLAG_CANCELLED_AFTER_FIRE = 'Cancelled on ezCater after it went to the kitchen: stop this order';
export const AWAITING_LABEL = 'Awaiting ezCater acceptance';

const norm = (v) => String(v ?? '').trim().toLowerCase();

// ── Who is ezCater ───────────────────────────────────────────────────────────

/**
 * True for an order (order_queue row, till queue order or closed check) that came from ezCater.
 * Keyed on customer.channel, compared without case, so the one test row written before this
 * change (source 'ezcater', customer.channel 'ezCater') is covered too.
 */
export function isEzcaterOrder(order) {
  if (!order || typeof order !== 'object') return false;
  if (norm(order.source) === EZ_CHANNEL) return true;
  const c = order.customer;
  return !!(c && typeof c === 'object' && norm(c.channel) === EZ_CHANNEL);
}

/** May ServOS send its own confirmation or ready message to this order's customer? */
export function mayMessageCustomer(order) {
  return !isEzcaterOrder(order);
}

/** May ServOS book its own courier (Stuart / Uber Direct) for this order? Never for ezCater. */
export function mayBookOurCourier(order) {
  return !isEzcaterOrder(order);
}

/** May we take or refund money for this order through our own processors? Never for ezCater. */
export function mayTakeOrRefundMoney(order) {
  return !isEzcaterOrder(order);
}

/** ezCater collected the money, so an ezCater order is always paid, whatever flag a copy lost. */
export function isPrepaidByChannel(order) {
  return isEzcaterOrder(order);
}

// ── Labels staff see ─────────────────────────────────────────────────────────

/** 'ezCater' for an ezCater order, 'Catering' for one of ours, null for anything else. */
export function cateringChannelLabel(order) {
  if (isEzcaterOrder(order)) return 'ezCater';
  return norm(order?.source) === 'catering' ? 'Catering' : null;
}

/** The ezCater order number (what the caterer sees on ezCater), or null. */
export function ezcaterOrderNumber(order) {
  const n = order?.customer?.ezcater_order_number;
  const s = n == null ? '' : String(n).trim();
  return s || null;
}

/** The number staff call out: the ezCater order number when there is one, else our ref. */
export function cateringOrderNumber(order) {
  return (isEzcaterOrder(order) && ezcaterOrderNumber(order)) || order?.ref || null;
}

/** 'ezCater HKX77V' for an ezCater order, else null. */
export function ezcaterBadge(order) {
  if (!isEzcaterOrder(order)) return null;
  const n = ezcaterOrderNumber(order);
  return n ? `ezCater ${n}` : 'ezCater';
}

/** The plain flag staff must see on an ezCater order (changed or cancelled after firing), or null. */
export function ezcaterFlagText(order) {
  const f = order?.customer?.ezcater_flag;
  if (!f) return null;
  if (typeof f === 'string') return f;
  return typeof f.text === 'string' && f.text.trim() ? f.text : null;
}

// ── The hold ─────────────────────────────────────────────────────────────────

/** True while ezCater has not accepted this order: it must not be released to the kitchen. */
export function isAwaitingEzcaterAcceptance(order) {
  const c = order?.customer;
  return !!(c && typeof c === 'object' && c.ezcater_awaiting_acceptance === true);
}

/**
 * The PostgREST .or() filter the catering releases (the till's releaseDueCateringOrders and the
 * catering-release cron) add so a held ezCater order is never read for release. Every other row
 * has no such key (null) and passes.
 */
export const RELEASABLE_OR_FILTER =
  'customer->>ezcater_awaiting_acceptance.is.null,customer->>ezcater_awaiting_acceptance.neq.true';

/** Statuses a catering release never fires: finished, or cancelled before the kitchen had it. */
export const NOT_RELEASABLE_STATUSES_PG = '(collected,cancelled)';

/** The in memory mirror of the release filters, for tests and for anything holding a row. */
export function cateringMayRelease(row) {
  if (!row) return false;
  const st = norm(row.status);
  if (st === 'collected' || st === 'cancelled') return false;
  if (row.kitchen_routed_at) return false;
  return !isAwaitingEzcaterAcceptance(row);
}

/** The status word on the Back Office advance list. Ours read exactly as before. */
export function advanceStatusLabel(o) {
  if (!o) return 'Scheduled';
  const flag = ezcaterFlagText(o);
  if (o.status === 'cancelled') return flag ? 'Cancelled after kitchen' : 'Cancelled';
  if (flag) return 'Changed after kitchen';
  if (o.status === 'prep' || o.kitchen_routed_at) return 'In kitchen';
  if (o.status === 'done') return 'Completed';
  if (isAwaitingEzcaterAcceptance(o)) return AWAITING_LABEL;
  return 'Scheduled';
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/**
 * What an ezCater lifecycle value means here:
 *   { dead }       cancelled: the order is over (the only terminal answer)
 *   { awaiting }   not accepted yet (submitted, draft, a rejected NEW order, anything unknown): held
 *   { committed }  accepted (or later): fires at its catering fire time
 * A 'rejected' for an order accepted before is a rejected MODIFICATION: the accepted order stands.
 */
export function ezLifecycleState(raw, { priorAccepted = 0, prevLifecycle = null } = {}) {
  const life = norm(raw);
  if (EZ_DEAD.has(life)) return { lifecycle: life, dead: true, awaiting: false, committed: false, modificationRejected: false };
  if (life === 'rejected' && (Number(priorAccepted) >= 1 || EZ_COMMITTED.has(norm(prevLifecycle)))) {
    return { lifecycle: 'accepted', dead: false, awaiting: false, committed: true, modificationRejected: true };
  }
  const committed = EZ_COMMITTED.has(life);
  return { lifecycle: life || null, dead: false, awaiting: !committed, committed, modificationRejected: false };
}

// ── Timing and the row ───────────────────────────────────────────────────────

/**
 * The prep time an ezCater order is timed by: the venue's catering prep time (the same field
 * CateringCheckout reads) when it is set, else EZ_PREP_FALLBACK_MINUTES, flagged.
 */
export function ezcaterPrep(settings) {
  const raw = settings?.prep_time_minutes;
  if (raw == null || raw === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0) {
    return { prepMinutes: EZ_PREP_FALLBACK_MINUTES, prepFallback: true };
  }
  return { prepMinutes: Math.max(0, Number(raw) || 0), prepFallback: false };
}

const ms = (v) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? t : NaN; };

/**
 * When the food is needed and when the kitchen starts, on the VENUE clock.
 *   event     ezCater's event.timestamp (when the customer expects the food): event_date and
 *             collection_time, the same two fields a ServOS catering order carries
 *   ready     catererHandoffFoodTime when ezCater sent one (on a delivery the food leaves before
 *             the event time), else the event time
 *   sent_at   cateringFireMs(ready, prep): the SAME rule as our checkout
 * mapped is the row orderToQueueRow built (fire_at = event.timestamp, customer.handoffAt).
 */
export function ezcaterCateringTiming(mapped, { venueTz, prepMinutes, nowMs }) {
  const tz = (typeof venueTz === 'string' && venueTz.trim()) ? venueTz.trim() : DEFAULT_VENUE_TZ;
  let eventMs = ms(mapped?.fire_at);
  // No parseable instant: read the mapper's own date and time on the venue clock instead.
  if (!Number.isFinite(eventMs) && mapped?.event_date) {
    eventMs = wallTimeToInstantMs(mapped.event_date, mapped.collection_time || '12:00', tz);
  }
  const handoffMs = ms(mapped?.customer?.handoffAt);
  const readyMs = Number.isFinite(handoffMs) ? handoffMs : eventMs;
  const fireMs = cateringFireMs(readyMs, prepMinutes);
  const ev = Number.isFinite(eventMs) ? venueWallClock(eventMs, tz) : null;
  const rd = Number.isFinite(readyMs) ? venueWallClock(readyMs, tz) : null;
  return {
    event_date: ev ? ev.date : (mapped?.event_date || null),
    collection_time: ev ? ev.time : (mapped?.collection_time || null),
    ready_time: rd ? rd.time : null,
    // CateringCheckout falls back to now when there is no event time. So does this.
    sent_at: new Date(Number.isFinite(fireMs) ? fireMs : nowMs).toISOString(),
    venueTz: tz,
  };
}

/** Catering line shape: every line carries the three fields CateringCheckout's lines do. */
function asCateringLine(l) {
  return { cat: null, cats: null, ...l, status: 'received', fired: false, course: 1 };
}

/**
 * The order_queue row for an ezCater order, in the ServOS catering shape. mapped is the row from
 * orderToQueueRow (after item matching). lifecycle is the raw ezCater lifecycle value.
 */
export function ezcaterCateringRow(mapped, {
  venueTz, prepMinutes, prepFallback = false, nowMs, priorAccepted = 0, prevLifecycle = null, lifecycle,
}) {
  const t = ezcaterCateringTiming(mapped, { venueTz, prepMinutes, nowMs });
  const state = ezLifecycleState(lifecycle ?? mapped?.customer?.ezcater_lifecycle, { priorAccepted, prevLifecycle });
  const type = mapped?.type === 'delivery' ? 'delivery' : 'collection';
  const c = mapped?.customer || {};
  const customer = {
    ...c,
    channel: EZ_CHANNEL,
    fulfilment: type,
    // Our order type words, so the kitchen ticket prints its customer block as it does for our
    // catering. ezCater's own word (DELIVERY, TAKEOUT, THIRD_PARTY_DELIVERY) is kept beside it.
    serviceType: type,
    ezcater_service_type: c.serviceType || null,
    event_date: t.event_date,
    event_time: t.collection_time,
    ready_time: t.ready_time,
    venueTimeZone: t.venueTz,
    prep_minutes: prepMinutes,
    prep_fallback: !!prepFallback,
    ezcater_lifecycle: state.lifecycle,
    ezcater_awaiting_acceptance: state.awaiting,
    ...(state.modificationRejected ? { ezcater_modification_rejected: true } : {}),
    paid: true,
    due: 0,
  };
  return {
    ref: mapped.ref,
    location_id: mapped.location_id,
    type,
    status: 'received',
    source: 'catering',
    event_date: t.event_date,
    collection_time: t.collection_time,
    is_asap: false,
    paid: true,
    items: (Array.isArray(mapped.items) ? mapped.items : []).map(asCateringLine),
    customer,
    total: mapped.total,
    sent_at: t.sent_at,
    kitchen_routed_at: null,
    payment_method: 'ezcater',
  };
}

/** What makes two versions of an order different for the kitchen. Links (itemId) are not. */
export function kitchenFingerprint(row) {
  const items = (Array.isArray(row?.items) ? row.items : []).map((l) => [
    String(l?.name || ''), Number(l?.qty) || 1, Number(l?.lineSubunits ?? Math.round((Number(l?.price) || 0) * 100)) || 0,
    (Array.isArray(l?.mods) ? l.mods : []).map((m) => `${m?.label || m?.name || ''}x${Number(m?.qty) || 1}`).join('|'),
    String(l?.notes || ''), String(l?.kitchenNote || ''),
  ]);
  return JSON.stringify([row?.type || null, Number(row?.total) || 0, row?.event_date || null, row?.collection_time || null, items]);
}

// ── The write plan ───────────────────────────────────────────────────────────

/**
 * What the webhook does with one notification, given the row it built and the row already there.
 *   next      the ezcaterCateringRow for this notification (never null)
 *   existing  the order_queue row now (ref, source, status, kitchen_routed_at, customer, items,
 *             total, type, event_date, collection_time), or null
 *   linkKnown true when ezcater_order_links already has this order (read BEFORE this run
 *             writes its own link): with no queue row that means it was finished, so nothing
 *             is written
 *   queueWrittenBefore  true when an earlier attempt at THIS notification wrote the queue row
 *             but not the link (EZ_QUEUE_WRITTEN_MARKER on the event row)
 *   linkLifecycle  the lifecycle on the link as read before this run (ez_lifecycle), or null
 * Returns one of:
 *   { kind: 'skip', reason }
 *   { kind: 'skip', reason, flag }           nothing to write, but the staff alert is still owed
 *                                            (a retried cancel after firing, see below)
 *   { kind: 'insert', row }                  first sight of a live order
 *   { kind: 'unfired', patch }               before firing: items, times, totals in place, or a cancel
 *   { kind: 'fired', patch, flag }           after firing: the row is left alone, staff get a flag
 * 'unfired' writes are made only while kitchen_routed_at is still null; when that loses a race
 * the webhook re-reads the row and asks again, and gets 'fired'.
 */
export function ezcaterWritePlan({ next, existing, nowIso, linkKnown = false, queueWrittenBefore = false, linkLifecycle = null }) {
  const state = ezLifecycleState(next?.customer?.ezcater_lifecycle);
  const dead = EZ_DEAD.has(norm(next?.customer?.ezcater_lifecycle));

  if (!existing) {
    if (dead) return { kind: 'skip', reason: 'cancelled before we ever had it' };
    // NEVER BRING A FINISHED ORDER BACK. ezcater_order_links is written only AFTER a
    // notification has been handled, so a link with no queue row means we had this order and it
    // has since left the queue (staff collected or removed it). A later notification (a status
    // step, a repeat) must not write it again: that would put a fresh row in the queue with a
    // fire time in the past and the catering release would send the kitchen a second ticket.
    // The first notification of a new order has no link yet (its link is written after this
    // plan runs), so it still inserts.
    if (linkKnown) return { kind: 'skip', reason: 'already handled and no longer in the queue (finished), not brought back' };
    return { kind: 'insert', row: next };
  }
  // The live test order written before this change (source 'ezcater') stays exactly as it is.
  if (norm(existing.source) !== 'catering') return { kind: 'skip', reason: 'row written before ezCater orders were catering orders, left as it is' };
  // Cancelled is terminal. Nothing revives it.
  if (norm(existing.status) === 'cancelled') {
    // THE RETRIED CANCEL AFTER FIRING. The first attempt wrote the cancel and the flag, then the
    // link write failed, so it returned before the staff alert (the bell). On the retry the row
    // is already cancelled, so without this the bell would never ring. It is owed only when this
    // SAME notification wrote the queue row (the marker), the row carries the cancelled after
    // firing flag, this notification is the cancel, and the link does not already say cancelled
    // (a link that does means an earlier cancel finished, and its bell already rang).
    const f = existing.customer && typeof existing.customer === 'object' ? existing.customer.ezcater_flag : null;
    if (queueWrittenBefore && dead && f && f.kind === 'cancelled_after_fire' && !EZ_DEAD.has(norm(linkLifecycle))) {
      return { kind: 'skip', reason: 'already cancelled, the staff alert from the earlier attempt is raised now', flag: f };
    }
    return { kind: 'skip', reason: 'already cancelled' };
  }
  // Collected is finished too: the food has gone. A later cancel or change on ezCater writes
  // nothing and raises no alert (the webhook logs the reason), so a handed over order is never
  // turned into a "cancelled after the kitchen" alarm or a "changed" flag.
  if (norm(existing.status) === 'collected') return { kind: 'skip', reason: 'already collected (finished), a later cancel or change is not applied' };

  const fired = !!existing.kitchen_routed_at;
  const prevCustomer = existing.customer && typeof existing.customer === 'object' ? existing.customer : {};

  if (dead) {
    if (!fired) {
      return { kind: 'unfired', patch: { status: 'cancelled', customer: { ...prevCustomer, ezcater_lifecycle: state.lifecycle, ezcater_awaiting_acceptance: false } } };
    }
    const flag = { kind: 'cancelled_after_fire', text: FLAG_CANCELLED_AFTER_FIRE, at: nowIso };
    return { kind: 'fired', flag, patch: { status: 'cancelled', customer: { ...prevCustomer, ezcater_lifecycle: state.lifecycle, ezcater_flag: flag } } };
  }

  if (!fired) {
    // Before the kitchen has it: the order is simply replaced in place, fire time recomputed.
    // status is never touched here (staff progress stands); kitchen_routed_at is never written.
    const patch = { ...next };
    for (const k of ['ref', 'location_id', 'status', 'kitchen_routed_at']) delete patch[k];
    // The held past its fire time alert is once per order: its stamp survives the replace.
    if (prevCustomer.ezcater_hold_alerted_at) {
      patch.customer = { ...patch.customer, ezcater_hold_alerted_at: prevCustomer.ezcater_hold_alerted_at };
    }
    return { kind: 'unfired', patch };
  }

  // After the kitchen has it: the order itself is left alone.
  if (kitchenFingerprint(next) !== kitchenFingerprint(existing)) {
    const flag = { kind: 'changed_after_fire', text: FLAG_CHANGED_AFTER_FIRE, at: nowIso };
    return { kind: 'fired', flag, patch: { customer: { ...prevCustomer, ezcater_lifecycle: next.customer.ezcater_lifecycle, ezcater_flag: flag } } };
  }
  if (norm(prevCustomer.ezcater_lifecycle) !== norm(next.customer.ezcater_lifecycle)) {
    return { kind: 'fired', flag: null, patch: { customer: { ...prevCustomer, ezcater_lifecycle: next.customer.ezcater_lifecycle, ezcater_awaiting_acceptance: false } } };
  }
  return { kind: 'skip', reason: 'already in the kitchen, nothing changed' };
}

// ── The link and the retry marker ────────────────────────────────────────────

/**
 * The prior ezcater_order_links state for an order, from the rows a read returned (an array, a
 * single row or null). ANY row means the order is known. Should more than one ever come back
 * (the unique index on ez_order_id missing on some database), the highest accepted_count, the
 * latest event_at and that latest row's lifecycle are used, so the monotonic guard and the
 * modification count never go backwards. Returns null when there is no row.
 */
export function ezcaterPriorLink(rows) {
  const list = (Array.isArray(rows) ? rows : (rows ? [rows] : [])).filter((r) => r && typeof r === 'object');
  if (!list.length) return null;
  let accepted = 0;
  let latest = null;
  for (const r of list) {
    accepted = Math.max(accepted, Number(r.accepted_count) || 0);
    const t = ms(r.event_at);
    if (Number.isFinite(t) && (!latest || t > ms(latest.event_at))) latest = r;
  }
  const pick = latest || list[0];
  return { accepted_count: accepted, event_at: pick.event_at ?? null, ez_lifecycle: pick.ez_lifecycle ?? null };
}

/**
 * Written into ezcater_events.error when the order_queue write succeeded but the link write did
 * not. The notification is retried, and on that retry this marker says "we already filed this
 * order", so if staff finished and removed the row in between it is NOT inserted a second time.
 * It is kept on every later error message for the same notification until it is processed.
 */
export const EZ_QUEUE_WRITTEN_MARKER = 'QUEUE ROW WRITTEN, link write pending';

/** True when a prior attempt at this notification wrote the queue row (see the marker). */
export function ezcaterQueueWrittenBefore(priorEvent) {
  return String(priorEvent?.error ?? '').includes(EZ_QUEUE_WRITTEN_MARKER);
}

/** The error text for an event row, keeping the marker when an earlier attempt set it. */
export function ezcaterEventError(msg, queueWrittenBefore = false) {
  const m = String(msg ?? '');
  const out = queueWrittenBefore && !m.includes(EZ_QUEUE_WRITTEN_MARKER) ? `${EZ_QUEUE_WRITTEN_MARKER}; ${m}` : m;
  return out.slice(0, 2000);
}

// ── Alerts staff must see ────────────────────────────────────────────────────

/**
 * The cancel alert (the red popup and the chime a HubRise cancel raises) for one order_queue
 * realtime event, or null. Two cases, nothing else:
 *   HubRise    a channel cancel, exactly as before (v5.5.550), whether or not it was routed
 *   ezCater    a catering row marked customer.channel 'ezcater' that turns cancelled AFTER it
 *              went to the kitchen (kitchen_routed_at set). One cancelled before the kitchen had
 *              it was never cooked, so it needs no alarm.
 * payload is the Supabase postgres_changes payload ({ eventType, new, old }). order_queue is
 * REPLICA IDENTITY FULL, so old carries the previous status and kitchen_routed_at.
 */
export function channelCancelAlert(payload) {
  if (!payload || payload.eventType !== 'UPDATE') return null;
  const n = payload.new;
  const o = payload.old || {};
  if (!n || n.status !== 'cancelled' || o.status === 'cancelled') return null;
  if (isDeliveryAppSource(n.source)) {
    return {
      source: n.source, kind: 'cancel',
      who: `${deliveryAppName(n)}`,
      ref: n.ref || '', total: 0, orderType: n.type || null, status: 'cancelled',
    };
  }
  if (norm(n.source) === 'catering' && isEzcaterOrder(n) && (n.kitchen_routed_at || o.kitchen_routed_at)) {
    return {
      source: 'catering', kind: 'cancel',
      who: ezcaterBadge(n) || 'ezCater',
      ref: n.ref || '', total: 0, orderType: n.type || null, status: 'cancelled',
    };
  }
  return null;
}

/**
 * HELD PAST ITS FIRE TIME. An ezCater order still awaiting acceptance on ezCater is correctly
 * never cooked, but when its fire time passes somebody must be told, once. The catering-release
 * cron reads candidates with the filters below, checks each with ezcaterHoldAlertDue, stamps
 * customer.ezcater_hold_alerted_at with a conditional update (so two runs never both win) and
 * writes one urgent activity entry.
 */
export function ezcaterHoldAlertDue(row, nowMs) {
  if (!row || norm(row.source) !== 'catering' || !isEzcaterOrder(row)) return false;
  if (!isAwaitingEzcaterAcceptance(row)) return false;
  if (row.kitchen_routed_at) return false;
  const st = norm(row.status);
  if (st === 'collected' || st === 'cancelled') return false;
  if (row.customer?.ezcater_hold_alerted_at) return false;
  const due = ms(row.sent_at);
  return Number.isFinite(due) && Number.isFinite(nowMs) && due <= nowMs;
}

/** The plain words of that alert. */
export function ezcaterHoldAlertText(row) {
  const n = ezcaterOrderNumber(row);
  const who = n ? `ezCater ${n}` : 'An ezCater order';
  return `${who} is due in the kitchen but has not been accepted on ezCater. Accept it on ezCater and it will fire.`;
}

// ── The sale (19 Oct 2026, v5.11.78 channel parity) ──────────────────────────────────────────

/** The one closed_checks id an ezCater order books under (stable across retries and changes). */
export function ezcaterCheckId(row) {
  const key = String(row?.customer?.ezcater_order_id || row?.ref || '').trim();
  return key ? `chk-ez-${key}`.slice(0, 80) : null;
}

const money2 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };

// v5.11.81: the booked revisions of one ezCater order: chk-ez-<key>, then chk-ez-<key>-r2, -r3...
const revisionOf = (id, base) => {
  if (id === base) return 1;
  const m = typeof id === 'string' && id.startsWith(`${base}-r`) ? /^(\d{1,4})$/.exec(id.slice(base.length + 2)) : null;
  return m ? Number(m[1]) : null;
};
const isVoidedRow = (r) => r?.voided === true || r?.status === 'voided' || r?.status === 'void';
// What makes two bookings of an order the same sale: its lines, money, order type and event time.
const saleFingerprint = (r) => JSON.stringify({
  items: (Array.isArray(r?.items) ? r.items : []).map((l) => [String(l?.name ?? ''), Number(l?.qty) || 0, money2(l?.price), Number(l?.lineSubunits) || 0, String(l?.itemId ?? l?.posItemId ?? '')]),
  total: money2(r?.total), subtotal: money2(r?.subtotal), tax: money2(r?.tax_amount), tip: money2(r?.tip), service: money2(r?.service),
  discounts: (Array.isArray(r?.discounts) ? r.discounts : []).map((d) => money2(d?.amount ?? d?.value)),
  type: String(r?.order_type ?? ''), at: r?.closed_at ? new Date(r.closed_at).toISOString() : null,
});

/**
 * v5.11.81 (confirmed minor): how the webhook books an ezCater sale against what is already booked
 * for that order. An order changed on ezCater after acceptance re-wrote its booked check in place
 * (an upsert on chk-ez-<id>), and the central stock trigger (20261018c) holds any change to a booked
 * check's lines as an 'items changed' event that needs a person, so every amended ezCater order
 * would wait on someone. Now a changed order VOIDS the booking it replaces (the stock rule for a
 * void: before the event, nothing was made) and books a NEW revision (chk-ez-<id>-r2, -r3 ...).
 * A webhook that repeats the same order books nothing. Pure.
 * @param {object} sale      ezcaterClosedCheck's row (id chk-ez-<key>)
 * @param {Array}  existing  the closed_checks rows already booked for this order (any revision)
 * @returns {{ action: 'insert'|'none'|'amend', row?: object, voidIds?: string[] }}
 */
export function ezcaterSalePlan(sale, existing = []) {
  if (!sale || !sale.id) return { action: 'none' };
  const base = String(sale.id);
  const rows = (Array.isArray(existing) ? existing : []).filter((r) => r && revisionOf(r.id, base) != null);
  const nextRev = rows.reduce((n, r) => Math.max(n, revisionOf(r.id, base)), 0) + 1;
  const idFor = (rev) => (rev <= 1 ? base : `${base}-r${rev}`.slice(0, 80));
  const live = rows.filter((r) => !isVoidedRow(r)).sort((a, b) => revisionOf(b.id, base) - revisionOf(a.id, base));
  if (!live.length) return { action: 'insert', row: { ...sale, id: idFor(nextRev) } };
  const current = live[0];
  if (live.length === 1 && saleFingerprint(current) === saleFingerprint(sale)) return { action: 'none' };
  return { action: 'amend', voidIds: live.map((r) => r.id), row: { ...sale, id: idFor(nextRev) } };
}

/** v5.11.81: every booked revision id of one ezCater order a cancel must void (live ones only). */
export function ezcaterLiveRevisionIds(base, existing = []) {
  return (Array.isArray(existing) ? existing : []).filter((r) => r && revisionOf(r.id, String(base)) != null && !isVoidedRow(r)).map((r) => r.id);
}

/**
 * The closed_checks row an ezCater order books, once ezCater has it committed (accepted or later).
 * An ezCater order was written to order_queue only, so it was never a sale: no sales report, no
 * Tax report, no Xero, no daily check, and no stock (DECISIONS.md line 266 logged it as a known gap).
 * Every other channel books a closed check; this is ezCater's, written by the webhook with the
 * service role (never the till's save guard, which would replace ezCater's tax with ours).
 *
 * The money is ezCater's own, copied, never worked out again (ezcater-map.ts: "the platform sets
 * the tax"):
 *   subtotal       totals.subtotal (the food, before ezCater's discounts), else the line sum
 *   discounts      ezCater's discount rows (the negative feesAndDiscounts), as channel discount lines
 *   delivery fee   customer.delivery_fee, only when the caterer receives it (not third party delivery)
 *   service        ezCater's other positive fees (misc fee, adjustment), v5.11.81; never UK VAT
 *   tip            only when the caterer receives it
 *   tax_amount     the sales tax the VENUE owes: ezCater's salesTax less what ezCater remits itself
 *                  (salesTaxRemittance, a marketplace facilitator state). Both figures and the state
 *                  ride the record (engine 'ezcater'), so no report books tax ezCater already paid.
 *   total          subtotal less discounts plus that tax, the tip, the fee and the service: the sale, never
 *                  catererTotalDue (which is net of ezCater's commission, a cost)
 *   tenders        one 'ezcater' tender for it (ezCater pays out weekly)
 *   closed_at      the event time on the venue clock, as a ServOS catering pay now order books it
 * Returns null for an order that is not committed (awaiting acceptance) or not live.
 */
export function ezcaterClosedCheck(row, { venueTz = DEFAULT_VENUE_TZ } = {}) {
  if (!row || typeof row !== 'object') return null;
  const c = row.customer || {};
  const state = ezLifecycleState(c.ezcater_lifecycle);
  if (!state.committed || state.dead) return null;
  const id = ezcaterCheckId(row);
  if (!id) return null;
  const t = c.totals || {};
  const tax = c.tax || {};
  const items = (Array.isArray(row.items) ? row.items : []).map((l) => ({ ...l, voided: false }));
  const lineSum = items.reduce((s, l) => s + (Number(l?.lineSubunits) || Math.round((Number(l?.price) || 0) * (Number(l?.qty) || 1) * 100)), 0) / 100;
  const subtotal = money2(Number(t.subtotal) > 0 ? t.subtotal : lineSum);
  const discountRows = (Array.isArray(t.feesAndDiscounts) ? t.feesAndDiscounts : []).filter((f) => Number(f?.amount) < 0);
  const discounts = discountRows.map((f) => {
    const amount = money2(Math.abs(Number(f.amount)));
    return { label: f.name || 'ezCater discount', name: f.name || 'ezCater discount', type: 'amount', value: amount, amount, scope: 'check', source: 'channel' };
  });
  const discountTotal = money2(discounts.reduce((s, d) => s + d.amount, 0));
  const tip = c.catererReceivesTip === false ? 0 : money2(t.tip);
  const deliveryFee = c.catererReceivesDeliveryFee === false ? 0 : money2(t.deliveryFee);
  // v5.11.81 (Peter, 19 Oct 2026: the one charges rule): ezCater's other positive fees (a misc fee or
  // an adjustment the guest paid, never the delivery fee, which the list also carries) are booked as
  // the sale's service charge, as HubRise books a platform fee. They were dropped, so the sale was
  // short of what ezCater charged. A service charge never carries UK VAT; the tax booked stays
  // ezCater's own figure (the platform sets the tax).
  const positiveFees = (Array.isArray(t.feesAndDiscounts) ? t.feesAndDiscounts : []).filter((f) => Number(f?.amount) > 0)
    .reduce((s0, f) => s0 + Math.round(Number(f.amount) * 100), 0) / 100;
  const service = money2(Math.max(0, positiveFees - money2(t.deliveryFee)));
  const salesTax = money2(tax.salesTax ?? t.salesTax);
  const remitted = money2(tax.salesTaxRemittance ?? t.salesTaxRemittance);
  const owed = money2(Math.max(0, salesTax - remitted));
  const total = money2(Math.max(0, subtotal - discountTotal) + owed + tip + deliveryFee + service);
  const eventMs = wallTimeToInstantMs(row.event_date, row.collection_time || '12:00', venueTz);
  const closedAt = Number.isFinite(eventMs) ? new Date(eventMs).toISOString() : new Date().toISOString();
  return {
    id,
    ref: row.ref,
    location_id: row.location_id,
    server: 'ezCater',
    covers: Number.isFinite(Number(c.headcount)) && Number(c.headcount) > 0 ? Math.min(999, Math.round(Number(c.headcount))) : 1,
    order_type: row.type === 'delivery' ? 'delivery' : 'collection',
    customer: { ...c, channel: EZ_CHANNEL, ...(deliveryFee > 0 ? { delivery_fee: deliveryFee } : {}) },
    items,
    discounts,
    subtotal,
    service,
    tip,
    tax_amount: owed,
    tax_breakdown: {
      engine: 'ezcater', source: 'ezcater', hasExclusiveTax: true,
      totalTax: owed, exclusiveTax: owed, subtotal, total,
      breakdown: [],
      salesTax, remittedByChannel: remitted, operatorRemits: owed,
      taxableState: tax.taxableState || null, taxExempt: tax.taxExempt === true,
      currency: tax.currency || t.currency || null,
    },
    total,
    method: 'ezcater',
    tenders: [{ method: 'ezcater', amount: money2(total - tip), tip }],
    processor: 'ezcater',
    closed_at: closedAt,
    status: 'paid',
    voided: false,
    refunds: [],
    table_id: null,
    table_label: `ezCater ${c.ezcater_order_number || row.ref}`.trim(),
    source: 'catering',
  };
}
