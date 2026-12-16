// supabase/functions/ai-actions/index.ts
//
// 5.12.225: AI ACTION ITEMS (Peter, 7 Dec 2026). The AI suggests; a person says Yes or No; only on
// Yes does the server carry it out. Every agent starts at "Suggests only": nothing here lets the AI
// write by itself. The rules are in _shared/aiActions.js (pure, tested).
//
//   POST { action: 'list', ops_location_id?, pin?, history? }
//     200 { ok, items: [...], briefs: [...], may_approve, needs_update? }
//         items: waiting ones, then the last two days' answered ones (history: the last 200 answered,
//         the audit log, for Back Office). briefs: the latest morning brief per venue.
//   POST { action: 'decide', id, decision: 'yes' | 'no', ops_location_id?, pin? }
//     200 { ok, item }   the item as it now stands (done, failed, declined), with its words
//     403/409            not this person's to answer, already answered, expired
//
// WHO (the same rule as ai-assistant, one copy in _shared/aiCaller.ts): a Back Office login (Owner
// app, Back Office) over the venues it reaches; a Manager app device paired to ops_location_id with
// the staff PIN read here. A write item (timesheet, time off, supplier order) is answered only by
// someone manager-approve would let do it by hand: a PIN holder with approvals (manager, owner, or
// the manager_approvals permission), or an owner, admin or manager login. Supervisors and staff see
// the items; a manager answers them.
//
// ON YES: the item is flipped from pending in ONE update (where status = 'pending' and not expired),
// so a double tap, or two phones at once, can never run it twice. Then it runs through
// manager-approve, server to server, carrying the caller's OWN sign in and PIN: manager-approve's
// device fence, PIN check, venue fence and wf_audit row all apply exactly as when the person does it
// by hand. Its answer is stored on the item (done or failed). ON NO: declined, nothing runs.
// ai_actions is the audit log: rows are never deleted.
//
// 5.12.227: a POS paired to the venue (aiCaller.ts arm (c)) answers the Device doctor's items from
// the Status drawer with a manager PIN (only those: a POS never sees or answers a timesheet or a
// time off request). And the Device doctor's level per company:
//   POST { action: 'agent_settings' }                         200 { ok, device_doctor, may_change }
//   POST { action: 'set_agent', agent: 'device_doctor', autonomy: 'heal'|'suggest'|'off' }
//        an owner or admin Back Office login only, for their own company (ai_agent_settings).
//
// 5.12.228: the AI impact page (Back Office, AI Assistant, AI impact; the Owner app home card).
// 5.12.234: AI alerts on this phone or computer (ai-notify sends them):
//   POST { action: 'alerts_get' | 'alerts_off', token }       200 { ok, on, level }
//   POST { action: 'alerts_set', level: 'all'|'urgent', platform: 'apns'|'webpush', token|subscription, open_url }
//   A Manager app device (venue alerts, shared device) or an office login (web push). Never a POS.
//
//   POST { action: 'impact', period?: 'this_month'|'last_month'|'last_30_days'|'last_90_days'|'this_year', ops_location_id? }
//     200 { ok, venues, period, totals, per_venue, by_kind, by_agent, weeks, cost_by_feature, minutes, capped, money_shown, empty }
//   A Back Office login only (the Owner app is one), over caller.allowed, or one venue of it. Read
//   only, no AI call. Every figure is counted from rows (_shared/aiImpact.js, pure, tested); hours
//   saved is an estimate from the fixed minutes in IMPACT_MINUTES. A view level login gets no money.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { aiCallerTools } from '../_shared/aiCaller.ts';
import {
  parseDecision, mayDecide, stillOpen, flipTo, isWriteKind, approveBody, outcomeOf, resultWords, briefForLevel, itemForLevel, EXPIRED_WORDS,
} from '../_shared/aiActions.js';
// 5.12.233: the morning brief's switch in the AI Manager: on (suggest) or off. No row means on.
const BRIEF_AGENT = 'morning_brief';
const BRIEF_LEVELS = ['suggest', 'off'];
const briefLevelOf = (v: unknown) => (v === 'off' ? 'off' : 'suggest');
import { isDoctorKind, doctorPayload, topicOf, DOCTOR_AGENT, DOCTOR_AUTONOMY, doctorAutonomyOf, AUTONOMY_WORDS } from '../_shared/deviceDoctor.js';
import { runDoctorAction } from '../_shared/deviceDoctorExec.ts';
import { cleanAlertDevice, cleanOpenUrl, isUrgent } from '../_shared/aiNotify.js';
import { SHIFT_AGENT, SHIFT_LEVELS, shiftLevelOf } from '../_shared/shiftManager.js';
import { OPS_AGENTS, OPS_LEVELS, opsLevelOf } from '../_shared/opsAgents.js';
import {
  pickImpactVenues, impactClock, impactPeriod, impactFrom, isPrinterFix, nextFixes, fixWindow, ticketsAfterFix,
  MAX_ROWS, PAGE_ROWS, MAX_FIXES_CHECKED,
} from '../_shared/aiImpact.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { whoIsAsking, readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NEEDS_UPDATE = 'Action items need a database update (20270109a). Nothing was changed.';
const isMissingTable = (e: any) => !!e && /42P01|PGRST205|does not exist|Could not find the table/i.test(`${e.code || ''} ${e.message || ''}`);
const ITEM_COLS = 'id, org_id, location_id, agent, kind, target_key, title, why, payload, status, created_at, expires_at, decided_by_name, decided_by_kind, decided_at, finished_at, result';
// A write gets a minute: a lost answer must not read as a refusal (the item then says to check by hand).
const APPROVE_TIMEOUT_MS = 60000;

