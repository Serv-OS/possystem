// supabase/functions/loyalty-otp/index.ts
//
// Customer-facing OTP authentication for the loyalty portal.
// No auth required (public endpoint — customers are not Supabase users).
//
// POST action=send:
//   { action: 'send', phone: '+447931...', company_id: 'uuid' }
//   → starts a Twilio Verify verification (Twilio generates + sends the code over SMS)
//   → returns { sent: true }
//
// POST action=verify:
//   { action: 'verify', phone: '+447931...', company_id: 'uuid', code: '123456' }
//   → checks the code via Twilio Verify, then returns customer + loyalty data
//   → returns { verified: true, token: '<session_token>', customer: {...}, loyalty: {...} }
//
// POST action=ensure_service (22 Oct 2026, staff of the venue, the service role or the nightly job's key):
//   { action: 'ensure_service', location_id: '<ops id>', fix?: true }
//   → makes or repairs the venue's own Twilio Verify service, answers its state in plain words
// POST action=audit (the service role or the nightly job's key; staff for their own company_id):
//   { action: 'audit', fix?: true, company_id?: 'uuid' }
//   → every venue in the Platform database: ensure, record (Ops loyalty_otp_service_audit),
//     alert on the activity feed when still not right. pg_cron job loyalty-otp-audit, 04:10 UTC.
//   Deploy with --no-verify-jwt (as today: the kiosk and portal send the public key; the cron job
//   sends only the x-cron-key header).
//
// Code generation, delivery, expiry, and per-verification attempt limits are all handled by
// Twilio Verify (see _shared/twilio-verify.ts) — we no longer generate/store/compare codes. This
// fixes raw-A2P deliverability blocks (e.g. carrier/fraud error 30453).
// A "session token" is a signed HMAC of (customer_id + timestamp) — lightweight, no Supabase auth
// needed. The portal sends this token on subsequent requests (refresh / update_profile).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { startVerification, checkVerification, verifyConfigured, getVerifyServiceName } from '../_shared/twilio-verify.ts';
import { sameServiceName } from '../_shared/otpName.js';
import { ensureVenueService, auditVenues, recordVenueResult, recordAuditRun } from '../_shared/otpService.ts';
import { AUDIT_KEY_CHECK, auditAccess, isUuid, sendShouldRecord } from '../_shared/otpServiceRules.js';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { createCallerFacts } from '../_shared/callerFacts.ts';
import { createSessionToken as mintSessionToken, verifySessionToken as readSessionToken } from '../_shared/loyalty-session.ts';
import { giftCardRecipientFilter, memberGiftCards, MEMBER_GIFT_CARD_COLUMNS } from '../_shared/giftCardMatch.ts';
import { resolveSenderForOrg } from '../_shared/sending-domain.ts';
import { maskEmail } from '../_shared/customerMergePlan.js';
import { orgPhoneRegion, smsPhoneKey, phoneKeyReadable, phoneRegionFromCurrency } from '../_shared/phoneKey.js';
import { readCustomerByPhone } from '../_shared/customerPhoneRead.js';
import {
  JOIN_MESSAGES, joinMessage, saveMemberProfile, joinNotice, providerEmailRequest, pickPortalVenue, portalVenueName,
} from '../_shared/portalEmailJoin.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const opsAdmin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  SERVICE_ROLE,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const OTP_SECRET = Deno.env.get('OTP_HMAC_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? 'fallback-secret';

// ── Per-LOCATION Verify service ─────────────────────────────────────────
// Each LOCATION gets its OWN Twilio Verify service so its code SMS carries ITS name — one shared
// service means one name for everyone (the "POSUP" bug), and even one per COMPANY clobbers
// sister venues (a multi-site company saw location B's name on location A's codes). The VA… sid
// is stored as a hidden config row in message_templates (message_type
// 'loyalty_otp_service:<locationId>'; legacy company-wide rows use the bare type) — invisible to
// the BO editor (which only lists types registered in message-types.ts).
//
// 22 Oct 2026 (v5.11.94): the service is made and kept right by ONE shared module,
// _shared/otpService.ts (ensureVenueService), used by the send below, by the new ensure_service
// and audit actions here, by message-templates (Save name, Reset, the Fix button), by
// location-admin (a rename), provision-location (a new venue) and loyalty-config (loyalty switched
// on). A pg_cron job (migration 20261022b, Ops) runs the audit every night at 04:10 UTC.
const VERIFY_SID_TYPE = 'loyalty_otp_service';
const sidRowType = (locationId?: string | null) =>
  locationId ? `${VERIFY_SID_TYPE}:${locationId}` : VERIFY_SID_TYPE;

async function getVerifySidRow(companyId: string, rowType: string): Promise<string | null> {
  try {
    const { data } = await platformAdmin
      .from('message_templates')
      .select('body_text')
      .eq('company_id', companyId)
      .eq('message_type', rowType)
      .eq('channel', 'sms')
      .maybeSingle();
    const sid = String(data?.body_text || '').trim();
    return sid.startsWith('VA') ? sid : null;
  } catch {
    return null;
  }
}

// ── Who may ask about a venue's text service ────────────────────────────
// loyalty-otp is public (the kiosk and the portal call it with the bare public key), so the two
// service actions decide for themselves: the service role, the pg_cron job's key (asked of the
// database: loyalty_otp_cron_ok, 20261022b), or a signed in member of staff for the venue or
// company asked about. Any other caller is refused. Staff is the rule the money functions use
// (callerFacts.ts): a user_locations link, a verified super admin, or a Platform company role.
const facts = createCallerFacts({
  ops: opsAdmin, platform: platformAdmin, env: (name) => Deno.env.get(name),
  otpSecret: OTP_SECRET, json,
});

async function signedInCaller(req: Request): Promise<any | null> {
  const raw = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!raw || raw === SERVICE_ROLE) return null;
  try {
    const { data: { user } } = await opsAdmin.auth.getUser(raw);
    return user ?? null;
  } catch {
    return null;
  }
}

