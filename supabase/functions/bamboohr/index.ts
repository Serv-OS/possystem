// supabase/functions/bamboohr/index.ts  (5.12.338, the BambooHR link)
//
// ServOS keeps BambooHR up to date, ONE WAY: main position, location and pay (dated), other sites
// (the "ServOS positions" table HR adds), approved time off and signed onboarding documents.
// Spec: Google Doc "BambooHR link: spec (22 Dec 2026)". Rules: _shared/bamboohrPlan.js (tested).
// Calls to BambooHR: _shared/bamboohrApi.js.
//
// One connection per ServOS company (bamboohr_connections). The API key is in the vault, read and
// written only here (bamboohr_key_get / put / drop, service role). The browser never sees it.
//
// Modes: off (nothing), preview (reads BambooHR and lists what it WOULD send; writes nothing),
// on (sends). A new connection starts in preview, so a live BambooHR is never written to until a
// person chooses On. Time off is only ever sent if it was approved on or after the day On was chosen.
//
//   POST { action, locationId, ... } from Back Office (any site of the company; second step applies)
//     status          the connection, the people and the last 60 log lines
//     connect         { domain, apiKey }  checks the key with BambooHR, then keeps it (preview)
//     lists           BambooHR's time off types, file folders, locations, job titles, positions
//                     table and employees; ServOS's sites and positions (for the matches)
//     save_mapping    { mapping }
//     set_mode        { mode: off | preview | on }
//     pair            { personKey, bambooId | '' }  '' = not in BambooHR: never matched by itself
//     create_employee { personKey }  adds the person to BambooHR (On only)
//     run             check this company now          resend { personKey }  in_bamboo { personKey } (HR found a cut off send in BambooHR)
//     send_one        { personKey }  sends this one person now, even in Preview (to try the link)
//     disconnect      removes the key and the connection (matches and what was sent are kept)
//   POST { action: 'run' } from pg_cron with header x-cron-key (bamboohr_cron_ok), or the service role:
//     every company with someone waiting.
// Deploy with --no-verify-jwt (pg_cron posts with its key; Back Office calls are checked here).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { cronAccess } from '../_shared/stockNotifyRules.js';
import { buildSignedPdf } from '../_shared/signedCopy.ts';
import {
  BambooError, bambooClient, readEmployees, readLists, readTables, readTimeOffTypes, readFileCategories,
  readRows, addRow, changeRow, addTimeOff, cancelTimeOff, uploadFile, createEmployee, readSupervisorId, answeredNo, readEveryone,
} from '../_shared/bamboohrApi.js';
import {
  LEAVE_TYPES, MODES, norm, companyDomain, groupPeople, splitName, suggestMatch, personJobs, payEffectiveDate,
  jobInfoPlan, compensationPlan, findPositionsTable, otherSitesPlan, timeOffPlan, documentsPlan,
  timeOffPrintFor, planPrint, retryDelayMinutes,
  autoAddDecision, autoAddClash, leaverPlan, rehirePlan, LEFT_NOTE,
} from '../_shared/bamboohrPlan.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-second-step, x-cron-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const words = (e: any) => { const m = String(e?.message || e); return m.length > 300 ? `${m.slice(0, 300)}...` : m; };
const RUN_BUDGET_MS = 100_000;
const MAX_PEOPLE_PER_RUN = 40;

function localToday(tz: string | null | undefined, at: Date = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  catch { return at.toISOString().slice(0, 10); }
}

// ── WHO IS ASKING ────────────────────────────────────────────────────────────────────────────
async function requireAccess(req: Request, locationId: string) {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false as const, res: json({ error: 'Unauthorized' }, 401) };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false as const, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }, { data: loc }] = await Promise.all([
    sb.from('user_locations').select('location_id, role').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role, org_id').eq('id', user.id).maybeSingle(),
    sb.from('locations').select('id, org_id').eq('id', locationId).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false as const, res: json({ error: 'No access to this site' }, 403) };
  if (!loc?.org_id) return { ok: false as const, res: json({ error: 'This site has no company' }, 400) };
  // The link sends the whole company's pay, time off and signed contracts: the owner only.
  // The owner of ANY site in this company (most owners are linked as manager at their other sites),
  // judged by the site links, not the profile label.
  let owner = prof?.role === 'super_admin' || ul?.role === 'owner';
  if (!owner) {
    const { data: links } = await sb.from('user_locations').select('location_id, locations!inner(org_id)').eq('user_id', user.id).eq('role', 'owner').eq('locations.org_id', loc.org_id).limit(1);
    owner = !!links?.length;
  }
  if (!owner) return { ok: false as const, res: json({ error: 'Only the company owner can set up BambooHR. Sign in with the login that is owner of one of this company\'s sites.' }, 403) };
  return { ok: true as const, userId: user.id, orgId: String(loc.org_id) };
}

/** 5.12.354: an owner, admin or manager of the site (the people who may archive a leaver), or the super admin. */
async function managerOf(req: Request, locationId: string) {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false as const };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user || (user as any).is_anonymous) return { ok: false as const };
  const [{ data: ul }, { data: prof }, { data: loc }] = await Promise.all([
    sb.from('user_locations').select('role').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
    sb.from('locations').select('org_id').eq('id', locationId).maybeSingle(),
  ]);
  if (!loc?.org_id) return { ok: false as const };
  const ok = prof?.role === 'super_admin' || ['owner', 'admin', 'manager'].includes(String(ul?.role || '').toLowerCase());
  return ok ? { ok: true as const, orgId: String(loc.org_id) } : { ok: false as const };
}

