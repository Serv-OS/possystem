// supabase/functions/_shared/deliveryApp.js
//
// ONE rule for "is this a delivery app order" (Deliveroo, Uber Eats, Just Eat, DoorDash,
// Grubhub...), whichever pipe brought it in. Plain JS with no Deno or browser APIs, so the
// app (src) and the edge functions import the same file.
//
//   source 'hubrise'       orders that came through HubRise. Kept readable for history for good.
//   source 'delivery_app'  every delivery app order from now on. customer.provider names the
//                          pipe ('urbanpiper'); customer.channel stays the platform name.
//
// Every place that used to ask `source === 'hubrise'` to mean "a delivery app order" asks
// isDeliveryAppSource(source) instead. The HubRise integration itself, history readers and
// billing keep their own literal.

/** The neutral source every new delivery app order is written with. */
export const DELIVERY_APP_SOURCE = 'delivery_app';

/** Every source value that means a delivery app order (old and new). */
export const DELIVERY_APP_SOURCES = Object.freeze(['hubrise', DELIVERY_APP_SOURCE]);

/** True when an order_queue / closed_checks source means a delivery app order. */
export function isDeliveryAppSource(src) {
  return src === 'hubrise' || src === DELIVERY_APP_SOURCE;
}

/** True when the order (queue row, store order or closed check) is a delivery app order. */
export function isDeliveryAppOrder(order) {
  return !!order && isDeliveryAppSource(order.source);
}

/**
 * The pipe a delivery app order came through, from its source and customer block:
 * 'hubrise' for a HubRise order, customer.provider for a neutral one ('urbanpiper'), null for
 * anything that is not a delivery app order (or a neutral one that names no pipe).
 */
export function providerOf(source, customer) {
  if (source === 'hubrise') return 'hubrise';
  if (source !== DELIVERY_APP_SOURCE) return null;
  const p = customer && typeof customer === 'object' ? customer.provider : null;
  return typeof p === 'string' && p.trim() ? p.trim().toLowerCase() : null;
}

/** providerOf for a whole order. */
export function deliveryProvider(order) {
  if (!order) return null;
  return providerOf(order.source, order.customer);
}

// Closed check id prefixes, one per pipe. 'hr' is the id every HubRise sale has always had
// (chk-hr-<ref>); it must never change or a booked sale would book twice.
const CHECK_PREFIX = Object.freeze({ hubrise: 'hr', urbanpiper: 'up' });

/**
 * The deterministic closed check id of a delivery app sale. The same id from every path that
 * books it (accept, collected, a balance taken at the POS, a channel cancel that voids it), so
 * a second write is a harmless duplicate. null for an order that is not a delivery app order.
 *   hubrise     chk-hr-<ref>   (byte identical to every HubRise sale ever booked)
 *   urbanpiper  chk-up-<ref>
 *   other pipe  chk-da-<ref>
 */
export function channelCheckId(order) {
  if (!isDeliveryAppOrder(order) || order.ref == null || order.ref === '') return null;
  const prefix = CHECK_PREFIX[deliveryProvider(order)] || 'da';
  return `chk-${prefix}-${order.ref}`;
}

/**
 * The name shown when a delivery app order carries no platform name (customer.channel):
 * 'HubRise' for a HubRise order, exactly as before; 'Delivery app' for the neutral one.
 */
export function deliveryAppFallbackName(order) {
  return order?.source === 'hubrise' ? 'HubRise' : 'Delivery app';
}

/** customer.channel (the platform name) or the fallback name above. */
export function deliveryAppName(order) {
  return order?.customer?.channel || deliveryAppFallbackName(order);
}
