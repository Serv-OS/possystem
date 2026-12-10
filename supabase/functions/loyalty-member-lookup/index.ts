// supabase/functions/loyalty-member-lookup/index.ts
//
// Authenticated lookup: find a loyalty member by code, phone, or customer_id.
// Used by POS/kiosk staff to identify a customer at checkout.
//
// POST: {
//   location_id,
//   view?: 'identity', -- 5.12.277: only who they are, their code and points (the POS QR scan); nobody is enrolled
//   member_code?,     -- "SRV-XXXXXX"
//   phone?,           -- raw phone number
//   customer_id?,     -- direct customer UUID
// }
//
// Returns: {
//   found, customer_id, member_code, name, phone, email,
//   points_balance, tier, rewards_available[], gift_cards[]
// }
// or, for a caller without authority, the limited reply
// { found, enrolled, limited, loyalty_enabled, points_enabled, stamps_enabled } (_shared/memberReply.ts).
// Round three (18 Sep 2026): ENFORCED NOW (modeOverride 'enforce', no report period, as it has no
// callers), every customer read fenced to the venue's org, location_id must be an id.
//
// CALLERS (checked 18 Sep 2026): none in src/. The till, host stand and kiosk look members up
// through loyalty-balance (src/lib/customerLookup.js fetchCustomerByPhone) or loyalty-otp.

import {
  cors, json, opsAdmin, platformAdmin, authenticateCaller,
  resolveCompanyForLocation, getOrCreateConfig, ensureMembership, checkLoyaltyAuthority,
  uuidOr0, deviceHintOf,
} from '../_shared/loyalty-utils.ts';
import { giftCardRecipientFilter, cardBelongsToPhone } from '../_shared/giftCardMatch.ts';
import { limitedMemberReply } from '../_shared/memberReply.ts';
import { phoneRegionFromCurrency } from '../_shared/phoneKey.js';
import { readCustomerByPhone } from '../_shared/customerPhoneRead.js';

