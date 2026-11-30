// supabase/functions/qbo-connect/index.ts
//
// QuickBooks Online, slice 1 (5.12.131): connect a site to a QuickBooks company.
//   POST { action }:
//     status        { locationId }                          -> the site's company (live checked), the
//                                                              company's other sites, companies this
//                                                              ServOS company already connected, keys
//     oauth_start   { locationId, returnUrl, environment }   -> { url } (Intuit's sign in page)
//     link_company  { locationId, connectionId }             -> use a company another site of the same
//                                                              ServOS company already connected (no sign in)
//     disconnect    { locationId }                           -> unlink the site; the last site of a company
//                                                              also revokes at Intuit and removes the tokens
//   GET ?code&state&realmId -> Intuit's redirect: back to the Back Office page that started it
//                              (?qbo=finish&qbo_code&qbo_realm&qbo_state). Nothing stored here.
//     oauth_finish  { code, realmId, state }                 -> 5.12.154: the SAME signed in user exchanges
//                                                              the code once, the site is linked
//
// One token set per QuickBooks company (qbo_connections), shared by its sites (qbo_site_links).
// A site that moves to ANOTHER company has its setup cleared first, with a copy in qbo_sync_log
// (kind 'company'), the Xero lesson: choices made for one company's ids never post to another.
// A QuickBooks company is never shared by two ServOS customers (sameCompany).
//
// Secrets: QBO_CLIENT_ID + QBO_CLIENT_SECRET (production keys), QBO_SANDBOX_CLIENT_ID +
// QBO_SANDBOX_CLIENT_SECRET (development keys, test companies, any account with the site since 5.12.133), QBO_TOKEN_KEY
// (base64 of 32 random bytes; tokens are sealed with it), optional QBO_APP_BASE.
// Redirect URI to register at Intuit (both Development and Production):
//   https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/qbo-connect
// Deploy with --no-verify-jwt (the GET callback is public; POST checks the caller itself).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { signState, verifyState } from '../_shared/xero.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { QBO_SCOPES, authorizeUrl, mayConnect, safeReturnUrl, withParam, publicConnection, sameCompany, companyClaim } from '../_shared/qboPlan.js';
import { qboKeys, qboTokenKey, exchangeCode, sealedTokenFields, accessFor, companyFacts, revokeToken, QboError } from '../_shared/qbo.ts';
import { openToken } from '../_shared/qboCrypto.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const redirect = (url: string) => new Response(null, { status: 302, headers: { ...cors, Location: url } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const APP_BASE = Deno.env.get('QBO_APP_BASE') || 'https://app.serv-os.app/?mode=office';
const STATE_SECRET = (SERVICE_ROLE || 'qbo-state') + ':qbo';
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/qbo-connect`;
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string | null; isSuper: boolean } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  if (token === SERVICE_ROLE) return { ok: true, userId: null, isSuper: true };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
  ]);
  const isSuper = prof?.role === 'super_admin';
  if (!ul && !isSuper) return { ok: false, res: json({ error: 'No access to this site' }, 403) };
  return { ok: true, userId: user.id, isSuper };
}

async function siteOf(locationId: string) {
  const { data, error } = await sb.from('locations').select('id,name,org_id,currency').eq('id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site: ${error.message}`);
  if (!data) throw new Error('Site not found');
  return data;
}

async function logEvent(locationId: string, realmId: string | null, kind: string, detail: Record<string, unknown>, status = 'ok') {
  const at = new Date().toISOString();
  const { error } = await sb.from('qbo_sync_log').insert({
    location_id: locationId, realm_id: realmId, kind, ref_id: `${at}-${crypto.randomUUID().slice(0, 8)}`, status, detail: { ...detail, at }, updated_at: at,
  });
  if (error) console.warn('[qbo-connect] log', kind, error.message);
}

/**
 * Point a site at a connection. A different company than the one its setup was made for
 * clears the setup first (copy kept in the log); the same company keeps it.
 */
