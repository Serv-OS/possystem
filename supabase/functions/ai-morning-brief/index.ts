// supabase/functions/ai-morning-brief/index.ts
//
// 5.12.225: THE MORNING BRIEF, the first AI agent that writes action items (Peter, 7 Dec 2026).
// At 06:00 on each venue's own clock it reads yesterday's business day against the same day last
// week (the Daily trading figures, the checks), and what is waiting (timesheets to approve, time off
// requests, stock below par). Claude writes a short brief and SUGGESTS action items, chosen only from
// a fixed list of things the server can carry out, each checked here against real data before it
// is saved. It never carries anything out: a person says Yes or No in the app (ai-actions).
//
//   POST { action: 'cron' }                     pg_cron job 'ai-morning-brief' every 15 minutes, with
//                                               the header x-cron-key (vault secret ai_brief_cron_key,
//                                               checked by public.ai_brief_cron_ok), or the service role.
//                                               Each venue at 06:00 to 11:00 its time, brief not written.
//   POST { action: 'run', ops_location_id, pin? }  a manager or owner asks for today's brief now.
//
// One brief per venue per day (ai_briefs unique on venue and day): the row is claimed by insert
// before any read, so two runs at once never write two. Up to 3 tries if one fails. A venue with no
// sales and nothing waiting gets a plain brief with no AI call (it costs nothing). Every Anthropic
// call goes through the AI spend meter (aiFetch, feature 'morning_brief'), against that venue's company.
// Demo venues are left out of the cron (a manual run still works). A company that switched AI off
// (ai_settings.enabled) or this agent off (ai_agent_settings autonomy 'off') gets no brief.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { aiFetch } from '../_shared/aiMeter.ts';
import { aiCallerTools, type Venue } from '../_shared/aiCaller.ts';
import { venueMeta } from '../_shared/ownerSnapshot.js';
import { pagedRows } from '../_shared/pagedRows.js';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { clockOf, dayWindowOf, addDays, chunkDays, sumTrading, countedChecks, ASSISTANT_MODEL } from '../_shared/aiAssistantCore.js';
import {
  briefDue, briefExpiry, briefFigures, candidatesFrom, briefPrompt, parseBriefReply, validateProposals, plainBrief,
  autonomyOf, BRIEF_MAX_TOKENS, BRIEF_MAX_ATTEMPTS,
} from '../_shared/aiActions.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { whoIsAsking, readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_TIMEOUT_MS = 45000;
const READ_TIMEOUT_MS = 25000;
const MAX_PER_TICK = 8;          // the rest are picked up 15 minutes later (the window is five hours)
const MAX_CHECK_ROWS = 5000;     // one day's checks; a venue with more gets the trading figures only
const isMissingTable = (e: any) => !!e && /42P01|PGRST205|does not exist|Could not find the table/i.test(`${e.code || ''} ${e.message || ''}`);

async function callFunction(name: string, body: unknown): Promise<any> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_ROLE}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.error) throw new Error(out?.error || `${name} answered ${res.status}`);
  return out;
}

async function tradingDay(venueId: string, day: string) {
  const parts = await Promise.all(chunkDays(day, day, 120).map(([from, to]) => callFunction('trading-report', { action: 'get', ops_location_id: venueId, from, to })));
  if (parts.some((p) => !p?.ok)) throw new Error('trading-report did not answer ok');
  return sumTrading(parts);
}

// Yesterday's checks, for covers, the average check, voids and the best sellers.
async function checksOf(venue: Venue, day: string) {
  const w = dayWindowOf(day, day, venue.clock);
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ops.from('closed_checks').select('id, closed_at, total, covers, items, voided, status')
      .eq('location_id', venue.id).gte('closed_at', w.fromIso).lt('closed_at', w.endIso)
      .order('closed_at').order('id').range(from, from + 999);
    if (error) throw new Error(`Could not read the sales: ${error.message}`);
    rows.push(...(data ?? []));
    if (rows.length > MAX_CHECK_ROWS) return { checks: [], voids: 0, tooMany: true };
    if (!data || data.length < 1000) break;
  }
  const voids = rows.filter((r) => r?.voided === true || String(r?.status || '').toLowerCase() === 'voided').length;
  return { checks: countedChecks(rows, { demoVenue: venue.demo }).checks, voids, tooMany: false };
}

