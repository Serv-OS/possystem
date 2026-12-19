// supabase/functions/payments-admin/index.ts
//
// Admin-portal payments mutations (super_admin only). One function, several
// actions, all writing the Platform DB with the service role so the merchant
// account table (merchant_adyen_accounts) stays service-role-write. The admin
// app's platform client is anonymous, and these tables are RLS select-only for
// authenticated — so a client-side .update() / .delete() is silently dropped
// (0 rows, no error). Route those writes here.
//
// 29 Oct 2026 (Drop D): ServOS works with Adyen only. The Stripe and Ryft
// actions (pricing, link, create, sync, unlink, fees, status, inspect) are gone.
//
//   set_processor        { location_id, processor: 'adyen' }        → locations.payment_processor
//   adyen_pricing        get/set the per-venue TIERED RATE CARD (v5.7.3) on
//                        merchant_adyen_accounts.rate_card + the platform default
//                        card on platform_settings.default_adyen_rate_card, with
//                        the v5.7.0 flat markup fields kept as the legacy
//                        card_present fallback (see handler comment)
//   saas_pricing         get/set each venue's SaaS plan (v5.7.4): plan +
//                        extra devices + HubRise add-on on OPS subscriptions,
//                        priced from the SAAS_CATALOGS const below (the single
//                        source of truth, one catalog per currency, picked by
//                        the venue's currency), with paired-device counts, month
//                        card volume and advisory plan recommendations
//   revenue              { month } → per-location platform revenue for the admin
//                        Revenue section: processed volume + count by pricing
//                        tier, commission earned, itemized SaaS fees from ops
//                        subscriptions (plan + devices + HubRise, with advisory
//                        flags), Adyen fees where settlement reports have
//                        landed them
//
// Auth: Ops DB user_profiles.role = 'super_admin'.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { RATE_TIERS, resolveAdyenRateCard, sanitizeRateCard, upsertAdyenAccountRow } from '../_shared/adyen.ts';
import { ADYEN_PLATFORM_SETTINGS_TABLE, isUnknownRelationError, platformSettingsMissingMessage, rateCardProblems } from '../_shared/adyenLink.ts';
import {
  resellerRateFor, resellerMarginFor, resellerRateLine, resellerFixedTable, parseFixedByCurrency,
  type ResellerRate, type ResellerSettings,
} from '../_shared/resellerRate.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { decideCrmPlan, sameSecret, MAX_VENUES, billingPatch, billingEntries } from '../_shared/crmPlanSyncRules.js';
import { normalizeVenueCode } from '../_shared/boBillingRules.js';
import { cardFigures, monthRange, buyRateFor, isServosBillingPayment, servosBillingSummary } from '../_shared/crmCardFiguresRules.js';
// 19 Dec 2026: real cost per card type from Adyen's reports, for CRM quotes.
import { cardCosts } from '../_shared/crmCardCostsRules.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const opsAdmin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// ── SaaS plan catalog (v5.7.4) — the single source of truth for plan pricing.
//    27 Oct 2026: ONE CATALOG PER CURRENCY (GBP and USD), picked by the venue's
//    Ops locations.currency (saasCatalogFor). A venue is priced, saved, itemized
//    and shown in its own currency; nothing here ever adds dollars to pounds.
//    UNITS, kept deliberately explicit because they differ:
//      · monthly / extra_device_monthly / hubrise_monthly are MAJOR UNITS of the
//        catalog's own currency (pounds for GBP, dollars for USD); ops
//        subscriptions.monthly_fee stores that number for the venue, e.g. '149.00'
//      · volume_min / volume_max are MINOR UNITS (pence or cents), because card
//        volume is summed from platform adyen_payments.amount_minor. USD keeps
//        the same numbers as GBP for now (advisory only, never enforced).
//    Bands: Starter covers up to 8,000 monthly card volume, Growth 8,000.01 to
//    15,000, Scale (Full in USD) above 15,000. The bands are ADVISORY: the
//    operator picks the plan manually and the system only recommends when they
//    disagree.
//    27 Oct 2026: Starter £99 replaced Free for new venues. Free stays as an OLD
//    plan (legacy: true) in both currencies so the venues already on it keep 0
//    until Peter moves each one; it is never recommended and only offered to a
//    venue already on it.
//    US plans (Peter, 27 Oct 2026): Starter $149, Growth $299, Full $399. Same
//    plan KEYS as the UK (starter / growth / scale) so ranks and stored rows
//    still work; only the label of scale differs ("Full").
//    US extras: no US prices yet. Extra devices keep the number 39 and are
//    marked extra_device_price_to_confirm; HubRise is a UK delivery integration,
//    so hubrise_monthly is null for USD and saving hubrise true is refused.
// MARKER 5.11.103 payments-admin Starter plan
// MARKER 5.11.103 payments-admin US plan prices
type SaasCurrency = 'GBP' | 'USD';
type SaasPlanDef = { label: string; monthly: number; devices: number; volume_min: number; volume_max: number | null; legacy?: boolean };
type SaasCatalog = {
  currency: SaasCurrency;
  plans: Record<string, SaasPlanDef>;
  extra_device_monthly: number;          // major units per month, per device beyond the plan allowance
  extra_device_price_to_confirm: boolean; // true = a placeholder number, not an agreed price yet
  hubrise_monthly: number | null;        // major units per month; null = add-on not offered in this currency
};
const SAAS_CATALOGS: Record<SaasCurrency, SaasCatalog> = {
  GBP: {
    currency: 'GBP',
    plans: {
      starter: { label: 'Starter',         monthly: 99,  devices: 3,  volume_min: 0,       volume_max: 800000 },
      growth:  { label: 'Growth',          monthly: 199, devices: 5,  volume_min: 800001,  volume_max: 1500000 }, // £199 from 1 Dec 2026 (Peter: prices final)
      scale:   { label: 'Scale',           monthly: 299, devices: 20, volume_min: 1500001, volume_max: null },
      free:    { label: 'Free (old plan)', monthly: 0,   devices: 2,  volume_min: 0,       volume_max: 800000, legacy: true },
    },
    extra_device_monthly: 39, // pounds
    extra_device_price_to_confirm: false,
    hubrise_monthly: 45,      // pounds
  },
  USD: {
    currency: 'USD',
    plans: {
      starter: { label: 'Starter',         monthly: 149, devices: 3,  volume_min: 0,       volume_max: 800000 },
      growth:  { label: 'Growth',          monthly: 299, devices: 5,  volume_min: 800001,  volume_max: 1500000 },
      scale:   { label: 'Full',            monthly: 399, devices: 20, volume_min: 1500001, volume_max: null },
      free:    { label: 'Free (old plan)', monthly: 0,   devices: 2,  volume_min: 0,       volume_max: 800000, legacy: true },
    },
    extra_device_monthly: 39, // dollars, PRICE TO CONFIRM (no US price agreed yet)
    extra_device_price_to_confirm: true,
    hubrise_monthly: null,    // HubRise is UK only: not offered to USD venues
  },
};

// The venue's SaaS currency from Ops locations.currency: USD is priced in
// dollars, everything else (GBP, blank) in pounds.
function saasCurrency(cur: unknown): SaasCurrency {
  return String(cur ?? '').trim().toUpperCase() === 'USD' ? 'USD' : 'GBP';
}
function saasCatalogFor(cur: unknown): SaasCatalog {
  return SAAS_CATALOGS[saasCurrency(cur)];
}

// Which plan the volume band says a venue SHOULD be on. volumeMinor is minor
// units (pence or cents) of the venue's currency.
function saasPlanForVolume(volumeMinor: number, cur: unknown): string {
  for (const [key, p] of Object.entries(saasCatalogFor(cur).plans)) {
    if (p.legacy) continue;
    if (volumeMinor >= p.volume_min && (p.volume_max === null || volumeMinor <= p.volume_max)) return key;
  }
  return 'scale';
}

// The old Free plan sits in Starter's band: a venue still on Free is not told to
// "move to Starter" by the band check (moving it is Peter's call, venue by venue).
function sameBand(a: string, b: string, cur: unknown): boolean {
  const plans = saasCatalogFor(cur).plans;
  const pa = plans[a], pb = plans[b];
  return !!pa && !!pb && pa.volume_min === pb.volume_min && pa.volume_max === pb.volume_max;
}

// Monthly fee in the venue's own currency's MAJOR UNITS for plan + extras: the
// number written to subscriptions.monthly_fee (2dp). HubRise counts only where
// the currency offers it (never for USD; the save refuses it before this).
function saasMonthlyFee(plan: string, extraDevices: number, hubrise: boolean, cur: unknown): number {
  const cat = saasCatalogFor(cur);
  const base = cat.plans[plan]?.monthly ?? 0;
  const hub = hubrise && cat.hubrise_monthly != null ? cat.hubrise_monthly : 0;
  return Math.round((base + extraDevices * cat.extra_device_monthly + hub) * 100) / 100;
}

// Plain words on the screen (10 Sep 2026); the file name rides apart as
// migration_file, shown on its own grey row, never inside the sentence.
const SAAS_MIGRATION_NOTE = 'Plans cannot be saved yet. One database update is waiting on ServOS.';
const SAAS_MIGRATION_FILE = '20260822_saas_plans.sql';

// What the device count actually is — shown to the operator, so say it plainly.
const DEVICE_COUNT_NOTE = 'Paired devices on record for the venue in the devices registry (POS, kiosk, KDS and handheld rows not marked unpaired), whether or not currently online.';

async function resolveLocation(location_id: string) {
  const { data, error } = await platformAdmin.from('locations')
    .select('id, company_id, name').eq('id', location_id).single();
  if (error || !data) return null;
  return data;
}

// The CRM sends what it bills each venue; write each plan exactly as the admin
// Plan box's Save would (same catalog, same fee sum, same insert on first save).
async function crmPlanSync(req: Request, secret: string): Promise<Response> {
  const expected = Deno.env.get('CRM_BILLING_SECRET') || '';
  if (!sameSecret(secret, expected)) return json({ error: 'Unauthorized' }, 401);
  const body = await req.json().catch(() => ({}));
  if (body?.action === 'crm_card_figures') return await crmCardFigures(body);
  if (body?.action === 'crm_card_costs') return await crmCardCosts();
  if (body?.action !== 'crm_plan_sync' || !Array.isArray(body?.venues)) return json({ error: 'action crm_plan_sync with venues[] required' }, 400);
  const entries = body.venues.slice(0, MAX_VENUES)
    .map((v: any) => ({ ...v, code: normalizeVenueCode(v?.venue_code) }))
    .filter((v: any) => v.code);
  if (!entries.length) return json({ ok: true, results: [] });

  const { data: locs, error: locErr } = await opsAdmin.from('locations').select('id, org_id, currency, venue_code').not('venue_code', 'is', null);
  if (locErr) return json({ error: `location read failed: ${locErr.message}` }, 500);
  const byCode = new Map<string, any>();
  for (const l of locs ?? []) { const c = normalizeVenueCode(l.venue_code); if (c) byCode.set(c, l); }
  const ids = entries.map((e: any) => byCode.get(e.code)?.id).filter(Boolean);
  const { data: subs, error: subErr } = ids.length
    ? await opsAdmin.from('subscriptions').select('location_id, plan, extra_devices, hubrise, monthly_fee').in('location_id', ids)
    : { data: [], error: null };
  if (subErr) return json({ error: `subscriptions read failed: ${subErr.message}` }, 500);
  const subBy = new Map((subs ?? []).map((r: any) => [r.location_id, r]));

  const results: any[] = [];
  for (const e of entries) {
    const loc = byCode.get(e.code);
    if (!loc) { results.push({ venue_code: e.code, status: 'skip', reason: 'no_venue' }); continue; }
    const cur = saasCurrency(loc.currency);
    const d = decideCrmPlan(e, cur, SAAS_CATALOGS[cur], subBy.get(loc.id) ?? null);
    if (d.action !== 'set') { results.push({ venue_code: e.code, status: d.action, reason: (d as any).reason }); continue; }
    // The CRM's real monthly price when it sent one; else the catalog sum.
    const monthly_fee = ((d as any).monthly_fee ?? saasMonthlyFee(d.plan, d.extra_devices, d.hubrise, cur)).toFixed(2);
    const patch = { plan: d.plan, extra_devices: d.extra_devices, hubrise: d.hubrise, monthly_fee, updated_at: new Date().toISOString() };
    let err: string | null = null;
    if (subBy.has(loc.id)) {
      const { error } = await opsAdmin.from('subscriptions').update(patch).eq('location_id', loc.id);
      if (error) err = error.message;
    } else {
      const { error } = await opsAdmin.from('subscriptions').insert({ org_id: loc.org_id, location_id: loc.id, billing_period_start: new Date().toISOString().slice(0, 10), ...patch });
      if (error && (String((error as any).code ?? '') === '23505' || /duplicate key/i.test(error.message))) {
        const { error: re } = await opsAdmin.from('subscriptions').update(patch).eq('location_id', loc.id);
        if (re) err = re.message;
      } else if (error) err = error.message;
    }
    results.push(err ? { venue_code: e.code, status: 'error', reason: err } : { venue_code: e.code, status: 'set', plan: d.plan, extra_devices: d.extra_devices, hubrise: d.hubrise, monthly_fee: Number(monthly_fee), currency: cur });
  }
  // complete: true means the CRM sent EVERY venue it bills. Peter, 1 Dec 2026:
  // "if there is nothing in the CRM there shouldn't be anything". Any other
  // venue with a fee on file is not billed, so its fee goes to 0 (its plan,
  // devices and HubRise are kept, so they come back the day it is billed).
  if (body.complete === true) {
    const billed = new Set(entries.map((e: any) => byCode.get(e.code)?.id).filter(Boolean));
    const { data: paying, error: payErr } = await opsAdmin.from('subscriptions').select('location_id, monthly_fee').gt('monthly_fee', 0);
    if (payErr) return json({ error: `subscriptions read failed: ${payErr.message}`, results }, 500);
    const codeOf = new Map((locs ?? []).map((l: any) => [l.id, normalizeVenueCode(l.venue_code)]));
    for (const r of paying ?? []) {
      if (billed.has(r.location_id)) continue;
      const { error } = await opsAdmin.from('subscriptions').update({ monthly_fee: '0.00', updated_at: new Date().toISOString() }).eq('location_id', r.location_id);
      results.push({ venue_code: codeOf.get(r.location_id) || null, location_id: r.location_id, status: error ? 'error' : 'not_billed', was: Number(r.monthly_fee), reason: error?.message });
    }
  }
  // Billing warning (v5.12.217): what each site owes, on its subscriptions row. Apart from the
  // plan writes above, and never able to fail them: until 20270104a_OPS_billing_warning.sql is
  // run the columns are not there, so the first "column does not exist" stops this quietly.
  const billing = await writeBilling(billingEntries(body.venues, body.billing, normalizeVenueCode), byCode);
  console.log(`crm_plan_sync: ${results.filter((r) => r.status === 'set').length} set, ${results.filter((r) => r.status === 'unchanged').length} unchanged, ${results.filter((r) => r.status === 'skip').length} skipped, ${results.filter((r) => r.status === 'error').length} errors; billing ${billing.written} written, ${billing.no_plan} no plan${billing.error ? `, ${billing.error}` : ''}`);
  return json({ ok: true, results, billing });
}

