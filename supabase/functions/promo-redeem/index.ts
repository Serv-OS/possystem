// supabase/functions/promo-redeem/index.ts
//
// POS-facing promo-code endpoint (called from the till like gift-redeem/loyalty-redeem — anon key,
// verify_jwt=false; location + staff identity passed for audit). Two actions:
//
//   validate { code, location_id, customer_id?, basket:{subtotal} }
//       → { valid, discount:{type,value,amount,label,item_id?}, offer:{id,name}, reason? }   (no write)
//   redeem   { code, order_id, location_id, customer_id?, staff_id?, basket_value?, idempotency_key? }
//       → { ok, redeemed:true, discount, reason? }
//   release  { order_ids:[...], order_ref?, location_id, reason? }   (v5.11.81)
//       → { ok, released }   A full refund or a void gives the order's promo codes back: each use
//       recorded against those orders at this venue is marked released and its use handed back to
//       the code (promo_release_atomic, migration 20261020a), once. Only a till bound to the venue,
//       its staff or ServOS's own server may ask (a refund is a till action).
//
// Redemption is RACE-SAFE and CRASH-SAFE: the ledger row and the use consumption happen inside one
// transaction, the promo_redeem_atomic RPC (migration 20260806c). Only ONE concurrent till can win a
// single-use code; a second attempt gets reason 'already_used'. Idempotent on retry via
// promo_redemptions.idempotency_key (default `${order_id}:${code}`).
//
// WHO (database fence stage 1, 19 Sep 2026): whoever holds the code, like a gift card code; no
// session is needed (the till, kiosk, online, QR and catering pages all call it, catering without a
// session). What a caller can NOT do any more: find or use a code they do not hold. The lookup is
// an exact, case insensitive match inside the org of the venue the call names, never a wildcard
// or a prefix, and the offer must be that org's too (_shared/promoLookup.ts). For a public order
// the server uses the code up itself at placing (place_public_order, key `<check id>:<CODE>`, the
// same key the page's own redeem call sends, so that call answers "already done").

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { computeDiscountForBasket, genCode } from '../_shared/promo.ts';
import { customerInSegment } from '../_shared/segmentAudience.ts';
import { normalisePromoCode, escapeLike, pickPromoRow, offerInOrg } from '../_shared/promoLookup.ts';
import { authenticateCaller, resolveCompanyForLocation, callerStaffOrDevice, isServiceRoleRequest, checkLoyaltyAuthority, deviceHintOf } from '../_shared/loyalty-utils.ts';
import { decideGiftReverseAuthority } from '../_shared/gift-authority.ts';
import { promoReleaseRequest } from '../_shared/promoRelease.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const opsAdmin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });

const norm = (c: string) => String(c ?? '').trim().toUpperCase();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The Ops org of the venue this request is for, resolved server side. The till, kiosk and online
// send the Ops location id; a Platform id is mapped through ops_location_id. No venue, no org.
// 5.12.69: the org AND the Ops id of the venue. An offer's venue_ids are Ops ids (Back Office,
// "Which sites"); a till that sends its Platform id (3 of 6 venues differ) must still match.
async function orgAndOpsForLocation(locationId: string): Promise<{ orgId: string | null; opsId: string | null }> {
  if (!UUID.test(locationId)) return { orgId: null, opsId: null };
  const { data: loc } = await opsAdmin.from('locations').select('org_id').eq('id', locationId).maybeSingle();
  if (loc?.org_id) return { orgId: String(loc.org_id), opsId: locationId };
  const platformUrl = Deno.env.get('PLATFORM_SUPABASE_URL') ?? '';
  const platformKey = Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!platformUrl || !platformKey) return { orgId: null, opsId: null };
  const platformAdmin = createClient(platformUrl, platformKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: pl } = await platformAdmin.from('locations').select('ops_location_id').eq('id', locationId).maybeSingle();
  if (!pl?.ops_location_id || !UUID.test(String(pl.ops_location_id))) return { orgId: null, opsId: null };
  const { data: ol } = await opsAdmin.from('locations').select('org_id').eq('id', pl.ops_location_id).maybeSingle();
  return ol?.org_id ? { orgId: String(ol.org_id), opsId: String(pl.ops_location_id) } : { orgId: null, opsId: null };
}