// ── READING SERVOS ───────────────────────────────────────────────────────────────────────────
async function allRows(build: (from: number, to: number) => any) {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// 5.12.354: leaver_type and leaver_reason (20270214a) are read when the columns exist; before that SQL
// has run the link works exactly as before (no type or reason of the person's own).
const STAFF_SEL = 'id, person_id, location_id, name, email, role_key, contract_type, rate_override, salary_annual, status, start_date, primary_venue_id, created_at, leaver_date';
const missingLeaverCols = (e: unknown) => /leaver_(type|reason)|42703|PGRST204/i.test(String((e as any)?.message || e || ''));
async function staffRows(locIds: string[]) {
  const read = (cols: string) => allRows((a, b) => sb.from('wf_staff').select(cols).in('location_id', locIds).order('id').range(a, b));
  try { return await read(`${STAFF_SEL}, leaver_type, leaver_reason`); }
  catch (e) { if (missingLeaverCols(e)) return await read(STAFF_SEL); throw e; }
}

async function companyContext(orgId: string) {
  const { data: locs, error } = await sb.from('locations').select('id, name, currency, timezone').eq('org_id', orgId);
  if (error) throw new Error(`Could not read the company's sites: ${error.message}`);
  const locIds = (locs || []).map((l: any) => l.id);
  const siteNames: Record<string, string> = {}, tz: Record<string, string> = {}, currency: Record<string, string> = {};
  (locs || []).forEach((l: any) => { siteNames[l.id] = l.name || ''; tz[l.id] = l.timezone || 'UTC'; currency[l.id] = String(l.currency || 'USD').toUpperCase(); });
  if (!locIds.length) return { locs: [], siteNames, tz, currency, people: [] as any[], byKey: new Map(), rolesByLoc: {}, changes: [] as any[] };
  const [staff, roles, changes] = await Promise.all([
    staffRows(locIds),
    allRows((a, b) => sb.from('wf_roles').select('location_id, key, label, base_rate, salary_annual').in('location_id', locIds).order('id').range(a, b)),
    allRows((a, b) => sb.from('wf_rate_changes').select('target_kind, staff_id, role_key, location_id, effective_from, status, new_rate, new_salary_annual').eq('status', 'applied').in('location_id', locIds).order('id').range(a, b)),
  ]);
  const rolesByLoc: Record<string, Record<string, any>> = {};
  roles.forEach((r: any) => { (rolesByLoc[r.location_id] ||= {})[r.key] = r; });
  const people = groupPeople(staff);
  return { locs: locs || [], siteNames, tz, currency, people, byKey: new Map(people.map((p: any) => [p.key, p])), rolesByLoc, changes };
}

async function connectionOf(orgId: string) {
  const { data, error } = await sb.from('bamboohr_connections').select('*').eq('org_id', orgId).maybeSingle();
  if (error) throw new Error(`Could not read the BambooHR connection: ${error.message}`);
  return data || null;
}
const live = (conn: any) => !!conn && !conn.disconnected_at;

async function clientFor(conn: any) {
  const { data: key, error } = await sb.rpc('bamboohr_key_get', { p_org: conn.org_id });
  if (error) throw new Error(`Could not read the BambooHR key: ${error.message}`);
  if (!key) throw new Error('No BambooHR key is saved. Connect again.');
  return bambooClient({ domain: conn.company_domain, key: String(key) });
}

async function log(orgId: string, personKey: string | null, kind: string, status: string, summary: string, detail: any = null, byUser: string | null = null) {
  const { error } = await sb.from('bamboohr_log').insert({ org_id: orgId, person_key: personKey, kind, status, summary: String(summary).slice(0, 500), detail, by_user: byUser });
  if (error) console.warn('[bamboohr] log', error.message);
}

/** People to check: the change counter goes up in the database (bamboohr_mark), so no mark is lost. */
async function mark(orgId: string, keys: string[], freshPlan = false) {
  for (let i = 0; i < keys.length; i += 500) {
    const { error } = await sb.rpc('bamboohr_mark', { p_org: orgId, p_keys: keys.slice(i, i + 500), p_fresh_plan: freshPlan });
    if (error) throw new Error(`Could not mark people to check: ${error.message}`);
  }
}
/** Everyone still working is checked (after connecting, saving matches, or switching mode). */
async function markEveryone(orgId: string, freshPlan = false) {
  const c = await companyContext(orgId);
  const keys = c.people.filter((p: any) => p.active).map((p: any) => p.key);
  // 5.12.343: and leavers whose end in BambooHR is still waiting (Preview, blocked or failed), so a
  // new match or switching On reaches them too. Leavers already ended are left alone.
  const waiting = must(await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).not('bamboo_id', 'is', null).in('status', ['preview', 'blocked', 'failed', 'confirm']).limit(5000), 'who is waiting');
  const gone = new Set(c.people.filter((p: any) => !p.active).map((p: any) => p.key));
  for (const r of waiting || []) if (gone.has(r.person_key)) keys.push(r.person_key);
  await mark(orgId, keys, freshPlan);
  return keys.length;
}

// ── SIGNED DOCUMENTS AS PDF ──────────────────────────────────────────────────────────────────
async function documentPdf(onb: any, kind: 'offer' | 'contract', person: any, ctx: any) {
  if (!onb) throw new Error('The onboarding record is gone');
  // Only a case under one of this company's own sites (the builder reads only that case's own contract file).
  if (!ctx.siteNames[onb.location_id]) throw new Error('The onboarding record is not under this company');
  return await buildSignedPdf(sb, onb, kind, person?.name || '', ctx.siteNames[onb.location_id] || '');
}

// ── ADD A PERSON TO BAMBOOHR (the Add button, and new starters by themselves: 5.12.343) ──────
/** Makes the BambooHR employee. Returns its number; throws if BambooHR said no. When the line drops
 * with no answer, looks for them by email first so they are never added twice; { unclear: true } if not found. */
async function createInBamboo(c: any, person: any): Promise<{ id: string | null; unclear?: boolean; error?: any }> {
  const { firstName, lastName } = splitName(person.name);
  try {
    return { id: await createEmployee(c, { firstName, lastName, ...(person.email ? { workEmail: person.email } : {}), ...(person.startDate ? { hireDate: person.startDate } : {}) }) };
  } catch (e) {
    if (answeredNo(e)) throw e;
    try {
      const emps = await readEmployees(c);
      const m = person.email ? emps.filter((x: any) => norm(x.workEmail) === norm(person.email) || norm(x.homeEmail) === norm(person.email)) : [];
      if (m.length === 1) return { id: String(m[0].id) };
    } catch { /* fall through */ }
    return { id: null, unclear: true, error: e };
  }
}
const UNCLEAR_ADD = 'Adding to BambooHR got no clear answer. Check BambooHR: if they are there, pick them in the list; if not, press Add to BambooHR again.';

// ── ONE PERSON ───────────────────────────────────────────────────────────────────────────────
type RunState = { employees: any[] | null; lists: any | null; tables: any[] | null; everyone?: any[] | null };
const EPOCH = '1970-01-01T00:00:00.000Z';
const must = (r: any, what: string) => { if (r?.error) throw new Error(`Could not read ${what}: ${r.error.message}`); return r.data; };

/** Hold one person for this run. The change markers never touch locked_until, so a save during a run cannot let a second run in. */
async function claimPerson(orgId: string, personKey: string) {
  const now = new Date().toISOString();
  const r = await sb.from('bamboohr_people').update({ locked_until: new Date(Date.now() + 10 * 60_000).toISOString() })
    .eq('org_id', orgId).eq('person_key', personKey).lt('locked_until', now).select('*');
  if (r.error) throw new Error(`Could not hold the person: ${r.error.message}`);
  return r.data?.[0] || null;
}

