// supabase/functions/loyalty-earn/index.ts
//
// Award loyalty points from a completed purchase.
// Called by the POS/kiosk/online after payment is confirmed.
//
// Body: {
//   customer_id,     -- ops DB customer UUID
//   location_id,     -- ops location_id
//   closed_check_id, -- the closed_checks.id of the order (idempotency + the source of the earn)
//   channel,         -- 'pos'|'kiosk'|'online'|'qr'
//   items,           -- line items; used ONLY while the check row has not landed (report mode)
//   subtotal,        -- same
//   staff_id?,       -- who processed the order
//   member_token?,   -- the member's loyalty session token (kiosk or online, when signed in)
//   order_key?,      -- v5.11.78: a customer page's own order key (tracking token or payment ref),
//                       earn only, for the phone on the check (earnFromCheck.ts decideOrderProofEarn)
//   device_hint?,    -- the till's or kiosk's own id, for the [authority] log only
// }
//
// AUTHORITY (database fence stage 1, 19 Sep 2026): a device BOUND to the venue (the device arm
// of pos_can_access), staff of the venue, or the member's own token. Report before 20260919a,
// enforced by itself once it has run (LOYALTY_AUTHORITY_MODE may force either). See the gate
// below, _shared/loyalty-authority.ts and _shared/deviceAuthority.ts.
//
// The earn comes from the server's own closed_checks row for that id at that venue
// (_shared/earnFromCheck.ts), not from the body: amount and items from the check, capped at its
// own subtotal or total; a check that does not exist, is voided or refunded, or (for a member
// token) is not the member's own, is refused under enforce and logged under report; one earn per
// check whatever the key; the ledger row is written FIRST as the claim, so two racing calls can
// never both move the balance. closed_checks inserts are open until 20260919b (file B), so a
// member could still write a check of their own to earn on between file A and file B; file B
// closes that.
//
// Returns: { points_earned, balance, member_code, tier, is_new_member }
//
// ACTION adjust_stamps (30 Sep 2026, Peter, Coffee Boy: "need to be able to adjust stamps on the
// back office for a customer that is registered"). Body:
//   { action: 'adjust_stamps', customer_id, location_id, stamp_program_id,
//     stamps_delta?, rewards_delta?, reason, request_id }
// A hand change to one card, by an owner or a manager of the venue (the customer merge rule),
// with a reason. The ledger row (ops stamp_transactions type='adjust', key stampadjust:<request_id>)
// is written FIRST as the claim, then the Platform card moves behind two guards: the card's own
// figures (an earn or another adjustment meanwhile) and a recount of the redeem rows (a till
// redeeming meanwhile never touches the card). A retry of the same request_id is a no-op.
// Rules in _shared/stampAdjust.js (shared with Back Office). Returns
//   { status: 'ok' | 'already_processed', card: { program_id, stamps_collected, completed_count,
//     stamps_required, redeemed, rewards_available } }

import {
  cors, json, opsAdmin, platformAdmin, authenticateCaller,
  resolveCompanyForLocation, getOrCreateConfig, ensureMembership,
  calculatePoints, calculateQualifyingAmount, updateBalance, checkLoyaltyAuthority,
  recordAuthority, deviceHintOf, uuidOr0, resolveVenue,
} from '../_shared/loyalty-utils.ts';
import { authorityLogRow } from '../_shared/loyalty-authority.ts';
import {
  decideEarnSource, earnItemsFromCheck, checkItemIds, checkCapMinor, type CheckRow,
} from '../_shared/earnFromCheck.ts';
import { orderProofFor } from '../_shared/orderProofEarn.ts';

import { countQualifyingStamps, loadStampNameIndex } from '../_shared/stampQualify.ts';
import { promoCodesOnCheck } from '../_shared/promoMath.js';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { STAMP_ADJUST_ACTION, STAMP_ADJUST_TYPE, validateStampAdjust, applyStampAdjust, stampAdjustNote, stampAdjustKey, stampAdjustRole, rewardsAvailable } from '../_shared/stampAdjust.js';