// Load code + its offer, and run all eligibility checks. Returns { code, offer, discount } or { reason }.
// v5.11.81: `basket` is the checkout's { lines, delivery_fee } (_shared/promoMath.js): the offer's
// category rules, a free item and free delivery are worked out on it. An older caller sends none and
// gets exactly the old answer.
async function evaluate(codeStr: string, locationId: string, customerId: string | null, subtotal: number, basket: any = null) {
  // Lockdown step 1 (d): an exact, case insensitive match, inside the venue's own org. The raw
  // input used to go straight into ilike with no org filter, so '%' or a prefix matched (and
  // enumerated) another company's codes. See _shared/promoLookup.ts.
  const code = normalisePromoCode(codeStr);
  if (!code) return { reason: 'not_found' as const };
  const { orgId, opsId } = await orgAndOpsForLocation(locationId);
  if (!orgId) return { reason: 'not_found' as const };
  const { data: rows } = await opsAdmin.from('promo_codes').select('*')
    .eq('org_id', orgId)
    .ilike('code', escapeLike(code))
    .limit(5);
  const row = pickPromoRow(rows, code, orgId);
  if (!row) return { reason: 'not_found' as const };
  if (row.status === 'voided') return { reason: 'voided' as const, row };
  if (row.status === 'expired') return { reason: 'expired' as const, row };
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return { reason: 'expired' as const, row };
  if ((row.uses_count ?? 0) >= (row.uses_allowed ?? 1)) return { reason: 'already_used' as const, row };
  if (row.customer_id && customerId && row.customer_id !== customerId) return { reason: 'customer_mismatch' as const, row };
  // v5.5.946: a code minted FOR a customer used to demand the till attach that exact
  // customer first ('customer_required') — which made every campaign-issued personal
  // code unredeemable at the counter, and for online/kiosk guests who weren't signed
  // into loyalty. Presenting the code IS the identity evidence (it was delivered to
  // that person's own inbox/phone), so adopt the code's owner as the redemption
  // customer instead of refusing. A DIFFERENT attached customer is still refused above.
  const effectiveCustomerId = customerId || row.customer_id || null;

  // Review round four (5c): the offer must be this org's too, never just "the offer with that id".
  const { data: offerRow } = await opsAdmin.from('offers').select('*').eq('id', row.offer_id).eq('org_id', orgId).maybeSingle();
  const offer = offerInOrg(offerRow, orgId) ? offerRow : null;
  if (!offer) return { reason: 'not_found' as const, row };
  if (!offer.active) return { reason: 'inactive' as const, row, offer };
  const nowMs = Date.now();
  if (offer.valid_from && new Date(offer.valid_from).getTime() > nowMs) return { reason: 'not_yet_active' as const, row, offer };
  if (offer.valid_to && new Date(offer.valid_to).getTime() < nowMs) return { reason: 'expired' as const, row, offer };
  // 5.12.271: an offer given automatically to a SEGMENT. Its codes are personal (made by the
  // 'auto' action for one member), so the code alone is never enough: the customer must be known,
  // must be the code's owner, and must still be in the segment right now.
  if (offer.auto_segment_id) {
    if (!row.customer_id || !customerId || String(row.customer_id) !== String(customerId)) return { reason: 'customer_required' as const, row, offer };
    if (!(await customerInSegment(opsAdmin, orgId, String(offer.auto_segment_id), String(customerId)))) return { reason: 'not_in_segment' as const, row, offer };
  }
  const venues: string[] = Array.isArray(offer.venue_ids) ? offer.venue_ids : [];
  const venueKeys = venues.map((v) => String(v).toLowerCase());
  if (venues.length && locationId && !venueKeys.includes(locationId.toLowerCase()) && !(opsId && venueKeys.includes(opsId.toLowerCase()))) return { reason: 'wrong_venue' as const, row, offer };
  if (offer.min_spend != null && Number(subtotal) < Number(offer.min_spend)) return { reason: 'min_spend' as const, row, offer, min_spend: Number(offer.min_spend) };

  // per-customer limit across the offer (shared codes): count this customer's prior redemptions.
  // v5.11.81: a use given back by a refund or a void (released_at, 20261020a) does not count. Before
  // that migration runs the column is not there: counted exactly as before.
  if (effectiveCustomerId && (offer.per_customer_limit ?? 0) > 0) {
    const base = () => opsAdmin.from('promo_redemptions').select('id', { count: 'exact', head: true })
      .eq('offer_id', offer.id).eq('customer_id', effectiveCustomerId);
    let { count, error } = await base().is('released_at', null);
    if (error) ({ count } = await base());
    if ((count ?? 0) >= offer.per_customer_limit) return { reason: 'usage_limit' as const, row, offer };
  }

  const discount = computeDiscountForBasket(offer, {
    subtotal: Number(subtotal) || 0,
    lines: Array.isArray(basket?.lines) ? basket.lines.slice(0, 300) : null,
    deliveryFee: Number(basket?.delivery_fee ?? basket?.deliveryFee) || 0,
  });
  // A free item code with that item not in the basket: say so, never "applied" for nothing.
  if ((discount as any).missing) return { reason: 'free_item_not_in_basket' as const, row, offer, item_id: offer.reward_item_id ?? null };
  return { row, offer, discount, effectiveCustomerId };
}