// What a screen is shown of an item: never the raw payload ids beyond what it needs.
// 5.12.311: every item this function answers goes through here, so a note about pay never reaches a
// person who may not see pay (null: leave it out).
function shape(row: any, caller: any, names: Record<string, string>) {
  const item: any = itemForLevel(row, caller.level);
  if (!item) return null;
  const p = item.payload || {};
  return {
    id: item.id, location_id: item.location_id, venue: names[item.location_id] || '', agent: item.agent,
    kind: item.kind, is_write: isWriteKind(item.kind), topic: topicOf(item), title: item.title, why: item.why || '',
    // 5.12.237: the AI Manager puts urgent items under Do now, and links a note to the screen that fixes it.
    urgent: isUrgent(item), open: typeof p.open === 'string' ? p.open.slice(0, 30) : null,
    lines: Array.isArray(p.display) ? p.display.slice(0, 30) : [],
    decision: item.kind === 'timeoff.decide' ? (p.decision || null) : null,
    status: item.status, created_at: item.created_at, expires_at: item.expires_at,
    decided_by_name: item.decided_by_name || null, decided_by_kind: item.decided_by_kind || null, decided_at: item.decided_at || null, finished_at: item.finished_at || null,
    result_words: resultWords(item),
    can_decide: item.status === 'pending' && mayDecide(caller, item).ok,
  };
}

// Pending items past their time are marked expired when anyone looks (the audit log keeps them).
async function expireOld(venueIds: string[]) {
  if (!venueIds.length) return;
  await ops.from('ai_actions').update({ status: 'expired', finished_at: new Date().toISOString(), result: { ok: false, error: EXPIRED_WORDS } })
    .in('location_id', venueIds).eq('status', 'pending').lte('expires_at', new Date().toISOString());
}

