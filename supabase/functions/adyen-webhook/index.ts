// supabase/functions/adyen-webhook/index.ts
//
// Adyen programme SLICE 0 — the webhook receiver (ADYEN_INTEGRATION_PLAN.md).
// Registered in the Customer Area (Developers → Webhooks → Standard webhook)
// as: https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/adyen-webhook
//
// PHILOSOPHY (the Ryft lesson): durability first, semantics second. Every
// notification is stored RAW in adyen_events before anything interprets it,
// then acknowledged. Consumers mark rows processed later; anything missed or
// misparsed can be replayed from the table forever.
//
// v5.6.96 — FINANCIAL SERVICES PHASE 1: the receiver now also PARSES money
// events into the platform ledger (`adyen_payments`, one row per payment keyed
// on the ORIGINAL pspReference) and chargebacks into `merchant_adyen_disputes`,
// so per-venue payment + dispute reports have server truth to read. Parsing is
// best-effort ON TOP of the stored raw event — a parse bug can never lose an
// event, only delay its ledger row until a replay.
//
// v5.6.99 — FINANCIAL SERVICES PHASE 2: REPORT_AVAILABLE notifications are
// queued durably into platform `adyen_reports` and adyen-report-ingest is
// kicked to download + parse the Settlement details CSV (fees, payouts,
// payout lines). See queueReport below.
//
// v5.7.3 — TIERED PRICING: every AUTHORISATION is classified into one of the
// four pricing tiers (card_present / card_not_present / amex / keyed — see
// classifyRateCategory) and stamped with rate_category + commission_minor
// (the venue's resolved tier rate applied to the amount). Both recompute on
// every apply, so the backfill re-stamps them idempotently.
// 17 Sep 2026: two debit tiers (card_present_debit, card_not_present_debit)
// are stamped when the event carries additionalData.fundingSource and it pays
// the debit price. Without it the category is today's, never a guess.
//
// BACKFILL: POST .../adyen-webhook?backfill=1 with a SERVICE-ROLE bearer reruns
// every stored adyen_events row (received_at order) through the same parsing
// path. Idempotent by construction (see modKey below); also re-classifies and
// re-stamps commission on every payment. Add &dry=1 to only count
// what it would process.
//
// PER VENUE ENVIRONMENT (7 Sep 2026): Adyen posts BOTH environments to this
// one URL. The notification's top level `live` flag ('true' | 'false') picks
// the secret set: HMAC key, basic auth (the live pair falls back to the test
// pair when unset), and the Checkout host + key for the money modifications
// this receiver makes (tip captures, amount updates). adyen_payments.live and
// merchant_adyen_disputes.live are stamped from the same flag.
//
// PER REGION (8 Sep 2026): the UK and US live accounts are DIFFERENT Adyen
// accounts with their own HMAC keys (ADYEN_LIVE_UK_HMAC_KEY and
// ADYEN_LIVE_US_HMAC_KEY; the unsuffixed ADYEN_LIVE_HMAC_KEY is the UK
// fallback). A notification does not say which account signed it before it
// is verified, so a live item is tried against EVERY configured live region
// key, UK then US (webhookKeysFor), and the region whose key verified is the
// region of record: it is logged, stamped into the ledger row's raw.region,
// and picks the Checkout host + key for any modification made from here. A
// stored event replayed by the backfill carries no region, so the venue's
// own merchant_adyen_accounts.region decides then. A test notification uses
// the one test key.
//
// SECURITY, staged deliberately:
//   - Basic auth: if any webhook pair is set (ADYEN_WEBHOOK_USER/_PASS for
//     test, ADYEN_LIVE_UK_WEBHOOK_USER/_PASS and ADYEN_LIVE_US_WEBHOOK_USER/
//     _PASS for live, the live regions falling back to the test pair),
//     requests must match one of the configured pairs for the notification's
//     environment (Adyen sends the credentials you configure on the webhook).
//   - HMAC: verified per-item via _shared/adyen.ts verifyNotificationItem
//     (same signing recipe this file used to inline). A LIVE notification
//     while NO live region key is set is refused with 503 before anything is
//     stored: the test key never verifies a live item and a live item is
//     never accepted unverified.
//     We VERIFY AND RECORD hmac_valid on every item but do NOT reject yet —
//     ⚠ GO-LIVE TASK: flip REJECT_INVALID_HMAC to true once real test events
//     verify green. Until then an invalid signature is logged LOUDLY below.
//     Never guess-reject during setup: a wrong signing recipe would silently
//     drop every payment notification.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  verifyNotificationItem, cardFromWebhookAdditionalData, resolveAdyenRateCard, commissionForAmount, classifyRateCategory, adyenFetch, checkoutBase,
  adyenConfig, isUnknownColumnError, ADYEN_LIVE_FAIL_CLOSED, webhookKeysFor, webhookAuthPairsFor, adyenAccountForLocation,
  adyenSecretName, ADYEN_REGIONS, adyenRegionForMerchantAccount, type AdyenConfig, type AdyenRegion, type WebhookKeyCandidate,
} from '../_shared/adyen.ts';
import { insertCaptureRow, applyTipToClosedCheck } from '../_shared/tip_capture.ts';
// 15 Oct 2026: ONE rule engine for both sides. The stamp comes from the rules
// read back from Adyen (merchant_adyen_accounts.adyen_rules) after a venue's
// cutover, from the flat legacy charge before it, and from today's path for a
// venue never cut over. src/lib/payments/webhookStamp.test.js is the contract.
import { stampForPayment, restampForAmount, keepExistingStamp, paymentFacts } from '../_shared/adyenRules.js';
// Booking payment gate (10 Sep 2026): the pure covers check and the one
// promote door shared with booking-widget.
import { coveringBookingPayment, stuckPaymentReason } from '../_shared/bookingPayment.js';
import { promotePaidBooking, markPaymentNeedsRefund, loadBookingDue } from '../_shared/bookingPromote.ts';
// 16 Oct 2026 (v5.11.70 host tools): table booking refunds and part refunds.
import { settleBookingRefundEvent, partRefundFromAdyen } from '../_shared/bookingRefund.ts';
import { looksLikeBackendDown } from '../_shared/backendDown.js';
import { giftPurchaseIdFromReference, adyenGiftAmountOk } from '../_shared/giftAdyenRules.js';
import { expectedCharge } from '../_shared/giftPromo.js';
// v5.11.16: a reader tip the settle could not record is healed from Adyen's own
// AUTHORISATION the moment it lands (see the live money event block below).
import { jobIdFromMerchantReference } from '../_shared/readerTip.js';
import { healReaderTip } from '../_shared/readerTipHeal.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
// The secret set for one notification: its top level live flag decides the
// environment, the region whose HMAC key verified it (or, on a replay, the
// venue's own region) decides WHICH live set. No region known = UK.
const cfgFor = (live: boolean | null | undefined, region: AdyenRegion | null | undefined): AdyenConfig =>
  adyenConfig(live ? 'live' : 'test', region ?? 'UK');
// ARMED 19 Aug (was the go-live task): 51/51 signed events in adyen_events
// verified hmac_valid=true with the shared recipe, so a bad signature is now an
// attack or a key rotation, not a setup doubt — and either must bounce.
const REJECT_INVALID_HMAC = true;   // ⚠ arm before LIVE, after test events verify green

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

// The payments ledger + dispute queue live in the PLATFORM DB (20260801_PLATFORM_adyen_foundation.sql).
const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// valid: null = unverifiable (no key configured on TEST / item carries no
// signature), kept distinct from false so adyen_events.hmac_valid preserves
// the old semantics. `candidates` are the keys for the notification's
// environment (webhookKeysFor: every configured live region key for a live
// item, UK then US; the test key for a test item), tried in order; the one
// that verifies names the region. A LIVE notification with no live key is
// FALSE, never null: the handler refuses the whole notification before this
// runs (503, Adyen retries), and this is the belt to that brace. The test key
// never verifies a live item (it is never among a live item's candidates).
async function hmacOk(item: any, live: boolean, candidates: WebhookKeyCandidate[]): Promise<{ valid: boolean | null; region: AdyenRegion | null }> {
  if (!candidates.length) return { valid: live ? false : null, region: null };
  // v5.11.16 review: a LIVE item with no signature is FALSE, never "unverifiable,
  // accepted" (the header's own rule: a live item is never accepted unverified).
  // Every live event stored so far carried one (read-only SQL, 29 Sep 2026:
  // 742 of 742 live AUTHORISATION, REFUND and REPORT_AVAILABLE items), so only
  // an unsigned POST is refused. Test items keep the old null.
  if (!item?.additionalData?.hmacSignature) return { valid: live ? false : null, region: null };
  for (const c of candidates) {
    try {
      if (await verifyNotificationItem(item, c.hmacKey)) return { valid: true, region: c.region };
    } catch (e) { console.error('[adyen-webhook] hmac check failed:', (e as Error).message); }
  }
  return { valid: false, region: null };
}

// The region of a venue's own account row (a stored 'EU' reads as 'UK'; no
// row = by the location's currency), for replays that carry no verified
// region. Null when unknown, never a guess that hides a DB error.
async function regionForLocation(locationId: string | null | undefined): Promise<AdyenRegion | null> {
  if (!locationId) return null;
  try { return (await adyenAccountForLocation(platformAdmin, locationId)).region; }
  catch (e) { console.error('[adyen-webhook] region lookup failed:', (e as Error).message); return null; }
}

// The live account a merchant account NAME belongs to (the region whose live
// set names it, else the one region of the live venue rows carrying it), for
// a live item that has no verified region and no venue, and for the pre
// verification "is this region's key even set" check. Null when unknown.
async function regionForMerchant(merchantAccount: unknown): Promise<AdyenRegion | null> {
  try { return await adyenRegionForMerchantAccount(platformAdmin, merchantAccount, true); }
  catch (e) { console.error('[adyen-webhook] merchant account region lookup failed:', (e as Error).message); return null; }
}

// ── Money-event parsing → adyen_payments / merchant_adyen_disputes ──────────
//
// ONE ledger row per PAYMENT, keyed on the original payment's pspReference.
// Modification events (capture/refund/cancel/chargeback…) carry the parent in
// originalReference — they PATCH the parent's row, never mint a sibling.
//
// IDEMPOTENCY: every modification event is identified by
//   modKey = `${eventCode}:${item.pspReference}:${item.success}`
// (each Adyen modification has its OWN pspReference, so two partial refunds
// never share a key while a redelivery of the same refund always does). Keys
// already present in raw.applied_modifications are skipped, which is what makes
// the REFUND `amount_refunded_minor` increment replay-safe and lets the
// backfill rerun the entire event history without double counting.
// AUTHORISATION needs no key, but its re-apply is NOT a plain rewrite: it must
// never shrink a tip-bumped amount (capBumped guard) and never erase a
// successful cancel (wasCancelled guard). Together with the duplicate-CAPTURE
// re-raise above, that pair is what makes ?backfill=1 genuinely idempotent.
//
// KNOWN NARROW RACE: two CONCURRENT deliveries of the SAME refund could both
// read the row before either writes. Adyen retries minutes apart and per-venue
// event rates are low, so this is accepted for Phase 1 (same stance as
// ryft-webhook's delta narrowing).

