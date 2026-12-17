/**
 * dispatch.js — DeliveryDispatcher (client side). Thin: builds the manifest (tested,
 * manifest.js) and calls the uber-direct edge fn, which routes by the venue's
 * dispatch_backend (stuart, uber_api; the old courier path through HubRise is retired) and
 * holds the creds. Returns { ok, deliveryId, trackingUrl, status, deferred?, reason? }.
 */
// 5.12.57: the tracking text's phone is read with the active venue's country (its currency), never
// the UK only reader. The shared reader, as lib/regionPack.js toE164 does it (that file is not node safe).
import { toE164 } from '../../../supabase/functions/_shared/regionPack.js';
import { getActiveCurrencyCode } from '../currency.js';
import { mayBookOurCourier } from '../ezcaterCatering.js';

async function invoke(action, payload) {
  const { supabase } = await import('../supabase.js');
  if (!supabase) return { ok: false, reason: 'offline' };
  const { data, error } = await supabase.functions.invoke('uber-direct', { body: { action, ...payload } });
  if (error) return { ok: false, reason: 'transport_error', error: error.message };
  return data;
}

/**
 * Dispatch a courier for a confirmed delivery order. The edge fn routes by the venue's
 * dispatch_backend (Stuart job or Uber manifest, built server-side from the same order and
 * quote). pickup is filled server-side from config; currency comes off the quote.
 */
export async function dispatchDelivery({ opsLocationId, order, quote }, deps = {}) {
  // NEVER book our courier for an ezCater order: the caterer or ezCater delivers it.
  if (!mayBookOurCourier(order)) return { ok: false, reason: 'ezcater_delivers' };
  const send = deps.invoke || invoke;
  // Send the raw order + accepted quote; the edge fn builds the courier request
  // server-side and dispatches idempotently (same path the catering fire-time cron uses).
  return send('create_delivery', { ops_location_id: opsLocationId, order_ref: order?.ref || null, order, quote });
}

/** Poll a delivery's live status (staff board fallback to the webhook). */
export async function fetchDeliveryStatus({ opsLocationId, uberDeliveryId }, deps = {}) {
  const send = deps.invoke || invoke;
  return send('get_delivery', { ops_location_id: opsLocationId, uber_delivery_id: uberDeliveryId });
}

/** Customer-facing live courier tracking for the online order tracker (anon-safe). Returns
 *  { dispatched, status, trackingUrl, eta, courierFirstName }. */
export async function trackDelivery({ opsLocationId, orderRef }, deps = {}) {
  const send = deps.invoke || invoke;
  return send('track_order', { ops_location_id: opsLocationId, order_ref: orderRef });
}

/** Text the customer a courier tracking link (best-effort; the courier may also notify). */
export async function sendDeliveryTrackingSMS({ opsLocationId, phone, trackingUrl, ref }) {
  const { supabase } = await import('../supabase.js');
  if (!supabase || !phone || !trackingUrl) return;
  try {
    await supabase.functions.invoke('send-sms', {
      body: { to: toE164(phone, getActiveCurrencyCode()) || String(phone), message: `Your order ${ref || ''} is on its way — track it here: ${trackingUrl}`.replace(/\s+/g, ' ').trim(), location_id: opsLocationId, type: 'delivery_tracking' },
    });
  } catch { /* best-effort */ }
}
