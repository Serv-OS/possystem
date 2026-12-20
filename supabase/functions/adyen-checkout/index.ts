// supabase/functions/adyen-checkout/index.ts
//
// Adyen ONLINE payments (programme slice 1a), Checkout API v72 sessions.
// The online checkout (OnlineCheckout.jsx, then AdyenPaymentForm) asks for a
// session; Adyen's Drop-in completes the payment client-side; AUTHORISATION
// lands on adyen-webhook (stored raw, HMAC-verified) for reconciliation.
//
// Pattern-matched to the existing stripe-create-payment-intent contract:
// anonymous-auth'd customers call it, amounts arrive from the client (same
// trust model as Stripe/Ryft online today; the webhook records what was
// ACTUALLY paid, and orders reconcile on merchantReference = our order ref).
//
// Raw REST from Deno (X-API-Key) per the plan; the Adyen Node SDK has no
// Deno support.
//
// PER VENUE ENVIRONMENT (7 Sep 2026): every request resolves the venue from
// location_id (either id space) and reads merchant_adyen_accounts.environment
// for it; the matching secret set (ADYEN_* for test, ADYEN_LIVE_<REGION>_*
// for live) supplies the key, the client key, the merchant account and the
// Checkout host. A live venue without live keys fails closed. A request that
// names no venue (the admin portal's global status call) uses the ADYEN_ENV
// fallback.
//
// PER VENUE REGION (8 Sep 2026): merchant_adyen_accounts.region ('UK' | 'US',
// a legacy 'EU' reads as UK, no row = by the location's currency) picks the
// live secret set, the Checkout host (the region's own prefix) and the
// Drop-in environment ('live' for UK, 'live-us' for US). status returns
// { environment, region, dropinEnvironment, clientKey } so the card form
// mounts the Drop-in against the right data centre.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  adyenConfig, adyenAccountForLocation, adyenFallbackEnv, platformLocationIdFor, isUnknownColumnError,
  checkoutBase, managementBase, adyenFetch, adyenNotConfiguredMessage, maskMerchantAccount, paymentIdempotencyKey, effectiveMerchantAccount, adyenSecretName,
  resolveAdyenRateCard,
  type AdyenConfig,
} from '../_shared/adyen.ts';
import { buildHallSplits, hallCommission } from '../_shared/foodHallSplits.js';
import { returnHallGift, releaseHallGift } from '../_shared/foodHallGift.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// Live host for the shopper's return leg. The caller's own return_url always
// wins; this is only the default when it sends none.
const DEFAULT_RETURN_URL = 'https://app.serv-os.app/';

const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// This function is hosted on the OPS project, so SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY are its own. Used for ONE thing: the venue code,
// which lives on ops.locations and is the store's `reference` on Adyen (see
// storeReferenceFor below). Never on the money path.
const opsAdmin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// ── Venue resolution (7 Sep 2026) ────────────────────────────────────────────
// location_id arrives as the PLATFORM id from AdyenPaymentForm and as the OPS
// id from the QR tab close (adyenTab.js), so both are accepted.
//
// What is cached and what is not: ONLY the id mapping (ops or platform id ->
// platform id), which never changes. The venue's environment, merchant
// account and store are read from merchant_adyen_accounts on EVERY request
// (one indexed maybeSingle), so a Back Office flip between test and live takes
// effect on the very next card call. A cached environment would have kept
// charging real cards for up to a minute after an operator switched to test.
//
// A supplied id the platform DB does not know is `known: false`, never the
// ADYEN_ENV fallback: the handler answers 404 for every money action. A DB
// error THROWS (platformLocationIdFor and adyenAccountForLocation both do)
// and the outer catch turns it into a 500. Neither is cached.
interface VenueAccountRow extends Record<string, unknown> {
  merchant_account?: string | null;
  store_id?: string | null;
  receive_payments_ok?: boolean | null;
}
interface Venue {
  known: boolean;                       // false = an id was supplied but no platform location matches it
  platformLocationId: string | null;
  cfg: AdyenConfig;
  merchantAccount: string;              // the venue row's account, else the set's ADYEN[_LIVE]_MERCHANT_ACCOUNT
  store: string | null;                 // the venue's own store when it can receive payments
}
const idCache = new Map<string, string>();   // supplied id -> platform location id (non null only)
async function resolveVenue(id?: string): Promise<Venue> {
  const key = String(id ?? '').trim();
  if (!key) {
    const cfg = adyenConfig(adyenFallbackEnv());
    return { known: true, platformLocationId: null, cfg, merchantAccount: cfg.merchantAccount, store: await fallbackStore(cfg) };
  }
  let platformLocationId = idCache.get(key) ?? null;
  if (!platformLocationId) {
    platformLocationId = await platformLocationIdFor(platformAdmin, key);
    if (platformLocationId) idCache.set(key, platformLocationId);
  }
  if (!platformLocationId) {
    // Unknown venue: only `status` may answer (with the fallback set's
    // publishable facts); every money action is refused by the handler.
    const cfg = adyenConfig(adyenFallbackEnv());
    return { known: false, platformLocationId: null, cfg, merchantAccount: cfg.merchantAccount, store: null };
  }
  const { env, region, row } = await adyenAccountForLocation<VenueAccountRow>(platformAdmin, platformLocationId,
    ['merchant_account', 'store_id', 'receive_payments_ok']);
  const cfg = adyenConfig(env, region);   // the venue's environment AND region set
  // The venue's own merchant account and store travel together (a store only
  // exists under its merchant account), the way adyen-create-session and the
  // terminal path already send them. The secret set's account is the fallback
  // for a venue with no row.
  // 8 Sep 2026: a row still naming the OTHER environment's secret account
  // (a venue flipped to live before set_environment rewrote merchant_account)
  // falls back to this environment's secret account.
  const merchantAccount = effectiveMerchantAccount(cfg, row?.merchant_account);
  const store = row?.receive_payments_ok && row?.store_id ? String(row.store_id) : null;
  return { known: true, platformLocationId, cfg, merchantAccount, store };
}

// ── Store routing (26 Aug 2026) ─────────────────────────────────────────────
// FranPOS's Adyen account moved onto the Balance Platform, where card routing
// hangs off the STORE, not the merchant account. Terminals name their store
// implicitly, so POS kept working while every ECOM request (no store) started
// refusing with 905_1 "could not find an acquirer account". The venue's store
// id already lives in merchant_adyen_accounts (terminal provisioning wrote it).
// With a venue named, resolveVenue reads it off the venue's OWN row above.
// This is the no venue fallback only: the single receive_payments_ok row on
// this environment's merchant account, scoped to the environment (the same
// merchant account name exists in test and live). Never fails the payment; no
// store resolved just means the request goes out exactly as before.
const storeCache = new Map<string, { at: number; store: string | null }>();
async function fallbackStore(cfg: AdyenConfig): Promise<string | null> {
  const key = `${cfg.env}:*`;
  const hit = storeCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.store;
  let store: string | null = null;
  try {
    const q = (scoped: boolean) => {
      let b = platformAdmin.from('merchant_adyen_accounts')
        .select('location_id, store_id, receive_payments_ok').eq('merchant_account', cfg.merchantAccount);
      if (scoped) b = b.eq('environment', cfg.env);
      return b;
    };
    let { data, error } = await q(true);
    if (error && isUnknownColumnError(error)) ({ data, error } = await q(false));
    if (error) console.error('[adyen-checkout] store lookup failed:', error.message);
    const rows = (data ?? []).filter((r) => r.receive_payments_ok && r.store_id);
    if (rows.length === 1) store = rows[0].store_id as string;
    else if (rows.length > 1) console.error('[adyen-checkout] ambiguous store: pass location_id (rows:', rows.length, ')');
  } catch (e) {
    console.error('[adyen-checkout] store lookup threw:', (e as Error).message);
  }
  storeCache.set(key, { at: Date.now(), store });
  return store;
}