const PAYMENT_EVENTS = new Set(['AUTHORISATION']);
const MODIFICATION_EVENTS = new Set([
  'CAPTURE', 'CAPTURE_FAILED', 'CANCELLATION', 'REFUND', 'REFUND_FAILED',
  'CHARGEBACK', 'CHARGEBACK_REVERSED', 'NOTIFICATION_OF_CHARGEBACK',
  'SECOND_CHARGEBACK', 'REQUEST_FOR_INFORMATION',
  // v5.7.5 tip-on-receipt: the async outcome of a /amountUpdates tip adjust.
  // On success the capture is kicked from here (see applyTipOnReceiptEvent).
  'AUTHORISATION_ADJUSTMENT',
]);
const CHARGEBACK_EVENTS = new Set([
  'CHARGEBACK', 'CHARGEBACK_REVERSED', 'NOTIFICATION_OF_CHARGEBACK',
  'SECOND_CHARGEBACK', 'REQUEST_FOR_INFORMATION',
]);
export const LEDGER_EVENTS = new Set([...PAYMENT_EVENTS, ...MODIFICATION_EVENTS]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Resolve the venue (PLATFORM location id) for a notification item.
//   1. additionalData.store → merchant_adyen_accounts.store_id (terminal
//      payments send `store=<store_id>` in SaleToAcquirerData, and Adyen echoes
//      it back on the webhook — the strongest signal).
//   2. merchantAccountCode → merchant_adyen_accounts.merchant_account, but ONLY
//      when exactly one venue uses that account (under AfP every venue shares
//      the regional merchant account, so a multi-venue match is ambiguous).
//      Scoped to the notification's ENVIRONMENT (7 Sep 2026): Adyen mirrors
//      merchant account names across test and live, so a test venue and a
//      live venue on the same name must not make each other ambiguous.
//      While the environment column is missing the lookup retries unscoped.
//   3. a matched terminal_jobs row's OPS location → platform locations.ops_location_id.
// Unresolvable → location_id stays null: the payment still exists in the ledger
// and a later backfill replay re-resolves it (the upsert recomputes every time).
async function resolveLocation(item: any, jobOpsLocationId: string | null, live: boolean | null = null): Promise<string | null> {
  try {
    // 0. metadata.location_id: adyen-checkout sends the PLATFORM location id
    //    as payment metadata and Adyen echoes it back (with "Include
    //    Metadata" enabled on the webhook). Ecommerce items never carry
    //    additionalData.store, and the merchant account lookup below stops
    //    resolving at the second venue on the same account (8 Sep 2026).
    const metaLoc = String(item?.additionalData?.['metadata.location_id'] ?? '').trim();
    if (UUID_RE.test(metaLoc)) {
      const { data, error } = await platformAdmin.from('locations').select('id').eq('id', metaLoc).maybeSingle();
      if (error) console.error('[adyen-webhook] metadata location lookup failed:', error.message);
      if (data?.id) return data.id;
    }
    const store = item?.additionalData?.store ? String(item.additionalData.store) : '';
    if (store) {
      const { data, error } = await platformAdmin.from('merchant_adyen_accounts')
        .select('location_id').eq('store_id', store).maybeSingle();
      if (error) console.error('[adyen-webhook] store lookup failed:', error.message);
      if (data?.location_id) return data.location_id;
    }
    const merchant = item?.merchantAccountCode ? String(item.merchantAccountCode) : '';
    if (merchant) {
      const byMerchant = (scoped: boolean) => {
        let q = platformAdmin.from('merchant_adyen_accounts').select('location_id').eq('merchant_account', merchant);
        if (scoped) q = q.eq('environment', live ? 'live' : 'test');
        return q.limit(2);
      };
      let { data, error } = await byMerchant(typeof live === 'boolean');
      if (error && typeof live === 'boolean' && isUnknownColumnError(error)) ({ data, error } = await byMerchant(false));
      if (error) console.error('[adyen-webhook] merchant lookup failed:', error.message);
      if (Array.isArray(data) && data.length === 1 && data[0]?.location_id) return data[0].location_id;
    }
    if (jobOpsLocationId) {
      const { data, error } = await platformAdmin.from('locations')
        .select('id').eq('ops_location_id', jobOpsLocationId).maybeSingle();
      if (error) console.error('[adyen-webhook] ops→platform lookup failed:', error.message);
      if (data?.id) return data.id;
    }
  } catch (e) { console.error('[adyen-webhook] resolveLocation:', (e as Error).message); }
  return null;
}

// Best-effort OPS lookup: the terminal job this payment settled (POS card leg).

// ── A refund that FAILED downstream must un-refund the sale ──────────────────
// v5.7.87. REFUND_FAILED already reverses amount_refunded_minor on the payments
// ledger, but it never touched the sale itself, and the sale is what staff and
// every report read. So a refund Adyen later rejected still showed as refunded:
// the customer was told their money was on its way, the check said done, and
// nobody found out until someone reconciled a statement.
//
// The refund is matched by the reference we minted when we sent it,
// `rf:<refundId>:<legId>` (src/lib/payments/refundMath.js refundReference), so
// the exact refund entry can be found rather than guessing by amount.
//
// The entry is marked failed rather than deleted. A refund that was attempted
// and refused is a thing that happened, and erasing it would leave a customer
// complaint with no record behind it.
// ── Online gift card purchase on Adyen (29 Oct 2026, v5.11.115) ─────────────────────────
// Mirrors ryft-webhook maybeFulfilGift. The purchase row is NOT the proof (it is anon writable
// until Platform file C lands): gift-fulfill asks the ledger row this webhook wrote for the
// reference. A card is never issued for more than Adyen authorised.
async function maybeFulfilGift(purchaseId: string, item: any): Promise<void> {
  const { data: p } = await platformAdmin
    .from('gift_card_purchases')
    .select('*')   // 5.12.229: '*' so promo_code is read when the column exists
    .eq('id', purchaseId)
    .maybeSingle();
  if (!p) { console.error('[adyen-webhook] gift purchase not found', purchaseId); return; }
  if (String(p.processor || '').toLowerCase() !== 'adyen') { console.error('[adyen-webhook] gift purchase is not an Adyen purchase', purchaseId, p.processor); return; }
  if (p.status === 'fulfilled' || p.status === 'fulfilling') return;
  const authorised = Number(item?.amount?.value);
  // 5.12.229: a promo purchase pays less than the card value. The price is worked out again from
  // the promo on the config (_shared/giftPromo.js), never read from the purchase row.
  let want: number | null = Number(p.amount_minor);
  if (p.promo_code) {
    const { data: cfg } = await platformAdmin.from('gift_brand_config').select('*').eq('company_id', p.company_id).maybeSingle();
    want = expectedCharge(p, (cfg as any)?.promos);
  }
  if (want == null || !adyenGiftAmountOk(authorised, want)) {
    console.error('[adyen-webhook] gift amount mismatch, NOT issuing', p.id, authorised, p.amount_minor, p.promo_code || null);
    return;
  }
  await platformAdmin.from('gift_card_purchases')
    .update({ status: 'paid' })
    .eq('id', p.id).eq('status', 'pending');   // never rewind a fulfilling or fulfilled purchase

  let status = 0;
  let body: any = null;
  try {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/gift-fulfill`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`,
      },
      body: JSON.stringify({ purchase_id: p.id }),
    });
    status = r.status;
    body = await r.json().catch(() => null);
  } catch (e) {
    console.error('[adyen-webhook] gift-fulfill error', p.id, (e as Error).message);
  }
  if (status >= 200 && status < 300) return;
  // Left at 'paid': Back Office -> Gift cards -> Online purchases -> Fulfill finishes it, and
  // the success page tells the customer the card is on its way.
  console.error('[adyen-webhook] gift-fulfill did not issue (purchase stays paid)', p.id, status, body);
}

async function unRefundOnFailure(merchantReference: string, reason: string | null) {
  const m = /^rf:([^:]+):/.exec(merchantReference || '');
  if (!m) return;
  const refundId = m[1];
  try {
    const { data: rows } = await admin.from('closed_checks')
      .select('id, refunded, refunds')
      .contains('refunds', JSON.stringify([{ id: refundId }]))
      .limit(1);
    const check = rows?.[0];
    if (!check) return;
    const refunds = (Array.isArray(check.refunds) ? check.refunds : []).map((r: any) =>
      r?.id === refundId
        ? { ...r, failed: true, failedReason: reason || 'Refund refused by the card processor', failedAt: new Date().toISOString() }
        : r);
    // Only the failed entry loses its standing; any OTHER refund on this check
    // that did succeed still counts, so `refunded` is recomputed rather than
    // blanket-cleared.
    const stillRefunded = refunds.some((r: any) => r?.failed !== true && r?.isFullRefund === true);
    await admin.from('closed_checks')
      .update({ refunds, refunded: stillRefunded })
      .eq('id', check.id);
    console.log(`[adyen-webhook] refund ${refundId} failed, sale ${check.id} un-refunded`);
  } catch (e) {
    console.error('[adyen-webhook] could not un-refund the sale:', (e as Error).message);
  }
}

// merchantReference `tj-<job id>` is stamped by adyen-terminal-charge at
// dispatch; payment_session_id carries the pspReference after settle.
/**
 * The job this notification belongs to.
 *
 * THROWS when the LOOKUP ITSELF FAILED, and that is the point. Until 22 Sep 2026
 * every read here was wrapped in a try/catch that returned null, so a lookup
 * that TIMED OUT was indistinguishable from "no such job". The caller then
 * acknowledged the notification to Adyen, and an acknowledged notification is
 * never resent. In a brownout (the real profile of the 22 Sep stall, where
 * writes succeeded while reads timed out) that is: customer charged, job never
 * settled, no retry, and the sweep that would have caught it running on the same
 * starving database. Money lost quietly, which is the worst kind.
 *
 * Not found is still null. Only a failure to find out throws, and the caller
 * answers 500 so Adyen sends it again.
 */
async function matchTerminalJob(merchantReference: string, paymentPsp: string):
  Promise<{ id: string; closed_check_id: string | null; location_id: string | null; capture_mode?: string | null } | null> {
  const lookupFailed = (error: unknown, where: string) => {
    if (!error) return;
    console.error('[adyen-webhook] terminal_jobs match ' + where + ':', (error as Error)?.message ?? error);
    const thrown: any = new Error('terminal_jobs lookup failed (' + where + '): ' + ((error as Error)?.message ?? 'unknown'));
    thrown.backendDown = true;
    throw thrown;
  };
  if (merchantReference.startsWith('tj-')) {
    const jobId = merchantReference.slice(3);
    if (UUID_RE.test(jobId)) {
      const { data, error } = await admin.from('terminal_jobs')
        .select('id, closed_check_id, location_id, capture_mode').eq('id', jobId).maybeSingle();
      lookupFailed(error, 'by id');
      if (data?.id) return data;
    }
  }
  if (paymentPsp) {
    const { data, error } = await admin.from('terminal_jobs')
      .select('id, closed_check_id, location_id, capture_mode').eq('payment_session_id', paymentPsp).maybeSingle();
    lookupFailed(error, 'by psp');
    if (data?.id) return data;
  }
  return null;
}

function inferChannel(merchantReference: string, hasJob: boolean): string | null {
  if (merchantReference.startsWith('bkpay-')) return 'booking';
  if (merchantReference.startsWith('OL-')) return 'online';   // online-shop orders (v5.7.3)
  if (hasJob || merchantReference.startsWith('tj-') || merchantReference.startsWith('tabhold-')) return 'pos';
  return null;
}

// Postgres 42703 (column does not exist) — the rate-card columns until
// migration 20260821b_adyen_rate_card.sql is hand-applied. The ledger write
// retries without them; the rate reads retry without rate_card.
const isMissingColumn = (msg: unknown) => /does not exist|42703/i.test(String(msg ?? ''));

// ── v5.7.3 payment-type classification → adyen_payments.rate_category ───────
// classifyRateCategory lives in _shared/adyen.ts since 17 Sep 2026 (so node
// can test it). It answers today's four categories line for line as it did
// here, and moves a payment to card_present_debit or card_not_present_debit
// ONLY when Adyen's additionalData.fundingSource says the card pays the debit
// price. No funding source on the event (the setting "Include Funding Source"
// is off on the webhook) means today's category, never a guess.

