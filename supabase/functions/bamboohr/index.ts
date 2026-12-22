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
//     run             check this company now          resend { personKey }
//     send_one        { personKey }  sends this one person now, even in Preview (to try the link)
//     disconnect      removes the key and the connection (matches and what was sent are kept)
//   POST { action: 'run' } from pg_cron with header x-cron-key (bamboohr_cron_ok), or the service role:
//     every company with someone waiting.
// Deploy with --no-verify-jwt (pg_cron posts with its key; Back Office calls are checked here).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { PDFDocument, StandardFonts } from 'https://esm.sh/pdf-lib@1.17.1';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { cronAccess } from '../_shared/stockNotifyRules.js';
import {
  BambooError, bambooClient, readEmployees, readLists, readTables, readTimeOffTypes, readFileCategories,
  readRows, addRow, changeRow, addTimeOff, cancelTimeOff, uploadFile, createEmployee,
} from '../_shared/bamboohrApi.js';
import {
  LEAVE_TYPES, MODES, norm, companyDomain, groupPeople, splitName, suggestMatch, personJobs, payEffectiveDate,
  jobInfoPlan, compensationPlan, findPositionsTable, otherSitesPlan, timeOffPlan, documentsPlan,
  htmlToParagraphs, pdfSafe, wrapText, signatureLines, planPrint, retryDelayMinutes,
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

function localToday(tz: string | null | undefined) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

// ── WHO IS ASKING ────────────────────────────────────────────────────────────────────────────
async function requireAccess(req: Request, locationId: string) {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false as const, res: json({ error: 'Unauthorized' }, 401) };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false as const, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }, { data: loc }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
    sb.from('locations').select('id, org_id').eq('id', locationId).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false as const, res: json({ error: 'No access to this site' }, 403) };
  if (!loc?.org_id) return { ok: false as const, res: json({ error: 'This site has no company' }, 400) };
  return { ok: true as const, userId: user.id, orgId: String(loc.org_id) };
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

async function companyContext(orgId: string) {
  const { data: locs, error } = await sb.from('locations').select('id, name, currency, timezone').eq('org_id', orgId);
  if (error) throw new Error(`Could not read the company's sites: ${error.message}`);
  const locIds = (locs || []).map((l: any) => l.id);
  const siteNames: Record<string, string> = {}, tz: Record<string, string> = {}, currency: Record<string, string> = {};
  (locs || []).forEach((l: any) => { siteNames[l.id] = l.name || ''; tz[l.id] = l.timezone || 'UTC'; currency[l.id] = String(l.currency || 'USD').toUpperCase(); });
  if (!locIds.length) return { locs: [], siteNames, tz, currency, people: [] as any[], byKey: new Map(), rolesByLoc: {}, changes: [] as any[] };
  const [staff, roles, changes] = await Promise.all([
    allRows((a, b) => sb.from('wf_staff').select('id, person_id, location_id, name, email, role_key, contract_type, rate_override, salary_annual, status, start_date, primary_venue_id').in('location_id', locIds).order('id').range(a, b)),
    allRows((a, b) => sb.from('wf_roles').select('location_id, key, label, base_rate, salary_annual').in('location_id', locIds).order('id').range(a, b)),
    allRows((a, b) => sb.from('wf_rate_changes').select('target_kind, staff_id, role_key, location_id, effective_from, status').eq('status', 'applied').in('location_id', locIds).order('id').range(a, b)),
  ]);
  const rolesByLoc: Record<string, Record<string, any>> = {};
  roles.forEach((r: any) => { (rolesByLoc[r.location_id] ||= {})[r.key] = r; });
  const people = groupPeople(staff);
  return { locs: locs || [], siteNames, tz, currency, people, byKey: new Map(people.map((p: any) => [p.key, p])), rolesByLoc, changes };
}

async function connectionOf(orgId: string) {
  const { data } = await sb.from('bamboohr_connections').select('*').eq('org_id', orgId).maybeSingle();
  return data || null;
}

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