async function serviceActionAccess(req: Request, scope: { locationId: string | null; companyId: string | null }) {
  const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
  const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
  let check: { data: unknown; error: unknown } | null = null;
  let staff = false;
  if (!service && key) {
    const r = await opsAdmin.rpc(AUDIT_KEY_CHECK, { p_key: key });
    check = { data: r.data, error: r.error };
  } else if (!service) {
    const user = await signedInCaller(req);
    if (user && (scope.locationId || scope.companyId)) staff = await facts.callerIsStaffFor(user, scope.locationId, scope.companyId);
  }
  return auditAccess({ service, staff, key, check });
}

// ensure_service { location_id, fix? }: one venue's service, made or repaired, answered in full.
// audit { fix?, company_id? }: every venue in the Platform database; staff may run it for their
// own company only (company_id required and the caller must be staff of one of its venues).
async function handleServiceAction(req: Request, body: Record<string, unknown>, action: string): Promise<Response> {
  const fix = body.fix !== false;
  if (action === 'ensure_service') {
    const locationId = typeof body.location_id === 'string' ? body.location_id.trim() : '';
    if (!isUuid(locationId)) return json({ error: 'location_id required' }, 400);
    const access = await serviceActionAccess(req, { locationId, companyId: null });
    if (!access.ok) return json({ error: access.reason === 'needs_database_update' ? 'This needs a database update (20261022b).' : 'not authorised', reason: access.reason }, access.status);
    // The company is resolved from the venue's Platform row, never read from the body.
    const result = await ensureVenueService({ ops: opsAdmin, platform: platformAdmin, opsLocationId: locationId, fix });
    console.log('[loyalty-otp] ensure_service', JSON.stringify({ by: access.by, ...result, words: undefined }));
    return json({ ...result, by: access.by });
  }
  const companyId = typeof body.company_id === 'string' && isUuid(body.company_id) ? body.company_id : null;
  const access = await serviceActionAccess(req, { locationId: null, companyId });
  if (!access.ok) return json({ error: access.reason === 'needs_database_update' ? 'This needs a database update (20261022b).' : 'not authorised', reason: access.reason }, access.status);
  if (access.by === 'staff' && !companyId) return json({ error: 'company_id required' }, 400);
  try {
    const summary = await auditVenues({ ops: opsAdmin, platform: platformAdmin, fix, companyId, by: access.by || 'unknown' });
    return json(summary);
  } catch (e) {
    // A run that threw still leaves its row, so the watchdog hears of it (not only this log).
    const error = String((e as Error)?.message || e);
    console.error('[loyalty-otp] audit crashed', error);
    await recordAuditRun(opsAdmin, { ok: false, errors: [`crashed: ${error}`] }, { companyId, fix, by: access.by || 'unknown' });
    return json({ ok: false, error: 'The check could not finish.', detail: error }, 500);
  }
}

// Every Verify service this company has (all locations + legacy company row), newest first —
// used on `verify` to find the service the code was sent from without the client naming it.
async function listCompanyVerifySids(companyId: string): Promise<string[]> {
  try {
    const { data } = await platformAdmin
      .from('message_templates')
      .select('body_text, updated_at')
      .eq('company_id', companyId)
      .like('message_type', `${VERIFY_SID_TYPE}%`)
      .eq('channel', 'sms')
      .order('updated_at', { ascending: false });
    const sids = (data || []).map(r => String(r.body_text || '').trim()).filter(s => s.startsWith('VA'));
    return [...new Set(sids)];
  } catch {
    return [];
  }
}
// OTP code generation/expiry/attempt-limits now live in Twilio Verify (see _shared/twilio-verify.ts).
// The session token below is still ours (HMAC of customer+company), used post-verification.

// ── HMAC session token ──────────────────────────────────────────────────
// Format and verification live in _shared/loyalty-session.ts (shared with loyalty-redeem, which
// accepts the member's own token online). Since 18 Sep 2026 the token also carries the phone the
// member proved with the code: gift cards are matched on that phone and nothing else.
function createSessionToken(customerId: string, companyId: string, provenPhone: string | null): Promise<string> {
  return mintSessionToken(customerId, companyId, provenPhone, OTP_SECRET);
}

function verifySessionToken(token: string) {
  return readSessionToken(token, OTP_SECRET);
}

// ── Gift cards the signed in member may see ─────────────────────────────
// ONLY cards addressed to the phone the member proved with the one time code. Never by name
// (that handed a member every card addressed to anybody with the same name) and never by email
// (update_profile lets a member set any email with no verification). The full code is kept for
// these cards: the portal shows it so the member can spend their OWN card online, where typing
// the code is the only way to pay by gift card. See _shared/giftCardMatch.ts.
async function giftCardsForProvenPhone(companyId: string, provenPhone: string | null): Promise<any[]> {
  const filter = giftCardRecipientFilter(provenPhone);
  if (!filter) return [];
  try {
    const { data: cards } = await platformAdmin
      .from('gift_cards')
      .select(MEMBER_GIFT_CARD_COLUMNS)
      .eq('company_id', companyId)
      .eq('status', 'active')
      .or(filter);
    return memberGiftCards(cards, provenPhone);
  } catch {
    return [];
  }
}