// 5.12.279: THE QUICK ANSWER FOR A POS SCAN.
// Measured at Mozz Sandy on 5.12.277: 2.5 seconds, nearly all of it waiting on reads made one after
// another (the Platform database is in Europe, the venue and this function are in the US).
//   1. The venue's company and organisation never change, so they are remembered for 10 minutes
//      in this running copy of the function (venueFacts).
//   2. Once the customer id is known, the customer, the authority check and the loyalty settings
//      are read AT THE SAME TIME, not one after the other.
// The checks are the same ones as before: only their order in time changes.
type VenueFacts = { companyId: string; orgId: string; at: number };
const VENUE_TTL_MS = 10 * 60 * 1000;
const venueCache = new Map<string, VenueFacts>();
async function venueFacts(callerId: string, locationId: string): Promise<{ facts: VenueFacts; cached: boolean } | Response | null> {
  const hit = venueCache.get(locationId);
  if (hit && Date.now() - hit.at < VENUE_TTL_MS) return { facts: hit, cached: true };
  const [resolved, platLocRes] = await Promise.all([
    resolveCompanyForLocation(callerId, locationId),
    platformAdmin.from('locations').select('ops_location_id')
      .or(`ops_location_id.eq.${uuidOr0(locationId)},id.eq.${uuidOr0(locationId)}`).limit(1).maybeSingle(),
  ]);
  if (resolved instanceof Response) return resolved;
  const opsId = platLocRes.data?.ops_location_id;
  if (!opsId) return null;
  const { data: opsLoc } = await opsAdmin.from('locations').select('org_id').eq('id', uuidOr0(opsId)).maybeSingle();
  if (!opsLoc?.org_id) return null;
  const facts = { companyId: String(resolved), orgId: String(opsLoc.org_id), at: Date.now() };
  venueCache.set(locationId, facts);
  return { facts, cached: false };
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

  const { location_id, member_code, phone, customer_id } = body as any;

  if (!location_id) return json({ error: 'location_id required' }, 400);
  if (!member_code && !phone && !customer_id) {
    return json({ error: 'member_code, phone, or customer_id required' }, 400);
  }

  // ── 5.12.279: the quick answer (view 'identity', by member code or customer id) ──
  if ((body as any).view === 'identity' && (member_code || customer_id)) {
    const t0 = Date.now();
    const v = await venueFacts(caller.id, String(location_id));
    if (v instanceof Response) return v;
    if (!v) return json({ found: false, error: 'Customer not found' }, 404);
    const { companyId: coId, orgId: org } = v.facts;
    const t1 = Date.now();
    let cid: string | null = customer_id ? String(customer_id) : null;
    let member: any = null;
    if (!cid) {
      const { data } = await platformAdmin.from('customer_loyalty').select('customer_id, member_code, points_balance')
        .eq('member_code', String(member_code).toUpperCase().trim()).eq('company_id', coId).maybeSingle();
      member = data; cid = data?.customer_id || null;
    }
    if (!cid) return json({ found: false, error: 'Customer not found' }, 404);
    const t2 = Date.now();
    const [custRes, gate, cfgRes, memRes] = await Promise.all([
      opsAdmin.from('customers').select('id, name, phone, email, allergens').eq('id', uuidOr0(cid)).eq('org_id', org).is('deleted_at', null).maybeSingle(),
      checkLoyaltyAuthority({
        fn: 'loyalty-member-lookup', caller, locationId: String(location_id), companyId: coId, customerId: String(cid),
        memberToken: (body as any).member_token, channel: (body as any).channel ?? null, modeOverride: 'enforce', deviceHint: deviceHintOf(body),
      }),
      platformAdmin.from('loyalty_config').select('enabled, points_enabled, stamps_enabled').eq('company_id', coId).maybeSingle(),
      member ? Promise.resolve({ data: member }) : platformAdmin.from('customer_loyalty').select('member_code, points_balance').eq('customer_id', cid).eq('company_id', coId).maybeSingle(),
    ]);
    const cust = custRes.data, cfg = cfgRes.data, m = (memRes as any).data;
    console.info('[loyalty-member-lookup] identity', { ms: Date.now() - t0, venueMs: t1 - t0, venueCached: v.cached, memberMs: t2 - t1, togetherMs: Date.now() - t2, found: !!cust, allowed: gate.allow });
    if (!cust) return json({ found: false, error: 'Customer not found' }, 404);
    if (!gate.allow) {
      if (!m) return json({ found: false, error: 'Customer not found' }, 404);
      return json(limitedMemberReply(cfg));
    }
    const on = cfg?.enabled ?? false;
    return json({
      found: true, view: 'identity',
      customer_id: cust.id, name: cust.name, phone: cust.phone, email: cust.email, allergens: cust.allergens || [],
      loyalty_enabled: on, points_enabled: on && cfg?.points_enabled !== false, stamps_enabled: on && cfg?.stamps_enabled !== false,
      member_code: m?.member_code || null, points_balance: m?.points_balance ?? 0,
    });
  }

  // ── Resolve company ────────────────────────────────────────────────────
  // 5.12.277: the company and the venue's Ops id are read at the same time (they were one after the
  // other; this function crosses two databases and every wait counts at a POS scan).
  const [resolved, platLocRes] = await Promise.all([
    resolveCompanyForLocation(caller.id, location_id),
    platformAdmin
      .from('locations')
      .select('ops_location_id')
      .or(`ops_location_id.eq.${uuidOr0(location_id)},id.eq.${uuidOr0(location_id)}`)
      .limit(1)
      .maybeSingle(),
  ]);
  if (resolved instanceof Response) return resolved;
  const companyId = resolved;

  // ── Resolve org_id for customer queries ────────────────────────────────
  // Round three: location_id reaches a PostgREST filter, so only a real id gets there.
  // Lockdown step 1: Platform locations has NO org_id column (the old select failed, so this
  // always answered 404). The org is on the Ops row (_shared/orgScope.ts).
  const locData = platLocRes.data;
  const { data: opsLoc } = locData?.ops_location_id
    ? await opsAdmin.from('locations').select('org_id, currency').eq('id', uuidOr0(locData.ops_location_id)).maybeSingle()
    : { data: null as any };

  const orgId = opsLoc?.org_id;
  // Every customer read below is fenced to this venue's org. Without an org nothing is found.
  if (!orgId) return json({ found: false, error: 'Customer not found' }, 404);

  // ── Find the customer ──────────────────────────────────────────────────
  let custId: string | null = customer_id ? String(customer_id) : null;
  let custData: any = null;

  if (member_code && !custId) {
    // Look up by member code → get customer_id
    const { data: membership } = await platformAdmin
      .from('customer_loyalty')
      .select('customer_id')
      .eq('member_code', member_code.toUpperCase().trim())
      .eq('company_id', companyId)
      .maybeSingle();
    custId = membership?.customer_id || null;
  }

  if (phone && !custId && orgId) {
    // Look up by phone in ops DB, by the one phone match key in this venue's region (29 Sep 2026)
    const { data: customer } = await readCustomerByPhone(opsAdmin, {
      orgId, phone: String(phone), region: phoneRegionFromCurrency(opsLoc?.currency),
    });
    custId = customer?.id || null;
  }

  if (!custId) {
    return json({ found: false, error: 'Customer not found' }, 404);
  }

  // ── Get customer profile from ops DB ───────────────────────────────────
  // Round three: customer_id came from the body and was read with no org filter, so any
  // customer of any tenant could be looked up (and enrolled below) by id. Fenced to this org.
  const { data: customer } = await opsAdmin
    .from('customers')
    .select('id, name, phone, email, allergens')
    .eq('id', uuidOr0(custId))
    .eq('org_id', orgId)
    .is('deleted_at', null)
    .maybeSingle();

  if (!customer) {
    return json({ found: false, error: 'Customer not found' }, 404);
  }

  // ── Who may see the full member (database fence stage 1) ───────────────
  // This returns name, phone, email, allergens, points and rewards for a phone number, and any
  // session could call it. Full detail now needs staff of the venue, a device bound to the
  // venue, or the member's own token (same rule as loyalty-redeem). Anybody else gets only what
  // a sign in prompt needs: is this number a member, and are points and stamps on. The limited
  // reply never enrols.
  const gate = await checkLoyaltyAuthority({
    fn: 'loyalty-member-lookup',
    caller,
    locationId: String(location_id),
    companyId: String(companyId),
    customerId: String(customer.id),
    memberToken: (body as any).member_token,
    channel: (body as any).channel ?? null,
    // ENFORCED ALWAYS, whatever LOYALTY_AUTHORITY_MODE and the fence say. Nothing in src/ calls
    // this function, so there is no real caller a refusal could break.
    modeOverride: 'enforce',
    deviceHint: deviceHintOf(body),
  });
  if (!gate.allow) {
    const [{ data: cfg }, { data: member }] = await Promise.all([
      platformAdmin.from('loyalty_config').select('enabled, points_enabled, stamps_enabled').eq('company_id', companyId).maybeSingle(),
      platformAdmin.from('customer_loyalty').select('id').eq('customer_id', customer.id).eq('company_id', companyId).maybeSingle(),
    ]);
    if (!member) return json({ found: false, error: 'Customer not found' }, 404);
    return json(limitedMemberReply(cfg));
  }

  // ── 5.12.277: WHO IS THIS, and nothing more (view: 'identity') ─────────
  // A QR scan at the POS only needs to put the customer on the order: who they are, their code
  // and their points. Rewards, gift cards, visit stats and enrolling them are left to checkout,
  // which reads them anyway. Asked for by the POS scan (store.lookupScannedCustomer). Same
  // authority check as the full reply (it has just passed above). Nobody is enrolled here.
  if ((body as any).view === 'identity') {
    const [{ data: cfg }, { data: m }] = await Promise.all([
      platformAdmin.from('loyalty_config').select('enabled, points_enabled, stamps_enabled').eq('company_id', companyId).maybeSingle(),
      platformAdmin.from('customer_loyalty').select('member_code, points_balance').eq('customer_id', customer.id).eq('company_id', companyId).maybeSingle(),
    ]);
    const on = cfg?.enabled ?? false;
    return json({
      found: true, view: 'identity',
      customer_id: customer.id, name: customer.name, phone: customer.phone, email: customer.email, allergens: customer.allergens || [],
      loyalty_enabled: on, points_enabled: on && cfg?.points_enabled !== false, stamps_enabled: on && cfg?.stamps_enabled !== false,
      member_code: m?.member_code || null, points_balance: m?.points_balance ?? 0,
    });
  }

  // ── Get or create loyalty membership ───────────────────────────────────
  const config = await getOrCreateConfig(companyId);
  const loyaltyEnabled = config?.enabled ?? false;

  let loyaltyData: any = null;
  let tier: any = null;
  let affordableRewards: any[] = [];

  if (loyaltyEnabled) {
    const memberResult = await ensureMembership(custId, companyId, config);
    if (!(memberResult instanceof Response)) {
      const { membership } = memberResult;
      loyaltyData = membership;

      // Get tier
      if (membership.tier_id) {
        const { data: t } = await platformAdmin
          .from('loyalty_tiers')
          .select('name, color, icon, points_multiplier')
          .eq('id', membership.tier_id)
          .maybeSingle();
        tier = t;
      }

      // Get available rewards
      const { data: allRewards } = await platformAdmin
        .from('loyalty_rewards')
        .select('id, name, description, icon, points_cost, reward_type, reward_value, channels')
        .eq('company_id', companyId)
        .eq('active', true)
        .order('sort_order');

      affordableRewards = (allRewards || []).filter(r =>
        r.points_cost <= membership.points_balance
      );
    }
  }

  // ── Get linked gift cards ──────────────────────────────────────────────
  let giftCards: any[] = [];
  try {
    // 18 Sep 2026: matched on the customer's PHONE only (never email: a member can set any email
    // in the portal with no verification) and returned WITHOUT the card id. This function accepts
    // any session including an anonymous one, and gift-redeem spends a card by its id, so an id
    // here is as good as the code. last4 and balance are all a lookup needs.
    const filter = giftCardRecipientFilter(customer.phone);
    if (filter) {
      const { data: cards } = await platformAdmin
        .from('gift_cards')
        .select('code_last4, balance_minor, status, expires_at, recipient_phone')
        .eq('company_id', companyId)
        .eq('status', 'active')
        .or(filter);
      // The filter is a wide net (cards typed as '07931 123 456' must still be found); the match
      // is the normalised phone, row by row.
      giftCards = (cards || []).filter(c => cardBelongsToPhone(c, customer.phone)).map(c => ({
        last4: c.code_last4,
        balance: c.balance_minor,
        expires_at: c.expires_at,
      }));
    }
  } catch (e) {
    // Gift card lookup is non-critical
    console.warn('[loyalty-member-lookup] gift card lookup failed:', e);
  }

  // ── Get visit stats from ops DB ────────────────────────────────────────
  const { data: locStats } = await opsAdmin
    .from('customer_locations')
    .select('visit_count, lifetime_revenue, last_visit_at')
    .eq('customer_id', custId)
    .eq('location_id', location_id)
    .maybeSingle();

  return json({
    found: true,
    customer_id: customer.id,
    name: customer.name,
    phone: customer.phone,
    email: customer.email,
    allergens: customer.allergens || [],

    // Loyalty
    loyalty_enabled: loyaltyEnabled,
    points_enabled: loyaltyEnabled && (config?.points_enabled !== false),
    stamps_enabled: loyaltyEnabled && (config?.stamps_enabled !== false),
    member_code: loyaltyData?.member_code || null,
    points_balance: loyaltyData?.points_balance ?? 0,
    points_earned_total: loyaltyData?.points_earned_total ?? 0,
    tier: tier ? {
      name: tier.name,
      color: tier.color,
      icon: tier.icon,
      multiplier: tier.points_multiplier,
    } : null,
    rewards_available: affordableRewards,

    // Gift cards
    gift_cards: giftCards,

    // Visit stats
    visit_count: locStats?.visit_count ?? 0,
    lifetime_spend: locStats?.lifetime_revenue ?? 0,
    last_visit_at: locStats?.last_visit_at ?? null,

    // Membership dates
    enrolled_at: loyaltyData?.enrolled_at || null,
    referral_code: loyaltyData?.referral_code || null,
  });
});