// One update per site that has a subscriptions row. A site with none has no plan and is never
// warned (location_billing_notice), so nothing is written for it.
type BillingWrite = { written: number; no_plan: number; no_venue: number; errors: number; error?: string };
async function writeBilling(entries: Map<string, any>, byCode: Map<string, any>): Promise<BillingWrite> {
  const out: BillingWrite = { written: 0, no_plan: 0, no_venue: 0, errors: 0 };
  if (!entries.size) return out;
  const ids = [...entries.keys()].map((c) => byCode.get(c)?.id).filter(Boolean);
  if (!ids.length) { out.no_venue = entries.size; return out; }
  const { data: subs, error } = await opsAdmin.from('subscriptions').select('location_id').in('location_id', ids);
  if (error) { out.error = `subscriptions read failed: ${error.message}`; return out; }
  const has = new Set((subs ?? []).map((r: any) => r.location_id));
  const now = new Date().toISOString();
  // 5.12.218: billing_pay_url comes with 20270105a_OPS_billing_pause.sql. Until that is run, the
  // update is tried once with it, and on "no such column" the rest go without it (the warning
  // keeps working exactly as in part 1).
  let payUrlColumn = true;
  const missingColumn = (e: any, name: RegExp) => (String(e?.code ?? '') === '42703' || String(e?.code ?? '') === 'PGRST204' || /does not exist|schema cache/i.test(String(e?.message ?? ''))) && name.test(String(e?.message ?? ''));
  for (const [code, entry] of entries) {
    const loc = byCode.get(code);
    if (!loc) { out.no_venue++; continue; }
    if (!has.has(loc.id)) { out.no_plan++; continue; }
    const patch: any = billingPatch(entry, now);
    if (!patch) continue;
    if (!payUrlColumn) delete patch.billing_pay_url;
    let { error: upErr } = await opsAdmin.from('subscriptions').update(patch).eq('location_id', loc.id);
    if (upErr && 'billing_pay_url' in patch && missingColumn(upErr, /billing_pay_url/)) {
      payUrlColumn = false;
      out.error = 'billing_pay_url missing: run 20270105a_OPS_billing_pause.sql';
      delete patch.billing_pay_url;
      ({ error: upErr } = await opsAdmin.from('subscriptions').update(patch).eq('location_id', loc.id));
    }
    if (!upErr) { out.written++; continue; }
    out.errors++;
    if (String((upErr as any).code ?? '') === '42703' || String((upErr as any).code ?? '') === 'PGRST204' || /column .* does not exist|billing_\w+.*schema cache/i.test(upErr.message)) {
      out.error = 'billing columns missing: run 20270104a_OPS_billing_warning.sql';
      break;
    }
    out.error = upErr.message;
  }
  return out;
}

// One month of every venue's card money for the CRM (_shared/crmCardFiguresRules.js).
// Reads EVERY live payment of the month, a page at a time, in a fixed order
// (created_at, then psp_reference) so no row is skipped or read twice.
async function crmCardFigures(body: any): Promise<Response> {
  const range = monthRange(body?.month);
  if (!range) return json({ error: 'month must look like 2026-11' }, 400);
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await platformAdmin.from('adyen_payments')
      .select('store, merchant_reference, currency, success, amount_minor, amount_refunded_minor, commission_minor, fee_minor, rate_category, channel')
      .eq('live', true).gte('created_at', range[0]).lt('created_at', range[1])
      .order('created_at', { ascending: true }).order('psp_reference', { ascending: true })
      .range(from, from + 999);
    if (error) return json({ error: `payments read failed: ${error.message}` }, 500);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
    if (from > 400000) return json({ error: 'too many payments in one month to read' }, 500);
  }
  // The rate that governed THAT month, with the fixed fee per currency (GBP 2p, USD 5c).
  const { data: st } = await platformAdmin.from('platform_settings').select('*').limit(1).maybeSingle();
  const buy = buyRateFor(String(body.month), st || {});
  return json({ ok: true, month: body.month, buy, read: rows.length, venues: cardFigures(rows, buy), servos_billing: servosBillingSummary(rows) });
}