// ── The store a LOOKUP may carry (20 Sep 2026) ──────────────────────────────
// KEEP IN SYNC with storeForPaymentMethods / isStoreId / STORE_REFERENCE_MAX /
// STORE_REJECTED_ERROR_CODE in src/lib/payments/adyenWallets.js (Deno cannot
// import from src/); adyenWallets.test.js is the contract for both copies and
// reads this file to prove they agree.
//
// Live on Provo, 20 Sep: /paymentMethods answered 910 "Invalid Store" to the
// venue's store_id, so the checkout fell back to card only and Apple Pay could
// not appear on ANY device. Adyen's `store` on /paymentMethods is the store's
// REFERENCE (maxLength 16, our venue code 'SV-1007'), not the Management API
// id ('ST32DDL22322BQ5PXJVN95JSM'). /payments keeps taking the id, which it has
// authorised on for a month: the money path is not changed to tidy a lookup.
const STORE_REFERENCE_MAX = 16;
const STORE_REJECTED_ERROR_CODE = '910';
const isStoreId = (v: unknown) => /^ST[0-9A-Z]{10,}$/i.test(String(v ?? '').trim());
function storeForPaymentMethods(store: string | null, venueCode: string | null): string | null {
  const s = String(store ?? '').trim();
  if (s && !isStoreId(s) && s.length <= STORE_REFERENCE_MAX) return s;
  const code = String(venueCode ?? '').trim();
  if (code && code.length <= STORE_REFERENCE_MAX) return code;
  return null;
}

// The venue code, which is what adyen-onboard puts in the Adyen store's
// `reference` when the store is created (list_stores matches the two on it).
// It lives on ops.locations, one hop from the platform id. Cached for five
// minutes: a venue code does not change, and this must not add two reads to
// every shopper's first paint. A failure is null, i.e. ask without a store.
const venueCodeCache = new Map<string, { at: number; code: string | null }>();
async function storeReferenceFor(platformLocationId: string | null, store: string | null, cfg?: AdyenConfig, merchantAccount?: string): Promise<string | null> {
  const direct = storeForPaymentMethods(store, null);
  if (direct) return direct;                      // the row already holds a reference
  // What Adyen itself told us about this store, if it ever had to correct us.
  if (cfg && merchantAccount && store) {
    const known = adyenRefCache.get(`${cfg.env}:${merchantAccount}:${store}`);
    if (known && Date.now() - known.at < 3_600_000 && known.ref) return known.ref;
  }
  if (!platformLocationId) return null;
  const hit = venueCodeCache.get(platformLocationId);
  if (hit && Date.now() - hit.at < 300_000) return storeForPaymentMethods(store, hit.code);
  let code: string | null = null;
  try {
    const { data: pl } = await platformAdmin.from('locations')
      .select('ops_location_id').eq('id', platformLocationId).maybeSingle();
    const opsId = String(pl?.ops_location_id ?? platformLocationId);
    const { data: ol } = await opsAdmin.from('locations')
      .select('venue_code').eq('id', opsId).maybeSingle();
    const v = String(ol?.venue_code ?? '').trim();
    code = v || null;
  } catch (e) {
    console.error('[adyen-checkout] venue code lookup failed:', (e as Error).message);
  }
  venueCodeCache.set(platformLocationId, { at: Date.now(), code });
  return storeForPaymentMethods(store, code);
}

// ── Asking ADYEN what the store is called (21 Sep 2026) ─────────────────────
// The venue code guess above is right for a store WE created (adyen-onboard
// writes the venue code into the store's `reference`, and list_stores matches
// the two on it). A store FranPOS creates by hand in the Customer Area can be
// called anything, and Peter is onboarding 20 of them. So when Adyen refuses
// the guess, ask Adyen for the store's real reference by its id, remember it,
// and use it from then on. That makes every new venue self-correcting: nobody
// has to type a reference anywhere, and nothing has to be kept in step.
//
//   GET {mgmt}/merchants/{merchantAccount}/stores?pageSize=100
//     -> { data: [{ id: 'ST32...', reference: 'SV-1007', ... }] }
//   https://docs.adyen.com/api-explorer/Management/3/get/merchants/_id_/stores
//
// It is NEVER on the happy path: the venue code is tried first and costs one
// cached DB read, so a correctly named store never pays for this call. A
// credential without the Management role simply fails and we fall through to
// asking with no store at all, exactly as before.
const adyenRefCache = new Map<string, { at: number; ref: string | null }>();
async function referenceFromAdyen(cfg: AdyenConfig, merchantAccount: string, storeId: string | null): Promise<string | null> {
  if (!storeId || !isStoreId(storeId)) return null;
  const key = `${cfg.env}:${merchantAccount}:${storeId}`;
  const hit = adyenRefCache.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.ref;
  let ref: string | null = null;
  try {
    const res = await adyenFetch('GET', `${managementBase(cfg)}/merchants/${encodeURIComponent(merchantAccount)}/stores?pageSize=100`,
      undefined, { cfg, apiKey: cfg.managementKey });
    if (res.ok) {
      const rows = ((res.data as Record<string, unknown> | null)?.data ?? []) as Record<string, unknown>[];
      const mine = rows.find((s) => String(s?.id ?? '') === storeId);
      const r = String(mine?.reference ?? '').trim();
      if (r && r.length <= STORE_REFERENCE_MAX) ref = r;
      if (mine && !ref) console.warn('[adyen-checkout] the store has no usable reference on Adyen:', storeId);
      if (!mine) console.warn('[adyen-checkout] store id not found under', merchantAccount, ':', storeId);
    } else {
      console.warn('[adyen-checkout] Adyen refused the store list (the credential may lack Management):', res.status);
    }
  } catch (e) {
    console.error('[adyen-checkout] store list threw:', (e as Error).message);
  }
  adyenRefCache.set(key, { at: Date.now(), ref });
  return ref;
}

// One /paymentMethods call, with the store when we have a reference for it.
// A refused store costs the shopper the routing hint and NEVER the wallets:
//   1. ask with the reference we believe in (the row's own, else the venue code)
//   2. on 910, ask ADYEN what this store is really called and try that
//   3. on 910 again, ask with no store at all
// because a method list for the account beats no method list, which is what a
// 910 meant until 20 Sep 2026 (it cost Provo every wallet, on every device).
async function lookupPaymentMethods(
  cfg: AdyenConfig, request: Record<string, unknown>,
  storeRef: string | null, merchantAccount?: string, storeId?: string | null,
) {
  const ask = (store: string | null) => adyenFetch('POST', checkoutUrl(cfg, '/paymentMethods'),
    store ? { ...request, store } : request, { cfg });
  const refused = (r: { ok: boolean; data: unknown }) =>
    !r.ok && String((r.data as Record<string, unknown> | null)?.errorCode ?? '') === STORE_REJECTED_ERROR_CODE;

  const first = await ask(storeRef);
  if (first.ok || !storeRef || !refused(first)) return first;

  if (merchantAccount) {
    const real = await referenceFromAdyen(cfg, merchantAccount, storeId ?? null);
    if (real && real !== storeRef) {
      console.warn('[adyen-checkout] store reference corrected from Adyen:', storeRef, '->', real);
      const second = await ask(real);
      if (!refused(second)) return second;
    }
  }
  console.warn('[adyen-checkout] Adyen refused the store on /paymentMethods, asking without it:', storeRef);
  return await ask(null);
}

// Idempotency-Key for /payments. The card form mints a UUID per submit
// (attempt_id), so a retransmit of that submit replays Adyen's answer and a
// fresh submit (a retry after a refusal) gets a fresh decision. It is NEVER
// derived from the order ref alone: refs are five random base36 chars minted
// client side, Adyen scopes keys to the whole company for at least a week,
// and a colliding ref would have replayed a stranger's Authorised response
// onto a new order. A caller without attempt_id gets a one off key.
const ATTEMPT_ID_RE = /^[A-Za-z0-9._-]{8,60}$/;
async function paymentKeyFor(body: Record<string, unknown>, platformLocationId: string | null, reference: string): Promise<string> {
  const attemptId = String(body.attempt_id ?? '').trim();
  if (ATTEMPT_ID_RE.test(attemptId)) return `pay:${attemptId}`;
  return await paymentIdempotencyKey(`${platformLocationId || 'x'}:${reference}:${crypto.randomUUID()}`, 1);
}