// ── The signed in member's account, as verify answers it ────────────────
// Shared by verify, by update_profile's automatic join (27 Sep 2026) and, since 21 Oct 2026, by
// refresh, so the portal gets ONE shape whether the member just signed in or reloaded the page.
// `phone` is the phone the member PROVED with the code: gift cards are matched on it and nothing
// else (18 Sep 2026).
//
// 21 Oct 2026 (Peter, Coffee Boy: "they have points off but on the main loyalty page it says zero
// points"): the loyalty object now carries loyalty_enabled, points_enabled and stamps_enabled,
// worked out exactly as loyalty-balance does. Without them the portal, the kiosk and online
// checkout all took points as ON after a sign in, and a stamps only company showed "0 loyalty
// points". It also carries `visits`, every visit at the company's sites (the same number Back
// Office shows as Total visits): visit_count only counts visits that earned points, so it is 0 at
// a stamps only company.
async function memberAccount(customer: any, companyId: string, phone: string | null) {
  // ── Get/create loyalty membership ────────────────────────────────
  let loyaltyData: any = null;
  let tier: any = null;
  let rewards: any[] = [];
  let allRewards: any[] = [];
  let recentTx: any[] = [];
  let flags = { loyalty_enabled: false, points_enabled: false, stamps_enabled: false };

  try {
    // Check if loyalty is enabled
    const { data: config } = await platformAdmin
      .from('loyalty_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();

    if (config?.enabled) {
      // The same rule as loyalty-balance: each half is on unless it is switched off.
      const pointsOn = config.points_enabled !== false;
      flags = { loyalty_enabled: true, points_enabled: pointsOn, stamps_enabled: config.stamps_enabled !== false };

      // Get or create membership
      let { data: membership } = await platformAdmin
        .from('customer_loyalty')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('company_id', companyId)
        .maybeSingle();

      if (!membership) {
        // Auto-enroll. The welcome bonus is points, so only a company that runs points gives it.
        const bonus = pointsOn ? (config.registration_bonus || 0) : 0;
        const memberCode = generateMemberCode();
        const { data: newMember } = await platformAdmin
          .from('customer_loyalty')
          .insert({
            customer_id: customer.id,
            company_id: companyId,
            member_code: memberCode,
            points_balance: bonus,
            points_earned_total: bonus,
            referral_code: generateReferralCode(),
          })
          .select('*')
          .single();
        membership = newMember;
      }

      if (membership) {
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

        // Get rewards
        const { data: rw } = await platformAdmin
          .from('loyalty_rewards')
          .select('id, name, description, icon, points_cost, reward_type, reward_value')
          .eq('company_id', companyId)
          .eq('active', true)
          .order('sort_order');

        allRewards = rw || [];
        rewards = allRewards.filter(r => r.points_cost <= membership.points_balance);

        // Recent transactions
        const { data: tx } = await opsAdmin
          .from('loyalty_transactions')
          .select('type, points, created_at')
          .eq('customer_id', customer.id)
          .eq('company_id', companyId)
          .order('created_at', { ascending: false })
          .limit(20);
        recentTx = tx || [];
      }
    }
  } catch (e) {
    console.warn('[loyalty-otp] loyalty data fetch failed:', e);
  }

  // ── Visits at every site of the company (21 Oct 2026) ─────────────
  // The customer row belongs to the company's organisation, so its customer_locations rows are its
  // visits at every site: the same sum Back Office shows as Total visits. null when unread.
  let visits: number | null = null;
  try {
    const { data: locRows, error: visitErr } = await opsAdmin
      .from('customer_locations')
      .select('visit_count')
      .eq('customer_id', customer.id)
      .limit(500);
    if (!visitErr) visits = (locRows || []).reduce((n: number, r: any) => n + Math.max(0, Number(r.visit_count) || 0), 0);
  } catch { /* the tile falls back to what the app had */ }

  // ── Get linked gift cards (proven phone only) ────────────────────
  // `phone` is the number Twilio just approved the code for; the customer row was found by it.
  const giftCards = await giftCardsForProvenPhone(companyId, phone);

  // ── Fetch stamp card programs + customer progress ──────────────
  let stampCardsVerify: any[] = [];
  try {
    const { data: programs } = await platformAdmin
      .from('stamp_card_programs')
      .select('id, name, description, icon, stamps_required, reward_type, reward_description, active')
      .eq('company_id', companyId)
      .eq('active', true)
      .order('created_at');
    if (programs && programs.length > 0) {
      const progIds = programs.map((p: any) => p.id);
      const { data: progress } = await platformAdmin
        .from('customer_stamp_cards')
        .select('program_id, stamps_collected, completed_count, last_stamp_at')
        .eq('customer_id', customer.id)
        .eq('company_id', companyId)
        .in('program_id', progIds);
      const progressMap: Record<string, any> = {};
      (progress || []).forEach((p: any) => { progressMap[p.program_id] = p; });
      stampCardsVerify = programs.map((p: any) => ({
        id: p.id, name: p.name, description: p.description, icon: p.icon || '☕',
        stamps_required: p.stamps_required, reward_type: p.reward_type,
        reward_description: p.reward_description,
        stamps_collected: progressMap[p.id]?.stamps_collected || 0,
        completed_count: progressMap[p.id]?.completed_count || 0,
        last_stamp_at: progressMap[p.id]?.last_stamp_at || null,
      }));
    }
  } catch {}

  // Earned stamp rewards = completed cards minus redeem ledger rows (ops stamp_transactions), the
  // rule loyalty-balance and Back Office use. Kiosk + online read this payload: without it a
  // completed card is invisible at checkout. 21 Oct 2026: EVERY card carries rewards_available
  // (0 when none), read in ONE grouped query, so the portal shows the same "ready now" number as
  // Back Office whether the member just signed in or reloaded.
  const stampRewardsVerify: any[] = [];
  try {
    const withCompleted = stampCardsVerify.filter((sc: any) => (sc.completed_count || 0) > 0);
    const redeemedByProg: Record<string, number> = {};
    const cfgMap: Record<string, any> = {};
    if (withCompleted.length) {
      const ids = withCompleted.map((sc: any) => sc.id);
      const [{ data: redeems, error: redeemErr }, { data: cfgs }] = await Promise.all([
        opsAdmin
          .from('stamp_transactions')
          .select('program_id')
          .eq('customer_id', customer.id)
          .eq('type', 'redeem')
          .in('program_id', ids)
          .limit(5000),
        platformAdmin
          .from('stamp_card_programs')
          .select('id, reward_config')
          .in('id', ids),
      ]);
      // An unread ledger must never show a used reward as ready: say none ready instead.
      if (redeemErr) throw redeemErr;
      for (const r of (redeems || [])) redeemedByProg[r.program_id] = (redeemedByProg[r.program_id] || 0) + 1;
      (cfgs || []).forEach((c: any) => { cfgMap[c.id] = c.reward_config || {}; });
    }
    stampCardsVerify = stampCardsVerify.map((sc: any) => ({
      ...sc,
      rewards_available: Math.max(0, (sc.completed_count || 0) - (redeemedByProg[sc.id] || 0)),
    }));
    for (const sc of stampCardsVerify) {
      if (sc.rewards_available > 0) {
        stampRewardsVerify.push({
          program_id: sc.id,
          name: sc.reward_description || sc.name,
          reward_type: sc.reward_type || 'free_item',
          reward_config: cfgMap[sc.id] || {},
          available: sc.rewards_available,
        });
      }
    }
  } catch {
    stampCardsVerify = stampCardsVerify.map((sc: any) => ({ ...sc, rewards_available: 0 }));
  }

  return {
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      birthday: customer.birthday || null,
      marketing_opt_in: customer.marketing_opt_in || false,
    },
    loyalty: loyaltyData ? {
      enrolled: true,
      // 21 Oct 2026: what the company runs, so every screen shows only that (see above).
      ...flags,
      member_code: loyaltyData.member_code,
      points_balance: loyaltyData.points_balance,
      points_earned_total: loyaltyData.points_earned_total,
      points_redeemed_total: loyaltyData.points_redeemed_total,
      visit_count: loyaltyData.visit_count,
      visits,
      enrolled_at: loyaltyData.enrolled_at,
      last_earn_at: loyaltyData.last_earn_at || null,
      tier: tier ? {
        name: tier.name,
        color: tier.color,
        icon: tier.icon,
        multiplier: tier.points_multiplier,
      } : null,
      rewards_available: rewards.map(r => ({
        id: r.id, name: r.name, description: r.description,
        icon: r.icon, points_cost: r.points_cost,
        reward_type: r.reward_type,
        // What the reward gives (amount_minor / percent / eligible_items). The kiosk turns
        // this into money off; without it every points reward staged 0p and still spent
        // the points. loyalty-balance (the till's lookup) already sends the full row.
        reward_value: r.reward_value || {},
      })),
      // v5.5.885: earned stamp-card rewards (completed cards not yet redeemed): checkout
      // surfaces list these as FREE alongside points rewards.
      stamp_rewards: stampRewardsVerify,
      all_rewards: allRewards.map(r => ({
        id: r.id, name: r.name, description: r.description,
        icon: r.icon, points_cost: r.points_cost,
        reward_type: r.reward_type,
      })),
      recent_transactions: recentTx.map(tx => ({
        type: tx.type, points: tx.points, created_at: tx.created_at,
      })),
    } : null,
    // The flags at the top level too (kiosk and online read data.loyalty?.points_enabled ?? data.points_enabled).
    ...flags,
    gift_cards: giftCards,
    stamp_cards: stampCardsVerify,
  };
}