// What one card payment really costs, per region and card type, from the last
// 90 days of Adyen's settlement reports (_shared/crmCardCostsRules.js), for the
// CRM's quotes. Only reported payments are read: a payment with no fee yet says
// nothing about cost. Same fixed order paging as crmCardFigures.
async function crmCardCosts(): Promise<Response> {
  const to = new Date();
  const from = new Date(to.getTime() - 90 * 24 * 3600 * 1000);
  const rows: any[] = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await platformAdmin.from('adyen_payments')
      .select('currency, rate_category, channel, card, amount_minor, fee_breakdown, success, merchant_reference')
      .eq('live', true).not('fee_minor', 'is', null)
      .gte('created_at', from.toISOString()).lt('created_at', to.toISOString())
      .order('created_at', { ascending: true }).order('psp_reference', { ascending: true })
      .range(off, off + 999);
    if (error) return json({ error: `payments read failed: ${error.message}` }, 500);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
    if (off > 600000) return json({ error: 'too many payments to read' }, 500);
  }
  const { data: st } = await platformAdmin.from('platform_settings').select('*').limit(1).maybeSingle();
  const buy = buyRateFor(to.toISOString().slice(0, 7), st || {});
  return json({ ok: true, from: from.toISOString(), to: to.toISOString(), read: rows.length, buy, regions: cardCosts(rows, buy) });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // ── crm_plan_sync (v5.12.181): server to server from the ServOS CRM ──────
  //    Only a call carrying x-servos-billing-secret takes this path, and it can
  //    do exactly one thing: set venues' SaaS plans (_shared/crmPlanSyncRules.js).
  //    Every other action still needs a super_admin login below.
  const crmSecret = req.headers.get('x-servos-billing-secret');
  if (crmSecret !== null) return await crmPlanSync(req, crmSecret);

  // ── Auth: super_admin (Ops DB) ──────────────────────────────────────────
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);
  const { data: { user: caller } } = await opsAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
  if (!caller) return json({ error: 'Invalid token' }, 401);
  const { data: profile } = await opsAdmin.from('user_profiles').select('role').eq('id', caller.id).single();
  if (profile?.role !== 'super_admin') return json({ error: 'Requires super_admin' }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = body?.action as string;
  const location_id = body?.location_id as string;
  if (!action) return json({ error: 'action required' }, 400);

  // ── adyen_accounts: the Adyen link state of MANY venues in one read ─────
  //    (8 Sep 2026, the admin Processing list). merchant_adyen_accounts is
  //    RLS service-role-only, so the compact rows (region, environment,
  //    Linked, Store, KYC, Payouts) are read here with the service role,
  //    once for the whole list instead of one Adyen probe per venue. The
  //    fields are WHITELISTED: never the onboarding link or anything secret.
  //    The venue codes (ops locations.venue_code, the Adyen store reference)
  //    ride along keyed by the PLATFORM location id, through
  //    locations.ops_location_id (THE ops mapping), so the admin needs no
  //    ops RLS of its own. Multi-location, so handled BEFORE the
  //    single-location_id requirement below.
  if (action === 'adyen_accounts') {
    const ids: string[] = Array.isArray(body?.location_ids)
      ? body.location_ids.filter((x: unknown) => typeof x === 'string' && x.trim()).map((x: string) => x.trim()).slice(0, 500)
      : [];
    if (!ids.length) return json({ ok: true, accounts: [], venue_codes: {} });
    const FIELDS = [
      'location_id', 'region', 'environment', 'merchant_account', 'store_id', 'account_holder_id',
      'balance_account_id', 'legal_entity_id', 'split_profile_id', 'transfer_instrument_id', 'business_line_id',
      // payout_sweep_id (9 Sep 2026): the daily push sweep, PAID OUT; the list
      // chip reads it with payouts_ok (the capability). Present only once
      // 20260909b_PLATFORM_adyen_payout_sweep_id.sql has run (select('*')).
      'receive_payments_ok', 'payouts_ok', 'payout_sweep_id', 'verification_status', 'updated_at',
    ];
    // .in() serialises the ids into the query string (about 40 bytes each):
    // 500 in one GET is about 20 KB, past the request line limit of the
    // gateway in front of PostgREST, so every read below runs in chunks of
    // IN_CHUNK ids and the pages are concatenated (8 Sep 2026).
    const IN_CHUNK = 100;
    const chunked = (xs: string[]): string[][] => {
      const out: string[][] = [];
      for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK));
      return out;
    };
    const data: Array<Record<string, unknown>> = [];
    for (const part of chunked(ids)) {
      const { data: page, error } = await platformAdmin.from('merchant_adyen_accounts').select('*').in('location_id', part);
      if (error) return json({ error: `accounts read failed: ${error.message}` }, 500);
      data.push(...((page ?? []) as Array<Record<string, unknown>>));
    }
    const accounts = data.map((r: Record<string, unknown>) => Object.fromEntries(FIELDS.filter((k) => k in r).map((k) => [k, r[k]])));
    const venue_codes: Record<string, string> = {};
    const notes: string[] = [];
    try {
      const plocs: Array<Record<string, unknown>> = [];
      for (const part of chunked(ids)) {
        const { data: page, error: plErr } = await platformAdmin.from('locations').select('id, ops_location_id').in('id', part);
        if (plErr) throw plErr;
        plocs.push(...((page ?? []) as Array<Record<string, unknown>>));
      }
      const opsIdFor: Record<string, string> = {};
      for (const l of plocs) opsIdFor[String(l.id)] = String(l.ops_location_id || l.id);
      const opsIds = Array.from(new Set(Object.values(opsIdFor)));
      if (opsIds.length) {
        const olocs: Array<Record<string, unknown>> = [];
        for (const part of chunked(opsIds)) {
          const { data: page, error: olErr } = await opsAdmin.from('locations').select('id, venue_code').in('id', part);
          if (olErr) throw olErr;
          olocs.push(...((page ?? []) as Array<Record<string, unknown>>));
        }
        const codeByOps: Record<string, string> = {};
        for (const o of olocs) {
          const code = String(o.venue_code ?? '').trim();
          if (code) codeByOps[String(o.id)] = code;
        }
        for (const [pid, oid] of Object.entries(opsIdFor)) if (codeByOps[oid]) venue_codes[pid] = codeByOps[oid];
      }
    } catch (e) {
      notes.push(`venue codes could not be read: ${(e as Error)?.message || String(e)}`);
    }
    return json({ ok: true, accounts, venue_codes, notes });
  }

  // ── platform_settings: what we know about OUR Adyen accounts (10 Sep 2026) ──
  //    Read only. One row per environment and region from
  //    adyen_platform_settings: the balance platform id the venue lookup
  //    pages (learned from the first read, or typed once with
  //    adyen-terminal-admin set_balance_platform) and how many merchant
  //    account codes were seen. The Processing page's platform defaults panel
  //    shows the balance platform line per environment and region so the
  //    owner can see what is known. Until the table's migration runs the
  //    answer is { rows: [], available: false } with a warning naming it.
  //    Handled BEFORE the location_id guard: it is platform wide.
  if (action === 'platform_settings') {
    const { data, error } = await platformAdmin.from(ADYEN_PLATFORM_SETTINGS_TABLE)
      .select('environment, region, balance_platform_id, merchant_accounts, updated_at')
      .order('environment', { ascending: false }).order('region');
    if (error) {
      if (isUnknownRelationError(error, ADYEN_PLATFORM_SETTINGS_TABLE)) return json({ ok: true, rows: [], available: false, warning: platformSettingsMissingMessage() });
      return json({ error: `platform settings read failed: ${error.message}` }, 500);
    }
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      environment: String(r.environment ?? ''),
      region: String(r.region ?? ''),
      balance_platform_id: String(r.balance_platform_id ?? '').trim() || null,
      merchant_accounts: Array.isArray(r.merchant_accounts) ? r.merchant_accounts.length : 0,
      updated_at: r.updated_at ?? null,
    }));
    return json({ ok: true, rows, available: true, warning: null });
  }

  // ── adyen_pricing v2: get/set the ServOS Payments TIERED RATE CARD ──────
  //    Four tiers (v5.7.3, the model every competitor uses):
  //      card_present      in-person credit AND debit — one fee
  //      card_not_present  online orders
  //      amex              American Express + business/commercial cards
  //      keyed             manually keyed in (MOTO)
  //    17 Sep 2026, credit and debit apart: card_present and card_not_present
  //    are the credit price, and two more keys ride in the same jsonb,
  //    card_present_debit and card_not_present_debit. Blank, they resolve to
  //    their credit tier (resolveAdyenRateCard), so a card nobody edited is
  //    charged as before. SAVING HERE NEVER TOUCHES ADYEN: the rates reach
  //    Adyen only through adyen-terminal-admin set_split, pressed by an admin.
  //    Scopes (all back-compatible with the v5.7.0 flat client):
  //      { }                                → defaults (flat + rate card)
  //      { location_id }                    → venue row + defaults + resolved card
  //      { set:true, rate_card }            → set the platform default card
  //      { set:true, default_markup_percent, default_markup_fixed_pence }
  //                                         → set the legacy flat defaults
  //      { set:true, location_id, rate_card }               → set the venue card
  //      { set:true, location_id, markup_percent, markup_fixed_pence }
  //                                         → set the venue legacy flat override
  //    Only fields PRESENT in the body are written, so the old flat client and
  //    the new tiered editor never clobber each other's values.
  //    Resolution (resolveAdyenRateCard, shared with adyen-financial /
  //    adyen-webhook / adyen-onboard): per tier, venue card → default card →
  //    the legacy flat markup as the card_present tier only → null.
  //    merchant_adyen_accounts is RLS service-role-only, so both reads and
  //    writes MUST go through here. Handled BEFORE the location_id guard
  //    because the defaults scope has none. The rate_card columns land with
  //    hand-applied migration 20260821b — reads retry without them, writes
  //    that need them say so plainly.
  if (action === 'adyen_pricing') {
    const numOrNull = (v: unknown) => (v === '' || v === null || v === undefined ? null : Number(v));
    const intOrNull = (v: unknown) => (v === '' || v === null || v === undefined ? null : Math.round(Number(v)));
    const isMissingColumn = (msg: unknown) => /does not exist|42703|PGRST204|Could not find the/i.test(String(msg ?? ''));
    // Plain words (10 Sep 2026): the file name rides apart as migration_file.
    const migrationHint = 'Rates cannot be saved yet. One database update is waiting on ServOS.';
    const migrationFile = '20260821b_adyen_rate_card.sql';

    // THE CARD IS CHECKED BEFORE IT IS KEPT (10 Sep 2026). sanitizeRateCard
    // used to turn 140 typed for 1.40 into a blank, which then resolved to the
    // platform default and went to Adyen under "platform default", while the
    // screen said saved. Now:
    //   a value that can never be right   400, one sentence naming the row
    //   above the usual limit (14 for 1.4) 409 over_limit, unless the admin
    //                                      sends over_limit: true (a second Save)
    //   expected_rate_card (the card the editor opened) differs from what is
    //   stored                             409 changed: a stale editor never
    //                                      saves an old card over a newer one
    const sameCard = (a: unknown, b: unknown): boolean => {
      const x = sanitizeRateCard(a) ?? {};
      const y = sanitizeRateCard(b) ?? {};
      return (RATE_TIERS as readonly string[]).every((t) => {
        const tx = (x as Record<string, { percent: number | null; fixed_pence: number | null }>)[t] ?? { percent: null, fixed_pence: null };
        const ty = (y as Record<string, { percent: number | null; fixed_pence: number | null }>)[t] ?? { percent: null, fixed_pence: null };
        return (tx.percent ?? null) === (ty.percent ?? null) && (tx.fixed_pence ?? null) === (ty.fixed_pence ?? null);
      });
    };
    const refuseCard = (): Response | null => {
      if (!('rate_card' in body)) return null;
      const problems = rateCardProblems(body.rate_card, { verb: 'saved' });
      if (problems.errors.length) {
        return json({ error: problems.errors[0].text, invalid: true, lines: problems.errors.map((e) => e.text) }, 400);
      }
      if (problems.overLimit.length && body.over_limit !== true) {
        return json({ error: problems.overLimit[0].text, over_limit: true, lines: problems.overLimit.map((e) => e.text) }, 409);
      }
      return null;
    };
    const changedAnswer = () => json({ error: 'The rates changed since you opened them. Open them again.', changed: true }, 409);

    if (body.set === true && !location_id) {
      const refused = refuseCard();
      if (refused) return refused;
      if ('rate_card' in body && 'expected_rate_card' in body) {
        const { data: nowPs, error: nowErr } = await platformAdmin.from('platform_settings').select('default_adyen_rate_card').eq('id', true).maybeSingle();
        if (nowErr) {
          if (isMissingColumn(nowErr.message)) return json({ error: migrationHint, migration_file: migrationFile }, 500);
          return json({ error: 'The rates could not be checked before saving.', detail: nowErr.message }, 500);
        }
        if (!sameCard((nowPs as Record<string, unknown> | null)?.default_adyen_rate_card, body.expected_rate_card)) return changedAnswer();
      }
      const patch: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
        updated_by_user_id: caller.id,
      };
      if ('default_markup_percent' in body) patch.default_adyen_markup_percent = numOrNull(body.default_markup_percent);
      if ('default_markup_fixed_pence' in body) patch.default_adyen_markup_fixed_pence = intOrNull(body.default_markup_fixed_pence);
      if ('rate_card' in body) patch.default_adyen_rate_card = sanitizeRateCard(body.rate_card);
      const { error } = await platformAdmin.from('platform_settings').update(patch).eq('id', true);
      if (error) {
        if ('rate_card' in body && isMissingColumn(error.message)) return json({ error: migrationHint, migration_file: migrationFile }, 500);
        return json({ error: `defaults update failed: ${error.message}` }, 500);
      }
      return json({ success: true });
    }

    if (body.set === true) {
      const aLoc = await resolveLocation(location_id);
      if (!aLoc) return json({ error: 'location not found in platform DB' }, 404);
      const refused = refuseCard();
      if (refused) return refused;
      if ('rate_card' in body && 'expected_rate_card' in body) {
        const { data: nowAcct, error: nowErr } = await platformAdmin.from('merchant_adyen_accounts').select('rate_card').eq('location_id', aLoc.id).maybeSingle();
        if (nowErr) {
          if (isMissingColumn(nowErr.message)) return json({ error: migrationHint, migration_file: migrationFile }, 500);
          return json({ error: 'The rates could not be checked before saving.', detail: nowErr.message }, 500);
        }
        if (!sameCard((nowAcct as Record<string, unknown> | null)?.rate_card, body.expected_rate_card)) return changedAnswer();
      }
      const patch: Record<string, unknown> = {
        location_id: aLoc.id,
        updated_at: new Date().toISOString(),
      };
      if ('markup_percent' in body) patch.markup_percent = numOrNull(body.markup_percent);
      if ('markup_fixed_pence' in body) patch.markup_fixed_pence = intOrNull(body.markup_fixed_pence);
      if ('rate_card' in body) patch.rate_card = sanitizeRateCard(body.rate_card);
      // 8 Sep 2026: this upsert CREATES the row for a venue that has none, and
      // saving a rate card is usually the first thing done for a new venue. A
      // bare upsert took the database DEFAULT region, which silently turned a
      // USD venue (shown as US in the admin, resolved by currency) into a UK
      // one on the next load. upsertAdyenAccountRow stamps the resolved region
      // on a create and names the region migration in `warning` when the old
      // check refused 'UK' (the pricing still lands).
      let write: Awaited<ReturnType<typeof upsertAdyenAccountRow>>;
      try { write = await upsertAdyenAccountRow(platformAdmin, patch); }
      catch (e) { return json({ error: `pricing update failed: ${(e as Error).message}` }, 500); }
      const { error, warning } = write;
      if (error) {
        if ('rate_card' in body && isMissingColumn(error.message)) return json({ error: migrationHint, migration_file: migrationFile }, 500);
        return json({ error: `pricing update failed: ${error.message}` }, 500);
      }
      return json({ success: true, warning: warning ?? null, region: write.region });
    }

    // get — defaults first (flat + card), retrying without the card column
    // until migration 20260821b is applied.
    let rateCardLive = true;
    let { data: ps, error: psErr } = await platformAdmin.from('platform_settings')
      .select('default_adyen_markup_percent, default_adyen_markup_fixed_pence, default_adyen_rate_card')
      .eq('id', true).maybeSingle();
    if (psErr && isMissingColumn(psErr.message)) {
      rateCardLive = false;
      ({ data: ps, error: psErr } = await platformAdmin.from('platform_settings')
        .select('default_adyen_markup_percent, default_adyen_markup_fixed_pence').eq('id', true).maybeSingle());
    }
    if (psErr) return json({ error: `defaults read failed: ${psErr.message}` }, 500);
    const defaults = {
      default_markup_percent: ps?.default_adyen_markup_percent ?? null,
      default_markup_fixed_pence: ps?.default_adyen_markup_fixed_pence ?? null,
      rate_card: (ps as Record<string, unknown> | null)?.default_adyen_rate_card ?? null,
    };
    // rate_tiers (17 Sep 2026): the rows this deploy can KEEP. The editor
    // holds the two debit rows read only until it sees them named here,
    // because a deploy from before debit pricing drops them in silence.
    if (!location_id) return json({ ok: true, defaults, rate_card_ready: rateCardLive, rate_tiers: RATE_TIERS });

    const aLoc = await resolveLocation(location_id);
    if (!aLoc) return json({ error: 'location not found in platform DB' }, 404);
    const ACCT_COLS = 'markup_percent, markup_fixed_pence, receive_payments_ok, payouts_ok, balance_account_id, store_id';
    // 15 Oct 2026: the rules on Adyen and the cutover (20261015_PLATFORM_adyen_rates_cutover.sql),
    // read first with those columns, then without them, then without the rate card.
    const RULE_COLS = 'split_profile_id, rates_live_at, legacy_charge, adyen_rules';
    let rulesLive = true;
    let { data: acct, error: aErr } = await platformAdmin.from('merchant_adyen_accounts')
      .select(`${ACCT_COLS}, rate_card, ${RULE_COLS}`).eq('location_id', aLoc.id).maybeSingle();
    if (aErr && isMissingColumn(aErr.message)) {
      rulesLive = false;
      ({ data: acct, error: aErr } = await platformAdmin.from('merchant_adyen_accounts')
        .select(`${ACCT_COLS}, rate_card`).eq('location_id', aLoc.id).maybeSingle());
    }
    if (aErr && isMissingColumn(aErr.message)) {
      rateCardLive = false;
      ({ data: acct, error: aErr } = await platformAdmin.from('merchant_adyen_accounts')
        .select(ACCT_COLS).eq('location_id', aLoc.id).maybeSingle());
    }
    if (aErr) return json({ error: `account read failed: ${aErr.message}` }, 500);
    // The latest rules entry, summarised for the Card rates box (never the rules themselves here).
    const acctAny = acct as Record<string, unknown> | null;
    const rulesList = Array.isArray(acctAny?.adyen_rules) ? (acctAny!.adyen_rules as Array<Record<string, unknown>>) : [];
    const latest = rulesList.filter((e) => e && typeof e === 'object').reduce<Record<string, unknown> | null>((b, e) => (!b || Date.parse(String(e.from)) >= Date.parse(String(b.from)) ? e : b), null);
    const rates = {
      ready: rulesLive,
      migration_file: rulesLive ? null : '20261015_PLATFORM_adyen_rates_cutover.sql',
      live_at: acctAny?.rates_live_at ?? null,
      legacy_charge: acctAny?.legacy_charge ?? null,
      split_profile_id: acctAny?.split_profile_id ?? null,
      latest: latest ? { from: latest.from ?? null, profile_id: latest.profile_id ?? null, refund_policy: latest.refund_policy ?? null, rules: Array.isArray(latest.rules) ? (latest.rules as unknown[]).length : 0 } : null,
      writes: rulesList.length,
    };
    const resolved = resolveAdyenRateCard(
      { rate_card: (acct as Record<string, unknown> | null)?.rate_card ?? null, markup_percent: acct?.markup_percent, markup_fixed_pence: acct?.markup_fixed_pence },
      { default_adyen_rate_card: defaults.rate_card, default_adyen_markup_percent: defaults.default_markup_percent, default_adyen_markup_fixed_pence: defaults.default_markup_fixed_pence },
    );
    return json({
      ok: true,
      defaults,
      rate_card_ready: rateCardLive,
      rate_tiers: RATE_TIERS,
      account: {
        exists: !!acct,
        markup_percent: acct?.markup_percent ?? null,
        markup_fixed_pence: acct?.markup_fixed_pence ?? null,
        rate_card: (acct as Record<string, unknown> | null)?.rate_card ?? null,
        receive_payments_ok: !!acct?.receive_payments_ok,
        payouts_ok: !!acct?.payouts_ok,
        has_balance_account: !!acct?.balance_account_id,
      },
      // The full resolved card, per tier: { percent, fixed_pence, source }.
      resolved,
      // 15 Oct 2026: what Adyen holds and from when, for the Card rates box.
      rates,
      // Legacy flat shape the v5.7.0 client reads — now the resolved
      // card_present tier, so the old UI keeps showing a true number.
      effective: {
        percent: resolved.card_present.percent,
        fixed_pence: resolved.card_present.fixed_pence,
      },
    });
  }

  // ── saas_pricing: get/set each venue's SaaS plan (v5.7.4) ────────────────
  //    Peter invoices SaaS manually through the CRM — the platform only STORES
  //    the plan per venue and REPORTS the money. Pricing comes from
  //    SAAS_CATALOGS above (single source of truth), the venue's own currency's
  //    catalog; the computed monthly fee is written to ops
  //    subscriptions.monthly_fee in that currency's MAJOR UNITS (pounds for a
  //    GBP venue, dollars for a USD venue).
  //      { }                                      → { catalog, venues, typed }
  //      { set:true, location_id, plan, extra_devices, hubrise } → update/insert
  //    subscriptions is an OPS DB table — every read and write here uses
  //    opsAdmin, never platformAdmin. Never touches gmv_* columns.
  //    Tolerates migration 20260822 not being applied yet: reads retry without
  //    the two new columns and return typed:false; writes that need them return
  //    a plain-English pointer to the migration.
  //    Handled BEFORE the location_id guard because the get scope has none.
  if (action === 'saas_pricing') {
    const isMissingColumn = (msg: unknown) => /does not exist|42703|PGRST204|Could not find the/i.test(String(msg ?? ''));

    if (body.set === true) {
      if (!location_id) return json({ error: 'location_id required' }, 400);
      // The venue's currency picks its catalog (27 Oct 2026: GBP or USD), so it
      // is read first; the same row gives org_id for a first save below.
      const { data: opsLoc, error: locErr } = await opsAdmin.from('locations')
        .select('id, org_id, currency').eq('id', location_id).maybeSingle();
      if (locErr) return json({ error: `location read failed: ${locErr.message}` }, 500);
      if (!opsLoc) return json({ error: 'location not found in the ops database' }, 404);
      const cur = saasCurrency(opsLoc.currency);
      const cat = SAAS_CATALOGS[cur];
      const plan = String(body.plan ?? '');
      if (!cat.plans[plan]) return json({ error: `plan must be one of: ${Object.keys(cat.plans).join(', ')}` }, 400);
      const extra = Number(body.extra_devices);
      if (!Number.isInteger(extra) || extra < 0) return json({ error: 'extra_devices must be a whole number, zero or more' }, 400);
      if (typeof body.hubrise !== 'boolean') return json({ error: 'hubrise must be true or false' }, 400);
      const hubrise = body.hubrise as boolean;
      // HubRise is a UK delivery integration: not offered in a currency whose
      // catalog has no HubRise price (USD), so the add-on is refused there.
      if (hubrise && cat.hubrise_monthly == null) {
        return json({ error: `The HubRise add-on is not offered for ${cur} venues. Uncheck HubRise and save again.` }, 400);
      }
      const monthly_fee = saasMonthlyFee(plan, extra, hubrise, cur).toFixed(2); // venue currency MAJOR UNITS, 2dp
      const patch = { plan, extra_devices: extra, hubrise, monthly_fee, updated_at: new Date().toISOString() };

      const { data: updated, error: upErr } = await opsAdmin.from('subscriptions')
        .update(patch).eq('location_id', location_id).select('id');
      if (upErr) {
        if (isMissingColumn(upErr.message)) return json({ error: SAAS_MIGRATION_NOTE, migration_file: SAAS_MIGRATION_FILE }, 500);
        return json({ error: `subscription update failed: ${upErr.message}` }, 500);
      }
      if (!updated || updated.length === 0) {
        // No subscription row for this venue yet — insert one, resolving
        // org_id the way the existing rows carry it: the ops locations.org_id
        // for the venue (verified identical on all six live rows), read above.
        const { error: insErr } = await opsAdmin.from('subscriptions').insert({
          org_id: opsLoc.org_id,
          location_id,
          billing_period_start: new Date().toISOString().slice(0, 10),
          ...patch,
        });
        if (insErr) {
          if (isMissingColumn(insErr.message)) return json({ error: SAAS_MIGRATION_NOTE, migration_file: SAAS_MIGRATION_FILE }, 500);
          // Two concurrent first-saves race the read-then-insert; the unique
          // index on location_id (20260822) turns the loser into 23505 —
          // finish it as the update it should have been.
          if (String((insErr as any).code ?? '') === '23505' || /duplicate key/i.test(insErr.message)) {
            const { error: reErr } = await opsAdmin.from('subscriptions')
              .update(patch).eq('location_id', location_id);
            if (reErr) return json({ error: `subscription update failed: ${reErr.message}` }, 500);
          } else {
            return json({ error: `subscription insert failed: ${insErr.message}` }, 500);
          }
        }
      }
      return json({ ok: true, success: true, plan, extra_devices: extra, hubrise, monthly_fee: Number(monthly_fee), currency: cur });
    }

    // get — the catalog plus one entry per ops venue.
    let typed = true;
    let { data: subs, error: subErr } = await opsAdmin.from('subscriptions')
      .select('location_id, org_id, plan, monthly_fee, extra_devices, hubrise');
    if (subErr && isMissingColumn(subErr.message)) {
      typed = false;
      ({ data: subs, error: subErr } = await opsAdmin.from('subscriptions')
        .select('location_id, org_id, plan, monthly_fee'));
    }
    if (subErr) return json({ error: `subscriptions read failed: ${subErr.message}` }, 500);
    const subByLoc = new Map<string, any>();
    for (const s of subs ?? []) if (s.location_id) subByLoc.set(s.location_id, s);

    const { data: opsLocs, error: olErr } = await opsAdmin.from('locations').select('id, name, org_id, currency');
    if (olErr) return json({ error: `locations read failed: ${olErr.message}` }, 500);

    // Paired device count per venue from the ops devices registry — a device
    // is POS, kiosk, KDS or handheld MPOS; "paired" = any row for the location
    // whose status is not 'unpaired' (live statuses today: active, online).
    // Counted as rows on record, NOT as currently-online. Breakdown by type.
    const { data: devs, error: devErr } = await opsAdmin.from('devices').select('location_id, type, status');
    if (devErr) return json({ error: `devices read failed: ${devErr.message}` }, 500);
    const devByLoc = new Map<string, { count: number; by_type: Record<string, number> }>();
    for (const d of devs ?? []) {
      if (!d.location_id || d.status === 'unpaired') continue;
      if (!devByLoc.has(d.location_id)) devByLoc.set(d.location_id, { count: 0, by_type: {} });
      const agg = devByLoc.get(d.location_id)!;
      agg.count++;
      const t = String(d.type ?? 'unknown');
      agg.by_type[t] = (agg.by_type[t] ?? 0) + 1;
    }

    // HubRise: a hubrise_connections row with status 'connected' is a live
    // connection (hubrise-connect writes status:'connected' on OAuth success
    // and the Back Office reads connected as exactly that check), so this is a
    // reliable signal. location_id there is the ops location id as text.
    const { data: hub, error: hubErr } = await opsAdmin.from('hubrise_connections').select('location_id, status');
    if (hubErr) return json({ error: `hubrise read failed: ${hubErr.message}` }, 500);
    const hubConnected = new Set((hub ?? []).filter((h: any) => h.status === 'connected').map((h: any) => String(h.location_id)));

    // Current-calendar-month card volume in MINOR UNITS per venue, from
    // platform adyen_payments — same success filter and same
    // locations.ops_location_id mapping as the revenue action.
    // The scan covers the PREVIOUS complete month plus the current month to
    // date. The plan recommendation is judged on whichever is higher: judging
    // on month-to-date alone would tell every paid venue "suggests Free" for
    // the first days of each month, while a genuine upgrade (MTD already past
    // the band) should nudge immediately.
    const now = new Date();
    const mFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const curStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const mTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const { data: pLocs, error: plErr } = await platformAdmin.from('locations').select('id, ops_location_id');
    if (plErr) return json({ error: `platform locations read failed: ${plErr.message}` }, 500);
    const opsIdByPlatform = new Map<string, string>();
    for (const l of pLocs ?? []) if (l.ops_location_id) opsIdByPlatform.set(l.id, l.ops_location_id);
    const volByOps = new Map<string, number>();       // current month to date
    const prevVolByOps = new Map<string, number>();   // previous complete month
    // Read ONE venue at a time, on the (location_id, created_at) index. One
    // scan of the whole table for two months timed out on 1 Dec 2026 (30,914
    // payments since 1 Nov, and no index on created_at alone), and its 20,000
    // row cap undercounted anyway. A venue's own range is an index scan, so
    // this stays quick however many venues there are.
    let volumeCapped = false;
    const VCAP = 100000, VPAGE = 1000;
    const readVenue = async (platformId: string): Promise<string | null> => {
      for (let idx = 0; ; idx += VPAGE) {
        if (idx >= VCAP) { volumeCapped = true; return null; }
        const res = await platformAdmin.from('adyen_payments')
          .select('amount_minor, success, last_event_code, created_at')
          .eq('location_id', platformId)
          .gte('created_at', mFrom.toISOString()).lt('created_at', mTo.toISOString())
          .order('created_at', { ascending: true }).order('psp_reference', { ascending: true })
          .range(idx, idx + VPAGE - 1);
        if (res.error) return res.error.message;
        const opsId = opsIdByPlatform.get(platformId)!;
        for (const r of (res.data ?? []) as any[]) {
          if (r.success !== true || r.last_event_code === 'CANCELLATION') continue;
          const bucket = String(r.created_at) < curStart ? prevVolByOps : volByOps;
          bucket.set(opsId, (bucket.get(opsId) ?? 0) + (Number(r.amount_minor) || 0));
        }
        if ((res.data ?? []).length < VPAGE) return null;
      }
    };
    const platformIds = [...opsIdByPlatform.keys()];
    for (let i = 0; i < platformIds.length; i += 5) {
      const errs = (await Promise.all(platformIds.slice(i, i + 5).map(readVenue))).filter(Boolean);
      if (errs.length) return json({ error: `payments read failed: ${errs[0]}` }, 500);
    }

    const venues = (opsLocs ?? []).map((l: any) => {
      const sub = subByLoc.get(l.id) ?? null;
      const plan = String(sub?.plan ?? 'free');
      const cur = saasCurrency(l.currency);
      const planDef = SAAS_CATALOGS[cur].plans[plan] ?? null;
      const extra = typed ? Number(sub?.extra_devices) || 0 : 0;
      const hubOn = typed ? !!sub?.hubrise : false;
      const devices = devByLoc.get(l.id) ?? { count: 0, by_type: {} };
      const volume_minor = volByOps.get(l.id) ?? 0;
      const prev_volume_minor = prevVolByOps.get(l.id) ?? 0;
      const recommended = saasPlanForVolume(Math.max(volume_minor, prev_volume_minor), cur);
      const allowance = planDef ? planDef.devices + extra : null;
      return {
        location_id: l.id,
        org_id: l.org_id,
        name: l.name ?? '(unnamed venue)',
        has_subscription: !!sub,
        currency: cur, // the catalog this venue is priced from (catalogs[currency])
        plan,
        monthly_fee: Number(sub?.monthly_fee) || 0, // venue currency MAJOR UNITS as stored
        extra_devices: extra,
        hubrise: hubOn,
        devices,
        plan_device_allowance: planDef?.devices ?? null,
        volume_minor, // minor units, current calendar month to date
        prev_volume_minor, // minor units, previous complete month
        hubrise_detected: hubConnected.has(String(l.id)),
        // Advisory only. Free at low volume is a correct, configured state.
        recommended_plan: recommended !== plan && !sameBand(recommended, plan, cur) ? recommended : null,
        devices_over: allowance != null && devices.count > allowance ? { count: devices.count, allowance } : null,
      };
    });
    venues.sort((a, b) => String(a.name).localeCompare(String(b.name)));

    // catalogs: one per currency, each venue names its own (venue.currency).
    // catalog stays the GBP one for a screen built before 27 Oct 2026.
    return json({ ok: true, typed, catalog: SAAS_CATALOGS.GBP, catalogs: SAAS_CATALOGS, device_count_note: DEVICE_COUNT_NOTE, migration_note: typed ? null : SAAS_MIGRATION_NOTE, migration_file: typed ? null : SAAS_MIGRATION_FILE, volume_capped: volumeCapped, venues });
  }

  // ── revenue: the internal platform-revenue report (admin Revenue section) ──
  //    { month: 'YYYY-MM' } → per location: processed volume + count by pricing
  //    tier (adyen_payments.rate_category), commission earned
  //    (sum commission_minor), Adyen fees where settlement reports have filled
  //    fee_minor, and the SaaS fee from the ops subscriptions table, itemized
  //    per venue (plan fee + extra devices + HubRise from the venue's own
  //    currency's catalog in SAAS_CATALOGS) with
  //    advisory flags where volume or device count disagrees with the chosen
  //    plan. A venue on Free at £0 is a legitimately configured state.
  //    Honest about costs: what Adyen charges US arrives
  //    per payment only via settlement-report ingestion (fee_minor), so margin
  //    is computed only where fee data exists.
  if (action === 'revenue') {
    const month = String(body.month ?? '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'month must be YYYY-MM' }, 400);
    const isMissingColumn = (msg: unknown) => /does not exist|42703|PGRST204|Could not find the/i.test(String(msg ?? ''));
    const from = new Date(`${month}-01T00:00:00Z`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));

    // Payments for the month, paged. Retry ladder drops the columns whose
    // migrations have not been hand-applied yet (20260821b, then 20260820).
    const BASE_COLS = 'location_id, merchant_reference, live, amount_minor, amount_refunded_minor, success, last_event_code, currency, applied_mods:raw->applied_modifications';
    const LADDER = [
      `${BASE_COLS}, rate_category, commission_minor, fee_minor`,
      `${BASE_COLS}, fee_minor`,
      BASE_COLS,
    ];
    let ladderIdx = 0;
    const rows: any[] = [];
    // Every payment of the month (v5.12.185): the old 20,000 cap cut Oct and
    // Nov short (Nov read stopped at 20 Nov). 400,000 is a safety stop only.
    const CAP = 400000;
    const PAGE = 1000;
    for (let fromIdx = 0; fromIdx < CAP; fromIdx += PAGE) {
      let res = await platformAdmin.from('adyen_payments').select(LADDER[ladderIdx])
        .gte('created_at', from.toISOString()).lt('created_at', to.toISOString())
        .order('created_at', { ascending: true }).order('psp_reference', { ascending: true }).range(fromIdx, fromIdx + PAGE - 1);
      while (res.error && isMissingColumn(res.error.message) && ladderIdx < LADDER.length - 1) {
        ladderIdx++;
        res = await platformAdmin.from('adyen_payments').select(LADDER[ladderIdx])
          .gte('created_at', from.toISOString()).lt('created_at', to.toISOString())
          .order('created_at', { ascending: true }).order('psp_reference', { ascending: true }).range(fromIdx, fromIdx + PAGE - 1);
      }
      if (res.error) return json({ error: `payments read failed: ${res.error.message}` }, 500);
      const batch = (res.data ?? []) as any[];
      rows.push(...batch);
      if (batch.length < PAGE) break;
    }
    const classified = ladderIdx === 0;
    const feesLive = ladderIdx <= 1;
    // Live money only, the twin of the reseller statement's rule: test
    // environment payments (live=false) and rows from before the live flag
    // (null, before 7 Sep 2026) are not revenue.
    const rowsRead = rows.length;
    const notLiveRows = rows.filter((r) => r.live !== true).length;
    rows.splice(0, rows.length, ...rows.filter((r) => r.live === true));
    // CRM invoice payments (inv-/card-/quote- references) are customers paying
    // ServOS, not venue sales: kept out of the venue figures, reported apart.
    const servosBilling = servosBillingSummary(rows);
    rows.splice(0, rows.length, ...rows.filter((r) => !isServosBillingPayment(r)));

    // Location names (platform) + the ops mapping for the SaaS join.
    const { data: locs, error: locErr } = await platformAdmin.from('locations')
      .select('id, name, company_id, ops_location_id');
    if (locErr) return json({ error: `locations read failed: ${locErr.message}` }, 500);
    const locById = new Map<string, any>();
    const locByOps = new Map<string, any>();
    for (const l of locs ?? []) { locById.set(l.id, l); if (l.ops_location_id) locByOps.set(l.ops_location_id, l); }

    // SaaS (v5.7.4): ops subscriptions stores plan + extra_devices + hubrise +
    // the computed monthly_fee (MAJOR UNITS of the venue's currency). Itemized
    // per venue below from that currency's catalog. Reads retry without the two 20260822 columns and report
    // saas_typed:false until the migration is applied.
    let saasTyped = true;
    let { data: subs, error: subErr } = await opsAdmin.from('subscriptions')
      .select('location_id, org_id, plan, monthly_fee, extra_devices, hubrise, billing_period_start');
    if (subErr && isMissingColumn(subErr.message)) {
      saasTyped = false;
      ({ data: subs, error: subErr } = await opsAdmin.from('subscriptions')
        .select('location_id, org_id, plan, monthly_fee'));
    }
    if (subErr) return json({ error: `subscriptions read failed: ${subErr.message}` }, 500);
    const { data: opsLocs } = await opsAdmin.from('locations').select('id, name, currency');
    const opsNameById = new Map<string, string>();
    const opsCurById = new Map<string, SaasCurrency>();
    for (const l of opsLocs ?? []) { opsNameById.set(l.id, l.name); opsCurById.set(l.id, saasCurrency(l.currency)); }

    // Paired device count per ops venue (devices registry rows not marked
    // unpaired — POS, kiosk, KDS, handheld) for the devices-over advisory.
    const { data: devRows } = await opsAdmin.from('devices').select('location_id, status');
    const devCountByOps = new Map<string, number>();
    for (const d of devRows ?? []) {
      if (!d.location_id || d.status === 'unpaired') continue;
      devCountByOps.set(d.location_id, (devCountByOps.get(d.location_id) ?? 0) + 1);
    }

    // Aggregate payments per platform location × tier.
    // Twin of the reseller statement's inclusion rule so the Revenue screen and
    // the FranPOS invoice never disagree: a CAPTURE_FAILED with no successful
    // capture anywhere never settled, so it is not revenue.
    const revHasCapture = (r: any) => Array.isArray(r?.applied_mods)
      && r.applied_mods.some((m: any) => String(m).startsWith('CAPTURE:') && String(m).endsWith(':true'));
    const isPayment = (r: any) => r.success === true
      && r.last_event_code !== 'CANCELLATION'
      && !(r.last_event_code === 'CAPTURE_FAILED' && !revHasCapture(r));
    type TierAgg = { count: number; volume_minor: number; commission_minor: number; commission_known: number };
    const blankTiers = () => {
      const t: Record<string, TierAgg> = {};
      for (const tier of [...RATE_TIERS, 'unclassified']) t[tier] = { count: 0, volume_minor: 0, commission_minor: 0, commission_known: 0 };
      return t;
    };
    const byLoc = new Map<string, { tiers: Record<string, TierAgg>; refunds_minor: number; fees_minor: number; fee_known: number; fee_volume: number; currency: string | null }>();
    let currency: string | null = null;
    for (const r of rows) {
      const key = r.location_id ?? 'unmatched';
      if (!byLoc.has(key)) byLoc.set(key, { tiers: blankTiers(), refunds_minor: 0, fees_minor: 0, fee_known: 0, fee_volume: 0, currency: null });
      const agg = byLoc.get(key)!;
      if (r.currency) { agg.currency = agg.currency ?? r.currency; currency = currency ?? r.currency; }
      agg.refunds_minor += Number(r.amount_refunded_minor) || 0;
      if (!isPayment(r)) continue;
      const tier = classified && r.rate_category && (RATE_TIERS as readonly string[]).includes(r.rate_category) ? r.rate_category : 'unclassified';
      const t = agg.tiers[tier];
      t.count++;
      t.volume_minor += Number(r.amount_minor) || 0;
      if (classified && r.commission_minor != null) { t.commission_minor += Number(r.commission_minor) || 0; t.commission_known++; }
      if (feesLive && r.fee_minor != null) { agg.fees_minor += Number(r.fee_minor) || 0; agg.fee_known++; agg.fee_volume += Number(r.amount_minor) || 0; }
    }

    // SaaS per ops location → merged onto the platform row where the mapping
    // exists, listed standalone where it does not. Itemization from the
    // venue's own currency's catalog (MAJOR UNITS of that currency): plan fee +
    // extra devices + HubRise (GBP only); saas_total is the STORED monthly_fee,
    // the number actually invoiced. 27 Oct 2026: every item carries its
    // currency, and every SaaS sum below is kept per currency.
    const itemizeSaas = (sub: any) => {
      const plan = String(sub.plan ?? 'free');
      const currency = opsCurById.get(sub.location_id) ?? 'GBP';
      const cat = SAAS_CATALOGS[currency];
      const planDef = cat.plans[plan] ?? null;
      const extra = saasTyped ? Number(sub.extra_devices) || 0 : 0;
      const hubrise = saasTyped ? !!sub.hubrise : false;
      const hubFee = hubrise && cat.hubrise_monthly != null ? cat.hubrise_monthly : 0;
      return {
        plan,
        plan_label: planDef?.label ?? plan,
        currency,
        plan_fee: planDef ? planDef.monthly : null,
        extra_devices: extra,
        device_fee: extra * cat.extra_device_monthly,
        device_price_to_confirm: cat.extra_device_price_to_confirm,
        hubrise,
        hubrise_fee: hubFee,
        saas_total: Number(sub.monthly_fee) || 0,
        device_allowance: planDef ? planDef.devices + extra : null,
        // stale = the stored fee (what is invoiced) no longer matches the
        // catalog itemization — a pre-v5.7.4 row, or catalog prices changed.
        // Re-saving the venue in Processing refreshes it.
        stale: saasTyped && planDef
          ? Math.abs((planDef.monthly + extra * cat.extra_device_monthly + hubFee) - (Number(sub.monthly_fee) || 0)) > 0.005
          : false,
      };
    };
    const saasByPlatformLoc = new Map<string, { opsId: string; item: ReturnType<typeof itemizeSaas> }>();
    const saasUnmapped: any[] = [];
    const planCounts: Record<string, number> = {};
    // Venues by plan PER CURRENCY ({ GBP: { starter: 9 }, USD: { free: 1 } }):
    // a $149 Starter and a £99 Starter are not the same plan line.
    const planCountsByCur: Record<string, Record<string, number>> = {};
    // SaaS counts from the month a venue started (billing_period_start), never
    // before (v5.12.185: picking September used to count Mozz, who started in
    // November). A whole month's fee, as the CRM invoices it.
    const monthEnd = new Date(to.getTime() - 1).toISOString().slice(0, 10);
    const startedBy = (sub: any) => !sub.billing_period_start || String(sub.billing_period_start).slice(0, 10) <= monthEnd;
    for (const sub of (subs ?? []).filter(startedBy)) {
      const item = itemizeSaas(sub);
      planCounts[item.plan] = (planCounts[item.plan] ?? 0) + 1;
      const pc = (planCountsByCur[item.currency] ??= {});
      pc[item.plan] = (pc[item.plan] ?? 0) + 1;
      const platformLoc = sub.location_id ? locByOps.get(sub.location_id) : null;
      if (platformLoc) saasByPlatformLoc.set(platformLoc.id, { opsId: sub.location_id, item });
      else saasUnmapped.push({ ops_location_id: sub.location_id, name: opsNameById.get(sub.location_id) ?? '(unknown venue)', currency: item.currency, plan: item.plan, monthly_fee: item.saas_total, saas: item });
    }

    const toPence = (major: number) => Math.round(major * 100); // major units → minor units of the same currency
    // What ServOS really keeps on cards (v5.12.185): the venue's card fees, less
    // Adyen's cost (known from its reports, the rest estimated at the same cost
    // per pound), less FranPOS's share at the buy rate that governed the month,
    // fixed fee per currency. Same rules as the CRM's Card processing report.
    const { data: stRow } = await platformAdmin.from('platform_settings').select('*').maybeSingle();
    const buy = buyRateFor(month, stRow || {});
    const buyFixed = (cur: string | null) => Number(buy.fixedByCurrency?.[String(cur || 'GBP').toUpperCase()] ?? buy.fixedMinor ?? 0);
    const out: any[] = [];
    const allLocIds = new Set<string>([...byLoc.keys(), ...saasByPlatformLoc.keys()]);
    for (const locId of allLocIds) {
      const agg = byLoc.get(locId);
      const saas = locId === 'unmatched' ? null : saasByPlatformLoc.get(locId) ?? null;
      const tiers = agg?.tiers ?? blankTiers();
      const commission_total = Object.values(tiers).reduce((s, t) => s + t.commission_minor, 0);
      const volume_total = Object.values(tiers).reduce((s, t) => s + t.volume_minor, 0);
      const count_total = Object.values(tiers).reduce((s, t) => s + t.count, 0);
      const fee_known = agg?.fee_known ?? 0;
      const saas_fee_minor = saas ? toPence(saas.item.saas_total) : null;
      // A venue's card money and its plan fee are in the same currency; if they
      // ever are not, the row's revenue leaves the plan fee out rather than add
      // dollars to pounds (the SaaS column still shows it, in its own currency).
      const saasCurMismatch = !!(saas && agg?.currency && String(agg.currency).toUpperCase() !== saas.item.currency);
      // Advisory flags, computed against THIS month's card volume and today's
      // paired device count. A venue on Free with volume inside the Free band
      // is a correctly configured state — recommended_plan stays null there.
      let saasDetail: any = null;
      if (saas) {
        // A selected month still in progress has partial volume — a low number
        // must never whisper "downgrade" at a correctly configured paid venue.
        // Upgrade nudges stand (volume only grows within the month).
        const monthComplete = to.getTime() <= Date.now();
        const rank: Record<string, number> = { starter: 0, free: 0, growth: 1, scale: 2 };
        let recommended = saasPlanForVolume(volume_total, saas.item.currency);
        if (!monthComplete && (rank[recommended] ?? 0) <= (rank[saas.item.plan] ?? 0)) recommended = saas.item.plan;
        const devCount = devCountByOps.get(saas.opsId) ?? 0;
        saasDetail = {
          ...saas.item,
          recommended_plan: recommended !== saas.item.plan && !sameBand(recommended, saas.item.plan, saas.item.currency) ? recommended : null,
          devices_over: saas.item.device_allowance != null && devCount > saas.item.device_allowance
            ? { count: devCount, allowance: saas.item.device_allowance } : null,
          device_count: devCount,
        };
      }
      out.push({
        location_id: locId === 'unmatched' ? null : locId,
        name: locId === 'unmatched' ? '(payments not matched to a venue)' : (locById.get(locId)?.name ?? '(unknown venue)'),
        // The payments' currency; a venue with no payments this month takes its
        // plan's currency so its SaaS fee is shown in dollars or pounds rightly.
        currency: agg?.currency ?? saas?.item.currency ?? null,
        by_category: tiers,
        payments_count: count_total,
        volume_minor: volume_total,
        refunds_minor: agg?.refunds_minor ?? 0,
        commission_minor: commission_total,
        fees_minor: fee_known > 0 ? agg!.fees_minor : null,
        fee_known,
        margin_minor: fee_known > 0 ? commission_total - agg!.fees_minor : null,
        ...(() => {
          const known = agg?.fees_minor ?? 0, kv = agg?.fee_volume ?? 0;
          const adyen_cost_minor = known + (kv > 0 ? Math.round((known / kv) * (volume_total - kv)) : 0);
          const franpos_minor = Math.round(volume_total * Number(buy.percent) / 100 + count_total * buyFixed(agg?.currency ?? null));
          return { adyen_cost_minor, adyen_cost_estimated: count_total > fee_known, franpos_minor, servos_keeps_minor: commission_total - adyen_cost_minor - franpos_minor };
        })(),
        saas_plan: saasDetail?.plan ?? null,
        saas_fee_minor,
        saas_currency: saas?.item.currency ?? null,
        saas: saasDetail,
        revenue_minor: commission_total + (saasCurMismatch ? 0 : (saas_fee_minor ?? 0)),
      });
    }
    // A venue's revenue is what ServOS really keeps on its cards plus its plan fee
    // (v5.12.185), not the venue's whole card fee.
    for (const r of out) r.revenue_minor = r.revenue_minor - r.commission_minor + (r.servos_keeps_minor ?? 0);
    out.sort((a, b) => b.revenue_minor - a.revenue_minor || String(a.name).localeCompare(String(b.name)));

    // SaaS sums are kept PER CURRENCY (27 Oct 2026): never add dollars to
    // pounds. saas_fee_minor (and so revenue_minor) is the report currency's
    // share only; the other currencies' SaaS rides in saas_fee_minor_by_currency.
    // Commission totals are unchanged.
    const reportCurrency = String(currency ?? 'GBP').toUpperCase();
    const saasByCur: Record<string, number> = {};
    for (const r of out) if (r.saas_fee_minor != null && r.saas_currency) saasByCur[r.saas_currency] = (saasByCur[r.saas_currency] ?? 0) + r.saas_fee_minor;
    for (const u of saasUnmapped) saasByCur[u.currency] = (saasByCur[u.currency] ?? 0) + toPence(u.monthly_fee);
    const totals = {
      payments_count: out.reduce((s, r) => s + r.payments_count, 0),
      volume_minor: out.reduce((s, r) => s + r.volume_minor, 0),
      refunds_minor: out.reduce((s, r) => s + r.refunds_minor, 0),
      commission_minor: out.reduce((s, r) => s + r.commission_minor, 0),
      fees_minor: out.some((r) => r.fees_minor != null) ? out.reduce((s, r) => s + (r.fees_minor ?? 0), 0) : null,
      saas_fee_minor: saasByCur[reportCurrency] ?? 0,
      saas_fee_minor_by_currency: saasByCur,
      unclassified_count: out.reduce((s, r) => s + (r.by_category.unclassified?.count ?? 0), 0),
    };

    // Every total per currency, never added across currencies (v5.12.185).
    const byCur: Record<string, any> = {};
    const tc = (c: string) => (byCur[c] ??= { payments_count: 0, volume_minor: 0, venue_fees_minor: 0, adyen_cost_minor: 0, adyen_cost_estimated: false, franpos_minor: 0, servos_keeps_minor: 0, saas_minor: 0 });
    for (const r of out) {
      if (r.payments_count > 0) {
        const t = tc(String(r.currency || 'GBP').toUpperCase());
        t.payments_count += r.payments_count; t.volume_minor += r.volume_minor; t.venue_fees_minor += r.commission_minor;
        t.adyen_cost_minor += r.adyen_cost_minor; t.franpos_minor += r.franpos_minor; t.servos_keeps_minor += r.servos_keeps_minor;
        t.adyen_cost_estimated = t.adyen_cost_estimated || r.adyen_cost_estimated;
      }
    }
    for (const [c, v] of Object.entries(saasByCur)) tc(c).saas_minor += v;
    for (const t of Object.values(byCur)) t.servos_income_minor = t.servos_keeps_minor + t.saas_minor;

    return json({
      ok: true,
      month,
      currency: reportCurrency,
      totals_by_currency: byCur,
      servos_billing_card: servosBilling,
      buy_rate: buy,
      rows: out,
      totals: { ...totals, revenue_minor: totals.commission_minor + totals.saas_fee_minor },
      saas: { plans: planCounts, plans_by_currency: planCountsByCur, catalogs: SAAS_CATALOGS, typed: saasTyped, unmapped: saasUnmapped },
      classified,
      fees_live: feesLive,
      not_live_rows: notLiveRows,
      capped: rowsRead >= CAP,
    });
  }

  // These five actions are platform wide (the FranPOS invoice ledger spans every
  // venue), so they run BEFORE the single venue gate below. They sat after it
  // from 26 Aug to 6 Oct 2026 and every call was refused with location_id required.
  // ── Reseller (FranPOS) residuals ──────────────────────────────────────────
  // We process on FranPOS's Adyen account, so every venue's card markup settles
  // to FranPOS. They keep the buy rate (0.10% + 5 minor units per transaction,
  // reseller terms 26 Aug 2026) and owe us the rest of each payment's stamped
  // commission. These actions compute that residual and run the invoice ledger,
  // because nothing arrives unless we bill them.

  if (action === 'reseller_statement' || action === 'reseller_invoice_create') {
    const month = String(body.month ?? '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'month must be YYYY-MM' }, 400);
    // An invoice for a month that has not finished would silently exclude the
    // rest of the month, and the live unique key would then block the real one.
    // Statements for the open month remain viewable. UTC deliberately: the
    // bucketing below is on UTC boundaries, so UTC month-end is period close.
    if (action === 'reseller_invoice_create') {
      const nowMonth = new Date().toISOString().slice(0, 7);
      if (month >= nowMonth) {
        return json({ error: `${month} is still open. Create the invoice after the month ends so it covers every payment.` }, 400);
      }
    }
    const from = new Date(`${month}-01T00:00:00Z`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const isMissingColumn = (msg: unknown) => /does not exist|42703|PGRST204|Could not find the/i.test(String(msg ?? ''));

    // The buy rate for THIS month. Rate changes are effective-dated in
    // adyen_reseller_rate_history so a renegotiation never reprices history:
    // regenerating an old month resolves the rate that governed that month.
    // select('*') on the singleton row on purpose: naming the columns errors
    // whenever the deploy precedes the hand-applied migration, and that error
    // would silently revert a renegotiated rate to the hardcoded fallback.
    // PER CURRENCY (10 Sep 2026, owner): FranPOS's fixed fee is 5 US cents,
    // which is 3p in GBP, so a history entry may carry fixed_minor_by_currency
    // ({ GBP, USD, EUR }). _shared/resellerRate.ts resolves the governing entry
    // the way this action always did and then picks the currency's fixed fee;
    // an entry without the map reads exactly as before.
    let resellerSettings: ResellerSettings = {};
    {
      const { data: st, error: stErr } = await platformAdmin.from('platform_settings').select('*').maybeSingle();
      if (!stErr && st) {
        resellerSettings = {
          history: (st as any).adyen_reseller_rate_history,
          buyPercent: (st as any).adyen_reseller_buy_percent,
          buyFixedMinor: (st as any).adyen_reseller_buy_fixed_minor,
        };
      }
    }
    const rateByCur = new Map<string, ResellerRate>();
    const rateFor = (cur: string): ResellerRate => {
      if (!rateByCur.has(cur)) rateByCur.set(cur, resellerRateFor(resellerSettings, cur, month));
      return rateByCur.get(cur)!;
    };
    // The single numbers the answer has always carried (old readers): the
    // percent and the entry's own fixed_minor, as the GBP-less legacy read.
    const legacyRate = resellerRateFor({ ...resellerSettings, history: Array.isArray(resellerSettings.history)
      ? (resellerSettings.history as any[]).map((h) => (h && typeof h === 'object' ? { ...h, fixed_minor_by_currency: undefined } : h))
      : resellerSettings.history }, 'GBP', month);
    const buyPercent = legacyRate.percent;
    const buyFixedMinor = legacyRate.fixedMinor;
    const buyFromSettings = legacyRate.source !== 'default';

    // Column ladder so a pre-migration ledger degrades honestly instead of
    // erroring. applied_mods rides the raw jsonb (always present) because it is
    // the settlement truth for rows written before the captured_at column.
    // live (20260907_PLATFORM_adyen_environment, applied): the webhook stamps
    // true on live environment payments and false on test ones; rows from
    // before 7 Sep 2026 are null.
    const BASE = 'psp_reference, location_id, live, amount_minor, amount_refunded_minor, success, last_event_code, currency, applied_mods:raw->applied_modifications';
    const LADDER = [
      `${BASE}, commission_minor, fee_minor, authorised_at, capture_required, captured_at`,
      `${BASE}, commission_minor, fee_minor`,
      BASE,
    ];
    let ladderIdx = 0;
    const rows: any[] = [];
    // Bucket on the month the payment was AUTHORISED where stamped, with
    // created_at as the fallback for pre-migration rows. FranPOS reconciles
    // from Adyen's own payment dates, so webhook-arrival-month bucketing turns
    // every boundary payment (and every backfill-minted row) into a dispute.
    const monthFilter = (ladder: number) => ladder === 0
      ? `and(authorised_at.gte.${from.toISOString()},authorised_at.lt.${to.toISOString()}),and(authorised_at.is.null,created_at.gte.${from.toISOString()},created_at.lt.${to.toISOString()})`
      : null;
    // The pager fails LOUDLY at a ceiling instead of truncating: a silently
    // short statement under-bills FranPOS forever with nothing to notice it.
    // Secondary sort on the primary key: created_at ties (bulk ingests) make
    // offset paging over a non-unique key skip or duplicate boundary rows.
    const PAGE = 1000;
    const HARD_CEILING = 200000;
    for (let fromIdx = 0; ; fromIdx += PAGE) {
      const build = (ladder: number) => {
        let q = platformAdmin.from('adyen_payments').select(LADDER[ladder]);
        const or = monthFilter(ladder);
        if (or) q = q.or(or);
        else q = q.gte('created_at', from.toISOString()).lt('created_at', to.toISOString());
        // Test environment payments (live=false) never settled on FranPOS's
        // live account, so they are never read. Null (before the flag) rows are
        // read, counted and shown below, but not invoiced.
        return q.not('live', 'is', false)
          .order('created_at', { ascending: true })
          .order('psp_reference', { ascending: true })
          .range(fromIdx, fromIdx + PAGE - 1);
      };
      let res = await build(ladderIdx);
      while (res.error && isMissingColumn(res.error.message) && ladderIdx < LADDER.length - 1) {
        ladderIdx++;
        res = await build(ladderIdx);
      }
      if (res.error) return json({ error: `payments read failed: ${res.error.message}` }, 500);
      const batch = (res.data ?? []) as any[];
      rows.push(...batch);
      if (batch.length < PAGE) break;
      if (rows.length > HARD_CEILING) {
        return json({ error: `More than ${HARD_CEILING} payments in ${month}. Move the aggregation into a SQL RPC before invoicing this month.` }, 500);
      }
    }

    // How many successful test environment payments the month holds, so the
    // screen can say they were left out rather than silently not showing them.
    let testExcludedCount = 0;
    {
      let c = platformAdmin.from('adyen_payments').select('psp_reference', { count: 'exact', head: true })
        .eq('live', false).eq('success', true);
      const or = monthFilter(ladderIdx);
      if (or) c = c.or(or);
      else c = c.gte('created_at', from.toISOString()).lt('created_at', to.toISOString());
      const { count, error: countErr } = await c;
      if (!countErr) testExcludedCount = count ?? 0;
    }

    const { data: locs } = await platformAdmin.from('locations').select('id, name');
    const nameById = new Map<string, string>();
    for (const l of locs ?? []) nameById.set(l.id, l.name);

    // Per currency, per venue. One invoice per currency: FranPOS cannot be
    // billed a GBP+USD blend on one line, and minor units never cross currencies.
    const isPayment = (r: any) => r.success === true && r.last_event_code !== 'CANCELLATION';
    // Did any capture SUCCEED on this row? raw.applied_modifications is the
    // settlement truth that survives out-of-order webhooks: a stale
    // CAPTURE_FAILED from an earlier attempt can overwrite last_event_code on a
    // payment that DID settle, and pre-migration rows have no captured_at.
    const hasSuccessfulCapture = (r: any) => Array.isArray(r.applied_mods)
      && r.applied_mods.some((m: any) => String(m).startsWith('CAPTURE:') && String(m).endsWith(':true'));
    // A payment whose money never actually moved on FranPOS's Adyen account
    // must not be invoiced: FranPOS reconciles against settlement and would
    // dispute it. Two shapes: a capture that failed with no successful capture
    // anywhere, and a manual-capture auth (US tip flow) never captured.
    const isUnsettled = (r: any) => {
      if (r.last_event_code === 'CAPTURE_FAILED' && !hasSuccessfulCapture(r)) return true;
      if (r.capture_required === true && !r.captured_at && !hasSuccessfulCapture(r)) return true;
      return false;
    };
    type VLine = {
      location_id: string; name: string;
      count: number; volume_minor: number;
      gross_commission_minor: number; buy_share_minor: number; net_due_minor: number;
      unrated_count: number; unrated_volume_minor: number;
      unsettled_count: number; unsettled_volume_minor: number; refunds_minor: number;
      unflagged_count: number; unflagged_volume_minor: number;
      // Clause 5.1 of the signed agreement (8 Dec 2026): the residual is the
      // venue fees LESS actual interchange (interchange, scheme fees and Adyen's
      // per payment fee, from Adyen's report) less FranPOS's margin. A payment
      // Adyen has not reported yet is estimated at the month's known cost per
      // pound in that currency, and counted so the screen can say so.
      adyen_cost_minor: number; adyen_cost_estimated_minor: number;
      uncosted_count: number; uncosted_volume_minor: number;
      costed_volume_minor: number;
    };
    const byCur = new Map<string, Map<string, VLine>>();
    for (const r of rows) {
      const cur = String(r.currency || 'GBP');
      if (!byCur.has(cur)) byCur.set(cur, new Map());
      const perLoc = byCur.get(cur)!;
      const key = r.location_id ?? 'unmatched';
      if (!perLoc.has(key)) {
        perLoc.set(key, {
          location_id: key, name: key === 'unmatched' ? '(unmatched payments)' : (nameById.get(key) ?? key),
          count: 0, volume_minor: 0, gross_commission_minor: 0, buy_share_minor: 0, net_due_minor: 0,
          unrated_count: 0, unrated_volume_minor: 0,
          unsettled_count: 0, unsettled_volume_minor: 0, refunds_minor: 0,
          unflagged_count: 0, unflagged_volume_minor: 0,
          adyen_cost_minor: 0, adyen_cost_estimated_minor: 0,
          uncosted_count: 0, uncosted_volume_minor: 0, costed_volume_minor: 0,
        });
      }
      const line = perLoc.get(key)!;
      if (r.live !== true) {
        // Before the live flag (7 Sep 2026) nothing says whether this money moved
        // on FranPOS's live account. Shown as left out, never invoiced, and its
        // refunds never net against live money.
        if (isPayment(r)) {
          line.unflagged_count++;
          line.unflagged_volume_minor += Number(r.amount_minor) || 0;
        }
        continue;
      }
      line.refunds_minor += Number(r.amount_refunded_minor) || 0;
      if (!isPayment(r)) continue;
      const amount = Number(r.amount_minor) || 0;
      if (isUnsettled(r)) {
        // Withheld, and SHOWN as withheld: hiding these would make the statement
        // disagree with FranPOS's settlement data with no visible reason.
        line.unsettled_count++;
        line.unsettled_volume_minor += amount;
        continue;
      }
      line.count++;
      line.volume_minor += amount;
      const gross = ladderIdx === 0 && r.commission_minor != null ? Number(r.commission_minor) : null;
      if (gross === null) {
        // No stamped commission: flag it, never invent it. These payments are
        // excluded from the invoice total and surfaced for a backfill.
        line.unrated_count++;
        line.unrated_volume_minor += amount;
        continue;
      }
      // FranPOS's cut, rounded the same half-up way commissionForAmount rounds
      // ours, so the two sides of the split are computed identically. The
      // fixed fee is the payment currency's (3p in GBP, 5c in USD).
      const buy = resellerMarginFor(amount, rateFor(cur)).totalMinor;
      // A tiny payment can price below the buy rate. That is a real loss on the
      // transaction, and hiding it by clamping to zero would overstate what
      // FranPOS owes across the month.
      line.gross_commission_minor += gross;
      line.buy_share_minor += buy;
      const adyenCost = r.fee_minor != null ? Number(r.fee_minor) || 0 : null;
      if (adyenCost === null) { line.uncosted_count++; line.uncosted_volume_minor += amount; }
      else { line.adyen_cost_minor += adyenCost; line.costed_volume_minor += amount; }
      line.net_due_minor += gross - buy - (adyenCost ?? 0);
    }

    // Payments Adyen has not reported yet: the currency's known cost per pound.
    // With nothing costed in that currency there is no rate to use, so the
    // statement says the cost is unknown and no invoice can be made from it
    // (an estimate of 0 would bill FranPOS the whole venue fee).
    const costUnknown = new Set<string>();
    for (const [cur, perLoc] of byCur.entries()) {
      let known = 0, knownVol = 0, uncosted = 0;
      for (const l of perLoc.values()) { known += l.adyen_cost_minor; knownVol += l.costed_volume_minor; uncosted += l.uncosted_count; }
      if (knownVol <= 0 && uncosted > 0) costUnknown.add(cur);
      const perUnit = knownVol > 0 ? known / knownVol : 0;
      for (const l of perLoc.values()) {
        l.adyen_cost_estimated_minor = Math.round(perUnit * l.uncosted_volume_minor);
        l.net_due_minor -= l.adyen_cost_estimated_minor;
      }
    }

    const statements = [...byCur.entries()].map(([currency, perLoc]) => {
      const lines = [...perLoc.values()].sort((a, b) => b.net_due_minor - a.net_due_minor);
      const sum = (f: (l: VLine) => number) => lines.reduce((s, l) => s + f(l), 0);
      return {
        currency,
        lines,
        totals: {
          count: sum((l) => l.count), volume_minor: sum((l) => l.volume_minor),
          gross_commission_minor: sum((l) => l.gross_commission_minor),
          buy_share_minor: sum((l) => l.buy_share_minor),
          net_due_minor: sum((l) => l.net_due_minor),
          unrated_count: sum((l) => l.unrated_count), unrated_volume_minor: sum((l) => l.unrated_volume_minor),
          unsettled_count: sum((l) => l.unsettled_count), unsettled_volume_minor: sum((l) => l.unsettled_volume_minor),
          refunds_minor: sum((l) => l.refunds_minor),
          unflagged_count: sum((l) => l.unflagged_count), unflagged_volume_minor: sum((l) => l.unflagged_volume_minor),
          adyen_cost_minor: sum((l) => l.adyen_cost_minor), adyen_cost_estimated_minor: sum((l) => l.adyen_cost_estimated_minor),
          uncosted_count: sum((l) => l.uncosted_count), uncosted_volume_minor: sum((l) => l.uncosted_volume_minor),
          adyen_cost_unknown: costUnknown.has(currency),
        },
      };
    }).filter((s) => s.totals.count > 0 || s.totals.refunds_minor > 0 || s.totals.unflagged_count > 0);
    // Only live money makes an invoice; a currency that holds nothing but
    // unflagged rows is shown with its note and never billed.
    const billable = statements.filter((s) => s.totals.count > 0 || s.totals.refunds_minor > 0);

    // fixed_by_currency: the fixed fee that priced each editor currency this
    // month; rate_by_currency: the full rate and its words for every currency
    // the statement actually holds.
    const rateByCurrency: Record<string, { percent: number; fixed_minor: number; from_month: string | null; source: string; line: string }> = {};
    for (const s of statements) {
      const r = rateFor(s.currency);
      rateByCurrency[s.currency] = { percent: r.percent, fixed_minor: r.fixedMinor, from_month: r.fromMonth, source: r.source, line: resellerRateLine(r, s.currency) };
    }
    const config = {
      buy_percent: buyPercent, buy_fixed_minor: buyFixedMinor, from_settings: buyFromSettings, commission_classified: ladderIdx === 0,
      fixed_by_currency: resellerFixedTable(resellerSettings, month),
      rate_by_currency: rateByCurrency,
    };

    if (action === 'reseller_statement') return json({ success: true, month, config, statements, test_excluded_count: testExcludedCount });

    // ── create: persist one invoice per currency ──
    if (!billable.length) return json({ error: 'Nothing to invoice for that month.' }, 400);
    // The screen asks for one currency (its card's Create invoice). A currency
    // with no Adyen cost reported yet is never invoiced, and never holds up
    // the other currency.
    const wantCur = body.currency ? String(body.currency).toUpperCase() : null;
    const targets = wantCur ? billable.filter((s) => s.currency === wantCur) : billable;
    if (!targets.length) return json({ error: `Nothing to invoice in ${wantCur} for that month.` }, 400);
    const skipped = targets.filter((s) => s.totals.adyen_cost_unknown).map((s) => s.currency);
    const ready = targets.filter((s) => !s.totals.adyen_cost_unknown);
    if (!ready.length) {
      return json({ error: `Adyen has not reported the cost of any ${skipped.join(' or ')} payment for ${month} yet, so what FranPOS owes cannot be worked out. Wait for Adyen's settlement report, then try again.` }, 409);
    }
    const created: any[] = [];
    for (const s of ready) {
      // Revision-aware numbering: after a void-and-regenerate, FranPOS's
      // accounts payable must never receive a SECOND document with the SAME
      // number and different totals. That reads as fraud and freezes payment.
      // At insert time any prior rows for this key can only be void ones (a
      // live one makes the insert fail on reseller_invoices_live_key).
      const { count: prior, error: priorErr } = await platformAdmin.from('reseller_invoices')
        .select('id', { count: 'exact', head: true })
        .eq('counterparty', 'FranPOS').eq('period', month).eq('currency', s.currency);
      if (priorErr && !isMissingColumn(priorErr.message) && !/does not exist|42P01/i.test(String(priorErr.message))) {
        return json({ error: `invoice numbering check failed: ${priorErr.message}`, created }, 500);
      }
      const revision = (prior ?? 0) + 1;
      // The rate THIS currency's invoice was priced at, stamped on the row:
      // buy_fixed_minor is the currency's own fixed fee (3p on a GBP invoice),
      // and breakdown.rate keeps the words and where the rate came from.
      const curRate = rateFor(s.currency);
      const row = {
        counterparty: 'FranPOS',
        period: month,
        currency: s.currency,
        invoice_number: revision === 1 ? `FP-${month}-${s.currency}` : `FP-${month}-${s.currency}-R${revision}`,
        payment_count: s.totals.count,
        volume_minor: s.totals.volume_minor,
        gross_commission_minor: s.totals.gross_commission_minor,
        buy_share_minor: s.totals.buy_share_minor,
        net_due_minor: s.totals.net_due_minor,
        unrated_count: s.totals.unrated_count,
        unrated_volume_minor: s.totals.unrated_volume_minor,
        buy_percent: curRate.percent,
        buy_fixed_minor: curRate.fixedMinor,
        breakdown: {
          rate: {
            currency: s.currency, percent: curRate.percent, fixed_minor: curRate.fixedMinor,
            from_month: curRate.fromMonth, source: curRate.source, line: resellerRateLine(curRate, s.currency),
          },
          lines: s.lines,
          refunds_minor: s.totals.refunds_minor,
          unsettled_count: s.totals.unsettled_count,
          unsettled_volume_minor: s.totals.unsettled_volume_minor,
          adyen_cost_minor: s.totals.adyen_cost_minor,
          adyen_cost_estimated_minor: s.totals.adyen_cost_estimated_minor,
          uncosted_count: s.totals.uncosted_count,
          replaces_note: revision > 1 ? `Replaces a voided earlier invoice for ${month} ${s.currency}` : null,
        },
        created_by: caller.id ?? null,
      };
      const { data: inv, error: invErr } = await platformAdmin.from('reseller_invoices')
        .insert(row).select().single();
      if (invErr) {
        const dup = /duplicate key|reseller_invoices_live_key/i.test(String(invErr.message));
        return json({
          error: dup
            ? `An invoice for ${month} ${s.currency} already exists. Void it first if it needs regenerating.`
            : (isMissingColumn(invErr.message)
              ? 'The reseller_invoices table is missing. Apply migration 20260826_PLATFORM_reseller_invoicing.sql first.'
              : `invoice insert failed: ${invErr.message}`),
          created,
        }, dup ? 409 : 500);
      }
      created.push(inv);
    }
    return json({ success: true, month, config, invoices: created, skipped_cost_unknown: skipped });
  }

  if (action === 'reseller_invoices') {
    // The remittance block (addresses, bank details, payment terms, tax line)
    // rides along so the printed invoice carries what accounts payable demands.
    // Read BEFORE the invoices select so it survives the table_missing return.
    let remit: unknown = null;
    {
      const { data: st, error: rerr } = await platformAdmin.from('platform_settings').select('*').maybeSingle();
      if (!rerr) remit = (st as any)?.reseller_invoice_remit ?? null;
    }
    const { data, error } = await platformAdmin.from('reseller_invoices')
      .select('*').order('period', { ascending: false }).order('created_at', { ascending: false }).limit(60);
    if (error) {
      return /does not exist|42P01/i.test(String(error.message))
        ? json({ success: true, invoices: [], table_missing: true, remit })
        : json({ error: error.message }, 500);
    }
    return json({ success: true, invoices: data ?? [], remit });
  }

  if (action === 'reseller_invoice_mark') {
    const id = String(body.id ?? '');
    const status = String(body.status ?? '');
    if (!id) return json({ error: 'id required' }, 400);
    if (!['sent', 'paid', 'void'].includes(status)) return json({ error: 'status must be sent, paid or void' }, 400);
    // let, not const: the pre-migration fallback below reassigns it (a const here
    // threw Assignment to constant variable at runtime on that path).
    let { data: cur, error: curErr } = await platformAdmin.from('reseller_invoices')
      .select('status, status_history, notes').eq('id', id).maybeSingle();
    if (curErr && !/does not exist|42703|PGRST204|Could not find the/i.test(String(curErr.message))) {
      // Any other read error is reported as itself, never as a missing invoice.
      return json({ error: `invoice read failed: ${curErr.message}` }, 500);
    }
    if (curErr) {
      // Pre-migration table shape (status_history arrived in the v5.7.66 file; a
      // table built from v5.7.65 lacks it): degrade to the status column alone.
      const { data: bare, error: bareErr } = await platformAdmin.from('reseller_invoices').select('status, notes').eq('id', id).maybeSingle();
      if (bareErr) return json({ error: `invoice read failed: ${bareErr.message}` }, 500);
      if (!bare) return json({ error: 'invoice not found' }, 404);
      cur = { ...bare, status_history: null } as typeof cur;
    }
    if (!cur) return json({ error: 'invoice not found' }, 404);
    // Forward only, plus void from anywhere. Paid never silently un-pays.
    const legal: Record<string, string[]> = { draft: ['sent', 'void'], sent: ['paid', 'void'], paid: ['void'], void: [] };
    if (!legal[cur.status]?.includes(status)) {
      return json({ error: `cannot move an invoice from ${cur.status} to ${status}` }, 409);
    }
    // A void with no reason is unanswerable in six months when FranPOS asks
    // what happened to the number they were sent.
    const note = typeof body.notes === 'string' ? body.notes.slice(0, 2000) : '';
    if (status === 'void' && !note.trim()) return json({ error: 'A void needs a reason. Pass notes.' }, 400);
    const patch: Record<string, unknown> = { status };
    if (status === 'sent') patch.sent_at = new Date().toISOString();
    if (status === 'paid') patch.paid_at = new Date().toISOString();
    if (status === 'void') patch.voided_at = new Date().toISOString();
    // Audit trail: append, never overwrite. Who, when, from, to, why.
    const trail = Array.isArray((cur as any).status_history) ? [...(cur as any).status_history] : [];
    trail.push({ at: new Date().toISOString(), by: caller.id ?? null, from: cur.status, to: status, note: note || null });
    patch.status_history = trail;
    // Notes append with a stamp: an overwrite destroyed the previous note.
    if (note) {
      const stamped = `[${new Date().toISOString().slice(0, 16)}] ${note}`;
      patch.notes = cur.notes ? `${cur.notes}\n${stamped}`.slice(0, 8000) : stamped;
    }
    let { data, error } = await platformAdmin.from('reseller_invoices').update(patch).eq('id', id).select().single();
    if (error && /does not exist|42703|PGRST204|Could not find the/i.test(String(error.message))) {
      // Audit columns not applied yet: keep the transition, drop the trail.
      delete patch.status_history;
      delete patch.voided_at;
      ({ data, error } = await platformAdmin.from('reseller_invoices').update(patch).eq('id', id).select().single());
    }
    if (error) return json({ error: error.message }, 500);
    return json({ success: true, invoice: data });
  }

  if (action === 'reseller_config') {
    if (body.set) {
      // A blank percent is not 0%: Number('') is 0, which saved FranPOS's
      // percent as 0.00% with no sentence.
      const pctRaw = body.set.buy_percent;
      const pct = Number(pctRaw);
      if (pctRaw === undefined || pctRaw === null || String(pctRaw).trim() === '' || !Number.isFinite(pct) || pct < 0 || pct > 5) {
        return json({ error: 'The percent of the sale must be from 0 to 5.' }, 400);
      }
      // PER CURRENCY (10 Sep 2026): buy_fixed_by_currency { GBP, USD, EUR },
      // whole numbers 0 to 100, lands on the new history entry as
      // fixed_minor_by_currency. When the map is sent, EVERY currency must be
      // in it (review: a GBP-only map made the GBP pence the fallback fee for
      // USD and EUR). fixed_minor stays on the entry for old readers:
      // buy_fixed_minor when given, else the USD fee (the contract is written
      // in US cents).
      const byCur = parseFixedByCurrency(body.set.buy_fixed_by_currency, { requireAll: true });
      if (byCur.error) return json({ error: byCur.error }, 400);
      const givenFixed = body.set.buy_fixed_minor;
      const fixed = givenFixed !== undefined && givenFixed !== null && givenFixed !== ''
        ? Number(givenFixed)
        : (byCur.fixed ? byCur.fixed.USD : NaN);
      if (!Number.isInteger(fixed) || fixed < 0 || fixed > 100) return json({ error: 'The fixed fee must be a whole number, from 0 to 100.' }, 400);
      // Effective-dated: by default the change governs from the CURRENT month
      // onward and is APPENDED to the rate history, so a statement or a
      // void-and-recreate for an old month always resolves the rate that
      // governed that month. A renegotiation must never quietly reprice history.
      // set.from_month 'YYYY-MM' (review, 10 Sep 2026: the seeded 2026-08
      // entry has no per currency map, so the first invoice, August GBP,
      // prices FranPOS at 5p) lets the rate start in an EARLIER month, and
      // only while no live invoice was made from the rate that month change
      // would replace. Whether August is 3p is the owner's call.
      const { data: st0 } = await platformAdmin.from('platform_settings').select('*').maybeSingle();
      const hist = Array.isArray((st0 as any)?.adyen_reseller_rate_history) ? [...(st0 as any).adyen_reseller_rate_history] : [];
      const nowMonth = new Date().toISOString().slice(0, 7);
      const rawMonth = body.set.from_month;
      const fromMonth = rawMonth === undefined || rawMonth === null || String(rawMonth).trim() === '' ? nowMonth : String(rawMonth).trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(fromMonth)) return json({ error: 'Write the month as year and month, for example 2026-08.' }, 400);
      if (fromMonth > nowMonth) return json({ error: 'A rate can start this month or an earlier month, not a later one.' }, 400);
      // The next entry after this month, if any: the change governs up to it.
      const nextFrom = hist
        .map((h: any) => (typeof h?.from_month === 'string' ? h.from_month : ''))
        .filter((m: string) => m > fromMonth)
        .sort()[0] ?? null;
      if (fromMonth < nowMonth) {
        let q = platformAdmin.from('reseller_invoices').select('invoice_number, period').gte('period', fromMonth).neq('status', 'void');
        if (nextFrom) q = q.lt('period', nextFrom);
        const { data: liveInv, error: invErr } = await q.limit(1);
        if (invErr && !isUnknownRelationError(invErr, 'reseller_invoices')) {
          return json({ error: 'The invoices could not be checked, so the rate was not saved.', detail: invErr.message }, 500);
        }
        if (Array.isArray(liveInv) && liveInv.length) {
          return json({ error: `Invoice ${(liveInv[0] as any).invoice_number} already uses this rate. Void it before changing ${(liveInv[0] as any).period}.` }, 409);
        }
      }
      const idx = hist.findIndex((h: any) => h?.from_month === fromMonth);
      const entry: Record<string, unknown> = { percent: pct, fixed_minor: fixed, from_month: fromMonth, set_by: caller.id ?? null, set_at: new Date().toISOString() };
      if (byCur.fixed) entry.fixed_minor_by_currency = byCur.fixed;
      if (idx >= 0) hist[idx] = entry; else hist.push(entry);
      const patch: Record<string, unknown> = {
        adyen_reseller_rate_history: hist,
        updated_at: new Date().toISOString(),
        updated_by_user_id: caller.id ?? null,
      };
      // The flat columns are "the current rate": only an entry with no later
      // entry after it may set them.
      if (!nextFrom) {
        patch.adyen_reseller_buy_percent = pct;
        patch.adyen_reseller_buy_fixed_minor = fixed;
      }
      let { error } = await platformAdmin.from('platform_settings').update(patch).eq('id', true);
      if (error && /does not exist|42703|PGRST204/i.test(String(error.message))) {
        // History column not applied yet: keep the flat rate change working
        // for this month. An earlier month lives only in the history.
        if (fromMonth !== nowMonth) return json({ error: 'The rate history is not set up yet, so an earlier month cannot be changed.' }, 400);
        delete patch.adyen_reseller_rate_history;
        ({ error } = await platformAdmin.from('platform_settings').update(patch).eq('id', true));
      }
      if (error) {
        return /does not exist|42703|PGRST204/i.test(String(error.message))
          ? json({ error: 'platform_settings is missing the reseller columns. Apply migration 20260826_PLATFORM_reseller_invoicing.sql first.' }, 400)
          : json({ error: error.message }, 500);
      }
    }
    if (body.set_remit !== undefined) {
      // The invoice remittance block: from address, billed-to, bank details,
      // payment terms, tax line. Owner-entered, never hardcoded in the repo.
      const r = body.set_remit;
      if (r !== null && (typeof r !== 'object' || Array.isArray(r))) return json({ error: 'set_remit must be an object or null' }, 400);
      const clean = r === null ? null : Object.fromEntries(
        Object.entries(r).filter(([k]) => ['from_block', 'billed_to_block', 'bank_block', 'terms_days', 'tax_line'].includes(k))
          .map(([k, v]) => [k, k === 'terms_days' ? (Number(v) || 0) : String(v ?? '').slice(0, 1200)]),
      );
      const { error } = await platformAdmin.from('platform_settings')
        .update({ reseller_invoice_remit: clean, updated_at: new Date().toISOString(), updated_by_user_id: caller.id ?? null })
        .eq('id', true);
      if (error) {
        return /does not exist|42703|PGRST204/i.test(String(error.message))
          ? json({ error: 'platform_settings is missing reseller_invoice_remit. Apply migration 20260826_PLATFORM_reseller_invoicing.sql first.' }, 400)
          : json({ error: error.message }, 500);
      }
    }
    const { data: st } = await platformAdmin.from('platform_settings').select('*').maybeSingle();
    // The rate that governs THIS month, per editor currency, so the screen's
    // three boxes and its rate line read what the statement will charge.
    const nowSettings: ResellerSettings = {
      history: (st as any)?.adyen_reseller_rate_history,
      buyPercent: (st as any)?.adyen_reseller_buy_percent,
      buyFixedMinor: (st as any)?.adyen_reseller_buy_fixed_minor,
    };
    const nowMonth = new Date().toISOString().slice(0, 7);
    return json({
      success: true,
      buy_percent: (st as any)?.adyen_reseller_buy_percent ?? 0.10,
      buy_fixed_minor: (st as any)?.adyen_reseller_buy_fixed_minor ?? 5,
      fixed_by_currency: resellerFixedTable(nowSettings, nowMonth),
      current_percent: resellerRateFor(nowSettings, 'GBP', nowMonth).percent,
      from_settings: (st as any)?.adyen_reseller_buy_percent != null,
      rate_history: (st as any)?.adyen_reseller_rate_history ?? [],
      remit: (st as any)?.reseller_invoice_remit ?? null,
    });
  }

  if (!location_id) return json({ error: 'location_id required' }, 400);

  const loc = await resolveLocation(location_id);
  if (!loc) return json({ error: 'location not found in platform DB' }, 404);

  // ── set_processor: Adyen is the only processor (29 Oct 2026, Drop D) ────
  if (action === 'set_processor') {
    const processor = body?.processor;
    if (processor !== 'adyen') return json({ error: "processor must be 'adyen'" }, 400);
    const { error } = await platformAdmin.from('locations').update({ payment_processor: processor }).eq('id', loc.id);
    if (error) return json({ error: `processor update failed: ${error.message}` }, 500);
    return json({ success: true, processor });
  }

  return json({ error: `unknown action: ${action}` }, 400);
});
