// supabase/functions/qbo-config/index.ts
//
// QuickBooks Online, slice 1 (5.12.131) and D1 (5.12.137): a site's Setup.
//   POST { action, locationId }:
//     options        -> the company's accounts and Locations, its settings (Track locations, sales
//                       tax on, close date), the payment methods this site takes, its menu
//                       categories with 14 days of sales, the site's choices and what is still
//                       missing (D1: the site's currency must be the company's; a second site on
//                       the company needs Track locations; every line needs an account)
//     save           { mapping, qboLocationId } -> checked against QuickBooks, then saved (ids only)
//     make_accounts  -> finds or makes the ServOS accounts and fills only the EMPTY rows
//     make_location  -> finds or makes a Location with the site's name and chooses it
//     run_tests      -> 5.12.134: posts the US model's test records into a TEST company only
//                       (refused on a live company) and returns what passed; last_tests reads the last run
// Nothing here posts a sale: that is slice 2 (qbo-sales).
//
// Deploy with --no-verify-jwt (the function checks the caller itself).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { checkTenders, MONEY_KINDS } from '../_shared/accountingDay.js';
import { buildGroupedDay, makeGroupResolver } from '../_shared/accountingGroups.js';
import { venueClock, venueTaxRates, venueCategories, salesRows } from '../_shared/accountingData.ts';
import {
  ACCOUNT_ROLES, TENDER_ALLOW, CATEGORY_ALLOW, slimAccount, slimDepartment, cleanMapping, fillFromMade, accountsToMake, setupGaps,
  suggestLocation, locationNameFor, validAccountName, publicConnection, resolverMapping, closeDateOf, tenderDefault, sandboxCurrencyNote,
} from '../_shared/qboPlan.js';
import { accessFor, qboApi, qboQueryAll, companyFacts, QboError } from '../_shared/qbo.ts';
import { runSandboxTests } from '../_shared/qboSandboxTests.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
// The platform database holds each site's currency and time zone (venueClock), as for Xero.
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });

async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string | null } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  if (token === SERVICE_ROLE) return { ok: true, userId: null };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false, res: json({ error: 'No access to this site' }, 403) };
  return { ok: true, userId: user.id };
}

// The payment methods this site has taken, read through the same tender rules as Xero
// (loyalty and promo credit are never money). Newest 2,000 checks.
async function paymentMethods(locationId: string): Promise<Record<string, string>> {
  const q = (cols: string) => sb.from('closed_checks').select(cols).eq('location_id', locationId).order('closed_at', { ascending: false }).limit(2000);
  let { data, error } = await q('payment_method,method,total,tip,gift_card,payment_intents,source,loyalty,tenders');
  if (error) ({ data } = await q('payment_method,method,total,tip,gift_card,payment_intents,source,loyalty'));
  const kinds: Record<string, string> = {};
  for (const r of (data || [])) {
    for (const t of checkTenders(r).tenders) {
      // 5.12.140: a method that never took money (Void, 0.00) is not a payment to set up.
      if (!MONEY_KINDS.has(t.kind) || kinds[t.method] || !(t.amount || t.tip) || t.method === 'void') continue;
      kinds[t.method] = t.kind;
    }
  }
  // A site with no sales yet still sets up card and cash.
  if (!Object.keys(kinds).length) { kinds.card = 'card'; kinds.cash = 'cash'; }
  return Object.fromEntries(Object.entries(kinds).slice(0, 30));
}

