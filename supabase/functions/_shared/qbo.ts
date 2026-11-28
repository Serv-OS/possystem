// supabase/functions/_shared/qbo.ts
//
// QuickBooks Online (Intuit) OAuth 2.0 and Accounting API calls, slice 1 (5.12.131).
// Bundled into qbo-connect and qbo-config. Pure rules are in qboPlan.js, token sealing in
// qboCrypto.js.
//
// ONE token set per QuickBooks company (qbo_connections row), shared by every site that posts
// to it. The access token lasts an hour; the refresh token 100 days rolling and its value may
// change on a refresh, so the newest one is saved every time, under a compare and set on the
// stored (sealed) refresh token: exactly one refresh lands, a loser re-reads the winner's set.
// Source: Intuit OAuth 2.0 page, steps 12, 15, 16 and 17 (read 28 Nov 2026).

import { QBO_TOKEN_URL, QBO_REVOKE_URL, QBO_MINOR_VERSION, apiBase, tokenTimes, accessFresh, faultWords, keysFor } from './qboPlan.js';
import { tokenKey, sealToken, openToken } from './qboCrypto.js';

export const qboKeys = () => keysFor((n: string) => Deno.env.get(n) ?? '');
let keyPromise: Promise<CryptoKey | null> | null = null;
export const qboTokenKey = () => (keyPromise ||= tokenKey(Deno.env.get('QBO_TOKEN_KEY') ?? '') as Promise<CryptoKey | null>);

const basic = (id: string, secret: string) => 'Basic ' + btoa(`${id}:${secret}`);

export class QboError extends Error {
  code: string | null; status: number; tid: string | null; reconnect: boolean;
  constructor(message: string, opts: { code?: string | null; status?: number; tid?: string | null; reconnect?: boolean } = {}) {
    super(message);
    this.code = opts.code ?? null; this.status = opts.status ?? 500; this.tid = opts.tid ?? null; this.reconnect = !!opts.reconnect;
  }
}

async function tokenCall(environment: string, body: Record<string, string>): Promise<any> {
  const k = (qboKeys() as any)[environment];
  if (!k) throw new QboError(`No QuickBooks keys for ${environment}.`, { status: 400 });
  const res = await fetch(QBO_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basic(k.clientId, k.clientSecret), Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded', 'x-include-refresh-token-hard-expires-in': 'true',
    },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  let j: any = null; try { j = JSON.parse(text); } catch { /* not json */ }
  if (!res.ok) {
    const grant = j?.error === 'invalid_grant';
    throw new QboError(grant ? 'QuickBooks no longer accepts this sign in (it was disconnected in QuickBooks, or it ran out). Connect again.' : `QuickBooks sign in failed (${res.status}).`,
      { status: res.status, code: j?.error || null, reconnect: grant, tid: res.headers.get('intuit_tid') });
  }
  return j;
}

