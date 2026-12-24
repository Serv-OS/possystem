// supabase/functions/_shared/loyalty-session.ts
//
// The loyalty member's session token, minted by loyalty-otp after a correct one time code and
// sent back by the portal, online checkout and loyalty-redeem.
//
// Format: base64("<customerId>:<companyId>:<issuedAtMs>:<provenPhone>") + "." + hex HMAC-SHA256
// of the raw payload. The fourth field (18 Sep 2026) is the phone number the member proved with
// the code. Gift cards are matched on THAT phone and nothing else (see giftCardMatch.ts), so it
// has to travel with the session rather than be re-read from a profile the member can edit.
// Tokens minted before this change have three fields; they still verify (phone comes back null)
// and simply expire within 24 hours.
//
// PURE apart from Web Crypto (global in Deno and in Node), so node tests import it directly. The
// secret is passed in: callers read OTP_HMAC_SECRET themselves.

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const enc = new TextEncoder();

async function hmacKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function createSessionToken(
  customerId: string,
  companyId: string,
  phone: string | null,
  secret: string,
  now: number = Date.now(),
): Promise<string> {
  const safePhone = typeof phone === 'string' && /^\+?\d{6,16}$/.test(phone) ? phone : '';
  const payload = `${customerId}:${companyId}:${now}:${safePhone}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(payload));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return btoa(payload) + '.' + hex;
}

export async function verifySessionToken(
  token: unknown,
  secret: string,
  now: number = Date.now(),
): Promise<{ customerId: string; companyId: string; phone: string | null } | null> {
  const t = await inspectSessionToken(token, secret, now);
  if (!t || t.expired) return null;
  return { customerId: t.customerId, companyId: t.companyId, phone: t.phone };
}

/**
 * Like verifySessionToken, but a correctly SIGNED token that is past its 24 hours still comes
 * back, flagged expired, with the time it was issued. Only one caller may use an expired token:
 * the replay of a redemption parked while the token was live (loyalty-redeem, via
 * memberTokenCoversCheck below). Everything else must treat expired as absent.
 * A bad signature, a malformed token or a token from the future returns null.
 */
export async function inspectSessionToken(
  token: unknown,
  secret: string,
  now: number = Date.now(),
): Promise<{ customerId: string; companyId: string; phone: string | null; issuedAt: number; expired: boolean } | null> {
  try {
    if (typeof token !== 'string') return null;
    const [payloadB64, sig] = token.split('.');
    if (!payloadB64 || !sig || !/^[0-9a-f]+$/i.test(sig) || sig.length % 2) return null;
    const payload = atob(payloadB64);
    const [customerId, companyId, timestampStr, phone] = payload.split(':');
    if (!customerId || !companyId || !timestampStr) return null;
    const issuedAt = Number(timestampStr);
    const age = now - issuedAt;
    if (!Number.isFinite(age) || age < -CLOCK_SKEW_MS) return null;
    const sigBytes = new Uint8Array(sig.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), sigBytes, enc.encode(payload));
    if (!valid) return null;
    return { customerId, companyId, phone: phone || null, issuedAt, expired: age > SESSION_TTL_MS };
  } catch {
    return null;
  }
}

/** Server clocks and the order's own timestamp may differ a little. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Did the member's session cover this order? True when the order was closed while the token was
 * live: at or after it was issued and within its 24 hours. A redemption parked by a failed call
 * (commitRedemptions.js) replays with the SAME token, possibly days later; this is what lets that
 * replay through for the order it belongs to, and for no other (the order is looked up server
 * side by closed_check_id, so the time cannot be supplied by the caller).
 */
export function memberTokenCoversCheck(issuedAt: unknown, checkClosedAtMs: unknown): boolean {
  const i = Number(issuedAt);
  const c = Number(checkClosedAtMs);
  if (!Number.isFinite(i) || !Number.isFinite(c) || i <= 0 || c <= 0) return false;
  return c >= i - CLOCK_SKEW_MS && c <= i + SESSION_TTL_MS + CLOCK_SKEW_MS;
}

// ── App handoff codes (19 Nov 2026) ──────────────────────────────────────
// The customer app hands a signed in member to the venue's web ordering page without a second
// sign in. The app asks the gateway for a CODE (handoff_start), opens the page with it in the
// URL fragment (#app=<code>, never sent to a server), and the page swaps it for a fresh member
// token (handoff_claim). A code is the member's ids signed with the same secret as the session
// tokens, marked as a handoff so it can never be used AS a session token (and a session token can
// never be claimed as a code), and it lives two minutes.
const HANDOFF_MAX_AGE_MS = 2 * 60 * 1000;

export async function createHandoffCode(
  customerId: string,
  companyId: string,
  secret: string,
  now: number = Date.now(),
): Promise<string> {
  const payload = `handoff:${customerId}:${companyId}:${now}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(payload));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return btoa(payload) + '.' + hex;
}

