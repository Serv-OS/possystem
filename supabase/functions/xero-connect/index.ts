// supabase/functions/xero-connect/index.ts
//
// Xero connection lifecycle for a venue (location):
//   POST { action }:
//     oauth_start  { locationId, returnUrl } -> { url }   (BO opens it; operator authorises at Xero)
//     status       { locationId }            -> non-secret connection status for the BO
//     disconnect   { locationId }            -> revoke at Xero + delete the stored connection
//     organisations    { locationId }           -> the organisations this site's sign in can see
//     set_organisation { locationId, tenantId } -> post this site to another of them (7 Oct 2026)
//     tidy             {}                       -> the daily job only (the service key): takes off
//                         connections to organisations no site uses, and says how many are used
//   GET ?code&state  -> Xero's redirect target; verifies state, exchanges the code, reads
//                       the authorised organisation, stores tokens, redirects back to the BO.
//
// 30 Sep 2026: venues connected by the same Xero user share one sign in. Xero supersedes the
// older token set when that user connects again, so the callback writes the new set to every
// row signed in by that Xero user, and disconnect revokes the Xero connection only when no
// other venue uses that organisation (else only this venue's row is removed, and the others
// keep posting).
//
// 7 Oct 2026 (Coffee Boy: two organisations, one sign in, every site stored on the first):
//   - the callback stores the organisation of THIS sign in event when Xero names one
//     (organisationForSignIn; when Xero does not ask, the site stays put and Back Office asks), and the
//     new token set goes to that Xero user's rows on ANY organisation;
//   - a connected site only ever moves when Xero names exactly one organisation: a sign in that
//     cannot see the site's organisation changes nothing for it (?xero=other_login, or
//     ?xero=org_gone when it is the site's own Xero login that no longer has it);
//   - a disconnected site that signs in when Xero does not ask gets a half hour hold on auto
//     posting (hold on the sign in note, read by xero-sales), so there is time to pick;
//   - a site whose organisation changes (the picker, or connecting again and choosing another)
//     has its Xero setup reset first (resetForNewOrganisation): what named things in the old
//     organisation is cleared and a copy is kept in the sync log (kind 'organisation').
//
// Tokens live only in xero_connections (service-role only) and are never returned to the
// browser. POST actions require a signed-in Ops user WITH access to the location, mirroring
// hubrise-connect / payments-onboard. Deploy with --no-verify-jwt (GET callback is public).
//
// DEPLOY ORDER (7 Oct 2026): xero-sales FIRST, this function LAST. The half hour hold is kept
// by xero-sales (autoHeldAfterSignIn). This function only writes the note and tells the box
// (held), and the box then says nothing is posted by itself. With this function live and an
// older xero-sales, that sentence is false: the hourly job does not read the note, and posts.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { appConnectionsToken, authorizeUrl, exchangeCode, getConnections, getValidAccessToken, removeConnection, signState, verifyState, XERO_SCOPES, XERO_PAYROLL_SCOPES } from '../_shared/xero.ts';
import { organisationForSignIn, signInGrantFresh, shouldAskWhichOrganisation, autoPostHeld, signInHolds, organisationChoices, mappingForNewOrganisation, autoDailyAfterOrganisationChange, allowedOrganisations, previousOrganisation } from '../_shared/xeroOrg.js';
import { madeByThisSignIn, unusedConnections, organisationsConnected, connectionLimit } from '../_shared/xeroWatch.js';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { xeroUserIdFromToken, xeroAuthEventIdFromToken, isSignInRefused } from '../_shared/xeroTokens.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CLIENT_ID = Deno.env.get('XERO_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('XERO_CLIENT_SECRET') ?? '';
const APP_BASE = Deno.env.get('XERO_APP_BASE') || 'https://dev.serv-os.app';
const STATE_SECRET = SERVICE_ROLE || 'xero-state';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/xero-connect`;

async function requireAccess(req: Request, opsLocationId: string): Promise<{ ok: true; userId: string; isSuper: boolean } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  if (token === SERVICE_ROLE) return { ok: true, userId: 'service', isSuper: true };
  const { data: { user: caller } } = await sb.auth.getUser(token);
  if (!caller) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', caller.id).eq('location_id', opsLocationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', caller.id).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false, res: json({ error: 'No access to this location' }, 403) };
  return { ok: true, userId: caller.id, isSuper: prof?.role === 'super_admin' };
}

function publicStatus(c: any, moved: any = null) {
  if (!c) return { connected: false, configured: !!CLIENT_ID };
  return {
    connected: true,
    configured: !!CLIENT_ID,
    tenant_name: c.tenant_name,
    tenant_id: c.tenant_id,
    connected_at: c.created_at,
    scopes: c.scopes,
    manager_url: 'https://go.xero.com',
    // The last time this site moved to another organisation, when it is the one it is on now.
    organisation_changed: moved && moved.tenant_id === c.tenant_id ? { at: moved.at, from: moved.from, autoTurnedOff: !!moved.auto_turned_off } : null,
  };
}

// ── The organisation record (xero_sync_log, kind 'organisation') ─────────────
// One row each time a site's organisation changes or it disconnects. It answers "which
// organisation was this site's Xero setup made for" when the connection row is gone, and it
// keeps the setup that a change cleared, so a wrong pick can be put back by hand.
type Org = { id: string; name: string | null };
const ORG_KIND = 'organisation';

async function logOrganisation(locationId: string, detail: Record<string, unknown>) {
  const at = new Date().toISOString();
  const { error } = await sb.from('xero_sync_log').insert({
    location_id: locationId, kind: ORG_KIND, ref_id: `${at}-${crypto.randomUUID().slice(0, 8)}`, status: 'ok', detail: { ...detail, at }, updated_at: at,
  });
  if (error) throw new Error(`Could not record the organisation change: ${error.message}`);
  return at;
}

async function lastOrganisationRecord(locationId: string): Promise<any | null> {
  const { data, error } = await sb.from('xero_sync_log').select('detail,created_at').eq('location_id', locationId).eq('kind', ORG_KIND)
    .order('created_at', { ascending: false }).limit(1);
  // A read that failed is never taken as "no record": the reset it guards would be skipped.
  if (error) throw new Error(`Could not read this site's organisation record: ${error.message}`);
  return data?.[0]?.detail || null;
}