/** Mark one item as being sent BEFORE the call: only one run can, so nothing goes to BambooHR twice. */
async function claimSent(orgId: string, kind: string, ref: string, personKey: string, was: any, pending: any = null) {
  const stamp = new Date().toISOString();
  const r = was
    ? await sb.from('bamboohr_sent').update({ state: 'sending', person_key: personKey, detail: { ...(was.detail || {}), was: { state: was.state }, pending }, updated_at: stamp }).eq('org_id', orgId).eq('kind', kind).eq('ref_id', ref).eq('state', was.state).select('ref_id')
    : await sb.from('bamboohr_sent').upsert({ org_id: orgId, kind, ref_id: ref, person_key: personKey, state: 'sending', detail: { pending }, updated_at: stamp }, { onConflict: 'org_id,kind,ref_id', ignoreDuplicates: true }).select('ref_id');
  if (r.error) throw new Error(`Could not mark it as sending: ${r.error.message}`);
  return (r.data || []).length === 1;
}
/** BambooHR answered no: put the item back as it was, so the next run tries again. */
async function unclaimSent(orgId: string, kind: string, ref: string, was: any) {
  const q = was
    ? sb.from('bamboohr_sent').update({ state: was.state, detail: was.detail || {} }).eq('org_id', orgId).eq('kind', kind).eq('ref_id', ref).eq('state', 'sending')
    : sb.from('bamboohr_sent').delete().eq('org_id', orgId).eq('kind', kind).eq('ref_id', ref).eq('state', 'sending');
  const { error } = await q;
  if (error) console.warn('[bamboohr] unclaim', error.message);
}
async function recordSent(orgId: string, kind: string, ref: string, fields: Record<string, unknown>) {
  const { data, error } = await sb.from('bamboohr_sent').update({ ...fields, updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('kind', kind).eq('ref_id', ref).select('ref_id');
  if (!error && (data || []).length !== 1) throw new Error('Sent to BambooHR, but its ServOS record was changed meanwhile. Check BambooHR.');
  if (error) throw new Error(`Sent to BambooHR, but ServOS could not record it (${error.message}). It will not be sent again; check BambooHR.`);
}

/** Everything already sent for this person: by the requests and documents themselves (so a person
 * linked to another site keeps them), plus anything still under their keys (deleted requests). */
async function sentFor(orgId: string, keys: string[], refs: string[]) {
  const out = new Map<string, any>();
  const cols = 'kind, ref_id, bamboo_id, state, detail';
  for (let i = 0; i < refs.length; i += 100) {
    const rows = must(await sb.from('bamboohr_sent').select(cols).eq('org_id', orgId).in('ref_id', refs.slice(i, i + 100)).limit(1000), 'what was sent');
    (rows || []).forEach((r: any) => out.set(`${r.kind}|${r.ref_id}`, r));
  }
  const rows = await allRows((a, b) => sb.from('bamboohr_sent').select(cols).eq('org_id', orgId).in('person_key', keys).order('ref_id').range(a, b));
  rows.forEach((r: any) => out.set(`${r.kind}|${r.ref_id}`, r));
  return [...out.values()];
}

async function runPerson(conn: any, c: any, ctx: any, prow: any, st: RunState, byUser: string | null) {
  const orgId = conn.org_id;
  const mode = conn.mode;
  const mapping = conn.mapping || {};
  const person = ctx.byKey.get(prow.person_key);
  const seq = Number(prow.dirty_seq || 0);
  // Save the result and let go of the person. "Checked" (dirty false) only if no change came in meanwhile.
  const done = async (fields: Record<string, unknown>) => {
    const base = { ...fields, locked_until: EPOCH, updated_at: new Date().toISOString() };
    if (fields.dirty === false) {
      const r = await sb.from('bamboohr_people').update(base).eq('org_id', orgId).eq('person_key', prow.person_key).eq('dirty_seq', seq).select('person_key');
      if (r.error) throw new Error(`Could not save the result: ${r.error.message}`);
      if (r.data?.length) return;
      const { dirty, ...rest } = base as any;
      const r2 = await sb.from('bamboohr_people').update({ ...rest, next_try_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', prow.person_key);
      if (r2.error) throw new Error(`Could not save the result: ${r2.error.message}`);
      return;
    }
    const r = await sb.from('bamboohr_people').update(base).eq('org_id', orgId).eq('person_key', prow.person_key);
    if (r.error) throw new Error(`Could not save the result: ${r.error.message}`);
  };
  if (!person) return done({ status: 'leaver', dirty: false, note: 'Not in ServOS now: not sent' });
  if (!person.active) return runLeaver(conn, c, ctx, prow, st, byUser, person, done);

  // Which BambooHR employee? The saved match; else one carried over from before the person was
  // linked across sites; else by email, then by a unique full name (which must be confirmed).
  let bambooId = prow.bamboo_id ? String(prow.bamboo_id) : null;
  let matchedBy = prow.matched_by || null;
  if (!bambooId && !prow.matched_by) {
    const ids = person.records.map((r: any) => String(r.id));
    const old = must(await sb.from('bamboohr_people').select('person_key, bamboo_id, matched_by').eq('org_id', orgId).in('person_key', ids).not('bamboo_id', 'is', null).limit(1), 'earlier matches');
    if (old?.[0]?.bamboo_id && old[0].person_key !== prow.person_key) {
      must(await sb.from('bamboohr_people').update({ bamboo_id: null, matched_by: null }).eq('org_id', orgId).eq('person_key', old[0].person_key), 'earlier matches');
      bambooId = String(old[0].bamboo_id); matchedBy = old[0].matched_by || 'hand';
      must(await sb.from('bamboohr_people').update({ bamboo_id: bambooId, matched_by: matchedBy }).eq('org_id', orgId).eq('person_key', prow.person_key), 'the match');
    } else if ((must(await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).in('person_key', ids).neq('person_key', prow.person_key).is('bamboo_id', null).eq('matched_by', 'hand').eq('note', 'Not in BambooHR (chosen by hand)').limit(1), 'earlier matches') || []).length) {
      // 5.12.343: HR chose "Not in BambooHR" for one of their records before they were linked across sites: keep that choice.
      matchedBy = 'hand';
      must(await sb.from('bamboohr_people').update({ matched_by: 'hand' }).eq('org_id', orgId).eq('person_key', prow.person_key).is('bamboo_id', null), 'the match');
    } else {
      st.employees ||= await readEmployees(c);
      const takenRows = await allRows((a, b) => sb.from('bamboohr_people').select('bamboo_id').eq('org_id', orgId).not('bamboo_id', 'is', null).order('bamboo_id').range(a, b));
      const taken = new Set(takenRows.map((r: any) => String(r.bamboo_id)));
      const m = suggestMatch(person, st.employees, taken);
      if (m) {
        const r = await sb.from('bamboohr_people').update({ bamboo_id: m.id, matched_by: m.by }).eq('org_id', orgId).eq('person_key', prow.person_key).is('bamboo_id', null).is('matched_by', null).select('person_key');
        if (r.error) throw new Error(`Could not save the match: ${r.error.message}`);
        if (!r.data?.length) throw new Error('The match was changed while checking. It is checked again shortly.');
        bambooId = m.id; matchedBy = m.by;
      }
    }
  }
  if (!bambooId && !matchedBy) {
    // 5.12.343: a new starter (first added to ServOS after sending went On) is added to BambooHR by
    // themselves, after a short wait for a match. Everyone else is picked or added by hand.
    // An add that got no clear answer (or was not saved) waits for HR: never tried again by itself.
    if (/^(Adding to BambooHR got no clear answer|Added to BambooHR \(employee|BambooHR already has|Another ServOS record)/.test(String(prow.note || '')) && prow.status === 'blocked') {
      return done({ status: 'blocked', dirty: false, note: prow.note });
    }
    const goLiveDate = conn.go_live_at ? localToday(main0Tz(person, ctx), new Date(conn.go_live_at)) : null;
    const decide = mode === 'on' ? autoAddDecision(person, { autoAdd: mapping.autoAdd !== false, goLiveAt: conn.go_live_at, goLiveDate }) : { no: 'mode' };
    if ('wait' in decide) return done({ status: 'new', dirty: true, next_try_at: decide.wait, note: 'New starter: added to BambooHR shortly if no BambooHR match is found' });
    if ('add' in decide) {
      st.everyone ||= await readEveryone(c);
      const clash = autoAddClash(person, st.everyone, ctx.people);
      if (clash) {
        await log(orgId, prow.person_key, 'plan', 'blocked', `${person.name}: not added to BambooHR. ${clash}`, null, byUser);
        return done({ status: 'blocked', dirty: false, note: clash });
      }
      const made = await createInBamboo(c, person);
      if (!made.id) {
        await log(orgId, prow.person_key, 'send', 'failed', `${person.name}: ${UNCLEAR_ADD}`, null, byUser);
        return done({ status: 'blocked', dirty: false, note: UNCLEAR_ADD });
      }
      const { firstName, lastName } = splitName(person.name);
      const added = { id: made.id, firstName, lastName, displayName: person.name, workEmail: person.email || null, homeEmail: null };
      st.everyone.push(added); if (st.employees) st.employees.push(added);   // a second record with this email in the same run is caught
      const r = await sb.from('bamboohr_people').update({ bamboo_id: made.id, matched_by: 'created' }).eq('org_id', orgId).eq('person_key', prow.person_key).is('bamboo_id', null).is('matched_by', null).select('person_key');
      if (r.error || !r.data?.length) {
        await log(orgId, prow.person_key, 'send', 'failed', `${person.name}: added to BambooHR as employee ${made.id}, but ServOS could not save the match. Pick them in the list.`, { bambooId: made.id }, byUser);
        return done({ status: 'blocked', dirty: false, note: `Added to BambooHR (employee ${made.id}) but the match was not saved. Pick them in the list.` });
      }
      await log(orgId, prow.person_key, 'send', 'sent', `${person.name}: added to BambooHR as a new starter`, { bambooId: made.id }, byUser);
      bambooId = made.id; matchedBy = 'created';
    }
  }
  if (!bambooId) return done({ status: 'unmatched', dirty: false, note: 'No BambooHR employee with this email or name. Pick one, or add them to BambooHR.' });

  const { main, others } = personJobs(person.records, ctx.rolesByLoc, ctx.siteNames);
  const today = localToday(main ? ctx.tz[main.locationId] : null);
  const cur = main ? ctx.currency[main.locationId] : 'USD';
  st.lists ||= await readLists(c);
  st.tables ||= await readTables(c);
  const table = findPositionsTable(st.tables);
  const [jobRows, compRows, siteRows] = await Promise.all([
    readRows(c, bambooId, 'jobInfo'), readRows(c, bambooId, 'compensation'),
    table ? readRows(c, bambooId, table.alias) : Promise.resolve([]),
  ]);

  const ops: any[] = [], blocked: string[] = [];
  const add = (r: any) => { if (!r) return; if (r.blocked) blocked.push(r.blocked); else ops.push(r); };
  add(jobInfoPlan(main, jobRows, { siteMap: mapping.sites || {}, jobMap: mapping.jobs || {}, locationOptions: st.lists.locations, jobTitleOptions: st.lists.jobTitles, today, startDate: person.startDate }));
  add(compensationPlan(main, compRows, { today, startDate: person.startDate, currency: cur, effective: main ? payEffectiveDate(main, ctx.changes, today) : null }));
  const jobOp = ops.find((o) => o.table === 'jobInfo');
  if (jobOp && !jobOp.row.reportsTo && mode === 'on') {
    const boss = await readSupervisorId(c, bambooId);
    if (boss) jobOp.row = { ...jobOp.row, reportsTo: boss };
  }
  const sites = otherSitesPlan(others, table, siteRows, { today, currency: cur });
  if (Array.isArray(sites)) sites.forEach((o: any) => ops.push({ ...o, table: table!.alias })); else add(sites);
  // 5.12.343: back at work after ServOS ended them in BambooHR (only then is their status read).
  // (read for everyone matched: a rehire must not be lost to a Preview run or a failed send in between)
  // A failed read only skips the back at work check, unless this person was just ended (then it must run).
  const justLeft = prow.status === 'leaver' || String(prow.plan_print || '').startsWith('left:');
  let esRows: any[] | null = null;
  try { esRows = await readRows(c, bambooId, 'employmentStatus'); } catch (e) { if (justLeft) throw e; }
  if (esRows) add(rehirePlan(esRows, { today, leaverStatus: mapping.leaverStatus || null }));

  const recordIds = person.records.map((r: any) => String(r.id));
  const leave = await allRows((a, b) => sb.from('wf_time_off').select('id, staff_id, type, start_date, end_date, days, deducted_hours, status, decided_at, created_at').in('staff_id', recordIds).order('id').range(a, b));
  const onbs = must(await sb.from('wf_onboarding').select('id, location_id, staff_id, meta').in('staff_id', recordIds).limit(200), 'onboarding');
  const refs = [...leave.map((r: any) => String(r.id)), ...(onbs || []).flatMap((o: any) => [`${o.id}:offer`, `${o.id}:contract`])];
  const sentRows = await sentFor(orgId, [...new Set([prow.person_key, ...recordIds])], refs);
  const sentTime: Record<string, any> = {}, sentDocs: Record<string, any> = {};
  sentRows.forEach((r: any) => { (r.kind === 'time_off' ? sentTime : sentDocs)[r.ref_id] = r; });
  const goLive = conn.go_live_at || new Date().toISOString();
  const t = timeOffPlan(leave, sentTime, mapping.timeOff || {}, goLive);
  ops.push(...t.ops); blocked.push(...t.blocked);
  const d = documentsPlan(onbs || [], sentDocs, mapping.fileCategory || null, person);
  ops.push(...d.ops); if (d.blocked) blocked.push(d.blocked);
  for (const r of sentRows) if (r.kind === 'document' && r.state === 'sending') blocked.push('A signed document may already be in BambooHR (the last send was cut off). Check BambooHR, then press Send again');
  if (matchedBy === 'name') blocked.unshift('Matched by name only: check it is the right BambooHR person, then press Confirm');

  const print = planPrint(ops, blocked);
  const fresh = print !== prow.plan_print;
  if (mode !== 'on' || matchedBy === 'name') {
    if (fresh) {
      for (const o of ops) await log(orgId, prow.person_key, 'plan', 'preview', `${person.name}: ${o.summary}`, { date: o.date || null }, byUser);
      for (const b of blocked) await log(orgId, prow.person_key, 'plan', 'blocked', `${person.name}: ${b}`, null, byUser);
    }
    const status = matchedBy === 'name' ? 'confirm' : blocked.length ? 'blocked' : 'preview';
    return done({ status, plan_print: print, dirty: false, attempts: 0, note: blocked[0] || (ops.length ? `${ops.length} change${ops.length === 1 ? '' : 's'} to send when On` : 'BambooHR already matches') });
  }

  // ON: send each change. One failure does not stop the others; the person is tried again later.
  let failed: string | null = null;
  for (const o of ops) {
    const kind = o.create || o.cancel ? 'time_off' : o.upload ? 'document' : null;
    const ref = o.create || o.cancel || o.upload || null;
    const was = kind === 'time_off' ? sentTime[ref] : kind === 'document' ? sentDocs[ref] : null;
    let claimed = false;
    try {
      if (o.table === 'employmentStatus') await addRow(c, bambooId, 'employmentStatus', o.row);
      else if ((o.table === 'jobInfo' || o.table === 'compensation') && o.change) await changeRow(c, bambooId, o.table, o.change, o.row);
      else if (o.table === 'jobInfo' || o.table === 'compensation') await addRow(c, bambooId, o.table, o.row);
      else if (o.add) await addRow(c, bambooId, o.table, o.add);
      else if (o.end) await changeRow(c, bambooId, o.table, o.end, o.row);
      else if (o.create) {
        if (!(claimed = await claimSent(orgId, 'time_off', o.create, prow.person_key, was, { print: o.print, words: o.summary.replace(/^Time off( changed)?: /, '') }))) { failed = 'Another check was sending this. It is checked again shortly.'; continue; }
        const id = await addTimeOff(c, bambooId, o.body);
        claimed = false;
        await recordSent(orgId, 'time_off', o.create, { person_key: prow.person_key, bamboo_id: id, state: 'sent', detail: { print: o.print, words: o.summary.replace(/^Time off( changed)?: /, '') } });
      } else if (o.cancel) {
        try { await cancelTimeOff(c, o.bambooId); }
        catch (e) { if (!(e instanceof BambooError && (e.status === 404 || e.status === 409))) throw e; }   // already gone or already cancelled there
        await recordSent(orgId, 'time_off', o.cancel, { state: 'cancelled' });
      } else if (o.upload) {
        const onb = (onbs || []).find((x: any) => String(x.id) === o.onboardingId);
        const bytes = await documentPdf(onb, o.kind, person, ctx);
        if (!(claimed = await claimSent(orgId, 'document', o.upload, prow.person_key, was))) { failed = 'Another check was sending this. It is checked again shortly.'; continue; }
        const id = await uploadFile(c, bambooId, { bytes, fileName: o.fileName, category: mapping.fileCategory });
        claimed = false;
        await recordSent(orgId, 'document', o.upload, { person_key: prow.person_key, bamboo_id: id, state: 'sent', detail: { fileName: o.fileName } });
      }
      await log(orgId, prow.person_key, 'send', 'sent', `${person.name}: ${o.summary}`, { date: o.date || null }, byUser);
    } catch (e) {
      // BambooHR answered no: nothing was made there, so put it back. No answer at all (the line
      // dropped): it may have been made, so it stays marked and the card asks HR to check.
      if (claimed && answeredNo(e)) await unclaimSent(orgId, kind!, ref, was);
      failed = words(e);
      await log(orgId, prow.person_key, 'send', 'failed', `${person.name}: ${o.summary}. ${failed}`, { status: (e as any)?.status ?? null, date: o.date || null }, byUser);
    }
  }
  if (fresh) for (const b of blocked) await log(orgId, prow.person_key, 'plan', 'blocked', `${person.name}: ${b}`, null, byUser);
  if (failed) {
    const attempts = Number(prow.attempts || 0) + 1;
    return done({ status: 'failed', note: failed, plan_print: null, dirty: true, attempts, next_try_at: new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString() });
  }
  return done({ status: blocked.length ? 'blocked' : 'ok', note: blocked[0] || null, plan_print: print, dirty: false, attempts: 0, ...(ops.length ? { last_sent_at: new Date().toISOString() } : {}) });
}

/** 5.12.343: a leaver. Their employment is ended in BambooHR, dated their last day, once. */
async function runLeaver(conn: any, c: any, ctx: any, prow: any, st: RunState, byUser: string | null, person: any, done: (f: Record<string, unknown>) => Promise<void>) {
  const orgId = conn.org_id, mapping = conn.mapping || {};
  if (mapping.endLeavers === false) return done({ status: 'leaver', dirty: false, note: 'Left: leavers are not sent (switched off)' });
  const bambooId = prow.bamboo_id ? String(prow.bamboo_id) : null;
  if (!bambooId) return done({ status: 'leaver', dirty: false, note: 'Left: not matched to BambooHR, so nothing was sent' });
  if (prow.matched_by === 'name') return done({ status: 'confirm', dirty: false, note: 'Left, but matched by name only: check it is the right BambooHR person, then press Confirm' });
  const tzLoc = person.records.find((r: any) => ymdOf(r.leaver_date) === person.leaverDate)?.location_id || person.records[0]?.location_id;
  const today = localToday(ctx.tz[tzLoc]);
  const print = `left:${person.leaverDate || ''}`;
  if (prow.plan_print === print && prow.status === 'leaver') return done({ status: 'leaver', dirty: false });
  st.lists ||= await readLists(c);
  const rows = await readRows(c, bambooId, 'employmentStatus');
  // Never On yet (Send now in Preview): today, so nobody who left before is ended.
  const goLiveDate = conn.go_live_at ? localToday(ctx.tz[tzLoc], new Date(conn.go_live_at)) : today;
  const plan: any = leaverPlan(person, rows, {
    today, goLiveDate, statusOptions: st.lists.employmentStatuses || [], leaverStatus: mapping.leaverStatus || null,
    terminationType: mapping.terminationType?.id || null, terminationReason: mapping.terminationReason?.id || null,
    typeOptions: st.lists.terminationTypes || [], reasonOptions: st.lists.terminationReasons || [],
  });
  if (!plan) return done({ status: 'leaver', dirty: false, plan_print: print, note: 'Left: ended in BambooHR' });
  if (plan.skip) return done({ status: 'leaver', dirty: false, plan_print: print, note: plan.skip });
  const fresh = prow.plan_print !== `${print}|${plan.blocked || 'send'}`;
  if (plan.blocked) {
    if (fresh) await log(orgId, prow.person_key, 'plan', 'blocked', `${person.name}: ${plan.blocked}`, null, byUser);
    return done({ status: 'blocked', dirty: false, plan_print: `${print}|${plan.blocked}`, note: plan.blocked });
  }
  if (conn.mode !== 'on') {
    if (fresh) await log(orgId, prow.person_key, 'plan', 'preview', `${person.name}: ${plan.summary}`, { date: plan.date }, byUser);
    return done({ status: 'preview', dirty: false, plan_print: `${print}|send`, note: '1 change to send when On' });
  }
  try {
    await addRow(c, bambooId, 'employmentStatus', plan.row);
  } catch (e) {
    const failed = words(e);
    await log(orgId, prow.person_key, 'send', 'failed', `${person.name}: ${plan.summary}. ${failed}`, { status: (e as any)?.status ?? null, date: plan.date }, byUser);
    const attempts = Number(prow.attempts || 0) + 1;
    return done({ status: 'failed', note: failed, plan_print: null, dirty: true, attempts, next_try_at: new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString() });
  }
  await log(orgId, prow.person_key, 'send', 'sent', `${person.name}: ${plan.summary}`, { date: plan.date }, byUser);
  return done({ status: 'leaver', dirty: false, plan_print: print, attempts: 0, note: `Left: ended in BambooHR, last day ${plan.date}`, last_sent_at: new Date().toISOString() });
}
const main0Tz = (person: any, ctx: any) => ctx.tz[(person.records.find((r: any) => r.status !== 'leaver') || person.records[0])?.location_id];
const ymdOf = (s: any) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

/** Check a company's waiting people (or just one). Each person is held first so two runs never send twice. */
async function runCompany(orgId: string, byUser: string | null, onlyKey: string | null = null, started = Date.now(), forceOn = false) {
  const conn = await connectionOf(orgId);
  if (!live(conn) || conn.mode === 'off') return { checked: 0 };
  const now = new Date().toISOString();
  let q = sb.from('bamboohr_people').select('person_key, attempts').eq('org_id', orgId).eq('dirty', true).lte('next_try_at', now).order('next_try_at').limit(MAX_PEOPLE_PER_RUN);
  if (onlyKey) q = q.eq('person_key', onlyKey);
  const due = must(await q, 'who is waiting');
  if (!due?.length) { await sb.from('bamboohr_connections').update({ last_run_at: now }).eq('org_id', orgId); return { checked: 0 }; }
  let c: any;
  try { c = await clientFor(conn); }
  catch (e) { await sb.from('bamboohr_connections').update({ last_error: words(e), last_error_at: now }).eq('org_id', orgId); throw e; }
  const ctx = await companyContext(orgId);
  const st: RunState = { employees: null, lists: null, tables: null, everyone: null };
  let checked = 0;
  for (const p of due) {
    if (Date.now() - started > RUN_BUDGET_MS) break;
    const claimed = await claimPerson(orgId, p.person_key);
    if (!claimed) continue;   // another run is working on this person
    // The connection as it is NOW: Off, Preview, new matches or a different BambooHR pressed during
    // this run take effect for the very next person.
    let fresh: any;
    try { fresh = await connectionOf(orgId); } catch (e) { fresh = null; }
    if (!live(fresh) || fresh.mode === 'off' || fresh.company_domain !== conn.company_domain) {
      await sb.from('bamboohr_people').update({ locked_until: EPOCH }).eq('org_id', orgId).eq('person_key', p.person_key);
      break;
    }
    // Send now (one person, while in Preview): that person is sent as if On, to try the link safely.
    const use = forceOn && onlyKey ? { ...fresh, mode: 'on' } : fresh;
    try { await runPerson(use, c, ctx, claimed, st, byUser); checked++; }
    catch (e) {
      const msg = words(e);
      const attempts = Number(p.attempts || 0) + 1;
      await sb.from('bamboohr_people').update({ status: 'failed', note: msg, attempts, locked_until: EPOCH, next_try_at: new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString(), updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', p.person_key);
      await log(orgId, p.person_key, 'check', 'failed', `${ctx.byKey.get(p.person_key)?.name || 'Someone'}: could not check. ${msg}`, { status: (e as any)?.status ?? null }, byUser);
      if (e instanceof BambooError && e.status === 401) {
        await sb.from('bamboohr_connections').update({ last_error: msg, last_error_at: new Date().toISOString() }).eq('org_id', orgId);
        break;
      }
    }
  }
  await sb.from('bamboohr_connections').update({ last_run_at: new Date().toISOString(), ...(checked ? { last_error: null } : {}) }).eq('org_id', orgId);
  return { checked };
}

// ── STATUS FOR THE CARD ──────────────────────────────────────────────────────────────────────
async function status(orgId: string) {
  const conn = await connectionOf(orgId);
  if (!live(conn)) return { connected: false };
  const [ctx, rows, sending, { data: logRows }] = await Promise.all([
    companyContext(orgId),
    allRows((a, b) => sb.from('bamboohr_people').select('person_key, bamboo_id, matched_by, status, note, dirty, last_sent_at').eq('org_id', orgId).order('person_key').range(a, b)),
    allRows((a, b) => sb.from('bamboohr_sent').select('person_key, ref_id').eq('org_id', orgId).eq('state', 'sending').order('ref_id').range(a, b)),
    sb.from('bamboohr_log').select('id, person_key, kind, status, summary, detail, created_at').eq('org_id', orgId).order('created_at', { ascending: false }).limit(60),
  ]);
  const rowBy = new Map((rows || []).map((r: any) => [r.person_key, r]));
  const cutOff = new Map<string, number>();
  for (const r of sending) cutOff.set(r.person_key, (cutOff.get(r.person_key) || 0) + 1);
  // 5.12.343: leavers show while their end in BambooHR waits, is blocked or failed.
  const people = ctx.people.filter((p: any) => p.active || ['preview', 'blocked', 'failed', 'confirm'].includes((rowBy.get(p.key) as any)?.status)).map((p: any) => {
    const r: any = rowBy.get(p.key) || {};
    const { main } = personJobs(p.records, ctx.rolesByLoc, ctx.siteNames);
    return {
      key: p.key, name: p.name, email: p.email || null, mainSite: main?.site || '', job: main?.job || '',
      sites: [...new Set(p.records.filter((x: any) => x.status !== 'leaver').map((x: any) => ctx.siteNames[x.location_id]).filter(Boolean))],
      cutOff: [...new Set([p.key, ...p.records.map((x: any) => String(x.id))])].reduce((n: number, k: string) => n + (cutOff.get(k) || 0), 0),
      left: !p.active, leaverDate: p.leaverDate || null,
      bambooId: r.bamboo_id || null, matchedBy: r.matched_by || null, status: r.status || 'new', note: r.note || null, waiting: !!r.dirty, lastSentAt: r.last_sent_at || null,
    };
  });
  return {
    connected: true,
    connection: {
      domain: conn.company_domain, mode: conn.mode, mapping: conn.mapping || {}, goLiveDate: conn.go_live_date,
      connectedAt: conn.connected_at, lastRunAt: conn.last_run_at, lastError: conn.last_error, lastErrorAt: conn.last_error_at,
    },
    people,
    log: logRows || [],
  };
}

async function lists(orgId: string) {
  const conn = await connectionOf(orgId);
  if (!live(conn)) throw new Error('Connect BambooHR first');
  const c = await clientFor(conn);
  const [types, l, tables, employees] = await Promise.all([readTimeOffTypes(c), readLists(c), readTables(c), readEmployees(c)]);
  let categories: any[] = [];
  try { categories = await readFileCategories(c, employees[0]?.id); } catch (e) { console.warn('[bamboohr] categories', words(e)); }
  const ctx = await companyContext(orgId);
  const jobs = new Set<string>();
  Object.values(ctx.rolesByLoc).forEach((m: any) => Object.values(m).forEach((r: any) => { if (r?.label) jobs.add(String(r.label)); }));
  const table = findPositionsTable(tables);
  return {
    timeOffTypes: types, fileCategories: categories, locations: l.locations, jobTitles: l.jobTitles,
    employmentStatuses: l.employmentStatuses || [], terminationTypes: l.terminationTypes || [], terminationReasons: l.terminationReasons || [],
    positionsTable: table ? { alias: table.alias, hasRate: !!table.fields.rate, hasEnd: !!table.fields.end } : null,
    employees: employees.map((e: any) => ({ id: e.id, name: e.displayName || `${e.firstName} ${e.lastName}`.trim(), email: e.workEmail || e.homeEmail || null }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name)),
    servosSites: ctx.locs.map((x: any) => ({ id: x.id, name: x.name })),
    servosJobs: [...jobs].sort((a, b) => a.localeCompare(b)),
    leaveTypes: LEAVE_TYPES,
  };
}

/** Only the shapes the rules read; nothing else is kept. */
function cleanMapping(m: any) {
  const out: any = { timeOff: {}, sites: {}, jobs: {} };
  for (const k of LEAVE_TYPES) {
    const t = m?.timeOff?.[k];
    if (t?.id) out.timeOff[k] = { id: String(t.id).slice(0, 40), units: norm(t.units) === 'days' ? 'days' : 'hours', name: String(t.name || '').slice(0, 120) };
  }
  if (m?.fileCategory) out.fileCategory = String(m.fileCategory).slice(0, 40);
  for (const [k, v] of Object.entries(m?.sites || {})) if (v) out.sites[String(k).slice(0, 60)] = String(v).slice(0, 200);
  for (const [k, v] of Object.entries(m?.jobs || {})) if (v) out.jobs[norm(k).slice(0, 200)] = String(v).slice(0, 200);
  // 5.12.343: new starters and leavers (both On unless switched off).
  if (m?.autoAdd === false) out.autoAdd = false;
  if (m?.endLeavers === false) out.endLeavers = false;
  if (m?.leaverStatus) out.leaverStatus = String(m.leaverStatus).slice(0, 120);
  for (const k of ['terminationType', 'terminationReason']) if (m?.[k]?.id) out[k] = { id: String(m[k].id).slice(0, 40), name: String(m[k].name || '').slice(0, 120) };
  return out;
}

// ── THE DOOR ─────────────────────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body.action || '');

  // pg_cron (its vault key) or the service role: every company with someone waiting.
  const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
  const cronKey = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
  if (action === 'run' && !body.locationId && (service || cronKey)) {
    const check = !service && cronKey ? await sb.rpc('bamboohr_cron_ok', { p_key: cronKey }) : null;
    const access = cronAccess({ service, key: cronKey, check: check ? { data: check.data, error: check.error } : null });
    if (!access.ok) return json({ error: access.reason }, access.status);
    const started = Date.now();
    const { data: conns, error: cErr } = await sb.from('bamboohr_connections').select('org_id, mode, last_run_at').neq('mode', 'off').limit(1000);
    if (cErr) return json({ error: cErr.message }, 500);
    const orgs = (conns || []).sort((a: any, b: any) => String(a.last_run_at || '').localeCompare(String(b.last_run_at || ''))).map((r: any) => String(r.org_id));
    const results: any[] = [];
    for (const orgId of orgs) {
      if (Date.now() - started > RUN_BUDGET_MS) break;
      try { results.push({ orgId, ...(await runCompany(orgId, null, null, started)) }); }
      catch (e) { results.push({ orgId, error: words(e) }); }
    }
    return json({ ok: true, results });
  }

  // 5.12.354: the leaver dialog (Workforce, archive) asks why someone left from the company's own BambooHR
  // termination lists. A manager of the site may read those two lists (option names only); everything
  // else here stays owner only. Not connected, Off, or BambooHR unreachable: no lists, and the screen
  // uses ServOS's built in words.
  if (action === 'leaver_options') {
    const lid = String(body.locationId || '');
    if (!lid) return json({ error: 'locationId needed' }, 400);
    const m = await managerOf(req, lid);
    if (!m.ok) return json({ error: 'No access to this site' }, 403);
    const conn = await connectionOf(m.orgId);
    if (!live(conn) || conn.mode === 'off') return json({ ok: true, connected: false, types: [], reasons: [] });
    try {
      const l = await readLists(await clientFor(conn));
      const names = (xs: any[]) => (xs || []).map((o: any) => String(o?.name || '').trim()).filter(Boolean).slice(0, 200);
      return json({ ok: true, connected: true, types: names(l.terminationTypes), reasons: names(l.terminationReasons) });
    } catch (e) {
      return json({ ok: true, connected: true, failed: words(e), types: [], reasons: [] });
    }
  }

  const locationId = String(body.locationId || '');
  if (!locationId) return json({ error: 'locationId needed' }, 400);
  const who = await requireAccess(req, locationId);
  if (!who.ok) return who.res;
  const { orgId, userId } = who;

  try {
    if (action === 'status') return json(await status(orgId));

    if (action === 'connect') {
      const domain = companyDomain(body.domain);
      if (!domain) return json({ error: 'Type the BambooHR web address, like yourcompany.bamboohr.com' }, 400);
      const key = String(body.apiKey || '').trim();
      if (key.length < 20 || /\s/.test(key)) return json({ error: 'That does not look like a BambooHR API key. Make one in BambooHR: your photo, API keys, Add new key.' }, 400);
      const c = bambooClient({ domain, key });
      try { await readTimeOffTypes(c); }
      catch (e) { return json({ error: words(e) }, 400); }
      // The row stays after Disconnect (mode off, key gone), so this knows which BambooHR it was.
      const before = await connectionOf(orgId);
      const same = before?.company_domain === domain;   // the same BambooHR with a new key keeps everything
      if (before && !same) {
        // Stop the old company first (every run re-reads this before each person), then wait for none to be held.
        const stop = await sb.from('bamboohr_connections').update({ mode: 'off', disconnected_at: before.disconnected_at || new Date().toISOString() }).eq('org_id', orgId);
        if (stop.error) return json({ error: stop.error.message }, 500);
        const putBack = () => sb.from('bamboohr_connections').update({ mode: before.mode, disconnected_at: before.disconnected_at }).eq('org_id', orgId);
        let busyNow: any[] | null;
        try { busyNow = must(await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).gt('locked_until', new Date().toISOString()).limit(1), 'running checks'); }
        catch (e) { await putBack(); throw e; }
        if (busyNow?.length) { await putBack(); return json({ error: 'A check is running right now. Try again in a minute.' }, 409); }
        // From here the old company stays Off if anything fails (safe): connecting again finishes the switch.
        // A different BambooHR company: its employee and request numbers mean other people there.
        const r1 = await sb.from('bamboohr_people').update({ bamboo_id: null, matched_by: null, plan_print: null, status: 'new', note: null }).eq('org_id', orgId);
        const r2 = await sb.from('bamboohr_sent').delete().eq('org_id', orgId);
        if (r1.error || r2.error) return json({ error: `Could not clear the old BambooHR matches, so sending is Off. Connect again. (${(r1.error || r2.error)!.message})` }, 500);
      }
      const { error: kErr } = await sb.rpc('bamboohr_key_put', { p_org: orgId, p_key: key });
      if (kErr) return json({ error: `Could not keep the key: ${kErr.message}` }, 500);
      const { error } = await sb.from('bamboohr_connections').upsert({
        org_id: orgId, company_domain: domain, mode: same && live(before) && before?.mode === 'on' ? 'on' : 'preview', mapping: same ? (before?.mapping || {}) : {}, disconnected_at: null,
        ...(same ? {} : { go_live_date: null, go_live_at: null }),
        connected_by: userId, connected_at: new Date().toISOString(), last_error: null, last_error_at: null, updated_at: new Date().toISOString(),
      }, { onConflict: 'org_id' });
      if (error) return json({ error: `Could not save the connection: ${error.message}` }, 500);
      await log(orgId, null, 'connect', 'info', `Connected to ${domain}.bamboohr.com (${same && live(before) && before?.mode === 'on' ? 'On' : 'Preview: nothing is sent yet'})`, null, userId);
      await markEveryone(orgId);
      return json({ ok: true, ...(await status(orgId)) });
    }

    const conn = await connectionOf(orgId);
    if (!live(conn)) return json({ error: 'Connect BambooHR first' }, 400);

    if (action === 'lists') return json({ ok: true, ...(await lists(orgId)) });

    if (action === 'save_mapping') {
      const mapping = cleanMapping(body.mapping || {});
      const { error } = await sb.from('bamboohr_connections').update({ mapping, updated_at: new Date().toISOString() }).eq('org_id', orgId);
      if (error) return json({ error: `Could not save: ${error.message}` }, 500);
      await log(orgId, null, 'settings', 'info', 'Matches saved', null, userId);
      await markEveryone(orgId, true);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'set_mode') {
      const mode = String(body.mode || '');
      if (!MODES.includes(mode)) return json({ error: 'mode must be off, preview or on' }, 400);
      const today = new Date().toISOString().slice(0, 10);
      const patch: any = { mode, updated_at: new Date().toISOString() };
      if (mode === 'on' && !conn.go_live_at) { patch.go_live_date = today; patch.go_live_at = new Date().toISOString(); }
      const { error } = await sb.from('bamboohr_connections').update(patch).eq('org_id', orgId);
      if (error) return json({ error: `Could not save: ${error.message}` }, 500);
      const word = mode === 'on' ? 'On: changes are sent to BambooHR' : mode === 'preview' ? 'Preview: nothing is sent' : 'Off';
      await log(orgId, null, 'settings', 'info', `Sending set to ${word}`, null, userId);
      if (mode !== 'off') await markEveryone(orgId, true);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'pair') {
      const personKey = String(body.personKey || '');
      const bambooId = body.bambooId ? String(body.bambooId) : null;
      if (!personKey) return json({ error: 'personKey needed' }, 400);
      if (bambooId) {
        const other = must(await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).eq('bamboo_id', bambooId).neq('person_key', personKey).limit(1), 'matches');
        if (other?.length) return json({ error: 'That BambooHR employee is already matched to someone else. Change that match first.' }, 409);
      }
      // 5.12.343: written only when no check holds this person (an add to BambooHR may be on its way).
      const fields = {
        bamboo_id: bambooId, matched_by: 'hand', status: bambooId ? 'new' : 'unmatched',
        note: bambooId ? null : 'Not in BambooHR (chosen by hand)', updated_at: new Date().toISOString(),
      };
      const nowIso = new Date().toISOString();
      const upd = await sb.from('bamboohr_people').update(fields).eq('org_id', orgId).eq('person_key', personKey).lt('locked_until', nowIso).select('person_key');
      let error = upd.error;
      if (!error && !upd.data?.length) {
        const there = must(await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).eq('person_key', personKey).maybeSingle(), 'the person');
        if (there) return json({ error: 'This person is being checked right now. Try again in a minute.' }, 409);
        error = (await sb.from('bamboohr_people').insert({ org_id: orgId, person_key: personKey, ...fields })).error;
      }
      if (error) return json({ error: `Could not save the match: ${error.message}` }, 500);
      if (bambooId) { await mark(orgId, [personKey], true); await runCompany(orgId, userId, personKey); }
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'create_employee') {
      if (conn.mode !== 'on') return json({ error: 'Switch sending On first. In Preview nothing is written to BambooHR.' }, 400);
      const personKey = String(body.personKey || '');
      const ctx = await companyContext(orgId);
      const person = ctx.byKey.get(personKey);
      if (!person) return json({ error: 'Person not found' }, 404);
      if (!person.active) return json({ error: 'This person has left: leavers are not added to BambooHR' }, 400);
      // Hold the person first, so a second press (or a run) cannot add them twice.
      const ensure = await sb.from('bamboohr_people').upsert({ org_id: orgId, person_key: personKey, dirty: false }, { onConflict: 'org_id,person_key', ignoreDuplicates: true });
      if (ensure.error) return json({ error: ensure.error.message }, 500);
      const held = await claimPerson(orgId, personKey);
      if (!held) return json({ error: 'This person is being checked right now. Try again in a minute.' }, 409);
      const release = () => sb.from('bamboohr_people').update({ locked_until: EPOCH }).eq('org_id', orgId).eq('person_key', personKey);
      if (held.bamboo_id) { await release(); return json({ error: 'Already matched to a BambooHR employee' }, 409); }
      const c = await clientFor(conn);
      let made: any;
      try { made = await createInBamboo(c, person); } catch (e) { await release(); throw e; }
      if (!made.id) {
        await sb.from('bamboohr_people').update({ locked_until: EPOCH, status: 'blocked', note: UNCLEAR_ADD }).eq('org_id', orgId).eq('person_key', personKey);
        throw made.error;
      }
      const id = made.id;
      const saved = await sb.from('bamboohr_people').update({ bamboo_id: id, matched_by: 'created', status: 'new', note: null, locked_until: EPOCH, updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', personKey);
      if (saved.error) {
        await log(orgId, personKey, 'send', 'failed', `${person.name}: added to BambooHR as employee ${id}, but ServOS could not save the match. Pick them in the list.`, { bambooId: id }, userId);
        return json({ error: `Added to BambooHR (employee ${id}) but the match was not saved. Pick them in the list.` }, 500);
      }
      await log(orgId, personKey, 'send', 'sent', `${person.name}: added to BambooHR`, { bambooId: id }, userId);
      await mark(orgId, [personKey], true);
      await runCompany(orgId, userId, personKey);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'resend' || action === 'send_one' || action === 'in_bamboo') {
      const personKey = String(body.personKey || '');
      const ctx = await companyContext(orgId);
      const person = ctx.byKey.get(personKey);
      if (!person) return json({ error: 'Person not found' }, 404);
      if (action !== 'send_one') {
        // Hold the person while their cut off sends are settled, so a run cannot be sending them.
        const held = await claimPerson(orgId, personKey);
        if (!held) return json({ error: 'This person is being checked right now. Try again in a minute.' }, 409);
        try {
          const recordIds = person.records.map((r: any) => String(r.id));
          const leave = await allRows((a, b) => sb.from('wf_time_off').select('id').in('staff_id', recordIds).order('id').range(a, b));
          const onbs = must(await sb.from('wf_onboarding').select('id').in('staff_id', recordIds).limit(200), 'onboarding');
          const refs = [...leave.map((r: any) => String(r.id)), ...(onbs || []).flatMap((o: any) => [`${o.id}:offer`, `${o.id}:contract`])];
          const leaveRows = await allRows((a, b) => sb.from('wf_time_off').select('id, type, start_date, end_date, days, deducted_hours, status').in('staff_id', recordIds).order('id').range(a, b));
          const reqBy = new Map(leaveRows.map((r: any) => [String(r.id), r]));
          const all = await sentFor(orgId, [...new Set([personKey, ...recordIds])], refs);
          // Send again settles cut off sends; "It is in BambooHR" also settles items HR fixed by hand.
          const rows = all.filter((r: any) => r.state === 'sending' || (action === 'in_bamboo' && r.kind === 'time_off' && r.state === 'sent' && !r.bamboo_id));
          for (const r of rows) {
            const { was, pending, ...detail } = r.detail || {};
            const req = r.kind === 'time_off' ? reqBy.get(String(r.ref_id)) : null;
            const gone = r.kind === 'time_off' && (!req || req.status !== 'approved');
            let q;
            if (action === 'in_bamboo') {
              // HR did it in BambooHR: ServOS records it as it is now. Its BambooHR number is not known,
              // so a later change or cancel asks HR to do it by hand (never a call to an old number).
              if (gone) q = sb.from('bamboohr_sent').update({ state: 'cancelled', bamboo_id: null, detail: { ...detail, confirmedByHand: true } });
              else if (r.kind === 'time_off') {
                const print = pending?.print || timeOffPrintFor(req, conn.mapping?.timeOff || {}) || detail.print || null;
                q = sb.from('bamboohr_sent').update({ state: 'sent', bamboo_id: null, detail: { ...detail, print, words: pending?.words || detail.words, confirmedByHand: true } });
              } else q = sb.from('bamboohr_sent').update({ state: 'sent', detail: { ...detail, confirmedByHand: true } });
            } else if (was) q = sb.from('bamboohr_sent').update({ state: was.state, detail });   // exactly as it was before the cut off send
            else q = sb.from('bamboohr_sent').delete();                                       // it was new: send it again
            const { error } = await q.eq('org_id', orgId).eq('kind', r.kind).eq('ref_id', r.ref_id).eq('state', r.state);
            if (error) throw new Error(`Could not settle a cut off send: ${error.message}`);
          }
          if (action === 'in_bamboo') await log(orgId, personKey, 'send', 'info', `${person.name}: ${rows.length} item${rows.length === 1 ? '' : 's'} marked as already in BambooHR`, null, userId);
        } finally {
          await sb.from('bamboohr_people').update({ locked_until: EPOCH }).eq('org_id', orgId).eq('person_key', personKey);
        }
      }
      await mark(orgId, [personKey], true);
      await runCompany(orgId, userId, personKey, Date.now(), action === 'send_one');
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'run') {
      await runCompany(orgId, userId);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'disconnect') {
      // The key goes; the row stays (Off, disconnected) so a later connect knows which BambooHR it was.
      const { error: kErr } = await sb.rpc('bamboohr_key_drop', { p_org: orgId });
      if (kErr) return json({ error: `Could not remove the key: ${kErr.message}` }, 500);
      const { error } = await sb.from('bamboohr_connections').update({ mode: 'off', disconnected_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('org_id', orgId);
      if (error) return json({ error: `Could not disconnect: ${error.message}` }, 500);
      await log(orgId, null, 'connect', 'info', 'Disconnected from BambooHR (the key was removed)', null, userId);
      return json({ ok: true, connected: false });
    }

    return json({ error: `unknown action "${action}"` }, 400);
  } catch (e) {
    console.error('[bamboohr]', action, words(e));
    return json({ error: words(e) }, e instanceof BambooError ? 502 : 500);
  }
});
