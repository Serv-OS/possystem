// supabase/functions/qbo-payroll/index.ts (5.12.267): QuickBooks payroll, direct.
//
// Peter, 9 Dec 2026: "we need this to work so when we on board a new member of staff it sends
// the record" and "we need a full payroll integration ... no third parties". This is the part
// Intuit's Accounting API allows (rules and the limits: _shared/qboPayrollPlan.js):
//   the EMPLOYEE record made and kept in step in the employer's QuickBooks company, and each
//   person's APPROVED HOURS for a pay period, one entry per person per day.
// ServOS never runs pay: the manager checks and submits the pay run in QuickBooks.
//
// POST { action, locationId, ... } (a signed in Ops user with access to the site):
//   status                         employer, connection, company, payroll on or off, settings, gaps
//   save_settings { auto }         new starters and changes go to QuickBooks by themselves (this site)
//   people { start, end }          the employer's people, their QuickBooks employee (matched or
//                                  suggested), what stops each being made, hours, what was sent
//   link { personKey, employeeId } keep (or clear) a person's QuickBooks employee
//   employees { personKeys? }      make each person who is not in QuickBooks yet, and bring the
//                                  matched ones in step (name, address, contact, dates)
//   auto { staffId }               the same for ONE staff record, only when the site's switch is on
//                                  (called after a person is added or changed in Workforce)
//   pay_done { personKey }         5.12.281: someone has copied this person's pay (rate, salary, job) into
//                                  QuickBooks. Until then they are on the pay to do list (status.payTasks,
//                                  people[].payTask). Kept in qbo_sync_log kind 'payroll_pay'.
//   send { start, end, personKeys? } hours for the period: new days sent, changed days replaced,
//                                  days with no hours now taken out. Only entries ServOS sent.
//
// One log row per person in qbo_sync_log: kind 'payroll_employee' (ref employer:person) and
// 'payroll_hours' (ref employer:start:person, detail.days = { date: { id, hours } }).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { accessFor, qboApi, qboQueryAll, QboError } from '../_shared/qbo.ts';
import {
  employeeGaps, employeeBody, employeeInStep, employeeNumberFor, suggestQboMatches, dayHours, timeActivityBody, hoursPlan, qboPayrollGaps,
  payJobs, payFingerprint, payTask,
} from '../_shared/qboPayrollPlan.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-second-step',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const isYmd = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const words = (e: any) => { const m = String(e?.message || e); return m.length > 300 ? `${m.slice(0, 300)}…` : m; };

async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false, res: json({ error: 'No access to this site' }, 403) };
  return { ok: true, userId: user.id };
}

async function siteContext(locationId: string) {
  const [{ data: vs }, { data: link }] = await Promise.all([
    sb.from('wf_venue_settings').select('employer_id, org_id').eq('location_id', locationId).maybeSingle(),
    sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle(),
  ]);
  let employer: any = null;
  if (vs?.employer_id) {
    const { data: e } = await sb.from('wf_employers').select('id, org_id, legal_name, country, tax_ref').eq('id', vs.employer_id).maybeSingle();
    if (e) employer = { id: e.id, orgId: e.org_id, legalName: e.legal_name, country: e.country, taxRef: e.tax_ref };
  }
  const settings = { auto: !!(link?.mapping as any)?.payroll?.auto };
  return { employer, link: link || null, settings };
}

/** Does the company have QuickBooks Payroll? (CompanyInfo name value PayrollFeature.) */
async function companyPayroll(conn: any, token: string) {
  const ci = await qboApi(conn, token, `/companyinfo/${encodeURIComponent(conn.realm_id)}`);
  const info = ci?.CompanyInfo || {};
  const nv = (info.NameValue || []).find((x: any) => x?.Name === 'PayrollFeature');
  return { companyName: info.CompanyName || null, payrollOn: String(nv?.Value || '').toLowerCase() === 'true' };
}