/** Everyone still working is checked (after connecting, a new match, or switching mode). */
async function markEveryone(orgId: string, ctx?: any) {
  const c = ctx || await companyContext(orgId);
  const rows = c.people.filter((p: any) => p.active).map((p: any) => ({ org_id: orgId, person_key: p.key, dirty: true, next_try_at: new Date().toISOString(), attempts: 0 }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from('bamboohr_people').upsert(rows.slice(i, i + 500), { onConflict: 'org_id,person_key' });
    if (error) throw new Error(`Could not mark people to check: ${error.message}`);
  }
  return rows.length;
}

// ── SIGNED DOCUMENTS AS PDF ──────────────────────────────────────────────────────────────────
async function documentPdf(onb: any, kind: 'offer' | 'contract', person: any, siteName: string) {
  const meta = onb.meta || {};
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54, SIZE = 10.5, LINE = 15;
  let page: any = null, y = 0;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const write = (text: string, f = font, size = SIZE) => {
    for (const line of wrapText(pdfSafe(text), W - 2 * M, (s: string) => f.widthOfTextAtSize(s, size))) {
      if (!page || y < M + LINE) newPage();
      page.drawText(line, { x: M, y, size, font: f });
      y -= LINE;
    }
  };
  let usedUpload = false;
  if (kind === 'contract' && meta.contractPath && !meta.contractHtml) {
    const { data: blob } = await sb.storage.from('wf-documents').download(String(meta.contractPath));
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const head = new TextDecoder().decode(bytes.slice(0, 5));
      if (head.startsWith('%PDF')) {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await doc.copyPages(src, src.getPageIndices());
        pages.forEach((p: any) => doc.addPage(p));
        usedUpload = true;
      } else if (bytes[0] === 0x89 || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
        const img = bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const scale = Math.min((W - 2 * M) / img.width, (H - 2 * M) / img.height, 1);
        const p = doc.addPage([W, H]);
        p.drawImage(img, { x: M, y: H - M - img.height * scale, width: img.width * scale, height: img.height * scale });
        usedUpload = true;
      }
    }
    if (!usedUpload) throw new Error('The uploaded contract could not be read as a PDF or picture');
  }
  if (!usedUpload) {
    const html = kind === 'offer' ? meta.offerHtml : meta.contractHtml;
    newPage();
    write(kind === 'offer' ? 'Offer letter' : 'Contract', bold, 14); y -= 6;
    for (const para of htmlToParagraphs(html)) { write(para); y -= 6; }
  }
  newPage();
  write('Signature record', bold, 14); y -= 6;
  for (const line of signatureLines(kind, meta, person, siteName)) write(line);
  return await doc.save();
}

// ── ONE PERSON ───────────────────────────────────────────────────────────────────────────────
type RunState = { employees: any[] | null; lists: any | null; tables: any[] | null };

