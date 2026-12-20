// order-notify — server-side order confirmation + order-ready messages (email + SMS).
//
// THE wiring for the Back Office → Messages "Orders" section. Called by a DB trigger on
// order_queue (see migration 20260803b_order_notify.sql):
//   INSERT                    → { ref, event: 'confirmed', location_id }  (order placed — any channel)
//   UPDATE status → 'ready'   → { ref, event: 'ready', location_id }      (staff marked ready in OrdersHub)
// location_id arrives from 20260915_OPS_order_notify_by_location.sql on. Refs are per venue, so
// with it every read, claim and ledger row is scoped to that venue. WITHOUT it (the trigger before
// that migration runs) the function behaves exactly as it always has: see _shared/orderNotifyScope.js.
//
// Because it fires from the DATABASE, every order channel is covered with no client changes:
// online, kiosk, QR, POS phone orders — anything that writes order_queue. Exclusions:
//   - source 'hubrise' (3rd-party channels handle their own customer messaging)
//   - an ezCater order (customer.channel 'ezcater', filed as catering): nothing at all
//   - source 'catering' for 'confirmed' only (catering sends its own branded confirmation email)
//   - 'ready' is skipped for delivery orders (they get courier tracking SMS instead)
//   - 'ready' for a drive-thru order (a till type, 16 Sep 2026; it rarely carries a phone) says
//     the order is ready at the drive thru window, and collection_point reads the same
//
// Honors the Messages editor: a custom template's enabled=false SKIPS that channel entirely;
// otherwise the operator's custom wording (or the default) renders via resolveAndRender.
//
// Idempotent: claims notify_confirmed_at / notify_ready_at on the row BEFORE sending
// (claim-before-send, same pattern as kitchen_routed_at) so retries/races never double-text.
//
// No caller auth: the payload carries only a ref; the function acts ONLY on data it reads
// itself with the service role, and the claim columns cap sends at one per event per order.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { resolveAndRender, wrapInEmailHtml, substituteTags } from '../_shared/template-resolver.ts';
import { resolveSenderFrom, type Sender } from '../_shared/sending-domain.ts';
import { collectionLabel } from '../_shared/collection-label.ts';
import { venueText } from '../_shared/venueWords.js';
import { isCounterCollectOrder, counterReadyText, kioskTileOn } from '../_shared/counterCollect.js';
import {
  parseNotifyPayload, scopeToOrder, scopeToOtherVenues, ledgerClaimFor, isMissingTableError,
  legacyLedgerBlocks, LEGACY_LEDGER_TABLE,
} from '../_shared/orderNotifyScope.js';
import { mayMessageCustomer } from '../_shared/ezcaterCatering.js';
import { toE164, regionOf } from '../_shared/regionPack.js';
import { orderReadyDefaultSms } from '../_shared/message-types.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PLATFORM_URL = Deno.env.get('PLATFORM_SUPABASE_URL') ?? '';
const PLATFORM_KEY = Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('PLATFORM_SERVICE_KEY') ?? '';

const EMAIL_PROVIDER = (Deno.env.get('RECEIPT_EMAIL_PROVIDER') || 'log').toLowerCase();
const EMAIL_FROM = Deno.env.get('RECEIPT_EMAIL_FROM') || 'hello@posup.co.uk';
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const POSTMARK_KEY = Deno.env.get('POSTMARK_API_TOKEN') ?? '';

const opsAdmin = createClient(SUPABASE_URL, SERVICE_ROLE);
const platformAdmin = createClient(PLATFORM_URL, PLATFORM_KEY);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// 5.12.57: the customer's phone read with the VENUE's country (its currency: USD is the US),
// through the one region reader. The old reader was UK only: (801) 555-1234 became +8015551234,
// so a US venue's "confirmed" and "ready" texts went nowhere. Unknown currency reads as the UK.
function normalisePhone(raw: string, currency?: string | null): string | null {
  return toE164(String(raw || ''), currency || 'GBP');
}

function moneyFor(currency: string | null | undefined, amount: number): string {
  const sym = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '£';
  return `${sym}${Number(amount || 0).toFixed(2)}`;
}