// ── adjust_stamps: a hand change to one customer's card, from Back Office ─────────────────────
// The caller's roles, read with the service role (customer-merge's roleFacts, same rule). A failed
// read is "no role", never a role.
async function roleFacts(user: any, opsLocationId: string, companyId: string | null) {
  try {
    const [prof, link, ucr] = await Promise.all([
      opsAdmin.from('user_profiles').select('role, org_id').eq('id', user.id).maybeSingle(),
      opsAdmin.from('user_locations').select('role').eq('user_id', user.id).eq('location_id', opsLocationId).limit(5),
      companyId
        ? platformAdmin.from('user_company_roles').select('role').eq('user_id', user.id).eq('company_id', companyId).limit(5)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const linkRoles = ((link as any)?.data || []).map((r: any) => String(r.role || ''));
    const companyRoles = ((ucr as any)?.data || []).map((r: any) => String(r.role || ''));
    return {
      profileRole: (prof as any)?.data?.role ?? null,
      profileOrgId: (prof as any)?.data?.org_id ?? null,
      linkRole: linkRoles.find((r: string) => r === 'owner' || r === 'manager') ?? linkRoles[0] ?? null,
      companyRole: companyRoles.find((r: string) => r === 'owner' || r === 'admin' || r === 'manager') ?? companyRoles[0] ?? null,
    };
  } catch (e) {
    console.warn('[loyalty-earn] adjust role read failed:', (e as any)?.message || e);
    return { profileRole: null, profileOrgId: null, linkRole: null, companyRole: null };
  }
}

async function adjustStamps(req: Request, caller: any, body: Record<string, unknown>): Promise<Response> {
  // Back Office callers: the second step (Face ID or authenticator) applies, as it does to every
  // Back Office write (docs/SECOND_STEP.md).
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;

  const v: any = validateStampAdjust(body);
  if (!v.ok) return json({ error: v.error, code: 'bad_request' }, 400);

  // The venue the call is made from, its company (loyalty is per company) and its organisation.
  const venue = await resolveVenue(v.locationId);
  if (!venue.opsLocationId || !venue.companyId) return json({ error: 'That venue could not be found.', code: 'no_venue' }, 404);
  const { data: vloc } = await opsAdmin.from('locations').select('org_id').eq('id', venue.opsLocationId).maybeSingle();
  const venueOrgId: string | null = (vloc as any)?.org_id ?? null;

  // Who is asking: an owner or a manager (never anonymous, never a till). Settled before any
  // customer is read, so a refused caller learns nothing.
  if (!caller || caller.is_anonymous) return json({ error: 'Sign in to Back Office first.', code: 'sign_in' }, 401);
  const roles = await roleFacts(caller, venue.opsLocationId, venue.companyId);
  const role = stampAdjustRole({ user: caller, ...roles, venueOrgId });
  if (!role) {
    console.warn('[loyalty-earn] adjust refused', JSON.stringify({ reason: 'not_allowed', caller_id: caller.id, location_id: venue.opsLocationId }));
    return json({ error: 'Only an owner or a manager can adjust stamps.', code: 'not_allowed' }, 403);
  }

  // The customer must be one of this venue's organisation.
  const { data: cust } = await opsAdmin.from('customers').select('id, org_id').eq('id', v.customerId).is('deleted_at', null).maybeSingle();
  if (!cust || (venueOrgId && String((cust as any).org_id) !== String(venueOrgId))) {
    return json({ error: 'That customer could not be found at this venue.', code: 'not_found' }, 404);
  }

  const { data: prog } = await platformAdmin
    .from('stamp_card_programs')
    .select('id, name, stamps_required, active')
    .eq('id', v.programId)
    .eq('company_id', venue.companyId)
    .maybeSingle();
  if (!prog) return json({ error: 'That stamp card programme could not be found.', code: 'not_found' }, 404);

  const countRedeemed = async (): Promise<number> => {
    const { count } = await opsAdmin
      .from('stamp_transactions')
      .select('id', { count: 'exact', head: true })
      .eq('customer_id', v.customerId)
      .eq('program_id', prog.id)
      .eq('type', 'redeem');
    return count || 0;
  };
  const cardReply = (card: any, redeemed: number) => ({
    id: card?.id ?? null, program_id: prog.id, program_name: prog.name,
    stamps_collected: card?.stamps_collected || 0, completed_count: card?.completed_count || 0,
    stamps_required: prog.stamps_required, redeemed,
    rewards_available: rewardsAvailable(card, redeemed),
    last_stamp_at: card?.last_stamp_at ?? null,
  });
  const readCard = async () => {
    const { data } = await platformAdmin.from('customer_stamp_cards')
      .select('id, stamps_collected, completed_count, last_stamp_at')
      .eq('customer_id', v.customerId).eq('program_id', prog.id).eq('company_id', venue.companyId).maybeSingle();
    return data;
  };

  // A retry of the same Save (same request_id) answers with the card as it is and moves nothing.
  const idemKey = stampAdjustKey(v.requestId);
  const { data: already } = await opsAdmin.from('stamp_transactions').select('id').eq('idempotency_key', idemKey).maybeSingle();
  if (already) return json({ status: 'already_processed', card: cardReply(await readCard(), await countRedeemed()) });

  // The card as it is now (made empty if the customer has none on this programme yet).
  const { data: card } = await platformAdmin.rpc('upsert_customer_stamp_card', {
    p_customer_id: v.customerId, p_program_id: prog.id, p_company_id: venue.companyId,
  });
  if (!card) return json({ error: 'The stamp card could not be read just now. Nothing was changed.', code: 'read_failed' }, 503);
  const redeemed = await countRedeemed();
  const plan: any = applyStampAdjust(card, redeemed, { stampsDelta: v.stampsDelta, rewardsDelta: v.rewardsDelta, stampsRequired: prog.stamps_required });
  if (!plan.ok) return json({ error: plan.error, code: 'refused', card: cardReply(card, redeemed) }, 400);

  // Ledger row FIRST as the claim (UNIQUE idempotency_key settles two racing Saves), then the card.
  const actor = String(caller.email || caller.id || '');
  const { data: ins, error: insErr } = await opsAdmin
    .from('stamp_transactions')
    .insert({
      customer_id: v.customerId,
      program_id: prog.id,
      location_id: venue.opsLocationId,
      stamps: v.stampsDelta,
      type: STAMP_ADJUST_TYPE,
      note: stampAdjustNote({ stampsDelta: v.stampsDelta, rewardsDelta: v.rewardsDelta, rolled: plan.rolled, reason: v.reason, actor }),
      order_ref: null,
      idempotency_key: idemKey,
    })
    .select('id')
    .single();
  if (insErr?.code === '23505') return json({ status: 'already_processed', card: cardReply(await readCard(), redeemed) });
  if (insErr || !ins) {
    console.error('[loyalty-earn] adjust ledger insert failed:', insErr?.message);
    return json({ error: 'The adjustment could not be recorded. Nothing was changed.', code: 'write_failed' }, 500);
  }

  // Move the card, but only from the state we planned against: a stamp earned, or another
  // adjustment, meanwhile would be overwritten otherwise. Zero rows means it moved; the claim is
  // taken back and the screen is told to try again from the fresh figures.
  const changedReply = async () => json({
    error: 'This card changed a moment ago (a stamp or a reward). Check the new figures and try again.',
    code: 'changed', card: cardReply(await readCard(), await countRedeemed()),
  }, 409);
  const { data: moved, error: updErr } = await platformAdmin
    .from('customer_stamp_cards')
    .update({ stamps_collected: plan.stamps_collected, completed_count: plan.completed_count })
    .eq('id', card.id)
    .eq('stamps_collected', card.stamps_collected)
    .eq('completed_count', card.completed_count)
    .select('id, stamps_collected, completed_count, last_stamp_at');
  if (updErr || !moved || moved.length === 0) {
    await opsAdmin.from('stamp_transactions').delete().eq('id', ins.id);
    if (!updErr) return await changedReply();
    console.error('[loyalty-earn] adjust card update failed:', updErr.message);
    return json({ error: 'The card could not be updated. Nothing was changed.', code: 'write_failed', card: cardReply(await readCard(), await countRedeemed()) }, 500);
  }

  // The card guard cannot see a REDEEM: loyalty-redeem never touches the card, it only inserts a
  // ledger row. So a till redeeming this second (completed 1, redeemed 0 → its row lands, recount
  // 1 <= 1, fine) while a manager takes the last reward off (plan: completed 0) would pass both
  // guards and leave the ledger one row in debt: the customer had the drink AND lost the card,
  // and the next card they complete reads "No reward yet". Same shape as loyalty-redeem's post
  // insert race guard: recount AFTER the move, and if the rewards taken now exceed the cards,
  // put the card back (only from the state we set), take the claim back, and say it changed.
  if (v.rewardsDelta < 0 && plan.completed_count - (await countRedeemed()) < 0) {
    await platformAdmin
      .from('customer_stamp_cards')
      .update({ stamps_collected: card.stamps_collected, completed_count: card.completed_count })
      .eq('id', card.id)
      .eq('stamps_collected', plan.stamps_collected)
      .eq('completed_count', plan.completed_count);
    await opsAdmin.from('stamp_transactions').delete().eq('id', ins.id);
    console.warn('[loyalty-earn] adjust raced a redeem, reverted', JSON.stringify({ customer_id: v.customerId, program_id: prog.id, request_id: v.requestId }));
    return await changedReply();
  }

  console.info('[loyalty-earn] adjust', JSON.stringify({ customer_id: v.customerId, program_id: prog.id, stamps_delta: v.stampsDelta, rewards_delta: v.rewardsDelta, by: caller.id, role, request_id: v.requestId }));
  return json({ status: 'ok', ledger_id: ins.id, card: cardReply(moved[0], redeemed) });
}

/**
 * 5.12.270: how much of this check was taken off by an offer given automatically to a segment
 * (offers.auto_segment_id, migration 20270117a), in minor units. Read two ways so every channel is
 * covered: the redemption recorded against the check (online orders are used up by the server at
 * placing), else the promo line booked on the check itself (the POS and the kiosk book it before
 * their redeem call lands). Any failure, or a database without the column yet, is 0: earn as before.
 */
async function segmentOfferMinor(check: any, locKey: string): Promise<number> {
  try {
    const { data: locRow } = await opsAdmin.from('locations').select('org_id').eq('id', locKey).maybeSingle();
    const orgId = locRow?.org_id;
    if (!orgId || !check?.id) return 0;
    const segmentOffers = async (ids: string[]): Promise<Set<string>> => {
      if (!ids.length) return new Set();
      const { data, error } = await opsAdmin.from('offers').select('id, auto_segment_id').eq('org_id', orgId).in('id', ids).not('auto_segment_id', 'is', null);
      if (error) return new Set();
      return new Set((data || []).map((o: any) => String(o.id)));
    };
    const { data: reds } = await opsAdmin.from('promo_redemptions').select('offer_id, discount_value, released_at').eq('org_id', orgId).eq('order_id', String(check.id));
    const live = (reds || []).filter((r: any) => !r.released_at);
    if (live.length) {
      const seg = await segmentOffers([...new Set(live.map((r: any) => String(r.offer_id)))]);
      return Math.round(live.filter((r: any) => seg.has(String(r.offer_id))).reduce((n: number, r: any) => n + (Number(r.discount_value) || 0), 0) * 100);
    }
    const lines: { code: string; amount: number }[] = [];
    for (const d of Array.isArray(check.discounts) ? check.discounts : []) {
      if (d && (d.source === 'promo' || d.type === 'promo') && d.code) lines.push({ code: String(d.code).toUpperCase(), amount: Number(d.amount) || 0 });
    }
    if (check.promo?.code) lines.push({ code: String(check.promo.code).toUpperCase(), amount: Number(check.promo.discount_value) || 0 });
    if (!lines.length) return 0;
    const { data: pcs } = await opsAdmin.from('promo_codes').select('offer_id, code').eq('org_id', orgId).in('code', [...new Set(lines.map((l) => l.code))]);
    const seg = await segmentOffers([...new Set((pcs || []).map((p: any) => String(p.offer_id)))]);
    const segCodes = new Set((pcs || []).filter((p: any) => seg.has(String(p.offer_id))).map((p: any) => String(p.code).toUpperCase()));
    const seen = new Set<string>();
    let total = 0;
    for (const l of lines) { if (segCodes.has(l.code) && !seen.has(l.code)) { seen.add(l.code); total += l.amount; } }
    return Math.round(total * 100);
  } catch (e) {
    console.warn('[loyalty-earn] segment offer read failed:', e instanceof Error ? e.message : String(e));
    return 0;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // Auth
  const authResult = await authenticateCaller(req);
  if (authResult instanceof Response) return authResult;
  const caller = authResult.user;

  // Parse body
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  const {
    customer_id,
    location_id,
    closed_check_id,
    channel = 'pos',
    items: bodyItems = [],
    subtotal,
    staff_id,
  } = body as any;

  // 30 Sep 2026: a hand adjustment from Back Office has no check; it is decided above.
  if ((body as any).action === STAMP_ADJUST_ACTION) return await adjustStamps(req, caller, body);

  if (!customer_id) return json({ error: 'customer_id required' }, 400);
  if (!location_id) return json({ error: 'location_id required' }, 400);
  if (!closed_check_id) return json({ error: 'closed_check_id required' }, 400);

  // ── Resolve company (before anything else — needed for scoping) ─────────
  // v5.5.218: moved above idempotency check so all queries are company-scoped.
  // Prevents cross-company bleed if two companies share a customer_id.
  const resolved = await resolveCompanyForLocation(caller.id, location_id);
  if (resolved instanceof Response) return resolved;
  const companyId = resolved;

  // ── Authority (stage 1) ─────────────────────────────────────────────────
  // customer_id and closed_check_id come from the body, so an anonymous session could mint
  // points for itself. Same rule as loyalty-redeem: a device bound to this venue, a Back Office
  // user of the venue, or the member's own token. Before 20260919a (report) every call earns as
  // before and the ones enforce would refuse are logged; after it they are refused. Before any
  // read.
  const fenceGate = await checkLoyaltyAuthority({
    fn: 'loyalty-earn',
    caller,
    locationId: String(location_id),
    companyId: String(companyId),
    customerId: String(customer_id),
    memberToken: (body as any).member_token,
    closedCheckId: closed_check_id,
    channel,
    deviceHint: deviceHintOf(body),
  });
  // 19 Oct 2026 (v5.11.78, channel parity): ONLY when the fence refused, a customer page that is
  // not a member session may prove its own order with the order's key (_shared/orderProofEarn.ts,
  // the rule in earnFromCheck.ts decideOrderProofEarn). Earn only, for the phone on the check, once
  // per check; refused exactly as before when the proof fails.
  let viaOrder = false;
  if (!fenceGate.allow && (body as any).order_key) {
    const proof = await orderProofFor({
      locationId: String(location_id), customerId: String(customer_id), closedCheckId: String(closed_check_id),
      channel, orderKey: (body as any).order_key,
    });
    if (proof.ok) viaOrder = true;
    else {
      recordAuthority(authorityLogRow({
        fn: 'loyalty-earn', mode: fenceGate.mode, outcome: 'refused',
        decision: { ok: false, reason: proof.reason, callerKind: fenceGate.decision.callerKind },
        user: caller, companyId, locationId: location_id, customerId: customer_id,
        closedCheckId: closed_check_id, channel, deviceHint: deviceHintOf(body),
      }));
    }
  }
  const gate = viaOrder ? { ...fenceGate, allow: true } : fenceGate;
  if (!gate.allow) return gate.response!;

  // ── The check itself ────────────────────────────────────────────────────
  // Read at THIS venue: the id may arrive as the Ops or the Platform id, and only the resolved
  // Ops id counts (closed_checks.location_id is the Ops id the till wrote).
  const venue = await resolveVenue(String(location_id));
  const locKeys = [venue.opsLocationId || uuidOr0(location_id)];
  const { data: check } = await opsAdmin
    .from('closed_checks')
    .select('id, location_id, items, subtotal, total, status, voided, refunded, customer, customer_id, customer_phone, discounts, promo')
    .eq('id', String(closed_check_id))
    .in('location_id', locKeys)
    .maybeSingle();
  const via = viaOrder ? 'order' : (gate.decision.ok ? gate.decision.via : null);
  const source = decideEarnSource({
    mode: gate.mode,
    check: (check as CheckRow) ?? null,
    via,
    member: via === 'member' && gate.memberSession
      ? { customerId: gate.memberSession.customerId, phone: gate.memberSession.phone }
      : null,
  });
  if (source.record) {
    recordAuthority(authorityLogRow({
      fn: 'loyalty-earn', mode: gate.mode,
      outcome: source.use === 'refuse' ? 'refused' : 'would_refuse',
      decision: { ok: false, reason: source.record, callerKind: gate.decision.callerKind },
      user: caller, companyId, locationId: location_id, customerId: customer_id,
      closedCheckId: closed_check_id, channel, deviceHint: deviceHintOf(body),
    }));
  }
  if (source.use === 'refuse') {
    return json({ error: source.error, code: source.code, retryable: source.retryable }, source.status);
  }

  // ── Idempotency check (scoped to company) ─────────────────────────────
  const idempotencyKey = `earn:${closed_check_id}`;
  const alreadyEarned = async () => {
    const { data: byKey } = await opsAdmin
      .from('loyalty_transactions')
      .select('id, points, balance_after')
      .eq('idempotency_key', idempotencyKey)
      .eq('company_id', companyId)
      .maybeSingle();
    if (byKey) return byKey;
    // Round three: one earn per CHECK, whatever key an older client used for it.
    const { data: byCheck } = await opsAdmin
      .from('loyalty_transactions')
      .select('id, points, balance_after')
      .eq('closed_check_id', String(closed_check_id))
      .eq('company_id', companyId)
      .eq('type', 'earn')
      .limit(1)
      .maybeSingle();
    return byCheck;
  };
  const existingTx = await alreadyEarned();

  if (existingTx) {
    // Already processed — return the same result
    const { data: membership } = await platformAdmin
      .from('customer_loyalty')
      .select('points_balance, member_code, tier_id')
      .eq('customer_id', customer_id)
      .eq('company_id', companyId)
      .maybeSingle();
    return json({
      status: 'already_processed',
      points_earned: existingTx.points,
      balance: membership?.points_balance ?? existingTx.balance_after,
      member_code: membership?.member_code ?? null,
    });
  }

  // ── Get loyalty config ─────────────────────────────────────────────────
  const config = await getOrCreateConfig(companyId);
  if (!config || !config.enabled) {
    return json({ status: 'loyalty_disabled', points_earned: 0 });
  }

  // ── Ensure membership (auto-enroll on first purchase) ──────────────────
  const memberResult = await ensureMembership(customer_id, companyId, config);
  if (memberResult instanceof Response) return memberResult;
  const { membership, isNew } = memberResult;

  // ── What to earn on: the check (round three), or the body while the check has not landed ──
  let items: any[] = Array.isArray(bodyItems) ? bodyItems : [];
  let qualifyingMinor: number;
  if (source.use === 'check' && check) {
    const ids = checkItemIds(check as CheckRow);
    let menu: any[] = [];
    if (ids.length) {
      const { data: m } = await opsAdmin
        .from('menu_items')
        .select('id, cat, cats, parent_id')
        .in('location_id', locKeys)
        .in('id', ids.slice(0, 500));
      menu = m || [];
      // A variant's parent may not be on the check: fetch the parents the menu rows name.
      const parents = [...new Set(menu.map((r: any) => r.parent_id).filter((p: any) => p && !menu.some((x: any) => x.id === p)))];
      if (parents.length) {
        const { data: pm } = await opsAdmin.from('menu_items').select('id, cat, cats, parent_id').in('location_id', locKeys).in('id', parents.slice(0, 500));
        menu = menu.concat(pm || []);
      }
    }
    items = earnItemsFromCheck(check as CheckRow, menu);
    const cap = checkCapMinor(check as CheckRow);
    qualifyingMinor = items.length ? calculateQualifyingAmount(items, config) : cap;
    if (cap > 0) qualifyingMinor = Math.min(qualifyingMinor, cap);
  } else if (items.length > 0) {
    qualifyingMinor = calculateQualifyingAmount(items, config);
  } else {
    // Fallback: use subtotal (already in currency units, convert to minor)
    qualifyingMinor = Math.round(Number(subtotal || 0) * 100);
  }

  // 5.12.270 (Peter, 10 Dec 2026: "100% off shouldn't get loyalty"): an offer given automatically
  // to a segment (owners, friends and family ...) takes its discount off what earns. A sale it
  // made free earns nothing, points or stamps (the return just below); a part discount earns on
  // what was left to pay. Other promo codes earn exactly as before.
  if (source.use === 'check' && check && qualifyingMinor > 0) {
    const off = await segmentOfferMinor(check as any, locKeys[0]);
    if (off > 0) qualifyingMinor = Math.max(0, qualifyingMinor - off);
  }

  if (qualifyingMinor <= 0) {
    return json({
      status: 'no_qualifying_amount',
      points_earned: 0,
      balance: membership.points_balance,
      member_code: membership.member_code,
      is_new_member: isNew,
    });
  }

  // ── Get tier multiplier ────────────────────────────────────────────────
  let tierMultiplier = 1.0;
  let tierName: string | null = null;
  if (membership.tier_id) {
    const { data: tier } = await platformAdmin
      .from('loyalty_tiers')
      .select('name, points_multiplier')
      .eq('id', membership.tier_id)
      .maybeSingle();
    if (tier) {
      tierMultiplier = Number(tier.points_multiplier) || 1.0;
      tierName = tier.name;
    }
  }

  // ── Check earning rules for bonus multipliers ──────────────────────────
  // Future: evaluate loyalty_earning_rules for time/product bonuses.
  // For now, just use the base config + tier multiplier.

  // ── Points + stamps can each be turned off (points-only / stamps-only / both) ──
  const pointsOn = config.points_enabled !== false;
  const stampsOn = config.stamps_enabled !== false;

  // ── Points (only when points collection is enabled) ─────────────────────
  // When points are off (stamp-cards-only venue), or the order earns 0 points, we DON'T
  // early-return — we fall through so stamp cards still get awarded below.
  let pointsEarned = 0;
  let promoBonus = 0;   // v5.11.81: a bonus points promo code's points (see below)
  let newBalance = membership.points_balance;
  if (pointsOn) {
    pointsEarned = calculatePoints(
      qualifyingMinor,
      Number(config.points_per_currency_unit) || 1,
      tierMultiplier,
      config.points_rounding || 'floor',
    );
    // v5.11.81 (channel parity: "non money rewards ignored on every channel"): a bonus points
    // promo code used on this sale ("Double points weekend", reward_value points) credits its
    // points with the sale, once (they ride this earn's own row, earn:<check>). It credited none.
    // Read from the booked check's own promo line, at this venue's organisation only.
    if (check) {
      try {
        const codes = promoCodesOnCheck(check as any);
        if (codes.length) {
          const { data: locRow } = await opsAdmin.from('locations').select('org_id').eq('id', locKeys[0]).maybeSingle();
          if (locRow?.org_id) {
            const { data: pcs } = await opsAdmin.from('promo_codes').select('offer_id, code').eq('org_id', locRow.org_id).in('code', codes);
            const offerIds = [...new Set((pcs || []).map((p: any) => p.offer_id).filter(Boolean))];
            if (offerIds.length) {
              const { data: offs } = await opsAdmin.from('offers').select('id, reward_type, reward_value')
                .eq('org_id', locRow.org_id).in('id', offerIds).eq('reward_type', 'points_bonus');
              promoBonus = (offs || []).reduce((n: number, o: any) => n + Math.max(0, Math.round(Number(o.reward_value) || 0)), 0);
            }
          }
        }
      } catch (e) { console.warn('[loyalty-earn] promo bonus read failed:', e instanceof Error ? e.message : String(e)); }
    }
    pointsEarned += promoBonus;
    if (pointsEarned > 0) {
      // Round three: the ledger row is the CLAIM and goes in first. earn:<check> is unique, so
      // of two racing calls exactly one writes it; the other is told already_processed and moves
      // nothing. balance_after is corrected once the balance has moved.
      const { data: claim, error: claimErr } = await opsAdmin.from('loyalty_transactions').insert({
        customer_id,
        company_id: companyId,
        location_id,
        type: 'earn',
        points: pointsEarned,
        balance_after: (membership.points_balance || 0) + pointsEarned,
        source: 'purchase',
        channel,
        closed_check_id,
        idempotency_key: idempotencyKey,
        qualifying_amount_minor: qualifyingMinor,
        multiplier_applied: tierMultiplier,
        tier_at_time: tierName,
        staff_id: staff_id || null,
      }).select('id').single();
      if (claimErr || !claim) {
        const again = await alreadyEarned();
        if (again) {
          return json({ status: 'already_processed', points_earned: again.points, balance: again.balance_after, member_code: membership.member_code });
        }
        return json({ error: `Failed to record the earn: ${claimErr?.message || 'no row'}` }, 500);
      }

      const nb = await updateBalance(membership.id, pointsEarned);
      if (nb === null) {
        // The balance did not move: take the claim back so a retry can do the whole job.
        await opsAdmin.from('loyalty_transactions').delete().eq('id', claim.id);
        return json({ error: 'Failed to update balance — concurrent modification' }, 409);
      }
      newBalance = nb;
      await opsAdmin.from('loyalty_transactions').update({ balance_after: nb }).eq('id', claim.id);

      // Lifetime stats
      await platformAdmin
        .from('customer_loyalty')
        .update({
          points_earned_total: (membership.points_earned_total || 0) + pointsEarned,
          visit_count: (membership.visit_count || 0) + 1,
          lifetime_spend_minor: (membership.lifetime_spend_minor || 0) + qualifyingMinor,
        })
        .eq('id', membership.id);

      // Registration bonus transaction (if new member with bonus). v5.5.321: the bonus was
      // already credited into points_balance at enrollment, so balance_after is the bonus itself.
      if (isNew && (config.registration_bonus || 0) > 0) {
        await opsAdmin.from('loyalty_transactions').insert({
          customer_id,
          company_id: companyId,
          location_id,
          type: 'bonus',
          points: config.registration_bonus,
          balance_after: config.registration_bonus,
          source: 'welcome',
          channel,
          idempotency_key: `welcome:${customer_id}:${companyId}`,
          note: 'Welcome bonus',
        });
      }
    }
  }

  // ── Stamp cards — award stamps for qualifying items (only when enabled) ──
  let stampsAwarded: { program_id: string; program_name: string; stamps: number; new_total: number; completed: boolean }[] = [];
  if (stampsOn) try {
    // Fetch active stamp card programs for this company
    const { data: programs } = await platformAdmin
      .from('stamp_card_programs')
      .select('id, name, icon, stamps_required, qualifying_category_ids, qualifying_item_ids')
      .eq('company_id', companyId)
      .eq('active', true);

    if (programs && programs.length > 0 && Array.isArray(items) && items.length > 0) {
      // Qualifying categories/items match by id OR by name across the company (18 Sep 2026:
      // menus are per site, cards are per company). Never throws; null = id match only.
      const stampNames = await loadStampNameIndex(opsAdmin, programs, items as any[]);
      for (const prog of programs) {
        const qualifyingCount = countQualifyingStamps(items as any[], prog, stampNames);

        if (qualifyingCount <= 0) continue;

        // Idempotency: skip if stamps already awarded for this check
        const stampIdemKey = `stamp:${closed_check_id}:${prog.id}`;
        const { data: existingStamp } = await opsAdmin
          .from('stamp_transactions')
          .select('id')
          .eq('idempotency_key', stampIdemKey)
          .maybeSingle();
        if (existingStamp) continue;

        // Get or create customer stamp card (upsert to avoid race condition)
        const { data: card } = await platformAdmin.rpc('upsert_customer_stamp_card', {
          p_customer_id: customer_id,
          p_program_id: prog.id,
          p_company_id: companyId,
        });
        if (!card) continue;

        let newStamps = (card.stamps_collected || 0) + qualifyingCount;
        let completions = card.completed_count || 0;
        let completedThisOrder = false;

        // Handle completions (may complete multiple times if large order)
        while (newStamps >= prog.stamps_required) {
          newStamps -= prog.stamps_required;
          completions += 1;
          completedThisOrder = true;
        }

        // Update the stamp card
        await platformAdmin
          .from('customer_stamp_cards')
          .update({
            stamps_collected: newStamps,
            completed_count: completions,
            last_stamp_at: new Date().toISOString(),
          })
          .eq('id', card.id);

        // Audit trail on ops DB (with idempotency key)
        await opsAdmin.from('stamp_transactions').insert({
          customer_id,
          program_id: prog.id,
          location_id,
          stamps: qualifyingCount,
          trigger_item_name: (items as any[]).filter(i => !i.isComp && !i.isGiftCard && !i.noStamp).map(i => i.name).join(', ').slice(0, 200),
          order_ref: String(closed_check_id),
          type: 'earn',
          idempotency_key: stampIdemKey,
        });

        stampsAwarded.push({
          program_id: prog.id,
          program_name: prog.name,
          stamps: qualifyingCount,
          new_total: newStamps,
          completed: completedThisOrder,
        });
      }
    }
  } catch (e) {
    console.warn('[loyalty-earn] stamp card processing failed (non-fatal):', e);
  }

  // ── Tier evaluation — auto-upgrade to highest qualifying tier ───────────
  let newTierName = tierName;
  try {
    const updatedStats = {
      points_earned_total: (membership.points_earned_total || 0) + pointsEarned,
      visit_count: (membership.visit_count || 0) + 1,
      lifetime_spend_minor: (membership.lifetime_spend_minor || 0) + qualifyingMinor,
    };

    const { data: allTiers } = await platformAdmin
      .from('loyalty_tiers')
      .select('id, name, min_points_earned, min_visits, min_spend_minor, points_multiplier, sort_order')
      .eq('company_id', companyId);

    if (allTiers && allTiers.length > 0) {
      // v5.5.312: pick the highest tier the customer qualifies for, ranked by
      // the actual qualification thresholds — NOT by sort_order. The tier
      // editor has no sort_order input, so every tier is created with
      // sort_order=0; ordering by it gave an arbitrary "highest" tier. Rank by
      // min_points_earned, then min_spend_minor, then min_visits (all desc) so
      // the most demanding qualifying tier always wins, deterministically.
      const qualifiedTier = allTiers
        .filter(t =>
          updatedStats.points_earned_total >= (t.min_points_earned || 0) &&
          updatedStats.visit_count >= (t.min_visits || 0) &&
          updatedStats.lifetime_spend_minor >= (t.min_spend_minor || 0)
        )
        .sort((a, b) =>
          (b.min_points_earned || 0) - (a.min_points_earned || 0) ||
          (b.min_spend_minor || 0) - (a.min_spend_minor || 0) ||
          (b.min_visits || 0) - (a.min_visits || 0)
        )[0] || null;

      const newTierId = qualifiedTier?.id || null;

      // Upgrade or assign tier if it changed
      if (newTierId !== membership.tier_id) {
        await platformAdmin
          .from('customer_loyalty')
          .update({
            tier_id: newTierId,
            tier_qualified_at: newTierId ? new Date().toISOString() : null,
          })
          .eq('id', membership.id);

        if (qualifiedTier) {
          newTierName = qualifiedTier.name;
          console.log(`[loyalty-earn] Tier ${membership.tier_id ? 'upgraded' : 'assigned'}: ${qualifiedTier.name} for customer ${customer_id}`);
        } else {
          newTierName = null;
          console.log(`[loyalty-earn] Tier removed for customer ${customer_id} — no longer qualifies`);
        }
      }
    }
  } catch (e) {
    console.warn('[loyalty-earn] tier evaluation failed (non-fatal):', e);
  }

  return json({
    status: 'ok',
    points_earned: pointsEarned,
    balance: newBalance,
    member_code: membership.member_code,
    tier: newTierName,
    is_new_member: isNew,
    qualifying_amount_minor: qualifyingMinor,
    multiplier: tierMultiplier,
    stamps_awarded: stampsAwarded.length > 0 ? stampsAwarded : undefined,
  });
});
