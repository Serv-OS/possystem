// supabase/functions/_shared/delivery-dispatch.ts
//
// ONE server-side, IDEMPOTENT courier-dispatch path, shared by uber-direct (create_delivery,
// client-triggered) and catering-release (the device-independent fire-time cron). Building the
// courier request server-side means there's a single source of truth and the
// cron can dispatch even if no POS device is online. Idempotent on order_ref → a row in
// courier_deliveries means "already dispatched", so client + cron + retries never double-send.
//
// Mirrors src/lib/delivery/manifest.js (kept as the unit-tested spec). The old courier path
// through HubRise (dispatch_backend 'hubrise_bridge') is retired: a venue still set to it is
// treated as not configured, and old rows keep their hubrise_ref for history.

import { getAccessToken, createDelivery, parseDeliveryResp, mapUberStatus } from './uber.ts';
import { mayBookOurCourier } from './ezcaterCatering.js';
import { toE164 } from './regionPack.js';
import { getStuartToken, buildStuartJob, createStuartJob, parseStuartJob, mapStuartStatus, classifyStuartError } from './stuart.ts';

const ENV = (Deno.env.get('UBER_DIRECT_ENV') ?? 'sandbox') as 'sandbox' | 'prod';
const CLIENT_ID = Deno.env.get('UBER_DIRECT_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('UBER_DIRECT_CLIENT_SECRET') ?? '';
const ENV_CUSTOMER_ID = Deno.env.get('UBER_DIRECT_CUSTOMER_ID') ?? '';
const STUART_ID = Deno.env.get('STUART_CLIENT_ID') ?? '';
const STUART_SECRET = Deno.env.get('STUART_CLIENT_SECRET') ?? '';
const STUART_ENV = (Deno.env.get('STUART_ENV') ?? ENV) as 'sandbox' | 'prod';

// 5.12.57: read with the venue's country (its currency, off the quote: USD is the US) through the
// one region reader, as src/lib/delivery/manifest.js does. The old reader was UK only, so a US
// (801) 555-1234 went to the courier as 8015551234. No currency reads as the UK, as before.
function e164(raw: string, currency = 'GBP'): string {
  const s = String(raw || '').replace(/[\s()-]/g, '');
  if (!s) return '';
  return toE164(s, currency || 'GBP') || s;
}
const addrObj = (a: any) => (typeof a === 'string' ? { line1: a } : (a || {}));
const addrStr = (a: any) => { const o = addrObj(a); return [o.line1, o.line2, o.city, o.postcode, o.country || 'GB'].filter(Boolean).join(', '); };

/** Build the Uber create-delivery manifest from a ServOS order + quote + venue pickup config. */
export function buildManifestServer(order: any, quote: any, cfg: any) {
  const items = (order?.items || []).filter((i: any) => !i.voided);
  const cust = order?.customer || {};
  const currency = quote?.currency || 'GBP';
  return {
    quote_id: quote?.quoteId || null,
    manifest_reference: order?.ref || null,
    manifest_total_value: items.reduce((s: number, i: any) => s + Math.round((Number(i.price) || 0) * (Number(i.qty) || 1) * 100), 0),
    currency,
    pickup: { name: cfg?.pickup_contact?.name || 'Restaurant', phone: e164(cfg?.pickup_contact?.phone || '', currency), address: cfg?.pickup_address || null, instructions: cfg?.pickup_contact?.instructions || '' },
    dropoff: { name: cust.name || 'Customer', phone: e164(cust.phone, currency), address: addrObj(quote?.dropoff || cust.address), instructions: cust.notes || '' },
    items: items.map((i: any) => ({ name: i.name || 'Item', quantity: Number(i.qty) || 1 })),
  };
}

/**
 * Dispatch a courier for one order, IDEMPOTENTLY, using RESERVE-THEN-ACT: claim the order_ref by
 * inserting the courier_deliveries row FIRST (the unique index courier_deliveries_order_ref_uidx
 * makes the claim atomic), THEN call the courier, THEN fill in the result. A duplicate claim →
 * skip. This closes the "external dispatch succeeded but the row insert failed → retry double-
 * sends" window. Returns a result the caller can act on (e.g. a tracking SMS). Never throws.
 */
export async function dispatchCourier(sb: any, { loc, cfg, order, quote }: { loc: string; cfg: any; order: any; quote: any }) {
  const orderRef = order?.ref || null;

  // NEVER book our courier for an ezCater order (customer.channel 'ezcater'): the caterer
  // delivers it with its own driver, or ezCater sends one. Refused before anything is reserved.
  if (!mayBookOurCourier(order)) return { ok: false, reason: 'ezcater_delivers' };

  // 1) Reserve the order_ref (atomic via the unique index). A conflict means someone already
  //    claimed/dispatched it → skip (return the existing row).
  let rowId: string | null = null;
  if (orderRef) {
    const ins = await sb.from('courier_deliveries')
      .insert({ location_id: loc, order_ref: orderRef, dispatch_backend: cfg.dispatch_backend || 'uber_api', status: 'dispatching' })
      .select('id').maybeSingle();
    if (ins.error) {
      // ONLY a unique-violation (23505) means the order_ref is already claimed → idempotent path.
      // Any other insert error (e.g. a CHECK rejection on dispatch_backend) is a REAL failure and
      // must NOT be silently treated as "already dispatched" — surface it.
      const isDup = ins.error.code === '23505' || /duplicate key|already exists|unique constraint/i.test(ins.error.message || '');
      if (!isDup) return { ok: false, reason: 'reserve_failed', error: ins.error.message };
      const { data: ex } = await sb.from('courier_deliveries').select('id, status, tracking_url').eq('location_id', loc).eq('order_ref', orderRef).maybeSingle();
      // RETRY: a previous attempt that FAILED left no courier behind — re-claim and try again
      // (manual "Send to courier" / retry). Use an ATOMIC compare-and-swap (.eq status 'failed' +
      // .select) so two concurrent retries can't both proceed and book two couriers. Any non-failed
      // row means a courier exists or is being found → skip (the double-dispatch guarantee).
      if (ex && ex.status === 'failed') {
        const claim = await sb.from('courier_deliveries')
          .update({ status: 'dispatching', dispatch_backend: cfg.dispatch_backend || 'uber_api', updated_at: new Date().toISOString() })
          .eq('id', ex.id).eq('status', 'failed').select('id');
        if (claim.error || !claim.data?.length) {
          return { ok: true, skipped: true, deliveryRowId: ex.id, trackingUrl: ex.tracking_url || null, status: 'dispatching' };
        }
        rowId = ex.id;
      } else {
        return { ok: true, skipped: true, deliveryRowId: ex?.id || null, trackingUrl: ex?.tracking_url || null, status: ex?.status || null };
      }
    } else {
      rowId = ins.data?.id || null;
    }
  }

  // Release the reservation on a CONFIG problem (so a corrected retry can run); mark 'failed' on
  // a transient dispatch error (visible on the board; retryable).
  const fail = async (reason: string, extra: Record<string, unknown> = {}) => {
    if (rowId && reason === 'not_configured') await sb.from('courier_deliveries').delete().eq('id', rowId);
    else if (rowId) await sb.from('courier_deliveries').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', rowId);
    return { ok: false, reason, ...extra };
  };

  try {
    // 2) Dispatch + 3) fill in the result on the reserved row.
    // The retired courier path through HubRise: nothing to call, so it is a set up problem
    // (the reservation is released, the venue picks Stuart or self delivery).
    if (cfg.dispatch_backend === 'hubrise_bridge') return await fail('not_configured');

    // stuart — create a Stuart job; store the job id in uber_delivery_id (the provider delivery id).
    // Per-location Stuart account (this venue's own creds), falling back to the platform creds in
    // env (used by our test venue until it connects its own).
    if (cfg.dispatch_backend === 'stuart') {
      const senv = (cfg.stuart_env || cfg.env || STUART_ENV) as 'sandbox' | 'prod';
      const sid = cfg.stuart_client_id || STUART_ID;
      const ssecret = cfg.stuart_client_secret || STUART_SECRET;
      if (!sid || !ssecret) return await fail('not_configured');
      const stoken = await getStuartToken(senv, sid, ssecret);
      let resp: any;
      try {
        resp = await createStuartJob(senv, stoken, buildStuartJob(order, quote, cfg));
      } catch (e) {
        // Surface a deterministic "can't deliver to/from here" as out_of_coverage so the POS shows
        // a clear message (and staff arrange collection / self-delivery) rather than a vague fail.
        const reason = classifyStuartError(e) === 'out_of_coverage' ? 'out_of_coverage' : 'dispatch_failed';
        return await fail(reason, { error: String((e as Error)?.message || e) });
      }
      const sp = parseStuartJob(resp);
      if (!sp.id) return await fail('stuart_job_failed', { error: 'Stuart returned no job id' });
      if (rowId) await sb.from('courier_deliveries').update({
        uber_delivery_id: sp.id, status: mapStuartStatus(sp.rawStatus), tracking_url: sp.trackingUrl,
        courier_name: sp.courierName, courier_phone: sp.courierPhone, last_lat: sp.lat, last_lng: sp.lng, updated_at: new Date().toISOString(),
      }).eq('id', rowId);
      return { ok: true, backend: 'stuart', deliveryRowId: rowId, deliveryId: sp.id, trackingUrl: sp.trackingUrl, status: mapStuartStatus(sp.rawStatus) };
    }

    // uber_api
    const customerId = cfg.uber_customer_id || ENV_CUSTOMER_ID;
    const env = (cfg.env || ENV) as 'sandbox' | 'prod';
    if (!CLIENT_ID || !CLIENT_SECRET || !customerId) return await fail('not_configured');
    const token = await getAccessToken(env, CLIENT_ID, CLIENT_SECRET);
    const resp = await createDelivery({ env, token, customerId, manifest: buildManifestServer(order, quote, cfg) });
    const p = parseDeliveryResp(resp);
    const status = mapUberStatus(p.rawStatus);
    if (rowId) await sb.from('courier_deliveries').update({
      uber_delivery_id: p.id, status, tracking_url: p.trackingUrl,
      courier_name: p.courierName, courier_phone: p.courierPhone, last_lat: p.lat, last_lng: p.lng, updated_at: new Date().toISOString(),
    }).eq('id', rowId);
    return { ok: true, deliveryRowId: rowId, deliveryId: p.id, trackingUrl: p.trackingUrl, status };
  } catch (e) {
    return await fail('dispatch_failed', { error: String((e as Error)?.message || e) });
  }
}