// "2x Margherita Pizza\n1x Caesar Salad" from the order_queue items jsonb (shape-defensive).
function itemsText(items: unknown): string {
  if (!Array.isArray(items)) return '';
  return items
    .map((it: Record<string, unknown>) => {
      const qty = Number(it?.qty ?? it?.quantity ?? 1) || 1;
      const name = String(it?.name ?? it?.title ?? '').trim();
      return name ? `${qty}x ${name}` : '';
    })
    .filter(Boolean)
    .join('\n');
}

// SMS via the send-sms fn (service-role) so every send lands in the sms_messages audit table.
async function sendSmsViaFn(to: string, message: string, locationId: string, type: string, orderSource: string): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ to, message, location_id: locationId, type, order_source: orderSource }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendEmail(to: string, subject: string, html: string, sender: Sender): Promise<boolean> {
  try {
    if (EMAIL_PROVIDER === 'resend' && RESEND_KEY) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: sender.from, to: [to], subject, html, ...(sender.replyTo ? { reply_to: sender.replyTo } : {}) }),
      });
      return res.ok;
    }
    if (EMAIL_PROVIDER === 'postmark' && POSTMARK_KEY) {
      const res = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: { 'X-Postmark-Server-Token': POSTMARK_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ From: sender.from, To: to, Subject: subject, HtmlBody: html, ...(sender.replyTo ? { ReplyTo: sender.replyTo } : {}) }),
      });
      return res.ok;
    }
    return false; // 'log' provider — no real send
  } catch {
    return false;
  }
}

// ── New kiosk design (device_profiles.kiosk_new_design, 20260915_OPS_kiosk_redesign.sql) ──
// "Text me when it's ready" on the new kiosk sends the READY text only, with the short order
// number and no name. Mirrored and tested in src/lib/kioskNotify.js (keep the wording in step).
const KIOSK_READY_ONLY = 'kiosk new design sends the ready text only';

// db.js shortOrderRef: "R1247" -> "47", "R7" -> "7".
function shortRef(ref: string): string {
  const m = /^R(\d+)$/.exec(ref);
  if (!m) return ref;
  return m[1].length > 2 ? m[1].slice(-2) : m[1];
}

// True only for an order placed on a kiosk whose profile has the new design switched on.
// closed_checks is written before order_queue, so the kiosk id is there by the time the
// INSERT trigger calls us. Any error, a missing row or a missing column reads as false,
// which keeps today's behaviour.
// The kiosk's own profile row (select *, so a column a migration has not added yet is simply
// absent rather than failing the read), or null. Read for the new design and, since v5.11.97,
// the kiosk's Counter collect tile.
async function kioskProfile(order: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    if (String(order.source || '') !== 'kiosk') return null;
    const { data: cc } = await opsAdmin
      .from('closed_checks')
      .select('kiosk_id')
      .eq('location_id', String(order.location_id || ''))
      .eq('ref', String(order.ref || ''))
      .eq('source', 'kiosk')
      .order('closed_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const kioskId = (cc as Record<string, unknown> | null)?.kiosk_id;
    if (!kioskId) return null;
    const { data: dev } = await opsAdmin.from('devices').select('profile_id').eq('id', String(kioskId)).maybeSingle();
    const profileId = (dev as Record<string, unknown> | null)?.profile_id;
    if (!profileId) return null;
    const { data: prof, error } = await opsAdmin
      .from('device_profiles')
      .select('*')
      .eq('id', String(profileId))
      .maybeSingle();
    if (error) return null;
    return (prof as Record<string, unknown> | null) || null;
  } catch {
    return null;
  }
}