// The brief for one venue. Returns what happened, for the cron's answer.
async function briefFor(venue: Venue, { force, runBy, userId, existing }: { force: boolean; runBy: string; userId: string | null; existing: any }): Promise<{ venue: string; status: string; actions?: number; error?: string }> {
  const nowMs = Date.now();
  const due = briefDue({ nowMs, clock: venue.clock, existing, force });
  if (!due.due) return { venue: venue.id, status: `skipped:${due.reason}` };

  // CLAIM the day first: an insert (or, for a retry, an update from the state we read). A second
  // run at the same moment finds the row taken and stops.
  let briefId: string | null = null;
  let attempts = 1;
  if (!existing) {
    const { data, error } = await ops.from('ai_briefs').insert({
      org_id: venue.orgId, location_id: venue.id, brief_day: due.briefDay, report_day: due.reportDay, status: 'writing', attempts: 1, run_by: runBy,
    }).select('id').maybeSingle();
    if (error) return { venue: venue.id, status: String((error as any).code) === '23505' ? 'skipped:taken' : 'failed', error: error.message };
    briefId = data?.id ?? null;
  } else {
    attempts = (Number(existing.attempts) || 0) + 1;
    const { data } = await ops.from('ai_briefs').update({ status: 'writing', attempts, run_by: runBy, error: null, updated_at: new Date().toISOString() })
      .eq('id', existing.id).eq('status', existing.status).eq('updated_at', existing.updated_at).select('id').maybeSingle();
    if (!data) return { venue: venue.id, status: 'skipped:taken' };
    briefId = data.id;
  }
  const fail = async (error: string, stop = false) => {
    await ops.from('ai_briefs').update({ status: 'failed', error: error.slice(0, 500), updated_at: new Date().toISOString(), ...(stop ? { attempts: BRIEF_MAX_ATTEMPTS } : {}) }).eq('id', briefId);
    return { venue: venue.id, status: 'failed', error };
  };

  try {
    const compareDay = addDays(due.reportDay, -7);
    const [now, before, chk, snap] = await Promise.all([
      tradingDay(venue.id, due.reportDay),
      tradingDay(venue.id, compareDay).catch(() => sumTrading([])),
      checksOf(venue, due.reportDay),
      callFunction('manager-snapshot', { action: 'snapshot', ops_location_id: venue.id }).catch((e) => { console.error('[ai-morning-brief] snapshot', venue.id, e?.message); return null; }),
    ]);
    const figures: any = briefFigures({ now, before, checks: chk.checks, voids: chk.voids, currency: venue.currency, reportDay: due.reportDay, compareDay });
    // 5.12.355: a food hall office site's takings are its kitchens' rent; a failed read is said, never 0.
    if ((now as any).rent != null) figures.hall_rent = (now as any).rent;
    if ((now as any).rent_error) figures.hall_rent_error = (now as any).rent_error;

    // What could be suggested, less anything already waiting for an answer.
    const cand = candidatesFrom(snap, { timeZone: venue.clock.timeZone, currency: venue.currency });
    const { data: waiting } = await ops.from('ai_actions').select('kind, target_key').eq('location_id', venue.id).eq('status', 'pending').limit(500);
    const taken = new Set((waiting ?? []).map((w: any) => `${w.kind}|${w.target_key}`));
    const list = cand.list.filter((c) => !taken.has(`${c.kind}|${c.target_key}`));
    const byRef: Record<string, any> = {};
    for (const c of list) byRef[c.ref] = c;

    let body: any; let proposals: any[] = [];
    if (!figures.net_sales && !figures.checks && !list.length && !figures.hall_rent_error) {
      body = plainBrief(figures, venue.name);
    } else {
      if (!ANTHROPIC_API_KEY) return await fail('The AI is not set up yet (no key).', true);
      const other = {
        orders_waiting_approval: Array.isArray(snap?.kitchen?.approvals) ? snap.kitchen.approvals.length : 0,
        open_maintenance_jobs: snap?.ops?.openMaintenance ?? null, active_alerts: snap?.ops?.activeAlerts ?? null,
        checks_not_read: chk.tooMany || undefined,
      };
      const { system, user } = briefPrompt({ venueName: venue.name, figures, candidates: list, other, currency: venue.currency });
      const metered = aiFetch(ops, { feature: 'morning_brief', locationId: venue.id, userId });
      const res = await metered('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
        headers: { 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: ASSISTANT_MODEL, max_tokens: BRIEF_MAX_TOKENS, system, messages: [{ role: 'user', content: user }] }),
      });
      const out = await res.json().catch(() => null);
      if (!res.ok) {
        // The allowance said no: not tried again today (it would say no again).
        if (out?.code === 'ai_limit') return await fail(out?.error?.message || 'The AI allowance for this month is used up.', true);
        return await fail(`The AI could not answer (${res.status}).`);
      }
      const text = (Array.isArray(out?.content) ? out.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n');
      const parsed = parseBriefReply(text);
      if (!parsed || !parsed.bullets.length) return await fail('The AI answer could not be read.');
      proposals = validateProposals(parsed.actions, byRef);
      body = { bullets: parsed.bullets, figures, by: 'ai' };
    }

    // 5.12.355 review: the brief says so when the food hall rent could not be read (never shown as 0).
    if (figures.hall_rent_error && Array.isArray(body?.bullets)) body.bullets.unshift({ text: `${figures.hall_rent_error}, so the takings above may be short of the rent from the kitchens.`, labour: false });
    const { error: upErr } = await ops.from('ai_briefs').update({ status: 'ok', body, error: null, updated_at: new Date().toISOString() }).eq('id', briefId);
    if (upErr) return await fail(upErr.message);

    // The suggestions. One at a time so one already waiting (the unique index) never stops the rest.
    const expiresAt = briefExpiry(due.briefDay, venue.clock);
    let saved = 0;
    for (const p of proposals) {
      const { error } = await ops.from('ai_actions').insert({
        org_id: venue.orgId, location_id: venue.id, agent: 'morning_brief', kind: p.kind, target_key: p.target_key,
        title: p.title, why: p.why, payload: p.payload, status: 'pending', brief_id: briefId, expires_at: expiresAt,
      });
      if (!error) saved += 1;
      else if (String((error as any).code) !== '23505') console.error('[ai-morning-brief] action', venue.id, error.message);
    }
    return { venue: venue.id, status: 'ok', actions: saved };
  } catch (e) {
    console.error('[ai-morning-brief]', venue.id, (e as Error)?.message);
    return await fail((e as Error)?.message || 'failed');
  }
}