/** Every person of the employer across its sites, with their records and site time zones. */
async function employerPeople(employerId: string, start: string | null) {
  const { data: sites } = await sb.from('wf_venue_settings').select('location_id').eq('employer_id', employerId);
  const locIds = (sites || []).map((s: any) => s.location_id);
  if (!locIds.length) return { people: [], records: [], tz: {} as Record<string, string>, names: {} as Record<string, string> };
  const [{ data: locs }, { data: staff }, { data: ids }] = await Promise.all([
    sb.from('locations').select('id, name, timezone').in('id', locIds),
    sb.from('wf_staff').select('id, person_id, location_id, name, dob, address, email, mobile, start_date, status, leaver_date').in('location_id', locIds).limit(5000),
    sb.from('wf_payroll_ids').select('person_key, payroll_number, qbo_employee_id').eq('employer_id', employerId),
  ]);
  const tz: Record<string, string> = {}, names: Record<string, string> = {};
  (locs || []).forEach((l: any) => { tz[l.id] = l.timezone || 'America/Denver'; names[l.id] = l.name || ''; });
  const idBy: Record<string, any> = {};
  (ids || []).forEach((r: any) => { idBy[r.person_key] = r; });
  const records = (staff || []).filter((s: any) => !start || s.status !== 'leaver' || !s.leaver_date || String(s.leaver_date) >= start);
  const byKey = new Map<string, any>();
  for (const r of records) {
    const key = r.person_id || r.id;
    const p = byKey.get(key) || { key, name: r.name, recordIds: [] as string[], active: false, leaverDate: null as string | null };
    p.recordIds.push(r.id);
    for (const [to, from] of [['dob', 'dob'], ['address', 'address'], ['email', 'email'], ['mobile', 'mobile']] as const) if (!p[to] && r[from]) p[to] = r[from];
    if (r.start_date && (!p.startDate || String(r.start_date) < p.startDate)) p.startDate = String(r.start_date);
    if (r.status !== 'leaver') p.active = true;
    else if (r.leaver_date && (!p.leaverDate || String(r.leaver_date) > p.leaverDate)) p.leaverDate = String(r.leaver_date);
    byKey.set(key, p);
  }
  const people = [...byKey.values()].map((p) => ({
    ...p, leaverDate: p.active ? null : p.leaverDate,   // still working at one of the employer's sites: not a leaver here
    payrollNumber: idBy[p.key]?.payroll_number || null, employeeId: idBy[p.key]?.qbo_employee_id || null,
  })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { people, records, tz, names };
}

/**
 * 5.12.281: for every person of the employer who is in QuickBooks and still working, the pay ServOS
 * holds and whether it has been confirmed as copied into QuickBooks. Database only.
 * Returns { [personKey]: { jobs, task } } where task is null or { kind: 'new'|'changed', jobs, before }.
 */
async function payList(employerId: string, people: any[], records: any[], names: Record<string, string>) {
  const locIds = [...new Set(records.map((r: any) => r.location_id))];
  if (!locIds.length) return {} as Record<string, any>;
  const [{ data: roles }, { data: staff }, { data: done }] = await Promise.all([
    sb.from('wf_roles').select('location_id, key, label, base_rate, salary_annual').in('location_id', locIds).limit(5000),
    sb.from('wf_staff').select('id, location_id, role_key, contract_type, rate_override, salary_annual, status').in('location_id', locIds).limit(5000),
    sb.from('qbo_sync_log').select('ref_id, detail').eq('kind', 'payroll_pay').like('ref_id', `${employerId}:%`),
  ]);
  const rolesByLoc: Record<string, Record<string, any>> = {};
  (roles || []).forEach((r: any) => { (rolesByLoc[r.location_id] ||= {})[r.key] = r; });
  const staffById: Record<string, any> = {};
  (staff || []).forEach((r: any) => { staffById[r.id] = r; });
  const doneBy: Record<string, any> = {};
  (done || []).forEach((r: any) => { doneBy[String(r.ref_id).split(':').pop() as string] = r.detail || null; });
  const out: Record<string, any> = {};
  for (const p of people) {
    if (!p.employeeId || !p.active) continue;
    const mine = (p.recordIds || []).map((id: string) => staffById[id]).filter((r: any) => r && r.status !== 'leaver');
    const jobs = payJobs(mine, rolesByLoc, names);
    out[p.key] = { jobs, task: payTask(jobs, doneBy[p.key]) };
  }
  return out;
}

async function writeLog(locationId: string, realmId: string, kind: string, refId: string, fields: Record<string, unknown>) {
  const now = new Date().toISOString();
  const { data: row } = await sb.from('qbo_sync_log').select('id').eq('location_id', locationId).eq('kind', kind).eq('ref_id', refId).maybeSingle();
  if (row?.id) await sb.from('qbo_sync_log').update({ ...fields, realm_id: realmId, updated_at: now }).eq('id', row.id);
  else await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind, ref_id: refId, ...fields });
}