// 5.12.271: the member's own code for an offer given to a segment. One live code per (offer,
// customer): found and kept alive, or made. It lasts a day from the last time it was asked for, so
// a code is never good for long after its owner stops being asked about (the checkout asks every
// time), and it can be used any number of times (how often is the offer's own per person limit).
const AUTO_CODE_HOURS = 24;
const AUTO_CODE_USES = 1000000;
// 5.12.276 (Peter, 10 Dec 2026: "it worked but super slowly"): answers the code's row (id and
// code), and only writes when it has to: the expiry is pushed out once less than half the day is
// left, never on every ask. Was a read and a write each time the order screen asked.
async function readAutoCode(offer: any, orgId: string, customerId: string): Promise<any | null> {
  const { data: rows } = await opsAdmin.from('promo_codes').select('id, code, status, uses_allowed, uses_count, expires_at')
    .eq('org_id', orgId).eq('offer_id', offer.id).eq('customer_id', customerId).neq('status', 'voided')
    .order('created_at', { ascending: false }).limit(1);
  return rows?.[0] ?? null;
}
// `have` is the row readAutoCode found (null = none). Left out, it is read here.
async function ensureAutoCode(offer: any, orgId: string, customerId: string, have0?: any | null): Promise<{ id: string; code: string } | null> {
  const expires = new Date(Date.now() + AUTO_CODE_HOURS * 3600 * 1000).toISOString();
  const have = have0 === undefined ? await readAutoCode(offer, orgId, customerId) : have0;
  if (have) {
    const patch: Record<string, unknown> = {};
    const leftMs = have.expires_at ? new Date(have.expires_at).getTime() - Date.now() : 0;
    if (leftMs < (AUTO_CODE_HOURS / 2) * 3600 * 1000) patch.expires_at = expires;
    if (have.status !== 'issued') patch.status = 'issued';
    if ((have.uses_allowed ?? 0) - (have.uses_count ?? 0) < 1000) patch.uses_allowed = (have.uses_count ?? 0) + AUTO_CODE_USES;
    if (Object.keys(patch).length) {
      if (!patch.expires_at) patch.expires_at = expires;
      patch.updated_at = new Date().toISOString();
      const { error } = await opsAdmin.from('promo_codes').update(patch).eq('id', have.id);
      if (error) { console.error('[promo-redeem] auto code refresh failed:', error.message); return null; }
    }
    return { id: String(have.id), code: String(have.code) };
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = genCode('AUTO', 10);
    const { data, error } = await opsAdmin.from('promo_codes').insert({
      offer_id: offer.id, org_id: orgId, company_id: offer.company_id ?? null, code,
      customer_id: customerId, uses_allowed: AUTO_CODE_USES, expires_at: expires, status: 'issued',
    }).select('id, code').maybeSingle();
    if (!error && data?.code) return { id: String(data.id), code: String(data.code) };
    if (error && !/duplicate|unique/i.test(error.message)) { console.error('[promo-redeem] auto code insert failed:', error.message); return null; }
  }
  return null;
}