async function linkSite(locationId: string, conn: any, by: string | null, via: string) {
  const { data: link, error } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site's QuickBooks setup: ${error.message}`);
  const sameRealm = link && link.realm_id === conn.realm_id && link.environment === conn.environment;
  const now = new Date().toISOString();
  if (link && !sameRealm && (Object.keys(link.mapping || {}).length || link.qbo_location_id)) {
    await logEvent(locationId, link.realm_id, 'company', {
      via, by, from_realm: link.realm_id, from_environment: link.environment, to_realm: conn.realm_id, to_environment: conn.environment,
      cleared: { mapping: link.mapping, detail: link.detail, qbo_location_id: link.qbo_location_id, qbo_location_name: link.qbo_location_name, auto_daily: link.auto_daily, start_date: link.start_date },
    });
  }
  const row = {
    location_id: locationId, connection_id: conn.id, realm_id: conn.realm_id, environment: conn.environment, linked_by: by, updated_at: now,
    ...(sameRealm ? {} : { mapping: {}, detail: {}, qbo_location_id: null, qbo_location_name: null, auto_daily: false, start_date: null }),
  };
  const { error: upErr } = await sb.from('qbo_site_links').upsert(row, { onConflict: 'location_id' });
  if (upErr) throw new Error(`Could not link this site: ${upErr.message}`);
  await logEvent(locationId, conn.realm_id, 'connect', { via, by, environment: conn.environment, company: conn.company_name, kept_setup: !!sameRealm });
  return { keptSetup: !!sameRealm };
}

/** Companies this ServOS company has connected, with the sites on each (for "use this company"). */
async function companyConnections(orgId: string | null) {
  if (!orgId) return [];
  const { data: conns } = await sb.from('qbo_connections').select('*').eq('org_id', orgId);
  if (!conns?.length) return [];
  const { data: links } = await sb.from('qbo_site_links').select('location_id,connection_id').in('connection_id', conns.map((c: any) => c.id));
  const locIds = [...new Set((links || []).map((l: any) => l.location_id))];
  const { data: locs } = locIds.length ? await sb.from('locations').select('id,name').in('id', locIds) : { data: [] };
  const nameOf = new Map((locs || []).map((l: any) => [l.id, l.name]));
  return conns.map((c: any) => ({
    ...publicConnection(c),
    sites: (links || []).filter((l: any) => l.connection_id === c.id).map((l: any) => ({ id: l.location_id, name: nameOf.get(l.location_id) || 'Site' })),
  }));
}

/**
 * 5.12.154: finish a sign in. Only the ServOS user who started it (the state names them), signed in
 * now, with access to the site, within 10 minutes. Then the code is exchanged once and the site linked.
 */
