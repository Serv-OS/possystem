// supabase/functions/xero-payroll/index.ts (5.12.150): the Xero Payroll UK sender.
//
// ServOS never runs pay. For one Xero pay period it sends each person's APPROVED hours, from every
// site of their employer, as an approved Xero timesheet; the manager then posts the pay run in
// Xero (Xero lets no app create or post a UK pay run). Rules: _shared/xeroPayrollPlan.js.
//
// POST { action, locationId, ... } (a signed in Ops user with access to the site):
//   status                        employer, connection, payroll scopes, calendars, earnings rates, gaps
//   save_settings {calendarId, earningsRateId}   kept in xero_config.mapping.payroll (this site)
//   people {start, end}           ServOS people of the employer, their Xero employee (linked or
//                                 suggested), hours for the period, what was sent
//   link {personKey, employeeId}  keep (or clear) a person's Xero employee (wf_payroll_ids)
//   send {start, end, personKeys?} create or replace each linked person's timesheet, approved
//
// Needs from Xero: partner permission for the UK Payroll API, and the payroll scopes
// (Back Office, Workforce, Payroll, Connect Xero Payroll). Each send is logged in xero_sync_log
// (kind 'payroll_timesheet', ref_id employer:start:person).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { getValidAccessToken, xeroPayrollApi } from '../_shared/xero.ts';
import {
  hasPayrollScopes, calendarPeriods, timesheetRates, suggestMatches, timesheetLines, existingAction, sendGaps,
} from '../_shared/xeroPayrollPlan.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CLIENT_ID = Deno.env.get('XERO_CLIENT_ID') || '';
const CLIENT_SECRET = Deno.env.get('XERO_CLIENT_SECRET') || '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-second-step',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const isYmd = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false, res: json({ error: 'No access to this location' }, 403) };
  return { ok: true, userId: user.id };
}

/** Xero's refusal in words (a missing partner permission answers 401 or 403 on payroll). */
function xeroWords(e: any): string {
  const m = String(e?.message || e);
  if (e?.status === 401 || e?.status === 403) return 'Xero refused the payroll request. Xero must give ServOS partner permission for UK payroll, and the person who connects must be a Xero payroll administrator. Then press Connect Xero Payroll again.';
  if (/payroll.*not.*set ?up|Payroll is not enabled|organisation.*payroll/i.test(m)) return 'Payroll is not set up in this Xero organisation yet. Finish the payroll set up steps in Xero first.';
  return m.length > 300 ? `${m.slice(0, 300)}…` : m;
}

async function siteContext(locationId: string) {
  const [{ data: vs }, { data: conn }, { data: cfg }] = await Promise.all([
    sb.from('wf_venue_settings').select('employer_id, org_id').eq('location_id', locationId).maybeSingle(),
    sb.from('xero_connections').select('tenant_id, tenant_name, scopes').eq('location_id', locationId).maybeSingle(),
    sb.from('xero_config').select('mapping').eq('location_id', locationId).maybeSingle(),
  ]);
  let employer: any = null;
  if (vs?.employer_id) {
    const { data: e } = await sb.from('wf_employers').select('id, org_id, legal_name, country, tax_ref, payroll_provider').eq('id', vs.employer_id).maybeSingle();
    if (e) employer = { id: e.id, orgId: e.org_id, legalName: e.legal_name, country: e.country, taxRef: e.tax_ref, payrollProvider: e.payroll_provider };
  }
  const settings = (cfg?.mapping as any)?.payroll || {};
  return { employer, connection: conn || null, settings, orgId: vs?.org_id || employer?.orgId || null };
}