export const exchangeCode = (environment: string, code: string, redirectUri: string) =>
  tokenCall(environment, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
const refreshCall = (environment: string, refreshToken: string) =>
  tokenCall(environment, { grant_type: 'refresh_token', refresh_token: refreshToken });

/** Revoke at Intuit (disconnect). Returns true on 200. Never throws. */
export async function revokeToken(environment: string, token: string): Promise<boolean> {
  try {
    const k = (qboKeys() as any)[environment];
    if (!k || !token) return false;
    const res = await fetch(QBO_REVOKE_URL, {
      method: 'POST',
      headers: { Authorization: basic(k.clientId, k.clientSecret), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return res.ok;
  } catch { return false; }
}

/** The fields to write for a token reply (sealed). */
export async function sealedTokenFields(t: any, scopesFallback: string) {
  const key = await qboTokenKey();
  return {
    access_token_enc: await sealToken(key, t.access_token),
    refresh_token_enc: await sealToken(key, t.refresh_token),
    ...tokenTimes(t),
    scopes: t.scope || scopesFallback,
    last_error: null, last_error_at: null,
    updated_at: new Date().toISOString(),
  };
}

/**
 * A usable access token for a connection row id. Refreshes when under 5 minutes are left.
 * sb: a service role client.
 */
export async function accessFor(sb: any, connectionId: string): Promise<{ token: string; conn: any }> {
  const key = await qboTokenKey();
  const read = async () => {
    const { data, error } = await sb.from('qbo_connections').select('*').eq('id', connectionId).maybeSingle();
    if (error) throw new QboError(`Could not read the QuickBooks connection: ${error.message}`);
    if (!data) throw new QboError('This site is not connected to QuickBooks.', { status: 404, reconnect: true });
    return data;
  };
  const c = await read();
  if (accessFresh(c.access_expires_at)) return { token: await openToken(key, c.access_token_enc), conn: c };
  let t: any;
  try {
    t = await refreshCall(c.environment, await openToken(key, c.refresh_token_enc));
  } catch (e) {
    // Another call may have refreshed a moment ago with the same token: use its result.
    await new Promise((r) => setTimeout(r, 400));
    const again = await read();
    if (again.refresh_token_enc !== c.refresh_token_enc && accessFresh(again.access_expires_at)) return { token: await openToken(key, again.access_token_enc), conn: again };
    if (e instanceof QboError && e.reconnect) {
      await sb.from('qbo_connections').update({ last_error: e.message, last_error_at: new Date().toISOString() }).eq('id', connectionId);
    }
    throw e;
  }
  const fields = await sealedTokenFields(t, c.scopes);
  const { data: saved, error } = await sb.from('qbo_connections').update(fields)
    .eq('id', connectionId).eq('refresh_token_enc', c.refresh_token_enc).select('id');
  if (error) throw new QboError(`Could not save the refreshed QuickBooks sign in: ${error.message}`);
  if (saved && saved.length) return { token: t.access_token, conn: { ...c, ...fields } };
  // Lost the race: the stored set is the one every later call refreshes from.
  const winner = await read();
  return accessFresh(winner.access_expires_at) ? { token: await openToken(key, winner.access_token_enc), conn: winner } : { token: t.access_token, conn: c };
}

/**
 * One Accounting API call. path starts after /v3/company/<realmId>, e.g. '/preferences'.
 * Adds minorversion, and for a POST a requestid (Intuit's repeat guard) when one is given.
 * Turns a Fault (even inside a 200) into a QboError in plain words, with intuit_tid.
 */
export async function qboApi(conn: any, token: string, path: string, init: { method?: string; body?: unknown; params?: Record<string, string>; requestId?: string } = {}): Promise<any> {
  const u = new URL(`${apiBase(conn.environment)}/v3/company/${encodeURIComponent(conn.realm_id)}${path}`);
  for (const [k, v] of Object.entries(init.params || {})) u.searchParams.set(k, v);
  u.searchParams.set('minorversion', QBO_MINOR_VERSION);
  if (init.requestId) u.searchParams.set('requestid', init.requestId.slice(0, 50));
  const res = await fetch(u.toString(), {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const tid = res.headers.get('intuit_tid');
  const text = await res.text();
  let j: any = null; try { j = JSON.parse(text); } catch { /* not json */ }
  if (res.status === 429) throw new QboError('QuickBooks is busy (too many requests this minute). Nothing more was sent; press again in a minute.', { status: 429, tid });
  if (res.status === 401) throw new QboError('QuickBooks refused the sign in. Connect again.', { status: 401, tid, reconnect: true });
  const f = faultWords(j);
  if (f) throw new QboError(f.message, { code: f.code, status: res.ok ? 400 : res.status, tid });
  if (!res.ok) throw new QboError(`QuickBooks answered ${res.status}.`, { status: res.status, tid });
  return { ...j, _tid: tid };
}

/** A query, every page (1,000 a page, at most 5 pages). Returns the entity rows. */
export async function qboQueryAll(conn: any, token: string, entity: string, where = ''): Promise<any[]> {
  const out: any[] = [];
  for (let page = 0; page < 5; page++) {
    const stmt = `select * from ${entity}${where ? ` where ${where}` : ''} startposition ${page * 1000 + 1} maxresults 1000`;
    const r = await qboApi(conn, token, '/query', { params: { query: stmt } });
    const rows = r?.QueryResponse?.[entity] || [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/** Company name, country and currency (two reads). */
export async function companyFacts(conn: any, token: string) {
  const [ci, prefs] = await Promise.all([
    qboApi(conn, token, `/companyinfo/${encodeURIComponent(conn.realm_id)}`),
    qboApi(conn, token, '/preferences'),
  ]);
  const info = ci?.CompanyInfo || {};
  const p = prefs?.Preferences || {};
  return {
    company_name: info.CompanyName || null,
    legal_name: info.LegalName || null,
    country: info.Country || null,
    home_currency: p?.CurrencyPrefs?.HomeCurrency?.value || null,
    prefs: {
      trackLocations: !!p?.AccountingInfoPrefs?.TrackDepartments,
      locationWord: p?.AccountingInfoPrefs?.DepartmentTerminology || 'Location',
      classPerTxn: !!p?.AccountingInfoPrefs?.ClassTrackingPerTxn,
      classPerLine: !!p?.AccountingInfoPrefs?.ClassTrackingPerTxnLine,
      usingSalesTax: p?.TaxPrefs?.UsingSalesTax ?? null,
      multiCurrency: !!p?.CurrencyPrefs?.MultiCurrencyEnabled,
      bookCloseDate: p?.AccountingInfoPrefs?.BookCloseDate || null,
    },
  };
}