// D1: the site's menu categories with the last 14 days of sales (before discounts), the way the
// daily entry will split them. A category with no account of its own posts to Sales (everything else).
async function salesCategories(locationId: string, mapping: any, venue: any) {
  const toMs = Date.now();
  const fromMs = toMs - 14 * 86400000;
  const day = { ymd: 'last-14-days', fromMs, toMs, fromIso: new Date(fromMs).toISOString(), toIso: new Date(toMs).toISOString() };
  const [rows, taxRates] = await Promise.all([salesRows(sb, locationId, day.fromIso, day.toIso, true), venueTaxRates(sb, locationId)]);
  const categories = await venueCategories(sb, locationId, rows);
  const resolver = makeGroupResolver(resolverMapping(mapping), categories);
  const grouped = buildGroupedDay({ day, saleRows: rows, refundRows: [], venue, taxRates, resolver });
  const sold = grouped.groups.categories || {};
  const list = categories.filter((c: any) => c.local !== false).map((c: any) => ({
    id: String(c.id), label: c.label || 'Category', parentId: c.parent_id ? String(c.parent_id) : null, sales: (sold[c.id]?.goods || 0) / 100,
  })).sort((a: any, b: any) => b.sales - a.sales || String(a.label).localeCompare(String(b.label)));
  return { list: list.slice(0, 1500), noCategory: (sold['(none)']?.goods || 0) / 100, total: grouped.groups.goodsTotal / 100 };
}

// D1: the facts the readiness rules need beside the link: the site's currency and how many other
// sites post to this company.
async function readinessCtx(locationId: string, link: any, conn: any) {
  const [venue, { count }] = await Promise.all([
    venueClock(platform, locationId).catch(() => ({ timezone: 'UTC', dayStart: '00:00', currency: '', found: false })),
    sb.from('qbo_site_links').select('location_id', { count: 'exact', head: true }).eq('connection_id', link.connection_id).neq('location_id', locationId),
  ]);
  return { venue, ctx: { siteCurrency: venue.found ? venue.currency : null, homeCurrency: conn.home_currency || null, sharedSites: count || 0, sandbox: conn.environment === 'sandbox' } };
}

async function siteLink(locationId: string) {
  const { data: link, error } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site's QuickBooks setup: ${error.message}`);
  if (!link?.connection_id) throw new QboError('This site is not connected to QuickBooks.', { status: 400 });
  return link;
}