async function oauthFinish(req: Request, body: any): Promise<Response> {
  const payload = await verifyState(STATE_SECRET, String(body.state || ''));
  const code = String(body.code || '');
  const realmId = String(body.realmId || '');
  if (!payload || !payload.loc || !code || !realmId) return json({ ok: false, result: 'invalid' });
  if (!payload.ts || Date.now() - Number(payload.ts) > 10 * 60 * 1000) return json({ ok: false, result: 'expired' });
  const acc = await requireAccess(req, String(payload.loc));
  if (!acc.ok) return acc.res;
  if (!payload.uid || !acc.userId || String(payload.uid) !== String(acc.userId)) {
    await logEvent(String(payload.loc), realmId, 'connect_refused', { why: 'other_user', started_by: payload.uid || null, finished_by: acc.userId }, 'error');
    return json({ ok: false, result: 'other_user' });
  }
  const environment = payload.env === 'sandbox' ? 'sandbox' : 'production';
  try {
    const site = await siteOf(String(payload.loc));
    // The code is exchanged exactly once (Intuit: more than one exchange may invalidate tokens).
    const t = await exchangeCode(environment, code, REDIRECT_URI);
    // The company id came back in the address bar, so prove these tokens are for it before anything
    // is written (a code for one company with another company's id must never overwrite that one).
    let facts: any;
    try { facts = await companyFacts({ realm_id: realmId, environment }, t.access_token); }
    catch (e) {
      console.warn('[qbo-connect] finish: tokens do not open company', realmId, (e as Error).message);
      await revokeToken(environment, t.refresh_token).catch(() => {});
      return json({ ok: false, result: 'invalid' });
    }
    const { data: existing } = await sb.from('qbo_connections').select('id,org_id').eq('realm_id', realmId).eq('environment', environment).maybeSingle();
    const claim = existing ? companyClaim(environment, existing.org_id, site.org_id) : 'same';
    if (claim === 'refuse') {
      // A live company is never shared across ServOS customers. Give back the tokens we just got.
      await revokeToken(environment, t.refresh_token);
      return json({ ok: false, result: 'other_company', locationId: site.id });
    }
    if (claim === 'move') {
      // A test company moves: the other customer's sites let go of it (their setup stays, logged).
      const { data: gone } = await sb.from('qbo_site_links').select('location_id').eq('connection_id', existing.id);
      await sb.from('qbo_site_links').update({ connection_id: null, updated_at: new Date().toISOString() }).eq('connection_id', existing.id);
      for (const g of gone || []) await logEvent(g.location_id, realmId, 'test_company_moved', { to_org: site.org_id, from_org: existing.org_id });
    }
    const fields = await sealedTokenFields(t, QBO_SCOPES);
    const now = new Date().toISOString();
    const base = { realm_id: realmId, environment, org_id: claim === 'move' ? site.org_id : (existing?.org_id || site.org_id || null), connected_by: acc.userId, ...fields, updated_at: now };
    const { data: conn, error } = await sb.from('qbo_connections').upsert(base, { onConflict: 'realm_id,environment' }).select('*').single();
    if (error) throw new Error(error.message);
    // Name, country and currency (read above).
    {
      const { error: fErr } = await sb.from('qbo_connections').update({ company_name: facts.company_name, legal_name: facts.legal_name, country: facts.country, home_currency: facts.home_currency }).eq('id', conn.id);
      if (fErr) console.warn('[qbo-connect] company facts', fErr.message); else conn.company_name = facts.company_name;
    }
    await linkSite(site.id, conn, acc.userId, 'sign_in');
    return json({ ok: true, result: 'connected', locationId: site.id });
  } catch (e) {
    console.error('[qbo-connect] finish', (e as Error)?.message || e);
    return json({ ok: false, result: 'error' });
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const block = await secondStepRefusal(req); if (block) return block;
  const url = new URL(req.url);

  // ── GET: Intuit's redirect back ──────────────────────────────────────────────
  // 5.12.154: nothing is exchanged or linked here. The code goes back to the Back Office page that
  // started the sign in, and that page finishes it (POST oauth_finish) as the signed in ServOS user.
  // The state names that user, so a sign in link sent to someone else can never connect THEIR
  // QuickBooks company to the sender's site: their Back Office is a different user and is refused.
  if (req.method === 'GET') {
    const payload = await verifyState(STATE_SECRET, url.searchParams.get('state') || '');
    const ret = safeReturnUrl(payload?.ret, APP_BASE);
    if (url.searchParams.get('error')) return redirect(withParam(ret, 'qbo', url.searchParams.get('error') === 'access_denied' ? 'denied' : 'error'));
    const code = url.searchParams.get('code');
    const realmId = url.searchParams.get('realmId');
    if (!payload || !payload.loc || !code || !realmId) return redirect(withParam(ret, 'qbo', 'invalid'));
    if (!payload.ts || Date.now() - Number(payload.ts) > 10 * 60 * 1000) return redirect(withParam(ret, 'qbo', 'expired'));
    return redirect(withParam(withParam(withParam(withParam(ret, 'qbo', 'finish'), 'qbo_code', code), 'qbo_realm', realmId), 'qbo_state', url.searchParams.get('state') || ''));
  }

  // ── POST actions ────────────────────────────────────────────────────────────
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  if (body.action === 'oauth_finish') return await oauthFinish(req, body);
  const locationId = String(body.locationId || '');
  if (!locationId) return json({ error: 'locationId required' }, 400);
  const acc = await requireAccess(req, locationId);
  if (!acc.ok) return acc.res;

  try {
    const site = await siteOf(locationId);
    const keys = qboKeys();
    const tokenKeySet = !!(await qboTokenKey());

    if (body.action === 'status') {
      const { data: link } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
      let conn: any = null, live: any = null;
      if (link?.connection_id) {
        const { data } = await sb.from('qbo_connections').select('*').eq('id', link.connection_id).maybeSingle();
        conn = data;
        if (conn && body.check !== false) {
          try {
            const { token, conn: c2 } = await accessFor(sb, conn.id);
            const facts = await companyFacts(c2, token);
            live = { ok: true, prefs: facts.prefs };
            if (facts.company_name && facts.company_name !== conn.company_name) {
              await sb.from('qbo_connections').update({ company_name: facts.company_name, country: facts.country, home_currency: facts.home_currency }).eq('id', conn.id);
              conn = { ...c2, company_name: facts.company_name, country: facts.country, home_currency: facts.home_currency };
            } else conn = c2;
          } catch (e) {
            live = { ok: false, error: (e as Error).message, reconnect: e instanceof QboError ? e.reconnect : false, tid: e instanceof QboError ? e.tid : null };
          }
        }
      }
      const companies = await companyConnections(site.org_id);
      const here = conn ? companies.find((c: any) => c.id === conn.id) : null;
      return json({
        site: { id: site.id, name: site.name, currency: site.currency },
        connected: !!conn,
        connection: conn ? publicConnection(conn) : null,
        live,
        otherSites: here ? here.sites.filter((s: any) => s.id !== locationId) : [],
        companies: companies.filter((c: any) => !conn || c.id !== conn.id),
        keptSetup: !conn && link && Object.keys(link.mapping || {}).length ? { realmId: link.realm_id, environment: link.environment } : null,
        setup: {
          production: !!keys.production, sandbox: !!keys.sandbox, tokenKey: tokenKeySet,
          missing: acc.isSuper ? [
            ...(!keys.production ? ['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET'] : []),
            ...(!keys.sandbox ? ['QBO_SANDBOX_CLIENT_ID', 'QBO_SANDBOX_CLIENT_SECRET'] : []),
            ...(!tokenKeySet ? ['QBO_TOKEN_KEY'] : []),
          ] : [],
          redirectUri: acc.isSuper ? REDIRECT_URI : null,
        },
        isSuper: acc.isSuper,
      });
    }

    if (body.action === 'oauth_start') {
      const environment = body.environment === 'sandbox' ? 'sandbox' : 'production';
      const may = mayConnect(environment, keys, acc.isSuper, tokenKeySet);
      if (!may.ok) return json({ error: may.why }, 400);
      const state = await signState(STATE_SECRET, { loc: locationId, env: environment, uid: acc.userId, ret: safeReturnUrl(body.returnUrl, APP_BASE), ts: Date.now(), n: crypto.randomUUID().slice(0, 8) });
      return json({ url: authorizeUrl((keys as any)[environment].clientId, REDIRECT_URI, state) });
    }

    if (body.action === 'link_company') {
      const { data: conn } = await sb.from('qbo_connections').select('*').eq('id', String(body.connectionId || '')).maybeSingle();
      if (!conn || !conn.org_id || !site.org_id || String(conn.org_id) !== String(site.org_id)) return json({ error: 'That QuickBooks company is not one of this company\'s.' }, 403);
      // Prove the sign in still works before linking.
      await accessFor(sb, conn.id);
      const r = await linkSite(locationId, conn, acc.userId, 'link_company');
      return json({ ok: true, ...r });
    }

    if (body.action === 'disconnect') {
      const { data: link } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
      if (!link?.connection_id) return json({ ok: true, already: true });
      const connId = link.connection_id;
      const { error: unErr } = await sb.from('qbo_site_links').update({ connection_id: null, auto_daily: false, updated_at: new Date().toISOString() }).eq('location_id', locationId);
      if (unErr) throw new Error(unErr.message);
      const { data: rest } = await sb.from('qbo_site_links').select('location_id').eq('connection_id', connId);
      let revoked: boolean | null = null;
      if (!rest?.length) {
        // The last site: revoke at Intuit (required), then forget the tokens.
        const { data: conn } = await sb.from('qbo_connections').select('*').eq('id', connId).maybeSingle();
        if (conn) {
          try { revoked = await revokeToken(conn.environment, await openToken(await qboTokenKey(), conn.refresh_token_enc)); } catch { revoked = false; }
          await sb.from('qbo_connections').delete().eq('id', connId);
        }
      }
      await logEvent(locationId, link.realm_id, 'disconnect', { by: acc.userId, revoked, otherSitesStillConnected: rest?.length || 0 });
      return json({ ok: true, revoked, otherSitesStillConnected: rest?.length || 0 });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    const q = e instanceof QboError ? e : null;
    return json({ error: (e as Error).message || 'QuickBooks request failed', reconnect: q?.reconnect || false, tid: q?.tid || null }, q?.status && q.status < 500 ? q.status : 500);
  }
});