// Companies that switched AI off, or this agent off.
async function switchedOff(): Promise<Set<string>> {
  const off = new Set<string>();
  const [{ data: s }, { data: a, error: aErr }] = await Promise.all([
    ops.from('ai_settings').select('org_id, enabled').eq('enabled', false),
    ops.from('ai_agent_settings').select('org_id, autonomy').eq('agent', 'morning_brief'),
  ]);
  for (const r of s ?? []) off.add(String((r as any).org_id));
  if (!aErr) for (const r of a ?? []) if (autonomyOf((r as any).autonomy) === 'off') off.add(String((r as any).org_id));
  return off;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { body = {}; }
  const action = String(body?.action || '');

  try {
    // ── the cron: every venue that is at 06:00 now ──────────────────────────────────────────
    if (action === 'cron') {
      const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
      const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
      if (!service) {
        // Fails closed: no key, a wrong key, or no check function (the SQL not run) is refused.
        if (!key) return json({ error: 'not authorised' }, 401);
        const { data: okKey, error } = await ops.rpc('ai_brief_cron_ok', { p_key: key });
        if (error || okKey !== true) return json({ error: 'not authorised' }, 403);
      }

      const locs = await pagedRows('venues', () => ops.from('locations').select('id, org_id, is_demo').order('id'));
      const off = await switchedOff();
      const ids = locs.filter((l: any) => l.is_demo !== true && !(l.org_id && off.has(String(l.org_id)))).map((l: any) => l.id);
      if (!ids.length) return json({ ok: true, venues: 0, results: [] });
      const plocs = await pagedRows('Platform venues', () => platform.from('locations').select('id, ops_location_id, name, timezone, currency, business_day_start').order('id'));
      const meta: any = venueMeta(ids, plocs, []);
      const orgOf: Record<string, string | null> = {};
      for (const l of locs) orgOf[(l as any).id] = (l as any).org_id ?? null;

      const since = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      const { data: rows, error: bErr } = await ops.from('ai_briefs').select('id, location_id, brief_day, status, attempts, created_at, updated_at').gte('brief_day', since).limit(5000);
      if (bErr && isMissingTable(bErr)) return json({ ok: false, error: 'Needs the database update 20270109a. Nothing was run.' }, 503);
      if (bErr) throw new Error(bErr.message);
      const existingOf = (id: string, day: string) => (rows ?? []).find((r: any) => r.location_id === id && String(r.brief_day) === day) || null;

      const nowMs = Date.now();
      const dueList: { venue: Venue; existing: any }[] = [];
      for (const id of ids) {
        const m = meta[id];
        if (!m?.found) continue;   // no Platform row: no clock to go by
        const venue: Venue = { id, name: m.name, currency: m.currency, clock: clockOf({ timeZone: m.tz, dayStart: m.dayStart }), demo: false, orgId: orgOf[id] };
        const probe = briefDue({ nowMs, clock: venue.clock, existing: null });
        if (probe.reason === 'too_early' || probe.reason === 'too_late' || probe.reason === 'day_not_started') continue;
        const existing = existingOf(id, probe.briefDay);
        if (briefDue({ nowMs, clock: venue.clock, existing }).due) dueList.push({ venue, existing });
        if (dueList.length >= MAX_PER_TICK) break;
      }
      const results: any[] = [];
      for (let i = 0; i < dueList.length; i += 2) {
        results.push(...await Promise.all(dueList.slice(i, i + 2).map((d) => briefFor(d.venue, { force: false, runBy: service ? 'service_role' : 'cron_key', userId: null, existing: d.existing }))));
      }
      return json({ ok: true, venues: ids.length, due: dueList.length, results });
    }

    // ── a manager asks for today's brief now ────────────────────────────────────────────────
    if (action === 'run') {
      const loc = typeof body?.ops_location_id === 'string' ? body.ops_location_id.trim() : '';
      if (!UUID.test(loc)) return json({ error: 'Say which venue.' }, 400);
      const pin = body?.pin != null ? String(body.pin).trim() : '';
      const who = await whoIsAsking(req, loc, pin, { what: 'the morning brief' });
      if (!who.ok) return who.res;
      if (!who.caller.mayApprove || who.caller.level !== 'full') return json({ error: 'A manager or owner can ask for the brief.' }, 403);
      const venue = (await readVenues([loc]))[loc];
      if (venue.orgId && (await switchedOff()).has(String(venue.orgId))) return json({ error: 'AI is switched off for your company.' }, 403);
      const today = briefDue({ nowMs: Date.now(), clock: venue.clock, existing: null, force: true }).briefDay;
      const { data: existing, error: eErr } = await ops.from('ai_briefs').select('id, location_id, brief_day, status, attempts, created_at, updated_at').eq('location_id', loc).eq('brief_day', today).maybeSingle();
      if (eErr && isMissingTable(eErr)) return json({ error: 'The morning brief needs a database update (20270109a).' }, 503);
      const r = await briefFor(venue, { force: true, runBy: 'manual', userId: who.caller.userId, existing: existing ?? null });
      if (r.status === 'ok') return json({ ok: true, actions: r.actions ?? 0 });
      if (r.status.startsWith('skipped')) return json({ ok: true, already: true });
      return json({ error: r.error || 'The brief could not be written just now. Try again later.' }, 502);
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    console.error('[ai-morning-brief]', (e as Error)?.message);
    return json({ error: 'The morning brief could not run just now.' }, 500);
  }
});