// The sign in note (xero_sync_log, kind 'organisation_sign_in'): who has just signed in to Xero
// from this site's screen, and whether Xero said which organisation. For the next half hour
// that person may choose among all the organisations the sign in covers (signInGrantFresh),
// and the screen asks them to when Xero did not say. A kind of its own, so it is never read as
// an organisation change.
// hold (7 Oct 2026): the site had no connection and Xero did not say which organisation, so the
// hourly job posts nothing for it until the person has picked or the half hour is up
// (autoPostHeld; xero-sales reads this note). `by` is null when no person is known: the note
// then gives nobody the wider list, and still carries the hold.
const SIGN_IN_KIND = 'organisation_sign_in';
async function noteSignIn(locationId: string, by: string | null, matched: boolean, count: number, hold = false) {
  const at = new Date().toISOString();
  const { error } = await sb.from('xero_sync_log').insert({
    location_id: locationId, kind: SIGN_IN_KIND, ref_id: `${at}-${crypto.randomUUID().slice(0, 8)}`, status: 'ok', detail: { by, at, matched, organisations: count, hold }, updated_at: at,
  });
  if (error) console.warn('[xero-connect] sign in note', error.message);
}
async function lastSignIn(locationId: string): Promise<any | null> {
  const { data, error } = await sb.from('xero_sync_log').select('detail').eq('location_id', locationId).eq('kind', SIGN_IN_KIND)
    .order('created_at', { ascending: false }).limit(1);
  if (error) return null;       // no grant on a failed read: the narrower list is the safe one
  return data?.[0]?.detail || null;
}