// Venue tier rates, cached briefly so the backfill loop does not re-read
// platform_settings and the account row for every one of a venue's events.
const tierCache = new Map<string, { at: number; tiers: any }>();
let settingsCache: { at: number; row: any } | null = null;
const TIER_TTL_MS = 60_000;
async function resolveVenueTiers(locationId: string): Promise<any | null> {
  try {
    const hit = tierCache.get(locationId);
    if (hit && Date.now() - hit.at < TIER_TTL_MS) return hit.tiers;
    if (!settingsCache || Date.now() - settingsCache.at >= TIER_TTL_MS) {
      let { data: ps, error } = await platformAdmin.from('platform_settings')
        .select('default_adyen_rate_card, default_adyen_markup_percent, default_adyen_markup_fixed_pence')
        .eq('id', true).maybeSingle();
      if (error && isMissingColumn(error.message)) {
        ({ data: ps, error } = await platformAdmin.from('platform_settings')
          .select('default_adyen_markup_percent, default_adyen_markup_fixed_pence').eq('id', true).maybeSingle());
      }
      if (error) { console.error('[adyen-webhook] settings read failed:', error.message); return null; }
      settingsCache = { at: Date.now(), row: ps ?? {} };
    }
    let { data: acct, error: aErr } = await platformAdmin.from('merchant_adyen_accounts')
      .select('rate_card, markup_percent, markup_fixed_pence').eq('location_id', locationId).maybeSingle();
    if (aErr && isMissingColumn(aErr.message)) {
      ({ data: acct, error: aErr } = await platformAdmin.from('merchant_adyen_accounts')
        .select('markup_percent, markup_fixed_pence').eq('location_id', locationId).maybeSingle());
    }
    if (aErr) { console.error('[adyen-webhook] account rate read failed:', aErr.message); return null; }
    const tiers = resolveAdyenRateCard(acct ?? {}, settingsCache.row);
    tierCache.set(locationId, { at: Date.now(), tiers });
    return tiers;
  } catch (e) {
    console.error('[adyen-webhook] resolveVenueTiers:', (e as Error).message);
    return null;
  }
}

// THE VENUE'S RULES (15 Oct 2026): adyen_rules, rates_live_at and legacy_charge
// from the venue row, cached like the tiers. The three columns arrive with
// 20261015_PLATFORM_adyen_rates_cutover.sql; until then this answers null and
// the stamp is today's, unchanged. Review 15 Oct 2026: a FAILED read is never
// cached (the next event tries again, so a transient outage cannot stamp a
// minute of payments unmarked), and a venue NOT YET cut over is cached for a
// few seconds only, so the moment Peter presses Write the next payment sees
// rates_live_at instead of a stale null for up to a minute.
const rulesCache = new Map<string, { at: number; venue: any }>();
const RULES_PENDING_TTL_MS = 5_000;
async function resolveVenueRules(locationId: string): Promise<any | null> {
  try {
    const hit = rulesCache.get(locationId);
    if (hit) {
      const ttl = hit.venue?.rates_live_at ? TIER_TTL_MS : RULES_PENDING_TTL_MS;
      if (Date.now() - hit.at < ttl) return hit.venue;
    }
    const { data, error } = await platformAdmin.from('merchant_adyen_accounts')
      .select('adyen_rules, rates_live_at, legacy_charge').eq('location_id', locationId).maybeSingle();
    if (error) {
      // A missing column is a steady state until the DDL runs: cached briefly.
      // Any other failure is not cached at all.
      if (isMissingColumn(error.message)) rulesCache.set(locationId, { at: Date.now(), venue: null });
      else console.error('[adyen-webhook] venue rules read failed:', error.message);
      return null;
    }
    const venue = data ?? null;
    rulesCache.set(locationId, { at: Date.now(), venue });
    return venue;
  } catch (e) {
    console.error('[adyen-webhook] resolveVenueRules:', (e as Error).message);
    return null;
  }
}

// ── v5.7.5 TIP ON PRINTED RECEIPT: capture-window side effects ───────────────
// Ops terminal_captures is the ledger of manual-capture auths (US signature
// tip flow). Three events drive it here:
//   AUTHORISATION (success, manual-capture job)  ensure the row exists - the
//     backstop for a charge-fn insert lost to a crash or an events-path settle.
//   AUTHORISATION_ADJUSTMENT  the async verdict on a tip > 20 percent adjust.
//     Success on an 'adjusting' row kicks the REAL capture at the new total
//     (never capture before this confirms - scheme rule). Refusal captures the
//     ORIGINAL amount instead (the sale is never lost to a failed tip) and
//     takes the tip back off the closed check.
//   CAPTURE / CAPTURE_FAILED  settle the row to captured/failed.
// Replay-safe: callers reach this only on non-duplicate events (modKey), the
// row updates are status-guarded, and the capture kick keys are deterministic.
// Best-effort by construction - never throws, never blocks the ack.
// cfg = the notification's environment AND region: every capture /
// amountUpdates below goes to THAT account's Checkout host with THAT key (a
// live payment is never touched with test keys, a US payment never with the
// UK set, and the other way round). cfg null = a LIVE payment whose region is
// unknown: nothing is posted (see `post` below), the row waits for a replay.
async function applyTipOnReceiptEvent(item: any, code: string, rowKey: string, okEvent: boolean, jobId: string | null, cfg: AdyenConfig | null): Promise<void> {
  try {
    if (code === 'AUTHORISATION') {
      if (!okEvent || !jobId) return;
      let j: any = null;
      try {
        const { data } = await admin.from('terminal_jobs')
          .select('id, capture_mode, closed_check_id, location_id, currency, simulated, charge_minor')
          .eq('id', jobId).maybeSingle();
        j = data;
      } catch { return; }   // capture_mode column pre-migration - nothing to do
      if (j?.capture_mode !== 'manual') return;
      const authMinor = Number(item?.amount?.value);
      await insertCaptureRow(admin, {
        jobId: j.id,
        closedCheckId: j.closed_check_id ?? null,
        locationId: j.location_id,
        psp: rowKey,
        merchantAccount: item?.merchantAccountCode ?? null,
        currency: j.currency ?? item?.amount?.currency ?? null,
        authMinor: Number.isFinite(authMinor) ? authMinor : Number(j.charge_minor ?? 0),
        simulated: j.simulated === true,
      });
      return;
    }

    if (!['AUTHORISATION_ADJUSTMENT', 'CAPTURE', 'CAPTURE_FAILED'].includes(code)) return;
    const { data: cap } = await admin.from('terminal_captures')
      .select('*').eq('psp_reference', rowKey).maybeSingle();
    if (!cap) return;   // not a tip-on-receipt payment (bar-tab holds, online, ...)
    const nowIso = new Date().toISOString();
    const cur = String(cap.currency || item?.amount?.currency || 'USD').toUpperCase();
    const merchant = (cap.merchant_account as string | null) ?? (item?.merchantAccountCode ? String(item.merchantAccountCode) : null);
    // Every outbound modification goes to the region of record's host with
    // its key. A LIVE payment with NO region of record (8 Sep 2026: no
    // verified key, no stored region, no venue, a merchant account neither
    // live set names) has cfg null: posting to a guessed UK host would only
    // have Adyen refuse the unknown psp and lose the capture. The throw lands
    // in each site's existing failure path, which leaves the row for the
    // deadline sweep or a replay that can resolve the venue.
    const post = (path: string, body: unknown, idempotencyKey: string) => {
      if (!cfg) throw new Error(`no region of record for this live payment (merchant account ${merchant ?? 'unknown'} matches neither live set): modification skipped, left for a replay`);
      return adyenFetch('POST', `${checkoutBase(cfg)}${path}`, body, { cfg, idempotencyKey });
    };

    if (code === 'AUTHORISATION_ADJUSTMENT') {
      if (cap.status !== 'adjusting') return;   // only an armed adjust reacts - replays and stray adjustments no-op
      if (okEvent) {
        // The bank re-authorised the new total - NOW the capture is safe.
        const amount = Number(cap.final_minor ?? cap.auth_minor);
        if (!merchant) {
          await admin.from('terminal_captures').update({
            error: 'adjustment confirmed but no merchant account known - sweep will capture', updated_at: nowIso,
          }).eq('id', cap.id);
          return;
        }
        // CAS-claim BEFORE the Adyen call (adjusting -> capturing, attempts+1):
        // this webhook and the deadline sweep can never both fire the capture.
        // Losing the race means someone else owns the row - stop silently.
        const prevAttempts = Number(cap.attempts ?? 0);
        const attempt = prevAttempts + 1;
        const { data: claimed } = await admin.from('terminal_captures')
          .update({ status: 'capturing', attempts: attempt, updated_at: nowIso })
          .eq('id', cap.id).eq('status', 'adjusting').eq('attempts', prevAttempts)
          .select('id').maybeSingle();
        if (!claimed) return;
        // Key namespace 'tipcapw' is deliberately DISTINCT from adyen-modify's
        // 'tipcap': if the direct-capture attempt was refused there, reusing
        // its key would make Adyen replay the refusal forever. The attempts
        // salt makes every RETRY a fresh key too.
        let res;
        try {
          res = await post(`/payments/${encodeURIComponent(rowKey)}/captures`,
            { merchantAccount: merchant, amount: { value: amount, currency: cur }, reference: `tipcapw:${cap.id}`.slice(0, 80) },
            `tipcapw:${cap.id}:${amount}:${attempt}`);
        } catch (fe) {
          // Network abort must not strand the row at 'capturing' - put it back
          // to 'adjusting' so the deadline sweep retries at the final amount.
          await admin.from('terminal_captures').update({
            status: 'adjusting',
            error: `post-adjust capture call failed: ${(fe as Error).message}`.slice(0, 500),
            updated_at: new Date().toISOString(),
          }).eq('id', cap.id).eq('status', 'capturing');
          return;
        }
        if (res.ok) {
          await admin.from('terminal_captures')
            .update({ error: null, updated_at: new Date().toISOString() })
            .eq('id', cap.id).eq('status', 'capturing');
          await applyTipToClosedCheck(admin, {
            closedCheckId: cap.closed_check_id, captureId: cap.id, psp: rowKey,
            tipMinor: 0, legFlag: 'capturing',
          });
        } else {
          // The adjustment stood; only the capture call bounced. Back to
          // 'adjusting' - the deadline sweep retries at the same final amount.
          await admin.from('terminal_captures').update({
            status: 'adjusting',
            error: `post-adjust capture refused (adyen ${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`,
            updated_at: new Date().toISOString(),
          }).eq('id', cap.id).eq('status', 'capturing');
        }
      } else {
        // Adjust REFUSED (wallets and most debit cards do not support it).
        // Capture the ORIGINAL amount so the sale is never lost, mark the tip
        // failed, and take the tip back off the closed check.
        const tip = Number(cap.tip_minor ?? 0);
        const authAmount = Number(cap.auth_minor);
        const errNote = `tip adjustment refused (${item?.reason ?? 'no reason given'}) - captured the original amount, tip NOT charged`;
        // Same CAS discipline as the success arm: claim BEFORE the Adyen call,
        // and only the winner reverts the tip - exactly once.
        const prevAttempts = Number(cap.attempts ?? 0);
        const attempt = prevAttempts + 1;
        const { data: claimed } = await admin.from('terminal_captures')
          .update({ status: 'capturing', attempts: attempt, updated_at: nowIso })
          .eq('id', cap.id).eq('status', 'adjusting').eq('attempts', prevAttempts)
          .select('id').maybeSingle();
        if (!claimed) return;
        let captured = false;
        if (merchant) {
          try {
            const res = await post(`/payments/${encodeURIComponent(rowKey)}/captures`,
              { merchantAccount: merchant, amount: { value: authAmount, currency: cur }, reference: `tipcapw:${cap.id}`.slice(0, 80) },
              `tipcapw:${cap.id}:${authAmount}:${attempt}`);
            captured = res.ok;
            if (!res.ok) console.error('[adyen-webhook] fallback capture at auth refused:', res.status, JSON.stringify(res.data).slice(0, 200));
          } catch (fe) {
            console.error('[adyen-webhook] fallback capture at auth threw:', (fe as Error).message);
          }
        }
        await admin.from('terminal_captures').update({
          // 'pending' fallback keeps the row in the sweep's net: final_minor is
          // reset to the auth amount (and tip_minor cleared - the tip is being
          // reverted off the check right below), so the sweep captures exactly
          // the plain auth.
          status: captured ? 'capturing' : 'pending',
          final_minor: authAmount,
          tip_minor: null,
          error: errNote,
          updated_at: new Date().toISOString(),
        }).eq('id', cap.id).eq('status', 'capturing');
        await applyTipToClosedCheck(admin, {
          closedCheckId: cap.closed_check_id, captureId: cap.id, psp: rowKey,
          tipMinor: tip > 0 ? -tip : 0,
          legFlag: captured ? 'capturing' : 'pending',
          tipError: errNote,
        });
      }
      return;
    }

    // CAPTURE / CAPTURE_FAILED
    const failed = code === 'CAPTURE_FAILED' || !okEvent;
    if (!failed) {
      await admin.from('terminal_captures')
        .update({ status: 'captured', updated_at: nowIso })
        .eq('id', cap.id).in('status', ['pending', 'adjusting', 'capturing']);
      await applyTipToClosedCheck(admin, {
        closedCheckId: cap.closed_check_id, captureId: cap.id, psp: rowKey,
        tipMinor: 0, legFlag: 'captured',
      });
    } else {
      // CAPTURE FAILED - whatever tip was applied never charged. Mirror the
      // adjustment-refusal branch: take the applied tip back OFF the closed
      // check, reset the row's money to the plain auth (final_minor = auth,
      // tip_minor cleared), and mark it failed. A retry from History then
      // applies a FRESH tip exactly once, and the deadline sweep can still
      // rescue the sale at the auth amount if nobody retries.
      //
      // Replay-safe twice over: the modKey guard already blocks duplicate
      // deliveries before this runs, and the status-guarded update below
      // reverts ONLY when THIS event actually moved the row to 'failed'
      // (a CAPTURE success=false followed by its CAPTURE_FAILED sibling has
      // two different modKeys - the second finds the row already failed and
      // must never revert the tip twice).
      const tip = Number(cap.tip_minor ?? 0);
      // v5.7.10 - LIVE-OBSERVED on this account (20 Aug, the £20+£4 tip): a
      // capture ABOVE the auth is ACCEPTED at request time and refused HERE,
      // asynchronously, with "Insufficient balance on payment" - the wording
      // for overcapture-not-enabled. The request-time fallback in adyen-modify
      // never sees it, so the fallback must live in this branch: re-authorise
      // the new total with the bank (amountUpdates) and let the
      // AUTHORISATION_ADJUSTMENT success arm above kick the capture. ONE-SHOT:
      // never falls back when a successful adjustment already applied for this
      // psp (then a same-worded failure is genuine and must revert), so the
      // adjust -> capture -> fail -> adjust loop is impossible.
      const reasonTxt = String(item?.reason ?? '');
      const finalM = Number(cap.final_minor ?? cap.auth_minor);
      const authM = Number(cap.auth_minor);
      const overcaptureShaped = /insufficient balance|overcapture|over-capture|exceed|higher than|greater than/i.test(reasonTxt);
      if (overcaptureShaped && tip > 0 && finalM > authM && merchant) {
        let alreadyAdjusted = false;
        try {
          const { data: parent } = await platformAdmin.from('adyen_payments')
            .select('raw').eq('psp_reference', rowKey).maybeSingle();
          const mods: string[] = Array.isArray((parent?.raw as any)?.applied_modifications) ? (parent!.raw as any).applied_modifications : [];
          alreadyAdjusted = mods.some((m) => String(m).startsWith('AUTHORISATION_ADJUSTMENT:') && String(m).endsWith(':true'));
        } catch { /* unreadable parent = assume not adjusted; the one-shot still holds via applied_modifications next time */ }
        if (!alreadyAdjusted) {
          const prevAttempts = Number(cap.attempts ?? 0);
          const attempt = prevAttempts + 1;
          const { data: claimed } = await admin.from('terminal_captures')
            .update({ status: 'adjusting', attempts: attempt, updated_at: nowIso })
            .eq('id', cap.id).in('status', ['pending', 'capturing']).eq('attempts', prevAttempts)
            .select('id').maybeSingle();
          if (!claimed) return;   // someone else owns the row - stop silently
          let adj;
          try {
            adj = await post(`/payments/${encodeURIComponent(rowKey)}/amountUpdates`,
              { merchantAccount: merchant, amount: { value: finalM, currency: cur }, industryUsage: 'delayedCharge', reference: `tipadjw:${cap.id}`.slice(0, 80) },
              `tipadjw:${cap.id}:${finalM}:${attempt}`);
          } catch (fe) {
            adj = { ok: false, status: 0, data: { message: (fe as Error).message } };
          }
          if (adj.ok) {
            await admin.from('terminal_captures').update({
              error: 'direct capture refused (overcapture not enabled) - re-authorising the new total with the bank',
              updated_at: new Date().toISOString(),
            }).eq('id', cap.id).eq('status', 'adjusting');
            await applyTipToClosedCheck(admin, {
              closedCheckId: cap.closed_check_id, captureId: cap.id, psp: rowKey,
              tipMinor: 0, legFlag: 'adjusting',
            });
            return;   // the AUTHORISATION_ADJUSTMENT webhook takes it from here
          }
          // The adjust request itself bounced - restore and fall through to the
          // normal revert-to-failed below (fresh read keeps the CAS numbers right).
          await admin.from('terminal_captures').update({ status: 'capturing', updated_at: new Date().toISOString() })
            .eq('id', cap.id).eq('status', 'adjusting');
          cap.attempts = attempt;
        }
      }
      const err = `capture failed at Adyen (${item?.reason ?? 'no reason given'})${tip > 0 ? ' - tip reverted, NOT charged' : ''}`;
      const { data: nowFailed } = await admin.from('terminal_captures')
        .update({ status: 'failed', final_minor: Number(cap.auth_minor), tip_minor: null, error: err, updated_at: nowIso })
        .eq('id', cap.id).in('status', ['pending', 'adjusting', 'capturing'])
        .select('id').maybeSingle();
      if (nowFailed) {
        await applyTipToClosedCheck(admin, {
          closedCheckId: cap.closed_check_id, captureId: cap.id, psp: rowKey,
          tipMinor: tip > 0 ? -tip : 0, legFlag: 'failed', tipError: err,
        });
      }
    }
  } catch (e) { console.error('[adyen-webhook] tip-on-receipt apply:', (e as Error).message); }
}