// Does the venue have a registered card reader? payment_devices is the
// platform registry adyen-terminal-admin writes on assign.
async function hasTerminal(platformLocationId: string | null): Promise<boolean> {
  if (!platformLocationId) return false;
  try {
    const { data } = await platformAdmin.from('payment_devices')
      .select('id').eq('location_id', platformLocationId).eq('processor', 'adyen').neq('status', 'retired').limit(1);
    return Array.isArray(data) && data.length > 0;
  } catch { return false; }
}

// Checkout base + path. cfg.checkoutBase already carries the version segment
// for BOTH shapes (test .../v72, live .../checkout/v72), so paths join without
// a version of their own. checkoutBase(cfg) fails closed on live without keys.
const checkoutUrl = (cfg: AdyenConfig, path: string) => `${checkoutBase(cfg)}${path}`;

// Defaults when the caller sends no currency or country: the venue's region
// (8 Sep 2026; they were hardcoded GBP and GB). Callers always send the
// currency, so this only ever decides the country code.
const defaultCurrency = (cfg: AdyenConfig) => (cfg.region === 'US' ? 'USD' : 'GBP');
const defaultCountry = (cfg: AdyenConfig) => (cfg.region === 'US' ? 'US' : 'GB');

// The ONLY payment method types this checkout mounts (Card, ApplePay,
// GooglePay; 'paywithgoogle' is the legacy Google name the GooglePay class
// also registers). It is BOTH the allowlist for a caller's allowed_types and
// the filter on what is echoed back, so a caller cannot ask for a method this
// checkout never renders and get its configuration block in return.
const CHECKOUT_PAYMENT_TYPES = ['scheme', 'applepay', 'googlepay', 'paywithgoogle'];
const isCheckoutType = (t: unknown) => CHECKOUT_PAYMENT_TYPES.includes(String(t ?? '').toLowerCase());

// KEEP IN SYNC with NO_NATIVE_3DS_TYPES in src/lib/payments/adyenWallets.js
// (Deno cannot import from src/); adyenWallets.test.js is the contract for
// both copies. See the comment at make_payment for why it is Apple Pay ALONE
// and not every wallet.
const NO_NATIVE_3DS_TYPES = ['applepay'];

// Wallet readiness for the ADMIN portal, answered on `status` when the caller
// asks for it (`wallets: true`). It is one extra Adyen call, so it is never
// on the shopper's path: the checkout gets the real list from
// payment_methods, and this exists so "why did Apple Pay not load?" is
// answerable from the venue's own Adyen screen instead of a browser console.
//
// A wallet counts as ON only when Adyen both OFFERS it and sends the
// identifiers the browser cannot render it without (see usableWalletMethods
// in src/lib/payments/adyenWallets.js, which drops the rest before Drop-in
// can throw on them). Never throws: a failed probe is { error }.
interface WalletProbe { applepay: boolean; googlepay: boolean; offered: string[]; error: string | null }
async function probeWallets(cfg: AdyenConfig, merchantAccount: string, storeRef: string | null, storeId: string | null): Promise<WalletProbe> {
  const out: WalletProbe = { applepay: false, googlepay: false, offered: [], error: null };
  try {
    const res = await lookupPaymentMethods(cfg, {
      merchantAccount,
      // A nominal amount: Adyen decides what to offer from the amount and the
      // country, and a real basket is not available on a status call.
      amount: { value: 1000, currency: defaultCurrency(cfg) },
      countryCode: defaultCountry(cfg),
      channel: 'Web',
      allowedPaymentMethods: CHECKOUT_PAYMENT_TYPES,
    }, storeRef, merchantAccount, storeId);
    const j = res.data ?? {};
    if (!res.ok) {
      out.error = String(j.message || `Adyen refused the payment methods lookup (${res.status})`);
      return out;
    }
    const list = Array.isArray(j.paymentMethods) ? j.paymentMethods as Record<string, unknown>[] : [];
    const unusable: string[] = [];
    for (const pm of list) {
      const type = String(pm?.type ?? '').toLowerCase();
      if (type !== 'applepay' && type !== 'googlepay' && type !== 'paywithgoogle') continue;
      out.offered.push(type);
      const conf = (pm?.configuration && typeof pm.configuration === 'object' ? pm.configuration : {}) as Record<string, unknown>;
      const has = (k: string) => String(conf[k] ?? '').trim() !== '';
      if (type === 'applepay') {
        if (has('merchantId')) out.applepay = true;
        else unusable.push('Apple Pay is offered but carries no merchant identifier');
      } else if (has('merchantId') && has('gatewayMerchantId')) {
        out.googlepay = true;
      } else {
        unusable.push('Google Pay is offered but carries no Google merchant ID');
      }
    }
    if (unusable.length) out.error = unusable.join('; ');
  } catch (e) {
    out.error = (e as Error).message || String(e);
  }
  return out;
}

// ── WALLET ERRORS, LOG ONLY (29 Sep 2026, v5.11.17) ─────────────────────────
// Apple Pay merchant validation goes from the shopper's browser straight to
// Adyen, so when it fails nothing reaches our logs: Coffee Boy's sheet closed
// at once for a week and no line anywhere said so. The checkout now reports
// an Apple Pay or Google Pay failure AFTER the shopper tapped it (never a
// cancel, never a script that did not load) with `wallet_error`, and this
// writes ONE console line and nothing else: no database write, no Adyen
// call. Each text is stripped of control characters and capped at
// WALLET_ERROR_TEXT_MAX (KEEP IN SYNC with src/lib/payments/adyenWallets.js),
// and one isolate writes at most WALLET_ERROR_LINES_PER_MINUTE lines.
const WALLET_ERROR_TEXT_MAX = 200;
const WALLET_ERROR_LINES_PER_MINUTE = 30;
const WALLET_ERROR_TYPES = ['applepay', 'googlepay', 'paywithgoogle'];
let walletErrorWindow = { at: 0, lines: 0 };
function walletErrorBudget(now = Date.now()): boolean {
  if (now - walletErrorWindow.at >= 60_000) walletErrorWindow = { at: now, lines: 0 };
  walletErrorWindow.lines += 1;
  return walletErrorWindow.lines <= WALLET_ERROR_LINES_PER_MINUTE;
}
// deno-lint-ignore no-control-regex
const cleanWalletText = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, WALLET_ERROR_TEXT_MAX);

