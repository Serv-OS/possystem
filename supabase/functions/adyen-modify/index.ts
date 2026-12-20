// supabase/functions/adyen-modify
//
// Post-payment modifications on Checkout v72 (ADYEN_INTEGRATION_PLAN.md Phase 4,
// built ahead of keys): capture (tab close, with tip), cancel (release a hold),
// refund (referenced), adjust (bar-tab step-up via /amountUpdates).
//
// All results are ASYNC at Adyen — success here means "accepted"; the truth
// lands via CAPTURE/REFUND/CANCELLATION webhooks into adyen_payments and the
// closed-check reflection in adyen-webhook. Callers must treat 'received' as
// in-flight, exactly like the Ryft fire-and-forget refund contract.
//
// AUTH (Phase 4, v5.6.79 — the POS refund path has now joined): service role, a
// signed-in BACK OFFICE user with access to the location (user_locations), or a
// PAIRED POS DEVICE at the location (the same devices.device_uid fence
// adyen-terminal-charge uses). See the block above the check for why the device
// arm is required rather than optional.
//
// ⚠️ DEPLOY ME. Edge functions deploy MANUALLY and drift silently. Until this is
// deployed, POS refunds of Adyen sales get 403 and Back Office refunds get 404
// (see the ledger note below) — both now surface as a LOUD failed reversal on the
// check rather than a false success, but no money moves.
//   npx supabase functions deploy adyen-modify --project-ref tbetcegmszzotrwdtqhi --no-verify-jwt

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { adyenConfig, adyenEnvForLocation, checkoutBase, adyenFetch, adyenNotConfiguredMessage, effectiveMerchantAccount } from '../_shared/adyen.ts';
import { applyTipToClosedCheck, isOvercaptureRefusal } from '../_shared/tip_capture.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { refundCheck, refundRowsFor, refundReference, isManagerRole } from '../_shared/bookingHost.js';
import { recomputeRefunded } from '../_shared/bookingRefund.ts';
import { buildHallRefundSplits } from '../_shared/foodHallSplits.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const opsAdmin = createClient(Deno.env.get('SUPABASE_URL') ?? '', SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platformAdmin = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });

// ── FOOD HALLS PART 2 (19 Dec 2026) ─────────────────────────────────────────
// One hall card payment pays several counters (food_hall_payments, Ops). A counter refunds
// only its own part: at most what it was paid less what it already refunded
// (food_hall_refund_claim, claimed BEFORE Adyen and given back if Adyen refuses), taken back
// from its own balance account in the same ratio it was paid out (buildHallRefundSplits).
// Throws on a database error (fail closed); a missing table (SQL not run yet) is not a hall payment.
async function hallPaymentFor(psp: string): Promise<any | null> {
  const { data, error } = await opsAdmin.from('food_hall_payments').select('*').eq('psp_reference', psp).maybeSingle();
  if (error) {
    if (/food_hall_payments/.test(error.message || '') && /does not exist|not find|schema cache/i.test(error.message || '')) return null;
    throw new Error(`food hall lookup failed: ${error.message}`);
  }
  return data ?? null;
}
async function hallShareFor(psp: string, opsLocationId: string): Promise<any | null> {
  let row: any = null;
  try { row = await hallPaymentFor(psp); } catch { return null; }   // in the fence an error means no
  const placed = Array.isArray(row?.placed) ? row.placed : [];
  return placed.some((p: any) => String(p.location_id) === String(opsLocationId)) ? row : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!token) return json({ error: 'unauthorized' }, 401);
  const isServiceRole = token === SERVICE_ROLE;

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body.action ?? '');
  const psp = String(body.psp_reference ?? '');
  const locationId = String(body.location_id ?? '');
  // v5.7.5: 'tip_capture' identifies the payment by `reference` (terminal_captures
  // id OR pspReference), not psp_reference - see the block below the fence.
  // v5.7.8: 'capture_status' is READ ONLY - it identifies by closed_check_id and
  // needs no psp_reference either.
  const isTipCapture = action === 'tip_capture';
  const isCaptureStatus = action === 'capture_status';
  // 16 Oct 2026 (v5.11.70 host tools): 'booking_refund' identifies a table booking's payment by
  // its booking_payments row id, never by a psp the caller sends (see the block below the fence).
  const isBookingRefund = action === 'booking_refund';
  if (!locationId || !['capture', 'cancel', 'refund', 'adjust', 'tip_capture', 'capture_status', 'booking_refund'].includes(action) || (!isTipCapture && !isCaptureStatus && !isBookingRefund && !psp)) {
    return json({ error: "action ('capture'|'cancel'|'refund'|'adjust'|'tip_capture'|'capture_status'|'booking_refund'), psp_reference and location_id required" }, 400);
  }

  // Resolve venue + merchant account (either id space).
  let { data: ploc } = await platformAdmin.from('locations').select('id, ops_location_id').eq('ops_location_id', locationId).maybeSingle();
  if (!ploc) {
    const fb = await platformAdmin.from('locations').select('id, ops_location_id').eq('id', locationId).maybeSingle();
    ploc = fb.data ?? null;
  }
  if (!ploc) return json({ error: 'location not found' }, 404);

  const opsLocationId = ploc.ops_location_id ?? locationId;

  // ── AUTH (Phase 4, v5.6.79) ───────────────────────────────────────────────
  // Service role, OR a Back Office user with access to the venue, OR — new — a
  // PAIRED POS DEVICE at the venue. The header comment above has always promised
  // the POS refund path "joins in Phase 4 with the same device fence
  // adyen-terminal-charge uses"; this is that fence, character for character
  // (devices.device_uid = auth.uid() AND devices.location_id = the venue).
  //
  // It is needed because a till runs on an ANONYMOUS session: its uid is in
  // `devices`, never in `user_locations`, so every POS refund of an Adyen sale
  // was a guaranteed 403. Back Office refunds were already inside the old fence
  // and are unaffected.
  // 16 Oct 2026 (host tools): a booking refund may also come from the bookings HOST STAND, a
  // waitlist_devices row. That arm is checked for booking_refund ONLY, so a host stand can never
  // reach a till refund, a capture or a cancel. A device (till or stand) must also send a
  // manager's PIN; a Back Office login is a manager already.
  let callerIsBoUser = isServiceRole;
  if (!isServiceRole) {
    const { data: u } = await opsAdmin.auth.getUser(token);
    const uid = u?.user?.id;
    if (!uid) return json({ error: 'unauthorized' }, 401);
    const [{ data: ul }, { data: dev }, { data: stand }] = await Promise.all([
      opsAdmin.from('user_locations')
        .select('user_id').eq('user_id', uid).eq('location_id', opsLocationId).maybeSingle(),
      opsAdmin.from('devices')
        .select('id').eq('device_uid', uid).eq('location_id', opsLocationId).maybeSingle(),
      isBookingRefund
        ? opsAdmin.from('waitlist_devices').select('id').eq('device_uid', uid).eq('location_id', opsLocationId).eq('active', true).limit(1).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    if (!ul && !dev && !stand) return json({ error: 'no access to this location' }, 403);
    callerIsBoUser = !!ul;
  }

  // ── v5.7.8 READ action 'capture_status' ────────────────────────────────────
  // History self-heal: a check that closed through the background reconciler can
  // hold a live terminal_captures row whose leg stamping never reached the
  // closed check, so the till sees no tip window at all. This hands the fenced
  // caller the capture rows for one closed check so the client can re-stamp its
  // in-memory legs. STRICTLY READ ONLY: no writes, no adyenFetch, and the query
  // is pinned to the fenced venue so no cross-venue check id can leak rows.
  if (isCaptureStatus) {
    const closedCheckId = String(body.closed_check_id ?? '').trim();
    if (!closedCheckId) return json({ error: 'closed_check_id required' }, 400);
    const { data: rows, error: qErr } = await opsAdmin.from('terminal_captures')
      .select('id, psp_reference, status, auth_minor, tip_minor, final_minor, deadline_at, error, simulated')
      .eq('closed_check_id', closedCheckId)
      .eq('location_id', opsLocationId)
      .order('created_at', { ascending: true });
    if (qErr) return json({ error: qErr.message }, 500);
    return json({ ok: true, captures: rows ?? [] });
  }

  // PER VENUE ENVIRONMENT AND REGION (7 and 8 Sep 2026): the venue's row
  // (environment + region) picks the secret set and the Checkout host for
  // every modification below. A live venue without its region's live keys
  // fails closed. Resolved AFTER the auth fence and the read only action
  // above, so an unauthorised caller learns nothing about a venue's
  // environment or key state from the 503 / 500 text.
  let cfg;
  try {
    const target = await adyenEnvForLocation(platformAdmin, ploc.id);   // { env, region }
    cfg = adyenConfig(target);
  } catch (e) { return json({ error: (e as Error).message }, 500); }
  if (!cfg.configured) return json({ error: adyenNotConfiguredMessage(cfg) }, 503);

  // ── 16 Oct 2026 (v5.11.70 host tools): action 'booking_refund' ─────────────
  // Gives back money a guest paid for a table booking (a prepay, a deposit, or the part a bill
  // did not use). Identified by booking_payments.id, bound to THIS venue; the psp and merchant
  // account come from that row, never from the caller. Rules in _shared/bookingHost.js (tested):
  // a card hold took nothing and is never refunded, never more than is left, a part refund only
  // once migration 20261016d is in (before it the till still counts the whole payment as credit),
  // and not while the party is seated with the money still to come off their bill.
  // The refund is its own row (kind refund, status pending, reference bkrf-<payment id>-<n>);
  // the REFUND webhook settles it (adyen-webhook, _shared/bookingRefund.ts).
  if (isBookingRefund) {
    return await bookingRefund({ body, opsLocationId, ploc, cfg, callerIsBoUser });
  }

  // ── v5.7.5 TIP ON PRINTED RECEIPT: action 'tip_capture' ────────────────────
  // Applies the tip a guest wrote on the merchant slip to an uncaptured
  // manual-capture authorisation (terminal_captures row), then captures:
  //   tip == 0                 plain capture at the auth amount (close, no tip)
  //   tip <= 20% of auth       ONE direct capture at auth+tip (overcapture -
  //                            Adyen's recommended path, lower scheme fees);
  //                            an enablement-shaped refusal falls back to the
  //                            amountUpdates path automatically, noted in error
  //   tip  > 20% of auth       amountUpdates at the NEW TOTAL (delayedCharge);
  //                            the capture fires from the
  //                            AUTHORISATION_ADJUSTMENT webhook, never here
  // The closed check is updated HERE (tip/total/payment leg), mirroring how the
  // refund path reflects money moves onto the check server-side. This block
  // sits BEFORE the merchant-account requirement so a SIMULATED row (demo
  // venue, possibly no Adyen account) short-circuits without touching Adyen.
  if (isTipCapture) {
    const ref = String(body.reference ?? '').trim();
    const tipMinorRaw = Number(body.tip_minor);
    if (!ref || !Number.isFinite(tipMinorRaw) || !Number.isInteger(tipMinorRaw) || tipMinorRaw < 0 || tipMinorRaw > 100_000_000) {
      return json({ error: 'reference (terminal_captures id or pspReference) and tip_minor (whole minor units, >= 0) required' }, 400);
    }
    const tipMinor = tipMinorRaw;

    let { data: cap, error: capErr } = await opsAdmin.from('terminal_captures')
      .select('*').eq(UUID_RE.test(ref) ? 'id' : 'psp_reference', ref).maybeSingle();
    if (capErr) return json({ error: capErr.message }, 500);
    if (!cap) {
      // REFERENCE HEALING: a client leg may only carry the POI transaction id
      // (terminal_jobs.transaction_id), not the pspReference the capture row is
      // keyed on. Translate via terminal_jobs at THIS venue - the exact same
      // id-space translation the refund path performs below - and retry the
      // capture-row lookup with the true pspReference.
      const { data: healJob } = await opsAdmin.from('terminal_jobs')
        .select('payment_session_id, transaction_id')
        .eq('location_id', opsLocationId)
        .or(`transaction_id.eq.${ref},payment_session_id.eq.${ref}`)
        .maybeSingle();
      const translated = healJob?.payment_session_id || null;
      if (translated && translated !== ref) {
        const retry = await opsAdmin.from('terminal_captures')
          .select('*').eq('psp_reference', translated).maybeSingle();
        if (retry.error) return json({ error: retry.error.message }, 500);
        cap = retry.data ?? null;
      }
    }
    if (!cap) return json({ error: 'no tip window found for that reference' }, 404);
    if (String(cap.location_id) !== String(opsLocationId)) {
      // Fail closed: the row is real but belongs to another venue.
      return json({ error: 'that payment belongs to a different venue' }, 403);
    }
    if (['captured', 'cancelled', 'expired'].includes(cap.status)) {
      return json({ ok: false, error: `tip window closed - payment already ${cap.status}`, status: cap.status, capture_id: cap.id }, 409);
    }
    if (['adjusting', 'capturing'].includes(cap.status)) {
      return json({ ok: false, error: 'a tip is already being applied to this payment', status: cap.status, capture_id: cap.id }, 409);
    }
    // status is 'pending' (or 'failed' - a retry after an honest failure).

    const auth = Number(cap.auth_minor);
    const finalMinor = auth + tipMinor;
    const capCurrency = String(cap.currency || body.currency || 'USD').toUpperCase();
    const done = (extra: Record<string, unknown>) => json({
      ok: true, capture_id: cap.id, psp_reference: cap.psp_reference,
      auth_minor: auth, tip_minor: tipMinor, final_minor: finalMinor,
      deadline_at: cap.deadline_at, ...extra,
    });

    // SIMULATED (demo) rows: settle the whole thing locally. This return is
    // unconditional, so no simulated row can ever reach adyenFetch.
    if (cap.simulated === true) {
      const { data: simDone } = await opsAdmin.from('terminal_captures')
        .update({ status: 'captured', tip_minor: tipMinor, final_minor: finalMinor, error: null, updated_at: new Date().toISOString() })
        .eq('id', cap.id).in('status', ['pending', 'failed']).select('id').maybeSingle();
      if (!simDone) return json({ ok: false, error: 'tip window changed underneath - reload and try again' }, 409);
      await applyTipToClosedCheck(opsAdmin, {
        closedCheckId: cap.closed_check_id, captureId: cap.id, psp: cap.psp_reference,
        tipMinor, legFlag: 'captured',
      });
      return done({ mode: 'simulated', status: 'captured' });
    }

    // Real rows need a merchant account (stored at auth, else the venue's).
    let merchant = (cap.merchant_account as string | null) ?? null;
    if (!merchant) {
      const { data: maa0 } = await platformAdmin.from('merchant_adyen_accounts')
        .select('merchant_account').eq('location_id', ploc.id).maybeSingle();
      // Never the OTHER environment's merchant name on this host (8 Sep 2026).
      merchant = effectiveMerchantAccount(cfg, maa0?.merchant_account) || null;
    }
    if (!merchant) return json({ error: 'venue has no Adyen account' }, 409);
    const base = checkoutBase(cfg);

    // tip > 20 percent of auth => the schemes call it a fresh risk decision -
    // amountUpdates first, capture only after the webhook confirms.
    const wantAdjust = tipMinor > 0 && tipMinor * 5 > auth;

    // CAS-claim the row BEFORE any network call - two concurrent tip entries
    // can never both reach Adyen. Losing the race is a 409, not a double move.
    // attempts is the CAS token AND the idempotency-key salt: a retry after an
    // honest failure claims a NEW attempt number, so its Adyen key is fresh
    // (never a replay of the stale first response), while a retransmit of the
    // SAME attempt keeps the same key and replays harmlessly.
    const prevAttempts = Number(cap.attempts ?? 0);
    const attempt = prevAttempts + 1;
    const { data: claimed } = await opsAdmin.from('terminal_captures')
      .update({
        status: wantAdjust ? 'adjusting' : 'capturing', attempts: attempt,
        tip_minor: tipMinor, final_minor: finalMinor, updated_at: new Date().toISOString(),
      })
      .eq('id', cap.id).eq('status', cap.status).eq('attempts', prevAttempts)
      .select('id').maybeSingle();
    if (!claimed) return json({ ok: false, error: 'tip window changed underneath - reload and try again' }, 409);

    // On a definitive refusal the row goes BACK to pending (with the reason),
    // and the money fields are cleared so the deadline sweep still captures at
    // the plain auth amount - the sale is never lost to a failed tip attempt.
    const revert = async (err: string) => {
      await opsAdmin.from('terminal_captures')
        .update({ status: 'pending', tip_minor: null, final_minor: null, error: err.slice(0, 500), updated_at: new Date().toISOString() })
        .eq('id', cap.id).in('status', ['adjusting', 'capturing']);
    };

    if (!wantAdjust) {
      // Direct capture at auth + tip (tip 0 = plain capture at auth).
      const res = await adyenFetch('POST', `${base}/payments/${encodeURIComponent(cap.psp_reference)}/captures`,
        { merchantAccount: merchant, amount: { value: finalMinor, currency: capCurrency }, reference: `tipcap:${cap.id}`.slice(0, 80) },
        { cfg, idempotencyKey: `tipcap:${cap.id}:${finalMinor}:${attempt}` });
      if (res.ok) {
        if (tipMinor > 0) {
          await applyTipToClosedCheck(opsAdmin, {
            closedCheckId: cap.closed_check_id, captureId: cap.id, psp: cap.psp_reference,
            tipMinor, legFlag: 'capturing',
          });
        } else {
          await applyTipToClosedCheck(opsAdmin, {
            closedCheckId: cap.closed_check_id, captureId: cap.id, psp: cap.psp_reference,
            tipMinor: 0, legFlag: 'capturing',
          });
        }
        return done({ mode: tipMinor === 0 ? 'capture_no_tip' : 'direct_capture', status: 'capturing' });
      }
      if (res.status >= 500) {
        await revert(`adyen ${res.status} on capture - retry`);
        return json({ ok: false, error: `adyen ${res.status}`, detail: res.data }, 502);
      }
      if (tipMinor > 0 && isOvercaptureRefusal(res.status, res.data)) {
        // Overcapture not enabled on the account (or the amount rule bit) -
        // fall back to the adjust path automatically and say so in error.
        const note = `overcapture capture refused (adyen ${res.status}) - fell back to amountUpdates: ${JSON.stringify(res.data).slice(0, 200)}`;
        const adj = await adyenFetch('POST', `${base}/payments/${encodeURIComponent(cap.psp_reference)}/amountUpdates`,
          { merchantAccount: merchant, amount: { value: finalMinor, currency: capCurrency }, industryUsage: 'delayedCharge', reference: `tipadj:${cap.id}`.slice(0, 80) },
          // amountUpdates keys must be unique per attempt (Adyen replays the
          // first response for a reused key - the hold_increase lesson). The
          // attempts salt gives exactly that, deterministically.
          { cfg, idempotencyKey: `tipadj:${cap.id}:${finalMinor}:${attempt}` });
        if (adj.ok) {
          await opsAdmin.from('terminal_captures')
            .update({ status: 'adjusting', error: note, updated_at: new Date().toISOString() })
            .eq('id', cap.id).eq('status', 'capturing');
          await applyTipToClosedCheck(opsAdmin, {
            closedCheckId: cap.closed_check_id, captureId: cap.id, psp: cap.psp_reference,
            tipMinor, legFlag: 'adjusting',
          });
          return done({ mode: 'adjust_fallback', status: 'adjusting', note });
        }
        await revert(`${note}; adjust also refused (adyen ${adj.status}): ${JSON.stringify(adj.data).slice(0, 200)}`);
        return json({ ok: false, error: `adyen ${adj.status}`, detail: adj.data }, adj.status >= 500 ? 502 : 200);
      }
      await revert(`capture refused (adyen ${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
      return json({ ok: false, error: `adyen ${res.status}`, detail: res.data }, 200);
    }

    // tip > 20 percent: amountUpdates at the NEW TOTAL. ASYNC - the
    // AUTHORISATION_ADJUSTMENT webhook kicks the capture on success.
    const adj = await adyenFetch('POST', `${base}/payments/${encodeURIComponent(cap.psp_reference)}/amountUpdates`,
      { merchantAccount: merchant, amount: { value: finalMinor, currency: capCurrency }, industryUsage: 'delayedCharge', reference: `tipadj:${cap.id}`.slice(0, 80) },
      { cfg, idempotencyKey: `tipadj:${cap.id}:${finalMinor}:${attempt}` });
    if (!adj.ok) {
      await revert(`adjust refused (adyen ${adj.status}): ${JSON.stringify(adj.data).slice(0, 300)}`);
      return json({ ok: false, error: `adyen ${adj.status}`, detail: adj.data }, adj.status >= 500 ? 502 : 200);
    }
    await applyTipToClosedCheck(opsAdmin, {
      closedCheckId: cap.closed_check_id, captureId: cap.id, psp: cap.psp_reference,
      tipMinor, legFlag: 'adjusting',
    });
    return done({ mode: 'adjust', status: 'adjusting' });
  }

  const { data: maa } = await platformAdmin.from('merchant_adyen_accounts')
    .select('merchant_account').eq('location_id', ploc.id).maybeSingle();
  // A row still naming the OTHER environment's merchant account (flipped
  // before set_environment rewrote it) must not reach the live host.
  if (maa) maa.merchant_account = effectiveMerchantAccount(cfg, maa.merchant_account) || null;
  // Food halls part 2: a hall payment is captured or released only by adyen-checkout
  // hall_settle / hall_release, and refunded only per counter below.
  let hallPayEarly: any = null;
  try { hallPayEarly = psp ? await hallPaymentFor(psp) : null; }
  catch { return json({ ok: false, error: 'Could not check this payment. Please try again.' }, 503); }
  if (hallPayEarly && action !== 'refund') return json({ ok: false, error: 'Food hall payments are settled automatically.' }, 409);
  // A counter with no card account of its own was paid into the hall's account: it can still refund its part.
  if (!maa?.merchant_account && !hallPayEarly) return json({ error: 'venue has no Adyen account' }, 409);

  // ── VENUE BINDING + PSP RESOLUTION ────────────────────────────────────────
  //
  // v968 review hardening: bind the reference to the CALLER'S venue. Under AfP
  // every venue shares the regional merchant account, so Adyen itself will NOT
  // reject a cross-venue reference — we must. Service role still bypasses (server
  // flows can act before the AUTHORISATION webhook lands).
  //
  // v5.6.79 — TWO REAL PROBLEMS THE LEDGER-ONLY VERSION HID:
  //
  //   1. `adyen_payments` was never written when this fence was built, so a
  //      ledger-only check 404'd every non-service-role caller. AS OF v5.6.96
  //      adyen-webhook DOES populate the ledger (one row per payment, keyed on
  //      the original pspReference, location_id resolved per venue) and history
  //      was backfilled — so the ledger arm below is now the NORMAL hit and
  //      terminal_jobs is the fallback it was always meant to be. Fence logic
  //      unchanged; only this note is updated.
  //   2. THE ID SPACES DIFFER. A POS check records its card leg as
  //      `terminal_jobs.transaction_id`, which adyen-terminal-charge sets to the
  //      POI transaction id (`p.poiTransactionId ?? p.pspReference`). Adyen's
  //      /payments/{psp}/refunds needs the PSP REFERENCE, which rides the
  //      `payment_session_id` column instead. Refunding by the leg id as-is would
  //      call a path Adyen cannot resolve.
  //
  // `terminal_jobs` fixes both: it is written server-side by the settle RPC, it
  // carries location_id (a real per-venue binding), and it holds BOTH ids on the
  // same row so one can be translated into the other. The ledger stays the first
  // authority for when it is eventually populated; terminal_jobs is the fallback,
  // and if NEITHER can vouch for the reference we still fail closed.
  let effectivePsp = psp;
  if (!isServiceRole) {
    const { data: ledger } = await platformAdmin.from('adyen_payments')
      .select('location_id').eq('psp_reference', psp).maybeSingle();
    if (ledger) {
      // Food halls part 2: a hall payment was taken at the HALL site; a counter that sold part
      // of it may refund its own part (checked again, with the amount, below).
      if (ledger.location_id !== ploc.id && !(action === 'refund' && await hallShareFor(psp, opsLocationId))) {
        return json({ error: 'payment belongs to a different venue' }, 403);
      }
    } else {
      const { data: job, error: jobErr } = await opsAdmin.from('terminal_jobs')
        .select('payment_session_id, transaction_id, location_id, processor, status')
        .eq('location_id', opsLocationId)
        .or(`transaction_id.eq.${psp},payment_session_id.eq.${psp}`)
        .maybeSingle();
      if (jobErr) console.warn('adyen-modify: terminal_jobs lookup failed —', jobErr.message);
      if (!job) return json({ error: 'unknown payment — no Adyen transaction with that reference at this venue' }, 404);
      if (job.processor !== 'adyen') {
        return json({ error: `that payment was taken on ${job.processor}, not Adyen` }, 409);
      }
      // Prefer the true pspReference; fall back to what the caller sent only when
      // the job never captured one (then Adyen refuses, which is the honest answer).
      effectivePsp = job.payment_session_id || psp;
    }
  }

  // v5.7.5 REFUND GUARD: a card whose tip window is still open (manual-capture
  // auth not yet captured) cannot be refunded - there is nothing captured to
  // refund yet, and racing the capture would strand money. Close the window
  // first (add the tip, close with no tip, or let the sweep capture), then
  // refund normally. Fails closed only when a live capture row exists.
  if (action === 'refund') {
    const refs = [...new Set([psp, effectivePsp].filter(Boolean))];
    const { data: openCap } = await opsAdmin.from('terminal_captures')
      .select('id, status').in('psp_reference', refs)
      .in('status', ['pending', 'adjusting', 'capturing'])
      .limit(1).maybeSingle();
    if (openCap) {
      return json({
        ok: false,
        error: 'Tip window open for this card. Add the tip or close it with no tip first.',
        code: 'TIP_WINDOW_OPEN',
        capture_id: openCap.id,
        capture_status: openCap.status,
      }, 409);
    }
  }

  const amountMinor = body.amount_minor != null ? Math.round(Number(body.amount_minor)) : null;
  // v5.7.82: a refund MUST be in the currency the payment was taken in. Falling
  // back to GBP silently refunded US dollar sales as pounds, which Adyen either
  // refuses or, worse, processes at the wrong value. The original payment is the
  // only authority; the caller's value is honoured only when it agrees, and the
  // GBP default now applies solely when nothing else is known.
  let currency = String(body.currency || '').toUpperCase();
  if (!currency) {
    const { data: paid } = await platformAdmin.from('adyen_payments')
      .select('currency').eq('psp_reference', psp).maybeSingle();
    currency = String(paid?.currency || '').toUpperCase();
  }
  if (!currency) {
    console.warn(`adyen-modify: no currency known for ${psp}, defaulting to GBP`);
    currency = 'GBP';
  }
  const reference = String(body.reference || `${action}:${psp}:${amountMinor ?? 'full'}`).slice(0, 80);
  // v968: the Idempotency-Key is only deterministic when the CALLER supplied a
  // reference (their operation id). A derived (action,psp,amount) key made two
  // legitimate equal-amount refunds collapse into one — the second was silently
  // swallowed by Adyen's replay semantics and no money moved.
  //
  // v5.6.79 — REFUSE an over-long reference instead of truncating it. Adyen caps
  // the Idempotency-Key at 64 chars and `mod:` costs 4, so a caller reference must
  // be ≤ 60. Silently slicing would be worse than useless here: our references end
  // with the distinguishing leg id, so truncation could make two DIFFERENT legs
  // share a key — and Adyen replays the first response for a reused key, so the
  // second leg would report success having moved no money at all.
  if (body.reference && String(body.reference).length > 60) {
    return json({ error: 'reference must be 60 characters or fewer (Adyen Idempotency-Key limit)' }, 400);
  }
  const idempotencyKey = body.reference ? `mod:${reference}` : `mod:${action}:${psp}:${crypto.randomUUID()}`;
  const base = checkoutBase(cfg);

  let path: string; let payload: any;
  let hallRefundClaimed: { psp: string; amount: number } | null = null;
  if (action === 'capture') {
    if (!Number.isFinite(amountMinor)) return json({ error: 'amount_minor required for capture' }, 400);
    path = `/payments/${encodeURIComponent(effectivePsp)}/captures`;
    payload = { merchantAccount: maa.merchant_account, amount: { value: amountMinor, currency }, reference };
  } else if (action === 'refund') {
    if (!Number.isFinite(amountMinor)) return json({ error: 'amount_minor required for refund' }, 400);
    path = `/payments/${encodeURIComponent(effectivePsp)}/refunds`;
    payload = { merchantAccount: maa?.merchant_account, amount: { value: amountMinor, currency }, reference };
    let hallPay: any = null;
    try { hallPay = effectivePsp === psp ? hallPayEarly : await hallPaymentFor(effectivePsp); }
    catch { return json({ ok: false, error: 'Could not check this payment. Please try again.' }, 503); }
    if (hallPay) {
      const share = (hallPay.splits?.shares || []).find((x: any) => x && String(x.location_id) === String(opsLocationId));
      if (!share) return json({ ok: false, error: 'Refund this at the counter that made the order.' }, 200);
      const hallPlat = await platformAdmin.from('locations').select('id').eq('ops_location_id', hallPay.hall_location_id).maybeSingle();
      const hallTarget = hallPlat.data?.id ? await adyenEnvForLocation(platformAdmin, hallPlat.data.id) : null;
      if (!hallTarget || hallTarget.env !== cfg.env || hallTarget.region !== cfg.region) {
        return json({ ok: false, error: 'This food hall payment is on a different card account. Ask ServOS to refund it.' }, 200);
      }
      const { data: hallMaa } = await platformAdmin.from('merchant_adyen_accounts').select('merchant_account').eq('location_id', hallPlat.data.id).maybeSingle();
      const hallMerchant = effectiveMerchantAccount(cfg, hallMaa?.merchant_account) || null;
      const splits = buildHallRefundSplits({ reference: `rf${String(reference).replace(/[^A-Za-z0-9]/g, '').slice(-20)}`, amountMinor, share });
      if (!hallMerchant || !splits) return json({ ok: false, error: 'This refund is more than this counter was paid.' }, 200);
      const { data: claim, error: claimErr } = await opsAdmin.rpc('food_hall_refund_claim', { p_psp: effectivePsp, p_location_id: opsLocationId, p_amount_minor: amountMinor });
      if (claimErr || !claim?.ok) {
        const left = Number(claim?.left_minor ?? 0);
        return json({ ok: false, error: claim?.reason === 'too_much' ? `This counter can refund at most ${(left / 100).toFixed(2)} more on this order.` : 'This food hall payment cannot be refunded yet. Try again in a few minutes.' }, 200);
      }
      payload = { merchantAccount: hallMerchant, amount: { value: amountMinor, currency }, reference, splits };
      hallRefundClaimed = { psp: effectivePsp, amount: amountMinor };
    }
  } else if (action === 'cancel') {
    path = `/payments/${encodeURIComponent(effectivePsp)}/cancels`;
    payload = { merchantAccount: maa.merchant_account, reference };
  } else { // adjust — bar-tab hold step-up/down to a NEW TOTAL (not a delta)
    if (!Number.isFinite(amountMinor)) return json({ error: 'amount_minor (new total) required for adjust' }, 400);
    path = `/payments/${encodeURIComponent(effectivePsp)}/amountUpdates`;
    payload = { merchantAccount: maa.merchant_account, amount: { value: amountMinor, currency }, industryUsage: 'delayedCharge', reference };
  }

  const res = await adyenFetch('POST', `${base}${path}`, payload, { cfg, idempotencyKey });
  if (!res.ok) {
    if (hallRefundClaimed) {
      await opsAdmin.rpc('food_hall_refund_unclaim', { p_psp: hallRefundClaimed.psp, p_location_id: opsLocationId, p_amount_minor: hallRefundClaimed.amount })
        .then(({ error }) => { if (error) console.error('adyen-modify: food hall refund unclaim failed -', error.message); });
    }
    // Graceful-fallback contract (mirrors stripe-increment-authorization): the
    // caller decides what a refusal means — never a thrown 5xx for a scheme
    // that simply doesn't support the modification.
    return json({ ok: false, error: `adyen ${res.status}`, detail: res.data }, res.status >= 500 ? 502 : 200);
  }
  // v5.7.5: a cancelled (voided) manual-capture auth closes its tip window for
  // good - the sweep must never try to capture a payment that no longer exists.
  // Only ever from an OPEN state (pending/adjusting/failed); a 'captured' row
  // stays captured (money moved - a cancel after capture is Adyen's problem to
  // refuse, not ours to mask), and 'capturing' stays so the webhook settles it.
  if (action === 'cancel') {
    const cancelRefs = [...new Set([psp, effectivePsp].filter(Boolean))];
    const { error: ccErr } = await opsAdmin.from('terminal_captures')
      .update({ status: 'cancelled', error: 'payment cancelled - tip window closed', updated_at: new Date().toISOString() })
      .in('psp_reference', cancelRefs)
      .in('status', ['pending', 'adjusting', 'failed']);
    if (ccErr) console.error('adyen-modify: cancel could not close the capture row -', ccErr.message);
  }
  return json({ ok: true, status: res.data?.status ?? 'received', modification_psp: res.data?.pspReference ?? null, reference });
});

// ── 16 Oct 2026 (v5.11.70 host tools): one table booking refund ─────────────
// See the block that calls this (after the auth fence and the venue's Adyen config).
const MONEY_SYMBOL: Record<string, string> = { GBP: '£', USD: '$', EUR: '€' };
const isMissingCol = (e: any) => !!e && (String(e.code ?? '') === '42703' || String(e.code ?? '') === 'PGRST204'
  || /does not exist|schema cache|could not find the '/i.test(String(e.message ?? '')));

async function bookingRefund({ body, opsLocationId, ploc, cfg, callerIsBoUser }: { body: any; opsLocationId: string; ploc: any; cfg: any; callerIsBoUser: boolean }) {
  const payId = String(body.booking_payment_id ?? '');
  if (!UUID_RE.test(payId)) return json({ ok: false, error: 'booking_payment_id required' }, 400);
  const amountMinor = Number(body.amount_minor);

  // Who approves it. A device (the host stand or a till) needs a manager's PIN, checked here
  // against the venue's staff; a Back Office login with access is a manager already.
  let approvedBy: string | null = null;
  if (callerIsBoUser) {
    approvedBy = String(body.by ?? '').slice(0, 60) || 'Back Office';
  } else {
    const pin = String(body.manager_pin ?? '').trim();
    if (!/^\d{3,8}$/.test(pin)) return json({ ok: false, error: 'A manager PIN is needed to refund.' });
    const { data: staff } = await opsAdmin.from('staff_members').select('id, name, role, active')
      .eq('location_id', opsLocationId).eq('pin', pin).limit(5);
    const live = (staff ?? []).filter((s: any) => s.active !== false);
    const mgr = live.find((s: any) => isManagerRole(s.role));
    if (!mgr) return json({ ok: false, error: live.length ? 'That PIN is not a manager. Ask a manager to refund.' : 'PIN not recognised.' });
    approvedBy = String(mgr.name || 'Manager');
  }

  // The payment, read with the service role and bound to THIS venue. Before migration 20261016d
  // there is no amount_refunded_minor: only a full refund is allowed then.
  // applied_minor and refund_due_minor (20261016b): the part the bill used is never refundable.
  // Without them an applied payment counts as used in full (bookingHost.js usedMinor).
  const COLS = 'id, booking_id, location_id, kind, status, amount, currency, psp_reference, merchant_account, applied_to_check, refusal_reason';
  let partialAllowed = true;
  let pr: any = await opsAdmin.from('booking_payments').select(`${COLS}, applied_minor, refund_due_minor, amount_refunded_minor`).eq('id', payId).maybeSingle();
  if (pr.error && isMissingCol(pr.error)) {
    partialAllowed = false;
    pr = await opsAdmin.from('booking_payments').select(`${COLS}, applied_minor, refund_due_minor`).eq('id', payId).maybeSingle();
    if (pr.error && isMissingCol(pr.error)) pr = await opsAdmin.from('booking_payments').select(COLS).eq('id', payId).maybeSingle();
  }
  if (pr.error) return json({ ok: false, error: pr.error.message }, 500);
  const parent = pr.data;
  if (!parent) return json({ ok: false, error: 'That payment could not be found.' }, 404);
  if (String(parent.location_id) !== String(opsLocationId)) return json({ ok: false, error: 'That payment belongs to a different venue.' }, 403);

  let sib: any = await opsAdmin.from('booking_payments').select('id, kind, status, amount, merchant_reference, refund_of').eq('booking_id', parent.booking_id);
  if (sib.error && isMissingCol(sib.error)) sib = await opsAdmin.from('booking_payments').select('id, kind, status, amount, merchant_reference').eq('booking_id', parent.booking_id);
  if (sib.error) return json({ ok: false, error: sib.error.message }, 500);
  const siblings = sib.data ?? [];

  const { data: bk } = await opsAdmin.from('bookings').select('status').eq('id', parent.booking_id).maybeSingle();
  if (bk?.status === 'dining' && !parent.applied_to_check) {
    return json({ ok: false, error: 'This party is seated, so this money comes off their bill. Refund anything left over once the bill is closed.' });
  }

  const cur = String(parent.currency || 'gbp').toUpperCase();
  const fmt = (m: number) => `${MONEY_SYMBOL[cur] ?? `${cur} `}${(m / 100).toFixed(2)}`;
  const check = refundCheck({ parent, rows: siblings, amountMinor, partialAllowed, fmt });
  if (!check.ok) return json({ ok: false, error: check.error });
  if (!parent.psp_reference) return json({ ok: false, error: 'This payment has no Adyen reference. Refund it in Adyen, then tell the guest.' });

  let merchant = effectiveMerchantAccount(cfg, parent.merchant_account) || null;
  if (!merchant) {
    const { data: maa0 } = await platformAdmin.from('merchant_adyen_accounts').select('merchant_account').eq('location_id', ploc.id).maybeSingle();
    merchant = effectiveMerchantAccount(cfg, maa0?.merchant_account) || null;
  }
  if (!merchant) return json({ ok: false, error: 'This venue has no Adyen account.' }, 409);

  // The refund row FIRST (pending): it holds the money back from a second tap, and the
  // payment's credit drops at once, before Adyen answers.
  const reference = refundReference(parent.id, refundRowsFor(parent, siblings).length + 1);
  const row: any = {
    location_id: parent.location_id, booking_id: parent.booking_id, kind: 'refund', status: 'pending',
    amount: (check.amountMinor as number) / 100, currency: parent.currency || 'gbp',
    merchant_reference: reference, merchant_account: merchant,
    refusal_reason: `Refund approved by ${approvedBy}`.slice(0, 300),
    ...(partialAllowed ? { refund_of: parent.id } : {}),
  };
  const { data: ins, error: insErr } = await opsAdmin.from('booking_payments').insert(row).select('id').maybeSingle();
  // Two taps at the same moment build the same reference: the unique index (20261016d) lets
  // only one through, and the other never reaches Adyen.
  if (insErr && String(insErr.code ?? '') === '23505') {
    return json({ ok: false, error: 'A refund for this payment is already being made. Wait for it to finish.' });
  }
  if (insErr || !ins?.id) return json({ ok: false, error: `Refund NOT started: ${insErr?.message || 'it could not be recorded'}.` }, 500);
  await recomputeRefunded(opsAdmin, parent.id);

  const HELD = 'Adyen did not confirm the refund. It is held as pending until Adyen answers; do not refund again.';
  let res: any;
  try {
    res = await adyenFetch('POST', `${checkoutBase(cfg)}/payments/${encodeURIComponent(parent.psp_reference)}/refunds`,
      { merchantAccount: merchant, amount: { value: check.amountMinor, currency: cur }, reference },
      { cfg, idempotencyKey: `mod:${reference}` });
  } catch (e) {
    // No answer at all (timeout, network): Adyen may have taken it. The row stays pending and
    // holds the money; the REFUND or REFUND_FAILED webhook settles it by its bkrf- reference.
    console.error('adyen-modify: booking refund got no answer, held as pending', reference, (e as Error)?.message);
    return json({ ok: false, error: HELD, pending: true }, 502);
  }
  if (!res.ok) {
    if (res.status >= 400 && res.status < 500) {
      // A 4xx is a plain refusal: nothing was refunded.
      await opsAdmin.from('booking_payments').update({ status: 'failed', refusal_reason: `Adyen did not accept the refund (${res.status})` }).eq('id', ins.id);
      await recomputeRefunded(opsAdmin, parent.id);
      return json({ ok: false, error: `Adyen did not accept the refund (${res.status}). Nothing was refunded.`, detail: res.data });
    }
    // A 5xx: Adyen may have taken it, so a second tap must never send another one.
    console.error('adyen-modify: booking refund answered', res.status, 'held as pending', reference);
    return json({ ok: false, error: HELD, pending: true, detail: res.data }, 502);
  }
  const modPsp = res.data?.pspReference ?? null;
  if (modPsp) {
    const { error: pspErr } = await opsAdmin.from('booking_payments').update({ psp_reference: modPsp }).eq('id', ins.id);
    if (pspErr) console.error('adyen-modify: could not store the refund psp', reference, modPsp, pspErr.message);
  }
  return json({
    ok: true, status: res.data?.status ?? 'received', refund_row_id: ins.id, reference,
    amount_minor: check.amountMinor, left_minor: check.leftAfterMinor, approved_by: approvedBy, partial_allowed: partialAllowed,
  });
}