// Apply ONE money event to the ledger (and, for the chargeback family, the
// dispute queue). NEVER throws — the raw event is already durable; a bug here
// costs a log line and a later replay, not an event.
// `live` is the notification's top level flag (null when a stored event has
// no record of it); it stamps adyen_payments.live / merchant_adyen_disputes.live
// and picks the config every outbound modification uses. `region` is the
// region whose HMAC key verified the notification (null on a replay or an
// unsigned test item); with none, the venue's own row decides, else UK.
async function applyMoneyEvent(item: any, live: boolean | null = null, region: AdyenRegion | null = null): Promise<'applied' | 'duplicate' | 'skipped' | 'failed' | 'unavailable'> {
  try {
    const code = String(item?.eventCode || '');
    if (!LEDGER_EVENTS.has(code)) return 'skipped';
    const isModification = MODIFICATION_EVENTS.has(code);
    const okEvent = String(item?.success) === 'true';
    const itemPsp = item?.pspReference ? String(item.pspReference) : '';
    // Row key = the ORIGINAL payment's pspReference. Modifications point at the
    // parent via originalReference (falling back to their own psp when Adyen
    // omits it — some CHARGEBACK notifications reuse the payment psp directly).
    const rowKey = isModification ? String(item?.originalReference || itemPsp) : itemPsp;
    if (!rowKey) { console.error('[adyen-webhook] money event with no psp — skipped', code); return 'skipped'; }

    const LEDGER_READ_COLS = 'psp_reference, location_id, amount_minor, currency, amount_refunded_minor, success, channel, card, merchant_reference, merchant_account, store, matched_terminal_job, matched_closed_check, rate_category, raw';
    // capture_required (20260826) decides whether a smaller CAPTURE shrinks a
    // hold. Retried without it so the ledger read never breaks on its account.
    // fee_rule and fee_refund_policy (20261015) ride on the first try: the CAPTURE
    // restamp needs to know which rule stamped the row, and the AUTHORISATION
    // replay must not demote a stamp (keepExistingStamp reads commission_minor
    // and captured_at too).
    let { data: existing, error: readErr } = await platformAdmin.from('adyen_payments')
      .select(`${LEDGER_READ_COLS}, capture_required, commission_minor, captured_at, fee_rule, fee_refund_policy`)
      .eq('psp_reference', rowKey).maybeSingle();
    if (readErr && isMissingColumn(readErr.message)) {
      ({ data: existing, error: readErr } = await platformAdmin.from('adyen_payments')
        .select(`${LEDGER_READ_COLS}, capture_required, commission_minor, captured_at`).eq('psp_reference', rowKey).maybeSingle());
    }
    if (readErr && isMissingColumn(readErr.message)) {
      ({ data: existing, error: readErr } = await platformAdmin.from('adyen_payments')
        .select(LEDGER_READ_COLS).eq('psp_reference', rowKey).maybeSingle());
    }
    if (readErr) {
      console.error('[adyen-webhook] ledger read failed:', readErr.message);
      // Could not READ is not the same as could not apply: if we ack this, Adyen
      // never sends it again (22 Sep 2026).
      return looksLikeBackendDown(readErr) ? 'unavailable' : 'failed';
    }

    const raw: Record<string, any> = (existing?.raw && typeof existing.raw === 'object') ? { ...existing.raw } : {};
    const applied: string[] = Array.isArray(raw.applied_modifications) ? [...raw.applied_modifications] : [];

    const modKey = `${code}:${itemPsp}:${okEvent}`;
    if (isModification) {
      if (applied.includes(modKey)) {
        // A duplicate successful CAPTURE above the stored amount re-applies its
        // bump. Idempotent, it only ever raises, and it touches nothing else,
        // so a backfill that replayed the AUTHORISATION first (flattening the
        // tip bump) heals the row when the CAPTURE replays after it.
        // 11 Sep 2026: the same repair lowers a hold captured below its hold,
        // and stamps raw.captured_minor on a row captured before it existed.
        const capMinor = Number(item?.amount?.value);
        if (code === 'CAPTURE' && okEvent && Number.isFinite(capMinor) && existing?.amount_minor != null) {
          const stored = Number(existing.amount_minor);
          const holdRow = (existing as any)?.capture_required === true;
          const moveAmount = capMinor > stored || (holdRow && capMinor < stored);
          const stampCaptured = Number(raw.captured_minor) !== capMinor;
          if (moveAmount || stampCaptured) {
            const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
            if (moveAmount) {
              patch.amount_minor = capMinor;
              const rc = (existing as any)?.rate_category as string | null;
              const loc = existing?.location_id ?? null;
              if (rc && loc) {
                const tiers = await resolveVenueTiers(loc);
                const todayFee = tiers ? commissionForAmount(capMinor, tiers[rc]) : null;
                // 15 Oct 2026: the SAME rule the row was stamped with (webhookStamp.test.js).
                const re = restampForAmount({ ...(existing as Record<string, unknown>), raw }, capMinor, String(item?.eventDate ?? new Date().toISOString()), await resolveVenueRules(loc), todayFee, tiers);
                patch.commission_minor = re.commission_minor;
                patch.fee_rule = re.fee_rule ?? null;
                patch.fee_refund_policy = re.fee_refund_policy ?? null;
                if (re.rate_category) patch.rate_category = re.rate_category;
              }
            }
            if (stampCaptured) patch.raw = { ...raw, captured_minor: capMinor };
            let { error: fixErr } = await platformAdmin.from('adyen_payments').update(patch).eq('psp_reference', rowKey);
            if (fixErr && isMissingColumn(fixErr.message) && ('fee_rule' in patch || 'fee_refund_policy' in patch)) {
              delete patch.fee_rule; delete patch.fee_refund_policy;
              ({ error: fixErr } = await platformAdmin.from('adyen_payments').update(patch).eq('psp_reference', rowKey));
            }
            if (fixErr) console.error('[adyen-webhook] duplicate-capture repair failed:', fixErr.message, rowKey);
          }
        }
        return 'duplicate';
      }
      applied.push(modKey);
      raw.applied_modifications = applied;
      raw.last_modification = item;
    } else {
      raw.authorisation = item;
    }

    // The PAYMENT'S merchant reference. On modification events Adyen's
    // merchantReference is the MODIFICATION'S own reference (e.g. adyen-modify's
    // `refund:<psp>:<amount>`), which must never clobber the parent's — the
    // `tj-<job>` linkage and merchant_reference index live on the parent's.
    const merchantReference = isModification
      ? String(existing?.merchant_reference ?? '')
      : String(item?.merchantReference ?? '');
    const job = await matchTerminalJob(merchantReference, rowKey);
    const location_id = existing?.location_id ?? await resolveLocation(item, job?.location_id ?? null, live);
    // The region of record: the key that verified this notification, else
    // the one already stamped on the row, else the venue's own row. It picks
    // the Checkout host + key for any modification made below and is kept on
    // the ledger row (raw.region) so a later replay and the reseller invoice
    // can tell the UK account from the US one.
    const regionOfRecord: AdyenRegion | null = region
      ?? (ADYEN_REGIONS.includes(raw.region) ? raw.region as AdyenRegion : null)
      ?? await regionForLocation(location_id)
      // 8 Sep 2026: no venue either (a backfill replay, an unsigned item):
      // the merchant account names the live account when either live set or
      // one region's live venue rows carry it.
      ?? (live ? await regionForMerchant(item?.merchantAccountCode) : null);
    if (regionOfRecord) raw.region = regionOfRecord;
    // The config every outbound modification below uses. A LIVE item whose
    // region is STILL unknown gets none: cfgFor would default to the UK set
    // and post a US payment's capture to the UK host, where Adyen refuses the
    // unknown psp and the capture is lost. The ledger row is still written;
    // the modification is skipped loudly and left for a replay with a venue.
    const cfg: AdyenConfig | null = (live && !regionOfRecord) ? null : cfgFor(live, regionOfRecord);
    if (!cfg) console.error(`[adyen-webhook] ⚠ live ${code} ${rowKey} has no region of record (merchant account ${item?.merchantAccountCode ?? 'unknown'}, venue ${location_id ?? 'unresolved'}): no outbound modification will be made from this event`);

    const amountMinor = Number(item?.amount?.value);
    const currency = item?.amount?.currency ? String(item.amount.currency) : null;
    const channel = existing?.channel ?? inferChannel(merchantReference, !!job);

    const row: Record<string, unknown> = {
      psp_reference: rowKey,
      merchant_reference: merchantReference || null,
      merchant_account: item?.merchantAccountCode ?? existing?.merchant_account ?? null,
      store: item?.additionalData?.store ?? existing?.store ?? null,
      location_id,
      channel,
      matched_terminal_job: existing?.matched_terminal_job ?? job?.id ?? null,
      matched_closed_check: existing?.matched_closed_check ?? job?.closed_check_id ?? null,
      amount_refunded_minor: Number(existing?.amount_refunded_minor ?? 0),
      raw,
      updated_at: new Date().toISOString(),
    };
    // Environment stamp (migration 20260907_PLATFORM_adyen_environment.sql).
    // Only when the flag is KNOWN: omitting the key preserves the DB value on
    // a replay of an event whose flag was not recorded.
    if (typeof live === 'boolean') row.live = live;

    if (!isModification) {
      // AUTHORISATION — the payment itself. Sets the money + card facts.
      // NEVER SHRINK on replay: if a successful CAPTURE already bumped this row
      // above the auth amount (US tip on receipt), a redelivered AUTHORISATION
      // or a ?backfill=1 replay must not flatten it back to the pre-tip amount.
      // The CAPTURE replay would then be a modKey duplicate and the tip would be
      // gone from the ledger, and from the FranPOS invoice, forever. Paired with
      // the re-raise in the duplicate path above, this makes backfill idempotent.
      // 11 Sep 2026: NEVER UN-SHRINK either. A hold captured below its hold
      // (capture_required) keeps the captured amount, not the hold.
      const authAmt = Number.isFinite(amountMinor) ? amountMinor : -1;
      const capAdjusted = applied.some((m) => String(m).startsWith('CAPTURE:') && String(m).endsWith(':true'))
        && existing?.amount_minor != null
        && (Number(existing.amount_minor) > authAmt
          || ((existing as any)?.capture_required === true && Number(existing.amount_minor) < authAmt));
      const effAmount = capAdjusted ? Number(existing!.amount_minor) : amountMinor;
      row.amount_minor = Number.isFinite(effAmount) ? effAmount : existing?.amount_minor ?? null;
      row.currency = currency ?? existing?.currency ?? null;
      row.success = okEvent;
      // A redelivered auth must not erase a cancel that already succeeded, or a
      // dead payment re-enters the reseller invoice.
      const wasCancelled = applied.some((m) => String(m).startsWith('CANCELLATION:') && String(m).endsWith(':true'));
      row.last_event_code = wasCancelled ? 'CANCELLATION' : 'AUTHORISATION';
      // Bucket the payment in the month it was AUTHORISED, not the month its
      // webhook happened to arrive (backfill mints rows at replay time, which
      // would bill an August payment in whatever month the backfill ran).
      const evDate = item?.eventDate ? new Date(String(item.eventDate)) : null;
      if (evDate && !isNaN(evDate.getTime())) row.authorised_at = evDate.toISOString();
      // Manual-capture flow (US tip on receipt): money only moves at CAPTURE,
      // so the reseller statement must not invoice an auth that never captured.
      // Only stamped when known true; omitting the key preserves the DB value.
      // A QR open tab hold (Checkout path, authorisationType PreAuth) is a
      // manual capture too: an uncaptured hold must not be invoiced.
      if ((job as any)?.capture_mode === 'manual' || String(item?.additionalData?.authorisationType ?? '') === 'PreAuth') row.capture_required = true;
      const card = cardFromWebhookAdditionalData(item?.additionalData);
      row.card = card ?? existing?.card ?? null;
      // v5.7.3 — classify the payment into its pricing tier and stamp what we
      // earn on it. Both are RECOMPUTED (never incremented) on every
      // AUTHORISATION apply, which is what makes the ?backfill=1 replay a safe
      // re-stamp after a rate change or a classifier fix.
      const rateCategory = classifyRateCategory(item, channel as string | null);
      row.rate_category = rateCategory;
      row.commission_minor = null;
      if (okEvent && location_id && Number.isFinite(effAmount)) {
        const tiers = await resolveVenueTiers(location_id);
        // effAmount, not amountMinor: a replay on a tip-bumped row must re-stamp
        // commission on the CAPTURED total, or the invoice loses the tip margin.
        row.commission_minor = tiers ? commissionForAmount(effAmount, tiers[rateCategory]) : null;
      }
      // 15 Oct 2026: ONE rule engine for both sides. After the venue's cutover the
      // stamp is the rule Adyen itself applies (read back from Adyen, matched on
      // the card variant and the channel); before it, the flat charge Adyen took
      // (the restatement's own formula, so a replay never undoes it); for a venue
      // never cut over, today's answer above, unchanged. fee_rule says which.
      if (location_id) {
        const venueRules = await resolveVenueRules(location_id);
        const engine = stampForPayment(
          { amountMinor: effAmount, authorisedAt: (row.authorised_at as string | undefined) ?? null, ok: okEvent, facts: paymentFacts(item, channel as string | null) },
          venueRules,
          // 25 Nov 2026: the rate card too, so a venue with no recorded cutover is priced by
          // the rule generator (stampFromRateCard), not the classifier above.
          { rate_category: rateCategory, commission_minor: row.commission_minor, tiers: await resolveVenueTiers(location_id) },
        );
        // Review 15 Oct 2026: a replay never demotes a row already stamped under
        // the new scheme (an unmarked answer when the venue row could not be
        // read, or the legacy answer on a hold captured under the new profile).
        const stamped = keepExistingStamp(existing as Record<string, unknown> | null, engine, venueRules);
        row.rate_category = stamped.rate_category;
        row.commission_minor = stamped.commission_minor;
        row.fee_rule = stamped.fee_rule;
        row.fee_refund_policy = stamped.fee_refund_policy;
      }
    } else {
      // Modifications never rewrite the payment amount or its success flag —
      // a failed refund is not a failed payment. They move last_event_code
      // (failed attempts land as their *_FAILED code) and, for refunds, the
      // cumulative amount_refunded_minor.
      row.amount_minor = existing?.amount_minor ?? null;
      row.currency = existing?.currency ?? currency;
      row.success = existing?.success ?? null;
      // v5.7.5 tip-on-receipt: a CAPTURE larger than the authorised amount is
      // the tip landing (overcapture / post-adjust capture). The payment's
      // true value is what was CAPTURED, so bump amount_minor and recompute
      // what we earn at the SAME tier (rate_category unchanged by contract).
      // 11 Sep 2026: a hold (capture_required) captured for LESS than it held
      // (a QR open tab closed below its hold) is the mirror case. Only the
      // captured money moved, so amount_minor drops to it and the venue fee is
      // restamped at the same tier. raw.captured_minor records what the
      // capture took, so a venue screen can tell a hold's real amount is known
      // (src/lib/payments/venueFees.js). Captures are one per payment here
      // (tab_capture, hold_capture, the capture sweep), so the last successful
      // capture is the captured amount. Replay safe: a duplicate CAPTURE
      // returns above (and repairs), and an AUTHORISATION replay keeps the
      // captured amount (capAdjusted).
      if (code === 'CAPTURE' && okEvent) {
        row.captured_at = new Date().toISOString();
        if (Number.isFinite(amountMinor)) raw.captured_minor = amountMinor;
      }
      const isHold = (existing as any)?.capture_required === true;
      if (code === 'CAPTURE' && okEvent && Number.isFinite(amountMinor)
          && existing?.amount_minor != null
          && (amountMinor > Number(existing.amount_minor) || (isHold && amountMinor < Number(existing.amount_minor)))) {
        row.amount_minor = amountMinor;
        const rc = (existing as any)?.rate_category as string | null;
        let restamped: number | null = null;
        if (rc && location_id) {
          const tiers = await resolveVenueTiers(location_id);
          if (tiers) restamped = commissionForAmount(amountMinor, tiers[rc]);
        }
        // ALWAYS stamp the column on the bump path. If the tier read failed we
        // write null (= unrated), so the reseller statement excludes and FLAGS
        // the payment instead of silently billing the stale pre-tip commission
        // beside the post-tip amount.
        row.commission_minor = restamped;
        // 15 Oct 2026: at the SAME rule the row was stamped with; a hold captured
        // after the cutover is charged by Adyen under the new profile, so the
        // capture instant decides for a row with no rule yet (webhookStamp.test.js).
        if (location_id) {
          const re = restampForAmount({ ...(existing as Record<string, unknown>), raw }, amountMinor, String(item?.eventDate ?? row.captured_at ?? new Date().toISOString()), await resolveVenueRules(location_id), restamped, await resolveVenueTiers(location_id));
          row.commission_minor = re.commission_minor;
          row.fee_rule = re.fee_rule ?? null;
          row.fee_refund_policy = re.fee_refund_policy ?? null;
          if (re.rate_category) row.rate_category = re.rate_category;
        }
      }
      if (code === 'REFUND' && okEvent && Number.isFinite(amountMinor)) {
        row.amount_refunded_minor = Number(existing?.amount_refunded_minor ?? 0) + amountMinor;
      } else if (code === 'REFUND_FAILED' && okEvent && Number.isFinite(amountMinor)
        && applied.includes(`REFUND:${itemPsp}:true`)) {
        // A refund we previously counted has failed downstream — take it back.
        row.amount_refunded_minor = Math.max(0, Number(existing?.amount_refunded_minor ?? 0) - amountMinor);
      }
      // ...and the SALE has to be corrected too, not just the ledger. Fire and
      // forget: the webhook must still acknowledge to Adyen either way, or they
      // retry a notification we already handled.
      if (code === 'REFUND_FAILED' || (code === 'REFUND' && !okEvent)) {
        unRefundOnFailure(String(item?.merchantReference ?? ''), item?.reason ?? null)
          .catch(() => {});
      }
      row.last_event_code =
        (code === 'REFUND' && !okEvent) ? 'REFUND_FAILED'
        : (code === 'CAPTURE' && !okEvent) ? 'CAPTURE_FAILED'
        // A REFUSED cancel means the payment STANDS and settles. Stamping it
        // 'CANCELLATION' made a live payment vanish from the reseller invoice.
        : (code === 'CANCELLATION' && !okEvent) ? 'CANCELLATION_FAILED'
        : code;
    }

    let { error: upErr } = await platformAdmin.from('adyen_payments')
      .upsert(row, { onConflict: 'psp_reference' });
    // 20261015: fee_rule and fee_refund_policy first, on their own, so a deploy
    // before that DDL loses only the marker and keeps every older column.
    if (upErr && isMissingColumn(upErr.message) && ('fee_rule' in row || 'fee_refund_policy' in row)) {
      delete row.fee_rule;
      delete row.fee_refund_policy;
      ({ error: upErr } = await platformAdmin.from('adyen_payments').upsert(row, { onConflict: 'psp_reference' }));
    }
    if (upErr && isMissingColumn(upErr.message)
        && ('rate_category' in row || 'commission_minor' in row
          || 'authorised_at' in row || 'capture_required' in row || 'captured_at' in row || 'live' in row)) {
      // Migrations 20260821b / 20260826 / 20260907 not applied yet. The ledger
      // write must never break while a deploy precedes its hand-applied DDL.
      delete row.rate_category;
      delete row.commission_minor;
      delete row.authorised_at;
      delete row.capture_required;
      delete row.captured_at;
      delete row.live;
      ({ error: upErr } = await platformAdmin.from('adyen_payments').upsert(row, { onConflict: 'psp_reference' }));
    }
    if (upErr) {
      console.error('[adyen-webhook] ledger upsert failed:', upErr.message, rowKey);
      return looksLikeBackendDown(upErr) ? 'unavailable' : 'failed';
    }

    // ── Online gift card purchase (29 Oct 2026, v5.11.115) ───────────────────
    // merchantReference `gift:<purchase id>` (gift-checkout-session) on a successful
    // AUTHORISATION: the card is issued by THIS webhook, never by the browser (same rule as
    // stripe-webhook-connect and ryft-webhook). Runs after the ledger upsert so gift-fulfill
    // can prove the money against the row just written. Never blocks the acknowledgement.
    if (!isModification && code === 'AUTHORISATION' && okEvent) {
      const giftId = giftPurchaseIdFromReference(merchantReference);
      if (giftId) await maybeFulfilGift(giftId, item).catch((e) => console.error('[adyen-webhook] gift fulfil failed', giftId, (e as Error)?.message || e));
    }

    // ── v5.7.5 tip-on-receipt capture window (best-effort, never blocks) ─────
    // Runs only on NON-duplicate events (the modKey guard above already
    // returned for replays), so the capture kick can never double-fire.
    await applyTipOnReceiptEvent(item, code, rowKey, okEvent, job?.id ?? existing?.matched_terminal_job ?? null, cfg);

    // ── Food halls part 2 (19 Dec 2026): a hall card payment's capture or cancel settles its
    // food_hall_payments row (written by place_food_hall_order, sent by adyen-checkout
    // hall_settle). Status guarded, so a replay or a stray event changes nothing.
    if (code === 'CAPTURE' || code === 'CAPTURE_FAILED' || code === 'CANCELLATION') {
      const next = code === 'CANCELLATION' ? (okEvent ? 'cancelled' : null) : (code === 'CAPTURE' && okEvent ? 'captured' : 'failed');
      if (next) {
        try {
          const { error: fhErr } = await admin.from('food_hall_payments')
            .update({ status: next, last_error: next === 'failed' ? String(item?.reason || 'capture failed').slice(0, 300) : null, updated_at: new Date().toISOString() })
            .eq('psp_reference', rowKey).in('status', ['to_capture', 'to_cancel', 'capture_sent', 'cancel_sent', 'settling']);
          if (fhErr && !/food_hall_payments/.test(fhErr.message || '')) console.error('[adyen-webhook] food hall row:', fhErr.message);
          // The ledger's fee for a hall payment is what the venues' own rate cards took through
          // the splits (hall_settle saved them), not the hall site's rate on the whole payment.
          if (next === 'captured') {
            const { data: fh } = await admin.from('food_hall_payments').select('splits').eq('psp_reference', rowKey).maybeSingle();
            const shares = Array.isArray((fh as any)?.splits?.shares) ? (fh as any).splits.shares : null;
            if (shares) {
              const fee = shares.reduce((a: number, x: any) => a + (Number(x?.fee_minor) || 0), 0);
              const { error: cErr } = await platformAdmin.from('adyen_payments').update({ commission_minor: fee }).eq('psp_reference', rowKey);
              if (cErr) console.error('[adyen-webhook] food hall fee stamp:', cErr.message);
            }
          }
        } catch (e) { console.error('[adyen-webhook] food hall row:', (e as Error)?.message); }
      }
    }

    // ── Chargeback family → dispute queue (model: ryft-webhook Dispute.*) ────
    if (CHARGEBACK_EVENTS.has(code)) {
      const ad = item?.additionalData ?? {};
      // Adyen carries the defense deadline in additionalData when there is one.
      const defenseRaw = ad['defensePeriodEndsAt'] ?? ad['defensePeriodEndsDate'] ?? null;
      let respond_by: string | null = null;
      if (defenseRaw) { const d = new Date(String(defenseRaw)); if (!isNaN(d.getTime())) respond_by = d.toISOString(); }
      const status =
        code === 'CHARGEBACK_REVERSED' ? 'won'
        : code === 'SECOND_CHARGEBACK' ? 'lost'
        : code === 'REQUEST_FOR_INFORMATION' ? 'info_requested'
        : 'open'; // CHARGEBACK / NOTIFICATION_OF_CHARGEBACK
      const dispute: Record<string, unknown> = {
        dispute_psp_reference: itemPsp || rowKey,
        payment_psp_reference: rowKey,
        location_id,
        status,
        reason_code: ad['chargebackReasonCode'] ?? null,
        reason: item?.reason ?? ad['chargebackReason'] ?? null,
        amount_minor: Number.isFinite(amountMinor) ? amountMinor : null,
        currency,
        respond_by,
        raw: item,
        updated_at: new Date().toISOString(),
      };
      if (typeof live === 'boolean') dispute.live = live;
      let { error: dErr } = await platformAdmin.from('merchant_adyen_disputes').upsert(dispute, { onConflict: 'dispute_psp_reference' });
      if (dErr && isMissingColumn(dErr.message) && 'live' in dispute) {
        // 20260907 not applied yet: the dispute must still land.
        delete dispute.live;
        ({ error: dErr } = await platformAdmin.from('merchant_adyen_disputes').upsert(dispute, { onConflict: 'dispute_psp_reference' }));
      }
      if (dErr) console.error('[adyen-webhook] dispute upsert failed:', dErr.message, itemPsp);
    }

    // Heartbeat: the venue's account row shows when Adyen last spoke about it.
    if (location_id) {
      const { error: hbErr } = await platformAdmin.from('merchant_adyen_accounts')
        .update({ last_webhook_at: new Date().toISOString() }).eq('location_id', location_id);
      if (hbErr) console.error('[adyen-webhook] last_webhook_at stamp failed:', hbErr.message);
    }

    return 'applied';
  } catch (e) {
    console.error('[adyen-webhook] applyMoneyEvent failed:', (e as Error).message);
    // A code bug is 'failed' and gets acknowledged, because Adyen would
    // otherwise retry it for ever. A backend that did not answer is
    // 'unavailable' and must NOT be acknowledged: that is money we have not
    // recorded, and the notification is our only copy.
    return ((e as any)?.backendDown === true || looksLikeBackendDown(e)) ? 'unavailable' : 'failed';
  }
}