// The Xero organisations already used by a site of the same ServOS company as this one, and
// the site's own name (for the words on screen). See allowedOrganisations.
async function companyOrganisations(locationId: string): Promise<{ tenantIds: string[]; siteName: string | null }> {
  const { data: me, error } = await sb.from('locations').select('org_id,name').eq('id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site: ${error.message}`);
  if (!me?.org_id) return { tenantIds: [], siteName: me?.name || null };
  const { data: sites, error: sErr } = await sb.from('locations').select('id').eq('org_id', me.org_id);
  if (sErr) throw new Error(`Could not read this company's sites: ${sErr.message}`);
  const ids = (sites || []).map((r: any) => r.id);
  if (!ids.length) return { tenantIds: [], siteName: me.name || null };
  const { data: rows, error: cErr } = await sb.from('xero_connections').select('tenant_id').in('location_id', ids);
  if (cErr) throw new Error(`Could not read this company's Xero connections: ${cErr.message}`);
  return { tenantIds: [...new Set((rows || []).map((r: any) => r.tenant_id).filter(Boolean))] as string[], siteName: me.name || null };
}

// The site is about to post to another organisation. Order matters: the copy is written first
// (nothing is cleared without one), then the setup is cleared. The caller changes the
// organisation only after this returns, so a failure part way leaves the site Not Ready on its
// OLD organisation (safe), never posting to the new one with the old one's choices.
async function resetForNewOrganisation(locationId: string, prev: Org, next: Org, via: string, by: string | null) {
  const { data: cfg, error: readErr } = await sb.from('xero_config').select('mapping,detail,auto_daily,post_mode').eq('location_id', locationId).maybeSingle();
  if (readErr) throw new Error(`Could not read this site's Xero setup: ${readErr.message}`);
  const autoAfter = cfg ? autoDailyAfterOrganisationChange(cfg.post_mode, cfg.auto_daily, cfg.mapping?.invoiceStartDate, new Date().toISOString().slice(0, 10)) : false;
  await logOrganisation(locationId, {
    via, by, tenant_id: next.id, tenant_name: next.name, from: prev.name || prev.id, from_tenant_id: prev.id,
    auto_turned_off: !!cfg?.auto_daily && !autoAfter,
    cleared: cfg ? { mapping: cfg.mapping ?? null, detail: cfg.detail ?? null, auto_daily: !!cfg.auto_daily, post_mode: cfg.post_mode ?? null } : null,
  });
  if (cfg) {
    const { error } = await sb.from('xero_config').update({
      mapping: mappingForNewOrganisation(cfg.mapping), detail: {}, auto_daily: autoAfter, updated_at: new Date().toISOString(),
    }).eq('location_id', locationId);
    if (error) throw new Error(`Could not clear this site's Xero setup: ${error.message}`);
  }
  return { hadSetup: !!cfg, autoTurnedOff: !!cfg?.auto_daily && !autoAfter, postMode: cfg?.post_mode === 'sales_invoice' ? 'sales_invoice' : 'bank_tx' };
}

// 17 Dec 2026: Xero allows a set number of connected organisations. A sign in that ended with
// nothing stored for the site must not leave its new connection behind, using up a place.
// Every organisation any site uses; null when it could not be read (then nothing is removed).
async function usedOrganisations(): Promise<string[] | null> {
  const { data, error } = await sb.from('xero_connections').select('tenant_id').limit(1000);
  if (error || !Array.isArray(data) || data.length >= 1000) return null;
  return data.map((r: any) => r.tenant_id).filter(Boolean);
}
async function leaveNothingBehind(accessToken: string, conns: any[]) {
  try {
    for (const c of madeByThisSignIn(conns, { authEventId: xeroAuthEventIdFromToken(accessToken), usedTenantIds: await usedOrganisations() })) {
      await removeConnection(accessToken, c.id);
      console.warn(`[xero-connect] took off a connection this sign in made and no site uses: ${c.tenantId}`);
    }
  } catch (e) { console.warn('[xero-connect] could not take off an unused connection', (e as Error)?.message || e); }
}

// The daily tidy, for what a sign in could not clean up itself (the window closed at Xero, say).
async function tidyConnections() {
  const token = await appConnectionsToken(CLIENT_ID, CLIENT_SECRET);
  const conns = await getConnections(token);
  const { remove, tooMany } = unusedConnections(conns, await usedOrganisations());
  let removed = 0;
  for (const c of remove) {
    try { await removeConnection(token, c.id); removed++; console.warn(`[xero-connect] tidy took off a connection no site uses: ${c.tenantId}`); }
    catch (e) { console.warn('[xero-connect] tidy', (e as Error)?.message || e); }
  }
  const gone = new Set(removed === remove.length ? remove.map((c: any) => c.id) : []);
  const used = organisationsConnected(conns.filter((c: any) => !gone.has(c.id)).map((c: any) => c.tenantId));
  const limit = connectionLimit(Deno.env.get('XERO_CONNECTION_LIMIT'));
  // What the watchdog reads (SQL 20270204a): Xero's own count, not ours, because a connection no site uses is
  // exactly what fills the last place unseen.
  const { error } = await sb.from('xero_app_watch').upsert({ id: 1, used, plan_limit: limit, too_many: tooMany, checked_at: new Date().toISOString() });
  if (error) console.warn('[xero-connect] tidy could not save its count:', error.message);
  console.log(`[xero-connect] tidy: ${used} of ${limit} organisations connected, ${removed} removed${tooMany ? `, ${tooMany} unused left for a person to look at` : ''}`);
  return { ok: true, used, limit, removed, tooMany };
}

function redirect(url: string): Response {
  return new Response(null, { status: 302, headers: { ...cors, Location: url } });
}
function withParam(u: string, k: string, v: string): string {
  return u + (u.includes('?') ? '&' : '?') + `${k}=${encodeURIComponent(v)}`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  const url = new URL(req.url);

  // ── GET = Xero OAuth callback (browser redirect) ──────────────────────────────
  if (req.method === 'GET') {
    const err = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') || '';
    const payload = await verifyState(STATE_SECRET, state);
    const ret = (payload?.ret && typeof payload.ret === 'string') ? payload.ret : APP_BASE;
    // 5.12.150: a payroll connect Xero refused (no partner permission yet) says so on return.
    if (err) return redirect(withParam(ret, 'xero', payload?.pr ? 'payroll_refused' : 'error'));
    if (!code || !payload || !payload.loc) return redirect(withParam(ret, 'xero', 'invalid'));
    // Freshness: state must be < 10 minutes old.
    // Too late: the code is NOT exchanged. A new token set replaces this Xero user's older one, so
    // taking one here and dropping it would sign their other sites out. The daily tidy gives the place back.
    if (!payload.ts || (Date.now() - Number(payload.ts)) > 10 * 60 * 1000) return redirect(withParam(ret, 'xero', 'expired'));
    let signedIn: string | null = null;
    let listed: any[] | null = null;
    try {
      const t = await exchangeCode(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI, code);
      signedIn = t.access_token;
      const tokenSet = {
        access_token: t.access_token,
        refresh_token: t.refresh_token,
        expires_at: new Date(Date.now() + (t.expires_in || 1800) * 1000).toISOString(),
        scopes: t.scope || XERO_SCOPES,
        updated_at: new Date().toISOString(),
      };
      // 1. The new set supersedes this Xero user's older one, so it goes to every row that user
      //    signed in, on any organisation, straight after the exchange and before anything that
      //    can fail (reading the organisations, the reset): those sites keep posting whatever
      //    happens to this sign in.
      //    The copy is by Xero USER (the xero_userid inside each row's stored access token), so
      //    a sign in by another Xero login never reaches a row signed in by someone else. That
      //    is what makes "nothing was changed" true for other_login below: this site's row
      //    keeps its own login's tokens. (Same login, and Xero no longer lists the site's
      //    organisation: the row does get this newer set, which that login needs anyway.)
      //    sameLogin: this site's own row is one of that Xero user's. Only the words on screen
      //    use it (org_gone below). Not known (no user in the token, a failed read) = false.
      const uid = xeroUserIdFromToken(t.access_token);
      let sameLogin = false;
      if (uid) {
        try {
          const { data: all, error: allErr } = await sb.from('xero_connections').select('location_id,access_token');
          if (allErr) throw new Error(allErr.message);
          const same = (all || []).filter((r: any) => xeroUserIdFromToken(r.access_token) === uid).map((r: any) => r.location_id);
          sameLogin = same.includes(payload.loc);
          if (same.length) {
            const { error: sErr } = await sb.from('xero_connections').update(tokenSet).in('location_id', same);
            if (sErr) throw new Error(sErr.message);
          }
        } catch (e) { console.error('[xero-connect] the new token set did not reach the sites sharing this sign in:', (e as Error)?.message || e); }
      }
      const conns = await getConnections(t.access_token);
      listed = conns;
      // 2. This site. What its Xero setup was made for: the connection row, else the last
      //    organisation record, else the organisation the cached setup itself names.
      const { data: existing, error: exErr } = await sb.from('xero_connections').select('tenant_id,tenant_name').eq('location_id', payload.loc).maybeSingle();
      if (exErr) throw new Error(`Could not read the Xero connection: ${exErr.message}`);
      let record: any = null, cached: any = null;
      if (!existing) {
        record = await lastOrganisationRecord(payload.loc);
        const { data: cfg0, error: cfgErr } = await sb.from('xero_config').select('detail').eq('location_id', payload.loc).maybeSingle();
        if (cfgErr) throw new Error(`Could not read this site's Xero setup: ${cfgErr.message}`);
        cached = cfg0?.detail || null;
      }
      const prev: Org | null = previousOrganisation({ row: existing, record, detail: cached });
      // 3. Which organisation. The one of THIS sign in event when Xero named one. When it did not
      //    (every organisation already connected: Xero just says "Continue" and never asks), the
      //    site stays where its setup was made and Back Office asks which one. ServOS never
      //    guesses a move: that is how every Coffee Boy site landed on the wrong books.
      const picked = organisationForSignIn({ conns, authEventId: xeroAuthEventIdFromToken(t.access_token), previous: prev, connected: !!existing });
      // A connected site, Xero named nothing, and this sign in cannot see the site's
      // organisation (the browser was signed in to Xero as another login). NOTHING changes for
      // this site: no reset, no organisation change, no sign in note, and (step 1) no tokens
      // from another login. The screen says which login to use. Before this the site was
      // moved to whatever that login could see.
      // 7 Oct 2026 (review): when it is the SAME Xero login the site is connected with, and
      // Xero no longer lists the site's organisation for it (the app was removed from it at
      // Xero, or the login lost it), the rule is the same and nothing changes, but "use the
      // login that connected this site" is the login they just used. So it gets its own code,
      // and the screen says what happened instead.
      if (picked.otherLogin) await leaveNothingBehind(t.access_token, conns);
      if (picked.otherLogin && sameLogin) return redirect(withParam(ret, 'xero', 'org_gone'));
      if (picked.otherLogin) return redirect(withParam(ret, 'xero', 'other_login'));
      const org = picked.org;
      if (!org) return redirect(withParam(ret, 'xero', 'no_org'));
      const by = payload.uid && payload.uid !== 'service' ? payload.uid : null;
      const count = organisationChoices(conns, org.tenantId).length;
      // 4. Moving to another organisation: the site's Xero setup is reset first, so nothing
      //    chosen for the old organisation is ever posted into the new one.
      if (prev && prev.id !== org.tenantId) {
        await resetForNewOrganisation(payload.loc, prev, { id: org.tenantId, name: org.tenantName || null }, 'connect', by);
      }
      // 5. A site with no connection, and Xero did not say which organisation: auto posting
      //    waits (see noteSignIn). The note goes in AFTER the reset (the reset's own record is
      //    not the person's answer, and a record newer than the note would read as one) and
      //    BEFORE the site is stored, so the hourly job can never find the connection without
      //    it. If storing then fails there is no connection, and a note about a site with no
      //    connection does nothing.
      //    A second sign in while that hold stands (the site is connected by now, and Xero
      //    again did not say) keeps it: its note is the newest, so it must carry the hold on.
      let standing = false;
      if (existing && !picked.matched) {
        standing = autoPostHeld({ signIn: await lastSignIn(payload.loc), lastRecord: await lastOrganisationRecord(payload.loc).catch(() => null) });
      }
      const hold = signInHolds({ connected: !!existing, matched: picked.matched, standing });
      const noteFirst = hold && !existing;
      if (noteFirst) await noteSignIn(payload.loc, by, picked.matched, count, true);
      const { error: upErr } = await sb.from('xero_connections').upsert({
        location_id: payload.loc,
        tenant_id: org.tenantId,
        tenant_name: org.tenantName || null,
        ...tokenSet,
        connected_by: by,
      }, { onConflict: 'location_id' });
      if (upErr) throw new Error(`Could not store the Xero connection: ${upErr.message}`);
      // The person who signed in may now pick among every organisation the sign in covers.
      // (Written after the tokens are stored: the wider list is read with them. A hold carried
      // on from an earlier sign in is written here too: the older note holds until this one.)
      if (!noteFirst && (by || hold)) await noteSignIn(payload.loc, by, picked.matched, count, hold);
      return redirect(withParam(ret, 'xero', 'connected'));
    } catch (e) {
      console.error('[xero-connect] callback', (e as Error)?.message || e);
      if (signedIn && listed) await leaveNothingBehind(signedIn, listed);
      return redirect(withParam(ret, 'xero', 'error'));
    }
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: any = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const action = body.action;
  if (action === 'tidy') {
    if ((req.headers.get('Authorization') || '').replace('Bearer ', '').trim() !== SERVICE_ROLE || !SERVICE_ROLE) return json({ error: 'Unauthorized' }, 401);
    if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: 'Xero is not configured yet.' }, 400);
    try { return json(await tidyConnections()); }
    catch (e) { console.error('[xero-connect] tidy failed', (e as Error)?.message || e); return json({ error: 'The Xero connections could not be read.' }, 500); }
  }
  const locationId = body.locationId;
  if (!locationId) return json({ error: 'locationId required' }, 400);

  const acc = await requireAccess(req, locationId);
  if (!acc.ok) return acc.res;

  if (action === 'oauth_start') {
    if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: 'Xero is not configured yet (missing XERO_CLIENT_ID / XERO_CLIENT_SECRET).' }, 400);
    const returnUrl = (typeof body.returnUrl === 'string' && body.returnUrl.startsWith('http')) ? body.returnUrl : APP_BASE;
    // 5.12.150: "Connect Xero Payroll" asks for the payroll scopes as well (the same organisation).
    const payroll = body.payroll === true;
    const state = await signState(STATE_SECRET, { loc: locationId, ret: returnUrl, uid: acc.userId, ts: Date.now(), n: crypto.randomUUID(), ...(payroll ? { pr: 1 } : {}) });
    return json({ url: authorizeUrl(CLIENT_ID, REDIRECT_URI, state, payroll ? `${XERO_SCOPES} ${XERO_PAYROLL_SCOPES.join(' ')}` : XERO_SCOPES) });
  }

  if (action === 'status') {
    const { data: c } = await sb.from('xero_connections').select('*').eq('location_id', locationId).maybeSingle();
    const last = c ? await lastOrganisationRecord(locationId).catch(() => null) : null;
    // 3 Dec 2026: does Xero still accept this site's sign in? getValidAccessToken refreshes only
    // when the token is near its end (and rotates every site sharing it), so this costs nothing
    // most of the time. Only a refused sign in is reported; any other failure says nothing.
    let signInLost: string | null = null;
    if (c && CLIENT_ID && CLIENT_SECRET) {
      try { await getValidAccessToken(sb, locationId, CLIENT_ID, CLIENT_SECRET); }
      catch (e) { if (isSignInRefused(e)) signInLost = (e as Error).message; }
    }
    return json({ ...publicStatus(c, last && last.via !== 'disconnect' ? last : null), sign_in_lost: signInLost });
  }

  // ── organisations: every Xero organisation this site's stored sign in can see ──
  if (action === 'organisations') {
    const { data: c } = await sb.from('xero_connections').select('tenant_id, tenant_name').eq('location_id', locationId).maybeSingle();
    if (!c) return json({ connected: false, organisations: [] });
    // lookupError, not error: the screen must still show where the site posts when Xero cannot
    // be asked, and must not then say this is the only organisation (it does not know).
    const own = [{ tenantId: c.tenant_id, tenantName: c.tenant_name || c.tenant_id, current: true }];
    try {
      const company = await companyOrganisations(locationId);
      const { accessToken } = await getValidAccessToken(sb, locationId, CLIENT_ID, CLIENT_SECRET);
      const conns = await getConnections(accessToken);
      const all = organisationChoices(conns, c.tenant_id);
      // The note is read for ServOS staff too (7 Oct 2026): they already see every organisation,
      // but the question was never put to them, so a super admin who signed in was never asked.
      const signIn = await lastSignIn(locationId);
      const justSignedIn = signInGrantFresh(signIn, acc.userId);
      const seeAll = acc.isSuper || justSignedIn;
      const organisations = allowedOrganisations(all, company.tenantIds, c.tenant_id, seeAll);
      // The site's last organisation record says whether the question was answered since. A
      // record that cannot be read counts as not answered: asking once more is the safe side.
      const lastRecord = signIn ? await lastOrganisationRecord(locationId).catch(() => null) : null;
      // ask: this person has just signed in, Xero did not say which organisation, and they have
      // not picked one since. held: the hourly job is waiting for that pick (autoPostHeld).
      return json({
        connected: true, current: c.tenant_id, siteName: company.siteName, organisations: organisations.length ? organisations : own,
        others: all.length - organisations.length,
        ask: shouldAskWhichOrganisation({ signIn, userId: acc.userId, lastRecord, organisationCount: all.length }),
        held: autoPostHeld({ signIn, lastRecord }),
      });
    } catch (e) {
      return json({ connected: true, current: c.tenant_id, organisations: own, lookupError: (e as Error)?.message || String(e) });
    }
  }

  // ── set_organisation: post this site's sales to another organisation the same sign in can see ──
  // The stored tokens are the Xero user's, so they reach every organisation that user has
  // connected; only this site's organisation changes, and it keeps sharing the one token set
  // with its old siblings (xero.ts rotates by refresh token, on any organisation). The site's
  // Xero setup is reset FIRST (resetForNewOrganisation), then the organisation is changed.
  // Days already posted stay in the old organisation's books and stay posted in the log.
  if (action === 'set_organisation') {
    const tenantId = String(body.tenantId || '').trim();
    if (!tenantId) return json({ error: 'tenantId required' }, 400);
    const { data: c } = await sb.from('xero_connections').select('tenant_id, tenant_name').eq('location_id', locationId).maybeSingle();
    if (!c) return json({ error: 'This site is not connected to Xero.' }, 400);
    if (c.tenant_id === tenantId) return json({ ok: true, unchanged: true, tenant_id: c.tenant_id, tenant_name: c.tenant_name });
    try {
      const { accessToken } = await getValidAccessToken(sb, locationId, CLIENT_ID, CLIENT_SECRET);
      const conns = await getConnections(accessToken);
      const company = await companyOrganisations(locationId);
      const seeAll = acc.isSuper || signInGrantFresh(await lastSignIn(locationId), acc.userId);
      const org = allowedOrganisations(organisationChoices(conns, c.tenant_id), company.tenantIds, c.tenant_id, seeAll).find((o) => o.tenantId === tenantId);
      if (!org) return json({ error: 'That organisation cannot be chosen for this site right now. Press "Sign in to Xero" first, then pick it here within half an hour.' }, 400);
      const res = await resetForNewOrganisation(locationId, { id: c.tenant_id, name: c.tenant_name }, { id: org.tenantId, name: org.tenantName }, 'picker', acc.userId === 'service' ? null : acc.userId);
      const { error: uErr } = await sb.from('xero_connections').update({ tenant_id: org.tenantId, tenant_name: org.tenantName }).eq('location_id', locationId);
      if (uErr) return json({ error: `This site's Xero setup was cleared, but the organisation could not be changed: ${uErr.message}. Press again.` }, 500);
      return json({ ok: true, tenant_id: org.tenantId, tenant_name: org.tenantName, previous: c.tenant_name || c.tenant_id, autoTurnedOff: res.autoTurnedOff, postMode: res.postMode, siteName: company.siteName });
    } catch (e) {
      return json({ error: (e as Error)?.message || String(e) }, 502);
    }
  }

  if (action === 'disconnect') {
    const { data: c } = await sb.from('xero_connections').select('*').eq('location_id', locationId).maybeSingle();
    let shared = 0;
    if (c) {
      // Another venue on the same Xero organisation still posts through this connection: only
      // this venue's copy is removed. Otherwise revoke at Xero too (best effort).
      const { data: others } = await sb.from('xero_connections').select('location_id').eq('tenant_id', c.tenant_id).neq('location_id', locationId);
      shared = (others || []).length;
      if (!shared) {
        try {
          const conns = await getConnections(c.access_token);
          const match = conns.find((x: any) => x.tenantId === c.tenant_id);
          if (match?.id) await fetch(`https://api.xero.com/connections/${match.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${c.access_token}` } });
        } catch { /* token may be stale; still drop our copy */ }
      }
      // Which organisation this site's Xero setup was made for, kept for when it connects again
      // (to another one = the setup is reset). Best effort: a failed note never blocks a disconnect.
      await logOrganisation(locationId, { via: 'disconnect', by: acc.userId === 'service' ? null : acc.userId, tenant_id: c.tenant_id, tenant_name: c.tenant_name }).catch((e) => console.warn('[xero-connect] organisation note', (e as Error)?.message || e));
      await sb.from('xero_connections').delete().eq('location_id', locationId);
    }
    return json({ ok: true, connected: false, keptForOtherSites: shared });
  }

  return json({ error: 'Unknown action' }, 400);
});