// Is the thing still waiting? A timesheet someone approved by hand, or a time off request already
// answered, is not run again: the item is closed as already dealt with.
async function stillWaiting(item: any): Promise<string | null> {
  const id = item?.payload?.target_id;
  if (item.kind === 'timesheet.approve') {
    const { data: ts } = await ops.from('wf_timesheets').select('id, location_id, status, clock_out').eq('id', id).maybeSingle();
    if (!ts || ts.location_id !== item.location_id) return 'That timesheet is no longer there. Nothing was done.';
    if (!ts.clock_out) return 'That shift is open again. Nothing was done.';
    if (ts.status === 'approved' || ts.status === 'paid') return 'Already approved. Nothing was done.';
  }
  // 5.12.235: the Shift manager's clock out. Someone clocked them out already: nothing to do.
  if (item.kind === 'timesheet.clock_out') {
    const { data: ts } = await ops.from('wf_timesheets').select('id, location_id, clock_out').eq('id', id).maybeSingle();
    if (!ts || ts.location_id !== item.location_id) return 'That timesheet is no longer there. Nothing was done.';
    if (ts.clock_out) return 'Already clocked out. Nothing was done.';
  }
  // 5.12.255: a swap someone already decided (or the person cancelled) is not run again.
  if (item.kind === 'swap.decide') {
    const { data: rq } = await ops.from('wf_swap_requests').select('id, location_id, status').eq('id', id).maybeSingle();
    if (!rq || rq.location_id !== item.location_id) return 'That swap request is no longer there. Nothing was done.';
    if (rq.status !== 'pending') return 'Already decided. Nothing was done.';
  }
  if (item.kind === 'timeoff.decide') {
    const { data: lv } = await ops.from('wf_time_off').select('id, location_id, status').eq('id', id).maybeSingle();
    if (!lv || lv.location_id !== item.location_id) return 'That time off request is no longer there. Nothing was done.';
    if (lv.status !== 'pending') return 'Already answered. Nothing was done.';
  }
  return null;
}

// 5.12.228: every row of a read, a page of PAGE_ROWS at a time (PostgREST answers at most 1000 rows a
// call), up to MAX_ROWS. capped: true when it stopped before the end, so the page says so.
async function readAllRows(build: (from: number, to: number) => any): Promise<{ rows: any[]; capped: boolean; error: any }> {
  const rows: any[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_ROWS) {
    const { data, error } = await build(from, from + PAGE_ROWS - 1);
    if (error) return { rows, capped: false, error };
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE_ROWS) return { rows, capped: false, error: null };
  }
  return { rows, capped: true, error: null };
}

const IMPACT_ACTION_COLS = 'id, location_id, agent, kind, status, decided_by_kind, created_at, decided_at, finished_at, payload, result';