// Has this customer used the offer as often as it allows? (The same count evaluate makes.)
async function autoLimitReached(offer: any, customerId: string): Promise<boolean> {
  if (!((offer.per_customer_limit ?? 0) > 0)) return false;
  const base = () => opsAdmin.from('promo_redemptions').select('id', { count: 'exact', head: true })
    .eq('offer_id', offer.id).eq('customer_id', customerId);
  let { count, error } = await base().is('released_at', null);
  if (error) ({ count } = await base());
  return (count ?? 0) >= offer.per_customer_limit;
}

// 5.12.280 (Peter, 10 Dec 2026: the POS customer scan "still feels slow"; measured 1.4 to 2.9
// seconds here). Nearly all of it was waiting on reads made one after another. So:
//   1. A venue's organisation, Ops id and company never change: remembered for 10 minutes in this
//      running copy of the function.
//   2. The venue's automatic offers are remembered for 1 minute.
//   3. Everything that is only a READ (offers, is the customer in the segment, their code, their
//      use count) starts at once, alongside the caller check and the authority check.
// The checks are the same as before and nothing is written or answered until they have passed.
type VenueFacts = { orgId: string; opsId: string | null; companyId: string; at: number };
const VENUE_TTL_MS = 10 * 60 * 1000;
const venueCache = new Map<string, VenueFacts>();
async function venueFacts(locationId: string): Promise<{ orgId: string | null; opsId: string | null; company: string | Response; cached: boolean }> {
  const hit = venueCache.get(locationId);
  if (hit && Date.now() - hit.at < VENUE_TTL_MS) return { orgId: hit.orgId, opsId: hit.opsId, company: hit.companyId, cached: true };
  // With a venue named, the company is a fact of the venue (the caller's id is not used).
  const [o, company] = await Promise.all([orgAndOpsForLocation(locationId), resolveCompanyForLocation('', locationId)]);
  if (o.orgId && !(company instanceof Response)) {
    if (venueCache.size > 500) venueCache.clear();
    venueCache.set(locationId, { orgId: o.orgId, opsId: o.opsId, companyId: String(company), at: Date.now() });
  }
  return { orgId: o.orgId, opsId: o.opsId, company, cached: false };
}
const OFFERS_TTL_MS = 60 * 1000;
const autoOffersCache = new Map<string, { offers: any[]; at: number }>();
async function autoOffersFor(orgId: string): Promise<any[]> {
  const hit = autoOffersCache.get(orgId);
  if (hit && Date.now() - hit.at < OFFERS_TTL_MS) return hit.offers;
  const { data: offers, error } = await opsAdmin.from('offers').select('*').eq('org_id', orgId).eq('active', true).not('auto_segment_id', 'is', null).limit(50);
  if (error) return [];   // before migration 20270117a the column is not there: no automatic offers (not remembered)
  if (autoOffersCache.size > 500) autoOffersCache.clear();
  autoOffersCache.set(orgId, { offers: offers || [], at: Date.now() });
  return offers || [];
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body?.action ?? '').trim();
  const locationId = String(body?.location_id ?? '').trim();
  const customerId = body?.customer_id ? String(body.customer_id) : null;
  const subtotal = Number(body?.basket?.subtotal ?? body?.basket_value ?? 0) || 0;
  // v5.11.81: the basket's lines and delivery fee, on validate (basket) and on redeem (basket or basket_lines).
  const basket = {
    lines: Array.isArray(body?.basket?.lines) ? body.basket.lines : (Array.isArray(body?.basket_lines) ? body.basket_lines : null),
    delivery_fee: body?.basket?.delivery_fee ?? body?.delivery_fee ?? 0,
  };

  if (action === 'validate') {
    const ev = await evaluate(body?.code, locationId, customerId, subtotal, basket);
    if ('reason' in ev) return json({ valid: false, reason: ev.reason, min_spend: (ev as any).min_spend, item_id: (ev as any).item_id ?? undefined });
    return json({ valid: true, discount: ev.discount, offer: { id: ev.offer.id, name: ev.offer.name }, code_id: ev.row.id });
  }

  // ── 5.12.271: auto { location_id, customer_id, basket, member_token?, channel? } ─────────────
  // "Does this customer have an offer that is given automatically?" Asked by a checkout once it
  // knows who the customer is. For every active offer tied to a segment the customer is in, the
  // customer's own code is found (or made) and the offer worked out on this basket; the one worth
  // most is answered in the same shape as validate, plus the code. Nothing is used up here: the
  // checkout then holds and redeems that code exactly like a typed one.
  //   → { found:true, code, code_id, discount, offer:{id,name} }  |  { found:false }
  // WHO: a device bound to the venue, the venue's staff, or the member themselves by their loyalty
  // session token for their own customer id (always enforced: this is a new call, nothing old relies on it).
  if (action === 'auto') {
    if (!customerId || !UUID.test(customerId) || !locationId) return json({ found: false });
    const t0 = Date.now();
    // 5.12.280: every READ starts now, alongside the caller check and the authority check (see
    // venueFacts above). Reads only: nothing is written and nothing is answered until both pass.
    const venueP = venueFacts(locationId);
    venueP.catch(() => {});
    type Mine = { offer: any; have: any | null; used: boolean };
    const offersP: Promise<{ orgId: string | null; live: any[]; mine: Mine[] }> = (async () => {
      const { orgId, opsId } = await venueP;
      if (!orgId) return { orgId: null, live: [], mine: [] };
      const offers = await autoOffersFor(orgId);
      const nowMs = Date.now();
      const live = (offers as any[]).filter((offer) => {
        if (offer.valid_from && new Date(offer.valid_from).getTime() > nowMs) return false;
        if (offer.valid_to && new Date(offer.valid_to).getTime() < nowMs) return false;
        const venueKeys = (Array.isArray(offer.venue_ids) ? offer.venue_ids : []).map((v: unknown) => String(v).toLowerCase());
        return !(venueKeys.length && !venueKeys.includes(locationId.toLowerCase()) && !(opsId && venueKeys.includes(opsId.toLowerCase())));
      });
      if (!live.length) return { orgId, live, mine: [] };
      // The customer's own code and use count for an offer (two reads, at the same time).
      const readHeld = async (offer: any): Promise<Mine> => {
        const [have, used] = await Promise.all([readAutoCode(offer, orgId, customerId), autoLimitReached(offer, customerId)]);
        return { offer, have, used };
      };
      // With only a few offers, those are read while the segments are checked, not after.
      const early = live.length <= 6 ? live.map((o) => readHeld(o).catch(() => null)) : null;
      // Which of those segments is the customer in? Each segment once, all at the same time.
      const segIds = [...new Set(live.map((o) => String(o.auto_segment_id)))];
      const segIn = await Promise.all(segIds.map((id) => customerInSegment(opsAdmin, orgId, id, customerId)));
      const inSeg = new Map(segIds.map((id, i) => [id, segIn[i]]));
      const mine = await Promise.all(live.map(async (offer, i) => {
        if (!inSeg.get(String(offer.auto_segment_id))) return null;
        return (early ? await early[i] : null) ?? await readHeld(offer);
      }));
      return { orgId, live, mine: mine.filter(Boolean) as Mine[] };
    })();
    offersP.catch(() => {});

    const authResult = await authenticateCaller(req);
    if (authResult instanceof Response) return authResult;
    const caller = authResult.user;
    const t1 = Date.now();
    let venue: Awaited<ReturnType<typeof venueFacts>>;
    try { venue = await venueP; } catch { return json({ found: false }); }
    const companyResult = venue.company;
    if (companyResult instanceof Response) return companyResult;
    const gate = await checkLoyaltyAuthority({
      fn: 'promo-redeem-auto', caller, locationId, companyId: String(companyResult), customerId,
      memberToken: body?.member_token, channel: body?.channel, deviceHint: deviceHintOf(body), modeOverride: 'enforce',
    });
    if (!gate.allow) return gate.response!;
    const t2 = Date.now();

    let read: { orgId: string | null; live: any[]; mine: Mine[] };
    try { read = await offersP; } catch { read = { orgId: null, live: [], mine: [] }; }
    const { orgId, live, mine } = read;
    const t3 = Date.now();
    const timing = () => console.info('[promo-redeem] auto', { ms: Date.now() - t0, callerMs: t1 - t0, gateMs: t2 - t1, readsWaitMs: t3 - t2, writeMs: Date.now() - t3, venueCached: venue.cached, live: live.length, mine: mine.length });
    if (!orgId) return json({ found: false });
    // `none`: this venue has no automatic offer at all right now, so the caller need not ask for
    // every customer (it remembers that for a few minutes).
    if (!live.length) { timing(); return json({ found: false, none: true, offers: [] }); }
    if (!mine.length) { timing(); return json({ found: false, offers: [] }); }

    // The customer's own code for each: kept alive, or made (the only writes, after the checks).
    const held = (await Promise.all(mine.map(async ({ offer, have, used }) => {
      if (used) return null;
      const row = await ensureAutoCode(offer, orgId, customerId, have);
      return row ? { offer, row } : null;
    }))).filter(Boolean) as { offer: any; row: { id: string; code: string } }[];
    timing();

    // The one worth most on THIS basket (the answer every caller has always had) ...
    let best: any = null;
    for (const { offer, row } of held) {
      if (offer.min_spend != null && Number(subtotal) < Number(offer.min_spend)) continue;
      const discount: any = computeDiscountForBasket(offer, {
        subtotal: Number(subtotal) || 0,
        lines: Array.isArray(basket?.lines) ? basket.lines.slice(0, 300) : null,
        deliveryFee: Number(basket?.delivery_fee ?? basket?.deliveryFee) || 0,
      });
      if (discount?.missing) continue;
      const amount = Number(discount?.amount) || 0;
      if (amount <= 0 && !discount?.points) continue;
      if (!best || amount > best.amount) best = { amount, code: row.code, code_id: row.id, discount, offer: { id: offer.id, name: offer.name } };
    }
    // ... and every offer the customer holds, with the few fields the discount is worked out from
    // (_shared/promoMath.js), so an order screen can show the figure as items are rung in without
    // asking again for each one. The checkout still validates and redeems the code here.
    const all = held.map(({ offer, row }) => ({
      code: row.code, code_id: row.id,
      offer: {
        id: offer.id, name: offer.name, reward_type: offer.reward_type, reward_value: offer.reward_value,
        reward_item_id: offer.reward_item_id ?? null, reward_label: offer.reward_label ?? null, min_spend: offer.min_spend ?? null,
        include_category_ids: offer.include_category_ids ?? [], exclude_category_ids: offer.exclude_category_ids ?? [],
      },
    }));
    if (!best) return json({ found: false, offers: all });
    return json({ found: true, code: best.code, code_id: best.code_id, discount: best.discount, offer: best.offer, offers: all });
  }

  if (action === 'redeem') {
    const orderId = body?.order_id ? String(body.order_id) : null;
    const staffId = body?.staff_id ? String(body.staff_id) : null;
    const idemKey = String(body?.idempotency_key || (orderId ? `${orderId}:${norm(body?.code)}` : '')) || null;

    // Idempotent retry: if this (order,code) was already redeemed, return success unchanged.
    if (idemKey) {
      const { data: prior } = await opsAdmin.from('promo_redemptions').select('id, discount_value').eq('idempotency_key', idemKey).maybeSingle();
      if (prior) return json({ ok: true, redeemed: true, idempotent: true });
    }

    const ev = await evaluate(body?.code, locationId, customerId, subtotal, basket);
    if ('reason' in ev) return json({ ok: false, redeemed: false, reason: ev.reason });
    const { row, offer, discount } = ev;
    // Attribution: prefer the adopted owner (personal codes) over the till's null.
    const redemptionCustomerId = (ev as any).effectiveCustomerId ?? customerId;

    // The ledger row, the compare-and-swap on uses_count and the offer counter are ONE
    // transaction. As two round trips there was a window either way round: ledger-first, a
    // dead isolate stranded a guard row over an unconsumed code (spendable again, and
    // nothing said so); and the rollback DELETE that covered a lost CAS could erase a row a
    // concurrent replay had already reported success on. A transaction cannot leave half of
    // itself behind, so neither window exists. p_expected_uses is the CAS anchor.
    const { data: res, error: rpcErr } = await opsAdmin.rpc('promo_redeem_atomic', {
      p_code_id: row.id,
      p_expected_uses: row.uses_count ?? 0,
      p_offer_id: offer.id,
      p_org_id: row.org_id,
      p_code: row.code,
      p_customer_id: redemptionCustomerId,
      p_location_id: locationId,
      p_order_id: orderId,
      p_staff_id: staffId,
      p_basket_value: subtotal,
      p_discount_value: discount.amount ?? 0,
      p_idempotency_key: idemKey,
    });
    if (rpcErr || !res?.result) {
      console.error('[promo-redeem] promo_redeem_atomic failed:', rpcErr?.message);
      return json({ error: 'Failed to record redemption' }, 500);
    }
    if (res.result === 'idempotent_hit') return json({ ok: true, redeemed: true, idempotent: true });
    // 'already_used' (lost the CAS or the code is spent) and 'not_found' are both terminal.
    if (res.result !== 'redeemed') return json({ ok: false, redeemed: false, reason: res.result });

    return json({ ok: true, redeemed: true, discount, offer: { id: offer.id, name: offer.name } });
  }

  if (action === 'release') {
    // v5.11.81: a full refund or a void gives the order's promo codes back. A till action: the
    // venue's staff, a device bound to the venue, or ServOS's own server (the service role key).
    const reqd = promoReleaseRequest(body);
    if (!reqd.ok) return json({ error: reqd.error }, 400);
    if (!isServiceRoleRequest(req)) {
      const authResult = await authenticateCaller(req);
      if (authResult instanceof Response) return authResult;
      const caller = authResult.user;
      const companyResult = await resolveCompanyForLocation(caller.id, reqd.locationId);
      if (companyResult instanceof Response) return companyResult;
      const who = await callerStaffOrDevice(caller, reqd.locationId, String(companyResult));
      const authority = decideGiftReverseAuthority({ user: caller, staff: who.staff, device: who.device, deviceReason: who.deviceReason });
      if (!authority.ok) {
        return json({ error: 'Only a POS of this venue or a manager can give a promo code back.', code: 'promo_release_not_allowed', reason: authority.reason }, authority.status);
      }
    }
    const { data: res, error: rpcErr } = await opsAdmin.rpc('promo_release_atomic', {
      p_location_id: reqd.locationId,
      p_order_ids: reqd.orderIds,
      p_order_ref: reqd.orderRef,
      p_reason: reqd.reason,
    });
    if (rpcErr) {
      console.error('[promo-redeem] promo_release_atomic failed:', rpcErr.message);
      return json({ error: 'Could not give the code back' }, 500);
    }
    return json({ ok: true, released: Number(res?.released ?? 0) });
  }

  return json({ error: 'unknown action' }, 400);
});