async function runPerson(conn: any, c: any, ctx: any, prow: any, st: RunState, byUser: string | null) {
  const orgId = conn.org_id;
  const mode = conn.mode;
  const mapping = conn.mapping || {};
  const person = ctx.byKey.get(prow.person_key);
  const done = async (fields: Record<string, unknown>) => {
    const { error } = await sb.from('bamboohr_people').update({ ...fields, updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', prow.person_key);
    if (error) console.warn('[bamboohr] person', error.message);
  };
  if (!person || !person.active) return done({ status: 'leaver', dirty: false, note: 'Not working here now: not sent (leavers are not sent)' });

  // Which BambooHR employee? The saved match; else one carried over from before the person was
  // linked across sites; else by email, then by a unique full name.
  let bambooId = prow.bamboo_id ? String(prow.bamboo_id) : null;
  if (!bambooId && !prow.matched_by) {
    const ids = person.records.map((r: any) => String(r.id));
    const { data: old } = await sb.from('bamboohr_people').select('person_key, bamboo_id, matched_by').eq('org_id', orgId).in('person_key', ids).not('bamboo_id', 'is', null).limit(1);
    if (old?.[0]?.bamboo_id && old[0].person_key !== prow.person_key) {
      await sb.from('bamboohr_people').update({ bamboo_id: null }).eq('org_id', orgId).eq('person_key', old[0].person_key);
      bambooId = String(old[0].bamboo_id);
      await done({ bamboo_id: bambooId, matched_by: old[0].matched_by || 'hand' });
    } else {
      st.employees ||= await readEmployees(c);
      const { data: takenRows } = await sb.from('bamboohr_people').select('bamboo_id').eq('org_id', orgId).not('bamboo_id', 'is', null);
      const taken = new Set((takenRows || []).map((r: any) => String(r.bamboo_id)));
      const m = suggestMatch(person, st.employees, taken);
      if (m) { bambooId = m.id; await done({ bamboo_id: m.id, matched_by: m.by }); }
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
  const sites = otherSitesPlan(others, table, siteRows, { today, currency: cur });
  if (Array.isArray(sites)) sites.forEach((o: any) => ops.push({ ...o, table: table!.alias })); else add(sites);

  const recordIds = person.records.map((r: any) => String(r.id));
  const [{ data: leave }, { data: onbs }, { data: sentRows }] = await Promise.all([
    sb.from('wf_time_off').select('id, staff_id, type, start_date, end_date, days, deducted_hours, status, decided_at, updated_at, created_at').in('staff_id', recordIds).limit(1000),
    sb.from('wf_onboarding').select('id, location_id, meta').in('staff_id', recordIds).limit(50),
    sb.from('bamboohr_sent').select('kind, ref_id, bamboo_id, state, detail').eq('org_id', orgId).eq('person_key', prow.person_key).limit(2000),
  ]);
  const sentTime: Record<string, any> = {}, sentDocs: Record<string, any> = {};
  (sentRows || []).forEach((r: any) => { (r.kind === 'time_off' ? sentTime : sentDocs)[r.ref_id] = r; });
  const t = timeOffPlan(leave || [], sentTime, mapping.timeOff || {}, conn.go_live_date || today);
  ops.push(...t.ops); blocked.push(...t.blocked);
  const d = documentsPlan(onbs || [], sentDocs, mapping.fileCategory || null, person);
  ops.push(...d.ops); if (d.blocked) blocked.push(d.blocked);

  const print = planPrint(ops, blocked);
  const fresh = print !== prow.plan_print;
  if (mode !== 'on') {
    if (fresh) {
      for (const o of ops) await log(orgId, prow.person_key, 'plan', 'preview', `${person.name}: ${o.summary}`, { date: o.date || null }, byUser);
      for (const b of blocked) await log(orgId, prow.person_key, 'plan', 'blocked', `${person.name}: ${b}`, null, byUser);
    }
    return done({ status: blocked.length ? 'blocked' : 'preview', plan_print: print, dirty: false, attempts: 0, note: blocked[0] || (ops.length ? `${ops.length} change${ops.length === 1 ? '' : 's'} to send when On` : 'BambooHR already matches') });
  }

  // ON: send each change. One failure does not stop the others; the person is tried again later.
  let failed: string | null = null;
  for (const o of ops) {
    try {
      if ((o.table === 'jobInfo' || o.table === 'compensation') && o.change) await changeRow(c, bambooId, o.table, o.change, o.row);
      else if (o.table === 'jobInfo' || o.table === 'compensation') await addRow(c, bambooId, o.table, o.row);
      else if (o.add) await addRow(c, bambooId, o.table, o.add);
      else if (o.end) await changeRow(c, bambooId, o.table, o.end, o.row);
      else if (o.create) {
        const id = await addTimeOff(c, bambooId, o.body);
        await sb.from('bamboohr_sent').upsert({ org_id: orgId, kind: 'time_off', ref_id: o.create, person_key: prow.person_key, bamboo_id: id, state: 'sent', detail: { print: o.print, words: o.summary.replace(/^Time off( changed)?: /, '') }, updated_at: new Date().toISOString() }, { onConflict: 'org_id,kind,ref_id' });
      } else if (o.cancel) {
        await cancelTimeOff(c, o.bambooId);
        await sb.from('bamboohr_sent').update({ state: 'cancelled', updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('kind', 'time_off').eq('ref_id', o.cancel);
      } else if (o.upload) {
        const onb = (onbs || []).find((x: any) => String(x.id) === o.onboardingId);
        const bytes = await documentPdf(onb, o.kind, person, ctx.siteNames[onb?.location_id] || '');
        const id = await uploadFile(c, bambooId, { bytes, fileName: o.fileName, category: mapping.fileCategory });
        await sb.from('bamboohr_sent').upsert({ org_id: orgId, kind: 'document', ref_id: o.upload, person_key: prow.person_key, bamboo_id: id, state: 'sent', detail: { fileName: o.fileName }, updated_at: new Date().toISOString() }, { onConflict: 'org_id,kind,ref_id' });
      }
      await log(orgId, prow.person_key, 'send', 'sent', `${person.name}: ${o.summary}`, { date: o.date || null }, byUser);
    } catch (e) {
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

/** Check a company's waiting people (or just one). Claims each person first so two runs never send twice. */
async function runCompany(orgId: string, byUser: string | null, onlyKey: string | null = null, started = Date.now(), forceOn = false) {
  const conn = await connectionOf(orgId);
  if (!conn || conn.mode === 'off') return { checked: 0 };
  // Send now (one person, while in Preview): that person is sent as if On, to try the link safely.
  if (forceOn && onlyKey) conn.mode = 'on';
  const now = new Date().toISOString();
  let q = sb.from('bamboohr_people').select('*').eq('org_id', orgId).eq('dirty', true).lte('next_try_at', now).order('next_try_at').limit(MAX_PEOPLE_PER_RUN);
  if (onlyKey) q = q.eq('person_key', onlyKey);
  const { data: due, error } = await q;
  if (error) throw new Error(`Could not read who is waiting: ${error.message}`);
  if (!due?.length) { await sb.from('bamboohr_connections').update({ last_run_at: now }).eq('org_id', orgId); return { checked: 0 }; }
  let c: any;
  try { c = await clientFor(conn); }
  catch (e) { await sb.from('bamboohr_connections').update({ last_error: words(e), last_error_at: now }).eq('org_id', orgId); throw e; }
  const ctx = await companyContext(orgId);
  const st: RunState = { employees: null, lists: null, tables: null };
  let checked = 0;
  for (const p of due) {
    if (Date.now() - started > RUN_BUDGET_MS) break;
    const hold = new Date(Date.now() + 10 * 60_000).toISOString();
    const { data: claimed } = await sb.from('bamboohr_people').update({ next_try_at: hold }).eq('org_id', orgId).eq('person_key', p.person_key).eq('dirty', true).lte('next_try_at', now).select('*');
    if (!claimed?.length) continue;
    try { await runPerson(conn, c, ctx, claimed[0], st, byUser); checked++; }
    catch (e) {
      const msg = words(e);
      const attempts = Number(p.attempts || 0) + 1;
      await sb.from('bamboohr_people').update({ status: 'failed', note: msg, attempts, next_try_at: new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString(), updated_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', p.person_key);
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
  if (!conn) return { connected: false };
  const [ctx, { data: rows }, { data: logRows }] = await Promise.all([
    companyContext(orgId),
    sb.from('bamboohr_people').select('person_key, bamboo_id, matched_by, status, note, dirty, last_sent_at').eq('org_id', orgId).limit(5000),
    sb.from('bamboohr_log').select('id, person_key, kind, status, summary, detail, created_at').eq('org_id', orgId).order('created_at', { ascending: false }).limit(60),
  ]);
  const rowBy = new Map((rows || []).map((r: any) => [r.person_key, r]));
  const people = ctx.people.filter((p: any) => p.active).map((p: any) => {
    const r: any = rowBy.get(p.key) || {};
    const { main } = personJobs(p.records, ctx.rolesByLoc, ctx.siteNames);
    return {
      key: p.key, name: p.name, email: p.email || null, mainSite: main?.site || '', job: main?.job || '',
      sites: [...new Set(p.records.filter((x: any) => x.status !== 'leaver').map((x: any) => ctx.siteNames[x.location_id]).filter(Boolean))],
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
  if (!conn) throw new Error('Connect BambooHR first');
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
    const { data: due } = await sb.from('bamboohr_people').select('org_id').eq('dirty', true).lte('next_try_at', new Date().toISOString()).limit(1000);
    const orgs = [...new Set((due || []).map((r: any) => String(r.org_id)))];
    const results: any[] = [];
    for (const orgId of orgs) {
      if (Date.now() - started > RUN_BUDGET_MS) break;
      try { results.push({ orgId, ...(await runCompany(orgId, null, null, started)) }); }
      catch (e) { results.push({ orgId, error: words(e) }); }
    }
    return json({ ok: true, results });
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
      const { error: kErr } = await sb.rpc('bamboohr_key_put', { p_org: orgId, p_key: key });
      if (kErr) return json({ error: `Could not keep the key: ${kErr.message}` }, 500);
      const before = await connectionOf(orgId);
      const { error } = await sb.from('bamboohr_connections').upsert({
        org_id: orgId, company_domain: domain, mode: before?.mode === 'on' ? 'on' : 'preview', mapping: before?.mapping || {},
        connected_by: userId, connected_at: new Date().toISOString(), last_error: null, last_error_at: null, updated_at: new Date().toISOString(),
      }, { onConflict: 'org_id' });
      if (error) return json({ error: `Could not save the connection: ${error.message}` }, 500);
      await log(orgId, null, 'connect', 'info', `Connected to ${domain}.bamboohr.com (${before?.mode === 'on' ? 'On' : 'Preview: nothing is sent yet'})`, null, userId);
      await markEveryone(orgId);
      return json({ ok: true, ...(await status(orgId)) });
    }

    const conn = await connectionOf(orgId);
    if (!conn) return json({ error: 'Connect BambooHR first' }, 400);

    if (action === 'lists') return json({ ok: true, ...(await lists(orgId)) });

    if (action === 'save_mapping') {
      const mapping = cleanMapping(body.mapping || {});
      const { error } = await sb.from('bamboohr_connections').update({ mapping, updated_at: new Date().toISOString() }).eq('org_id', orgId);
      if (error) return json({ error: `Could not save: ${error.message}` }, 500);
      await log(orgId, null, 'settings', 'info', 'Matches saved', null, userId);
      await sb.from('bamboohr_people').update({ plan_print: null }).eq('org_id', orgId);
      await markEveryone(orgId);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'set_mode') {
      const mode = String(body.mode || '');
      if (!MODES.includes(mode)) return json({ error: 'mode must be off, preview or on' }, 400);
      const today = new Date().toISOString().slice(0, 10);
      const patch: any = { mode, updated_at: new Date().toISOString() };
      if (mode === 'on' && !conn.go_live_date) patch.go_live_date = today;
      const { error } = await sb.from('bamboohr_connections').update(patch).eq('org_id', orgId);
      if (error) return json({ error: `Could not save: ${error.message}` }, 500);
      const word = mode === 'on' ? 'On: changes are sent to BambooHR' : mode === 'preview' ? 'Preview: nothing is sent' : 'Off';
      await log(orgId, null, 'settings', 'info', `Sending set to ${word}`, null, userId);
      if (mode !== 'off') { await sb.from('bamboohr_people').update({ plan_print: null }).eq('org_id', orgId); await markEveryone(orgId); }
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'pair') {
      const personKey = String(body.personKey || '');
      const bambooId = body.bambooId ? String(body.bambooId) : null;
      if (!personKey) return json({ error: 'personKey needed' }, 400);
      if (bambooId) {
        const { data: other } = await sb.from('bamboohr_people').select('person_key').eq('org_id', orgId).eq('bamboo_id', bambooId).neq('person_key', personKey).maybeSingle();
        if (other) return json({ error: 'That BambooHR employee is already matched to someone else. Change that match first.' }, 409);
      }
      const { error } = await sb.from('bamboohr_people').upsert({
        org_id: orgId, person_key: personKey, bamboo_id: bambooId, matched_by: 'hand', status: bambooId ? 'new' : 'unmatched',
        note: bambooId ? null : 'Not in BambooHR (chosen by hand)', plan_print: null, dirty: !!bambooId, attempts: 0, next_try_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }, { onConflict: 'org_id,person_key' });
      if (error) return json({ error: `Could not save the match: ${error.message}` }, 500);
      if (bambooId) await runCompany(orgId, userId, personKey);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'create_employee') {
      if (conn.mode !== 'on') return json({ error: 'Switch sending On first. In Preview nothing is written to BambooHR.' }, 400);
      const personKey = String(body.personKey || '');
      const ctx = await companyContext(orgId);
      const person = ctx.byKey.get(personKey);
      if (!person) return json({ error: 'Person not found' }, 404);
      const { data: row } = await sb.from('bamboohr_people').select('bamboo_id').eq('org_id', orgId).eq('person_key', personKey).maybeSingle();
      if (row?.bamboo_id) return json({ error: 'Already matched to a BambooHR employee' }, 409);
      const c = await clientFor(conn);
      const { firstName, lastName } = splitName(person.name);
      const id = await createEmployee(c, { firstName, lastName, ...(person.email ? { workEmail: person.email } : {}), ...(person.startDate ? { hireDate: person.startDate } : {}) });
      await sb.from('bamboohr_people').upsert({ org_id: orgId, person_key: personKey, bamboo_id: id, matched_by: 'created', status: 'new', note: null, plan_print: null, dirty: true, attempts: 0, next_try_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'org_id,person_key' });
      await log(orgId, personKey, 'send', 'sent', `${person.name}: added to BambooHR`, { bambooId: id }, userId);
      await runCompany(orgId, userId, personKey);
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'run' || action === 'resend' || action === 'send_one') {
      if (action === 'resend' || action === 'send_one') {
        const personKey = String(body.personKey || '');
        await sb.from('bamboohr_people').update({ dirty: true, plan_print: null, attempts: 0, next_try_at: new Date().toISOString() }).eq('org_id', orgId).eq('person_key', personKey);
        await runCompany(orgId, userId, personKey, Date.now(), action === 'send_one');
      } else {
        await runCompany(orgId, userId);
      }
      return json({ ok: true, ...(await status(orgId)) });
    }

    if (action === 'disconnect') {
      await sb.rpc('bamboohr_key_drop', { p_org: orgId });
      await sb.from('bamboohr_connections').delete().eq('org_id', orgId);
      await log(orgId, null, 'connect', 'info', 'Disconnected from BambooHR (the key was removed)', null, userId);
      return json({ ok: true, connected: false });
    }

    return json({ error: `unknown action "${action}"` }, 400);
  } catch (e) {
    console.error('[bamboohr]', action, words(e));
    return json({ error: words(e) }, e instanceof BambooError ? 502 : 500);
  }
});