// Is this channel explicitly disabled in the Messages editor? (resolveAndRender falls back to
// the DEFAULT when a custom row is disabled — but the toggle means "do not send at all".)
async function channelDisabled(companyId: string, messageType: string, channel: string): Promise<boolean> {
  try {
    const { data } = await platformAdmin
      .from('message_templates')
      .select('enabled')
      .eq('company_id', companyId)
      .eq('message_type', messageType)
      .eq('channel', channel)
      .maybeSingle();
    return data ? data.enabled === false : false;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  const parsed = parseNotifyPayload(body);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const target = parsed as { ref: string; event: string; locationId: string | null };
  const { ref, event } = target; // event: 'confirmed' | 'ready'

  // Load the order (service role — ref, plus location when the trigger sends it, are the only
  // caller inputs we act on). Refs repeat across venues: an unscoped maybeSingle() over two rows
  // returns PGRST116 and data null, which used to drop the text as "order gone".
  const { data: order } = await scopeToOrder(opsAdmin.from('order_queue').select('*'), target).maybeSingle();
  if (!order) return json({ ok: true, skipped: 'order gone' });

  const source = String(order.source || '');
  if (source === 'hubrise') return json({ ok: true, skipped: '3rd-party channel' });
  // An ezCater order is filed as a catering order (customer.channel 'ezcater'). ezCater owns
  // that customer: we send it nothing, neither the confirmation nor the ready message.
  if (!mayMessageCustomer(order)) return json({ ok: true, skipped: 'ezCater owns this customer' });
  if (event === 'confirmed' && source === 'catering') return json({ ok: true, skipped: 'catering has its own confirmation' });
  if (event === 'ready' && String(order.type || '') === 'delivery') return json({ ok: true, skipped: 'delivery uses courier tracking' });
  // 5.12.330: a food hall order brought to the table needs no "ready to collect" text.
  if (event === 'ready' && (order.customer as Record<string, unknown> | null)?.food_hall_table === true) return json({ ok: true, skipped: 'food hall table service' });
  // Drive thru (16 Sep 2026): keyed on the literal type, so every other order reads exactly as before.
  const driveThru = String(order.type || '') === 'drive-thru';

  // Venue for branding, money and the phone's country. 5.12.57: read before the phone, so the
  // number is read with the venue's country (a failed read keeps the UK reading, as before).
  const locationId = String(order.location_id || '');
  let venueName = 'our venue';
  let venueTz = 'Europe/London';
  let currency: string | null = null;
  try {
    const { data: loc } = await opsAdmin.from('locations').select('name, currency, timezone').eq('id', locationId).maybeSingle();
    venueTz = ((loc as Record<string, unknown>)?.timezone as string) || venueTz;
    if (loc?.name) venueName = loc.name;
    currency = (loc as Record<string, unknown>)?.currency as string | null;
  } catch { /* name is best-effort */ }
  // 5.12.57: a US venue's customer collects at "pickup", never "collection" (orderTiming.js pickupWord).
  const usVenue = !!currency && regionOf(currency) === 'US';

  // New kiosk design: the ready text only. Nothing is claimed for the skipped event.
  // The three design lookups run only for a kiosk order that has a phone or an email: with no
  // contact there is nothing to skip or send, and the flow below is exactly today's.
  const orderContact = (order.customer || {}) as Record<string, unknown>;
  const kioskHasContact = source === 'kiosk'
    && !!(normalisePhone(String(orderContact.phone || ''), currency) || String(orderContact.email || '').trim());
  const kioskProf = kioskHasContact ? await kioskProfile(order) : null;
  const kioskV2 = kioskProf?.kiosk_new_design === true;
  if (event === 'confirmed' && kioskV2) return json({ ok: true, skipped: KIOSK_READY_ONLY });

  // ── v5.5.952 replay guards (live incident 30 Jul: a stale POS re-inserted week-old
  // order_queue rows; fresh rows had null claim stamps, so five 23 Jul orders sent
  // "confirmed" texts on 30 Jul). Two layers, both immune to ancient clients:
  // 1. AGE GATE — a confirmation for an order older than 6h is always a replay
  //    (re-inserted payloads keep their original created_at — verified live).
  if (event === 'confirmed') {
    const createdMs = Date.parse(String(order.created_at || '')) || 0;
    if (createdMs && Date.now() - createdMs > 6 * 3600_000) {
      return json({ ok: true, skipped: 'order too old — stale-device replay' });
    }
  }
  // 2. PERMANENT LEDGER — one row per (location, ref, event), ever; survives the order_queue
  //    row being deleted and re-created, which the per-row claim stamp cannot. Without a
  //    location in the payload this is today's (ref, event) ledger, unchanged.
  let claim = ledgerClaimFor(target);
  if (target.locationId) {
    // Texts sent before the location-keyed ledger existed live only in the (ref, event) ledger,
    // and that row does not say which venue it was for. The migration copies every stamped
    // order into the new ledger; for what is left, a legacy row blocks only when no other
    // venue's order with this ref accounts for it (legacyRowOwnedElsewhere) and this order
    // already existed when it was written. A failed read of the other venues falls back to the
    // time rule alone.
    const legacy = await opsAdmin
      .from(LEGACY_LEDGER_TABLE)
      .select('sent_at')
      .eq('ref', ref)
      .eq('event', event)
      .maybeSingle();
    let otherVenueRows: Record<string, unknown>[] = [];
    if (!legacy.error && legacy.data?.sent_at) {
      const others = await scopeToOtherVenues(
        opsAdmin.from('order_queue').select('location_id, created_at, notify_confirmed_at, notify_ready_at'),
        target,
      ).limit(50);
      if (!others.error && Array.isArray(others.data)) otherVenueRows = others.data;
    }
    if (legacyLedgerBlocks(legacy, order.created_at, { event, otherVenueRows })) {
      return json({ ok: true, skipped: 'already notified (ledger)' });
    }
  }
  let ledgerRes = await opsAdmin
    .from(claim.table)
    .upsert(claim.row, { onConflict: claim.onConflict, ignoreDuplicates: true })
    .select('ref');
  if (target.locationId && isMissingTableError(ledgerRes.error)) {
    // A location arrived before the migration made order_notify_ledger: use today's ledger.
    claim = ledgerClaimFor({ ref, event, locationId: null });
    ledgerRes = await opsAdmin
      .from(claim.table)
      .upsert(claim.row, { onConflict: claim.onConflict, ignoreDuplicates: true })
      .select('ref');
  }
  const ledger = ledgerRes.data;
  if (!ledger || ledger.length === 0) return json({ ok: true, skipped: 'already notified (ledger)' });

  const customer = (order.customer || {}) as Record<string, unknown>;
  const phone = normalisePhone(String(customer.phone || ''), currency);
  const email = String(customer.email || '').trim() || null;
  if (!phone && !email) return json({ ok: true, skipped: 'no contact details' });

  // Claim BEFORE sending — one notification per event per order, ever.
  const claimCol = event === 'confirmed' ? 'notify_confirmed_at' : 'notify_ready_at';
  const { data: claimed } = await scopeToOrder(
    opsAdmin.from('order_queue').update({ [claimCol]: new Date().toISOString() }),
    target,
  )
    .is(claimCol, null)
    .select('ref');
  if (!claimed || claimed.length === 0) return json({ ok: true, skipped: 'already notified' });

  let companyId: string | null = null;
  try {
    const { data: pl } = await platformAdmin
      .from('locations')
      .select('company_id')
      .or(`ops_location_id.eq.${locationId},id.eq.${locationId}`)
      .maybeSingle();
    if (pl?.company_id) companyId = String(pl.company_id);
  } catch { /* templates fall back to defaults */ }
  // Counter collect (the kiosk tile from that kiosk's own settings, the counter QR link): "ready
  // to collect at the counter" (v5.11.95; the kiosk switch per kiosk since v5.11.97).
  const counterCollect = isCounterCollectOrder(order, { kioskTileOn: kioskTileOn(kioskProf) });

  // Minutes between placing the order and the promised time. collection_time is
  // a venue wall-clock "HH:MM", so both sides are read in the venue timezone and
  // a wrap past midnight adds a day. Returns a plain number of minutes, never a
  // range and never a clock time, so the word "minutes" in a template is always
  // true. Falls back to an empty string rather than inventing a figure.
  function estimatedMinutes(o: Record<string, unknown>, tz: string): string {
    const label = String(o?.collection_time || '').trim();
    const m = /^(\d{1,2}):(\d{2})$/.exec(label);
    if (!m) return '';
    const placed = new Date(String(o?.created_at || '') || Date.now());
    if (Number.isNaN(placed.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(placed);
    const hh = Number(parts.find((p) => p.type === 'hour')?.value);
    const mm = Number(parts.find((p) => p.type === 'minute')?.value);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return '';
    let delta = (Number(m[1]) * 60 + Number(m[2])) - (hh * 60 + mm);
    if (delta < 0) delta += 1440;          // promised time is tomorrow
    if (delta > 12 * 60) return '';        // a pre-order days out: minutes are meaningless
    return String(delta);
  }

  const firstName = String(customer.name || '').trim().split(' ')[0] || 'there';
  const mergeData: Record<string, string> = {
    customer_name: firstName,
    // A new design kiosk order is called by its short number (decision 8).
    order_number: kioskV2 ? shortRef(ref) : ref,
    venue_name: venueName,
    order_total: moneyFor(currency, Number(order.total || 0)),
    // The order already carries the time the customer was quoted, uplift and
    // all, in order_queue.collection_time (an HH:MM label in VENUE wall clock).
    // This line used to throw it away and send the literal string '15-20' for
    // every ASAP order, so a customer shown "45 min prep time - busy" at
    // checkout got an email promising 15-20 minutes. For pre-orders it did the
    // opposite and put a clock time into a sentence ending in "minutes".
    // Now: the clock time goes in its own tag, and the minutes are derived from
    // it against the moment the order was placed, in the venue's timezone.
    estimated_time: estimatedMinutes(order, venueTz),
    // Day-aware: "Tomorrow 12:45" for a pre-order, "12:45" for today. A US venue's guest reads
    // "12:45 PM" (5.12.310, as the sample in the US texting campaign). estimatedMinutes above reads the
    // stored HH:MM itself, never this.
    collection_time: collectionLabel((order.customer as Record<string, unknown>)?.collection_at || order.collection_time, venueTz, new Date(), currency) || 'shortly',
    order_items: itemsText(order.items),
    collection_point: driveThru ? 'the drive thru window' : 'the counter',
  };

  const messageType = event === 'confirmed' ? 'order_confirmation' : 'order_ready';
  const result: Record<string, boolean> = {};

  // ── SMS ──
  if (phone) {
    const disabled = companyId ? await channelDisabled(companyId, messageType, 'sms') : false;
    if (!disabled) {
      let smsBody = '';
      if (companyId) {
        const rendered = await resolveAndRender(companyId, messageType, 'sms', mergeData, { country: usVenue ? 'US' : null });
        smsBody = rendered?.body || '';
      }
      if (!smsBody) {
        smsBody = event === 'confirmed'
          ? `Thanks ${firstName}! Order #${ref} confirmed at ${venueName}. Total: ${mergeData.order_total}.`
          : counterCollect
            ? counterReadyText({ firstName, ref, shortRef: kioskV2 ? shortRef(ref) : null, venueName, venue: currency })
          : kioskV2
            ? venueText(`Your order ${shortRef(ref)} is ready to [[collect]] at`, currency) + ` ${venueName}.`
            : driveThru
              ? `Hi ${firstName}, your order #${ref} is ready at the ${venueName} drive thru window!`
              : usVenue
                ? substituteTags(orderReadyDefaultSms('US'), mergeData)
                : `Hi ${firstName}, your order #${ref} is ready for collection at ${venueName}!`;
      }
      result.sms = await sendSmsViaFn(phone, smsBody, locationId, messageType, source);
    }
  }

  // ── Email (order_confirmation only — order_ready is SMS-only in the registry) ──
  if (email && event === 'confirmed') {
    const disabled = companyId ? await channelDisabled(companyId, messageType, 'email') : false;
    if (!disabled) {
      let subject = `Order #${ref} confirmed — ${venueName}`;
      let bodyText = '';
      if (companyId) {
        const rendered = await resolveAndRender(companyId, messageType, 'email', mergeData, { country: usVenue ? 'US' : null });
        if (rendered?.body) {
          subject = rendered.subject || subject;
          bodyText = rendered.body;
        }
      }
      if (!bodyText) {
        bodyText = `Hi ${firstName},\n\nYour order #${ref} at ${venueName} has been confirmed.\n\n${mergeData.order_items}\n\nOrder total: ${mergeData.order_total}\n\nThank you for your order!`;
      }
      const sender = await resolveSenderFrom(opsAdmin, locationId, EMAIL_FROM);
      result.email = await sendEmail(email, subject, wrapInEmailHtml(bodyText, { venueName }), sender);
    }
  }

  console.log('[order-notify]', { ref, event, location_id: target.locationId, source, ...result });
  return json({ ok: true, ...result });
});
