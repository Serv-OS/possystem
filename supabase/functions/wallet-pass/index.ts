// wallet-pass: the customer's loyalty card in Apple Wallet (and Google Wallet).
//
// Rebuilt 24 Dec 2026 (5.12.346). Peter: "can we make it so the coffee boy app qr code can be
// saved to apple wallet". The first version (5.5.233) never worked: no pass certificate was set,
// its token check did not match the member token (it signed the base64, loyalty-otp signs the raw
// payload), and it read a table that does not exist (loyalty_members; the real one is
// customer_loyalty), so every pass would have had no member code.
//
// POST { action: 'check' }                       -> { apple, google } (no sign in)
// POST { action: 'apple_link', token }           -> { url }  a 10 minute link to the pass
// GET  ?pass=<link code>                         -> the .pkpass (Safari shows Apple's Add pass sheet)
// POST { action: 'apple', token }                -> the .pkpass bytes (kept for older callers)
// POST { action: 'google', token }               -> { url } Google save link
//
// `token` is the loyalty member token (loyalty-otp / customer-app). The pass is for the token's
// company: its app brand (tenant_app_config: name, colours, logo, icon) or, with no app, the
// company name. What goes on the pass: supabase/functions/_shared/walletPass.js. Signing:
// _shared/walletPassPack.js.
//
// Secrets (Apple): APPLE_PASS_TYPE_ID, APPLE_TEAM_ID, APPLE_PASS_CERT_P12_BASE64,
// APPLE_PASS_CERT_PASSWORD, APPLE_WWDR_CERT_PEM (PEM text or base64 of the DER file).
// Secrets (Google): GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON.
// Common: OTP_HMAC_SECRET (as loyalty-otp), PLATFORM_SUPABASE_URL, PLATFORM_SUPABASE_SERVICE_ROLE_KEY.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import forge from 'https://esm.sh/node-forge@1.3.1';
import * as fflate from 'https://esm.sh/fflate@0.8.2';
import { Image } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';
import { verifySessionToken, createWalletCode, verifyWalletCode } from '../_shared/loyalty-session.ts';
import { buildApplePassJson, passColours, passFileName, passBarcodeMessage } from '../_shared/walletPass.js';
import { passImages, packApplePass } from '../_shared/walletPassPack.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PLATFORM_URL = Deno.env.get('PLATFORM_SUPABASE_URL') ?? '';
const PLATFORM_KEY = Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '';
const OTP_SECRET = Deno.env.get('OTP_HMAC_SECRET') ?? SERVICE_ROLE;

const APPLE_PASS_TYPE = Deno.env.get('APPLE_PASS_TYPE_ID') ?? '';
const APPLE_TEAM = Deno.env.get('APPLE_TEAM_ID') ?? '';
const APPLE_P12_B64 = (Deno.env.get('APPLE_PASS_CERT_P12_BASE64') ?? '').replace(/\s+/g, '');
const APPLE_P12_PASS = Deno.env.get('APPLE_PASS_CERT_PASSWORD') ?? '';
const APPLE_WWDR = Deno.env.get('APPLE_WWDR_CERT_PEM') ?? '';

const GOOGLE_ISSUER = Deno.env.get('GOOGLE_WALLET_ISSUER_ID') ?? '';
const GOOGLE_SA_JSON = Deno.env.get('GOOGLE_WALLET_SERVICE_ACCOUNT_JSON') ?? '';

const appleReady = !!(APPLE_PASS_TYPE && APPLE_TEAM && APPLE_P12_B64 && APPLE_WWDR && PLATFORM_URL && PLATFORM_KEY);
const googleReady = !!(GOOGLE_ISSUER && GOOGLE_SA_JSON && PLATFORM_URL && PLATFORM_KEY);

const opsDb = createClient(SUPABASE_URL, SERVICE_ROLE);
const platformDb = PLATFORM_URL && PLATFORM_KEY ? createClient(PLATFORM_URL, PLATFORM_KEY) : null;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// A plain page for a link opened in Safari that cannot give a pass (expired, not set up).
const page = (title: string, text: string, s = 200) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${title}</title></head><body style="font-family:-apple-system,system-ui,sans-serif;padding:40px 24px;` +
      `max-width:420px;margin:auto;color:#14110F"><h1 style="font-size:22px">${title}</h1>` +
      `<p style="font-size:17px;line-height:1.5">${text}</p></body></html>`,
    { status: s, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );

// ── What goes on the pass ────────────────────────────────────────────
async function fetchBytes(url: unknown): Promise<Uint8Array | null> {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const b = new Uint8Array(await r.arrayBuffer());
    return b.length > 0 && b.length < 8 * 1024 * 1024 ? b : null;
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The company's app brand. tenant_app_config is keyed by the Ops org; the token carries the
// Platform company id. Today they are the same id, so that is tried first; otherwise the org is
// found the way loyalty-otp's loginOrg does (a Platform venue of the company -> its Ops venue ->
// that venue's org). No brand row: the pass uses the company name and default colours.
async function brandFor(companyId: string): Promise<any | null> {
  const byOrg = async (orgId: string) => {
    const { data } = await opsDb.from('tenant_app_config').select('payload')
      .eq('org_id', orgId).order('updated_at', { ascending: false }).limit(1);
    return data?.[0]?.payload || null;
  };
  const direct = await byOrg(companyId);
  if (direct) return direct;
  const { data: platLoc } = await platformDb!.from('locations').select('ops_location_id')
    .eq('company_id', companyId).not('ops_location_id', 'is', null).limit(1).maybeSingle();
  if (!platLoc?.ops_location_id) return null;
  const { data: opsLoc } = await opsDb.from('locations').select('org_id')
    .eq('id', platLoc.ops_location_id).maybeSingle();
  return opsLoc?.org_id && opsLoc.org_id !== companyId ? byOrg(opsLoc.org_id) : null;
}

async function passData(customerId: string, companyId: string) {
  if (!UUID.test(customerId) || !UUID.test(companyId)) {
    throw Object.assign(new Error('Customer not found'), { status: 404 });
  }
  const [{ data: customer }, theme, membershipRes, configRes, companyRes] = await Promise.all([
    opsDb.from('customers').select('id, name, deleted_at').eq('id', customerId).maybeSingle(),
    brandFor(companyId).catch(() => null),
    platformDb!.from('customer_loyalty').select('member_code')
      .eq('customer_id', customerId).eq('company_id', companyId).maybeSingle(),
    platformDb!.from('loyalty_config').select('enabled, points_enabled, stamps_enabled')
      .eq('company_id', companyId).maybeSingle(),
    platformDb!.from('companies').select('name').eq('id', companyId).maybeSingle(),
  ]);
  // A deleted account (customer-app delete_account) gets no card.
  if (!customer || customer.deleted_at) throw Object.assign(new Error('Customer not found'), { status: 404 });

  const name = String(theme?.displayName || companyRes.data?.name || '').trim() || 'Loyalty card';
  const cfg = configRes.data;
  const flags = cfg?.enabled
    ? { points_enabled: cfg.points_enabled !== false, stamps_enabled: cfg.stamps_enabled !== false }
    : { points_enabled: false, stamps_enabled: false };
  return { customer, theme, name, flags, memberCode: membershipRes.data?.member_code || null };
}

async function buildPkpass(customerId: string, companyId: string) {
  const d = await passData(customerId, companyId);
  // The pass background is the accent, so the logo is the one drawn on the accent (logo.dark).
  const [iconBytes, logoBytes] = await Promise.all([
    fetchBytes(d.theme?.icon),
    fetchBytes(d.theme?.logo?.dark || d.theme?.logo?.light),
  ]);
  const images = await passImages({ iconBytes, logoBytes, background: passColours(d.theme).background, Image });
  const passJson = buildApplePassJson({
    brand: { name: d.name, theme: d.theme, hasLogo: !!images['logo.png'] },
    customer: d.customer,
    memberCode: d.memberCode,
    flags: d.flags,
    ids: { passTypeId: APPLE_PASS_TYPE, teamId: APPLE_TEAM, companyId },
  });
  const bytes = await packApplePass({
    passJson, images, p12B64: APPLE_P12_B64, p12Password: APPLE_P12_PASS, wwdr: APPLE_WWDR, forge, fflate,
  });
  return { bytes, fileName: passFileName(d.name) };
}

const pkpassResponse = (p: { bytes: Uint8Array; fileName: string }) =>
  new Response(new Blob([p.bytes as Uint8Array<ArrayBuffer>]), {
    headers: {
      ...cors,
      'Content-Type': 'application/vnd.apple.pkpass',
      'Content-Disposition': `attachment; filename="${p.fileName}"`,
      'Cache-Control': 'no-store',
    },
  });

// ── Google Wallet: save link ─────────────────────────────────────────
function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function pemToBuffer(pem: string): ArrayBuffer {
  const bin = atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
}
async function googleSaveUrl(customerId: string, companyId: string): Promise<string> {
  const d = await passData(customerId, companyId);
  const sa = JSON.parse(GOOGLE_SA_JSON);
  const bg = passColours(d.theme).background;
  const hex = '#' + bg.map((v: number) => v.toString(16).padStart(2, '0')).join('');
  const classId = `${GOOGLE_ISSUER}.company_${companyId.replace(/-/g, '_')}`;
  const payload = {
    iss: sa.client_email,
    aud: 'google',
    typ: 'savetowallet',
    iat: Math.floor(Date.now() / 1000),
    payload: {
      loyaltyClasses: [{
        id: classId, issuerName: d.name, programName: `${d.name} loyalty`,
        reviewStatus: 'UNDER_REVIEW', hexBackgroundColor: hex,
      }],
      loyaltyObjects: [{
        id: `${GOOGLE_ISSUER}.loyalty_${companyId.replace(/-/g, '_')}_${customerId.replace(/-/g, '_')}`,
        classId, state: 'ACTIVE',
        accountId: d.memberCode || customerId.slice(0, 8),
        accountName: d.customer.name || 'Loyalty member',
        barcode: { type: 'QR_CODE', value: passBarcodeMessage(d.memberCode, customerId) },
      }],
    },
  };
  const input = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    'pkcs8', pemToBuffer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  return `https://pay.google.com/gp/v/save/${input}.${b64url(new Uint8Array(sig))}`;
}

// ── Handler ──────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  // The link the app and the web pages open: answers with the pass itself.
  if (req.method === 'GET') {
    const code = new URL(req.url).searchParams.get('pass');
    if (!code) return page('Loyalty card', 'This link has no card in it.', 400);
    if (!appleReady) return page('Not ready yet', 'Apple Wallet cards are not switched on yet.', 501);
    const who = await verifyWalletCode(code, OTP_SECRET);
    if (!who) {
      return page('This link has run out', 'Go back to the app or the loyalty page and tap Add to Apple Wallet again.', 410);
    }
    try {
      return pkpassResponse(await buildPkpass(who.customerId, who.companyId));
    } catch (e: any) {
      console.error('[wallet-pass] GET failed:', e?.message || e);
      return page('Something went wrong', 'We could not make your card just now. Please try again in a minute.', 500);
    }
  }

  if (req.method !== 'POST') return json({ error: 'GET or POST only' }, 405);

  let body: { action?: string; token?: string };
  try { body = await req.json(); } catch { return json({ error: 'invalid JSON' }, 400); }
  const action = body.action;

  if (action === 'check') return json({ apple: appleReady, google: googleReady });

  if (action !== 'apple' && action !== 'apple_link' && action !== 'google') {
    return json({ error: 'action must be check, apple_link, apple or google' }, 400);
  }
  if ((action === 'apple' || action === 'apple_link') && !appleReady) return json({ error: 'Apple Wallet not configured' }, 501);
  if (action === 'google' && !googleReady) return json({ error: 'Google Wallet not configured' }, 501);

  const auth = await verifySessionToken(body.token, OTP_SECRET);
  if (!auth) return json({ error: 'Please sign in again' }, 401);

  try {
    if (action === 'apple_link') {
      const code = await createWalletCode(auth.customerId, auth.companyId, OTP_SECRET);
      const url = `${SUPABASE_URL}/functions/v1/wallet-pass?pass=${encodeURIComponent(code)}`;
      return json({ url });
    }
    if (action === 'apple') return pkpassResponse(await buildPkpass(auth.customerId, auth.companyId));
    return json({ url: await googleSaveUrl(auth.customerId, auth.companyId) });
  } catch (e: any) {
    console.error('[wallet-pass] failed:', e?.message || e);
    return json({ error: e?.status === 404 ? 'Please sign in again' : 'Could not make the card' }, e?.status || 500);
  }
});