// ── The venue a portal save is made from ────────────────────────────────
// The portal's own venue when it belongs to the member's company, else the company's first venue
// (what the welcome always used). A location from another company is never trusted (27 Sep 2026).
async function portalVenue(companyId: string, requested: unknown, withName = false): Promise<{ opsLocationId: string | null; name: string }> {
  try {
    const { data: rows } = await platformAdmin
      .from('locations')
      .select('id, name, ops_location_id')
      .eq('company_id', companyId)
      .limit(50);
    const pick = pickPortalVenue(rows || [], typeof requested === 'string' ? requested : '');
    let opsName = '';
    if (withName && pick.opsLocationId) {
      const { data: loc } = await opsAdmin.from('locations').select('name').eq('id', pick.opsLocationId).maybeSingle();
      opsName = loc?.name || '';
    }
    return { opsLocationId: pick.opsLocationId, name: portalVenueName(opsName, pick.platformName) };
  } catch {
    return { opsLocationId: null, name: '' };
  }
}

// Fire-and-forget: the welcome (SMS + email) on a member's first profile update. send-welcome
// sends it once per customer (welcome_sent_at). It brands by venue, so without one it is skipped
// (verify already refuses a company with no linked venue, so a signed in member always has one).
function fireWelcome(customerId: string, companyId: string, opsLocationId: string | null) {
  if (!opsLocationId) return;
  try {
    fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/send-welcome`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
      },
      body: JSON.stringify({ customer_id: customerId, company_id: companyId, location_id: opsLocationId }),
    }).catch(() => {});
  } catch { /* the welcome is best effort */ }
}

// Work that must finish after the reply (the notice email): the edge runtime keeps the worker
// alive for it, so the member's save is not held up; outside it (local serve) it is awaited.
async function afterReply(work: Promise<unknown>) {
  const safe = work.catch(() => {});
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(safe); else await safe;
}

// ── The one notice after an automatic join (27 Sep 2026, safeguard 3) ────
// Sent to the email the join was made on, through the same provider path as the welcome and the
// receipts (RECEIPT_EMAIL_PROVIDER, the org's verified sending domain when it has one), and
// logged in receipt_emails. It never throws: a failed send is logged and the join stands.
const EMAIL_PROVIDER = (Deno.env.get('RECEIPT_EMAIL_PROVIDER') || 'log').toLowerCase();
const EMAIL_FROM = Deno.env.get('RECEIPT_EMAIL_FROM') || 'hello@posup.co.uk';

async function sendJoinNotice(p: {
  to: string; orgId: string | null; opsLocationId: string | null; venueName: string;
  provenPhone: string; survivorId: string; foldedId: string;
}): Promise<void> {
  const notice = joinNotice({ venueName: p.venueName, provenPhone: p.provenPhone });
  let status = 'failed';
  let error: string | null = null;
  try {
    const sender = await resolveSenderForOrg(opsAdmin, p.orgId, EMAIL_FROM);
    const request = providerEmailRequest({
      provider: EMAIL_PROVIDER,
      resendKey: Deno.env.get('RESEND_API_KEY') ?? '',
      postmarkKey: Deno.env.get('POSTMARK_API_TOKEN') ?? '',
      sender, to: p.to, subject: notice.subject, html: notice.html, text: notice.text,
    });
    if (!request) {
      error = `no email provider (${EMAIL_PROVIDER})`;
    } else {
      const res = await fetch(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body) });
      if (res.ok) status = 'sent'; else error = `provider answered ${res.status}`;
    }
  } catch (e) {
    error = (e as any)?.message || String(e);
  }
  console.log('[loyalty-otp] join notice', JSON.stringify({
    survivor_id: p.survivorId, folded_id: p.foldedId, to: maskEmail(p.to), status, error,
  }));
  if (!p.opsLocationId) return;
  try {
    await opsAdmin.from('receipt_emails').insert({
      location_id: p.opsLocationId,
      to_email: p.to,
      subject: notice.subject,
      status,
      provider: EMAIL_PROVIDER,
      error,
      sent_at: status === 'sent' ? new Date().toISOString() : null,
    });
  } catch { /* the log is best effort */ }
}

// ── Phone normalisation: the one phone match key (29 Sep 2026, _shared/phoneKey.js) ──
// The login's organisation and its phone region. The org is the one the login searches (the
// company's first venue's Ops org, as verify always resolved it). The region is the one EVERY
// venue of that org shares (their currency), '' when they differ or cannot be read (a number
// without its country code is then read only by the old UK mobile rule, and anything else is
// asked for its country code). NEVER from a request field (29 Sep 2026 review): a location_id
// in the body could be any venue of any company (a US venue made a UK company's bare
// '7723456789' row answer to a US number), and clients send it on send but not on verify, so
// the two could text and check different numbers. Send and verify resolve it the same way.
type LoginOrg = { orgId: string | null; region: string; linked: boolean };
async function loginOrg(companyId: string): Promise<LoginOrg> {
  try {
    const { data: platLoc } = await platformAdmin
      .from('locations')
      .select('ops_location_id')
      .eq('company_id', companyId)
      .limit(1)
      .maybeSingle();
    if (!platLoc?.ops_location_id) return { orgId: null, region: '', linked: false };
    const { data: opsLoc } = await opsAdmin
      .from('locations')
      .select('org_id')
      .eq('id', platLoc.ops_location_id)
      .maybeSingle();
    const orgId = opsLoc?.org_id || null;
    if (!orgId) return { orgId: null, region: '', linked: true };
    const { data: venues, error } = await opsAdmin.from('locations').select('currency').eq('org_id', orgId);
    if (error) return { orgId, region: '', linked: true };
    return { orgId, region: orgPhoneRegion((venues || []).map((l: { currency: string | null }) => l.currency)), linked: true };
  } catch {
    return { orgId: null, region: '', linked: false };
  }
}

/**
 * The loyalty login's number: the phone match key, which must be a whole international number
 * (E.164) because it is texted (_shared/phoneKey.js smsPhoneKey). A number the org's region
 * cannot read gets one more reading by the rule every login used before 29 Sep 2026
 * ('07931129015' is +44 wherever it is typed), so nothing that signed in before is refused now;
 * the code texted to it proves the reading. null: fewer than 7 digits. A key phoneKeyReadable
 * refuses: we cannot tell the whole number (ask for it).
 */
function loginPhone(raw: string, region: string): string | null {
  return smsPhoneKey(raw, region);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  const action = body.action as string;
  const rawPhone = body.phone as string;
  const companyId = body.company_id as string;

  // 22 Oct 2026: the two service actions are for staff, the service role and the nightly job, not
  // for customers. They decide who is calling themselves (handleServiceAction), before the phone
  // and company checks below, which are for a customer signing in.
  if (action === 'ensure_service' || action === 'audit') return handleServiceAction(req, body, action);

  // v5.5.258: Token-based actions (refresh, update_profile) don't need
  // phone/company_id — the token carries both. Skip validation for them
  // so the 24h session persistence actually works (previously, refreshData
  // sent phone:'_' which normalisePhone rejected as invalid, bouncing
  // every page refresh back to OTP login).
  const tokenOnlyAction = action === 'refresh' || action === 'update_profile';

  if (!tokenOnlyAction && !companyId) return json({ error: 'company_id required' }, 400);
  if (!tokenOnlyAction && !rawPhone) return json({ error: 'phone required' }, 400);

  const org = tokenOnlyAction ? null : await loginOrg(companyId);
  let phoneRegion = org?.region || '';
  // 5.12.212: a company with UK and US sites has no one country, so a guest typing 8015551234 was
  // asked for a country code. The site the guest is at (when the page names it) settles it.
  if (!tokenOnlyAction && !phoneRegion && typeof body.location_id === 'string' && body.location_id) {
    try {
      const { data: here } = await opsAdmin.from('locations').select('currency').eq('id', body.location_id).maybeSingle();
      phoneRegion = phoneRegionFromCurrency(here?.currency) || '';
    } catch { /* stays unknown: the country code is asked for, as before */ }
  }
  const phone = tokenOnlyAction ? null : loginPhone(rawPhone, phoneRegion);
  if (!tokenOnlyAction && !phone) return json({ error: 'Invalid phone number' }, 400);
  // Twilio texts only a whole international number: say what is missing instead of a failed send.
  // Typed with a country code (+ or 00) and still not whole: the number itself is wrong.
  if (!tokenOnlyAction && !phoneKeyReadable(phone)) {
    return /^[^0-9+]*(\+|00)/.test(String(rawPhone))
      ? json({ error: 'That phone number does not look right. Please check it and try again.', code: 'phone_invalid' }, 400)
      : json({ error: 'Please add your country code to your mobile number (for example +44 or +1).', code: 'phone_country_code' }, 400);
  }

  // ── APP REVIEW DEMO SIGN IN (22 Dec 2026) ───────────────────────────
  // The customer apps sign in by SMS code, and an App Store reviewer has no UK mobile, so they
  // cannot get in and the app is refused for incomplete access (we lost weeks to this on the
  // Owner app). ONE customer record may carry a standing code in customers.demo_otp_code
  // (migration 20261222a). For that number we do not text anything and we accept only that code.
  //
  // It is NULL on every real customer, so every real sign in takes the Twilio path below exactly
  // as before. A read that fails answers null, which also means the Twilio path: a database blip
  // must never turn into a sign in that accepts any code.
  const demoCodeForThisPhone = async (): Promise<string | null> => {
    if (!org?.orgId || !phone) return null;
    try {
      const { data } = await readCustomerByPhone(opsAdmin, {
        orgId: org.orgId, phone, region: phoneRegion, cols: 'id, demo_otp_code',
      });
      const code = String((data as any)?.demo_otp_code || '').trim();
      return /^[0-9]{6}$/.test(code) ? code : null;
    } catch {
      return null;
    }
  };

  // ── ACTION: SEND OTP ────────────────────────────────────────────────
  if (action === 'send') {
    // The app review number: nothing is texted, and the code it already knows keeps working.
    if (await demoCodeForThisPhone()) {
      console.log('[loyalty-otp] send: app review demo number, no text sent');
      return json({ sent: true });
    }
    // Twilio Verify generates the code, sends it over a managed/branded route with its own
    // anti-fraud + rate-limiting, and validates it on `verify`. We no longer generate, store, or
    // SMS the code ourselves — this fixes raw-A2P deliverability blocks (e.g. error 30453) and
    // removes the loyalty_otp_codes storage + brute-force handling (Twilio owns expiry/attempts).
    if (!verifyConfigured()) {
      console.error('[loyalty-otp] Twilio Verify not configured (need TWILIO_VERIFY_SERVICE_SID)');
      return json({ error: 'Verification is not configured for this venue yet.' }, 500);
    }

    // Resolve the venue name so the code SMS reads "Your <venue> verification code is ...".
    // NOTE: in practice Twilio stamps the Verify SERVICE's friendly name into the SMS and ignores
    // this per-request CustomFriendlyName. The name that actually shows is put onto the venue's
    // own service by ensureVenueService below (and by every Back Office path that changes the
    // name). We still pass it here as belt and braces: if Twilio ever honours it, it resolves to
    // the same name.
    // Chain: operator override → ops locations.name → platform company name → generic label.
    const locationId = (body.location_id as string | undefined) || null;
    let venueName = '';
    // 1. Operator override — the "Business name shown in the verification text" set in BO →
    //    Messages → Verification Code. Stored PER LOCATION (message_type 'loyalty_otp:<loc>').
    //    When the caller names a location, the legacy company-wide 'loyalty_otp' row is ignored
    //    (it's what let one venue's name clobber its sister venues); it remains only as the
    //    fallback for stale clients that don't send location_id yet.
    const readOverride = async (rowType: string): Promise<string> => {
      try {
        const { data: ov } = await platformAdmin
          .from('message_templates')
          .select('body_text, enabled')
          .eq('company_id', companyId)
          .eq('message_type', rowType)
          .eq('channel', 'sms')
          .maybeSingle();
        if (ov && ov.enabled !== false && ov.body_text && String(ov.body_text).trim()) {
          return String(ov.body_text).trim();
        }
      } catch { /* override is best-effort */ }
      return '';
    };
    // v5.5.891: the override/venue/company/sid reads are independent — they ran as up to four
    // SEQUENTIAL round-trips before the customer's code could even start sending. One batch now.
    const [ovRes, locRes, coRes, sidRes] = await Promise.allSettled([
      readOverride(locationId ? `loyalty_otp:${locationId}` : 'loyalty_otp'),
      locationId
        ? opsAdmin.from('locations').select('name').eq('id', locationId).maybeSingle()
        : Promise.resolve({ data: null }),
      platformAdmin.from('companies').select('name').eq('id', companyId).maybeSingle(),
      getVerifySidRow(companyId, sidRowType(locationId)),
    ]);
    venueName = (ovRes.status === 'fulfilled' ? ovRes.value : '') || '';
    if (!venueName && locRes.status === 'fulfilled' && locRes.value?.data?.name) venueName = locRes.value.data.name;
    if (!venueName && coRes.status === 'fulfilled' && coRes.value?.data?.name) venueName = coRes.value.data.name;
    if (!venueName) venueName = 'our venue';

    // Send from THIS LOCATION's own Verify service so the SMS carries this venue's name (Twilio
    // stamps the SERVICE's friendly name into the message). 22 Oct 2026 (v5.11.94): ONE shared
    // module does the work (ensureVenueService): it reads the venue's current service name from
    // Twilio, creates a service when the venue has none (twice if need be), recreates one Twilio
    // no longer has, and renames one that has drifted from the Back Office name, all BEFORE the
    // send (the SMS renders the service's CURRENT name). Only the venue's own service is ever
    // renamed, never the shared fallback. A service that could not be read keeps its row and is
    // used as it is when it exists (the name check below decides if the send may go on).
    let serviceSid = sidRes.status === 'fulfilled' ? sidRes.value : null;
    let notReady: string | null = null;
    // The company the kiosk sent is only compared with the venue's own (Platform row): a pair that
    // does not match, or a venue the Platform does not know, makes nothing (wrong_company,
    // not_provisioned) and falls to the refusal below.
    let ensured: Awaited<ReturnType<typeof ensureVenueService>> | null = null;
    if (locationId) {
      ensured = await ensureVenueService({ ops: opsAdmin, platform: platformAdmin, opsLocationId: locationId, companyId, fix: true });
      if (ensured.state === 'ready') serviceSid = ensured.service_sid;
      else if (ensured.state === 'twilio_unreadable' && ensured.service_sid) serviceSid = ensured.service_sid;
      else { serviceSid = null; notReady = ensured.words; }
      if (ensured.state !== 'ready') console.error('[loyalty-otp] venue text service not ready', JSON.stringify({ companyId, locationId, state: ensured.state, action_taken: ensured.action_taken, twilio_error: ensured.twilio_error }));
    }
    // 21 Oct 2026 (Peter: "the messages come from what is set in Back Office"): with no service of
    // its own, this venue's code may go out from the shared service ONLY if that service already
    // carries this venue's name. The shared service is never renamed (it would change every other
    // venue's texts), so otherwise the send is refused and the cause is logged. A customer who
    // cannot sign in for a minute is better than a code text carrying another venue's name. The
    // same refusal covers a service whose name could not be put right (22 Oct 2026).
    if (!serviceSid) {
      const sharedName = await getVerifyServiceName();
      if (!sameServiceName(sharedName, venueName)) {
        console.error('[loyalty-otp] refused: no ready Verify service for this venue and the shared one carries another name', { companyId, locationId, venueName, sharedName, notReady });
        // Into the audit table at once: the watchdog then says so within minutes, not next morning.
        if (ensured && sendShouldRecord(ensured, true)) await recordVenueResult(opsAdmin, ensured, 'send');
        return json({ error: 'We could not send your code just now. Please try again in a minute.', detail: notReady || 'no text service for this venue yet', shared_name: sharedName }, 503);
      }
    }
    // A repair made just now (a service made, recreated or renamed) clears an earlier refusal's row.
    if (ensured && sendShouldRecord(ensured, false)) await recordVenueResult(opsAdmin, ensured, 'send');
    console.log('[loyalty-otp] send', { serviceSid: serviceSid || 'shared', venueName, locationId });

    const r = await startVerification(phone!, { channel: 'sms', friendlyName: venueName, serviceSid: serviceSid || undefined });
    if (!r.ok) {
      if (r.code === 'rate_limited') {
        return json({ error: 'A code was just sent. Please wait a moment before requesting another.' }, 429);
      }
      // Surface WHY it failed. The Twilio message carries no secrets; it's logged AND returned in a
      // `detail` field so the failure is diagnosable (previously this was an opaque 500). The
      // customer-facing text stays friendly, with a clearer hint for the two most common causes.
      console.error('[loyalty-otp] Verify start failed:', { httpStatus: r.httpStatus, twilioCode: r.twilioCode, error: r.error, to: phone });
      let msg = 'We couldn’t send the code right now. Please try again shortly.';
      if (r.twilioCode === 60200) msg = 'That phone number doesn’t look valid — check it and try again.';
      else if (r.twilioCode === 60410 || r.twilioCode === 60605) msg = 'We can’t text that number right now (it may be a landline or unsupported network).';
      else if (r.httpStatus === 404 || r.twilioCode === 20404) msg = 'Text verification isn’t set up correctly for this venue yet.';
      return json({ error: msg, detail: r.error || null, twilio_code: r.twilioCode ?? null, twilio_http: r.httpStatus ?? null }, 500);
    }
    return json({ sent: true });
  }

  // ── ACTION: VERIFY OTP ──────────────────────────────────────────────
  if (action === 'verify') {
    const code = String(body.code || '').trim();
    if (!code || code.length < 4) return json({ error: 'Invalid code' }, 400);
    // The app review number: only its own standing code opens it, and Twilio is not asked.
    // Everything after this point (org, customer, loyalty, session token) runs exactly as it
    // does for a real sign in, so the reviewer sees the real app with real data.
    const demoCode = await demoCodeForThisPhone();
    if (!demoCode && !verifyConfigured()) {
      return json({ error: 'Verification is not configured for this venue yet.' }, 500);
    }
    if (demoCode && code !== demoCode) {
      return json({ error: 'Invalid or expired code' }, 401);
    }

    // Twilio Verify validates the code. Twilio owns the code's expiry AND the per-verification
    // attempt limit (it returns 404 once expired/consumed, 429 on too many checks), so the old
    // loyalty_otp_codes lookup + brute-force/attempt handling is no longer needed.
    // Verifications are service-scoped and the code was sent from ONE of this company's
    // per-location services (clients don't send location_id on verify) — so try each candidate,
    // newest first, then the shared fallback. A 404 means "no verification on this service" (and
    // consumes no attempts there) → try the next; any other answer came from the right service.
    const candidates = demoCode ? [] : await listCompanyVerifySids(companyId);
    if (!demoCode) candidates.push(''); // '' = shared env service
    let vr = demoCode
      ? { ok: true } as Awaited<ReturnType<typeof checkVerification>>
      : await checkVerification(phone!, code, candidates[0] || undefined);
    for (let i = 1; i < candidates.length && !vr.ok && vr.httpStatus === 404; i++) {
      vr = await checkVerification(phone!, code, candidates[i] || undefined);
    }
    if (!vr.ok) {
      if (vr.code === 'max_attempts') {
        return json({ error: 'Too many incorrect attempts. Request a new code.', code: 'otp_locked' }, 429);
      }
      return json({ error: vr.error || 'Invalid or expired code' }, 401);
    }
    // Approved — fall through to resolve org / customer / loyalty and mint the session token.

    // ── Resolve org + find/create customer ────────────────────────────
    // org_id lives on the OPS locations table, not platform. Resolved (loginOrg, before the send
    // and the verify alike) via platform → ops_location_id → ops locations.org_id.
    if (!org?.linked) {
      return json({ error: 'Company configuration error: no linked location' }, 500);
    }
    const orgId = org.orgId;
    if (!orgId) {
      return json({ error: 'Company configuration error: org not found' }, 500);
    }

    // Find customer by phone in ops DB — customers table is the single
    // source of truth for ALL profile data (name, email, phone, birthday, etc.)
    // 29 Sep 2026: by the key the code was texted to, and the shapes an older build stored THAT
    // number in (an import kept a landline national in a UK org); the row stored as the key wins,
    // then the oldest. Only the texted number: never the digits as typed, which the code did not
    // prove. Never .maybeSingle(): two rows for one number (an older build's duplicate) errored.
    const readByPhone = async () => (await readCustomerByPhone(opsAdmin, {
      orgId, phone, region: phoneRegion, cols: 'id, name, email, phone, birthday, marketing_opt_in',
    })).data;
    let customer: any = null;
    const existing = await readByPhone();

    if (existing) {
      customer = existing;
    } else {
      // Create new customer record. customers.name is NOT NULL, so a new sign up is stored with an
      // empty name until they complete registration (the portal treats an empty name exactly like no
      // name). Inserting null here refused EVERY new loyalty registration (17 Sep 2026).
      const { data: newCust, error: insErr } = await opsAdmin
        .from('customers')
        .insert({
          org_id: orgId,
          phone,
          name: '',
          email: null,
        })
        .select('id, name, email, phone, birthday, marketing_opt_in')
        .single();
      if (insErr) {
        // Lost a race with a second tab or device creating the same phone: read the winner.
        const again = await readByPhone();
        if (!again) console.error('[loyalty-otp] create customer failed:', insErr.code, insErr.message);
        customer = again;
      } else {
        customer = newCust;
      }
    }

    if (!customer) {
      return json({ error: 'We could not set up your account. Please try again.' }, 500);
    }

    // ── Create session token ─────────────────────────────────────────
    const token = await createSessionToken(customer.id, companyId, phone);

    return json({
      verified: true,
      token,
      ...(await memberAccount(customer, companyId, phone)),
    });
  }

  // ── ACTION: REFRESH (use session token to get updated data) ─────────
  // 21 Oct 2026: answered by memberAccount, exactly like verify. Refresh used to fetch loyalty
  // over HTTP from loyalty-balance and read the stamp cards with a second copy of the query, so
  // the same member saw one home page after signing in ("0 loyalty points" at a stamps only
  // company) and another after a reload. The session token is checked here, which is the same
  // proof loyalty-balance asked for (x-member-token).
  if (action === 'refresh') {
    const token = body.token as string;
    if (!token) return json({ error: 'token required' }, 400);

    const session = await verifySessionToken(token);
    if (!session) return json({ error: 'Invalid or expired session' }, 401);

    // Fetch customer profile (single source of truth for all profile data)
    const { data: cust, error: custErr } = await opsAdmin
      .from('customers')
      .select('id, name, email, phone, birthday, marketing_opt_in, deleted_at')
      .eq('id', session.customerId)
      .maybeSingle();
    if (custErr) return json({ error: 'Failed to fetch loyalty data' }, 500);
    // The profile is gone (joined into another one by staff, or deleted): sign in again, and
    // verify finds whoever holds the phone now.
    if (!cust || cust.deleted_at) return json({ error: JOIN_MESSAGES.signed_out, code: 'sign_in_again' }, 401);

    // Gift cards: the phone PROVEN at sign in, carried on the token. A token minted before the
    // phone was added (at most 24 hours old) falls back to the customer's stored phone, which is
    // the number that row was found by at sign in; update_profile cannot change it.
    const provenPhone = session.phone || cust?.phone || null;

    return json(await memberAccount(cust, session.companyId, provenPhone));
  }

  // ── ACTION: UPDATE PROFILE ─────────────────────────────────────────
  if (action === 'update_profile') {
    const token = body.token as string;
    if (!token) return json({ error: 'token required' }, 400);

    const session = await verifySessionToken(token);
    if (!session) return json({ error: 'Invalid or expired session' }, 401);

    // All profile data lives on the customers table (single source of truth). The email is saved on
    // its own, after the rest: it may belong to the member's other profile (27 Sep 2026, below).
    const updates: Record<string, unknown> = {};
    // customers.name is NOT NULL: a cleared name is stored empty, never null (a null refused the whole save).
    if (typeof body.name === 'string') updates.name = body.name.trim();
    if (typeof body.birthday === 'string') updates.birthday = body.birthday || null;
    if (typeof body.marketing_opt_in === 'boolean') updates.marketing_opt_in = body.marketing_opt_in;
    const typedEmail: string | null = typeof body.email === 'string' ? body.email.trim() : null;

    if (Object.keys(updates).length === 0 && typedEmail === null) return json({ error: 'No fields to update' }, 400);

    // The phone the member proved with the code. It is what an automatic join moves onto the kept
    // profile and what the new session carries, so gift cards stay on it alone (18 Sep 2026).
    const provenPhone: string | null = session.phone || null;

    // ── Joining the member's profile with the one their email is on (27 Sep 2026) ──
    // Peter: "I don't want a merge tool, I want it so when someone signs up it auto merges their
    // records, matches them as long as they use the same email, it knows the record exists and
    // just adds them together." saveMemberProfile saves the details and, when the email is on
    // another profile of the business with no phone, runs the merge core with the service
    // clients (no HTTP). The email never fails the whole save.
    const outcome: any = await saveMemberProfile(
      { ops: opsAdmin, platform: platformAdmin },
      { sessionCustomerId: session.customerId, provenPhone, updates, typedEmail, now: new Date().toISOString() },
    );
    if (outcome.join && !outcome.join.ok) {
      console.warn('[loyalty-otp] portal join not finished', JSON.stringify({
        customer_id: session.customerId, code: outcome.join.code, step: outcome.join.step ?? null,
        done: outcome.join.done ?? null, refusals: (outcome.join.refusals || []).map((r: any) => r.code),
      }));
    }
    if (outcome.kind === 'failed') return json({ error: outcome.error?.message || 'Could not save' }, 500);
    // The session names a profile that is gone (joined into another one that the phone could
    // not follow, or deleted): sign in again, and verify finds whoever holds the phone.
    if (outcome.kind === 'signed_out') return json({ error: JOIN_MESSAGES.signed_out, code: 'sign_in_again' }, 401);

    if (outcome.kind === 'joined') {
      const joined = outcome.join;
      console.log('[loyalty-otp] portal join', JSON.stringify({
        customer_id: session.customerId, survivor_id: joined.survivorId, folded_id: joined.sourceId, mode: joined.mode,
        steps: joined.steps, stayed: joined.stayed, warnings: (joined.warnings || []).map((w: any) => w.code),
      }));
      const venue = await portalVenue(session.companyId, body.location_id, true);
      if (joined.notify && joined.noticeTo && provenPhone) {
        // Never blocks the join, never fails it: sendJoinNotice catches everything.
        await afterReply(sendJoinNotice({
          to: joined.noticeTo, orgId: outcome.member?.org_id ?? null, opsLocationId: venue.opsLocationId,
          venueName: venue.name, provenPhone, survivorId: joined.survivorId, foldedId: joined.sourceId,
        }));
      }
      fireWelcome(joined.survivorId, session.companyId, venue.opsLocationId);
      // The member proved this phone with the code and the kept profile holds it now
      // (runPortalJoin checks): the normal verify outcome, for the kept profile.
      const freshToken = await createSessionToken(joined.survivorId, session.companyId, provenPhone);
      return json({
        updated: true,
        joined: true,
        email_saved: true,
        message: JOIN_MESSAGES.joined,
        verified: true,
        token: freshToken,
        ...(await memberAccount(joined.survivor, session.companyId, provenPhone)),
      });
    }

    // Fire-and-forget: send welcome notification (SMS + email) on first profile update
    const venue = await portalVenue(session.companyId, body.location_id);
    fireWelcome(session.customerId, session.companyId, venue.opsLocationId);

    if (outcome.emailCode) {
      console.warn('[loyalty-otp] email not saved', JSON.stringify({ customer_id: session.customerId, code: outcome.emailCode }));
      return json({ updated: true, email_saved: false, code: outcome.emailCode, message: joinMessage(outcome.emailCode, 'email_not_saved') });
    }
    return json({ updated: true, email_saved: true });
  }

  return json({ error: 'Unknown action. Use: send, verify, refresh, update_profile, ensure_service, audit' }, 400);
});

// ── Code generators (same as loyalty-utils.ts) ───────────────────────────
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateMemberCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = 'SRV-';
  for (let i = 0; i < 6; i++) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
}
function generateReferralCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
}