async function saveLink(employer: any, personKey: string, employeeId: string | null) {
  const { error } = await sb.from('wf_payroll_ids').upsert({
    org_id: employer.orgId, employer_id: employer.id, person_key: personKey,
    qbo_employee_id: employeeId, updated_at: new Date().toISOString(),
  }, { onConflict: 'employer_id,person_key' });
  if (error) throw new Error(`Could not keep the match: ${error.message}`);
}

/** 5.12.268: every employee number in use, in ServOS (number -> person) and on QuickBooks employees. */
function numberBook(people: any[], employees: any[]) {
  const servos: Record<string, string> = {};
  people.forEach((p: any) => { if (p.payrollNumber) servos[String(p.payrollNumber)] = p.key; });
  return { servos, quickbooks: employees.map((e: any) => String(e?.EmployeeNumber || '').trim()).filter(Boolean) };
}

/** Settle one person's employee number before they are sent, and keep it in ServOS when it is new. */
async function settleNumber(ctx: any, p: any, existing: any, book: any) {
  const n = employeeNumberFor(p, existing, book);
  if (!n.number || !n.save) return;
  const { error } = await sb.from('wf_payroll_ids').upsert({
    org_id: ctx.employer.orgId, employer_id: ctx.employer.id, person_key: p.key,
    payroll_number: n.number, updated_at: new Date().toISOString(),
  }, { onConflict: 'employer_id,person_key' });
  if (error) throw new Error(`Could not keep the employee number: ${error.message}`);
  if (p.payrollNumber && book.servos[p.payrollNumber] === p.key) delete book.servos[p.payrollNumber];
  p.payrollNumber = n.number; book.servos[n.number] = p.key;
  if (p.recordIds?.length) await sb.from('wf_staff').update({ payroll_employee_id: n.number }).in('id', p.recordIds);
}

/**
 * 5.12.272: what QuickBooks itself holds, kept on the log row when a person fails (Peter, 10 Dec 2026:
 * "the employee is not being created in quick books"; QuickBooks answered "Employee not found" for
 * an employee it had just given us). Read only. Only the plain fields named in SAFE are kept.
 */