export async function verifyHandoffCode(
  code: unknown,
  secret: string,
  now: number = Date.now(),
): Promise<{ customerId: string; companyId: string } | null> {
  try {
    if (typeof code !== 'string' || code.length > 400) return null;
    const [payloadB64, sig] = code.split('.');
    if (!payloadB64 || !sig || !/^[0-9a-f]+$/i.test(sig) || sig.length % 2) return null;
    const payload = atob(payloadB64);
    const [kind, customerId, companyId, timestampStr] = payload.split(':');
    if (kind !== 'handoff' || !customerId || !companyId || !timestampStr) return null;
    const issuedAt = Number(timestampStr);
    const age = now - issuedAt;
    if (!Number.isFinite(age) || age < -CLOCK_SKEW_MS || age > HANDOFF_MAX_AGE_MS) return null;
    const expected = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(payload));
    const expectedHex = Array.from(new Uint8Array(expected)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (expectedHex.length !== sig.length) return null;
    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) diff |= expectedHex.charCodeAt(i) ^ sig.toLowerCase().charCodeAt(i);
    if (diff !== 0) return null;
    return { customerId, companyId };
  } catch {
    return null;
  }
}

// ── Wallet pass links (24 Dec 2026) ──────────────────────────────────────
// "Add to Apple Wallet" must OPEN a link: Safari (and the app, through Safari) shows Apple's
// Add pass sheet only for a page load that answers with a .pkpass, never for a file built in the
// page. So wallet-pass turns the member token into a short lived LINK CODE (apple_link) and
// answers a GET with that code with the pass. The code is marked 'wallet', so it can never be used
// as a session token or a handoff code, and neither of those can be used as one.
const WALLET_CODE_MAX_AGE_MS = 10 * 60 * 1000;

export async function createWalletCode(
  customerId: string,
  companyId: string,
  secret: string,
  now: number = Date.now(),
): Promise<string> {
  const payload = `wallet:${customerId}:${companyId}:${now}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(payload));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
  // URL safe: the code travels in a query string.
  return btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + hex;
}

export async function verifyWalletCode(
  code: unknown,
  secret: string,
  now: number = Date.now(),
): Promise<{ customerId: string; companyId: string } | null> {
  try {
    if (typeof code !== 'string' || code.length > 400) return null;
    const [b64, sig] = code.split('.');
    if (!b64 || !sig || !/^[0-9a-f]+$/i.test(sig) || sig.length % 2) return null;
    let std = b64.replace(/-/g, '+').replace(/_/g, '/');
    while (std.length % 4) std += '=';
    const payload = atob(std);
    const [kind, customerId, companyId, timestampStr] = payload.split(':');
    if (kind !== 'wallet' || !customerId || !companyId || !timestampStr) return null;
    const age = now - Number(timestampStr);
    if (!Number.isFinite(age) || age < -CLOCK_SKEW_MS || age > WALLET_CODE_MAX_AGE_MS) return null;
    const sigBytes = new Uint8Array(sig.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), sigBytes, enc.encode(payload));
    return valid ? { customerId, companyId } : null;
  } catch {
    return null;
  }
}