/** Every person of the employer across its sites, with their records and site time zones. */
async function employerPeople(employerId: string, start: string) {
  const { data: sites } = await sb.from('wf_venue_settings').select('location_id').eq('employer_id', employerId);
  const locIds = (sites || []).map((s: any) => s.location_id);
  if (!locIds.length) return { people: [], records: [], tz: {} as Record<string, string> };
  const [{ data: locs }, { data: staff }] = await Promise.all([
    sb.from('locations').select('id, name, timezone').in('id', locIds),
    sb.from('wf_staff').select('id, person_id, location_id, name, dob, ni_number, status, leaver_date').in('location_id', locIds),
  ]);
  const tz: Record<string, string> = {};
  (locs || []).forEach((l: any) => { tz[l.id] = l.timezone || 'Europe/London'; });
  const records = (staff || []).filter((s: any) => s.status !== 'leaver' || !s.leaver_date || String(s.leaver_date) >= start);
  const byKey = new Map<string, any>();
  for (const r of records) {
    const key = r.person_id || r.id;
    const p = byKey.get(key) || { key, name: r.name, dob: r.dob, niNumber: r.ni_number, recordIds: [] as string[] };
    p.recordIds.push(r.id);
    if (!p.niNumber && r.ni_number) p.niNumber = r.ni_number;
    if (!p.dob && r.dob) p.dob = r.dob;
    byKey.set(key, p);
  }
  return { people: [...byKey.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))), records, tz };
}

/** One log row per person per period (the unique index is partial, so no upsert). */
async function writeLog(locationId: string, refId: string, fields: Record<string, unknown>) {
  const now = new Date().toISOString();
  const { data: row } = await sb.from('xero_sync_log').select('id').eq('location_id', locationId).eq('kind', 'payroll_timesheet').eq('ref_id', refId).maybeSingle();
  if (row?.id) await sb.from('xero_sync_log').update({ ...fields, updated_at: now }).eq('id', row.id);
  else await sb.from('xero_sync_log').insert({ location_id: locationId, kind: 'payroll_timesheet', ref_id: refId, ...fields });
}