const SAFE = ['Id', 'SyncToken', 'DisplayName', 'GivenName', 'FamilyName', 'Active', 'EmployeeNumber', 'HiredDate', 'ReleasedDate', 'PrimaryAddr', 'MetaData', 'V4IDPseudonym', 'domain', 'sparse', 'BillableTime', 'Organization'];
function safeEmployee(e: any) {
  const out: any = {};
  for (const k of SAFE) if (e && e[k] !== undefined) out[k] = e[k];
  out.otherFields = Object.keys(e || {}).filter((k) => !SAFE.includes(k) && !/^[A-Z]{3}$/.test(k));
  return out;
}
async function diagnose(conn: any, token: string, employeeId: string | null, sent: any) {
  const out: any = { at: new Date().toISOString(), sentFields: sent ? Object.keys(sent) : null };
  const slim = (e: any) => safeEmployee(e);
  if (employeeId) {
    try { out.employee = slim((await qboApi(conn, token, `/employee/${encodeURIComponent(employeeId)}`))?.Employee); }
    catch (x) { out.employeeReadError = words(x); }
  }
  try {
    const all = await qboQueryAll(conn, token, 'Employee', 'Active IN (true, false)');
    out.employees = all.slice(0, 50).map((e: any) => ({ Id: e.Id, name: e.DisplayName, active: e.Active, made: e.MetaData?.CreateTime, changed: e.MetaData?.LastUpdatedTime, syncToken: e.SyncToken }));
  } catch (x) { out.employeesReadError = words(x); }
  try {
    const ci = await qboApi(conn, token, `/companyinfo/${encodeURIComponent(conn.realm_id)}`);
    out.company = (ci?.CompanyInfo?.NameValue || []).filter((n: any) => /payroll|offering|sku|subscription/i.test(String(n?.Name || '')));
  } catch (x) { out.companyReadError = words(x); }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * 5.12.273: was this QuickBooks employee removed by QuickBooks itself straight after it was made?
 * Seen at Mozz on 10 Dec 2026: created 09:25:54, "(deleted)" and inactive by 09:25:57. Someone a
 * manager made inactive later is NOT this (their record changed long after it was made).
 */
function removedAtBirth(e: any) {
  if (!e || e.Active !== false) return false;
  const made = Date.parse(e?.MetaData?.CreateTime || ''), changed = Date.parse(e?.MetaData?.LastUpdatedTime || '');
  return Number.isFinite(made) && Number.isFinite(changed) && changed - made < 120000;
}
/**
 * Make an employee, then look again a few seconds later: QuickBooks can answer "made" and then
 * remove them. kept says whether they are still there and active. check=false skips the second
 * look (a long list of new starters must not run the function out of time; the next send sees it).
 */
async function createAndCheck(conn: any, token: string, body: any, requestId: string, check: boolean) {
  const made = await qboApi(conn, token, '/employee', { method: 'POST', body, requestId: requestId.slice(0, 50) });
  const id = made?.Employee?.Id ? String(made.Employee.Id) : null;
  if (!id) throw new Error('QuickBooks did not answer with the new employee.');
  if (!check) return { id, employee: made.Employee, tid: made._tid || null, kept: true, checked: false };
  await sleep(4000);
  let now: any = null;
  try { now = (await qboApi(conn, token, `/employee/${encodeURIComponent(id)}`))?.Employee || null; } catch { /* read failed: treated as not kept */ }
  return { id, employee: now || made.Employee, tid: made._tid || null, kept: !!now && now.Active !== false, checked: true };
}
const REMOVED_WORDS = 'QuickBooks accepted them, then removed them from its employee list a few seconds later. ServOS tried twice. Their details in ServOS are fine: this is on the QuickBooks side and ServOS has kept a record of it.';

/**
 * Make or update ONE person's QuickBooks employee. Returns what happened in a word.
 * A person not matched yet is first looked for by name (and date of birth), so somebody already
 * in QuickBooks is never made twice.
 */
async function syncEmployee(ctx: any, conn: any, token: string, payrollOn: boolean, p: any, employees: any[], taken: Set<string>, userId: string, locationId: string, book: any) {
  const refId = `${ctx.employer.id}:${p.key}`;
  let sent: any = null;
  let wasRemoved = false;
  try {
    let existing = p.employeeId ? employees.find((e) => String(e.Id) === String(p.employeeId)) : null;
    if (p.employeeId && !existing) return { key: p.key, name: p.name, result: 'match_gone' };
    if (existing && existing.Active === false && p.active) {
      if (!removedAtBirth(existing)) return { key: p.key, name: p.name, result: 'inactive_in_qbo', employeeId: String(existing.Id) };
      await saveLink(ctx.employer, p.key, null);
      taken.delete(String(existing.Id)); p.employeeId = null; existing = null; wasRemoved = true;
    }
    if (!existing) {
      const s = suggestQboMatches([p], employees.filter((e) => e.Active !== false && !taken.has(String(e.Id))))[p.key];
      if (s) { existing = employees.find((e) => String(e.Id) === s.employeeId); await saveLink(ctx.employer, p.key, s.employeeId); taken.add(s.employeeId); p.employeeId = s.employeeId; }
    }
    if (!existing) {
      if (!p.active) return { key: p.key, name: p.name, result: 'left_never_sent' };
      const gaps = employeeGaps(p, { payrollOn });
      if (gaps.length) return { key: p.key, name: p.name, result: 'needs', error: gaps.join(' ') };
      await settleNumber(ctx, p, null, book);
      sent = employeeBody(p, { payrollOn });
      const check = (book.checksLeft ?? 3) > 0;
      if (check) book.checksLeft = (book.checksLeft ?? 3) - 1;
      // Intuit's repeat guard: the same request id answers with the first result, so a double press never
      // makes two. A try AFTER QuickBooks removed someone must be a new request, or it would answer with the removed one.
      const guard = { requestId: `emp-${p.key}` };
      const again = () => `${guard.requestId}-${Date.now().toString(36)}`;
      let r = await createAndCheck(conn, token, sent, wasRemoved ? again() : guard.requestId, check);
      const tries: any[] = [{ sentFields: Object.keys(sent), id: r.id, kept: r.kept, checked: r.checked, after: safeEmployee(r.employee) }];
      if (!r.kept) {
        // Once more with only what QuickBooks Payroll requires (name and address): which one survives says what it objects to.
        const least: any = { GivenName: sent.GivenName, FamilyName: sent.FamilyName, ...(sent.PrimaryAddr ? { PrimaryAddr: sent.PrimaryAddr } : {}) };
        r = await createAndCheck(conn, token, least, again(), true);
        tries.push({ sentFields: Object.keys(least), id: r.id, kept: r.kept, checked: r.checked, after: safeEmployee(r.employee) });
      }
      if (!r.kept) {
        let diag: any = null;
        try { diag = await diagnose(conn, token, r.id, null); } catch { /* keep the tries even if this read fails */ }
        await writeLog(locationId, conn.realm_id, 'payroll_employee', refId, { qbo_id: null, status: 'error', intuit_tid: r.tid, detail: { error: REMOVED_WORDS, removed: true, tries, diag, by: userId } });
        return { key: p.key, name: p.name, result: 'removed', error: REMOVED_WORDS };
      }
      const id = r.id;
      await saveLink(ctx.employer, p.key, id);
      taken.add(id); employees.push(r.employee); p.employeeId = id;
      await writeLog(locationId, conn.realm_id, 'payroll_employee', refId, { qbo_id: id, status: 'ok', intuit_tid: r.tid, detail: { made: true, by: userId, tries } });
      return { key: p.key, name: p.name, result: 'made', employeeId: id };
    }
    await settleNumber(ctx, p, existing, book);
    if (employeeInStep(p, existing)) return { key: p.key, name: p.name, result: 'in_step', employeeId: String(existing.Id) };
    sent = employeeBody(p, { payrollOn, existing });
    const up = await qboApi(conn, token, '/employee', { method: 'POST', body: sent });
    await writeLog(locationId, conn.realm_id, 'payroll_employee', refId, { qbo_id: String(existing.Id), status: 'ok', intuit_tid: up._tid || null, detail: { updated: true, left: !!p.leaverDate, by: userId } });
    return { key: p.key, name: p.name, result: p.leaverDate ? 'left' : 'updated', employeeId: String(existing.Id) };
  } catch (e) {
    const w = words(e);
    let diag: any = null;
    try { diag = await diagnose(conn, token, p.employeeId || null, sent); } catch { /* the recorder must never hide the real error */ }
    await writeLog(locationId, conn.realm_id, 'payroll_employee', refId, { status: 'error', intuit_tid: (e as any)?.tid || null, detail: { error: w, diag, by: userId } });
    return { key: p.key, name: p.name, result: 'error', error: w, stop: (e as any)?.status === 401 || (e as any)?.status === 429 };
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const { action, locationId } = body;
  if (!locationId) return json({ error: 'locationId required' }, 400);
  const acc = await requireAccess(req, locationId);
  if (!acc.ok) return acc.res;

  try {
    const ctx = await siteContext(locationId);
    const gaps = qboPayrollGaps({ employer: ctx.employer, link: ctx.link });

    if (action === 'status') {
      const out: any = { ok: true, employer: ctx.employer, connected: !!ctx.link?.connection_id, settings: ctx.settings, gaps, companyName: null, payrollOn: null, payTasks: 0 };
      if (!gaps.length) {
        try {
          const ep = await employerPeople(ctx.employer.id, null);
          const list = await payList(ctx.employer.id, ep.people, ep.records, ep.names);
          out.payTasks = Object.values(list).filter((x: any) => x.task).length;
        } catch { /* the count is a help, never a reason for status to fail */ }
        try {
          const { token, conn } = await accessFor(sb, ctx.link.connection_id);
          Object.assign(out, await companyPayroll(conn, token));
        } catch (e) { out.qboError = words(e); }
      }
      return json(out);
    }

    if (action === 'save_settings') {
      if (!ctx.link) return json({ error: gaps[0] || 'This site is not connected to QuickBooks.' }, 400);
      const mapping = { ...((ctx.link.mapping as any) || {}), payroll: { ...((ctx.link.mapping as any)?.payroll || {}), auto: !!body.auto } };
      const { error } = await sb.from('qbo_site_links').update({ mapping, updated_at: new Date().toISOString() }).eq('location_id', locationId);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, settings: { auto: !!body.auto } });
    }

    if (action === 'link') {
      if (!ctx.employer) return json({ error: gaps[0] }, 400);
      const personKey = String(body.personKey || '');
      if (!personKey) return json({ error: 'personKey required' }, 400);
      if (body.employeeId) {
        const { data: clash, error: cErr } = await sb.from('wf_payroll_ids').select('person_key')
          .eq('employer_id', ctx.employer.id).eq('qbo_employee_id', String(body.employeeId)).neq('person_key', personKey).limit(1);
        if (cErr) return json({ error: cErr.message }, 400);
        if (clash?.length) return json({ error: 'That QuickBooks employee is already matched to someone else here. If it is the same person working at two sites, link them as one person in Team first; otherwise choose another QuickBooks employee.' }, 400);
      }
      await saveLink(ctx.employer, personKey, body.employeeId ? String(body.employeeId) : null);
      return json({ ok: true });
    }

    if (action === 'pay_done') {
      if (gaps.length) return json({ error: gaps[0] }, 400);
      const personKey = String(body.personKey || '');
      if (!personKey) return json({ error: 'personKey required' }, 400);
      const ep = await employerPeople(ctx.employer.id, null);
      const p = ep.people.find((x: any) => x.key === personKey);
      if (!p) return json({ error: 'That person is not at this employer.' }, 400);
      const list = await payList(ctx.employer.id, [p], ep.records, ep.names);
      const jobs = list[personKey]?.jobs || [];
      await writeLog(locationId, ctx.link.realm_id, 'payroll_pay', `${ctx.employer.id}:${personKey}`, { qbo_id: p.employeeId || null, status: 'ok', detail: { fingerprint: payFingerprint(jobs), jobs, at: new Date().toISOString(), by: acc.userId } });
      return json({ ok: true });
    }

    if (action === 'auto') {
      // After a person is added or changed in Workforce. Quiet unless the site's switch is on.
      if (gaps.length || !ctx.settings.auto) return json({ ok: true, skipped: gaps[0] || 'The automatic switch is off for this site.' });
      const { data: rec } = await sb.from('wf_staff').select('id, person_id, location_id').eq('id', String(body.staffId || '')).maybeSingle();
      if (!rec || rec.location_id !== locationId) return json({ ok: true, skipped: 'That person is not at this site.' });
      const { token, conn } = await accessFor(sb, ctx.link.connection_id);
      const [{ payrollOn }, employees, { people }] = await Promise.all([
        companyPayroll(conn, token), qboQueryAll(conn, token, 'Employee', 'Active IN (true, false)'), employerPeople(ctx.employer.id, null),
      ]);
      const p = people.find((x: any) => x.key === (rec.person_id || rec.id));
      if (!p) return json({ ok: true, skipped: 'Not found.' });
      const taken = new Set<string>(people.map((x: any) => x.employeeId).filter(Boolean).map(String));
      return json({ ok: true, result: await syncEmployee(ctx, conn, token, payrollOn, p, employees, taken, acc.userId, locationId, numberBook(people, employees)) });
    }

    if (action === 'people' || action === 'employees' || action === 'send') {
      if (gaps.length) return json({ ok: false, gaps });
      const needsPeriod = action !== 'employees';
      const { start, end } = body;
      if (needsPeriod && (!isYmd(start) || !isYmd(end) || start > end)) return json({ error: 'Choose the pay period.' }, 400);
      const { token, conn } = await accessFor(sb, ctx.link.connection_id);
      const [{ payrollOn, companyName }, employees, { people, records, tz, names }] = await Promise.all([
        companyPayroll(conn, token), qboQueryAll(conn, token, 'Employee', 'Active IN (true, false)'), employerPeople(ctx.employer.id, needsPeriod ? start : null),
      ]);
      const taken = new Set<string>(people.map((p: any) => p.employeeId).filter(Boolean).map(String));

      if (action === 'employees') {
        const only = Array.isArray(body.personKeys) && body.personKeys.length ? new Set(body.personKeys.map(String)) : null;
        const results: any[] = [];
        const book = numberBook(people, employees);
        for (const p of people) {
          if (only && !only.has(p.key)) continue;
          const r = await syncEmployee(ctx, conn, token, payrollOn, p, employees, taken, acc.userId, locationId, book);
          results.push(r);
          if ((r as any).stop) break;
        }
        return json({ ok: true, results });
      }

      // Hours for the period, from every site of the employer.
      const staffLoc: Record<string, string> = {};
      records.forEach((r: any) => { staffLoc[r.id] = r.location_id; });
      const recordIds = records.map((r: any) => r.id);
      const fromIso = new Date(Date.parse(`${start}T00:00:00Z`) - 86400000).toISOString();
      const toIso = new Date(Date.parse(`${end}T00:00:00Z`) + 2 * 86400000).toISOString();
      const sheets: any[] = [];
      for (let i = 0; i < recordIds.length; i += 200) {
        for (let off = 0; off < 100000; off += 1000) {
          const { data, error } = await sb.from('wf_timesheets').select('id, staff_id, clock_in, actual_hours, paid_break_mins, status')
            .in('staff_id', recordIds.slice(i, i + 200)).gte('clock_in', fromIso).lt('clock_in', toIso)
            .order('id', { ascending: true }).range(off, off + 999);
          if (error) throw new Error(`Could not read the timesheets: ${error.message}`);
          (data || []).forEach((t: any) => sheets.push({ ...t, tz: tz[staffLoc[t.staff_id]] }));
          if (!data || data.length < 1000) break;
        }
      }
      const { data: logRows } = await sb.from('qbo_sync_log').select('ref_id, status, detail, updated_at').eq('kind', 'payroll_hours').like('ref_id', `${ctx.employer.id}:${start}:%`);
      const logBy: Record<string, any> = {};
      (logRows || []).forEach((r: any) => { logBy[String(r.ref_id).split(':').pop() as string] = r; });
      const suggestions = suggestQboMatches(people.filter((p: any) => !p.employeeId), employees.filter((e: any) => e.Active !== false && !taken.has(String(e.Id))));
      const siteNames = [...new Set(Object.values(names))].filter(Boolean).join(', ');

      const rows = people.map((p: any) => {
        // 5.12.269 (Peter, 10 Dec 2026: "payroll needs to be approved in our system lock the time sheets
        // and then send"): only hours in an APPROVED pay run go to QuickBooks. Approving payroll marks
        // its timesheets paid and the database then refuses any change to them, so what is sent can
        // never differ from what was approved. Approved timesheets not yet in a run wait.
        const mine = sheets.filter((t) => p.recordIds.includes(t.staff_id));
        const dh = dayHours(mine.filter((t) => t.status === 'paid'), { start, end });
        const all = dayHours(mine, { start, end });
        const waitingHours = Math.max(0, Math.round((all.hours - dh.hours) * 100) / 100);
        const log = logBy[p.key];
        return {
          key: p.key, name: p.name, employeeId: p.employeeId, suggested: suggestions[p.key] || null,
          needs: p.employeeId ? [] : employeeGaps(p, { payrollOn }), left: !p.active,
          hours: dh.hours, days: dh.days, pending: all.pending, waitingHours, sentDays: log?.detail?.days || {},
          sent: log ? { status: log.status, at: log.updated_at, hours: log.detail?.hours ?? null, error: log.detail?.error || null } : null,
        };
      });

      if (action === 'people') {
        const pays = await payList(ctx.employer.id, people, records, names);
        rows.forEach((r: any) => { r.pay = pays[r.key]?.jobs || []; r.payTask = pays[r.key]?.task || null; r.payrollNumber = people.find((x: any) => x.key === r.key)?.payrollNumber || null; r.startDate = people.find((x: any) => x.key === r.key)?.startDate || null; });
        return json({
          ok: true, companyName, payrollOn,
          employees: employees.map((e: any) => ({ id: String(e.Id), name: e.DisplayName || `${e.GivenName || ''} ${e.FamilyName || ''}`.trim(), active: e.Active !== false })),
          people: rows.map(({ days, sentDays, ...r }: any) => ({ ...r, dayCount: days.length })),
        });
      }

      // send
      if (!rows.some((r: any) => r.hours > 0 || Object.keys(r.sentDays || {}).length)) {
        return json({ ok: false, error: rows.some((r: any) => r.waitingHours > 0 || r.pending > 0)
          ? 'Payroll for this period is not approved yet. In Workforce, Payroll, press Run payroll, check it, then Approve. The hours go to QuickBooks when you approve.'
          : 'There are no approved hours in this pay period.' });
      }
      const only = Array.isArray(body.personKeys) && body.personKeys.length ? new Set(body.personKeys.map(String)) : null;
      const perEmployee: Record<string, number> = {};
      rows.forEach((r: any) => { if (r.employeeId) perEmployee[r.employeeId] = (perEmployee[r.employeeId] || 0) + 1; });
      const results: any[] = [];
      for (const r of rows) {
        if (only && !only.has(r.key)) continue;
        if (!r.employeeId) { if (r.hours > 0) results.push({ key: r.key, name: r.name, result: 'not_linked' }); continue; }
        if (perEmployee[r.employeeId] > 1) { results.push({ key: r.key, name: r.name, result: 'shared_employee' }); continue; }
        const plan = hoursPlan(r.sentDays, r.days);
        if (!plan.create.length && !plan.remove.length) { if (plan.keep.length) results.push({ key: r.key, name: r.name, result: 'in_step', hours: r.hours }); continue; }
        const refId = `${ctx.employer.id}:${start}:${r.key}`;
        const days: Record<string, { id: string; hours: number }> = {};
        plan.keep.forEach((k: any) => { days[k.date] = { id: k.id, hours: k.hours }; });
        // Until a day is taken out it is still in QuickBooks: keep it on record if the send stops half way.
        plan.remove.forEach((x: any) => { days[x.date] = r.sentDays[x.date]; });
        try {
          for (const x of plan.remove) {
            let cur: any = null;
            try { cur = (await qboApi(conn, token, `/timeactivity/${encodeURIComponent(x.id)}`))?.TimeActivity; }
            catch (e) { if (!/not found|inactive|deleted|610/i.test(String((e as any)?.message || ''))) throw e; }
            if (cur?.Id) await qboApi(conn, token, '/timeactivity', { method: 'POST', params: { operation: 'delete' }, body: { Id: String(cur.Id), SyncToken: String(cur.SyncToken ?? '0') } });
            delete days[x.date];
          }
          for (const d of plan.create) {
            const made = await qboApi(conn, token, '/timeactivity', {
              method: 'POST', body: timeActivityBody({ employeeId: r.employeeId, date: d.date, hours: d.hours, note: `Hours from ServOS (${siteNames || ctx.employer.legalName})` }),
            });
            const id = made?.TimeActivity?.Id ? String(made.TimeActivity.Id) : null;
            if (!id) throw new Error('QuickBooks did not answer with the saved hours.');
            days[d.date] = { id, hours: d.hours };
          }
          await writeLog(locationId, conn.realm_id, 'payroll_hours', refId, { status: 'ok', detail: { days, hours: r.hours, employeeId: r.employeeId, by: acc.userId } });
          results.push({ key: r.key, name: r.name, result: Object.keys(days).length ? (plan.remove.length ? 'replaced' : 'sent') : 'removed', hours: r.hours });
        } catch (e) {
          const w = words(e);
          await writeLog(locationId, conn.realm_id, 'payroll_hours', refId, { status: 'error', intuit_tid: (e as any)?.tid || null, detail: { days, hours: r.hours, employeeId: r.employeeId, error: w, by: acc.userId } });
          results.push({ key: r.key, name: r.name, result: 'error', error: w });
          if ((e as any)?.status === 401 || (e as any)?.status === 429) break;
        }
      }
      return json({ ok: true, results });
    }

    return json({ error: `Unknown action ${action}` }, 400);
  } catch (e) {
    return json({ ok: false, error: words(e), reconnect: e instanceof QboError && !!(e as any).reconnect }, 200);
  }
});