// ── REPORT_AVAILABLE → settlement report queue + ingest kick (Phase 2) ──────
//
// Adyen announces every generated report with a standard REPORT_AVAILABLE
// webhook: pspReference carries the report FILE NAME and reason carries the
// download URL (both parsed defensively — additionalData.downloadUrl is the
// fallback). The row lands durably in platform adyen_reports first (settlement
// reports 'pending', everything else 'skipped' but still visible), THEN the
// ingest fn is kicked fire-and-forget. A lost kick costs nothing: the queue
// row stays pending and adyen-report-ingest's process_pending sweeps it up.
async function queueReport(item: any, kick = true): Promise<void> {
  try {
    const reason = String(item?.reason ?? '');
    const adUrl = item?.additionalData?.downloadUrl;
    const url = /^https?:\/\//i.test(reason) ? reason
      : (typeof adUrl === 'string' && /^https?:\/\//i.test(adUrl) ? adUrl : null);
    let name = item?.pspReference ? String(item.pspReference) : '';
    if (!name && url) name = url.split('?')[0].split('/').pop() ?? '';
    if (!name) { console.error('[adyen-webhook] REPORT_AVAILABLE with no report name — ignored'); return; }
    const isSettlement = /settlement_detail/i.test(name);
    // Insert-if-new: a webhook redelivery must never reset an ingested/failed row.
    const { error } = await platformAdmin.from('adyen_reports').upsert({
      report_name: name,
      url,
      report_type: isSettlement ? 'settlement_details' : 'other',
      status: isSettlement ? 'pending' : 'skipped',
      raw: item,
    }, { onConflict: 'report_name', ignoreDuplicates: true });
    if (error) {
      // Durable path failed (e.g. 20260820_adyen_fees.sql not applied yet).
      // The raw event is already stored in adyen_events — a backfill replays it.
      console.error('[adyen-webhook] report queue insert failed:', error.message, name);
      return;
    }
    if (!isSettlement || !kick) return;
    // Same service-role kick pattern adyen-terminal-events uses for
    // adyen-terminal-charge; waitUntil keeps it alive past the ack.
    const kickP = fetch(`${SUPABASE_URL}/functions/v1/adyen-report-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ action: 'ingest', report_name: name }),
    }).then(async (r) => {
      if (!r.ok) console.error('[adyen-webhook] report ingest kick returned', r.status, (await r.text()).slice(0, 300));
    }).catch((e) => console.error('[adyen-webhook] report ingest kick failed:', (e as Error).message));
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(kickP); else await kickP;
  } catch (e) {
    console.error('[adyen-webhook] queueReport failed:', (e as Error).message);
  }
}

// ── Backfill: replay stored adyen_events through the money parser ────────────
async function runBackfill(dry: boolean): Promise<Response> {
  const counts = { scanned: 0, money_events: 0, applied: 0, duplicates: 0, failed: 0, reports_queued: 0 };
  const BATCH = 500;
  let from = 0;
  for (;;) {
    const { data: rows, error } = await admin.from('adyen_events')
      .select('id, event_code, raw, live')
      .order('received_at', { ascending: true }).order('id', { ascending: true })
      .range(from, from + BATCH - 1);
    if (error) {
      return new Response(JSON.stringify({ ok: false, error: error.message, ...counts }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (!rows?.length) break;
    for (const row of rows) {
      counts.scanned++;
      const code = String(row.event_code || row.raw?.eventCode || '');
      if (code === 'REPORT_AVAILABLE') {
        // Re-queue without kicking the ingest fn per row — after a backfill the
        // operator runs adyen-report-ingest process_pending once instead.
        counts.reports_queued++;
        if (!dry) await queueReport(row.raw, false);
        continue;
      }
      if (!LEDGER_EVENTS.has(code)) continue;
      counts.money_events++;
      if (dry) continue;
      // The stored row remembers the notification's live flag; replays use it
      // for the stamp and for any modification they kick.
      const res = await applyMoneyEvent(row.raw, typeof row.live === 'boolean' ? row.live : null);
      if (res === 'applied') {
        counts.applied++;
        const { error: pErr } = await admin.from('adyen_events')
          .update({ processed_at: new Date().toISOString() }).eq('id', row.id);
        if (pErr) console.error('[adyen-webhook] backfill processed_at stamp failed:', pErr.message);
      } else if (res === 'duplicate') counts.duplicates++;
      else if (res === 'unavailable') { counts.failed++; console.error('[adyen-webhook] backfill stopping: backend unavailable'); break; }
      else if (res === 'failed') counts.failed++;
    }
    if (rows.length < BATCH) break;
    from += BATCH;
  }
  return new Response(JSON.stringify({ ok: true, dry, ...counts }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('ok', { status: 200 });

  // Backfill arm — service-role bearer ONLY, checked before webhook basic auth
  // (the operator invoking a backfill is not Adyen and has no basic credentials).
  const url = new URL(req.url);
  if (url.searchParams.get('backfill') === '1') {
    const token = (req.headers.get('authorization') ?? '').replace('Bearer ', '').trim();
    if (!SERVICE_ROLE || token !== SERVICE_ROLE) return new Response('unauthorized', { status: 401 });
    return await runBackfill(url.searchParams.get('dry') === '1');
  }

  let body: any;
  try { body = await req.json(); } catch { return new Response('bad json', { status: 400 }); }

  // The notification's environment: top level live 'true' | 'false'. It picks
  // the secret set for basic auth, the HMAC key, the ledger stamp and the
  // Checkout config of any modification made from here.
  const live = String(body?.live) === 'true';

  // Basic auth, when configured on the webhook in the Customer Area. On live
  // ANY configured region pair is accepted (UK, US, then the test pair as
  // the fallback); on test, the test pair. Adyen posts every account here.
  const authPairs = webhookAuthPairsFor(live, 'webhook');
  if (authPairs.length) {
    const got = req.headers.get('authorization') || '';
    const ok = authPairs.some((p) => got === 'Basic ' + btoa(`${p.user}:${p.pass}`));
    if (!ok) return new Response('unauthorized', { status: 401 });
  }

  // FAIL CLOSED on live: a live flagged notification while NO live region HMAC
  // key is set is refused outright, BEFORE anything is stored or applied.
  // Setting one JSON field must never turn the armed HMAC check into
  // "unverifiable, accepted". 503 so Adyen keeps retrying and the
  // notification lands once a key is set.
  const hmacCandidates = webhookKeysFor(live);
  if (live && !hmacCandidates.length) {
    const names = ADYEN_REGIONS.map((r) => adyenSecretName('live', 'hmacKey', r)).join(' or ');
    console.error('[adyen-webhook] live notification refused:', ADYEN_LIVE_FAIL_CLOSED, `(set ${names})`);
    return new Response(ADYEN_LIVE_FAIL_CLOSED, { status: 503 });
  }

  const items = Array.isArray(body?.notificationItems) ? body.notificationItems : [];
  // A live item names its merchant account. When that account belongs to a
  // region whose HMAC key is NOT set (say ADYEN_LIVE_UK_HMAC_KEY is set and
  // the US key is not yet), verification against the other region's key can
  // only fail, and that is a configuration gap, not a forgery: refuse 503
  // (Adyen retries) naming the secret, never 401 'invalid hmac' (8 Sep 2026).
  // The account is matched by name against each live set, then against the
  // live venue rows; an unknown name changes nothing here.
  if (live) {
    const codes = [...new Set(items.map((w: any) => String((w?.NotificationRequestItem ?? w)?.merchantAccountCode ?? '').trim()).filter(Boolean))] as string[];
    for (const code of codes) {
      const named = await regionForMerchant(code);
      if (named && !hmacCandidates.some((c) => c.region === named)) {
        const name = adyenSecretName('live', 'hmacKey', named);
        console.error(`[adyen-webhook] live notification for the ${named} account (${code}) refused: ${ADYEN_LIVE_FAIL_CLOSED} (set ${name})`);
        return new Response(ADYEN_LIVE_FAIL_CLOSED, { status: 503 });
      }
    }
  }
  // Every item in one notification comes from the same account: once a key
  // verifies, that region's key is tried first for the rest.
  let matchedRegion: AdyenRegion | null = null;
  for (const wrap of items) {
    const item = wrap?.NotificationRequestItem ?? wrap;
    if (!item) continue;
    const ordered = matchedRegion
      ? [...hmacCandidates.filter((c) => c.region === matchedRegion), ...hmacCandidates.filter((c) => c.region !== matchedRegion)]
      : hmacCandidates;
    const { valid, region: itemRegion } = await hmacOk(item, live, ordered);
    if (valid === true && itemRegion && itemRegion !== matchedRegion) {
      matchedRegion = itemRegion;
      if (live) console.log(`[adyen-webhook] live notification verified with the ${itemRegion} key`);
    }
    if (valid === false) {
      // LOUD either way — this line is what proves the recipe against real
      // events so REJECT_INVALID_HMAC can be armed for go-live.
      console.error('[adyen-webhook] ⚠ INVALID HMAC on', item.eventCode, item.pspReference,
        REJECT_INVALID_HMAC ? '(rejecting)' : '(accepted — rejection not armed yet)');
    }
    if (REJECT_INVALID_HMAC && valid === false) {
      return new Response('invalid hmac', { status: 401 });
    }
    const { data: stored, error } = await admin.from('adyen_events').insert({
      live,
      event_code: item.eventCode ?? null,
      psp_reference: item.pspReference ?? null,
      merchant_account: item.merchantAccountCode ?? null,
      merchant_reference: item.merchantReference ?? null,
      success: String(item.success) === 'true',
      hmac_present: !!item?.additionalData?.hmacSignature,
      hmac_valid: valid,
      raw: item,
    }).select('id').maybeSingle();
    // Storage failure = do NOT ack; Adyen retries, which is exactly what we want.
    if (error) {
      console.error('[adyen-webhook] store failed:', error.message);
      return new Response('store failed', { status: 500 });
    }

    // ── money events → platform ledger (+ disputes). Best-effort on top of the
    // stored raw row: parse failures log and NEVER block the ack.
    if (LEDGER_EVENTS.has(String(item.eventCode || ''))) {
      const res = await applyMoneyEvent(item, live, live ? matchedRegion : null);
      if (res === 'unavailable') {
        // DO NOT ACKNOWLEDGE. An acknowledged notification is never resent, and
        // this one carries a payment we have not managed to record. 503 tells
        // Adyen to send it again in a few minutes, by which time the database
        // is usually back. (22 Sep 2026: the read path timed out while writes
        // still worked, which is exactly when this is lost silently.)
        console.error('[adyen-webhook] NOT acknowledging: the money event could not be recorded', String(item?.pspReference ?? ''));
        return new Response('backend unavailable, please retry', { status: 503 });
      }
      if ((res === 'applied' || res === 'duplicate') && stored?.id) {
        const { error: pErr } = await admin.from('adyen_events')
          .update({ processed_at: new Date().toISOString() }).eq('id', stored.id);
        if (pErr) console.error('[adyen-webhook] processed_at stamp failed:', pErr.message);
      }
      // v5.11.16 SELF-CORRECT, real time: a reader job the settle PARKED with an
      // amount mismatch (a tip it could not record, R3618) is healed against
      // this very AUTHORISATION, now in the ledger. Only on an applied,
      // successful AUTHORISATION for a 'tj-<uuid>' reference on this live path,
      // never from ?backfill=1 (runBackfill does not come through here), so a
      // replay can never mass heal. Adyen redelivering the same AUTHORISATION
      // simply finds the job already healed (the heal is idempotent). A job
      // still in flight answers not_parked and nothing happens. Under waitUntil
      // and caught, so it can never change the ack.
      if (res === 'applied' && String(item.eventCode || '') === 'AUTHORISATION' && String(item.success) === 'true') {
        const healJobId = jobIdFromMerchantReference(item.merchantReference);
        if (healJobId) {
          const heal = healReaderTip(admin, platformAdmin, healJobId, { trigger: 'webhook' })
            .then((r) => { if (r.outcome !== 'not_parked') console.log('[adyen-webhook] reader tip heal', healJobId, JSON.stringify(r)); })
            .catch((e) => console.error('[adyen-webhook] reader tip heal failed:', (e as Error)?.message));
          // deno-lint-ignore no-explicit-any
          const rt = (globalThis as any).EdgeRuntime;
          if (rt?.waitUntil) rt.waitUntil(heal);
        }
      }
    }

    // ── REPORT_AVAILABLE → queue + kick adyen-report-ingest (Phase 2 fees) ──
    if (String(item.eventCode || '') === 'REPORT_AVAILABLE') {
      await queueReport(item);
      if (stored?.id) {
        const { error: pErr } = await admin.from('adyen_events')
          .update({ processed_at: new Date().toISOString() }).eq('id', stored.id);
        if (pErr) console.error('[adyen-webhook] report processed_at stamp failed:', pErr.message);
      }
    }

    // ── bookings settlement (Phase 5): bkpay-<bookingId>-<kind>[-a<N>] refs ──
    // The ledger row was written at payment time; the webhook is the durable
    // confirmation that settles/corrects it. Idempotent: keyed updates only,
    // and the raw event is already stored above whatever happens here.
    const ref = String(item.merchantReference || '');
    // 16 Oct 2026 (v5.11.70 host tools): a refund asked for from the host stand or Back Office
    // (adyen-modify booking_refund) is its own booking_payments row. Settle THAT row (refunded or
    // failed) and recount the payment it gives back. Matched by its bkrf- reference or by the
    // refund's own psp, so it is found whichever reference Adyen echoes. Best effort, like the
    // block below: the raw event is stored already.
    let bookingRefundHandled = false;
    if (['REFUND', 'REFUND_FAILED', 'REFUNDED_REVERSED'].includes(String(item.eventCode || ''))
        && (ref.startsWith('bkrf-') || ref.startsWith('bkpay-'))) {
      try {
        bookingRefundHandled = await settleBookingRefundEvent(admin, item);
      } catch (e) {
        console.error('[adyen-webhook] booking refund settle failed:', (e as Error).message);
      }
    }
    if (ref.startsWith('bkpay-') && item.pspReference && !bookingRefundHandled) {
      try {
        // Reference parse is for the BOOKING ID (status promote below) only.
        // Old refs have no -a suffix; new ones carry the attempt number.
        const refMatch = ref.match(/^bkpay-(.+)-(hold|deposit|prepay)(?:-a\d+)?$/);
        const bkKind = refMatch ? refMatch[2] : null;
        const okEvent = String(item.success) === 'true';
        const code = String(item.eventCode || '');
        // A stored card token can arrive here rather than on the sync reply.
        const cardToken = item?.additionalData?.['tokenization.storedPaymentMethodId'] || item?.additionalData?.['recurring.recurringDetailReference'] || null;
        let patch: Record<string, unknown> | null = null;
        if (code === 'AUTHORISATION') {
          patch = okEvent
            ? { authorised_at: new Date().toISOString(), psp_reference: item.pspReference, ...(cardToken ? { stored_payment_method_id: cardToken } : {}) }
            : { status: 'failed', refusal_reason: item.reason || 'refused' };
          // capture-on-auth kinds settle to captured on a successful auth
          if (okEvent && (bkKind === 'prepay' || bkKind === 'deposit')) {
            patch.status = 'captured'; patch.captured_at = new Date().toISOString();
          } else if (okEvent) {
            patch.status = 'authorised';
          }
        } else if (code === 'CAPTURE' && okEvent) {
          patch = { status: 'captured', captured_at: new Date().toISOString() };
        } else if (code === 'CANCELLATION' && okEvent) {
          patch = { status: 'cancelled', released_at: new Date().toISOString() };
        } else if (code === 'REFUND' && okEvent) {
          // 16 Oct 2026 (host tools): a PART refund made in Adyen used to mark the whole payment
          // refunded and wipe the rest of the guest's credit. It is now a refund row; only a full
          // refund marks the payment refunded, as before.
          const howMuch = await partRefundFromAdyen(admin, item);
          patch = howMuch === 'part' ? null : { status: 'refunded' };
        }
        // The rows this event settled: what the promote below is allowed to
        // rely on (10 Sep 2026 payment gate: no matched row, no promotion).
        //   freshRows   rows THIS event turned into a success (pending or failed before)
        //   replayRows  rows that were already a success (an Adyen retry, or a
        //               CAPTURE after the sync reply). They may still promote, but
        //               are never flagged for refund: the booking may have been
        //               promoted and seated since.
        const ROW_COLS = 'id, booking_id, kind, amount, currency, status, stored_payment_method_id, refusal_reason';
        let matchedRows: Record<string, unknown>[] = [];
        let freshRows: Record<string, unknown>[] = [];
        let replayRows: Record<string, unknown>[] = [];
        const isAuth = code === 'AUTHORISATION';
        const successPatch = !!patch && (patch.status === 'captured' || patch.status === 'authorised');
        // What the booking owes, read once for this event (insert and promote share it).
        let dueRead: Awaited<ReturnType<typeof loadBookingDue>> | null = null;
        const dueFor = async (id: string) => (dueRead ??= await loadBookingDue(admin, id));
        if (patch) {
          // v5.7.23 - settle by psp_reference (unique index), never by merchant
          // reference: booking_pay stores the sync response's psp on ITS row,
          // so the payment psp matches exactly one attempt. A reference-wide
          // update flipped EVERY attempt for the booking+kind at once (a
          // refused-then-retried card doubled or destroyed the credit).
          // Modifications (CAPTURE/CANCELLATION/REFUND) point at the parent
          // payment via originalReference - same rowKey rule as applyMoneyEvent.
          const settleKey = code === 'AUTHORISATION'
            ? String(item.pspReference)
            : String(item.originalReference || item.pspReference);
          // A success event (or an Adyen retry of one) must never turn money
          // that is already flagged for refund, refunded or cancelled back
          // into a live payment. An AUTHORISATION only settles a row that was
          // still open (pending or failed), so a retry reads as a replay.
          let settleQ = admin.from('booking_payments').update(patch).eq('psp_reference', settleKey);
          if (successPatch) {
            settleQ = isAuth
              ? settleQ.in('status', ['pending', 'failed'])
              : settleQ.not('status', 'in', '(needs_refund,refunded,cancelled)');
          }
          const { data: settledRows } = await settleQ.select(ROW_COLS);
          matchedRows = settledRows || [];
          if (!matchedRows.length) {
            // Async-only flow: the row was inserted before any psp was known.
            // Settle the single MOST RECENT still-open attempt for this
            // reference - never a blanket reference-wide update.
            const { data: cand } = await admin.from('booking_payments')
              .select('id').eq('merchant_reference', ref)
              .in('status', ['pending', 'failed'])
              .order('created_at', { ascending: false }).limit(1);
            if (cand?.length) {
              const { data: candRows } = await admin.from('booking_payments')
                .update(patch).eq('id', cand[0].id).select(ROW_COLS);
              matchedRows = candRows || [];
            }
          }
          if (successPatch && isAuth) {
            freshRows = matchedRows;
            if (!freshRows.length) {
              const { data: known } = await admin.from('booking_payments').select(ROW_COLS).eq('psp_reference', settleKey);
              replayRows = (known || []).filter((r: Record<string, unknown>) => r.status === 'authorised' || r.status === 'captured');
              if (!(known || []).length && refMatch && bkKind) {
                // 10 Sep 2026 review: no ledger row at all (booking_pay's insert
                // failed, or the answer never came back). The money is real, so
                // write the row from the event, then run the same checks. It is
                // never simply dropped.
                const d0 = await dueFor(refMatch[1]);
                const bkRow = d0.booking || null;
                const ev0 = (item?.amount ?? {}) as { value?: unknown; currency?: unknown };
                if (bkRow?.location_id) {
                  const { data: ins, error: insErr } = await admin.from('booking_payments').insert({
                    location_id: bkRow.location_id,
                    booking_id: refMatch[1],
                    kind: bkKind,
                    amount: (Number(ev0.value) || 0) / 100,
                    currency: String(ev0.currency || 'gbp').toLowerCase(),
                    merchant_reference: ref,
                    merchant_account: item.merchantAccountCode || null,
                    ...patch,
                  }).select(ROW_COLS);
                  if (insErr) console.error(`[adyen-webhook] bkpay ${ref}: could not write the missing booking_payments row:`, insErr.message);
                  else freshRows = ins || [];
                } else {
                  console.error(`[adyen-webhook] bkpay ${ref}: no booking_payments row and booking ${refMatch[1]} not readable (${d0.ok ? 'no location' : d0.error})`);
                }
              }
            }
          } else if (successPatch) {
            replayRows = matchedRows;
          }
        }
        // ── the payment gate backstop (10 Sep 2026) ─────────────────────────
        // A booking the widget wrote as 'pending_payment' promotes here when
        // the money confirms async (3DS, Received). It promotes ONLY when a
        // booking_payments row for this booking settled, the event amount
        // covers that row in the same currency, the row covers what the
        // BOOKING owes (loadBookingDue: stored due, its own package and the
        // audit row; a saved card never pays a prepay or deposit), and a hold
        // really saved a card. _shared/bookingPromote.ts decides the rest:
        // pending_payment always; expired only when its tables are still free
        // (no booking, no live till tab); cancelled, no_show, departed and
        // dining never promote. Money from THIS event that cannot secure the
        // booking is marked needs_refund and raised on the activity feed.
        const promoteRows = freshRows.length ? freshRows : replayRows;
        if (successPatch && refMatch && promoteRows.length) {
          const bkId = refMatch[1];
          const fresh = freshRows.length > 0;
          const ev = (item?.amount ?? {}) as { value?: unknown; currency?: unknown };
          const dueRes = await dueFor(bkId);
          const bkRow = (dueRes.booking || null) as Record<string, unknown> | null;
          const guest = (bkRow?.customer ?? null) as Record<string, unknown> | null;
          const ctx = { guestName: guest?.name ? String(guest.name) : null, time: bkRow?.start_time ? String(bkRow.start_time) : null };
          const rowIds = promoteRows.map((r) => String(r.id));
          if (!dueRes.ok) {
            console.error(`[adyen-webhook] bkpay ${ref}: could not settle what booking ${bkId} owes (${dueRes.error}), NOT promoted`);
            const why = stuckPaymentReason({ error: dueRes.error });
            if (fresh && why) await markPaymentNeedsRefund(admin, rowIds, why, ctx);
          } else {
            const cov = coveringBookingPayment({
              rows: promoteRows, bookingId: bkId, due: dueRes.due,
              event: { value: ev.value, currency: ev.currency, storedCard: !!cardToken },
            });
            if (!cov.row) {
              console.error(`[adyen-webhook] bkpay ${ref}: booking ${bkId} NOT promoted (${cov.reason}), event ${String(ev.value)} ${String(ev.currency)}`);
              if (fresh && cov.reason === 'card_not_saved') {
                // Nothing was taken and no card is on file: the attempt failed.
                await admin.from('booking_payments').update({ status: 'failed', refusal_reason: 'Card not saved' })
                  .in('id', rowIds).eq('kind', 'hold');
              } else if (fresh && (cov.reason === 'amount_short' || cov.reason === 'due_not_covered')) {
                await markPaymentNeedsRefund(admin, rowIds, 'the amount paid did not cover what the booking owed', ctx);
              }
            } else {
              const pr = await promotePaidBooking(admin, bkId, String(cov.row.kind));
              if (pr.promoted) {
                // The confirmation was deliberately NOT sent at booking time for
                // pending_payment — fire it now the money is real. Ledger-gated
                // inside booking-reminders, so racing the sync promote is safe.
                fetch(`${SUPABASE_URL}/functions/v1/booking-reminders`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_ROLE}` },
                  body: JSON.stringify({ action: 'confirm', booking_id: bkId }),
                }).catch(() => {});
              } else {
                const why = stuckPaymentReason(pr);
                if (why && fresh) {
                  await markPaymentNeedsRefund(admin, [String(cov.row.id)], why, ctx);
                } else if (!pr.ok) {
                  console.warn(`[adyen-webhook] bkpay ${ref}: booking ${bkId} not promoted (${pr.error || 'refused'}, status ${pr.status})`);
                }
              }
            }
          }
        }
        // A stored card token can arrive on the webhook rather than the sync
        // response — enrich the guest record when we get it.
        const token = item?.additionalData?.['tokenization.storedPaymentMethodId'] || item?.additionalData?.['recurring.recurringDetailReference'];
        const shopper = item?.additionalData?.shopperReference;
        if (token && shopper && code === 'AUTHORISATION' && okEvent) {
          await admin.from('customers').update({ stored_payment_method_id: token, shopper_reference: shopper }).eq('id', shopper);
        }
      } catch (e) {
        // Settlement is best-effort on top of the stored raw event — never
        // block the ack (Adyen would retry forever on a code bug here).
        console.error('[adyen-webhook] bkpay settle failed:', (e as Error).message);
      }
    }
  }

  // Adyen's expected acknowledgement for standard webhooks.
  return new Response(JSON.stringify({ notificationResponse: '[accepted]' }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
});