async function allEmployees(token: string, tenant: string) {
  const out: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await xeroPayrollApi(token, tenant, `/employees?page=${page}`);
    const list = r?.employees || [];
    out.push(...list);
    if (list.length < 100) break;
  }
  return out;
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

    if (action === 'status') {
      const out: any = {
        ok: true, employer: ctx.employer, connected: !!ctx.connection, tenantName: ctx.connection?.tenant_name || null,
        payrollScopes: hasPayrollScopes(ctx.connection?.scopes), settings: ctx.settings,
        gaps: sendGaps({ employer: ctx.employer, connection: ctx.connection, settings: ctx.settings }),
        calendars: [], rates: [], periods: [],
      };
      if (ctx.connection && out.payrollScopes) {
        try {
          const { accessToken, tenantId } = await getValidAccessToken(sb, locationId, CLIENT_ID, CLIENT_SECRET);
          const [cals, rates] = await Promise.all([
            xeroPayrollApi(accessToken, tenantId, '/payrollCalendars'),
            xeroPayrollApi(accessToken, tenantId, '/earningsRates'),
          ]);
          out.calendars = (cals?.payrollCalendars || []).map((c: any) => ({ id: c.payrollCalendarID, name: c.name, type: c.calendarType, periods: calendarPeriods(c) }));
          out.rates = timesheetRates(rates?.earningRates || rates?.earningsRates || []).map((r: any) => ({ id: r.earningsRateID, name: r.name, type: r.earningsType, rateType: r.rateType }));
          const cal = out.calendars.find((c: any) => c.id === ctx.settings.calendarId);
          out.periods = cal?.periods || [];
        } catch (e) { out.xeroError = xeroWords(e); }
      }
      return json(out);
    }

    if (action === 'save_settings') {
      const calendarId = String(body.calendarId || '').trim() || null;
      const earningsRateId = String(body.earningsRateId || '').trim() || null;
      const { data: row } = await sb.from('xero_config').select('mapping').eq('location_id', locationId).maybeSingle();
      const mapping = { ...((row?.mapping as any) || {}), payroll: { calendarId, earningsRateId } };
      const q = row
        ? sb.from('xero_config').update({ mapping, updated_at: new Date().toISOString() }).eq('location_id', locationId)
        : sb.from('xero_config').insert({ location_id: locationId, mapping });
      const { error } = await q;
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, settings: mapping.payroll });
    }

    const gaps = sendGaps({ employer: ctx.employer, connection: ctx.connection, settings: ctx.settings });

    if (action === 'link') {
      if (!ctx.employer) return json({ error: gaps[0] }, 400);
      const personKey = String(body.personKey || '');
      if (!personKey) return json({ error: 'personKey required' }, 400);
      // 5.12.152: one Xero employee belongs to ONE ServOS person per employer. Two people on one
      // Xero employee would each replace the other's timesheet and lose hours.
      if (body.employeeId) {
        const { data: clash, error: cErr } = await sb.from('wf_payroll_ids').select('person_key')
          .eq('employer_id', ctx.employer.id).eq('xero_employee_id', String(body.employeeId)).neq('person_key', personKey).limit(1);
        if (cErr) return json({ error: cErr.message }, 400);
        if (clash?.length) return json({ error: 'That Xero employee is already matched to someone else here. If it is the same person working at two sites, link them as one person in Team first; otherwise choose another Xero employee.' }, 400);
      }
      const { error } = await sb.from('wf_payroll_ids').upsert({
        org_id: ctx.employer.orgId, employer_id: ctx.employer.id, person_key: personKey,
        xero_employee_id: body.employeeId ? String(body.employeeId) : null, updated_at: new Date().toISOString(),
      }, { onConflict: 'employer_id,person_key' });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (action === 'people' || action === 'send') {
      if (gaps.length) return json({ ok: false, gaps });
      const { start, end } = body;
      if (!isYmd(start) || !isYmd(end) || start > end) return json({ error: 'Choose the pay period.' }, 400);
      const { accessToken, tenantId } = await getValidAccessToken(sb, locationId, CLIENT_ID, CLIENT_SECRET);
      const cals = await xeroPayrollApi(accessToken, tenantId, '/payrollCalendars');
      const cal = (cals?.payrollCalendars || []).find((c: any) => c.payrollCalendarID === ctx.settings.calendarId);
      if (!cal) return json({ ok: false, gaps: ['The chosen Xero payroll calendar is no longer in Xero. Choose it again.'] });
      const period = calendarPeriods(cal).find((p) => p.start === start && p.end === end);
      if (!period) return json({ error: 'That is not a period of the Xero payroll calendar. Choose the current or the previous one.' }, 400);

      const { people, records, tz } = await employerPeople(ctx.employer.id, start);
      const staffLoc: Record<string, string> = {};
      records.forEach((r: any) => { staffLoc[r.id] = r.location_id; });
      const recordIds = records.map((r: any) => r.id);
      const fromIso = new Date(Date.parse(`${start}T00:00:00Z`) - 86400000).toISOString();
      const toIso = new Date(Date.parse(`${end}T00:00:00Z`) + 2 * 86400000).toISOString();
      const sheets: any[] = [];
      // 5.12.152: paged by id (one read answers at most 1000 rows) and a failed read stops the send,
      // so hours are never sent short.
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
      const [{ data: idRows }, employees, { data: logRows }] = await Promise.all([
        sb.from('wf_payroll_ids').select('person_key, xero_employee_id').eq('employer_id', ctx.employer.id),
        allEmployees(accessToken, tenantId),
        sb.from('xero_sync_log').select('ref_id, status, xero_id, detail, updated_at').eq('kind', 'payroll_timesheet').like('ref_id', `${ctx.employer.id}:${start}:%`),
      ]);
      const linked: Record<string, string | null> = {};
      (idRows || []).forEach((r: any) => { linked[r.person_key] = r.xero_employee_id || null; });
      const unlinkedPeople = people.filter((p: any) => !linked[p.key]);
      const taken = new Set(Object.values(linked).filter(Boolean));
      const suggestions = suggestMatches(unlinkedPeople, employees.filter((e: any) => !taken.has(e.employeeID)));
      const logBy: Record<string, any> = {};
      (logRows || []).forEach((r: any) => { logBy[String(r.ref_id).split(':').pop() as string] = r; });

      const rows = people.map((p: any) => {
        const mine = sheets.filter((t) => p.recordIds.includes(t.staff_id));
        const tl = timesheetLines(mine, { start, end, earningsRateID: ctx.settings.earningsRateId });
        const log = logBy[p.key];
        return {
          key: p.key, name: p.name, employeeId: linked[p.key] || null, suggested: suggestions[p.key] || null,
          hours: tl.hours, days: tl.lines.length, pending: tl.pending, lines: tl.lines,
          sent: log ? { status: log.status, at: log.updated_at, hours: log.detail?.hours ?? null, error: log.detail?.error || null } : null,
        };
      });

      if (action === 'people') {
        return json({ ok: true, period, employees: employees.map((e: any) => ({ id: e.employeeID, name: `${e.firstName || ''} ${e.lastName || ''}`.trim(), endDate: e.endDate || null })), people: rows.map(({ lines, ...r }: any) => r) });
      }

      // send
      const only = Array.isArray(body.personKeys) && body.personKeys.length ? new Set(body.personKeys.map(String)) : null;
      const results: any[] = [];
      // 5.12.152: an employee matched to two ServOS people (matched before the link check) is
      // never sent: each send would replace the other's timesheet and lose hours.
      const perEmployee: Record<string, number> = {};
      rows.forEach((r: any) => { if (r.employeeId) perEmployee[r.employeeId] = (perEmployee[r.employeeId] || 0) + 1; });
      for (const r of rows) {
        if (only && !only.has(r.key)) continue;
        if (!r.employeeId) { results.push({ key: r.key, name: r.name, result: 'not_linked' }); continue; }
        if (perEmployee[r.employeeId] > 1) { results.push({ key: r.key, name: r.name, result: 'shared_employee' }); continue; }
        const refId = `${ctx.employer.id}:${start}:${r.key}`;
        // No approved hours now: a timesheet sent before must not stay in Xero and be paid.
        if (!r.lines.length && !(r.sent && r.sent.status === 'ok')) { results.push({ key: r.key, name: r.name, result: 'no_hours' }); continue; }
        try {
          const found = await xeroPayrollApi(accessToken, tenantId, `/timesheets?filter=${encodeURIComponent(`employeeId==${r.employeeId}`)}`);
          const existing = (found?.timesheets || []).find((t: any) => String(t.startDate || '').slice(0, 10) === start && String(t.endDate || '').slice(0, 10) === end);
          const what = existingAction(existing?.status);
          if (what === 'leave') { results.push({ key: r.key, name: r.name, result: 'already_paid' }); continue; }
          if (!r.lines.length) {
            if (what === 'create') { results.push({ key: r.key, name: r.name, result: 'no_hours' }); continue; }
            if (what === 'revert_and_replace') await xeroPayrollApi(accessToken, tenantId, `/timesheets/${existing.timesheetID}/RevertToDraft`, { method: 'POST' });
            await xeroPayrollApi(accessToken, tenantId, `/timesheets/${existing.timesheetID}`, { method: 'DELETE' });
            await writeLog(locationId, refId, { xero_id: null, status: 'removed', detail: { hours: 0, removed: existing.timesheetID, by: acc.userId } });
            results.push({ key: r.key, name: r.name, result: 'removed', hours: 0 });
            continue;
          }
          if (what === 'revert_and_replace') await xeroPayrollApi(accessToken, tenantId, `/timesheets/${existing.timesheetID}/RevertToDraft`, { method: 'POST' });
          if (what !== 'create') await xeroPayrollApi(accessToken, tenantId, `/timesheets/${existing.timesheetID}`, { method: 'DELETE' });
          const made = await xeroPayrollApi(accessToken, tenantId, '/timesheets', {
            method: 'POST', idempotencyKey: `${refId}:${r.hours}:${Date.now()}`,
            body: JSON.stringify({ payrollCalendarID: ctx.settings.calendarId, employeeID: r.employeeId, startDate: start, endDate: end, timesheetLines: r.lines }),
          });
          const sheetId = made?.timesheet?.timesheetID;
          if (sheetId) await xeroPayrollApi(accessToken, tenantId, `/timesheets/${sheetId}/Approve`, { method: 'POST' });
          await writeLog(locationId, refId, { xero_id: sheetId || null, status: 'ok',
            detail: { hours: r.hours, days: r.days, employeeId: r.employeeId, replaced: what !== 'create', by: acc.userId } });
          results.push({ key: r.key, name: r.name, result: what === 'create' ? 'sent' : 'replaced', hours: r.hours });
        } catch (e) {
          const words = xeroWords(e);
          await writeLog(locationId, refId, { status: 'error', detail: { hours: r.hours, error: words, by: acc.userId } });
          results.push({ key: r.key, name: r.name, result: 'error', error: words });
          if ((e as any)?.status === 401 || (e as any)?.status === 403) break;
        }
      }
      return json({ ok: true, period, results });
    }

    return json({ error: `Unknown action ${action}` }, 400);
  } catch (e) {
    return json({ ok: false, error: xeroWords(e) }, 200);
  }
});