// The AI impact page's numbers (read only). venueIds: already fenced to caller.allowed.
async function impactOf(caller: any, venueIds: string[], periodKey: string, allVenues: boolean) {
  const venues = await readVenues(venueIds);
  const list = venueIds.map((id) => ({ id, name: venues[id]?.name || 'Venue', clock: venues[id]?.clock || {} }));
  const clock = impactClock(list);
  const period = impactPeriod(periodKey, clock);
  const level = caller.level === 'full' ? 'full' : 'view';
  const inPeriod = (q: any, col = 'created_at') => q.gte(col, period.fromIso).lt(col, period.endIso);

  const [acts, briefs, usage] = await Promise.all([
    readAllRows((a, b) => inPeriod(ops.from('ai_actions').select(IMPACT_ACTION_COLS).in('location_id', venueIds)).order('created_at').order('id').range(a, b)),
    readAllRows((a, b) => inPeriod(ops.from('ai_briefs').select('id, location_id, created_at').in('location_id', venueIds).eq('status', 'ok')).order('created_at').order('id').range(a, b)),
    level === 'full'
      ? readAllRows((a, b) => inPeriod(ops.from('ai_usage').select('id, location_id, feature, status, cost_usd, worst_usd, created_at').in('location_id', venueIds)).order('created_at').order('id').range(a, b))
      : Promise.resolve({ rows: [], capped: false, error: null }),
  ]);
  if (acts.error && isMissingTable(acts.error)) return { needs_update: true };
  for (const r of [acts, briefs, usage]) if (r.error && !isMissingTable(r.error)) throw new Error(r.error.message);

  // The company's AI use not tied to a venue (all venues, an owner or admin only: it is company wide).
  let orgUsage: { rows: any[]; capped: boolean } = { rows: [], capped: false };
  if (level === 'full' && allVenues && caller.orgId && ['owner', 'admin', 'super_admin'].includes(String(caller.officeRole || ''))) {
    const r = await readAllRows((a, b) => inPeriod(ops.from('ai_usage').select('id, location_id, feature, status, cost_usd, worst_usd, created_at').eq('org_id', caller.orgId).is('location_id', null)).order('created_at').order('id').range(a, b));
    if (!r.error) orgUsage = r;
  }

  // Tickets that printed after each printer fix (one small read per fix, at most MAX_FIXES_CHECKED).
  const fixes = acts.rows.filter(isPrinterFix);
  const next = nextFixes(acts.rows);
  const afterFix: Record<string, number> = {};
  const checked = fixes.slice(0, MAX_FIXES_CHECKED);
  for (let i = 0; i < checked.length; i += 10) {
    await Promise.all(checked.slice(i, i + 10).map(async (f: any) => {
      const w = fixWindow(f, next[f.id]);
      const { data, error } = await ops.from('print_jobs').select('id, printer_id, job_type, status, printed_at, created_at')
        .eq('location_id', f.location_id).eq('printer_id', f.payload.printer_id).gte('created_at', w.fromIso).lt('created_at', w.toIso)
        .order('created_at').limit(PAGE_ROWS);
      if (!error) afterFix[f.id] = ticketsAfterFix(data ?? [], { printerId: f.payload.printer_id, ...w });
    }));
  }

  const out = impactFrom({
    actions: acts.rows, briefs: briefs.rows, usage: [...usage.rows, ...orgUsage.rows], afterFix, venues: list, period, clock, level,
    capped: { actions: acts.capped, usage: usage.capped || orgUsage.capped, briefs: briefs.capped, fixes: fixes.length > MAX_FIXES_CHECKED },
  });
  return { ...out, venues: list.map((v) => ({ id: v.id, name: v.name })) };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: any; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const action = String(body?.action || '');
  const loc = typeof body?.ops_location_id === 'string' ? body.ops_location_id.trim() : '';
  if (loc && !UUID.test(loc)) return json({ error: 'That venue is not one of yours.' }, 403);
  const pin = body?.pin != null ? String(body.pin).trim() : '';

  try {
    const who = await whoIsAsking(req, loc, pin, { what: 'action items', levelNeeded: false });
    if (!who.ok) return who.res;
    const caller = who.caller;
    const venueIds = loc ? caller.allowed.filter((id) => id === loc) : caller.allowed;
    // 5.12.227: the agent switch (Back Office, AI Assistant, Action items). Owners and admins only.
    const mayChangeAgents = caller.kind === 'office' && ['owner', 'admin', 'super_admin'].includes(String(caller.officeRole || '')) && !!caller.orgId;

    if (action === 'agent_settings') {
      if (caller.kind !== 'office' || !caller.orgId) return json({ ok: true, device_doctor: null, morning_brief: null, may_change: false });
      // 5.12.233: every agent the AI Manager lists (Device doctor, morning brief).
      const { data, error } = await ops.from('ai_agent_settings').select('agent, autonomy').eq('org_id', caller.orgId).in('agent', [DOCTOR_AGENT, BRIEF_AGENT, SHIFT_AGENT, ...OPS_AGENTS]);
      if (error && isMissingTable(error)) return json({ ok: true, device_doctor: null, morning_brief: null, may_change: false, needs_update: true });
      const rows = (data ?? []) as any[];
      const level = doctorAutonomyOf(rows.find((r) => r.agent === DOCTOR_AGENT)?.autonomy);
      const brief = briefLevelOf(rows.find((r) => r.agent === BRIEF_AGENT)?.autonomy);
      const shift = shiftLevelOf(rows.find((r) => r.agent === SHIFT_AGENT)?.autonomy);
      // 5.12.236: Stock, Customers, Cards and cash (On or Off; no row = On).
      const opsLevels = Object.fromEntries(OPS_AGENTS.map((a) => [a, { level: opsLevelOf(rows.find((r) => r.agent === a)?.autonomy) }]));
      return json({ ok: true, device_doctor: { level, words: AUTONOMY_WORDS[level] }, morning_brief: { level: brief }, shift_manager: { level: shift }, ...opsLevels, may_change: mayChangeAgents });
    }
    if (action === 'set_agent') {
      if (!mayChangeAgents) return json({ error: 'Only an owner or admin can change this.' }, 403);
      const agent = String(body?.agent || '');
      const want = String(body?.autonomy || '');
      if (agent === DOCTOR_AGENT) {
        if (!DOCTOR_AUTONOMY.includes(want)) return json({ error: 'Choose Fix by itself, Suggest only or Off.' }, 400);
      } else if (agent === SHIFT_AGENT) {
        if (!SHIFT_LEVELS.includes(want)) return json({ error: 'Choose On or Off.' }, 400);
      } else if ((OPS_AGENTS as readonly string[]).includes(agent)) {
        if (!(OPS_LEVELS as readonly string[]).includes(want)) return json({ error: 'Choose On or Off.' }, 400);
      } else if (agent === BRIEF_AGENT) {
        if (!BRIEF_LEVELS.includes(want)) return json({ error: 'Choose On or Off.' }, 400);
      } else {
        return json({ error: 'That AI agent cannot be changed here.' }, 400);
      }
      const { error } = await ops.from('ai_agent_settings').upsert(
        { org_id: caller.orgId, agent, autonomy: want, updated_at: new Date().toISOString(), updated_by: caller.userId },
        { onConflict: 'org_id,agent' },
      );
      if (error) {
        if (/23514|check constraint/i.test(`${(error as any).code || ''} ${error.message || ''}`)) return json({ error: 'This needs the database update 20270111a first. Nothing was changed.' }, 503);
        throw new Error(error.message);
      }
      if (agent === BRIEF_AGENT) return json({ ok: true, morning_brief: { level: want }, may_change: true });
      if (agent === SHIFT_AGENT) return json({ ok: true, shift_manager: { level: want }, may_change: true });
      if ((OPS_AGENTS as readonly string[]).includes(agent)) return json({ ok: true, [agent]: { level: want }, may_change: true });
      return json({ ok: true, device_doctor: { level: want, words: AUTONOMY_WORDS[want] }, may_change: true });
    }

    // ── 5.12.234: AI alerts on this phone or computer ─────────────────────────────────────
    // A Manager app device: about its one venue (a shared device, so a venue alert). An office
    // login: every venue it reaches, in a browser (web push). A POS never gets alerts (it has the
    // Status drawer). Anyone who may see the items may turn alerts on for themselves.
    if (action === 'alerts_get' || action === 'alerts_set' || action === 'alerts_off') {
      if (caller.pos) return json({ error: 'The POS shows these in Status.' }, 403);
      const app = caller.kind === 'office' ? 'office' : 'manager';
      if (app === 'manager' && !loc) return json({ error: 'That venue is not one of yours.' }, 403);
      const mine = (q: any) => (app === 'manager' ? q.eq('app', 'manager').eq('location_id', loc) : q.eq('app', 'office').eq('user_id', caller.userId));
      const token = String(body?.token || body?.subscription?.endpoint || '').trim();
      if (action === 'alerts_get') {
        if (!token) return json({ ok: true, on: false, level: null });
        const { data, error } = await mine(ops.from('ai_alert_devices').select('level').eq('token', /^[0-9a-f]+$/i.test(token) ? token.toLowerCase() : token)).maybeSingle();
        if (error && isMissingTable(error)) return json({ ok: true, on: false, level: null, needs_update: true });
        if (error) throw new Error(error.message);
        return json({ ok: true, on: !!data && data.level !== 'off', level: data?.level ?? null });
      }
      if (action === 'alerts_off') {
        if (!token) return json({ ok: true, on: false });
        // Set to off, never deleted here (this file never deletes; ai-notify forgets gone phones).
        const { error } = await mine(ops.from('ai_alert_devices').update({ level: 'off', updated_at: new Date().toISOString() }).eq('token', /^[0-9a-f]+$/i.test(token) ? token.toLowerCase() : token));
        if (error && !isMissingTable(error)) throw new Error(error.message);
        return json({ ok: true, on: false });
      }
      const clean = cleanAlertDevice(body);
      if (!clean.ok) return json({ error: clean.error }, 400);
      if (app === 'office' && clean.row.platform !== 'webpush') return json({ error: 'Alerts on this app come with its next update. Use Back Office in a browser for now.' }, 400);
      const orgId = app === 'office' ? (caller.orgId || null) : ((await ops.from('locations').select('org_id').eq('id', loc).maybeSingle()).data?.org_id ?? null);
      const row = {
        ...clean.row, app, org_id: orgId,
        location_id: app === 'manager' ? loc : null, user_id: app === 'office' ? caller.userId : null,
        open_url: cleanOpenUrl(body?.open_url), updated_at: new Date().toISOString(),
      };
      // One row per phone: a phone that moves venue, or changes hands, is re-pointed, and starts
      // fresh (no old items told about again).
      const { error } = await ops.from('ai_alert_devices').upsert({ ...row, last_sent_at: null, last_item_at: new Date().toISOString() }, { onConflict: 'platform,token' });
      if (error) {
        if (isMissingTable(error)) return json({ error: 'AI alerts need the database update 20270113a. Nothing was changed.' }, 503);
        throw new Error(error.message);
      }
      return json({ ok: true, on: row.level !== 'off', level: row.level });
    }

    // ── 5.12.228: the AI impact page ──────────────────────────────────────────────────────
    if (action === 'impact') {
      if (caller.kind !== 'office') return json({ error: 'The AI impact page is in Back Office and the Owner app.' }, 403);
      const pick = pickImpactVenues(caller.allowed, loc || null);
      if (!pick.ok) return json({ error: pick.error }, 403);
      const res = await impactOf(caller, pick.ids, String(body?.period || 'this_month'), !loc);
      if ((res as any).needs_update) return json({ ok: true, needs_update: true, venues: [], empty: true });
      return json({ ok: true, ...res });
    }

    // ── list ──────────────────────────────────────────────────────────────────────────────
    if (action === 'list') {
      try { await expireOld(venueIds); } catch { /* the read below still answers */ }
      const history = body?.history === true;
      const since = new Date(Date.now() - 2 * 86400000).toISOString();
      const [pend, done, briefs, devs] = await Promise.all([
        ops.from('ai_actions').select(ITEM_COLS).in('location_id', venueIds).eq('status', 'pending').order('created_at').order('id').limit(100),
        history
          ? ops.from('ai_actions').select(ITEM_COLS).in('location_id', venueIds).neq('status', 'pending').order('created_at', { ascending: false }).order('id').limit(200)
          : ops.from('ai_actions').select(ITEM_COLS).in('location_id', venueIds).neq('status', 'pending').gte('created_at', since).order('created_at', { ascending: false }).order('id').limit(50),
        ops.from('ai_briefs').select('id, location_id, brief_day, report_day, body, created_at').in('location_id', venueIds).eq('status', 'ok')
          .gte('created_at', since).order('brief_day', { ascending: false }).limit(200),
        // 5.12.226: the Device doctor's last look per venue (a missing table before 20270110a is no error).
        ops.from('device_doctor_state').select('location_id, last_run_at, summary').in('location_id', venueIds).limit(200),
      ]);
      const err = pend.error || done.error || briefs.error;
      if (err && isMissingTable(err)) return json({ ok: true, items: [], briefs: [], may_approve: caller.mayApprove, needs_update: true });
      if (err) throw new Error(err.message);
      const venues = await readVenues(venueIds);
      const names: Record<string, string> = {};
      for (const v of Object.values(venues)) names[v.id] = v.name;
      const latest: Record<string, any> = {};
      for (const b of briefs.data ?? []) if (!latest[b.location_id]) latest[b.location_id] = b;
      // Labour and profit never reach someone who may not see them (a supervisor; staff see none).
      const level = caller.level === 'full' ? 'full' : 'view';
      // A POS sees only the Device doctor's items, and no brief.
      const forPos = (rows: any[]) => (caller.pos ? rows.filter((i) => i.agent === DOCTOR_AGENT) : rows);
      return json({
        ok: true, may_approve: caller.mayApprove,
        items: forPos([...(pend.data ?? []), ...(done.data ?? [])]).map((i) => shape(i, caller, names)).filter(Boolean),
        devices: devs.error ? [] : (devs.data ?? []).map((d: any) => ({
          location_id: d.location_id, last_run_at: d.last_run_at,
          summary: { printers: d.summary?.printers, printers_ok: d.summary?.printers_ok, printers_down: d.summary?.printers_down, stuck_tickets: d.summary?.stuck_tickets, network_down: d.summary?.network_down, weak_wifi: d.summary?.weak_wifi, old_app: d.summary?.old_app },
        })),
        briefs: caller.level === 'none' || caller.pos ? [] : Object.values(latest).map((b: any) => ({
          id: b.id, location_id: b.location_id, venue: names[b.location_id] || '', brief_day: b.brief_day, report_day: b.report_day,
          created_at: b.created_at, ...briefForLevel(b.body || {}, level),
        })),
      });
    }

    // ── decide ────────────────────────────────────────────────────────────────────────────
    if (action === 'decide') {
      const id = String(body?.id || '');
      if (!UUID.test(id)) return json({ error: 'That action item was not found.' }, 404);
      const decision = parseDecision(body?.decision);
      if (!decision) return json({ error: 'Say Yes or No.' }, 400);

      const { data: item, error: readErr } = await ops.from('ai_actions').select(ITEM_COLS).eq('id', id).maybeSingle();
      if (readErr && isMissingTable(readErr)) return json({ error: NEEDS_UPDATE }, 503);
      if (readErr) throw new Error(readErr.message);
      if (!item || !caller.allowed.includes(item.location_id)) return json({ error: 'That action item was not found.' }, 404);
      if (caller.pos && item.agent !== DOCTOR_AGENT) return json({ error: 'That action item was not found.' }, 404);
      // A note this person is never shown is not theirs to answer.
      if (!itemForLevel(item, caller.level)) return json({ error: 'That action item was not found.' }, 404);
      const venues = await readVenues([item.location_id]);
      const names = { [item.location_id]: venues[item.location_id]?.name || '' };

      const allowed = mayDecide(caller, item);
      if (!allowed.ok) return json({ error: allowed.error }, allowed.status);
      const open = stillOpen(item, Date.now());
      if (!open.ok) {
        if (open.expire) await expireOld([item.location_id]);
        return json({ error: open.error }, open.status);
      }

      const nowIso = new Date().toISOString();
      const who = { decided_by_id: caller.actorId, decided_by_name: caller.actorName, decided_by_kind: caller.kind === 'device' ? 'staff_pin' : 'office', decided_at: nowIso };

      // A Yes on a write: is it still waiting, and is what would run well formed? If not, it is
      // closed here and nothing runs. 5.12.226: a Device doctor write runs in deviceDoctorExec.ts
      // (it checks its own state again at the moment of the Yes), never through manager-approve.
      const runs = decision === 'yes' && isWriteKind(item.kind);
      const doctor = runs && isDoctorKind(item.kind);
      const mb = runs && !doctor ? approveBody(item) : null;
      if (runs) {
        const readable = doctor ? !!doctorPayload(item.kind, item.payload) : !!mb;
        const stale = !readable ? 'ServOS could not read what this would do. Nothing was done.' : doctor ? null : await stillWaiting(item);
        if (stale) {
          const { data: closed } = await ops.from('ai_actions').update({ ...who, status: readable ? 'expired' : 'failed', finished_at: nowIso, result: { ok: false, error: stale } })
            .eq('id', id).eq('status', 'pending').select(ITEM_COLS).maybeSingle();
          if (!closed) return json({ error: 'Someone has already answered this one.' }, 409);
          return json({ ok: true, item: shape(closed, caller, names) });
        }
      }

      // THE FLIP: one update, only from pending and before it expires. A second tap finds no row.
      const { data: flipped, error: flipErr } = await ops.from('ai_actions')
        .update({ ...who, status: flipTo(item.kind, decision), ...(runs ? {} : { finished_at: nowIso }), ...(decision === 'no' ? { result: { ok: true, declined: true } } : (!runs ? { result: { ok: true, seen: true } } : {})) })
        .eq('id', id).eq('status', 'pending').gt('expires_at', nowIso).select(ITEM_COLS).maybeSingle();
      if (flipErr) throw new Error(flipErr.message);
      if (!flipped) return json({ error: 'Someone has already answered this one.' }, 409);
      if (!runs) return json({ ok: true, item: shape(flipped, caller, names) });

      let outcome: { status: string; result: any };
      if (doctor) {
        // The Device doctor's fix, as THIS person (decided_by on the item is the audit), after the
        // same fence: mayDecide above (a manager or owner only) and the flip.
        try {
          outcome = await runDoctorAction(ops, flipped, { timeZone: venues[item.location_id]?.clock?.timeZone });
        } catch (e) {
          console.error('[ai-actions] device doctor', (e as Error)?.message);
          outcome = { status: 'failed', result: { ok: false, unknown: true, error: 'ServOS could not finish this just now. Check the printer in Back Office, Printers before trying again.' } };
        }
      } else try {
        // Run it through manager-approve as THIS person: their own sign in, their own PIN.
        const res = await fetch(`${SUPABASE_URL}/functions/v1/manager-approve`, {
          method: 'POST',
          signal: AbortSignal.timeout(APPROVE_TIMEOUT_MS),
          headers: { 'Content-Type': 'application/json', Authorization: req.headers.get('Authorization') ?? '' },
          body: JSON.stringify({ ...mb, ...(caller.kind === 'device' ? { pin } : {}) }),
        });
        const data = await res.json().catch(() => null);
        outcome = outcomeOf(res.ok, data);
      } catch (e) {
        console.error('[ai-actions] manager-approve', (e as Error)?.message);
        outcome = { status: 'failed', result: { ok: false, unknown: true, error: 'ServOS did not answer in time. Check by hand (Team or Kitchen) before doing it again.' } };
      }
      const { data: finished, error: finErr } = await ops.from('ai_actions')
        .update({ status: outcome.status, result: outcome.result, finished_at: new Date().toISOString() })
        .eq('id', id).eq('status', 'approved').select(ITEM_COLS).maybeSingle();
      if (finErr) console.error('[ai-actions] store result', finErr.message);
      return json({ ok: true, item: shape(finished || { ...flipped, ...outcome }, caller, names) });
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    console.error('[ai-actions]', (e as Error)?.message);
    return json({ error: 'Action items could not be loaded just now. Try again in a moment.' }, 500);
  }
});