// ── APPLE PAY REGISTERS ITSELF (29 Sep 2026, v5.11.17) ──────────────────────
// When a checkout offers Apple Pay, adyen-terminal-admin
// ensure_apple_pay_domains is asked to make sure the venue's shop address is
// registered with Apple Pay at Adyen (OWNER: "can we not just set it so that
// it just sets the domain with adyen automatically"). FIRE AND FORGET: it runs
// after the answer under EdgeRuntime.waitUntil, is never awaited, never
// changes the answer, and a failure is a log line, so a payment is never
// blocked or slowed. The terminal-job-create pattern (service role bearer to
// a sibling function). Throttled twice: once here per isolate
// (APPLE_PAY_NUDGE_MS per venue and environment), and again in
// adyen-terminal-admin against the kept row (6 hours after a refusal, 24 once
// registered). The shopper cannot choose the host: the server derives it
// from the venue's slug and environment.
const APPLE_PAY_NUDGE_MS = 30 * 60_000;
const APPLE_PAY_NUDGE_TIMEOUT_MS = 60_000;
const applePayNudged = new Map<string, number>();
function offersApplePay(methods: Record<string, unknown>[]): boolean {
  return methods.some((pm) => {
    if (String(pm?.type ?? '').toLowerCase() !== 'applepay') return false;
    const conf = (pm?.configuration && typeof pm.configuration === 'object' ? pm.configuration : {}) as Record<string, unknown>;
    return String(conf.merchantId ?? '').trim() !== '';
  });
}
function nudgeApplePayDomains(platformLocationId: string, env: string) {
  const key = `${env}:${platformLocationId}`;
  const now = Date.now();
  const last = applePayNudged.get(key);
  if (last !== undefined && now - last < APPLE_PAY_NUDGE_MS) return;
  applePayNudged.set(key, now);
  if (applePayNudged.size > 500) {
    for (const [k, at] of applePayNudged) if (now - at >= APPLE_PAY_NUDGE_MS) applePayNudged.delete(k);
  }
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return;
  const run = (async () => {
    try {
      const res = await fetch(`${url}/functions/v1/adyen-terminal-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ action: 'ensure_apple_pay_domains', ops_location_id: platformLocationId, trigger: 'checkout' }),
        signal: AbortSignal.timeout(APPLE_PAY_NUDGE_TIMEOUT_MS),
      });
      const out = await res.text();
      // A throttled answer is the normal case and says nothing new.
      if (!res.ok || !/"throttled":true/.test(out)) console.log(`[adyen-checkout] apple pay registration for ${platformLocationId} (${env}): ${res.status} ${out.slice(0, 300)}`);
    } catch (e) {
      console.warn(`[adyen-checkout] apple pay registration for ${platformLocationId} (${env}) did not run: ${(e as Error)?.message || String(e)}`);
    }
  })();
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(run);
}

// ── FOOD HALLS PART 2 (19 Dec 2026): settle one hall card payment ────────────
// The card was only HELD at the hall site (capture_method manual). place_food_hall_order
// placed the orders each counter took and wrote food_hall_payments. This captures the hold for
// exactly those orders, one split per counter (its share less its own card fee to its own
// balance account, the fee to ServOS: _shared/foodHallSplits.js), or cancels the hold when no
// counter took the order. Every number and every account comes from the database, never the
// caller, so the customer's phone (or the sweep) may ask for it as often as it likes.
// Claimed first (status 'settling', attempts + 1, compare and set) so two callers never both
// post; a capture Adyen answers "already captured" counts as sent.
let hallSettingsCache: { at: number; row: Record<string, unknown> } | null = null;
// Is this platform location a food hall's HALL site (switched on or off)? A hall site's card
// payments are settled only by hall_settle / hall_release, never by tab_capture / tab_cancel.
// Throws on a database error so callers fail closed.
async function isHallSite(platformLocationId: string | null): Promise<boolean> {
  if (!platformLocationId) return false;
  const { data: loc } = await platformAdmin.from('locations').select('ops_location_id').eq('id', platformLocationId).maybeSingle();
  const ids = [platformLocationId, loc?.ops_location_id].filter(Boolean) as string[];
  const { data, error } = await opsAdmin.from('food_hall_company').select('org_id').in('hall_location_id', ids).limit(1);
  if (error) {
    if (/food_hall_company/.test(error.message || '') && /does not exist|not find|schema cache/i.test(error.message || '')) return false;
    throw new Error(`food hall check failed: ${error.message}`);
  }
  return !!data?.length;
}
// Part 3: the hall's gift account (null when this is not a hall site or it has none yet).
async function hallGiftAccountFor(platformLocationId: string | null): Promise<{ ba: string; org: string; hall: string } | null> {
  if (!platformLocationId) return null;
  const { data: loc } = await platformAdmin.from('locations').select('ops_location_id').eq('id', platformLocationId).maybeSingle();
  const ids = [platformLocationId, loc?.ops_location_id].filter(Boolean) as string[];
  const { data } = await opsAdmin.from('food_hall_company').select('gift_balance_account_id, org_id, hall_location_id').in('hall_location_id', ids).limit(1);
  const r = data?.[0];
  return r?.gift_balance_account_id ? { ba: String(r.gift_balance_account_id), org: String(r.org_id), hall: String(r.hall_location_id) } : null;
}
const hallKeyHash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
async function hallPlatformSettings(): Promise<Record<string, unknown>> {
  if (hallSettingsCache && Date.now() - hallSettingsCache.at < 300_000) return hallSettingsCache.row;
  let { data, error } = await platformAdmin.from('platform_settings')
    .select('default_adyen_rate_card, default_adyen_markup_percent, default_adyen_markup_fixed_pence').eq('id', true).maybeSingle();
  if (error) ({ data, error } = await platformAdmin.from('platform_settings')
    .select('default_adyen_markup_percent, default_adyen_markup_fixed_pence').eq('id', true).maybeSingle());
  hallSettingsCache = { at: Date.now(), row: (data ?? {}) as Record<string, unknown> };
  return hallSettingsCache.row;
}
async function settleHallPayment(venue: Venue, psp: string, hallRef: string): Promise<Record<string, unknown>> {
  if (!psp || !hallRef) return { ok: false, reason: 'bad_request' };
  const { cfg, merchantAccount, platformLocationId } = venue;
  const { data: row, error } = await opsAdmin.from('food_hall_payments').select('*')
    .eq('psp_reference', psp).eq('hall_ref', hallRef).maybeSingle();
  if (error) return { ok: false, reason: 'db' };
  if (!row) return { ok: false, reason: 'not_found' };
  if ((await platformLocationIdFor(platformAdmin, String(row.hall_location_id))) !== platformLocationId) return { ok: false, reason: 'other_venue' };
  if (!['to_capture', 'to_cancel', 'settling'].includes(row.status)) return { ok: true, status: row.status };
  if (row.status === 'settling' && Date.now() - Date.parse(row.updated_at) < 120_000) return { ok: true, status: 'settling' };
  const goal = Number(row.placed_minor) > 0 ? 'capture' : 'cancel';
  const back = row.status === 'settling' ? (goal === 'capture' || row.has_card === false ? 'to_capture' : 'to_cancel') : row.status;
  const attempts = Number(row.attempts || 0) + 1;
  const { data: claimed } = await opsAdmin.from('food_hall_payments')
    .update({ status: 'settling', attempts, updated_at: new Date().toISOString() })
    .eq('id', row.id).eq('status', row.status).eq('attempts', Number(row.attempts || 0)).select('id');
  if (!claimed?.length) return { ok: true, status: 'busy' };
  const finish = (patch: Record<string, unknown>) => opsAdmin.from('food_hall_payments')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'settling');
  try {
    // Part 3: the gift part of any counter that said no goes back on the customer's gift card
    // first (once: the return is keyed on the spend), then the card is settled.
    if (Number(row.gift_return_minor) > 0 && !row.gift_returned) {
      const g = await returnHallGift(platformAdmin, String(row.gift_key || ''), Number(row.gift_return_minor), `Food hall ${hallRef}: a counter could not take the order`);
      if (!g.ok) { await finish({ status: back, last_error: `gift: ${g.error}` }); return { ok: false, reason: 'gift' }; }
      await opsAdmin.from('food_hall_payments').update({ gift_returned: true }).eq('id', row.id);
    }
    if (row.has_card === false) {   // paid by gift card alone: nothing to capture
      await finish({ status: 'captured', last_error: null });
      return { ok: true, status: 'captured' };
    }
    if (goal === 'cancel') {
      const res = await adyenFetch('POST', checkoutUrl(cfg, `/payments/${encodeURIComponent(psp)}/cancels`),
        { merchantAccount, reference: `hall-cancel:${hallRef}`.slice(0, 80) },
        { cfg, idempotencyKey: `hallcan:${psp}`.slice(0, 64) });
      if (!res.ok) {
        await finish({ status: back, last_error: String(res.data?.message || `cancel refused (${res.status})`).slice(0, 300) });
        return { ok: false, reason: 'adyen' };
      }
      await finish({ status: 'cancel_sent', last_error: null });
      return { ok: true, status: 'cancel_sent' };
    }
    const { data: ledger } = await platformAdmin.from('adyen_payments').select('rate_category, currency, captured_at, raw').eq('psp_reference', psp).maybeSingle();
    const category = String(ledger?.rate_category || 'card_not_present');
    const settings = await hallPlatformSettings();
    const venues = [];
    for (const p of (Array.isArray(row.placed) ? row.placed : [])) {
      const plat = await platformLocationIdFor(platformAdmin, String(p.location_id));
      let acct: Record<string, unknown> | null = null;
      if (plat) {
        const a = await adyenAccountForLocation<Record<string, unknown>>(platformAdmin, plat, ['balance_account_id', 'rate_card', 'markup_percent', 'markup_fixed_pence']);
        // A split can only go to an account on the SAME platform (environment and region) as the hall.
        if (a.row && a.env === cfg.env && a.region === cfg.region) acct = a.row;
      }
      const tiers = resolveAdyenRateCard((acct ?? {}) as any, settings as any) as Record<string, unknown>;
      venues.push({ location_id: p.location_id, amount_minor: Number(p.amount_minor), balance_account_id: (acct?.balance_account_id as string) || null, tier: tiers[category] ?? tiers.card_not_present ?? null });
    }
    const hallAcct = await adyenAccountForLocation<Record<string, unknown>>(platformAdmin, platformLocationId, ['balance_account_id']);
    const plan = buildHallSplits({ hallRef, venues, hallBalanceAccountId: (hallAcct.row?.balance_account_id as string) || null });
    if (!plan.ok || plan.captureMinor !== Number(row.placed_minor)) {
      await finish({ status: back, last_error: `split: ${plan.ok ? 'sum' : plan.reason}` });
      return { ok: false, reason: plan.ok ? 'sum' : plan.reason };
    }
    if (plan.fallback.length) console.warn('[adyen-checkout] hall_settle: counters with no card account, paid to the hall:', plan.fallback.join(','));
    // The plan is saved whatever the status (the refunds and the ledger fee read it), BEFORE
    // Adyen is asked: a fast webhook or a lost answer can never leave the row without it.
    const saved = { shares: plan.shares, fallback: plan.fallback, splits: plan.splits, rate_category: category };
    await opsAdmin.from('food_hall_payments').update({ splits: saved }).eq('id', row.id);
    // The ledger already shows a capture (an earlier attempt landed, its answer was lost):
    // never capture twice. The Idempotency-Key below is the second guard.
    if (ledger?.captured_at || Number((ledger?.raw as any)?.captured_minor) > 0) {
      await finish({ status: 'capture_sent', last_error: null });
      return { ok: true, status: 'capture_sent' };
    }
    const currency = String(row.currency || ledger?.currency || defaultCurrency(cfg)).toUpperCase();
    const res = await adyenFetch('POST', checkoutUrl(cfg, `/payments/${encodeURIComponent(psp)}/captures`),
      { merchantAccount, amount: { value: plan.captureMinor, currency }, reference: `hall:${hallRef}`.slice(0, 80), splits: plan.splits },
      // Same request, same key (a lost answer replays); a changed plan (a venue's account
      // fixed after a refusal) is a new request, so a stored refusal never sticks.
      { cfg, idempotencyKey: `hallcap:${psp}:${hallKeyHash(JSON.stringify(plan.splits))}`.slice(0, 64) });
    if (!res.ok && !/already/i.test(String(res.data?.message || ''))) {
      console.error('[adyen-checkout] hall capture refused:', res.status, JSON.stringify(res.data ?? {}).slice(0, 400));
      await finish({ status: back, last_error: String(res.data?.message || `capture refused (${res.status})`).slice(0, 300) });
      return { ok: false, reason: 'adyen' };
    }
    await finish({ status: 'capture_sent', last_error: null });
    return { ok: true, status: 'capture_sent', charged_minor: plan.captureMinor };
  } catch (e) {
    await finish({ status: back, last_error: String((e as Error)?.message || e).slice(0, 300) });
    return { ok: false, reason: 'error' };
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'create_session';
    const venue = await resolveVenue(body.location_id ? String(body.location_id) : undefined);
    const { platformLocationId, cfg, merchantAccount, store } = venue;
    // A named venue the platform DB does not know: nothing that moves money
    // may run against the fallback environment. status still answers (the
    // admin portal probes venues by id) but says the venue is unknown.
    if (!venue.known && action !== 'status') return json({ error: 'location not found' }, 404);
    // No venue named = the ADYEN_ENV fallback set. That is fine for the admin
    // portal's status probe and for nothing else: a money action without a
    // venue would run a live venue's card, hold or capture on the test host
    // (8 Sep 2026).
    if (!String(body.location_id ?? '').trim() && action !== 'status') return json({ error: 'location_id required' }, 400);
    if (!cfg.configured || !merchantAccount || !cfg.clientKey) {
      // Name EVERY missing secret for the venue's region, the client key and
      // the merchant account included (8 Sep 2026: cfg.missing only covers
      // the api key, the prefix and the merchant account secret, so a live
      // venue with no client key was told nothing to set).
      const missing = new Set<string>(cfg.missing);
      if (!cfg.clientKey) missing.add(adyenSecretName(cfg.env, 'clientKey', cfg.region));
      if (!merchantAccount) missing.add(adyenSecretName(cfg.env, 'merchantAccount', cfg.region));
      return json({ error: cfg.live ? adyenNotConfiguredMessage({ ...cfg, missing: [...missing] }) : 'Adyen is not configured on this environment' }, 500);
    }

    // Live connection status for the admin portal and the card form. No
    // secrets in the response: the client key is publishable, the merchant
    // account name is masked.
    //
    // MASKING IS A STATUS-ONLY POLICY, BY DESIGN (8 Sep 2026): Google Pay
    // cannot render without configuration.gatewayMerchantId, and on Adyen
    // that IS the merchant account code, so payment_methods below hands the
    // browser the same value in clear. The mask here is tidiness on an admin
    // screen, not a secret.
    if (action === 'status') {
      // One extra Adyen call, so only when the caller asks (the admin portal
      // does; the checkout never does). This is where "why did Apple Pay not
      // load?" gets an answer an operator can read.
      const wallets = body.wallets === true
        ? await probeWallets(cfg, merchantAccount, await storeReferenceFor(platformLocationId, store, cfg, merchantAccount), store)
        : null;
      return json({
        ok: true,
        configured: true,
        environment: cfg.env,
        region: cfg.region,                  // 'UK' | 'US', the secret set and hosts in use
        dropinEnvironment: cfg.dropinEnvironment,   // 'test' | 'live' | 'live-us' for the Drop-in
        merchantAccount: maskMerchantAccount(merchantAccount),
        clientKey: cfg.clientKey,            // publishable, the card form needs it to render
        online: true,                        // slice 1a shipped, advanced flow + Drop-in
        inPerson: await hasTerminal(platformLocationId),
        ...(wallets ? { wallets } : {}),
        locationId: platformLocationId,
        ...(venue.known ? {} : { warning: 'location not found in platform DB; payments for it will be refused' }),
      });
    }

    // ── wallet_error: ONE log line, nothing else (29 Sep 2026) ────────────────
    // See WALLET ERRORS above. Answers { ok: true } whatever it logged, so the
    // checkout never waits on it or shows anything about it.
    if (action === 'wallet_error') {
      const wallet = String(body.wallet ?? '').trim().toLowerCase();
      const name = String(body.name ?? '').trim();
      if (!WALLET_ERROR_TYPES.includes(wallet) || !/^[A-Z_]{1,40}$/.test(name)) return json({ error: 'wallet and name required' }, 400);
      if (!walletErrorBudget()) return json({ ok: true });
      const host = cleanWalletText(body.host).toLowerCase() || '?';
      const message = cleanWalletText(body.message) || '(no message)';
      const cause = cleanWalletText(body.cause) || '(none)';
      console.warn(`[adyen-checkout] wallet_error ${wallet} ${name} on ${host} for ${platformLocationId} (${cfg.region} ${cfg.env}): ${message} | cause: ${cause}`);
      return json({ ok: true });
    }

    // ── payment_methods: what this venue can actually offer (8 Sep 2026) ──────
    // The card form used to hand Drop-in a HARDCODED card only list, so Apple
    // Pay and Google Pay could never appear however the merchant account was
    // set up. That was the whole reason Apple Pay did not load in checkout.
    //
    //   POST {checkoutBase}/paymentMethods
    //     required: merchantAccount, amount { currency, value }
    //     optional: countryCode, channel, shopperLocale, store,
    //               allowedPaymentMethods, blockedPaymentMethods
    //   https://docs.adyen.com/api-explorer/Checkout/72/post/paymentMethods
    //   https://docs.adyen.com/online-payments/build-your-integration/advanced-flow
    //
    // NOTHING IS CACHED here. Adyen decides what to offer from the amount, the
    // currency and the country, so a cache keyed on the venue would hand a
    // £4.50 coffee the method list of a £450 function booking.
    //
    // The store travels exactly as it does on /payments: on the Balance
    // Platform, card routing hangs off the store, and a paymentMethods lookup
    // without it can answer for a different acquirer than the payment will.
    //
    // A refusal is answered 200 with { ok: false, cardOnly: true } and the
    // publishable config, NOT a 5xx: the checkout must still mount the card
    // form. Losing the wallets is a degraded checkout; losing the card form is
    // a dead one.
    if (action === 'payment_methods') {
      const amountIn = (body.amount && typeof body.amount === 'object') ? body.amount as Record<string, unknown> : null;
      const amount = Math.round(Number(amountIn?.value ?? body.amount_minor));
      if (!Number.isFinite(amount) || amount < 1) return json({ error: 'amount.value must be a positive integer (minor units)' }, 400);
      const currency = String(amountIn?.currency || body.currency || defaultCurrency(cfg)).toUpperCase();
      const countryCode = String(body.countryCode || body.country || defaultCountry(cfg)).toUpperCase();
      // The publishable facts the caller needs whether or not Adyen answers,
      // so a cardOnly fallback still knows which data centre to mount against.
      const publishable = {
        clientKey: cfg.clientKey,
        environment: cfg.env,
        dropinEnvironment: cfg.dropinEnvironment,
        region: cfg.region,
      };

      const request: Record<string, unknown> = {
        merchantAccount,
        amount: { value: amount, currency },
        countryCode,
        channel: 'Web',
      };
      if (body.shopperLocale || body.shopper_locale) request.shopperLocale = String(body.shopperLocale || body.shopper_locale).slice(0, 16);
      // 19 Nov 2026: a signed in member's id (the customer app, the web checkout once signed in),
      // so Adyen lists the cards kept on file for them. Only this lookup echoes them back.
      const shopperRef = String(body.shopper_reference || '').trim().slice(0, 80);
      if (shopperRef) request.shopperReference = shopperRef;
      // The caller names the types it can actually mount (scheme, applepay,
      // googlepay, the legacy paywithgoogle). Without it Adyen answers with
      // every method enabled on the account and Drop-in drops the ones we
      // never imported, with a console warning each. Documented
      // /paymentMethods request field.
      //
      // INTERSECTED WITH THE SERVER'S OWN ALLOWLIST: allowed_types is caller
      // controlled, and a method this checkout never mounts must not have its
      // configuration block handed back on request.
      const allowed = Array.isArray(body.allowed_types)
        ? [...new Set((body.allowed_types as unknown[]).map((t) => String(t || '').trim().toLowerCase()).filter(isCheckoutType))]
        : [];
      request.allowedPaymentMethods = allowed.length ? allowed : CHECKOUT_PAYMENT_TYPES;

      // The store travels as the REFERENCE here, never the Management API id:
      // a 25 character id is error 910 and every wallet is lost with it (Provo,
      // 20 Sep 2026). lookupPaymentMethods drops the store and asks again if
      // Adyen still refuses it, so a wrong reference costs routing, not wallets.
      const res = await lookupPaymentMethods(cfg, request,
        await storeReferenceFor(platformLocationId, store, cfg, merchantAccount), merchantAccount, store);
      const j = res.data ?? {};
      if (!res.ok) {
        console.error('[adyen-checkout] paymentMethods failed:', res.status, JSON.stringify(j).slice(0, 400));
        return json({
          ok: false,
          cardOnly: true,
          error: j.message || `Adyen refused the payment methods lookup (${res.status})`,
          errorCode: j.errorCode || null,
          ...publishable,
        });
      }
      // Each ENTRY is returned as is (the shape Drop-in wants for
      // paymentMethodsResponse is Adyen's own, and re-mapping would silently
      // drop a wallet's `configuration` block, the merchantId and the
      // gatewayMerchantId that Apple Pay and Google Pay cannot render
      // without), but the LIST
      // is filtered to what this checkout mounts and nothing else of Adyen's
      // answer is echoed. In particular storedPaymentMethods is not: no
      // caller sends a shopperReference, so there are none today, and shopper
      // data must not become a passthrough the day one does.
      const methods = Array.isArray(j.paymentMethods)
        ? (j.paymentMethods as Record<string, unknown>[]).filter((pm) => isCheckoutType(pm?.type))
        : [];
      // Apple Pay is on offer: make sure the venue's shop address is
      // registered for it (APPLE PAY REGISTERS ITSELF above). Never awaited.
      if (platformLocationId && offersApplePay(methods)) nudgeApplePayDomains(platformLocationId, cfg.env);
      // The member's own cards (type scheme with an id), only for a lookup that named them.
      const stored = shopperRef && Array.isArray(j.storedPaymentMethods)
        ? (j.storedPaymentMethods as Record<string, unknown>[]).filter((m) => m && m.type === 'scheme' && typeof m.id === 'string')
        : [];
      return json({ paymentMethods: methods, ...(stored.length ? { storedPaymentMethods: stored } : {}), ...publishable, ok: true });
    }

    if (action === 'create_session') {
      const amount = Math.round(Number(body.amount_minor));
      if (!Number.isFinite(amount) || amount < 1) return json({ error: 'amount_minor must be a positive integer (pence)' }, 400);
      const currency = String(body.currency || defaultCurrency(cfg)).toUpperCase();
      const reference = String(body.reference || '').slice(0, 80);
      if (!reference) return json({ error: 'reference required (the order ref)' }, 400);

      const session: Record<string, unknown> = {
        merchantAccount,
        amount: { value: amount, currency },
        reference,
        returnUrl: String(body.return_url || DEFAULT_RETURN_URL),
        countryCode: String(body.country || defaultCountry(cfg)).toUpperCase(),
        channel: 'Web',
      };
      if (body.shopper_email) session.shopperEmail = String(body.shopper_email);
      if (store) session.store = store;
      if (platformLocationId) session.metadata = { location_id: platformLocationId };

      const res = await adyenFetch('POST', checkoutUrl(cfg, '/sessions'), session, { cfg });
      const j = res.data ?? {};
      if (!res.ok) {
        console.error('[adyen-checkout] sessions failed:', res.status, JSON.stringify(j).slice(0, 400));
        return json({ error: j.message || `Adyen refused the session (${res.status})` }, 502);
      }
      return json({
        ok: true,
        id: j.id,
        sessionData: j.sessionData,
        clientKey: cfg.clientKey,
        environment: cfg.env,
        region: cfg.region,
        dropinEnvironment: cfg.dropinEnvironment,
        reference,
        amount: j.amount,
      });
    }

    // ── make_payment: the ADVANCED flow. Drop-in encrypts the card in the
    //    browser and hands us the blob; WE make the payment server-side with
    //    the API key. Adopted 11 Aug after the sessions flow's checkoutshopper
    //    /payments returned an unexplainable 403 (origin+key+role all verified
    //    good; a probe with invalid sessionData got 422, the real payment
    //    403, so the refusal sits deeper in Adyen's hosted stack). Server-side
    //    we see EVERY error in full, and this is the same path the terminal
    //    work needs anyway. ───────────────────────────────────────────────────
    if (action === 'make_payment') {
      const amount = Math.round(Number(body.amount_minor));
      if (!Number.isFinite(amount) || amount < 1) return json({ error: 'amount_minor must be a positive integer (pence)' }, 400);
      const reference = String(body.reference || '').slice(0, 80);
      if (!reference) return json({ error: 'reference required' }, 400);
      if (!body.payment_method || typeof body.payment_method !== 'object') {
        return json({ error: 'payment_method (the encrypted card or wallet token from the form) required' }, 400);
      }
      // 8 Sep 2026 WALLETS: paymentMethod arrives verbatim from Drop-in, so a
      // wallet ({ type: 'applepay', applePayToken } or { type: 'googlepay',
      // googlePayToken, googlePayCardNetwork }) needs nothing translated here.
      // Everything else (origin, returnUrl, browserInfo when the component
      // sends one, shopperInteraction Ecommerce, the store, the metadata) is
      // identical for a card and a wallet. Apple Pay's state.data carries no
      // browserInfo at all, which is expected and fine: the
      // `if (body.browser_info)` guard below already omits it.
      //
      // NATIVE 3DS2 IS SKIPPED FOR APPLE PAY ALONE, not for every wallet.
      // The premise (the device already authenticated the shopper and the
      // token carries the scheme cryptogram) holds for Apple Pay and for a
      // Google Pay CRYPTOGRAM_3DS (DPAN) token. It does NOT hold for a Google
      // Pay PAN_ONLY (FPAN) token: adyen-web's GooglePay defaults to
      // allowedAuthMethods ['PAN_ONLY','CRYPTOGRAM_3DS'] and we do not narrow
      // it, so an FPAN token can arrive with no cryptogram, is processed as
      // raw card data and is expected to go through 3D Secure. Without the
      // flag Adyen answers RedirectShopper on a challenge, and the storefront
      // cannot complete a redirect (see below), an unexplained dead end for
      // a shopper paying with a Google-account card. GooglePay.formatData()
      // does send browserInfo, so the flag is the only missing half.
      // KEEP IN SYNC with NO_NATIVE_3DS_TYPES in src/lib/payments/adyenWallets.js.
      const pmType = String((body.payment_method as Record<string, unknown>).type || '').toLowerCase();
      const skipNativeThreeDS = NO_NATIVE_3DS_TYPES.includes(pmType);
      const payment: Record<string, unknown> = {
        merchantAccount,
        amount: { value: amount, currency: String(body.currency || defaultCurrency(cfg)).toUpperCase() },
        reference,
        paymentMethod: body.payment_method,
        channel: 'Web',
        origin: String(body.origin || ''),
        returnUrl: String(body.return_url || DEFAULT_RETURN_URL),
        shopperInteraction: 'Ecommerce',
        // Native 3DS2 (the challenge runs inside the Drop-in, completed by
        // onAdditionalDetails -> payment_details). Without this Adyen may
        // answer RedirectShopper, and nothing on the storefront handles the
        // redirect return, so the order would be lost (8 Sep 2026).
        // Everything but Apple Pay: see the wallet note above.
        ...(skipNativeThreeDS ? {} : { authenticationData: { threeDSRequestData: { nativeThreeDS: 'preferred' } } }),
        // Echoed back on the webhook as additionalData['metadata.location_id']
        // (with "Include Metadata" on in the Customer Area) so an online
        // payment resolves its venue directly, not by merchant account name,
        // which stops working at the second venue on the same account.
        ...(platformLocationId ? { metadata: { location_id: platformLocationId, ops_location_id: String(body.location_id || '') } } : {}),
      };
      // v5.8.17 QR OPEN TAB: a pre-authorisation that is captured LATER for the
      // real bill (or cancelled). Both additional-data keys are the ones our
      // terminal path already sends in SaleToAcquirerData, so they are proven
      // on this account. No captureDelayHours: the earlier attempt used a 7-day
      // delay, which would have auto-charged an abandoned tab in full. A tab
      // nobody closes now simply expires on Adyen (28 days, sooner per scheme).
      if (body.capture_method === 'manual') {
        payment.additionalData = { ...(payment.additionalData as object || {}), authorisationType: 'PreAuth', manualCapture: 'true' };
      }
      // 19 Nov 2026: the member's id goes on every payment of theirs (a card on file is only
      // found under it); the card is KEPT only when asked (store_card), and a payment WITH a card
      // on file (Drop-in sends storedPaymentMethodId, the shopper typed the CVC) is CardOnFile.
      const shopperRef = String(body.shopper_reference || '').trim().slice(0, 80);
      if (shopperRef) payment.shopperReference = shopperRef;
      if (body.store_card && shopperRef) {
        payment.storePaymentMethod = true;
        payment.recurringProcessingModel = 'UnscheduledCardOnFile';
      }
      const pmIn = body.payment_method as Record<string, unknown> | null;
      if (shopperRef && pmIn && typeof pmIn === 'object' && typeof pmIn.storedPaymentMethodId === 'string' && !body.store_card) {
        payment.recurringProcessingModel = 'CardOnFile';
      }
      if (body.browser_info) payment.browserInfo = body.browser_info;
      if (body.shopper_email) payment.shopperEmail = String(body.shopper_email);
      if (store) payment.store = store;

      // Food halls part 3: a gift card bought at a hall site is paid into the hall's GIFT account
      // (no payout), so the money waits there until it is spent at a counter; the hall's online
      // card fee to ServOS as today. Not a hall, or no gift account yet: the store's own split.
      if (reference.startsWith('gift:') && !body.capture_method) {
        try {
          const gift = await hallGiftAccountFor(platformLocationId);
          if (gift) {
            const giftBa = gift.ba;
            const { row: hallRow } = await adyenAccountForLocation<Record<string, unknown>>(platformAdmin, platformLocationId, ['rate_card', 'markup_percent', 'markup_fixed_pence']);
            const tiers = resolveAdyenRateCard((hallRow ?? {}) as any, (await hallPlatformSettings()) as any) as Record<string, any>;
            const fee = hallCommission(amount, tiers.card_not_present);
            const tag = reference.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 50);
            // Written first: only a sale on record is split into the gift account (else the
            // nightly moves would not know the money is there).
            const { error: saleErr } = await opsAdmin.from('food_hall_gift_sales').upsert({
              purchase_id: reference.slice(5), org_id: gift.org, hall_location_id: gift.hall, gift_balance_account_id: giftBa,
              charged_minor: amount, fee_minor: fee, net_minor: amount - fee,
            }, { onConflict: 'purchase_id' });
            if (saleErr) throw new Error(saleErr.message);
            payment.splits = [
              { type: 'BalanceAccount', account: giftBa, amount: { value: amount - fee }, reference: `${tag}-gift`, description: 'Food hall gift card' },
              ...(fee > 0 ? [{ type: 'Commission', amount: { value: fee }, reference: `${tag}-fee` }] : []),
            ];
          }
        } catch (e) { console.error('[adyen-checkout] hall gift split skipped:', (e as Error)?.message); }
      }

      // Idempotency-Key from the form's per submit attempt_id (see paymentKeyFor).
      const idempotencyKey = await paymentKeyFor(body, platformLocationId, reference);
      const res = await adyenFetch('POST', checkoutUrl(cfg, '/payments'), payment, { cfg, idempotencyKey });
      const j = res.data ?? {};
      if (!res.ok) {
        console.error('[adyen-checkout] payments failed:', res.status, JSON.stringify(j).slice(0, 500));
        return json({ error: j.message || `Adyen refused the payment (${res.status})`, errorCode: j.errorCode || null }, 502);
      }
      // resultCode: Authorised | Refused | RedirectShopper | IdentifyShopper | …
      // `action` present = 3DS or redirect step the client must run.
      return json({
        ok: true,
        resultCode: j.resultCode || null,
        pspReference: j.pspReference || null,
        refusalReason: j.refusalReason || null,
        action: j.action || null,
        merchantReference: reference,
      });
    }

    // ── payment_details: completes a 3DS/redirect flow started above ──────────
    if (action === 'payment_details') {
      if (!body.details) return json({ error: 'details required' }, 400);
      const res = await adyenFetch('POST', checkoutUrl(cfg, '/payments/details'), { details: body.details }, { cfg });
      const j = res.data ?? {};
      if (!res.ok) return json({ error: j.message || `Adyen refused (${res.status})` }, 502);
      return json({ ok: true, resultCode: j.resultCode || null, pspReference: j.pspReference || null, refusalReason: j.refusalReason || null, action: j.action || null });
    }

    // ── v5.8.17 QR open tab close: customer-callable, like ryft-tab ───────────
    // The psp reference is the secret (only the tab holder's phone and the
    // venue know it), exactly as the Ryft session id is on ryft-tab. Capture can
    // only move money TO the venue, never out.
    //   tab_capture { psp_reference, amount_minor, hold_minor?, currency?, reference? }
    //     -> { ok, captured, captured_amount, shortfall, currency }
    //   tab_cancel  { psp_reference, reference? } -> { ok }
    // Food halls part 2: { action: 'hall_settle', location_id: <hall>, psp_reference, hall_ref }
    if (action === 'hall_settle') {
      return json(await settleHallPayment(venue, String(body.psp_reference || '').trim(), String(body.hall_ref || '').trim()));
    }

    // Food halls part 2: let a held hall card go when NO order can be placed on it any more
    // (the proof step failed, or the customer's phone gave up before the orders went in).
    // The hall proof is marked used FIRST, in one update, so place_food_hall_order can never
    // place orders on a card that is being released; if the orders already went in, the
    // payment is settled instead (captured for them), never released.
    //   hall_release { location_id: <hall>, psp_reference, hall_ref } -> { ok, status }
    if (action === 'hall_release') {
      const hallRef = String(body.hall_ref || '').trim();
      const giftKey = String(body.gift_key || '').trim();
      try { if (!(await isHallSite(platformLocationId))) return json({ ok: false, reason: 'not_a_hall' }, 403); }
      catch { return json({ ok: false, reason: 'db' }, 503); }
      const { data: locRow } = await platformAdmin.from('locations').select('ops_location_id').eq('id', platformLocationId).maybeSingle();
      const hallOpsId = String(locRow?.ops_location_id || platformLocationId);
      // Part 3: paid by gift card alone, the hall row is keyed 'gift:<hall ops id>:<hall ref>'.
      const psp = String(body.psp_reference || '').trim() || (giftKey ? `gift:${hallOpsId}:${hallRef}` : '');
      if (!psp || !hallRef) return json({ ok: false, reason: 'bad_request' }, 400);
      const { data: hallRow } = await opsAdmin.from('food_hall_payments').select('id').eq('psp_reference', psp).eq('hall_ref', hallRef).maybeSingle();
      if (hallRow) return json(await settleHallPayment(venue, psp, hallRef));
      // No order went in: the gift card spend goes back on the card first.
      if (giftKey) {
        const g = await releaseHallGift(opsAdmin, platformAdmin, hallOpsId, hallRef, giftKey, [hallOpsId, String(platformLocationId)]);
        if (!g.ok) return json({ ok: false, reason: g.reason || 'gift' });
      }
      if (psp.startsWith('gift:')) return json({ ok: true, status: 'released' });
      const { data: open, error: oErr } = await opsAdmin.from('payment_proofs')
        .update({ used_by_ref: `released:${hallRef}`.slice(0, 120), used_at: new Date().toISOString() })
        .eq('processor', 'adyen').eq('payment_ref', psp).eq('kind', 'preauth').is('used_by_ref', null).select('id');
      if (oErr) return json({ ok: false, reason: 'db' });
      if (!open?.length) {
        const { data: anyProof } = await opsAdmin.from('payment_proofs').select('used_by_ref')
          .eq('processor', 'adyen').eq('payment_ref', psp).eq('kind', 'preauth').maybeSingle();
        // Used by an order (its row is being written): settle later, never release.
        if (anyProof && !String(anyProof.used_by_ref || '').startsWith('released:')) return json({ ok: false, reason: 'in_use' });
      }
      const res = await adyenFetch('POST', checkoutUrl(cfg, `/payments/${encodeURIComponent(psp)}/cancels`),
        { merchantAccount, reference: `hall-release:${hallRef}`.slice(0, 80) },
        { cfg, idempotencyKey: `hallrel:${psp}`.slice(0, 64) });
      return json(res.ok ? { ok: true, status: 'released' } : { ok: false, reason: 'adyen' });
    }

    if (action === 'tab_capture' || action === 'tab_cancel') {
      // A food hall payment is captured or released ONLY by hall_settle / hall_release, from
      // the database's numbers: never by a caller who knows its reference.
      {
        try { if (await isHallSite(platformLocationId)) return json({ ok: false, error: 'not allowed' }, 403); }
        catch { return json({ ok: false, error: 'Please try again.' }, 503); }
        const pspIn = String(body.psp_reference || '').trim();
        if (pspIn) {
          const { data: hallRow, error: hallErr } = await opsAdmin.from('food_hall_payments').select('id').eq('psp_reference', pspIn).maybeSingle();
          if (hallRow || (hallErr && !/food_hall_payments/.test(hallErr.message || ''))) return json({ ok: false, error: 'not allowed' }, 403);
          const { data: hallProof } = await opsAdmin.from('payment_proofs').select('id')
            .eq('processor', 'adyen').eq('payment_ref', pspIn).eq('kind', 'preauth').like('used_by_ref', '%FH-%').limit(1);
          if (hallProof?.length) return json({ ok: false, error: 'not allowed' }, 403);
        }
      }
      const psp = String(body.psp_reference || '').trim();
      if (!psp) return json({ error: 'psp_reference required' }, 400);
      const currency = String(body.currency || defaultCurrency(cfg)).toUpperCase();
      if (action === 'tab_cancel') {
        const res = await adyenFetch('POST', checkoutUrl(cfg, `/payments/${encodeURIComponent(psp)}/cancels`),
          { merchantAccount, reference: String(body.reference || `tab-cancel:${psp}`).slice(0, 80) },
          { cfg, idempotencyKey: `tabcan:${psp}`.slice(0, 64) });
        const j = res.data ?? {};
        if (!res.ok) return json({ ok: false, error: j.message || `Adyen refused the cancel (${res.status})` }, 200);
        return json({ ok: true, status: j.status || 'received' });
      }
      const wanted = Math.round(Number(body.amount_minor));
      if (!Number.isFinite(wanted) || wanted < 1) return json({ error: 'amount_minor must be a positive integer' }, 400);
      const hold = Number.isFinite(Number(body.hold_minor)) && Number(body.hold_minor) > 0 ? Math.round(Number(body.hold_minor)) : null;
      const tryCapture = async (value: number, salt: string) => {
        const res = await adyenFetch('POST', checkoutUrl(cfg, `/payments/${encodeURIComponent(psp)}/captures`),
          { merchantAccount, amount: { value, currency }, reference: String(body.reference || `tab-capture:${psp}`).slice(0, 80) },
          // Salted with the caller's reference tail: a capture Adyen refused
          // at this amount must not replay the refusal on the retry.
          { cfg, idempotencyKey: `tabcap:${psp}:${value}:${salt}:${String(body.reference || '').slice(-8)}`.slice(0, 64) });
        return { ok: res.ok, j: res.data ?? {}, status: res.status };
      };
      // Bill above the hold: try the real bill first (some schemes allow an
      // overcapture), then fall back to the hold and report the shortfall so
      // staff collect it, the same contract the Stripe path returns.
      let r = await tryCapture(wanted, 'a');
      let captured = wanted;
      if (!r.ok && hold && wanted > hold) { r = await tryCapture(hold, 'b'); captured = hold; }
      if (!r.ok) return json({ ok: false, captured: false, error: r.j?.message || `Adyen refused the capture (${r.status})` }, 200);
      return json({ ok: true, captured: true, captured_amount: captured, shortfall: Math.max(0, wanted - captured), currency: currency.toLowerCase(), amount: captured, modification_psp: r.j?.pspReference || null });
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    console.error('[adyen-checkout]', e);
    return json({ error: (e as Error).message || 'server error' }, 500);
  }
});