async function logEvent(locationId: string, realmId: string | null, kind: string, detail: Record<string, unknown>, tid: string | null = null) {
  const at = new Date().toISOString();
  await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind, ref_id: `${at}-${crypto.randomUUID().slice(0, 8)}`, status: 'ok', intuit_tid: tid, detail: { ...detail, at }, updated_at: at });
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const block = await secondStepRefusal(req); if (block) return block;
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const locationId = String(body.locationId || '');
  if (!locationId) return json({ error: 'locationId required' }, 400);
  const acc = await requireAccess(req, locationId);
  if (!acc.ok) return acc.res;

  try {
    const link = await siteLink(locationId);
    const { token, conn } = await accessFor(sb, link.connection_id);
    const { data: site } = await sb.from('locations').select('id,name,org_id').eq('id', locationId).maybeSingle();
    // D5: the company's stock categories (Purchasing), for a cost account each on Supplier bills.
    const stockCategories = async () => {
      if (!site?.org_id) return [];
      const { data } = await sb.from('stock_co_categories').select('id,name,archived_at,sort_order').eq('org_id', site.org_id).is('archived_at', null).order('sort_order').limit(500);
      return (data || []).map((c: any) => ({ id: String(c.id), name: c.name || 'Category' }));
    };

    const loadAccounts = async () => (await qboQueryAll(conn, token, 'Account', 'Active = true')).map(slimAccount);

    if (body.action === 'options') {
      const [accounts, departments, facts, methods, rc] = await Promise.all([
        loadAccounts(),
        qboQueryAll(conn, token, 'Department').then((r) => r.map(slimDepartment)).catch(() => []),
        companyFacts(conn, token),
        paymentMethods(locationId),
        readinessCtx(locationId, link, conn),
      ]);
      const [cats, stockCats] = await Promise.all([
        salesCategories(locationId, link.mapping || {}, rc.venue).catch((e) => ({ list: [], noCategory: 0, total: 0, error: (e as Error).message })),
        stockCategories().catch(() => []),
      ]);
      return json({
        connection: publicConnection(conn),
        site: { id: site?.id, name: site?.name },
        prefs: facts.prefs,
        accounts,
        roles: ACCOUNT_ROLES.map((r) => ({ key: r.key, label: r.label, name: r.name, allow: r.allow, why: r.why, make: r.make !== false, optional: !!r.optional })),
        tenderAllow: TENDER_ALLOW,
        categoryAllow: CATEGORY_ALLOW,
        methods,
        tenderNames: Object.fromEntries(Object.entries(methods).map(([m, k]) => { const d = tenderDefault(m, k); return [m, d.name || null]; })),
        categories: cats,
        stockCategories: stockCats,
        costAllow: ['Cost of Goods Sold', 'Expense', 'Other Expense'],
        siteCurrency: rc.ctx.siteCurrency,
        sharedSites: rc.ctx.sharedSites,
        closeDate: closeDateOf(facts.prefs),
        currencyNote: sandboxCurrencyNote(rc.ctx),
        departments: departments.filter((d: any) => d.active),
        suggestedLocation: suggestLocation(site?.name, departments),
        locationName: locationNameFor(site?.name),
        link: { qboLocationId: link.qbo_location_id, qboLocationName: link.qbo_location_name, mapping: link.mapping || {} },
        gaps: setupGaps(link, Object.keys(methods), facts.prefs, rc.ctx),
      });
    }

    if (body.action === 'save') {
      const [accounts, departments, facts, methods, rc, catRows] = await Promise.all([
        loadAccounts(),
        qboQueryAll(conn, token, 'Department').then((r) => r.map(slimDepartment)).catch(() => []),
        companyFacts(conn, token),
        paymentMethods(locationId),
        readinessCtx(locationId, link, conn),
        sb.from('menu_categories').select('id,label').eq('location_id', locationId).limit(5000),
      ]);
      const catNames: Record<string, string> = Object.fromEntries((catRows.data || []).map((c: any) => [String(c.id), c.label || 'Category']));
      const stockCats = await stockCategories();
      for (const c of stockCats) catNames[`stock:${c.id}`] = c.name;
      // Only this site's own menu categories, and its company's stock categories, may be given an account.
      const sent = body.mapping || {};
      const catsIn = Object.fromEntries(Object.entries(sent.categories || {}).filter(([id]) => catNames[id]));
      const stockIn = Object.fromEntries(Object.entries(sent.bills?.categories || {}).filter(([id]) => catNames[`stock:${id}`]));
      const { mapping, errors } = cleanMapping({ ...sent, categories: catsIn, bills: { ...(sent.bills || {}), categories: stockIn } }, accounts, catNames);
      let qboLocationId: string | null = null, qboLocationName: string | null = null;
      if (body.qboLocationId) {
        const d = departments.find((x: any) => x.id === String(body.qboLocationId) && x.active);
        if (!d) errors.push('That Location is not in QuickBooks any more (or is inactive).');
        else { qboLocationId = d.id; qboLocationName = d.fullName; }
      }
      if (errors.length) return json({ error: errors.join(' '), errors }, 400);
      const next = { ...link, mapping, qbo_location_id: qboLocationId, qbo_location_name: qboLocationName };
      const { error } = await sb.from('qbo_site_links').update({ mapping, qbo_location_id: qboLocationId, qbo_location_name: qboLocationName, updated_at: new Date().toISOString() }).eq('location_id', locationId);
      if (error) throw new Error(error.message);
      await logEvent(locationId, conn.realm_id, 'setup_saved', { by: acc.userId, mapping, qbo_location_id: qboLocationId });
      return json({ ok: true, mapping, gaps: setupGaps(next, Object.keys(methods), facts.prefs, rc.ctx) });
    }

    if (body.action === 'make_accounts') {
      const methods = await paymentMethods(locationId);
      const all = await qboQueryAll(conn, token, 'Account', 'Active IN (true, false)');
      const made: Record<string, string> = {};
      const created: string[] = [], found: string[] = [], problems: string[] = [];
      let tid: string | null = null;
      for (const want of accountsToMake(methods)) {
        if (!validAccountName(want.name)) { problems.push(`${want.name}: not a name QuickBooks takes.`); continue; }
        const same = all.find((a: any) => String(a.Name).toLowerCase() === want.name.toLowerCase() && !a.ParentRef);
        if (same && same.Active !== false) {
          if (same.AccountType !== want.type) { problems.push(`${want.name} is in QuickBooks as a ${same.AccountType} account; ServOS needs ${want.type}. Rename it in QuickBooks, or choose an account below.`); continue; }
          made[want.key] = String(same.Id); found.push(want.name); continue;
        }
        if (same) { problems.push(`${want.name} is inactive in QuickBooks. Make it active there, then press again.`); continue; }
        try {
          const r = await qboApi(conn, token, '/account', { method: 'POST', body: { Name: want.name, AccountType: want.type, AccountSubType: want.sub }, requestId: `acc-${conn.realm_id}-${want.key}`.slice(0, 50) });
          tid = r._tid || tid;
          if (r?.Account?.Id) { made[want.key] = String(r.Account.Id); created.push(want.name); }
        } catch (e) { problems.push(`${want.name}: ${(e as Error).message}`); }
      }
      const mapping = fillFromMade(link.mapping || {}, made, methods);
      const { error } = await sb.from('qbo_site_links').update({ mapping, updated_at: new Date().toISOString() }).eq('location_id', locationId);
      if (error) throw new Error(error.message);
      await logEvent(locationId, conn.realm_id, 'accounts_made', { by: acc.userId, created, found, problems }, tid);
      return json({ ok: true, created, found, problems, mapping });
    }

    if (body.action === 'make_location') {
      const name = locationNameFor(site?.name);
      const facts = await companyFacts(conn, token);
      if (!facts.prefs.trackLocations) return json({ error: `Track locations is off in this QuickBooks company. Turn it on in QuickBooks settings first (it needs QuickBooks Plus or Advanced).` }, 400);
      const hit = await qboQueryAll(conn, token, 'Department', `Name = '${q(name)}'`);
      let dep = hit[0] || null, createdLoc = false;
      if (dep && dep.Active === false) return json({ error: `${name} is inactive in QuickBooks. Make it active there, then press again.` }, 400);
      if (!dep) {
        const r = await qboApi(conn, token, '/department', { method: 'POST', body: { Name: name }, requestId: `dep-${conn.realm_id}-${locationId}`.slice(0, 50) });
        dep = r?.Department; createdLoc = true;
      }
      if (!dep?.Id) throw new Error('QuickBooks did not return the Location.');
      const d = slimDepartment(dep);
      const { error } = await sb.from('qbo_site_links').update({ qbo_location_id: d.id, qbo_location_name: d.fullName, updated_at: new Date().toISOString() }).eq('location_id', locationId);
      if (error) throw new Error(error.message);
      await logEvent(locationId, conn.realm_id, 'location_made', { by: acc.userId, id: d.id, name: d.fullName, created: createdLoc });
      return json({ ok: true, location: d, created: createdLoc });
    }

    if (body.action === 'run_tests') {
      if (conn.environment !== 'sandbox') return json({ error: 'Tests only run on a QuickBooks test company (sandbox), never on a live company.' }, 400);
      const runId = String(Date.now()).slice(-6);
      const out = await runSandboxTests(conn, token, runId);
      const at = new Date().toISOString();
      await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: conn.realm_id, kind: 'sandbox_tests', ref_id: `${at}-${runId}`, status: out.results.some((r: any) => r.pass === false) ? 'error' : 'ok', detail: { by: acc.userId, run: runId, results: out.results, csv: out.csv, company: conn.company_name, at }, updated_at: at });
      return json({ ok: true, run: runId, at, results: out.results, csv: out.csv });
    }

    if (body.action === 'last_tests') {
      const { data } = await sb.from('qbo_sync_log').select('detail,created_at').eq('location_id', locationId).eq('kind', 'sandbox_tests').order('created_at', { ascending: false }).limit(1).maybeSingle();
      return json({ ok: true, last: data?.detail || null });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    const qe = e instanceof QboError ? e : null;
    return json({ error: (e as Error).message || 'QuickBooks request failed', reconnect: qe?.reconnect || false, tid: qe?.tid || null }, qe?.status && qe.status < 500 ? qe.status : 500);
  }
});
